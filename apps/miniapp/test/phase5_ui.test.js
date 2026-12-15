'use strict';
/** Phase 5 ("Zero Planilha") standalone UI tests: capabilities, plan editor, progress, custom foods, XSS & isolation. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { boot, storageWith, SAMPLE, C, slide, fakeTimers, today } = require('./app_harness');

const APP = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
const PHASE5 = fs.readFileSync(path.join(__dirname, '..', 'src', 'phase5-ui.js'), 'utf8');
const SLIDE = fs.readFileSync(path.join(__dirname, '..', 'src', 'slide-confirm.js'), 'utf8');
const SEGPILL = fs.readFileSync(path.join(__dirname, '..', 'src', 'seg-pill.js'), 'utf8');

const SQLITE_CAPS = {
  authMode: 'multi',
  features: { plan: true, progress: true, checkins: true, customFoods: true },
};
const SHEET_CAPS = {
  authMode: 'single',
  features: { plan: false, progress: false, checkins: false, customFoods: false },
};

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function flush(turns = 10) {
  return (async () => {
    for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
  })();
}

function baseCatalog(overrides = {}) {
  return Object.assign({}, SAMPLE, overrides);
}

const findBtn = (root, text) => root.querySelectorAll('button').find((b) => b.textContent.trim() === text);
const findBtnByAria = (root, label) => root.querySelectorAll('button').find((b) => b.getAttribute('aria-label') === label);

const pilotToken = 'a_B-12345678901234567890';
const pilotLink = {
  id: 'Zx0012345678901234567890', name: 'Exemplo', side: 'student', scope: 'training',
  expiresAt: 1814492400, lastViewedAt: null,
};
const pilotWeeks = [
  { start: '2026-11-16', end: '2026-11-22', count: 0 }, { start: '2026-11-23', end: '2026-11-29', count: 2 },
  { start: '2026-11-30', end: '2026-12-06', count: 2 }, { start: '2026-12-07', end: '2026-12-13', count: 1 },
];

async function bootPilot(handler, overrides = {}) {
  const requests = [];
  const storage = storageWith();
  const opts = { modules: ['product-pilot.js'], storage, fetch: async (url, init) => {
    if (url === '/api/capabilities') return jsonRes(200, { authMode: 'multi', features: {
      pilotManagement: true, coaching: true, offerSurvey: true, ...overrides,
    } });
    if (url === '/api/profile') return jsonRes(404, { error: 'missing' });
    if (url === '/api/catalog' || url === '/api/catalog?include=nutrition') {
      return jsonRes(200, { account: 'demo', catalog: baseCatalog() });
    }
    if (url.startsWith('/api/coaching/') || url === '/api/pilot/interest') {
      const route = url.split('/').pop();
      const body = init.body ? JSON.parse(init.body) : undefined;
      requests.push({ url, route, method: init.method, owner: init.headers['X-Shape-Account'], cache: init.cache, body });
      return handler(route, body, init.method);
    }
    throw Error('unexpected ' + url);
  } };
  const app = await bootPhase5(opts);
  const sheet = app.doc.getElementById('sheet');
  const click = async text => {
    const button = findBtn(sheet, text);
    assert.ok(button, 'missing ' + text + ' in ' + sheet.textContent);
    button.click();
    await flush();
  };
  const launch = async () => { app.doc.getElementById('btn-pilot').click(); await flush(); };
  return { ...app, requests, sheet, click, launch, storage };
}

test('pilot: a preview is not consent, grant echoes the reviewed fields and revoke takes two gestures', async () => {
  let linked = false;
  const p = await bootPilot((route) => {
    if (route === 'overview') return jsonRes(200, { role: null, links: linked ? [pilotLink] : [] });
    if (route === 'preview') return jsonRes(200, { name: 'Exemplo', scope: 'training', expiresAt: 1814492400 });
    if (route === 'grant') { linked = true; return jsonRes(200, pilotLink); }
    if (route === 'detail') return jsonRes(200, { link: pilotLink, weeks: pilotWeeks, checkins: [] });
    if (route === 'revoke') { linked = false; return jsonRes(200, { ok: true }); }
    throw Error('unexpected ' + route);
  });
  assert.deepEqual(p.requests, []);
  await p.launch();
  assert.equal(findBtn(p.sheet, 'Criar convite de treino'), undefined);
  await p.click('Tenho um convite');
  await p.click('Conferir código');
  assert.equal(p.requests.length, 1);
  p.sheet.querySelector('.pilot-code').value = '  ' + pilotToken;
  await p.click('Conferir código');
  assert.match(p.sheet.textContent, /Treino com Exemplo/);
  assert.match(p.sheet.textContent, /inclusive antes de hoje/);
  assert.deepEqual(p.requests.at(-1).body, { code: pilotToken });
  p.sheet.querySelector('.pilot-alias').value = '  Lua ';
  await p.click('Autorizar acompanhamento');
  assert.equal(p.requests.length, 2);
  p.sheet.querySelector('.pilot-consent').checked = true;
  const submit = findBtn(p.sheet, 'Autorizar acompanhamento');
  submit.click(); submit.click();
  await flush();
  assert.deepEqual(p.requests[2].body, { name: 'Exemplo', code: pilotToken, scope: 'training', alias: 'Lua', consent: true });
  assert.equal(p.requests.filter(r => r.route === 'grant').length, 1);
  await p.click('Treino · Exemplo');
  assert.match(p.sheet.textContent, /07\/12 a 13\/12/);
  await p.click('Encerrar acesso');
  assert.equal(linked, true);
  await p.click('Confirmar encerramento');
  assert.equal(linked, false);
  assert.deepEqual(p.requests.filter(r => r.route === 'revoke').map(r => r.body), [{ id: pilotLink.id }]);
  assert.ok(p.requests.every(r => r.owner === 'demo' && r.cache === 'no-store' && r.method === 'POST' &&
    !r.url.includes(pilotLink.id) && !r.url.includes(pilotToken)));
});

test('pilot: professional invitation, review and student feedback are explicit, scoped and structured', async () => {
  for (const side of ['professional', 'student']) {
    const professional = side === 'professional';
    const link = { ...pilotLink, side, scope: 'nutrition' };
    const report = { week: '2026-11-30', obstacle: 'routine', decision: professional ? null : 'discuss', outcome: null };
    const p = await bootPilot(route => {
      if (route === 'overview') return jsonRes(200, { role: professional ? 'nutrition' : null, links: [link] });
      if (route === 'invite') return jsonRes(200, { code: pilotToken, expiresAt: 1814492400 });
      if (route === 'detail') return jsonRes(200, { link, weeks: pilotWeeks, checkins: [report] });
      if (['checkin', 'review', 'outcome'].includes(route)) return jsonRes(200, report);
      throw Error('unexpected ' + route);
    });
    await p.launch();
    if (professional) {
      await p.click('Criar convite de alimentação');
      assert.equal(p.requests.length, 1);
      await p.click('Gerar código');
      assert.equal(p.sheet.querySelector('input').value, pilotToken);
      await p.click('Voltar');
      assert.equal(p.sheet.querySelector('input'), null);
    }
    await p.click(professional ? 'Alimentação · Exemplo · aluno #Zx001234' : 'Alimentação · Exemplo');
    assert.match(p.sheet.textContent, /#Zx001234/);
    assert.match(p.sheet.textContent, /dias com refeições/);
    assert.equal(!!findBtn(p.sheet, 'Enviar relato semanal'), !professional);
    if (professional) {
      p.sheet.querySelector('.pilot-row').querySelector('select').value = 'keep';
      await p.click('Enviar orientação');
      assert.deepEqual(p.requests.at(-2).body, { id: link.id, decision: 'keep', week: report.week });
    } else {
      p.sheet.querySelector('select').value = 'question';
      await p.click('Enviar relato semanal');
      assert.deepEqual(p.requests.at(-2).body, { id: link.id, obstacle: 'question' });
      p.sheet.querySelector('.pilot-row').querySelector('select').value = 'helped';
      await p.click('Enviar retorno');
      assert.deepEqual(p.requests.at(-2).body, { id: link.id, outcome: 'helped', week: report.week });
    }
  }
});

test('pilot: professionals can disambiguate matching aliases before a review or removal', async () => {
  const links = ['F0000000', 'F0000001'].map(id => ({ ...pilotLink, id: id + 'X'.repeat(16), side: 'professional' }));
  const p = await bootPilot((route, body) => {
    if (route === 'overview') return jsonRes(200, { role: 'training', links });
    if (route === 'detail') return jsonRes(200, { link: links.find(l => l.id === body.id), weeks: pilotWeeks, checkins: [] });
    throw Error('unexpected ' + route);
  });
  await p.launch();
  assert.ok(findBtn(p.sheet, 'Treino · Exemplo · aluno #F0000000'));
  await p.click('Treino · Exemplo · aluno #F0000001');
  assert.equal(p.requests.at(-1).body.id, links[1].id);
  assert.match(p.sheet.textContent, /#F0000001/);
  await p.click('Encerrar acesso');
  assert.match(p.sheet.textContent, /#F0000001/);
  assert.doesNotMatch(p.sheet.textContent, /#F0000000|XXXXXXXX/);
});

test('pilot: price and consent are required, a private answer can be withdrawn after the survey closes', async () => {
  let response = null;
  const p = await bootPilot((route, body, method) => {
    if (route === 'overview') return jsonRes(200, { role: null, links: [] });
    if (method === 'PUT') response = { ...body, expiresAt: 1814492400 };
    if (method === 'DELETE') response = null;
    return jsonRes(200, { priceCents: response ? null : 1990, response });
  });
  await p.launch();
  await p.click('Pesquisa de assinatura');
  assert.match(p.sheet.textContent, /R\$ 19,90/);
  await p.click('Enviar resposta');
  assert.equal(response, null);
  p.sheet.querySelector('select').value = 'free';
  await p.click('Enviar resposta');
  assert.equal(response, null);
  p.sheet.querySelector('.pilot-consent').checked = true;
  await p.click('Enviar resposta');
  assert.deepEqual(p.requests.at(-2).body, { choice: 'free', channel: 'skip', consent: true, priceCents: 1990 });
  await p.click('Pesquisa de assinatura');
  assert.match(p.sheet.textContent, /pausada/);
  await p.click('Apagar minha resposta');
  assert.ok(response);
  await p.click('Confirmar exclusão');
  assert.equal(response, null);
  assert.deepEqual(p.requests.filter(r => r.route === 'interest').map(r => r.method), ['GET', 'PUT', 'GET', 'DELETE']);
});

test('pilot: close and account change invalidate late replies and detached controls', async () => {
  for (const change of [false, true]) {
    let send;
    const p = await bootPilot(route => {
      if (route === 'overview') return jsonRes(200, { role: 'training', links: [] });
      return new Promise(resolve => { send = resolve; });
    });
    await p.launch();
    await p.click('Criar convite de treino');
    const generate = findBtn(p.sheet, 'Gerar código');
    await p.click('Gerar código');
    if (change) p.storage.setItem('shape-standalone:session:v1', JSON.stringify({ account: 'other', catalog: baseCatalog() }));
    else await p.click('Fechar');
    send(jsonRes(200, { code: pilotToken, expiresAt: 1814492400 }));
    await flush();
    generate.click();
    await flush();
    assert.ok(!p.sheet.querySelector('.pilot'), 'pilot removed on ' + (change ? 'account change' : 'close'));
    assert.equal(p.requests.length, 2);
    if (change) assert.equal(JSON.parse(p.storage.getItem('shape-standalone:session:v1')).account, 'other');
  }
});

test('pilot: paused links can be withdrawn and business 403 does not log out the student', async () => {
  const p = await bootPilot(route => {
    if (route === 'overview') return jsonRes(200, { links: [], paused: [{ id: pilotLink.id, scope: 'training' }] });
    return jsonRes(403, { code: 'wrong_side' });
  }, { coaching: false });
  await p.launch();
  assert.equal(findBtn(p.sheet, 'Tenho um convite'), undefined);
  await p.click('Treino · acesso pausado');
  await p.click('Confirmar encerramento');
  assert.equal(p.requests.at(-1).route, 'revoke');
  assert.match(p.sheet.textContent, /Não foi possível confirmar/);
  assert.equal(JSON.parse(p.storage.getItem('shape-standalone:session:v1')).account, 'demo');
});

async function bootWeek(weeks, opts = {}) {
  const owner = opts.owner || 'demo';
  const app = await bootPhase5({
    ...opts, modules: ['shaping-week.js'],
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, { authMode: 'multi', features: { progress: true, shapingWeek: true } });
      if (url === '/api/profile') return jsonRes(404, { error: 'missing' });
      if (url === '/api/catalog' || url === '/api/catalog?include=nutrition') return jsonRes(200, { account: owner, catalog: baseCatalog() });
      if (url === '/api/shaping/week') return weeks(init);
      throw Error('unexpected ' + url);
    },
  });
  const sheet = app.doc.getElementById('sheet');
  const launch = () => app.doc.getElementById('shape').click();
  const ask = () => findBtn(sheet, 'Como foi minha semana?').click();
  return { ...app, sheet, launch, ask };
}

const weekReply = { today: '2026-12-13', days: [0,0,0,0,0,0,1,0,0,0,3,2,4,1], strengthTarget: 3, weekWorkouts: 2 };

test('shaping week: opens only on request, remembers only an explicit preference per account, can forget', async () => {
  const storage = storageWith(), key = 'shape:week-focus:demo';
  let requests = 0;
  const get = (init) => {
    requests++;
    assert.equal(init.cache, 'no-store');
    assert.equal(init.headers['X-Shape-Account'], 'demo');
    return jsonRes(200, weekReply);
  };
  const p = await bootWeek(get, { storage });
  p.launch();
  assert.equal(requests, 0);
  p.ask();
  await flush();
  assert.equal(requests, 1);
  assert.match(p.sheet.textContent, /4\/7/);
  findBtn(p.sheet, 'Treino').click();
  assert.match(p.sheet.textContent, /1 dia a mais/);
  assert.match(p.sheet.textContent, /concluiu 2 treinos/);
  assert.match(p.sheet.textContent, /registros parciais em 1 dia/);
  assert.equal(storage.getItem(key), null);
  findBtn(p.sheet, 'Lembrar este foco').click();
  assert.equal(storage.getItem(key), '"training"');
  findBtn(p.sheet, 'Fechar').click();
  p.launch();
  p.ask();
  await flush();
  assert.equal(findBtn(p.sheet, 'Treino').getAttribute('aria-pressed'), 'true');
  findBtn(p.sheet, 'Esquecer meu foco').click();
  assert.equal(storage.getItem(key), null);
  assert.ok(!p.calls.some(c => c.method !== 'GET'));
});

test('shaping week: a partial workout alone counts as a record, never as a completed training day', async () => {
  const p = await bootWeek(() => jsonRes(200, { ...weekReply, days: [...Array(13).fill(0), 4], weekWorkouts: 0 }));
  p.launch();
  p.ask();
  await flush();
  assert.match(p.sheet.textContent, /houve registros em 1 dia/);
  assert.match(p.sheet.textContent, /treino parcial em 1 dia/);
  assert.doesNotMatch(p.sheet.textContent, /0 vezes|treino e refeição no mesmo dia/);
  findBtn(p.sheet, 'Treino').click();
  assert.match(p.sheet.textContent, /concluiu 0 treinos/);
});

test('shaping week: a late reply after closing or changing account cannot reopen the old summary', async () => {
  for (const change of [false, true]) {
    const storage = storageWith();
    let send;
    const p = await bootWeek(() => new Promise(r => { send = r; }), { storage });
    p.launch(); p.ask();
    await flush();
    if (change) {
      storage.setItem('shape-standalone:session:v1', JSON.stringify({ account: 'other', catalog: baseCatalog() }));
    } else {
      findBtn(p.sheet, 'Fechar').click();
    }
    send(jsonRes(200, weekReply));
    await flush();
    assert.doesNotMatch(p.sheet.textContent, /4\/7/);
    if (change) assert.equal(JSON.parse(storage.getItem('shape-standalone:session:v1')).account, 'other');
  }
});

test('shaping week: invalid data and offline fallback allow retry without inventing a pattern', async () => {
  let calls = 0;
  const p = await bootWeek(() => jsonRes(200, ++calls === 1 ? { ...weekReply, days: [8] } : { ...weekReply, days: Array(14).fill(0), weekWorkouts: 0 }));
  p.launch();
  p.ctx.navigator.onLine = false;
  p.ask();
  await flush();
  assert.equal(calls, 0);
  p.ctx.navigator.onLine = true;
  findBtn(p.sheet, 'Tentar de novo').click();
  await flush();
  assert.match(p.sheet.textContent, /indisponível/);
  findBtn(p.sheet, 'Tentar de novo').click();
  await flush();
  assert.match(p.sheet.textContent, /Ainda não há/);
  findBtn(p.sheet, 'Refeições').click();
  findBtn(p.sheet, 'Abrir Refeição').click();
  await flush();
  assert.ok(p.doc.getElementById('meal-search'));
});

async function bootLabels(known = true, initialFavorites = []) {
  const code = '00036000291452';
  const label = { id: 7, name: 'Bebida teste', barcode: code, baseUnit: 'ml', baseQty: 100, kcal: 120, protein: 20, carbs: 6, fat: 2 };
  let foods = known ? [label] : [];
  let favorites = initialFavorites;
  const p = await bootPhase5({
    modules: ['ean-reader.js', 'food-scanner.js', 'food-tools.js'],
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, { authMode: 'multi', features: { foodTools: true, foodPortions: true, customFoods: true } });
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'teste', catalog: baseCatalog() });
      if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: 'teste', catalog: baseCatalog({
        foods: ['Teste', ...foods.map(f => f.name)], fu: ['ml'], fv: foods.length ? [[1, 0, 100, 120, 20, 6, 2, null, null]] : [],
        units: ['g', 'ml'], foodBarcodes: foods.length ? { [code]: label.name } : {},
        fav: favorites.map(f => f.name), recipeMacros: Object.fromEntries(favorites.map(f => [f.name, f.perServing])),
      }) });
      if (url === '/api/foods/custom' && init.method === 'POST') {
        foods = [{ ...JSON.parse(init.body), barcode: code, id: 7 }];
        return jsonRes(201, { food: foods[0], created: true });
      }
      if (url === '/api/foods/custom') return jsonRes(200, { foods, favorites });
      if (url === '/api/foods/favorites' && init.method === 'POST') {
        favorites = [{ ...JSON.parse(init.body), id: 4, perServing: { kcal: 60, protein: 10, carbs: 3, fat: 1, fiber: 0 } }];
        return jsonRes(201, { favorite: favorites[0], created: true });
      }
      throw new Error('unexpected ' + url);
    },
  });
  const id = name => p.doc.getElementById(name);
  id('tab-food').click();
  await flush();
  return { ...p, id, writes: () => p.calls.filter(call => call.method === 'POST').map(c => JSON.parse(c.body)) };
}

test('food tools: code lookup keeps leading zeros, stays local, and waits for quantity and confirmation', async () => {
  const { id, calls, writes, view } = await bootLabels();
  const before = calls.length;
  id('open-label-reader').click();
  id('meal-camera').click();
  await flush();
  assert.match(id('sheet').textContent, /manualmente/);
  id('meal-barcode').input('036000291451');
  id('meal-code-find').click();
  assert.match(id('sheet').textContent, /inválido/);
  assert.equal(id('meal-code-confirm'), null);
  id('meal-barcode').input('036000291452');
  id('meal-code-find').click();
  assert.match(id('sheet').textContent, /Bebida teste/);
  assert.equal(calls.length, before);
  id('meal-code-confirm').click();
  assert.equal(id('meal-barcode').value, '');
  assert.equal(view.querySelector('.plate'), null);
  const qty = view.querySelector('.qty-row').querySelector('input');
  assert.equal(qty.value, '');
  qty.input('100');
  findBtn(view, 'Pôr no prato').click();
  assert.match(id('meal-nutrition').textContent, /120 kcal/);
  assert.deepEqual(writes(), []);
});

test('food tools: unrecognized code opens the label editor and returns to the plate only by choice', async () => {
  const { id, view, writes } = await bootLabels(false);
  id('open-label-reader').click();
  id('meal-barcode').input('036000291452');
  id('meal-code-find').click();
  id('meal-code-confirm').click();
  await flush();
  assert.equal(id('p5-food-code').value, '036000291452');
  assert.deepEqual(writes(), []);
  id('p5-food-name').input('Bebida teste');
  for (const [field, value] of Object.entries({ kcal: '120', protein: '20', carbs: '6', fat: '2' })) id('p5-food-' + field).input(value);
  const unit = id('p5-food-unit');
  unit.value = 'ml';
  unit.dispatchEvent({ type: 'change' });
  id('p5-food-code').input('1234');
  id('p5-submit-food').click();
  assert.match(view.textContent, /último dígito/);
  assert.deepEqual(writes(), []);
  id('p5-food-code').input('036000291452');
  id('p5-submit-food').click();
  await flush();
  assert.equal(writes()[0].barcode, '036000291452');
  assert.equal(writes()[0].baseUnit, 'ml');
  id('use-saved-label').click();
  assert.match(view.textContent, /Bebida teste/);
  assert.equal(view.querySelector('.plate'), null);
  assert.equal(writes().length, 1);
});

test('food tools: save a copy of the plate as a recipe, edit yield and reuse half without changing the plate', async () => {
  const { id, view, writes } = await bootLabels();
  id('open-label-reader').click();
  id('meal-barcode').input('036000291452');
  id('meal-code-find').click();
  id('meal-code-confirm').click();
  view.querySelector('.qty-row').querySelector('input').input('100');
  findBtn(view, 'Pôr no prato').click();
  id('plate-to-recipe').click();
  await flush();
  assert.equal(view.querySelector('.p5-fav-unit').value, 'ml');
  id('p5-fav-name').input('Minhas porções');
  id('p5-fav-servings').input('1,5');
  id('p5-submit-fav').click();
  assert.match(view.textContent, /porções inteiras/);
  assert.deepEqual(writes(), []);
  id('p5-fav-servings').input('2');
  assert.match(id('recipe-preview').textContent, /60 kcal/);
  id('p5-submit-fav').click();
  await flush();
  assert.deepEqual(writes(), [{ name: 'Minhas porções', expectedId: 0, items: [{ food: 'Bebida teste', qty: 100, unit: 'ml' }], servings: 2 }]);
  findBtn(view, 'Voltar').click();
  assert.match(id('meal-nutrition').textContent, /120 kcal/);
  findBtn(view, 'Favorita').click();
  view.querySelector('.fav').click();
  assert.match(id('meal-nutrition').textContent, /180 kcal/);
  findBtnByAria(view, 'Menos meia porção').click();
  assert.match(id('meal-nutrition').textContent, /150 kcal/);
});

test('food tools: label changes clearly distinguish saved servings from current ingredients until the recipe is saved', async () => {
  const { id, view, writes } = await bootLabels(true, [
    { id: 1, name: 'Bebida em porções', servings: 2, items: [{ food: 'Bebida teste', qty: 100, unit: 'ml' }],
      perServing: { kcal: 120, protein: 20, carbs: 6, fat: 2, fiber: 0 } },
  ]);
  id('btn-custom-foods').click();
  await flush();
  findBtn(view, 'Editar receita').click();
  assert.match(id('recipe-preview').textContent, /Prévia por porção · 60 kcal/);
  const saved = view.querySelector('.recipe-saved-serving');
  assert.match(saved.textContent, /Salva por porção · 120 kcal/);
  assert.match(saved.textContent, /rótulos atuais/);
  assert.deepEqual(writes(), []);
});

test('food tools: editing keeps the name and legacy combo semantics, and cancelling resets creation', async () => {
  const { id, view, writes } = await bootLabels(true, [
    { id: 15, name: 'Combo anterior', items: [{ food: 'Bebida teste', qty: 100, unit: 'ml' }] },
  ]);
  id('btn-custom-foods').click();
  await flush();
  findBtn(view, 'Editar rótulo').click();
  assert.notEqual(id('p5-food-name').getAttribute('readonly'), null);
  id('p5-food-name').input('Novo nome');
  id('p5-submit-food').click();
  await flush();
  assert.equal(writes()[0].name, 'Bebida teste');
  assert.equal(writes()[0].expectedId, 7);
  assert.match(view.textContent, /atualizar as receitas/);
  findBtn(view, 'Editar receita').click();
  assert.notEqual(id('p5-fav-name').getAttribute('readonly'), null);
  id('p5-fav-name').input('Novo nome');
  id('p5-submit-fav').click();
  await flush();
  assert.equal(writes()[1].name, 'Combo anterior');
  assert.equal(writes()[1].expectedId, 15);
  assert.equal('servings' in writes()[1], false);
  findBtn(view, 'Editar rótulo').click();
  findBtn(view, 'Cancelar').click();
  id('p5-open-food-form').click();
  assert.equal(id('p5-food-name').value, '');
});

test('food tools: closing the reader stops the camera and ignores a late frame', async () => {
  const { id, ctx, view } = await bootLabels();
  let receive, stopped = 0;
  ctx.ShapeFoodScanner = { ...ctx.ShapeFoodScanner, start(_video, onResult, _error, options) {
    assert.equal(options.createDetector, ctx.ShapeEanReader.create);
    receive = onResult;
    return () => { stopped++; };
  } };
  id('open-label-reader').click();
  id('meal-camera').click();
  findBtn(id('sheet'), 'Fechar').click();
  assert.equal(stopped, 1);
  receive('036000291452');
  assert.equal(id('meal-code-confirm'), null);
  assert.equal(view.querySelector('.qty-row'), null);
});

async function bootPhase5(opts = {}) {
  const calls = [];
  const storage = opts.storage || storageWith();
  const sessionStorage = opts.sessionStorage || storageWith();
  const timers = fakeTimers();
  timers.run(opts.now ?? 1000);

  class FakeNode {
    constructor(doc) { this.ownerDocument = doc; this.childNodes = []; this.parentNode = null; }
    get firstChild() { return this.childNodes[0] || null; }
    get children() { return this.childNodes.filter((n) => n instanceof FakeElement); }
    appendChild(c) {
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this;
      this.childNodes.push(c);
      return c;
    }
    insertBefore(next, ref) {
      if (!ref) return this.appendChild(next);
      if (next === ref) return next;
      if (next.parentNode) next.parentNode.removeChild(next);
      const i = this.childNodes.indexOf(ref);
      if (i < 0) return this.appendChild(next);
      next.parentNode = this;
      this.childNodes.splice(i, 0, next);
      return next;
    }
    removeChild(c) {
      const i = this.childNodes.indexOf(c);
      if (i >= 0) this.childNodes.splice(i, 1);
      c.parentNode = null;
      return c;
    }
    replaceChild(next, old) {
      const i = this.childNodes.indexOf(old);
      if (i < 0) return this.appendChild(next);
      if (next.parentNode) next.parentNode.removeChild(next);
      old.parentNode = null;
      next.parentNode = this;
      this.childNodes[i] = next;
      return old;
    }
    get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
    set textContent(v) {
      this.childNodes.forEach((c) => { c.parentNode = null; });
      this.childNodes = [];
      if (v !== '' && v !== null && v !== undefined) this.appendChild(new FakeText(this.ownerDocument, String(v)));
    }
  }
  class FakeText extends FakeNode {
    constructor(doc, text) { super(doc); this.data = text; }
    get textContent() { return this.data; }
    set textContent(v) { this.data = String(v); }
  }
  function matchesSimple(el, part) {
    const attrRe = /\[([a-z0-9_-]+)="([^"]*)"\]/gi;
    const attrs = [];
    const stripped = part.replace(attrRe, (_, k, v) => { attrs.push([k, v]); return ''; });
    const m = /^([a-z0-9-]*)((?:\.[\w-]+)*)(?:#([\w-]+))?$/i.exec(stripped);
    if (!m) return false;
    if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
    const classes = (el.getAttribute('class') || '').split(/\s+/);
    if (m[2] && !m[2].split('.').filter(Boolean).every((c) => classes.includes(c))) return false;
    if (m[3] && el.getAttribute('id') !== m[3]) return false;
    for (const [k, v] of attrs) {
      if (el.getAttribute(k) !== v) return false;
    }
    return true;
  }
  function matches(el, selector) {
    if (selector.includes(',')) return selector.split(',').some((s) => matches(el, s.trim()));
    const parts = selector.trim().split(/\s+/);
    if (!matchesSimple(el, parts[parts.length - 1])) return false;
    let i = parts.length - 2;
    for (let p = el.parentNode; p && i >= 0; p = p.parentNode) {
      if (p instanceof FakeElement && matchesSimple(p, parts[i])) i--;
    }
    return i < 0;
  }
  class FakeElement extends FakeNode {
    constructor(doc, tag, ns) {
      super(doc);
      this.tagName = tag.toUpperCase();
      this.namespaceURI = ns || null;
      this.attrs = {};
      this.listeners = {};
      this.style = { setProperty() {}, removeProperty() {} };
      this.hidden = false;
      this.value = '';
      this.disabled = false;
      this.checked = false;
      this.selected = false;
      const cls = () => (this.attrs.class || '').split(/\s+/).filter(Boolean);
      const set = (list) => { this.attrs.class = list.join(' '); };
      this.classList = {
        add: (...c) => set([...new Set([...cls(), ...c])]),
        remove: (...c) => set(cls().filter((x) => !c.includes(x))),
        toggle: (c, force) => {
          const on = force === undefined ? !cls().includes(c) : !!force;
          if (on) set([...new Set([...cls(), c])]); else set(cls().filter((x) => x !== c));
          return on;
        },
        contains: (c) => cls().includes(c),
      };
    }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = String(v); }
    get id() { return this.attrs.id || ''; }
    set id(v) { this.attrs.id = String(v); }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; if (k === 'disabled') this.disabled = true; }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    removeAttribute(k) { delete this.attrs[k]; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    set innerHTML(v) {
      this.textContent = '';
      if (typeof v === 'string' && v.trim().startsWith('<svg')) {
        this.appendChild(new FakeElement(this.ownerDocument, 'svg'));
      }
    }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
    dispatchEvent(ev) {
      ev.currentTarget = this;
      if (ev.type === 'click' && typeof this.onclick === 'function') this.onclick.call(this, ev);
      (this.listeners[ev.type] || []).slice().forEach((fn) => fn.call(this, ev));
      if (ev.bubbles && this.parentNode) this.parentNode.dispatchEvent(ev);
      return true;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', bubbles: true, target: this, preventDefault() {}, stopPropagation() { this.bubbles = false; } });
    }
    input(val) {
      this.value = String(val);
      this.dispatchEvent({ type: 'input', bubbles: true, target: this });
    }
    change(val) {
      if (val !== undefined) this.value = String(val);
      this.dispatchEvent({ type: 'change', bubbles: true, target: this });
    }
    submit() { this.dispatchEvent({ type: 'submit', bubbles: true, target: this, preventDefault() {} }); }
    focus() { this.ownerDocument.activeElement = this; }
    blur() {}
    scrollIntoView() {}
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => n.children.forEach((c) => { if (matches(c, selector)) out.push(c); walk(c); });
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    replaceChildren(...nodes) {
      this.textContent = '';
      nodes.forEach((n) => this.appendChild(typeof n === 'string' ? new FakeText(this.ownerDocument, n) : n));
    }
  }
  class FakeDocument extends FakeElement {
    constructor() {
      super(null, '#document');
      this.ownerDocument = this;
      this.activeElement = null;
      this.documentElement = this.appendChild(new FakeElement(this, 'html'));
      this.head = this.documentElement.appendChild(new FakeElement(this, 'head'));
      this.body = this.documentElement.appendChild(new FakeElement(this, 'body'));
    }
    createElement(tag) { return new FakeElement(this, tag); }
    createElementNS(ns, tag) { return new FakeElement(this, tag, ns); }
    createTextNode(text) { return new FakeText(this, String(text)); }
    getElementById(id) { return this.querySelectorAll(`#${id}`)[0] || null; }
  }

  const doc = new FakeDocument();
  const el = (tag, attrs, parent) => {
    const e = doc.createElement(tag);
    Object.keys(attrs).forEach((k) => e.setAttribute(k, attrs[k]));
    (parent || doc.body).appendChild(e);
    return e;
  };
  el('meta', { name: 'shape-mode', content: 'standalone' }, doc.head);
  el('p', { id: 'preview-banner' }).hidden = true;
  const coach = el('header', { class: 'coach' });
  el('button', { id: 'shape', class: 'shape', type: 'button' }, coach);
  const bubble = el('div', { class: 'bubble' }, coach);
  el('span', { class: 'bubble-name' }, bubble).textContent = 'Shaping';
  el('p', { class: 'bubble-text', id: 'say' }, bubble);
  const nav = el('nav', { class: 'tabs' });
  el('button', { class: 'tab', id: 'tab-workout', 'data-view': 'workout' }, nav);
  el('button', { class: 'tab', id: 'tab-food', 'data-view': 'food' }, nav);
  el('div', { id: 'dates' });
  el('main', { id: 'view' });
  el('section', { id: 'review' }).hidden = true;
  const dock = el('div', { id: 'dock' });
  dock.hidden = true;
  el('button', { id: 'dock-secondary' }, dock).hidden = true;
  el('button', { id: 'dock-primary' }, dock);
  el('div', { id: 'sheet-backdrop' }).hidden = true;
  el('div', { id: 'sheet' }).hidden = true;

  const fetchImpl = async (url, init) => {
    calls.push({
      url,
      method: (init && init.method) || 'GET',
      body: init && init.body,
      headers: (init && init.headers) || {},
    });
    return opts.fetch(url, init);
  };

  let confirmCalled = false;
  const ctx = {
    document: doc,
    Element: FakeElement,
    URLSearchParams,
    AbortController,
    location: { hash: '', search: '' },
    localStorage: storage,
    sessionStorage,
    navigator: { onLine: opts.online !== false },
    fetch: fetchImpl,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    scrollTo() {},
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    confirm: () => { confirmCalled = true; return true; },
    console,
    ShapeCore: C,
    __shapeNow: timers.now,
    addEventListener() {},
  };
  doc.defaultView = ctx;
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SLIDE, ctx, { filename: 'slide-confirm.js' });
  vm.runInContext(SEGPILL, ctx, { filename: 'seg-pill.js' });
  for (const name of opts.modules || []) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'standalone', name), 'utf8'), ctx, { filename: name });
  }
  vm.runInContext(PHASE5, ctx, { filename: 'phase5-ui.js' });
  vm.runInContext(APP, ctx, { filename: 'app.js' });
  await flush(16);

  return {
    doc,
    ctx,
    timers,
    calls,
    view: doc.getElementById('view'),
    say: () => doc.getElementById('say').textContent,
    confirmCalled: () => confirmCalled,
  };
}

test('1. Feature gating & bootstrap: hidden in Telegram and sheet mode, visible in sqlite active session', async () => {
  // Telegram Mini App mode
  const tg = await boot();
  assert.equal(tg.doc.getElementById('btn-edit-plan'), null);
  assert.equal(tg.doc.getElementById('btn-progress'), null);
  assert.equal(tg.doc.getElementById('btn-custom-foods'), null);

  // Standalone sheet mode (features.* = false)
  const sheet = await bootPhase5({
    fetch: async (url) => {
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/capabilities') return jsonRes(200, SHEET_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      throw new Error('unexpected ' + url);
    },
  });
  assert.equal(sheet.doc.getElementById('btn-progress'), null);
  assert.equal(sheet.doc.getElementById('btn-edit-plan'), null);
  sheet.doc.getElementById('tab-food').click();
  await flush();
  assert.equal(sheet.doc.getElementById('btn-custom-foods'), null);

  // Standalone sqlite mode with active session (no login screen) + empty plan CTA
  const sqlite = await bootPhase5({
    fetch: async (url) => {
      if (url === '/api/catalog') {
        return jsonRes(200, { account: 'breno', catalog: baseCatalog({ sessions: [], plan: [], next: '' }) });
      }
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: 'breno', catalog: baseCatalog({ sessions: [], plan: [], next: '' }) });
      throw new Error('unexpected ' + url);
    },
  });
  assert.ok(sqlite.calls.some((c) => c.url === '/api/capabilities'), 'capabilities fetched on active session bootstrap');
  assert.ok(sqlite.doc.getElementById('btn-progress'), 'Progresso chip visible');
  assert.ok(!sqlite.doc.getElementById('btn-edit-plan'), 'no duplicate edit action on an empty plan');
  assert.ok(sqlite.doc.getElementById('btn-build-plan'), 'Montar minha ficha CTA visible on empty plan');
  assert.equal(sqlite.doc.getElementById('dock-primary').hidden, true, 'cannot review a session before creating one');
  assert.equal(sqlite.doc.getElementById('dates').hidden, true);
  sqlite.doc.getElementById('tab-food').click();
  await flush();
  assert.ok(sqlite.doc.getElementById('btn-custom-foods'), 'Meus alimentos button visible on Food tab');
});

test('first plan opens the catalog once, then shows a compact editable prescription before saving', async () => {
  let saves = 0;
  const p = await bootPhase5({ fetch: async (url, init) => {
    if (url === '/api/catalog') return jsonRes(200, { account: 'beta', catalog: baseCatalog({ sessions: [], plan: [], next: '' }) });
    if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
    if (url === '/api/plan' && init.method === 'GET') return jsonRes(200, {
      plan: { name: 'Minha Ficha', sessions: [] },
      muscleGroups: ['Costas'], exercisesCatalog: [{ name: 'Remada curvada', muscleGroup: 'Costas' }],
    });
    if (init.method === 'PUT') saves++;
    return jsonRes(404, {});
  } });
  p.doc.getElementById('btn-build-plan').click();
  await flush();
  assert.equal(p.view.querySelectorAll('.p5-session-card').length, 1);
  assert.equal(p.view.querySelector('.p5-session-name').value, 'Treino A');
  assert.ok(p.view.querySelector('.p5-picker-search'));
  assert.equal(p.view.querySelector('.p5-plan-actions').hidden, true);
  findBtn(p.view, 'Remada curvadaCostas').click();
  const row = p.view.querySelector('.p5-ex-card');
  assert.equal(row.open, false);
  assert.ok(row.querySelector('.p5-ex-summary').textContent.includes('3 × 8–12'));
  row.open = true;
  row.dispatchEvent({ type: 'toggle' });
  const sets = row.querySelector('.p5-num');
  sets.value = '2';
  sets.dispatchEvent({ type: 'input' });
  assert.match(row.querySelector('.p5-ex-summary').textContent, /2 × 8–12/);
  assert.equal(p.view.querySelector('.p5-plan-actions').hidden, false);
  assert.equal(saves, 0, 'creating the first session is a local preview');
});

test('2. Plan Editor: round-trips legacy prescription, adds session/exercise, creates custom exercise, saves & reloads catalog', async () => {
  let savedPlanBody = null;
  let catalogVersion = 1;
  const p = await bootPhase5({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') {
        const cat = catalogVersion === 1
          ? baseCatalog()
          : baseCatalog({ sessions: ['Upper A', 'Treino A'], next: 'Upper A', plan: [{ s: 'Upper A', e: 'Supino reto', g: 'Peito', p: '3x8-10' }] });
        return jsonRes(200, { account: 'luan', catalog: cat });
      }
      if (url === '/api/plan' && (!init || init.method === 'GET')) {
        return jsonRes(200, {
          plan: {
            id: 1,
            name: 'Ficha Atual',
            sessions: [
              {
                id: 10,
                name: 'Upper A',
                sortOrder: 0,
                exercises: [
                  {
                    id: 100,
                    name: 'Supino reto',
                    muscleGroup: 'Peito',
                    sortOrder: 0,
                    setsTarget: null,
                    repsMin: null,
                    repsMax: null,
                    rirTarget: null,
                    restSeconds: null,
                    prescription: '3x8-10 RIR 1 (importada)',
                    alternative: null,
                    active: true,
                  },
                ],
              },
            ],
          },
          exercisesCatalog: [
            { id: 1, name: 'Remada curvada', muscleGroup: 'Costas', custom: false },
          ],
          muscleGroups: ['Peito', 'Costas', 'Ombro'],
        });
      }
      if (url === '/api/exercises' && init.method === 'POST') {
        const body = JSON.parse(init.body);
        assert.equal(body.name, 'Elevação lateral cabo');
        assert.equal(body.muscleGroup, 'Ombro');
        return jsonRes(201, {
          exercise: { id: 99, name: body.name, muscleGroup: body.muscleGroup, custom: true },
          created: true,
        });
      }
      if (url === '/api/plan' && init.method === 'PUT') {
        savedPlanBody = JSON.parse(init.body);
        catalogVersion = 2;
        return jsonRes(200, { status: 'saved', plan: savedPlanBody });
      }
      throw new Error('unexpected ' + url);
    },
  });

  p.doc.getElementById('btn-edit-plan').click();
  await flush();
  assert.match(p.view.textContent, /Prescrição importada:/);
  assert.match(p.view.textContent, /3x8-10 RIR 1 \(importada\)/);

  // Add a new session
  findBtn(p.view, '+ Nova sessão').click();
  const addExBtns = p.view.querySelectorAll('button').filter((b) => b.textContent.trim() === '+ Adicionar exercício');
  assert.equal(addExBtns.length, 2);

  // Open picker on 2nd session and add from catalog
  addExBtns[1].click();
  findBtn(p.view, 'Remada curvadaCostas').click();

  // Open picker again on 2nd session and create custom exercise
  p.view.querySelectorAll('button').filter((b) => b.textContent.trim() === '+ Adicionar exercício')[1].click();
  findBtn(p.view, '+ Novo exercício').click();
  p.doc.getElementById('p5-new-ex-name').input('Elevação lateral cabo');
  p.doc.getElementById('p5-new-ex-group').change('Ombro');
  findBtn(p.view, 'Criar e adicionar').click();
  await flush();

  // Save plan
  p.doc.getElementById('p5-save-plan').click();
  await flush();

  assert.ok(savedPlanBody, 'PUT /api/plan was sent');
  assert.match(savedPlanBody.id, /^[0-9a-f]{32}$/);
  assert.equal(savedPlanBody.sessions.length, 2);
  // Legacy exercise preserved prescription without structured fields
  const legacyEx = savedPlanBody.sessions[0].exercises[0];
  assert.equal(legacyEx.setsTarget, null);
  assert.equal(legacyEx.prescription, '3x8-10 RIR 1 (importada)');
  assert.equal('id' in legacyEx, false, 'no unknown id field sent');
  // Second session has both catalog and custom exercises
  assert.deepEqual(savedPlanBody.sessions[1].exercises.map((e) => e.name), ['Remada curvada', 'Elevação lateral cabo']);
  // Returned to workout screen and reloaded catalog
  assert.equal(p.calls.filter((c) => c.url === '/api/catalog').length, 2);
  assert.match(p.say(), /Ficha salva/);
});

test('3. Progress & Check-in: renders empty-state, full metrics + SVG charts, switches period and posts check-in', async () => {
  let progressMode = 'empty';
  let checkinPayload = null;
  const p = await bootPhase5({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url.startsWith('/api/progress?weeks=')) {
        const weeks = Number(url.split('weeks=')[1]);
        if (progressMode === 'empty') {
          return jsonRes(200, {
            today: '2026-04-15',
            weeks,
            streak: { currentDays: 0, bestDays: 0, activeToday: false },
            heatmap: [],
            weightSeries: [],
            measuresSeries: [],
            weeklyConsistency: [],
            prs: [],
          });
        }
        return jsonRes(200, {
          today: '2026-04-15',
          weeks,
          streak: { currentDays: 5, bestDays: 14, activeToday: true },
          heatmap: [
            { date: '2026-04-14', level: 2 },
            { date: '2026-04-15', level: 3 },
          ],
          weightSeries: [
            { date: '2026-04-01', weightKg: 76.0 },
            { date: '2026-04-15', weightKg: 74.8 },
          ],
          measuresSeries: [
            { date: '2026-04-01', waistCm: 84.0 },
            { date: '2026-04-15', waistCm: 82.5 },
          ],
          weeklyConsistency: [
            { weekStart: '2026-04-13', workouts: 3, strengthTarget: 4, kcalAvg: 2150, proteinAvg: 165, waterAvgL: 3.1, activeDays: 2 },
          ],
          prs: [
            { exercise: 'Supino reto', muscleGroup: 'Peito', bestKg: 80, bestReps: 8, bestE1rm: 101.33, date: '2026-04-14' },
          ],
        });
      }
      if (url === '/api/checkins' && init.method === 'POST') {
        checkinPayload = JSON.parse(init.body);
        progressMode = 'full';
        return jsonRes(200, {
          ok: true, status: 'saved',
          checkin: { date: '2026-04-15', weightKg: 74.5, waistCm: 82, hipCm: null, chestCm: null, armCm: null, thighCm: null },
        });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Open Progress in empty state
  p.doc.getElementById('btn-progress').click();
  await flush();
  assert.match(p.view.textContent, /Falta registrar hoje/);
  assert.match(p.view.querySelector('.p5-progress-focus').textContent, /Ainda sem dados semanais/);
  assert.equal(p.view.querySelector('.p5-progress-bars'), null);
  assert.equal(p.view.querySelector('#progress-week'), null);
  assert.match(p.view.textContent, /pelo menos 2 pesos/);
  assert.match(p.view.textContent, /Registre seus treinos/);

  // Switch to 4s period (with full data)
  progressMode = 'full';
  findBtn(p.view, '4 semanas').click();
  await flush();
  assert.ok(p.calls.some((c) => c.url === '/api/progress?weeks=4'));
  assert.match(p.view.textContent, /5 dias/);
  assert.match(p.view.textContent, /14 dias/);
  assert.match(p.view.textContent, /Hoje ativo/);
  assert.equal(p.view.querySelectorAll('.p5-hm-cell').length, 2);
  const svgs = p.view.querySelectorAll('svg.p5-chart-svg');
  assert.equal(svgs.length, 2, 'renders both weight and waist SVG charts');
  assert.match(p.view.textContent, /Supino reto/);
  assert.match(p.view.textContent, /3\/4 treinos/);
  assert.equal(p.view.querySelector('.p5-progress-bars'), null, 'the only row is still in progress');
  assert.match(p.view.querySelector('#progress-week').textContent, /13\/04 a 15\/04 · 3 de 4 treinos/);

  // Submit quick check-in
  p.doc.getElementById('checkin-weight').input('74,5');
  p.doc.getElementById('checkin-waist').input('82');
  p.doc.getElementById('btn-checkin-submit').click();
  await flush();
  assert.ok(checkinPayload);
  assert.match(checkinPayload.id, /^[0-9a-f]{32}$/);
  assert.equal(checkinPayload.weightKg, 74.5);
  assert.equal(checkinPayload.waistCm, 82);
  assert.match(p.view.textContent, /Check-in registrado em 15\/04 · 74,5 kg · 82 cm/);
  assert.equal(p.calls.filter((c) => c.url === '/api/progress?weeks=4').length, 2, 'reloaded progress after check-in');
});

// GET /progress includes empty ISO weeks, and returns zero for averages with no logs.
function progressWeek(weekStart, workouts, extra = {}) {
  return { weekStart, workouts, strengthTarget: null, kcalAvg: 0, proteinAvg: 0, waterAvgL: 0,
    activeDays: workouts > 0 ? 1 : 0, ...extra };
}

async function pendingProgress({ storage, refreshCatalog } = {}) {
  const requests = [];
  let owner = 'alfa';
  let workoutSaved = false;
  const p = await bootPhase5({
    storage,
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, {});
      if (url === '/api/workouts' && init.method === 'POST') {
        workoutSaved = true;
        return jsonRes(200, { status: 'saved' });
      }
      if (url === '/api/catalog' && workoutSaved && refreshCatalog) return refreshCatalog();
      if (url === '/api/catalog' || url === '/api/catalog?include=nutrition') {
        return jsonRes(200, { account: owner, catalog: baseCatalog() });
      }
      if (url === '/api/session') {
        if (init.method === 'POST') owner = JSON.parse(init.body).user;
        return jsonRes(200, { ok: true });
      }
      if (url === '/api/checkins') return jsonRes(200, { status: 'saved', checkin: { date: '2026-01-04', weightKg: 75 } });
      if (url.startsWith('/api/progress?weeks=')) {
        return new Promise(resolve => requests.push({ url, resolve }));
      }
      throw new Error('unexpected ' + url);
    },
  });
  async function open() {
    p.doc.getElementById('btn-progress').click();
    await flush();
  }
  async function reenter() {
    p.doc.getElementById('tab-workout').click();
    assert.equal(p.view.querySelector('.p5-period-row'), null);
    await open();
    assert.match(p.view.textContent, /Carregando dados de progresso/);
  }
  async function finish(index, workouts) {
    requests[index].resolve(jsonRes(200, {
      today: '2026-01-04', weeklyConsistency: [progressWeek('2025-12-29', workouts)],
    }));
    await flush();
  }
  await open();
  return { ...p, requests, open, reenter, finish };
}

test('Progress reentry shares only the pending GET and redraws the current week', async () => {
  const p = await pendingProgress();
  await p.reenter();
  assert.equal(p.requests.length, 1);
  await p.finish(0, 2);
  assert.match(p.view.querySelector('#progress-week').textContent, /2 treinos/);
  await p.reenter();
  assert.equal(p.requests.length, 2);
  p.requests[1].resolve(jsonRes(500, {}));
  await flush();
  findBtn(p.view, 'Tentar novamente').click();
  await flush();
  await p.reenter();
  assert.equal(p.requests.length, 3);
  await p.finish(2, 3);
  assert.match(p.view.querySelector('#progress-week').textContent, /3 treinos/);
});

test('Progress reentry after a catalog refresh ignores the previous read', async () => {
  const p = await pendingProgress();
  p.doc.getElementById('tab-food').click();
  await flush();
  assert.ok(p.calls.some(c => c.url === '/api/catalog?include=nutrition'));
  await p.open();
  assert.equal(p.requests.length, 2);
  await p.finish(1, 3);
  await p.finish(0, 1);
  assert.match(p.view.querySelector('#progress-week').textContent, /3 treinos/);
});

test('Progress invalidates a pending GET when a workout is saved before the catalog refresh completes', async () => {
  const storage = storageWith();
  C.draftStore(storage, 'standalone:alfa').saveWorkout({
    date: today(), session: SAMPLE.next, complete: true, cards: [],
  });
  let refresh;
  const p = await pendingProgress({ storage, refreshCatalog: () => new Promise(resolve => { refresh = resolve; }) });
  findBtn(p.view, '4 semanas').click();
  await flush();
  p.doc.getElementById('checkin-weight').input('76,5');
  p.doc.getElementById('tab-workout').click();
  p.doc.getElementById('dock-primary').click();
  p.timers.run(1000);
  p.doc.getElementById('dock-primary').click();
  await flush();
  assert.ok(refresh, 'workout confirmed and catalog GET still pending');
  assert.equal(p.requests.length, 2, 'no background reload while showing the receipt');
  findBtn(p.view, 'Voltar à ficha').click();
  await p.open();
  assert.deepEqual(p.requests.map(r => r.url), [12, 4, 4].map(w => '/api/progress?weeks=' + w));
  assert.equal(p.doc.getElementById('checkin-weight').value, '76,5');
  await p.finish(1, 1);
  assert.match(p.view.textContent, /Carregando dados de progresso/);
  await p.finish(2, 3);
  p.requests[0].resolve(jsonRes(401, {}));
  refresh(jsonRes(200, { account: 'alfa', catalog: baseCatalog() }));
  await flush();
  assert.match(p.view.querySelector('#progress-week').textContent, /3 treinos/);
});

test('Progress ignores a superseded 401, keeps the active check-in refresh and allows retry', async () => {
  const p = await pendingProgress();
  p.doc.getElementById('checkin-weight').input('75');
  p.doc.getElementById('btn-checkin-submit').click();
  await flush();
  assert.equal(p.requests.length, 2);
  p.requests[0].resolve(jsonRes(401, {}));
  await flush();
  assert.match(p.view.textContent, /Check-in registrado/);
  await p.reenter();
  assert.equal(p.requests.length, 2);
  p.requests[1].resolve(jsonRes(503, {}));
  await flush();
  findBtn(p.view, 'Tentar novamente').click();
  await flush();
  assert.equal(p.requests.length, 3);
  await p.finish(2, 3);
  assert.match(p.view.querySelector('#progress-week').textContent, /3 treinos/);
});

for (const status of [200, 401]) test('Progress protects the new draft after another login for the same account: ' + status, async () => {
  const p = await pendingProgress();
  const storage = p.ctx.localStorage;
  const key = 'shape-standalone:session:v1';
  const session = JSON.parse(storage.getItem(key));
  assert.equal(session.account, 'alfa');
  const next = JSON.stringify({ ...session, loginId: 'new-login' });
  storage.setItem(key, next);
  const store = C.draftStore(storage, 'standalone:alfa');
  store.saveFood({ date: today(), meal: 'Almoço', items: [{ kind: 'description', description: 'Arroz' }] });
  const draft = storage.getItem(store.foodKey);
  assert.ok(draft);
  p.requests[0].resolve(jsonRes(status, { today: '2026-01-04' }));
  await flush();
  assert.ok(p.view.querySelector('.standalone-login'));
  assert.equal(storage.getItem(key), next);
  assert.equal(storage.getItem(store.foodKey), draft);
});

test('Progress still handles a 401 on the current read and login', async () => {
  const p = await pendingProgress();
  p.requests[0].resolve(jsonRes(401, {}));
  await flush();
  assert.ok(p.view.querySelector('.standalone-login'));
  assert.equal(JSON.parse(p.ctx.localStorage.getItem('shape-standalone:session:v1')).locked, true);
});

test('Progress period changes and saved check-ins supersede pending reads', async () => {
  const p = await pendingProgress();
  findBtn(p.view, '4 semanas').click();
  await flush();
  p.doc.getElementById('checkin-weight').input('75');
  p.doc.getElementById('btn-checkin-submit').click();
  await flush();
  assert.deepEqual(p.requests.map(r => r.url), [12, 4, 4].map(w => '/api/progress?weeks=' + w));
  await p.finish(1, 1);
  await p.reenter();
  assert.equal(p.requests.length, 3);
  await p.finish(2, 3);
  await p.finish(0, 2);
  assert.match(p.view.querySelector('#progress-week').textContent, /3 treinos/);
  assert.match(p.view.textContent, /Check-in registrado/);
});

for (const user of ['alfa', 'beta']) test('Progress isolates pending reads after login as ' + user, async () => {
  const p = await pendingProgress();
  findBtn(p.doc, 'Sair').click();
  await flush();
  p.doc.getElementById('standalone-user').input(user);
  p.doc.getElementById('standalone-code').input('example-code');
  p.view.querySelector('.standalone-login').submit();
  await flush();
  await p.open();
  assert.equal(p.requests.length, 2);
  await p.finish(0, 1);
  await p.reenter();
  assert.equal(p.requests.length, 2);
  await p.finish(1, 3);
  assert.match(p.view.querySelector('#progress-week').textContent, /3 treinos/);
});

async function openProgressFixture(payload, { post, sessions } = {}) {
  const p = await bootPhase5({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url.startsWith('/api/progress?weeks=')) {
        const weeks = Number(url.split('=')[1]);
        return jsonRes(200, { weeks, today: '2026-01-04', heatmap: [], weightSeries: [], measuresSeries: [], prs: [],
          ...payload, weeklyConsistency: payload.weeklyConsistency.slice(-weeks) });
      }
      if (url === '/api/checkins' && post) return post(JSON.parse(init.body));
      if (url.startsWith('/api/exercises/history?') && sessions) return jsonRes(200, { sessions });
      throw new Error('unexpected ' + url);
    },
  });
  p.doc.getElementById('btn-progress').click();
  await flush();
  return p;
}

test('Progress V2: the account Sunday is partial even across New Year, with readable 12/8/4 week views', async () => {
  const weeklyConsistency = ['2025-10-13', '2025-10-20', '2025-10-27', '2025-11-03', '2025-11-10', '2025-11-17',
    '2025-11-24', '2025-12-01', '2025-12-08', '2025-12-15', '2025-12-22', '2025-12-29']
    .map((date, i) => progressWeek(date, i < 9 ? 0 : [2, 3, 1][i - 9], { strengthTarget: 4, activeDays: 3 }));
  const p = await openProgressFixture({ weeklyConsistency, streak: { currentDays: 0, bestDays: 1, activeToday: false } });
  const focus = p.view.querySelector('.p5-progress-focus');
  assert.ok(p.view.children.indexOf(focus) < p.view.children.indexOf(p.view.querySelector('.p5-checkin-card')));
  assert.equal(focus.children[0].textContent, 'Quantos treinos por semana?');
  assert.equal(focus.querySelector('.p5-progress-change').textContent, '1 treino a mais na semana de 22/12 do que na de 15/12.');
  assert.equal(focus.querySelector('#progress-week').textContent, 'Semana em curso · 29/12 a 04/01 · 1 de 4 treinos');
  const bars = focus.querySelector('.p5-progress-bars');
  assert.equal(bars.getAttribute('role'), 'img');
  assert.match(bars.getAttribute('aria-label'), /15\/12 · 2 treinos. 22\/12 · 3 treinos/);
  assert.doesNotMatch(bars.getAttribute('aria-label'), /29\/12/);
  assert.equal(bars.querySelectorAll('small').filter(el => el.textContent.trim()).length, 3);
  assert.equal(bars.querySelector('.is-latest b').textContent, '3');
  assert.equal(bars.children.length, 11);
  assert.equal(bars.children[9].querySelector('i').style.height, '64px');
  assert.equal(p.view.querySelectorAll('details .p5-week-item').length, 12);
  for (const weeks of [8, 4]) {
    findBtn(p.view, weeks + ' semanas').focus();
    findBtn(p.view, weeks + ' semanas').click();
    await flush();
    assert.equal(findBtn(p.view, weeks + ' semanas').getAttribute('aria-pressed'), 'true');
    assert.equal(p.doc.activeElement, findBtn(p.view, weeks + ' semanas'));
    assert.equal(p.view.querySelectorAll('.p5-progress-column').length, weeks - 1);
    assert.equal(p.view.querySelectorAll('.p5-week-item').length, weeks);
  }
  assert.deepEqual(p.view.querySelectorAll('.p5-progress-column small').map(n => n.textContent), ['08/12', '15/12', '22/12']);
});

test('Progress V2: empty padded weeks do not make a new account look like an established zero trend', async () => {
  const p = await openProgressFixture({
    streak: { currentDays: 0, bestDays: 0, activeToday: false },
    weeklyConsistency: ['2025-12-08', '2025-12-15', '2025-12-22', '2025-12-29'].map(date => progressWeek(date, 0)),
    heatmap: [{ date: '2026-01-04', level: 0 }],
  });
  assert.match(p.view.querySelector('.p5-progress-change').textContent, /primeiro treino/);
  assert.match(p.view.querySelector('#progress-week').textContent, /0 treinos/);
  assert.equal(p.view.querySelector('.p5-progress-bars'), null);
  assert.equal(p.view.querySelector('.p5-week-bar'), null, 'there is no target');
  assert.equal(p.view.querySelector('.p5-kpi-value').textContent, '0 dias');
  assert.match(p.view.querySelector('.p5-hm-cell').getAttribute('aria-label'), /Sem registros/);
  assert.deepEqual(p.view.querySelectorAll('.p5-week-metrics')[0].children.map(el => el.textContent),
    ['— kcal/d', '— g de proteína/d', '— L de água/d']);
});

test('Progress V2: the first active week is a reference, later confirmed zero weeks count', async () => {
  const prior = ['2025-12-08', '2025-12-15', '2025-12-22'].map(date => progressWeek(date, 0));
  const running = progressWeek('2025-12-29', 2);
  const first = await openProgressFixture({ weeklyConsistency: [...prior, running] });
  assert.match(first.view.querySelector('.p5-progress-change').textContent, /sua referência/);
  assert.equal(first.view.querySelector('.p5-progress-bars'), null);
  assert.equal(first.view.querySelectorAll('.p5-week-item').length, 1, 'no invented history in the details');
  prior[0].activeDays = 1;
  const returning = await openProgressFixture({ weeklyConsistency: [...prior, running] });
  assert.match(returning.view.querySelector('.p5-progress-change').textContent, /^0 treinos em cada/);
  assert.deepEqual(returning.view.querySelectorAll('.p5-progress-column b').map(el => el.textContent), ['0', '0', '0']);
  assert.ok(returning.view.querySelectorAll('.p5-progress-bar').every(bar => bar.style.height === '0px'));
});

test('Progress V2: missing values stay distinct from confirmed zeros, and one measurement is a reference', async () => {
  const p = await openProgressFixture({
    weeklyConsistency: [
      progressWeek('2025-12-08', 2),
      progressWeek('2025-12-15', null, { strengthTarget: 3, kcalAvg: null, proteinAvg: '', waterAvgL: null }),
      progressWeek('2025-12-22', 0, { kcalAvg: 710.5, proteinAvg: 0, waterAvgL: 0.25, activeDays: 1 }),
      progressWeek('2025-12-29', null, { strengthTarget: 4, activeDays: 1 }),
    ],
    heatmap: [{ date: '2025-12-29', level: 1 }, { date: '2026-01-01', level: null }, null],
    weightSeries: [{ date: '2025-12-10', weightKg: null }, { date: '2025-12-20', weightKg: 76.25 }],
    measuresSeries: [{ date: '2025-12-10', waistCm: null, hipCm: 98 }, { date: '2025-12-19', waistCm: 84 }, { date: '2025-12-22', waistCm: '' }],
    prs: [null, { exercise: 'Supino', bestKg: 80, bestReps: null, bestE1rm: null, date: null }],
  });
  assert.match(p.view.querySelector('.p5-progress-change').textContent, /0 treinos. Sem dados da semana anterior/);
  assert.match(p.view.querySelector('#progress-week').textContent, /Sem dados/);
  assert.deepEqual(p.view.querySelectorAll('.p5-progress-column b').map(el => el.textContent), ['2', '—', '0']);
  assert.equal(p.view.querySelector('.p5-streak-badge'), null);
  assert.equal(p.view.querySelector('.p5-kpi-value').textContent, 'Sem dados');
  assert.match(p.view.querySelector('.p5-hm-cell.is-missing').getAttribute('aria-label'), /Sem dados/);
  const [current, last, previous] = p.view.querySelectorAll('.p5-week-item');
  assert.match(current.textContent, /0 L de água\/d/);
  assert.match(last.textContent, /710,5 kcal\/d0 g de proteína\/d0,25 L de água\/d/);
  assert.equal(previous.querySelector('.p5-week-bar'), null);
  assert.equal(previous.querySelector('.p5-week-workouts').textContent, 'Sem dados');
  assert.deepEqual(p.view.querySelectorAll('.p5-chart-single').map(el => el.textContent),
    ['Referência · 76,25 kg (20/12)', 'Referência · 84,0 cm (19/12)']);
  assert.equal(p.view.querySelector('.p5-chart-svg'), null);
  assert.doesNotMatch(p.view.textContent, /undefined|null|NaN|e1RM|0,0 kg|Falta registrar hoje|Δ/);
});

test('Progress V2: no comparison across gaps, duplicate Mondays or unverified dates', async () => {
  const last = progressWeek('2025-12-22', 3);
  const prev = progressWeek('2025-12-15', 1);
  const p = await openProgressFixture({
    weeklyConsistency: [last, progressWeek('2025-12-08', 2), progressWeek('2025-12-16', 4), progressWeek('2026-01-05', 8)],
  });
  assert.match(p.view.querySelector('.p5-progress-change').textContent, /Sem dados da semana anterior/);
  assert.deepEqual(p.view.querySelectorAll('.p5-progress-column b').map(el => el.textContent), ['2', '—', '3']);
  assert.equal(p.view.querySelector('#progress-week'), null);
  assert.equal(p.view.querySelectorAll('.p5-week-item').length, 2);
  const duplicate = await openProgressFixture({ weeklyConsistency: [prev, last, { ...last, workouts: 0 }] });
  assert.match(duplicate.view.querySelector('.p5-progress-change').textContent, /Sem dados da última semana/);
  for (const today of [null, '2026-02-30']) {
    const unknown = await openProgressFixture({ today, weeklyConsistency: [prev, last] });
    assert.equal(unknown.view.querySelector('.p5-progress-bars'), null);
    assert.equal(unknown.view.querySelector('#progress-week'), null);
    assert.doesNotMatch(unknown.view.querySelector('.p5-progress-focus').textContent, /a mais|a menos|em cada|em curso/);
  }
});

test('Progress V2: Monday closes the prior week, including a verified drop to zero', async () => {
  const p = await openProgressFixture({
    today: '2026-01-05',
    weeklyConsistency: [progressWeek('2025-12-22', 3), progressWeek('2025-12-29', 0), progressWeek('2026-01-05', 1)],
  });
  assert.match(p.view.querySelector('.p5-progress-change').textContent, /3 treinos a menos na semana de 29\/12 do que na de 22\/12/);
  assert.equal(p.view.querySelector('#progress-week').textContent, 'Semana em curso · 05/01 · 1 treino');
});

test('Progress V2: frequency uses at most four closed weeks and follows the selected period', async () => {
  const weeklyConsistency = ['2025-11-24', '2025-12-01', '2025-12-08', '2025-12-15', '2025-12-22', '2025-12-29']
    .map((date, i) => progressWeek(date, [10, 3, 2, 2, 2, 9][i], { strengthTarget: 5 }));
  const p = await openProgressFixture({ weeklyConsistency });
  const focus = p.view.querySelector('.p5-progress-focus');
  assert.equal(focus.querySelectorAll('.p5-week-insight').length, 1);
  const insight = focus.querySelector('.p5-week-insight');
  assert.equal(insight.children.length, 2);
  assert.equal(insight.querySelector('strong').textContent, '9 treinos nas últimas 4 semanas completas');
  assert.match(insight.querySelector('p').textContent, /todas elas\. Se quiser, escolha os horários/);
  assert.doesNotMatch(insight.textContent, /meta|5 treinos|faltou/i);
  assert.match(focus.querySelector('.p5-progress-change').textContent, /2 treinos em cada/);

  findBtn(p.view, '4 semanas').click();
  await flush();
  const shorter = p.view.querySelector('.p5-week-insight');
  assert.equal(shorter.querySelector('strong').textContent, '6 treinos nas últimas 3 semanas completas');
  assert.match(shorter.querySelector('p').textContent, /2 treinos por semana\. Se quiser, reserve horários fixos/);
});

test('Progress V2: frequency keeps confirmed zeros, counts sessions and stops at the first gap', async () => {
  const p = await openProgressFixture({ today: '2026-01-05', weeklyConsistency: [
    progressWeek('2025-12-29', 0), progressWeek('2025-12-01', 4), progressWeek('2025-12-15', 0),
    progressWeek('2026-01-05', 2), progressWeek('2025-12-22', 1, { activeDays: 6 }),
  ] });
  const insight = p.view.querySelector('.p5-week-insight');
  assert.equal(insight.querySelector('strong').textContent, '1 treino nas últimas 3 semanas completas');
  assert.match(insight.querySelector('p').textContent, /em 1 das 3 semanas\. Se quiser, deixe um horário alternativo/);

  const empty = await openProgressFixture({ weeklyConsistency: [
    progressWeek('2025-11-24', 2), progressWeek('2025-12-01', 0), progressWeek('2025-12-08', 0),
    progressWeek('2025-12-15', 0), progressWeek('2025-12-22', 0),
  ] });
  assert.equal(empty.view.querySelector('.p5-week-insight strong').textContent,
    'Nenhum treino registrado nas últimas 4 semanas completas');
  assert.match(empty.view.querySelector('.p5-week-insight p').textContent, /^Se quiser/);
});

test('Progress V2: frequency requires the latest three consecutive, reliable closed weeks', async () => {
  const earlier = ['2025-11-17', '2025-11-24', '2025-12-01'].map(date => progressWeek(date, 2));
  const third = progressWeek('2025-12-08', 2);
  const previous = progressWeek('2025-12-15', 3);
  const last = progressWeek('2025-12-22', 1);
  const current = progressWeek('2025-12-29', 4);
  const cases = [
    [progressWeek('2025-12-01', 0), progressWeek('2025-12-08', 0), previous, last, current],
    [...earlier, third, previous, current],
    [...earlier, progressWeek('2025-12-09', 2), previous, last, current],
    [...earlier, third, previous, { ...previous }, last, current],
    [...earlier, third, previous, last, { ...last, workouts: 2 }, current],
    ...[null, undefined, '2', -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER]
      .map(workouts => [...earlier, { ...third, workouts }, previous, last, current]),
  ];
  for (const weeklyConsistency of cases) {
    const p = await openProgressFixture({ weeklyConsistency });
    assert.equal(p.view.querySelectorAll('.p5-week-insight').length, 0, JSON.stringify(weeklyConsistency));
  }
  const undated = await openProgressFixture({ today: '2026-02-30', weeklyConsistency: [third, previous, last, current] });
  assert.equal(undated.view.querySelectorAll('.p5-week-insight').length, 0);
});

test('Progress V2: a late exercise history cannot populate the same exercise after an account switch', async () => {
  let owner = 'alfa';
  let resolveOld;
  const p = await bootPhase5({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: owner, catalog: baseCatalog() });
      if (url === '/api/session') {
        if (init.method === 'POST') owner = 'beta';
        return jsonRes(200, { ok: true });
      }
      if (url.startsWith('/api/progress')) return jsonRes(200, {
        today: '2026-04-15',
        prs: [{ exercise: 'Supino', muscleGroup: 'Peito', bestKg: 50, bestReps: 8, bestE1rm: 63.3, date: '2026-04-14' }],
        weeklyConsistency: owner === 'alfa'
          ? ['2026-03-23', '2026-03-30', '2026-04-06'].map(date => progressWeek(date, 2)) : [],
      });
      if (url.startsWith('/api/exercises/history')) {
        if (owner === 'alfa') return new Promise(resolve => { resolveOld = resolve; });
        return jsonRes(200, { sessions: [] });
      }
      throw new Error('unexpected ' + url);
    },
  });
  const sheet = p.doc.getElementById('sheet');
  async function openHistory() {
    p.doc.getElementById('btn-progress').click();
    await flush();
    p.view.querySelector('.p5-pr-btn').click();
    await flush();
  }
  await openHistory();
  assert.equal(typeof resolveOld, 'function');
  assert.equal(p.view.querySelectorAll('.p5-week-insight').length, 1);
  sheet.querySelector('.p5-evo-close').click();
  findBtn(p.doc, 'Sair').click();
  await flush();
  p.doc.getElementById('standalone-user').input('beta');
  p.doc.getElementById('standalone-code').input('beta-ficticio');
  p.view.querySelector('.standalone-login').submit();
  await flush();
  await openHistory();
  assert.equal(p.view.querySelectorAll('.p5-week-insight').length, 0);
  assert.match(sheet.textContent, /Nenhuma sessão registrada/);
  resolveOld(jsonRes(200, {
    sessions: ['2026-04-14', '2026-04-07', '2026-03-31'].map(date => ({ date, work: [{ kg: 90, reps: 8, rir: 2 }] })),
  }));
  await flush();
  assert.match(sheet.textContent, /Nenhuma sessão registrada/);
  assert.equal(sheet.querySelectorAll('.p5-evo-insight').length, 0);
  assert.equal(sheet.querySelectorAll('.p5-evo-list li').length, 0);
});

test('Progress V2: incomplete sets remain in the history list without inventing points on the curve', async () => {
  const p = await openProgressFixture({
    weeklyConsistency: [],
    prs: [{ exercise: 'Supino', muscleGroup: 'Peito', bestKg: 60, bestReps: 5, bestE1rm: 70, date: '2025-12-22' }],
  }, { sessions: [
    { date: '2025-12-30', work: [{ kg: 80, reps: null }] },
    { date: '2025-12-22', supersetWith: 'Remada', work: [
      { kg: 60, reps: 5, type: 'failure', rir: 0 }, { kg: 50, reps: 20, type: 'dropset' },
    ] },
    { date: '2025-12-15', work: [] },
  ] });
  p.view.querySelector('.p5-pr-btn').click();
  await flush();
  const sheet = p.doc.getElementById('sheet');
  assert.equal(sheet.querySelectorAll('.p5-evo-list li').length, 3);
  assert.match(sheet.querySelector('.p5-evo-list').textContent, /Supersérie com Remada.*Até a falha.*Drop set/);
  assert.equal(sheet.querySelector('.p5-chart-svg'), null);
  assert.match(sheet.querySelector('.p5-chart-single').textContent, /70,0 kg \(22\/12\)/);
});

test('Progress V2: unconfirmed check-in keeps the draft and retries with the same identity', async () => {
  const sends = [];
  const p = await openProgressFixture({ weeklyConsistency: [] }, { post: body => {
    sends.push(body);
    return sends.length === 1 ? jsonRes(503, { status: 'uncertain', code: 'checkin_uncertain' })
      : jsonRes(200, { ok: true, status: 'saved', checkin: { date: '2026-01-05', weightKg: 73.5, waistCm: 85 } });
  } });
  p.doc.getElementById('checkin-weight').input('73,5');
  p.doc.getElementById('btn-checkin-submit').click();
  await flush();
  assert.equal(p.doc.getElementById('checkin-weight').value, '73,5');
  assert.doesNotMatch(p.view.textContent, /Check-in registrado/);
  p.doc.getElementById('btn-checkin-submit').click();
  await flush();
  assert.deepEqual(sends[1], sends[0]);
  assert.equal(p.view.querySelector('.p5-notice').textContent, 'Check-in registrado em 05/01 · 73,5 kg.');
});

test('4. Custom Foods & Favorites: create, 2-step delete, 422 error display and nutrition catalog reload', async () => {
  let foods = [];
  let favorites = [];
  let nutCatalogCalls = 0;

  const p = await bootPhase5({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/catalog?include=nutrition') {
        nutCatalogCalls++;
        return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      }
      if (url === '/api/foods/custom' && (!init || init.method === 'GET')) {
        return jsonRes(200, { foods, favorites });
      }
      if (url === '/api/foods/custom' && init.method === 'POST') {
        const body = JSON.parse(init.body);
        const created = Object.assign({ id: 7, fiber: 0, altUnit: null, altUnitQty: null }, body);
        foods = [created];
        return jsonRes(201, { food: created, created: true });
      }
      if (url === '/api/foods/custom/7' && init.method === 'DELETE') {
        foods = [];
        return jsonRes(200, { ok: true, deleted: true });
      }
      if (url === '/api/foods/favorites' && init.method === 'POST') {
        const body = JSON.parse(init.body);
        if (body.items[0].food === 'Inexistente') {
          return jsonRes(422, { status: 'rejected', code: 'invalid_favorite', errors: [{ path: 'items[0].food', message: "unknown food: 'Inexistente'" }] });
        }
        const created = { id: 12, name: body.name, items: body.items };
        favorites = [created];
        return jsonRes(201, { favorite: created, created: true });
      }
      if (url === '/api/foods/favorites/12' && init.method === 'DELETE') {
        favorites = [];
        return jsonRes(200, { ok: true, deleted: true });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Switch to Food tab and open Meus alimentos
  p.doc.getElementById('tab-food').click();
  await flush();
  p.doc.getElementById('btn-custom-foods').click();
  await flush();

  const beforeNutCalls = nutCatalogCalls;

  // Create custom food
  p.doc.getElementById('p5-open-food-form').click();
  p.doc.getElementById('p5-food-name').input('Whey isolado');
  p.doc.getElementById('p5-food-kcal').input('120');
  p.doc.getElementById('p5-food-protein').input('25');
  p.doc.getElementById('p5-food-carbs').input('2');
  p.doc.getElementById('p5-food-fat').input('1');
  p.doc.getElementById('p5-submit-food').click();
  await flush();
  assert.match(p.view.textContent, /Whey isolado/);
  assert.ok(nutCatalogCalls > beforeNutCalls, 'nutrition catalog invalidated & reloaded');

  // 2-step delete custom food (no window.confirm)
  findBtn(p.view, 'Excluir').click();
  assert.equal(p.confirmCalled(), false, 'never uses window.confirm');
  slide(p.view.querySelector('.slide-confirm'));
  await flush();
  assert.doesNotMatch(p.view.textContent, /Whey isolado/);

  // Create favorite with 422 error first, then succeed
  p.doc.getElementById('p5-open-fav-form').click();
  p.doc.getElementById('p5-fav-name').input('Shake pós');
  p.view.querySelector('.p5-fav-food').input('Inexistente');
  p.doc.getElementById('p5-submit-fav').click();
  await flush();
  assert.match(p.view.textContent, /unknown food/);

  p.view.querySelector('.p5-fav-food').input('Banana prata');
  p.doc.getElementById('p5-submit-fav').click();
  await flush();
  assert.match(p.view.textContent, /Shake pós/);

  // Delete favorite in 2 steps
  findBtn(p.view, 'Excluir').click();
  slide(p.view.querySelector('.slide-confirm'));
  await flush();
  assert.doesNotMatch(p.view.textContent, /Shake pós/);
});

test('5. Account isolation & XSS: logout clears Phase 5 state and HTML payloads render strictly as text', async () => {
  const xss = '<img src=x onerror=alert(1)>';
  let currentAccount = 'luan';

  const p = await bootPhase5({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: currentAccount, catalog: baseCatalog() });
      if (url === '/api/session' && init.method === 'DELETE') return jsonRes(200, { ok: true });
      if (url === '/api/session' && init.method === 'POST') {
        currentAccount = 'breno';
        return jsonRes(200, { ok: true });
      }
      if (url === '/api/plan') {
        return jsonRes(200, {
          plan: {
            id: 1,
            name: xss,
            sessions: currentAccount === 'luan'
              ? [{ id: 1, name: xss, sortOrder: 0, exercises: [{ id: 2, name: xss, muscleGroup: 'Peito', setsTarget: 3, repsMin: 8, repsMax: 12, active: true }] }]
              : [],
          },
          exercisesCatalog: [],
          muscleGroups: ['Peito'],
        });
      }
      if (url.startsWith('/api/progress')) {
        return jsonRes(200, {
          today: '2026-04-15',
          weeks: 12,
          streak: { currentDays: 1, bestDays: 1, activeToday: true },
          heatmap: [{ date: '2026-04-15', level: 3 }],
          weightSeries: [],
          measuresSeries: [],
          weeklyConsistency: [],
          prs: [{ exercise: xss, muscleGroup: xss, bestKg: 50, bestReps: 10, bestE1rm: 66.7, date: '2026-04-15' }],
        });
      }
      if (url === '/api/foods/custom') {
        return jsonRes(200, {
          foods: [{ id: 1, name: xss, baseUnit: 'g', baseQty: 100, kcal: 100, protein: 10, carbs: 10, fat: 1, fiber: 0 }],
          favorites: [{ id: 2, name: xss, items: [{ food: xss, qty: 100, unit: 'g' }] }],
        });
      }
      if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: currentAccount, catalog: baseCatalog() });
      throw new Error('unexpected ' + url);
    },
  });

  // Check XSS across all 3 screens
  p.doc.getElementById('btn-edit-plan').click();
  await flush();
  assert.equal(p.view.querySelectorAll('img').length, 0, 'no img injected in plan editor');
  assert.ok(p.view.textContent.includes(xss));

  p.doc.getElementById('btn-progress').click();
  await flush();
  assert.equal(p.view.querySelectorAll('img').length, 0, 'no img injected in progress');
  assert.ok(p.view.textContent.includes(xss));

  // Check XSS on custom foods too
  p.doc.getElementById('tab-food').click();
  await flush();
  p.doc.getElementById('btn-custom-foods').click();
  await flush();
  assert.equal(p.view.querySelectorAll('img').length, 0, 'no img injected in custom foods');
  assert.ok(p.view.textContent.includes(xss));

  // Logout & sign in as breno -> verify old state (luan's plan & checkin draft) is completely wiped
  p.doc.getElementById('btn-progress').click();
  await flush();
  p.doc.getElementById('checkin-weight').input('88');
  findBtn(p.doc, 'Sair').click();
  await flush();
  p.doc.getElementById('standalone-user').input('breno');
  p.doc.getElementById('standalone-code').input('breno-code');
  p.view.querySelector('.standalone-login').submit();
  await flush();

  p.doc.getElementById('btn-progress').click();
  await flush();
  assert.equal(p.doc.getElementById('checkin-weight').value, '', 'old account checkin draft wiped on logout');

  p.doc.getElementById('tab-workout').click();
  p.doc.getElementById('btn-edit-plan').click();
  await flush();
  assert.equal(p.view.querySelectorAll('.p5-session-card').length, 0, 'new account has clean empty plan state');
});

test('6. Delayed 401 and 409 account errors from account A never lock or disturb account B session', async () => {
  let currentAccount = 'luan';
  let resolveCheckinA;
  let resolvePlanPutA;

  const p = await bootPhase5({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: currentAccount, catalog: baseCatalog() });
      if (url === '/api/session' && init.method === 'DELETE') return jsonRes(200, { ok: true });
      if (url === '/api/session' && init.method === 'POST') {
        const body = JSON.parse(init.body);
        currentAccount = body.user;
        return jsonRes(200, { ok: true });
      }
      if (url.startsWith('/api/progress')) {
        return jsonRes(200, {
          today: '2026-04-15',
          weeks: 12,
          streak: { currentDays: currentAccount === 'breno' ? 7 : 2, bestDays: 7, activeToday: true },
          heatmap: [],
          weightSeries: [],
          measuresSeries: [],
          weeklyConsistency: [],
          prs: [],
        });
      }
      if (url === '/api/checkins' && init.method === 'POST') {
        return new Promise((resolve) => { resolveCheckinA = resolve; });
      }
      if (url === '/api/plan' && (!init || init.method === 'GET')) {
        return jsonRes(200, {
          plan: { id: 1, name: 'Ficha ' + currentAccount, sessions: [] },
          exercisesCatalog: [],
          muscleGroups: ['Peito'],
        });
      }
      if (url === '/api/plan' && init.method === 'PUT') {
        return new Promise((resolve) => { resolvePlanPutA = resolve; });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Account A starts a check-in POST that stays in flight
  p.doc.getElementById('btn-progress').click();
  await flush();
  p.doc.getElementById('checkin-weight').input('78');
  p.doc.getElementById('btn-checkin-submit').click();
  await flush();
  assert.ok(resolveCheckinA, 'check-in POST from A is in flight');

  // Account A also opens Plan Editor and starts a PUT /api/plan that stays in flight
  p.doc.getElementById('tab-workout').click();
  p.doc.getElementById('btn-edit-plan').click();
  await flush();
  p.doc.getElementById('p5-save-plan').click();
  await flush();
  assert.ok(resolvePlanPutA, 'PUT /api/plan from A is in flight');

  // Logout A and sign in as B
  findBtn(p.doc, 'Sair').click();
  await flush();
  p.doc.getElementById('standalone-user').input('breno');
  p.doc.getElementById('standalone-code').input('breno-code');
  p.view.querySelector('.standalone-login').submit();
  await flush();

  // Open B's progress screen and type a draft
  p.doc.getElementById('btn-progress').click();
  await flush();
  p.doc.getElementById('checkin-weight').input('81,2');
  assert.match(p.view.textContent, /7 dias/);

  // Now A's delayed mutations fail with 401 and 409 account
  resolveCheckinA(jsonRes(401, { error: 'unauthorized' }));
  resolvePlanPutA(jsonRes(409, { code: 'account', error: 'account' }));
  await flush();

  // B's session must NOT be locked or disturbed
  assert.equal(p.view.querySelector('.standalone-login'), null, 'account B must not be locked to login screen');
  assert.equal(p.doc.getElementById('checkin-weight').value, '81,2', 'account B draft intact');
  assert.match(p.view.textContent, /7 dias/, 'account B progress screen intact');
});

test('7. Logout and relogin on SAME account: monotonic sessionGen ignores in-flight GET and POST from old session', async () => {
  let progressCall = 0;
  let resolveOldProgressGet;
  let resolveOldCheckinPost;

  const p = await bootPhase5({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/session' && init.method === 'DELETE') return jsonRes(200, { ok: true });
      if (url === '/api/session' && init.method === 'POST') return jsonRes(200, { ok: true });
      if (url.startsWith('/api/progress')) {
        progressCall++;
        if (progressCall === 1) {
          return jsonRes(200, {
            today: '2026-04-15',
            weeks: 12,
            streak: { currentDays: 3, bestDays: 5, activeToday: true },
            heatmap: [],
            weightSeries: [],
            measuresSeries: [],
            weeklyConsistency: [],
            prs: [],
          });
        }
        if (progressCall === 2) {
          // Deferred GET from old session (4s period)
          return new Promise((resolve) => { resolveOldProgressGet = resolve; });
        }
        // Fresh GET from new session
        return jsonRes(200, {
          today: '2026-04-15',
          weeks: 12,
          streak: { currentDays: 9, bestDays: 14, activeToday: true },
          heatmap: [],
          weightSeries: [],
          measuresSeries: [],
          weeklyConsistency: [],
          prs: [],
        });
      }
      if (url === '/api/checkins' && init.method === 'POST') {
        return new Promise((resolve) => { resolveOldCheckinPost = resolve; });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Session 1 (luan): open Progress, trigger in-flight POST /api/checkins and in-flight GET /api/progress?weeks=4
  p.doc.getElementById('btn-progress').click();
  await flush();
  p.doc.getElementById('checkin-weight').input('80');
  p.doc.getElementById('btn-checkin-submit').click();
  await flush();
  findBtn(p.view, '4 semanas').click();
  await flush();
  assert.ok(resolveOldCheckinPost, 'old check-in POST is in flight');
  assert.ok(resolveOldProgressGet, 'old progress GET is in flight');

  // Logout & relogin as the SAME account (luan)
  findBtn(p.doc, 'Sair').click();
  await flush();
  p.doc.getElementById('standalone-user').input('luan');
  p.doc.getElementById('standalone-code').input('luan-code');
  p.view.querySelector('.standalone-login').submit();
  await flush();

  // Session 2 (luan): open Progress (loads 9 dias) and type a new check-in value
  p.doc.getElementById('btn-progress').click();
  await flush();
  assert.match(p.view.textContent, /9 dias/);
  p.doc.getElementById('checkin-weight').input('73,5');
  const progressCallsBeforeOldSettle = p.calls.filter((c) => c.url.startsWith('/api/progress')).length;

  // Now old session's POST and GET settle with 200
  resolveOldCheckinPost(jsonRes(200, { status: 'saved' }));
  resolveOldProgressGet(jsonRes(200, {
    today: '2026-04-15',
    weeks: 4,
    streak: { currentDays: 1, bestDays: 1, activeToday: false },
    heatmap: [],
    weightSeries: [],
    measuresSeries: [],
    weeklyConsistency: [],
    prs: [],
  }));
  await flush();

  // New session state must be completely untouched
  assert.equal(p.doc.getElementById('checkin-weight').value, '73,5', 'old POST did not wipe new session form');
  assert.match(p.view.textContent, /9 dias/, 'old GET did not overwrite new session progress');
  assert.equal(
    p.calls.filter((c) => c.url.startsWith('/api/progress')).length,
    progressCallsBeforeOldSettle,
    'old POST did not trigger a spurious progress reload',
  );
});

for (const status of [200, 401]) test('plan save ignores late catalog after an account switch: ' + status, async () => {
  const storage = storageWith();
  const key = 'shape-standalone:session:v1';
  let gets = 0;
  let release;
  const p = await bootPhase5({ storage, fetch: async (url, init) => {
    if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
    if (url === '/api/catalog') {
      if (++gets === 1) return jsonRes(200, { account: 'first', catalog: baseCatalog() });
      return new Promise(r => { release = r; });
    }
    if (url === '/api/plan') return jsonRes(200, init.method === 'PUT' ? { status: 'saved' } :
      { plan: { name: 'Ficha A', sessions: [] }, exercisesCatalog: [], muscleGroups: ['Peito'] });
    return jsonRes(404, {});
  } });
  p.doc.getElementById('btn-edit-plan').click();
  await flush();
  p.doc.getElementById('p5-save-plan').click();
  await flush();
  assert.equal(gets, 2);
  storage.setItem(key, JSON.stringify({ account: 'second', catalog: baseCatalog() }));
  release(jsonRes(status, { account: 'first', catalog: baseCatalog() }));
  await flush();
  assert.equal(JSON.parse(storage.getItem(key)).account, 'second');
  assert.ok(p.doc.getElementById('standalone-code'));
  assert.doesNotMatch(p.say(), /Ficha salva e atualizada/);
});

test('8. PUT /api/plan followed by /api/catalog failure: transient error shows warning + retry; 401 locks to login', async () => {
  let catalogReloadMode = 'ok';
  let catalogGets = 0;

  const p = await bootPhase5({
    fetch: async (url, init) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') {
        catalogGets++;
        if (catalogGets === 1) return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
        if (catalogReloadMode === '500') return jsonRes(500, { error: 'server_error' });
        if (catalogReloadMode === '401') return jsonRes(401, { error: 'unauthorized' });
        return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      }
      if (url === '/api/plan' && (!init || init.method === 'GET')) {
        return jsonRes(200, {
          plan: { id: 1, name: 'Ficha A', sessions: [] },
          exercisesCatalog: [],
          muscleGroups: ['Peito'],
        });
      }
      if (url === '/api/plan' && init.method === 'PUT') {
        return jsonRes(200, { status: 'saved' });
      }
      throw new Error('unexpected ' + url);
    },
  });

  // Part A: PUT succeeds, /api/catalog returns 500
  p.doc.getElementById('btn-edit-plan').click();
  await flush();
  catalogReloadMode = '500';
  p.doc.getElementById('p5-save-plan').click();
  await flush();

  assert.doesNotMatch(p.say(), /Ficha salva e atualizada/, 'must not announce updated catalog on 500');
  assert.match(p.view.textContent, /Ficha salva, mas não foi possível recarregar o catálogo agora\./);
  const retryBtn = p.doc.getElementById('p5-retry-catalog-reload');
  assert.ok(retryBtn, 'retry catalog reload button rendered');
  assert.equal(retryBtn.textContent.trim(), 'Recarregar catálogo');

  // Click retry -> /api/catalog succeeds -> returns to workout form
  catalogReloadMode = 'ok';
  retryBtn.click();
  await flush();
  assert.match(p.say(), /Ficha salva e atualizada!/);
  assert.ok(p.doc.getElementById('btn-edit-plan'), 'returned to workout form after successful retry');

  // Part B: PUT succeeds, /api/catalog returns 401 -> locks standalone and opens login
  p.doc.getElementById('btn-edit-plan').click();
  await flush();
  catalogReloadMode = '401';
  p.doc.getElementById('p5-save-plan').click();
  await flush();
  assert.ok(p.view.querySelector('.standalone-login'), '401 on catalog reload reopens login screen');
});

test('9. Quick check-in rejects invalid or out-of-range weight/waist client-side without posting', async () => {
  const p = await bootPhase5({
    fetch: async (url) => {
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url.startsWith('/api/progress')) {
        return jsonRes(200, {
          today: '2026-04-15',
          weeks: 12,
          streak: { currentDays: 0, bestDays: 0, activeToday: false },
          heatmap: [],
          weightSeries: [],
          measuresSeries: [],
          weeklyConsistency: [],
          prs: [],
        });
      }
      throw new Error('unexpected ' + url);
    },
  });

  p.doc.getElementById('btn-progress').click();
  await flush();

  // Case 1: weight = "abc" + waist = "85" -> blocked client-side
  p.doc.getElementById('checkin-weight').input('abc');
  p.doc.getElementById('checkin-waist').input('85');
  p.doc.getElementById('btn-checkin-submit').click();
  await flush();
  assert.equal(p.calls.filter((c) => c.url === '/api/checkins').length, 0, 'no POST for weight="abc"');
  assert.match(p.view.textContent, /Peso inválido.*20.*350/);

  // Case 2: weight = "0" + waist = "85" -> blocked client-side
  p.doc.getElementById('checkin-weight').input('0');
  p.doc.getElementById('checkin-waist').input('85');
  p.doc.getElementById('btn-checkin-submit').click();
  await flush();
  assert.equal(p.calls.filter((c) => c.url === '/api/checkins').length, 0, 'no POST for weight="0"');
  assert.match(p.view.textContent, /Peso inválido.*20.*350/);

  // Case 3: weight = "75" + waist = "5" (below 10) -> blocked client-side
  p.doc.getElementById('checkin-weight').input('75');
  p.doc.getElementById('checkin-waist').input('5');
  p.doc.getElementById('btn-checkin-submit').click();
  await flush();
  assert.equal(p.calls.filter((c) => c.url === '/api/checkins').length, 0, 'no POST for waist="5"');
  assert.match(p.view.textContent, /Cintura inválida.*10.*250/);
});

test('10. Custom food mutation followed by 503 on nutrition catalog shows warning and retries GET only', async () => {
  let foods = [];
  let nutritionStatus = 200;
  let postCount = 0;
  let nutGetCount = 0;

  const p = await bootPhase5({
    fetch: async (url, init) => {
      const method = (init && init.method) || 'GET';
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/catalog?include=nutrition') {
        nutGetCount += 1;
        if (nutritionStatus !== 200) return jsonRes(nutritionStatus, { error: 'unavailable' });
        return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      }
      if (url === '/api/foods/custom' && method === 'GET') {
        return jsonRes(200, { foods, favorites: [] });
      }
      if (url === '/api/foods/custom' && method === 'POST') {
        postCount += 1;
        const body = JSON.parse(init.body);
        const created = { id: 101, ...body };
        foods = [created];
        return jsonRes(201, { food: created });
      }
      throw new Error('unexpected ' + method + ' ' + url);
    },
  });

  // Switch to Refeição tab and open Meus alimentos
  p.doc.getElementById('tab-food').click();
  await flush();
  p.doc.getElementById('btn-custom-foods').click();
  await flush();

  // Fail nutrition catalog reload with 503 after POST succeeds
  nutritionStatus = 503;
  p.doc.getElementById('p5-open-food-form').click();
  p.doc.getElementById('p5-food-name').input('Pasta de amendoim');
  p.doc.getElementById('p5-food-kcal').input('588');
  p.doc.getElementById('p5-food-protein').input('25');
  p.doc.getElementById('p5-food-carbs').input('20');
  p.doc.getElementById('p5-food-fat').input('50');
  p.doc.getElementById('p5-submit-food').click();
  await flush();

  assert.equal(postCount, 1, 'POST executed once');
  assert.match(p.view.textContent, /Pasta de amendoim/, 'saved food appears in list');
  assert.match(p.view.textContent, /não foi possível atualizar o catálogo de alimentos agora/i);
  assert.doesNotMatch(p.view.textContent, /Alimento salvo!/, 'optimistic notice suppressed while catalog reload failed');
  const retryBtn = p.doc.getElementById('p5-retry-nutrition-reload');
  assert.ok(retryBtn, 'retry nutrition catalog button is visible');

  // If offline when tapping retry, keep warning and retry button available without claiming updated
  const nutGetsBeforeOfflineRetry = nutGetCount;
  p.ctx.navigator.onLine = false;
  retryBtn.click();
  await flush();
  assert.equal(nutGetCount, nutGetsBeforeOfflineRetry, 'no network GET while offline');
  assert.ok(p.doc.getElementById('p5-retry-nutrition-reload'), 'retry button remains available while offline');
  assert.doesNotMatch(p.view.textContent, /Catálogo de alimentos atualizado!/, 'never claims updated while offline');

  // Back online -> click retry -> only GET /api/catalog?include=nutrition runs, POST does NOT repeat
  p.ctx.navigator.onLine = true;
  const nutGetsBeforeRetry = nutGetCount;
  nutritionStatus = 200;
  p.doc.getElementById('p5-retry-nutrition-reload').click();
  await flush();

  assert.equal(postCount, 1, 'POST was NOT repeated on catalog reload retry');
  assert.equal(nutGetCount, nutGetsBeforeRetry + 1, 'only nutrition catalog GET was retried');
  assert.equal(p.doc.getElementById('p5-retry-nutrition-reload'), null, 'warning cleared after reload succeeds');
  assert.match(p.view.textContent, /Catálogo de alimentos atualizado!/);
});

/* full exercise catalog in "Adicionar exercício" ---------------------------------------------- */

const LIBRARY_BODY = {
  exercises: [
    { id: 7, name: 'Puxada Alta Pronada', group: 'Costas', equipment: 'polia', aliases: ['puxador'] },
  ],
};

function pickerFetch(library) {
  return async (url) => {
    if (url === '/api/catalog') return jsonRes(200, { account: 'breno', catalog: baseCatalog() });
    if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
    if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
    if (url === '/api/catalog?include=nutrition') return jsonRes(200, { account: 'breno', catalog: baseCatalog() });
    if (url === '/api/plan') {
      return jsonRes(200, {
        plan: { id: 1, name: 'Ficha', sessions: [{ name: 'A', exercises: [] }] },
        exercisesCatalog: [{ id: 1, name: 'Remada curvada', muscleGroup: 'Costas', custom: false }],
        muscleGroups: ['Costas'],
      });
    }
    if (url === '/api/exercises/catalog') return library();
    throw new Error('unexpected ' + url);
  };
}

const typeSearch = (root, value) => root.querySelectorAll('input')
  .find((i) => i.getAttribute('type') === 'search').input(value);

test('plan editor picker searches the full catalog by alias and shows group and equipment', async () => {
  const p = await bootPhase5({ fetch: pickerFetch(() => jsonRes(200, LIBRARY_BODY)) });
  p.doc.getElementById('btn-edit-plan').click();
  await flush();
  findBtn(p.view, '+ Adicionar exercício').click();
  await flush();
  typeSearch(p.view, 'PUXADÓR');
  const item = findBtn(p.view, 'Puxada Alta PronadaCostas · Polia');
  assert.ok(item, 'alias hit renders name and "group · equipment"');
  const call = p.calls.find((c) => c.url === '/api/exercises/catalog');
  assert.equal(call.headers['X-Shape-Account'], 'breno');
  item.click();
  assert.match(p.view.textContent, /Puxada Alta Pronada/);
});

test('plan picker pages the full list and combines search, group and equipment without losing the input', async () => {
  const exercises = Array.from({ length: 43 }, (_, i) => ({
    name: 'Variação ' + i, group: i % 2 ? 'Ombros' : 'Peito',
    equipment: i % 3 ? 'barra' : 'halter', aliases: ['alternativa'],
  }));
  const p = await bootPhase5({ fetch: pickerFetch(() => jsonRes(200, { exercises })) });
  p.doc.getElementById('btn-edit-plan').click();
  await flush();
  findBtn(p.view, '+ Adicionar exercício').click();
  await flush();
  typeSearch(p.view, 'alternativa');
  const list = p.view.querySelector('.p5-picker-list');
  const input = p.view.querySelector('.p5-picker-search');
  assert.equal(list.querySelectorAll('.p5-picker-item').length, 20);
  findBtn(list, 'Mostrar mais').click();
  findBtn(list, 'Mostrar mais').click();
  assert.equal(list.querySelectorAll('.p5-picker-item').length, 43);
  const [group, gear] = p.view.querySelector('.p5-picker-filters').querySelectorAll('select');
  group.value = 'ombros';
  group.dispatchEvent({ type: 'change' });
  gear.value = 'halter';
  gear.dispatchEvent({ type: 'change' });
  assert.equal(list.querySelectorAll('.p5-picker-item').length, 7);
  assert.equal(p.view.querySelector('.p5-picker-search'), input);
  findBtn(p.view, 'Limpar filtros').click();
  assert.equal(input.value, '');
  assert.equal(group.value, '');
  assert.equal(gear.value, '');
  assert.equal(p.doc.activeElement, input);
  assert.equal(list.querySelectorAll('.p5-picker-item').length, 20);
});

test('plan editor picker keeps the local exercises when the catalog cannot be fetched', async () => {
  const p = await bootPhase5({ fetch: pickerFetch(() => { throw new Error('offline'); }) });
  p.doc.getElementById('btn-edit-plan').click();
  await flush();
  findBtn(p.view, '+ Adicionar exercício').click();
  await flush();
  assert.ok(findBtn(p.view, 'Remada curvadaCostas'));
});

test('workout picker adds an exercise found by alias in the full catalog', async () => {
  const p = await bootPhase5({ fetch: pickerFetch(() => jsonRes(200, LIBRARY_BODY)) });
  findBtn(p.view, 'Adicionar exercício').click();
  await flush();
  const sheet = p.doc.getElementById('sheet');
  typeSearch(sheet, 'puxador');
  const item = sheet.querySelectorAll('.result')[0];
  assert.equal(item.textContent, 'Puxada Alta PronadaCostas · Polia');
  item.click();
  assert.match(p.view.textContent, /Puxada Alta Pronada/);
});

test('Telegram picker never asks for the full catalog', async () => {
  const tg = await boot();
  const add = tg.doc.querySelectorAll('button').find((b) => b.textContent.trim() === 'Adicionar exercício');
  add.click();
  await flush();
  assert.ok(tg.doc.getElementById('sheet').querySelectorAll('.result').length > 0);
});

test('creation limits and rate limits read in plain Portuguese: custom food, favorite and custom exercise', async () => {
  let reply = { status: 409, code: 'limit_reached' };
  const p = await bootPhase5({
    fetch: async (url, init) => {
      const method = (init && init.method) || 'GET';
      if (url === '/api/capabilities') return jsonRes(200, SQLITE_CAPS);
      if (url === '/api/profile') return jsonRes(404, { error: 'not_found' });
      if (url === '/api/catalog' || url === '/api/catalog?include=nutrition') return jsonRes(200, { account: 'luan', catalog: baseCatalog() });
      if (url === '/api/foods/custom' && method === 'GET') return jsonRes(200, { foods: [], favorites: [] });
      if (url === '/api/plan' && method === 'GET') {
        return jsonRes(200, {
          plan: { id: 1, name: 'Ficha', sessions: [{ id: 10, name: 'Upper A', sortOrder: 0, exercises: [] }] },
          exercisesCatalog: [], muscleGroups: ['Peito', 'Ombro'],
        });
      }
      if (method === 'POST' && (url === '/api/foods/custom' || url === '/api/foods/favorites' || url === '/api/exercises')) {
        return jsonRes(reply.status, { status: 'rejected', code: reply.code });
      }
      throw new Error('unexpected ' + method + ' ' + url);
    },
  });
  const LIMIT = /Você chegou ao limite de itens\. Apague alguns antes de criar novos\./;
  const RATE = /Muitas tentativas seguidas\. Aguarde um pouco e tente de novo\./;

  p.doc.getElementById('tab-food').click();
  await flush();
  p.doc.getElementById('btn-custom-foods').click();
  await flush();
  const submitFood = async () => {
    p.doc.getElementById('p5-food-name').input('Whey isolado');
    p.doc.getElementById('p5-food-kcal').input('120');
    p.doc.getElementById('p5-food-protein').input('25');
    p.doc.getElementById('p5-food-carbs').input('2');
    p.doc.getElementById('p5-food-fat').input('1');
    p.doc.getElementById('p5-submit-food').click();
    await flush();
  };
  p.doc.getElementById('p5-open-food-form').click();
  await submitFood();
  assert.match(p.view.textContent, LIMIT);
  assert.equal(p.view.querySelector('.p5-error').getAttribute('role'), null, 'no live role on a redrawn paragraph');
  assert.match(p.doc.getElementById('sr-announcer').textContent, LIMIT, 'spoken through the fixed live region');
  reply = { status: 429, code: 'rate_limited' };
  await submitFood();
  assert.match(p.view.textContent, RATE);
  reply = { status: 422, code: 'invalid_text' };
  await submitFood();
  assert.match(p.view.textContent, /Há caracteres inválidos no texto\. Revise e tente de novo\./);

  reply = { status: 409, code: 'limit_reached' };
  p.doc.getElementById('p5-open-fav-form').click();
  p.doc.getElementById('p5-fav-name').input('Shake pós');
  p.view.querySelector('.p5-fav-food').input('Banana prata');
  p.doc.getElementById('p5-submit-fav').click();
  await flush();
  assert.match(p.view.textContent, LIMIT);
  reply = { status: 429, code: 'rate_limited' };
  p.doc.getElementById('p5-submit-fav').click();
  await flush();
  assert.match(p.view.textContent, RATE);

  reply = { status: 409, code: 'limit_reached' };
  p.doc.getElementById('tab-workout') && p.doc.getElementById('tab-workout').click();
  await flush();
  p.doc.getElementById('btn-edit-plan').click();
  await flush();
  findBtn(p.view, '+ Adicionar exercício').click();
  findBtn(p.view, '+ Novo exercício').click();
  p.doc.getElementById('p5-new-ex-name').input('Elevação lateral cabo');
  p.doc.getElementById('p5-new-ex-group').change('Ombro');
  findBtn(p.view, 'Criar e adicionar').click();
  await flush();
  assert.match(p.view.textContent, LIMIT);
  reply = { status: 429, code: 'rate_limited' };
  findBtn(p.view, 'Criar e adicionar').click();
  await flush();
  assert.match(p.view.textContent, RATE);
});

test('screen messages carry no live role: redrawn alerts were re-announced, the app has one fixed live region', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
  for (const file of ['phase5-ui.js', 'phase6-ui.js', 'plan-share.js', 'league-challenges.js', 'league-social.js']) {
    assert.doesNotMatch(read(file), /role: 'alert'/, file);
  }
  // import.js keeps one alert: the "create exercise" error, inserted empty and filled in place.
  assert.equal((read('import.js').match(/role: 'alert'/g) || []).length, 1);
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /<div id="sr-announcer" class="sr-only" role="status" aria-live="polite" aria-atomic="true"><\/div>/);
});
