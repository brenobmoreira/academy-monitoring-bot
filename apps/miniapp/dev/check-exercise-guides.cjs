'use strict';

// node apps/miniapp/dev/check-exercise-guides.cjs [playwright] [existing screenshot directory] [scenario]
// Builds the Shape PWA with stageShape into a new temporary directory and opens it in local Chrome or WebKit.
// SHAPE_TEST_BROWSER=webkit selects the Playwright WebKit build; use comma-separated scenario names.
// SHAPE_TEST_SCREENS=375x667xlight,320x680xdark overrides the two default viewports.
// Files and API are answered in memory: no account, real network, service worker or server write.
// Each scenario runs on its own context and reports alone, so a missing piece does not hide the rest.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const repo = path.resolve(__dirname, '..', '..', '..');
const origin = 'https://shape.test';
const base = '/shape/';
const query = 'rosca martelo halter';
const sample = require('./sample-catalog.json');
const { exercises } = require(path.join(repo, 'services/agent/src/agent/data/exercises.shape-br.json'));
// The same public dictionary stageShape embeds and the server lists. Never an account's catalog.
const dictionary = exercises.map(({ slug, name, group, secondary, equipment, aliasesPt, aliasesEn }) =>
  ({ slug, name, group, secondary, equipment, aliases: [...aliasesPt, ...aliasesEn] }));
const superiorA = sample.plan.filter(row => row.s === sample.plan[0].s);
const api = {
  '/api/catalog': { account: 'demo', catalog: { ...sample, view: 'workout' } },
  '/api/profile': {
    name: 'Demo', supportsProfileWrite: true, goals: {},
    onboarding: { needsOnboarding: false, completed: true },
  },
  '/api/capabilities': { authMode: 'multi', storage: 'sqlite', features: { plan: true } },
  '/api/exercises/catalog': { exercises: dictionary },
  '/api/plan': {
    plan: { name: 'Minha Ficha', sessions: [{ name: superiorA[0].s, exercises: superiorA.map(row => ({
      name: row.e, muscleGroup: row.g, setsTarget: 2, repsMin: 8, repsMax: 10, rirTarget: 1, restSeconds: 90,
    })) }] },
    exercisesCatalog: sample.ex.map(([name, muscleGroup]) => ({ name, muscleGroup })),
    muscleGroups: [...new Set(sample.ex.map(([, group]) => group))],
  },
};

function workoutLimits() {
  return { sets: 20, exercises: 30, bytes: 65536, techniques: true };
}

function checkPackage(root) {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const core = html.indexOf('<script src="src/core.js"');
  const guides = html.indexOf('<script src="exercise-guides.js"');
  assert.ok(guides > core && core >= 0, 'index.html deve carregar exercise-guides.js depois de src/core.js');
  assert.ok(!html.includes('dev/voice-stub.js'), 'O pacote não deve carregar dev/voice-stub.js');
  const source = fs.readFileSync(path.join(root, 'exercise-guides.js'));
  assert.ok(!source.includes('/* CATALOG */'), 'stageShape deve trocar /* CATALOG */[] pelo dicionário');
  assert.ok(source.includes(JSON.stringify(dictionary)), 'exercise-guides.js deve embutir exatamente o dicionário público');
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  const files = JSON.parse(sw.match(/^const FILES = (.+);$/m)[1]);
  const entry = files.find(([name]) => name === 'exercise-guides.js');
  assert.ok(entry, 'exercise-guides.js deve entrar no precache offline');
  assert.equal(entry[1], 'sha256-' + createHash('sha256').update(source).digest('base64'), 'Integridade do guia no sw.js');
}

async function checkWidth(page, stage) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return Math.max(doc.scrollWidth, document.body.scrollWidth) - doc.clientWidth;
  });
  assert.ok(overflow <= 1, `${stage}: overflow horizontal de ${overflow}px`);
}

function literal(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The guide button of `name` inside `scope`: the class the spec names and an accessible name for it. */
function guideButton(scope, name) {
  return scope.locator('.exercise-guide-btn')
    .and(scope.getByRole('button', { name: new RegExp('^Ver (execução|músculos) de ' + literal(name) + '$') }));
}

async function boot(page) {
  await page.goto(origin + base + '?mode=standalone');
  await page.locator('#daily-entry button').waitFor();
  await page.locator('.pl-intro').waitFor({ state: 'detached' });
  const size = await page.evaluate(() => window.ShapeExerciseGuides && window.ShapeExerciseGuides.library.length);
  assert.equal(size, dictionary.length, 'exercise-guides.js do pacote deve carregar o dicionário inteiro');
}

function catalogResponse(page) {
  return page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/api/exercises/catalog'))
    .then(response => response.finished());
}

async function inspectGuide(page, title, stage) {
  const dialog = page.locator('dialog.exercise-guide[open]');
  await dialog.waitFor();
  assert.equal(await dialog.count(), 1, `${stage}: um único guia aberto`);
  const state = await dialog.evaluate(el => ({ modal: el.matches(':modal'), inside: el.contains(document.activeElement) }));
  assert.ok(state.modal, `${stage}: o guia deve abrir como modal`);
  assert.ok(state.inside, `${stage}: o foco deve entrar no guia`);
  await page.getByRole('dialog', { name: title, exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).waitFor();
  const poses = dialog.locator('.exercise-poses svg');
  assert.equal(await poses.count(), 2, `${stage}: duas ilustrações em .exercise-poses`);
  for (const i of [0, 1]) {
    const box = await poses.nth(i).boundingBox();
    assert.ok(box && box.width >= 48 && box.height >= 48, `${stage}: ilustração ${i + 1} sem tamanho visível`);
  }
  await checkWidth(page, stage + ' com guia');
  const outside = await dialog.evaluate(el => {
    const frame = el.getBoundingClientRect();
    const found = [];
    if (frame.left < -1 || frame.right > innerWidth + 1) found.push(`guia em ${Math.round(frame.left)}..${Math.round(frame.right)}px`);
    for (const node of [el, ...el.querySelectorAll('*')]) {
      const r = node.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const name = node.tagName.toLowerCase() + (node.getAttribute('class') ? '.' + node.getAttribute('class').trim().split(/\s+/).join('.') : '');
      if (r.left < frame.left - 1 || r.right > frame.right + 1) found.push(name + ' passa da borda do guia');
      if (/auto|scroll/.test(getComputedStyle(node).overflowX) && node.scrollWidth > node.clientWidth + 1) found.push(name + ' rola na horizontal');
    }
    return found;
  });
  assert.deepEqual(outside, [], `${stage}: conteúdo do guia estoura a largura`);
  await checkContrast(dialog, stage);
}

/** Text against the first opaque background up to the dialog; any CSS color goes through a 1px canvas. */
async function checkContrast(dialog, stage) {
  const ratios = await dialog.evaluate(el => {
    const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
    if (!ctx) return [];
    const rgba = color => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const lum = c => {
      const f = v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
    };
    return [['h2', 3], ['ol li', 4.5]].map(([selector, min]) => {
      const node = el.querySelector(selector);
      let bg = null;
      for (let n = node; n && !bg; n = n === el ? null : n.parentElement) {
        const c = rgba(getComputedStyle(n).backgroundColor);
        if (c[3] >= 250) bg = c;
      }
      if (!node || !bg) return { selector, min, ratio: null };
      const fg = rgba(getComputedStyle(node).color);
      const mixed = fg.slice(0, 3).map((v, i) => v * fg[3] / 255 + bg[i] * (1 - fg[3] / 255));
      const [a, b] = [lum(mixed), lum(bg)].sort((x, y) => y - x);
      return { selector, min, ratio: Math.round((a + 0.05) / (b + 0.05) * 100) / 100 };
    });
  });
  for (const { selector, min, ratio } of ratios) {
    if (ratio === null) console.warn(`  aviso: ${stage}: contraste de ${selector} não medido (sem fundo opaco)`);
    else assert.ok(ratio >= min, `${stage}: contraste de ${selector} ${ratio}:1, mínimo ${min}:1`);
  }
}

async function assertFocus(page, locator, stage) {
  const handle = await locator.elementHandle();
  const back = await page.waitForFunction(el => el === document.activeElement, handle, { timeout: 2000 })
    .then(() => true, () => false);
  if (back) return;
  const active = await page.evaluate(() => document.activeElement ? document.activeElement.outerHTML.slice(0, 160) : 'nenhum');
  assert.fail(`${stage}: o foco devia voltar ao botão do guia, está em ${active}`);
}

/** Opens the guide twice from `opener`, closing once by "Fechar" and once by Escape. */
async function openAndClose(page, env, opener, title, stage, preserved) {
  for (const how of ['Fechar', 'Escape']) {
    const step = `${stage} (${how})`;
    await opener.click();
    await inspectGuide(page, title, step);
    if (how === 'Fechar') await env.shot(stage);
    if (how === 'Escape') await page.keyboard.press('Escape');
    else await page.locator('dialog.exercise-guide[open]').getByRole('button', { name: 'Fechar', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('dialog.exercise-guide[open]'));
    await assertFocus(page, opener, step);
    await preserved(step);
    assert.deepEqual(env.writes, [], `${step}: abrir o guia não grava nada`);
  }
}

async function openCard(page, env) {
  await boot(page);
  const card = page.locator('.card.is-open', { has: page.locator('.card-name', { hasText: /^Supino reto com barra$/ }) });
  const inputs = card.locator('.step-input');
  await inputs.nth(0).fill('47,5');
  await inputs.nth(1).fill('9');
  await checkWidth(page, 'cartão');
  await openAndClose(page, env, guideButton(card, 'Supino reto com barra'), 'Supino Reto Barra', 'cartão', async step => {
    assert.equal(await card.count(), 1, `${step}: o cartão continua aberto`);
    assert.equal(await inputs.nth(0).inputValue(), '47,5', `${step}: carga preservada`);
    assert.equal(await inputs.nth(1).inputValue(), '9', `${step}: repetições preservadas`);
  });
}

async function trainingFocus(page, env) {
  await boot(page);
  await page.locator('.card.is-open .focus-enter').first().click();
  const focus = page.locator('dialog.training-focus');
  await focus.locator('.focus-title', { hasText: /^Supino reto com barra$/ }).waitFor();
  const inputs = focus.locator('.focus-set .step-input');
  await inputs.nth(0).fill('43');
  await inputs.nth(1).fill('11');
  await checkWidth(page, 'foco');
  await openAndClose(page, env, guideButton(focus, 'Supino reto com barra'), 'Supino Reto Barra', 'foco', async step => {
    assert.equal(await page.locator('#app[data-training-focus] dialog.training-focus[open]').count(), 1, `${step}: o modo foco continua aberto`);
    assert.equal(await inputs.nth(0).inputValue(), '43', `${step}: carga preservada`);
    assert.equal(await inputs.nth(1).inputValue(), '11', `${step}: repetições preservadas`);
  });
  // The kept values are the ones the set records.
  await focus.locator('.focus-confirm').click();
  const rest = page.locator('#app[data-focus-rest]');
  await rest.locator('.focus-clock').waitFor();
  await rest.locator('.rest-skip:visible').click();
  await rest.waitFor({ state: 'detached' });
  await focus.locator('.focus-exit').click();
  await focus.waitFor({ state: 'detached' });
  const card = page.locator('.card.is-open').first().locator('.step-input');
  assert.equal(await card.nth(0).inputValue(), '43', 'Carga confirmada no foco');
  assert.equal(await card.nth(1).inputValue(), '11', 'Repetições confirmadas no foco');
}

async function workoutPicker(page, env) {
  await boot(page);
  const cards = page.locator('#view .card');
  const total = await cards.count();
  const sheet = page.locator('#sheet');
  await Promise.all([
    catalogResponse(page),
    page.locator('.add-ex').click(),
  ]);
  await sheet.waitFor();
  assert.ok(env.catalogHits > 0, 'Adicionar exercício deve consultar /api/exercises/catalog');
  const search = sheet.locator('input[type="search"]');
  await search.fill(query);
  const names = sheet.locator('.result > span:first-child');
  const result = sheet.locator('.result', { has: page.locator('span', { hasText: /^Rosca Martelo Halter$/ }) });
  await result.waitFor();
  const listed = await names.allInnerTexts();
  const scroll = await sheet.evaluate(el => el.scrollTop);
  await checkWidth(page, 'busca');
  await openAndClose(page, env, guideButton(sheet, 'Rosca Martelo Halter'), 'Rosca Martelo Halter', 'busca', async step => {
    assert.ok(await sheet.isVisible(), `${step}: a folha Adicionar exercício continua aberta`);
    assert.equal(await sheet.locator('#sheet-title').innerText(), 'Adicionar exercício');
    assert.equal(await search.inputValue(), query, `${step}: busca preservada`);
    assert.deepEqual(await names.allInnerTexts(), listed, `${step}: resultados preservados`);
    assert.equal(await sheet.evaluate(el => el.scrollTop), scroll, `${step}: rolagem preservada`);
    assert.equal(await cards.count(), total, `${step}: ver o guia não adiciona o exercício`);
  });
  await result.click();
  await sheet.waitFor({ state: 'hidden' });
  assert.equal(await cards.count(), total + 1, 'O toque no resultado adiciona um exercício');
  const added = page.locator('.card.is-open', { has: page.locator('.card-name', { hasText: /^Rosca Martelo Halter$/ }) });
  assert.equal(await added.count(), 1, 'Rosca Martelo Halter entra aberta na ficha');
  assert.equal(await guideButton(added, 'Rosca Martelo Halter').count(), 1, 'O exercício adicionado também tem guia');
  await checkWidth(page, 'exercício adicionado');
}

async function variationJourney(page, env) {
  env.api['/api/capabilities'] = { ...api['/api/capabilities'], features: { plan: true, progress: true } };
  env.api['/api/exercises/history'] = { sessions: [] };
  const histories = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/exercises/history') histories.push(url.searchParams.get('name'));
  });
  await boot(page);
  const cards = page.locator('#view .card');
  const before = await cards.locator('.card-name').allTextContents();
  await Promise.all([
    catalogResponse(page),
    page.locator('.add-ex').click(),
  ]);
  const sheet = page.locator('#sheet');
  const input = sheet.locator('input[type=search]');
  await input.fill('búlgaro com halteres');
  const opener = guideButton(sheet, 'Agachamento Búlgaro');
  const dialog = page.locator('dialog.exercise-guide[open]');
  const variants = dialog.locator('.guide-variants');
  const variant = 'Agachamento Búlgaro com Barra';
  const previewBar = async () => {
    await opener.click();
    await variants.click();
    assert.equal(await variants.getAttribute('aria-expanded'), 'true');
    assert.equal(await dialog.locator('.guide-variant').count(), 3);
    const bar = dialog.getByRole('button', { name: 'Ver ' + variant, exact: true });
    await bar.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await checkWidth(page, 'lista de variações');
    await env.shot('variacoes');
    await bar.click();
    await inspectGuide(page, variant, 'variação com barra');
    await assertFocus(page, dialog.locator('h2'), 'troca de variação');
    await env.shot('barra');
  };
  await previewBar();
  assert.deepEqual(histories, [], 'Ver outras variações não consulta o histórico');
  await dialog.getByRole('button', { name: 'Histórico', exact: true }).click();
  await dialog.locator('.guide-history:not([aria-busy])').waitFor();
  assert.deepEqual(histories, [variant], 'Histórico da variação escolhida');
  await page.keyboard.press('Escape');
  assert.equal(await input.inputValue(), 'búlgaro com halteres');
  assert.deepEqual(await cards.locator('.card-name').allTextContents(), before);
  await assertFocus(page, opener, 'fechar após comparar');
  await previewBar();
  await dialog.getByRole('button', { name: 'Mostrar na busca' }).click();
  assert.equal(await input.inputValue(), variant);
  const first = sheet.locator('.result').first();
  await assertFocus(page, first, 'voltar à busca com a variação escolhida');
  assert.equal(await first.locator('span').first().textContent(), variant);
  assert.deepEqual(await cards.locator('.card-name').allTextContents(), before);
  await first.click();
  await sheet.waitFor({ state: 'hidden' });
  assert.deepEqual(await cards.locator('.card-name').allTextContents(), [...before, variant]);
}

async function savedVariantHistory(page, env) {
  const alternatives = ['Supino reto com halteres', 'Supino Reto Halter'];
  const saved = page.viewportSize().width < 360 ? alternatives : [...alternatives].reverse();
  const ex = sample.ex.filter(([name]) => !/supino reto.*halter/i.test(name));
  env.api['/api/catalog'] = { account: 'demo', catalog: { ...sample, view: 'workout',
    ex: [...ex, ...saved.map(name => [name, 'Peito'])] } };
  env.api['/api/capabilities'] = { ...api['/api/capabilities'], features: { plan: true, progress: true } };
  env.api['/api/exercises/history'] = { sessions: [] };
  const history = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/exercises/history') history.push(url.searchParams.get('name'));
  });
  await boot(page);
  await Promise.all([
    catalogResponse(page),
    page.locator('.add-ex').click(),
  ]);
  const sheet = page.locator('#sheet'), input = sheet.locator('input[type=search]');
  const dialog = page.locator('dialog.exercise-guide[open]');
  for (const name of alternatives) {
    await input.fill('supino reto smith');
    await guideButton(sheet, 'Supino Reto Smith').click();
    await dialog.locator('.guide-variants').click();
    const choices = dialog.locator('.guide-variant').filter({ hasText: /^Supino reto (com halteres|halter)Halter/i });
    assert.deepEqual(await choices.locator(':scope > span:last-child').evaluateAll(nodes => nodes.map(n => n.firstChild.textContent)),
      [...alternatives].reverse(), 'Oferecer as duas grafias, primeiro a canônica');
    await dialog.getByRole('button', { name: 'Ver ' + name, exact: true }).click();
    assert.equal(await dialog.locator('h2').textContent(), name);
    await dialog.getByRole('button', { name: 'Histórico', exact: true }).click();
    await dialog.locator('.guide-history:not([aria-busy])').waitFor();
    assert.equal(history.at(-1), name);
    await dialog.locator('.guide-locate').click();
    assert.equal(await input.inputValue(), name);
    const first = sheet.locator('.result').first();
    assert.equal(await first.locator('span').first().textContent(), name);
    await assertFocus(page, first, 'mesma grafia para busca e histórico');
  }
  assert.deepEqual(history, alternatives);
}

async function planEditor(page, env) {
  await boot(page);
  await page.locator('#btn-edit-plan').click();
  const session = page.locator('.p5-session-card').first();
  await session.waitFor();
  const rows = session.locator('.p5-ex-name');
  const before = await rows.allInnerTexts();
  assert.deepEqual(before, superiorA.map(row => row.e), 'Ficha simulada carregada no editor');
  await Promise.all([
    catalogResponse(page),
    session.getByRole('button', { name: '+ Adicionar exercício', exact: true }).click(),
  ]);
  const search = session.locator('.p5-picker-search');
  await search.fill(query);
  const list = session.locator('.p5-picker-list');
  const item = list.locator('.p5-picker-item', { has: page.locator('.p5-picker-name', { hasText: /^Rosca Martelo Halter$/ }) });
  await item.waitFor();
  const listed = await list.locator('.p5-picker-name').allInnerTexts();
  await checkWidth(page, 'editor de plano');
  await openAndClose(page, env, guideButton(list, 'Rosca Martelo Halter'), 'Rosca Martelo Halter', 'editor de plano', async step => {
    assert.ok(await search.isVisible(), `${step}: a busca do editor continua aberta`);
    assert.equal(await search.inputValue(), query, `${step}: busca preservada`);
    assert.deepEqual(await list.locator('.p5-picker-name').allInnerTexts(), listed, `${step}: resultados preservados`);
    assert.deepEqual(await rows.allInnerTexts(), before, `${step}: ver o guia não adiciona o exercício`);
  });
  await item.click();
  await search.waitFor({ state: 'detached' });
  assert.deepEqual(await rows.allInnerTexts(), [...before, 'Rosca Martelo Halter'], 'O toque no item adiciona à sessão');
}

async function guideVariants(page, env) {
  await boot(page);
  await Promise.all([
    catalogResponse(page),
    page.locator('.add-ex').click(),
  ]);
  const sheet = page.locator('#sheet');
  const search = sheet.locator('input[type="search"]');
  for (const [term, slug] of [['supino inclinado barra', 'supino-inclinado-barra'],
    ['chin up', 'barra-fixa-supinada'], ['glute bridge', 'ponte-de-gluteo'],
    ['arnold press', 'desenvolvimento-arnold'], ['dumbbell preacher curl', 'rosca-scott-halter'],
    ['rope pushdown', 'triceps-pulley-corda'], ['side plank', 'prancha-lateral'], ['hollow hold', 'abdominal-canoa'],
    ['butterfly sit up', 'abdominal-borboleta'], ['supino reto smith', 'supino-reto-smith'],
    ['rosca punho', 'rosca-punho'], ['prancha copenhagen', 'prancha-copenhagen'],
    ['agachamento pêndulo', 'agachamento-pendulo'], ['suspensão na barra', 'suspensao-na-barra']]) {
    const row = dictionary.find(item => item.slug === slug);
    await search.fill(term);
    const opener = guideButton(sheet, row.name);
    await opener.click();
    const dialog = page.getByRole('dialog', { name: row.name, exact: true });
    await dialog.waitFor();
    await inspectGuide(page, row.name, term);
    const hold = ['prancha-lateral', 'abdominal-canoa', 'prancha-copenhagen', 'suspensao-na-barra'].includes(slug);
    assert.deepEqual(await dialog.locator('.exercise-poses figcaption').allInnerTexts(),
      hold ? ['Preparação', 'Sustentação'] : ['Início', 'Movimento'], row.name);
    if (slug === 'barra-fixa-supinada') assert.match(await dialog.innerText(), /palmas para você/);
    assert.equal(await dialog.locator('.exercise-poses [stroke="var(--accent)"]').count(), 0);
    assert.ok(await dialog.locator('.exercise-info').isVisible(), 'Mapa visível sem abrir outros controles');
    if (['rosca-punho', 'prancha-copenhagen', 'supino-reto-smith'].includes(slug)) {
      await env.shot(slug);
      await dialog.getByRole('button', { name: 'Ver movimento' }).click();
      const frame = dialog.locator('.guide-animation');
      const start = await frame.innerHTML();
      const slider = dialog.getByRole('slider');
      await slider.fill('50');
      const mid = await frame.innerHTML();
      await slider.fill('100');
      const end = await frame.innerHTML();
      assert.equal(new Set([start, mid, end]).size, 3, slug + ' tem uma trajetória contínua');
      assert.doesNotMatch(mid + end, /NaN|Infinity|undefined/);
      await dialog.getByRole('button', { name: 'Reproduzir' }).click();
      await dialog.getByRole('button', { name: 'Pausar' }).click();
      await dialog.getByRole('button', { name: 'Comparar posições' }).click();
    }
    await dialog.locator('.shape-body').waitFor();
    if (slug === 'supino-inclinado-barra') {
      await dialog.locator('[data-muscle="peito"][data-level="3"]').first().waitFor();
      for (const group of ['ombros', 'triceps']) {
        await dialog.locator(`[data-muscle="${group}"][data-level="1"]`).first().waitFor();
      }
      assert.equal(await dialog.locator('.muscle-key strong').first().innerText(), 'Peito');
      await env.shot('supino');
      await dialog.getByRole('button', { name: 'Músculos', exact: true }).click();
      await dialog.locator('.guide-anatomy').evaluate(img => img.decode());
      const viewer = dialog.locator('.shape-mv');
      await viewer.locator('canvas').waitFor();
      await checkWidth(page, 'anatomia');
      await env.shot('anatomia');
      await viewer.getByRole('button', { name: 'Costas' }).click();
      await viewer.getByRole('button', { name: 'Costas' }).and(viewer.locator('[aria-pressed="true"]')).waitFor();
      await viewer.getByRole('button', { name: 'Frente' }).click();
      await dialog.getByRole('button', { name: 'Execução', exact: true }).click();
    }
    assert.match(await dialog.innerText(), new RegExp(literal(row.group)));
    await page.keyboard.press('Escape');
    await assertFocus(page, opener, row.name);
    assert.equal(await search.inputValue(), term);
  }
}

async function lateCatalog(page, editor) {
  await boot(page);
  if (editor) await page.locator('#btn-edit-plan').click();
  const host = page.locator(editor ? '.p5-session-card' : '#sheet').first();
  const add = editor ? host.getByRole('button', { name: '+ Adicionar exercício', exact: true }) : page.locator('.add-ex');
  const search = host.locator('input[type="search"]');
  const extra = { name: 'Rosca Martelo Halter Especial', group: 'Bíceps', equipment: 'halter', aliases: [] };
  // Hold the response until the offline result has opened its modal. Observe parsing
  // independently of network completion, since fetch can finish before the app reads JSON.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/exercises/catalog', async route => {
    await gate;
    await route.fulfill({ json: { exercises: [...dictionary, extra] } });
  }, { times: 1 });
  await page.evaluate(() => {
    const parse = window.ShapeCore.exerciseLibrary;
    window.ShapeCore.exerciseLibrary = function (data) {
      const result = parse(data);
      window.ShapeCore.exerciseLibrary = parse;
      window.catalogParsed = result.length;
      return result;
    };
  });
  const opener = guideButton(host, 'Rosca Martelo Halter');
  try {
    await add.click();
    await search.fill(query);
    await opener.click();
    await page.locator('dialog.exercise-guide[open]').waitFor();
  } finally {
    release();
  }
  await page.waitForFunction(size => window.catalogParsed === size, dictionary.length + 1);
  await page.keyboard.press('Escape');
  await assertFocus(page, opener, 'Resposta durante o guia');
  assert.equal(await search.inputValue(), query);
  assert.equal(await host.getByText(extra.name, { exact: true }).count(), 0);
  // The response must still be available on the next opening, even before another fetch.
  await page.route('**/api/exercises/catalog', route => route.fulfill({ json: {} }));
  if (editor) await host.locator('.p5-picker-head button').click();
  else await page.keyboard.press('Escape');
  await add.click();
  await search.fill(query);
  await host.getByText(extra.name, { exact: true }).waitFor();
}

async function lateWorkoutCatalog(page) { await lateCatalog(page, false); }
async function latePlanCatalog(page) { await lateCatalog(page, true); }

function trainingDay() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

async function checkConfirmButton(focus, stage) {
  const box = await focus.locator('.focus-confirm').evaluate(button => {
    const { top, bottom, height, left, right, width } = button.getBoundingClientRect();
    const panel = button.closest('.focus-panel');
    const style = getComputedStyle(panel);
    const gutters = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    // Also measure the panel, since the footer and button can shrink together.
    const expectedWidth = Math.max(button.parentElement.clientWidth, panel.clientWidth - gutters);
    const midX = (left + right) / 2;
    const midY = (top + bottom) / 2;
    // Probe the straight edges closely and keep corner probes inside the 16px radius.
    const points = [
      ['centro', midX, midY], ['esquerda', left + 2, midY], ['direita', right - 2, midY],
      ['topo', midX, top + 2], ['base', midX, bottom - 2],
      ['superior esquerdo', left + 7, top + 7], ['superior direito', right - 7, top + 7],
      ['inferior esquerdo', left + 7, bottom - 7], ['inferior direito', right - 7, bottom - 7],
    ];
    const blocked = points.filter(([, x, y]) => !button.contains(document.elementFromPoint(x, y)))
      .map(([name]) => name);
    return { top, bottom, height, left, right, width, expectedWidth,
      screenWidth: innerWidth, screenHeight: innerHeight, blocked };
  });
  const issues = [];
  if (box.top < 0 || box.bottom > box.screenHeight || box.left < 0 || box.right > box.screenWidth) {
    issues.push('cortado na tela');
  }
  if (box.height < 58) issues.push('altura insuficiente');
  if (box.width < box.expectedWidth - 2) issues.push('largura reduzida');
  if (box.blocked.length) issues.push(`coberto em ${box.blocked.join(', ')}`);
  assert.equal(issues.length, 0, `${stage}: botão de confirmação inválido (${issues.join('; ')}) ${JSON.stringify(box)}`);
}

async function confirmButtonGuards(page) {
  await boot(page);
  await page.locator('.card.is-open .focus-enter').first().click();
  const focus = page.locator('dialog.training-focus');
  await focus.locator('.focus-confirm').waitFor();
  await page.evaluate(() => document.fonts.ready);
  await checkConfirmButton(focus, 'botão real');

  for (const [side, reason] of [['left', /\(coberto em esquerda\b/], ['right', /\(coberto em direita\b/]]) {
    // The overlay must be in the modal's top layer to intercept a tap.
    await focus.evaluate((dialog, which) => {
      const rect = dialog.querySelector('.focus-confirm').getBoundingClientRect();
      const cover = document.createElement('div');
      cover.dataset.testCover = which;
      Object.assign(cover.style, {
        position: 'fixed', zIndex: '9999', width: '8px', height: `${rect.height}px`,
        left: `${which === 'left' ? rect.left : rect.right - 8}px`, top: `${rect.top}px`,
      });
      dialog.appendChild(cover);
    }, side);
    try {
      await assert.rejects(() => checkConfirmButton(focus, side), reason);
    } finally {
      await focus.locator('[data-test-cover]').evaluate(el => el.remove());
    }
  }

  const shrink = await page.addStyleTag({ content:
    '.training-focus .focus-footer, .training-focus .focus-confirm { width:160px !important; max-width:160px !important; }'
  });
  try {
    const widths = await focus.locator('.focus-confirm').evaluate(button =>
      [button.parentElement.offsetWidth, button.offsetWidth]);
    assert.deepEqual(widths, [160, 160]);
    await assert.rejects(() => checkConfirmButton(focus, '160px'), /\(largura reduzida\)/);
  } finally {
    await shrink.evaluate(el => el.remove());
  }

  await checkConfirmButton(focus, 'após restaurar');
}

async function rememberDevice(page, env) {
  env.signedOut = true;
  env.api['/api/capabilities'] = { authMode: 'multi', features: { rememberLogin: true } };
  await page.goto(origin + base + '?mode=standalone');
  const checkbox = page.getByRole('checkbox', { name: /Manter conectado por 7 dias/ });
  await checkbox.waitFor();
  assert.equal(await checkbox.isChecked(), false);
  await checkbox.check();
  await checkWidth(page, 'lembrar acesso');
  await env.shot('login');
  await checkbox.uncheck();
}

async function longSeries(page, env) {
  const plan = sample.plan.map(row => ({ ...row, l: '', p: '1×8' }));
  env.api['/api/catalog'] = { account: 'demo', catalog: { ...sample, today: trainingDay(), workoutLimits: workoutLimits(), plan, view: 'workout' } };
  await boot(page);
  const card = page.locator('.workout-card').first();
  const row = card.locator('.work-row:visible');
  const pills = card.locator('.set-pill');
  const confirm = card.locator('.confirm-set-btn');
  const isInTrail = async which => {
    await which.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    return which.evaluate(el => {
      const box = el.getBoundingClientRect(), frame = el.parentElement.getBoundingClientRect();
      return box.left >= frame.left - 1 && box.right <= frame.right + 1 &&
        box.width >= 43 && box.height >= 43;
    });
  };
  await row.locator('.series-extra summary').click();
  await row.locator('.drop-count').selectOption('19');
  assert.equal(await pills.count(), 20);
  await checkWidth(page, 'vinte séries');
  await pills.last().click();
  assert.equal(await row.getAttribute('aria-label'), 'Série 20 de 20');
  await assertFocus(page, row.locator('.step-input').first(), 'editar série 20');
  await row.locator('.step-input').first().fill('5');
  await row.locator('.step-input').nth(1).fill('8');
  assert.equal(await isInTrail(pills.last()), true, 'S20 deve continuar à vista durante a edição');
  assert.equal(await confirm.textContent(), 'Voltar à série 1');
  await env.shot('editar-vinte');
  await confirm.click();
  assert.equal(await isInTrail(pills.first()), true, 'a série atual precisa reaparecer após voltar');
  assert.equal(await row.getAttribute('aria-label'), 'Série 1 de 20');
  assert.equal(await card.locator('.set-pill.is-done').count(), 0);
  for (let i = 0; i < 19; i++) {
    assert.equal(await row.count(), 1);
    await row.locator('.step-input').first().fill(String(40 - i));
    await row.locator('.step-input').nth(1).fill('8');
    await confirm.click();
    assert.equal(await isInTrail(pills.nth(i + 1)), true, 'após S' + (i + 1) + ' a próxima precisa ficar visível');
    assert.equal(await card.locator('.set-pill.is-done').count(), i + 1);
    assert.equal(await page.locator('#rest-bar').isVisible(), false);
  }
  assert.equal(await row.locator('.step-input').first().inputValue(), '5');
  assert.equal(await row.locator('.step-input').nth(1).inputValue(), '8');
  await checkWidth(page, 'último drop');
  await env.shot('ultimo-drop');
  await confirm.click();
  const final = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.startsWith('shape-miniapp:v2:w:'));
    return JSON.parse(localStorage.getItem(key)).cards[0].sets;
  });
  assert.equal(final.length, 20);
  assert.ok(final.every(set => set._v3Confirmed === true), 'Confirmar o último drop conclui as vinte séries');
  assert.equal(final[19].kg, '5');
  assert.deepEqual(env.writes, []);
}

// The short iPhone viewport revealed a dock overlap with the real-world
// combination of a long prescription, previous load, techniques and a guide.
async function firstScreen(page, env) {
  const plan = sample.plan.map((row, index) => index ? row : {
    ...row, e: 'Agachamento livre', g: 'Quadríceps', p: '2×6–10 · RIR 0–1 · 150 s', l: '45 kg × 7',
  });
  env.api['/api/catalog'] = { account: 'demo', catalog: { ...sample, today: trainingDay(), workoutLimits: workoutLimits(), plan, view: 'workout' } };
  await boot(page);
  await page.evaluate(() => document.fonts.ready);
  const controls = await page.evaluate(() => {
    const dock = document.querySelector('#dock').getBoundingClientRect();
    return ['#daily-entry button', '#today-summary', '.card.is-open .confirm-set-btn'].map(selector => {
      const el = document.querySelector(selector);
      const box = el.getBoundingClientRect();
      const accessible = [box.left + 4, box.left + box.width / 2, box.right - 4].every(x =>
        el.contains(document.elementFromPoint(x, box.top + box.height / 2)));
      return { selector, accessible, height: box.height, clearance: dock.top - box.bottom };
    });
  });
  for (const { selector, accessible, height, clearance } of controls) {
    assert.ok(height >= 44, selector + ' mede ' + height + ' px');
    assert.ok(clearance >= 4, selector + ' a ' + clearance + ' px do rodapé');
    assert.ok(accessible, selector + ' não pode ficar coberto');
  }
  await checkWidth(page, 'primeira série');
  await env.shot('inicio');
  const card = page.locator('.card.is-open').first();
  const row = card.locator('.work-row:visible');
  const confirm = card.locator('.confirm-set-btn');
  await card.locator('.set-pill').nth(1).tap();
  await row.locator('.step-input').first().fill('40');
  await row.locator('.step-input').nth(1).fill('8');
  assert.equal(await confirm.textContent(), 'Voltar à série 1');
  await confirm.tap();
  assert.equal(await row.getAttribute('aria-label'), 'Série 1 de 2');
  await confirm.tap();
  assert.equal(await card.locator('.set-pill.is-done').count(), 1);
  assert.equal(await row.getAttribute('aria-label'), 'Série 2 de 2');
  assert.equal(await row.locator('.step-input').first().inputValue(), '40');
  assert.equal(await page.locator('#rest-bar').isVisible(), true);
  await env.shot('pendente');
}

async function workoutControls(page, env) {
  const plan = sample.plan.map(row => ({ ...row, l: '', p: '2×8' }));
  env.api['/api/catalog'] = { account: 'demo', catalog: { ...sample, today: trainingDay(), workoutLimits: workoutLimits(), plan, view: 'workout' } };
  await boot(page);
  const card = page.locator('.card').first();
  const options = card.locator('.work-extras');
  await checkWidth(page, 'ficha compacta');
  await env.shot('ficha');
  await card.locator('.focus-tools').evaluate(el => el.scrollIntoView({ block: 'start' }));
  await env.shot('serie');
  assert.equal(await options.locator('.pair-picker').isVisible(), false);
  await options.locator('summary').click();
  await options.locator('.pair-picker').selectOption({ index: 1 });
  await assertFocus(page, options.locator('.pair-picker'), 'dupla');
  await options.locator('summary').click();
  const advanced = card.locator('.series-extra').first();
  await advanced.locator('summary').click();
  await advanced.locator('.drop-count').selectOption('2');
  await assertFocus(page, advanced.locator('.drop-count'), 'quantidade de drops');
  assert.equal(await card.locator('.set-technique').count(), 3);
  await checkWidth(page, 'dupla e drops');
  await advanced.locator('.drop-count').selectOption('0');
  await card.locator('.focus-enter').click();
  const focus = page.locator('dialog.training-focus');
  const inputs = focus.locator('.focus-set .step-input');
  const first = await focus.locator('.focus-title').innerText();
  await inputs.nth(0).fill('40');
  await inputs.nth(1).fill('8');
  await focus.locator('.focus-confirm').click();
  const second = await focus.locator('.focus-title').innerText();
  assert.notEqual(first, second);
  assert.equal(await inputs.nth(0).inputValue(), '');
  assert.ok((await focus.locator('.focus-label').first().textContent()).includes(second));
  await inputs.nth(0).fill('12');
  await inputs.nth(1).fill('10');
  await checkConfirmButton(focus, 'segundo exercício da dupla');
  await env.shot('dupla');
  await focus.locator('.focus-confirm').click();
  await focus.locator('.rest-skip').click();
  assert.equal(await focus.locator('.focus-title').innerText(), first);
  assert.equal(await inputs.nth(0).getAttribute('placeholder'), '40');
}

async function progressionWithTechniques(page, env) {
  await page.setViewportSize({ width: 320, height: 568 });
  await progression(page, env, true);
}

async function progression(page, env, techniques = false) {
  const today = trainingDay();
  const date = new Date(Date.parse(today) - 3 * 86400000).toISOString().slice(0, 10);
  const next = { kg: 62.5, reps: 8, kind: 'load', why: '10 reps com RIR 2 nas duas últimas sessões' };
  const plan = sample.plan.map((row, i) => i ? row : { ...row, lastWork: { date, next } });
  const catalog = { ...sample, today, plan, view: 'workout' };
  if (techniques) catalog.workoutLimits = workoutLimits();
  env.api['/api/catalog'] = { account: 'demo', catalog };
  await boot(page);
  const card = page.locator('.card.is-open').first();
  await card.locator('.suggest[data-state="ready"]').waitFor();
  assert.equal(await card.locator('.suggest-target').textContent(), '62,5 kg × 8');
  await card.locator('.focus-enter').click();
  const focus = page.locator('dialog.training-focus');
  const chip = focus.locator('.suggest-chip');
  assert.match(await chip.textContent(), /Subir carga/);
  assert.ok((await chip.textContent()).includes(next.why));
  await page.evaluate(() => document.fonts.ready);
  await checkConfirmButton(focus, 'abertura');
  await env.shot('sugestao');
  const viewport = page.viewportSize();
  for (const [width, height] of [[360, 640], [320, 568]]) {
    await page.setViewportSize({ width, height });
    await checkConfirmButton(focus, `${width}×${height}`);
    assert.ok(await chip.locator('.suggest-why').evaluate(el =>
      el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1));
  }
  await chip.click();
  await focus.locator('.suggest[data-state="applied"]').waitFor();
  await checkConfirmButton(focus, '320×568 após aplicar');
  const inputs = focus.locator('.focus-set .step-input');
  assert.equal(await inputs.nth(0).inputValue(), '62,5');
  assert.equal(await inputs.nth(1).inputValue(), '8');
  assert.equal(await page.locator('#app[data-focus-rest]').count(), 0);
  assert.ok(await focus.locator('.focus-confirm').isVisible());
  await checkWidth(page, 'sugestão no foco');
  if (techniques) {
    await focus.locator('.focus-rir summary').click();
    await inputs.nth(2).fill('2');
    const drop = focus.locator('.focus-drop');
    await drop.scrollIntoViewIfNeeded();
    await drop.click({ trial: true });
    const confirm = await focus.locator('.focus-confirm').boundingBox();
    const last = await drop.boundingBox();
    assert.ok(last.y + last.height <= confirm.y, 'o último controle não fica atrás da confirmação');
    await checkConfirmButton(focus, 'com RIR expandido e drop set visível');
    await checkWidth(page, 'técnicas em tela curta');
  }
  await page.setViewportSize(viewport);
  await inputs.nth(1).fill('7');
  await focus.locator('.focus-exit').click();
  await focus.waitFor({ state: 'detached' });
  assert.equal(await card.locator('.step-input').nth(1).inputValue(), '7');
  assert.equal(await card.locator('.suggest[data-state="ready"]').count(), 0);
}

async function progressInsights(page, env) {
  const today = trainingDay();
  const ago = n => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);
  const monday = (new Date(today).getUTCDay() + 6) % 7;
  const exercise = sample.plan[0].e;
  env.api['/api/catalog'] = { account: 'demo', catalog: { ...sample, today, view: '' } };
  env.api['/api/capabilities'] = { ...api['/api/capabilities'], features: { progress: true } };
  env.api['/api/progress'] = {
    today,
    weeklyConsistency: [3, 2, 0, 3, 1].map((workouts, i) => ({
      weekStart: ago(monday + 7 * (4 - i)), workouts, strengthTarget: 4,
    })),
    prs: [{ exercise, muscleGroup: 'Peito', bestKg: 62.5, bestReps: 8, bestE1rm: 79.17, date: ago(1) }],
  };
  const history = env.api['/api/exercises/history'] = {
    name: exercise,
    sessions: [1, 8, 15].map(n => ({ date: ago(n), work: [{ kg: 62.5, reps: 8, rir: 2 }] })),
  };
  await boot(page);
  await page.locator('#btn-progress').click();
  const weekly = page.locator('.p5-week-insight');
  await weekly.waitFor();
  assert.match(await weekly.innerText(), /8 treinos nas últimas 4 semanas completas/);
  assert.match(await weekly.innerText(), /3 das 4 semanas/);
  await checkWidth(page, 'frequência semanal');
  await weekly.scrollIntoViewIfNeeded();
  await env.shot('frequencia');
  const opener = page.locator('.p5-pr-btn');
  await opener.click();
  const detail = page.locator('.p5-evo');
  const trend = detail.locator('.p5-evo-insight');
  await trend.waitFor();
  assert.match(await trend.innerText(), /Mesma marca em 3 sessões/);
  assert.match(await trend.innerText(), /62,5 kg × 8/);
  assert.ok(await detail.locator('.p5-evo-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await env.shot('evolucao');
  await detail.locator('.p5-evo-close').click();
  await assertFocus(page, opener, 'Saída da evolução');
  history.sessions[0].source = 'import_hevy';
  await opener.click();
  await detail.locator('.p5-evo-list').waitFor();
  assert.equal(await trend.count(), 0, 'não reutilizar uma comparação com histórico incomparável');
  assert.equal(await detail.locator('.p5-evo-list li').count(), 3);
}

async function personalRecords(page, env) {
  const today = trainingDay();
  const ago = n => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);
  const exercise = sample.plan[0].e;
  const records = {
    e1rm: { kg: 80, reps: 8, e1rm: 101.33, date: ago(2) },
    load: { kg: 90, reps: 1, date: ago(400) },
    reps: { kg: 50, reps: 15, date: ago(20), source: 'import_hevy' },
  };
  env.api['/api/catalog'] = { account: 'demo', catalog: { ...sample, today, view: '' } };
  env.api['/api/capabilities'] = { ...api['/api/capabilities'], features: { progress: true } };
  env.api['/api/progress'] = { today, prs: [
    { exercise, muscleGroup: 'Peito', bestKg: 80, bestReps: 8, bestE1rm: 101.33, date: ago(2), records },
  ] };
  env.api['/api/exercises/history'] = { name: exercise, sessions: [
    { date: ago(2), work: [{ kg: 80, reps: 8 }] },
    { date: ago(20), work: [{ kg: 50, reps: 15 }] },
    { date: ago(400), work: [{ kg: 90, reps: 1 }] },
  ] };
  await boot(page);
  await page.locator('#btn-progress').click();
  const opener = page.locator('.p5-pr-btn');
  await opener.click();
  const detail = page.locator('.p5-evo');
  await detail.locator('.p5-evo-list').waitFor();
  const values = await detail.locator('.p5-evo-record dd').allTextContents();
  assert.equal(values.length, 3);
  assert.match(values[0], /101,3 kg · 80 kg × 8/);
  assert.ok(values[1].startsWith('90 kg × 1') && values[1].endsWith(ago(400).slice(0, 4)));
  assert.match(values[2], /15 reps com 50 kg .*Hevy/);
  await checkWidth(page, 'recordes');
  assert.ok(await detail.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await env.shot('recordes');
  await page.setViewportSize({ width: 568, height: 320 });
  const last = detail.locator('.p5-evo-list li').last();
  await last.scrollIntoViewIfNeeded();
  assert.ok(await last.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight + 1));
  assert.ok(await detail.locator('.p5-evo-close').evaluate(el => el.getBoundingClientRect().top >= 0));
  await detail.locator('.p5-evo-close').click();
  await assertFocus(page, opener, 'Saída dos recordes');
}

async function guideHistory(page, env) {
  env.api['/api/capabilities'] = { ...api['/api/capabilities'], features: { plan: true, progress: true } };
  env.api['/api/exercises/history'] = {
    name: 'Supino Reto Barra', sessions: [{ date: '2026-12-01', work: [{ kg: 35, reps: 9 }] }],
  };
  await boot(page);
  await page.locator('.card.is-open .focus-enter').first().click();
  const focus = page.locator('dialog.training-focus');
  const weight = focus.locator('.focus-set .step-input').first();
  await weight.fill('42');
  await env.shot('foco');
  await focus.locator('.focus-title button').click();
  const guide = page.locator('dialog.exercise-guide');
  assert.equal(env.historyHits || 0, 0, 'Sem tráfego de histórico até o toque');
  await guide.getByRole('button', { name: 'Histórico', exact: true }).click();
  await guide.locator('.p5-evo-list').waitFor();
  assert.match(await guide.locator('.p5-evo-list').innerText(), /35.*9/);
  await checkWidth(page, 'histórico no guia');
  await env.shot('historico');
  await guide.getByRole('button', { name: 'Execução', exact: true }).click();
  await guide.locator('.exercise-poses').waitFor();
  await guide.getByRole('button', { name: 'Histórico', exact: true }).click();
  assert.equal(env.historyHits, 1);
  await page.keyboard.press('Escape');
  assert.equal(await weight.inputValue(), '42');
  await focus.locator('.focus-exit').click();
  await page.locator('.add-ex').click();
  const sheet = page.locator('#sheet');
  const groups = sheet.getByRole('button', { name: 'Músculos', exact: true });
  await groups.click();
  await sheet.locator('.ex-picker-chips:visible .chip').filter({ hasText: /Peito/ }).first().click();
  await sheet.getByRole('button', { name: /Músculos · 1/ }).click();
  await sheet.locator('.ex-picker-row .exercise-mini').first().waitFor();
  assert.equal(await sheet.getByText('Supino Reto Barra', { exact: true }).count(), 0, 'Já está na ficha pelo apelido');
  await env.shot('busca');
  assert.equal(await sheet.locator('.ex-picker-chips:visible').count(), 0);
  await sheet.locator('.ex-picker-row .exercise-guide-btn').first().click();
  await guide.getByRole('button', { name: 'Músculos', exact: true }).click();
  await guide.locator('.shape-mv canvas').waitFor();
  await env.shot('mapa');
  await page.keyboard.press('Escape');
  assert.ok(await sheet.getByRole('button', { name: /Músculos · 1/ }).isVisible());
  assert.deepEqual(env.writes, []);
}

async function coachingPilot(page, env) {
  env.api['/api/capabilities'] = { authMode: 'multi', storage: 'sqlite', features: {
    pilotManagement: true, coaching: true, offerSurvey: true,
  } };
  env.api['/api/catalog'] = { account: 'demo', catalog: { ...sample, view: '' } };
  const sheet = page.locator('#sheet');
  const click = text => sheet.getByRole('button', { name: text, exact: true }).click();
  const code = 'Abcdefghij1234567890_X-y';
  const link = { name: 'Dani Exemplo', scope: 'training', id: 'ficticio', side: 'student', expiresAt: 1814492400 };
  env.pilot = { calls: [], responses: {
    '/api/coaching/overview': { role: null, links: [] },
    '/api/coaching/preview': { name: link.name, scope: link.scope, expiresAt: 1814492400 },
    '/api/coaching/grant': link,
    '/api/coaching/revoke': { ok: true },
    '/api/coaching/detail': { link, checkins: [], weeks: [
      { start: '2026-11-16', end: '2026-11-22', count: 0 }, { start: '2026-11-23', end: '2026-11-29', count: 2 },
      { start: '2026-11-30', end: '2026-12-06', count: 2 }, { start: '2026-12-07', end: '2026-12-13', count: 1 },
    ] },
  } };
  env.api['/api/pilot/interest'] = { response: null, priceCents: 1990 };
  await boot(page);
  assert.deepEqual(env.pilot.calls, []);
  await page.locator('.account-avatar').click();
  await page.locator('#btn-pilot').click();
  await click('Tenho um convite');
  await sheet.locator('.pilot-code').fill(code);
  await click('Conferir código');
  await sheet.locator('.pilot-alias').waitFor();
  await checkWidth(page, 'Autorização individual');
  await sheet.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
  await env.shot('consentimento');
  await sheet.locator('.pilot-alias').fill('Aluno');
  await click('Autorizar acompanhamento');
  assert.equal(env.pilot.calls.length, 2);
  await sheet.locator('.pilot-consent').check();
  env.pilot.responses['/api/coaching/overview'].links = [link];
  await click('Autorizar acompanhamento');
  await click('Treino · Dani Exemplo');
  await sheet.locator('.pilot-weeks').waitFor();
  assert.deepEqual(env.pilot.calls[2].body, { code, name: link.name, scope: link.scope, alias: 'Aluno', consent: true });
  await checkWidth(page, 'Contagens do acompanhamento');
  await env.shot('acesso');
  await click('Encerrar acesso');
  env.pilot.responses['/api/coaching/overview'].links = [];
  await click('Confirmar encerramento');
  await click('Pesquisa de assinatura');
  await sheet.locator('.pilot-consent').waitFor();
  await checkWidth(page, 'Pesquisa de assinatura');
  await env.shot('pesquisa');
  await click('Fechar');
  assert.equal(await sheet.locator('.pilot-alias').count(), 0);
  assert.ok(await page.evaluate(token => !JSON.stringify(localStorage).includes(token), code));
  assert.deepEqual(env.pilot.calls.map(c => c.name), ['overview', 'preview', 'grant', 'overview', 'detail', 'revoke', 'overview']);
  assert.ok(env.pilot.calls.every(c => c.owner === 'demo'));
}

async function shapingWeek(page, env) {
  env.api['/api/capabilities'] = { authMode: 'multi', storage: 'sqlite', features: { shapingWeek: true, progress: true } };
  env.api['/api/catalog'] = { account: 'demo', catalog: { ...sample, view: '' } };
  env.api['/api/shaping/week'] = {
    today: '2026-12-13', days: [0, 1, 0, 2, 0, 0, 0, 2, 3, 2, 0, 1, 0, 0], strengthTarget: 3, weekWorkouts: 2,
  };
  await boot(page);
  await page.locator('#shape').click();
  assert.ok(!env.weekHits);
  const sheet = page.locator('#sheet');
  await sheet.getByText('Como foi minha semana?').click();
  const segment = sheet.locator('.week-focus');
  await segment.getByText('Treino', { exact: true }).click();
  assert.equal(env.weekHits, 1);
  assert.match(await sheet.innerText(), /2 treinos/);
  await checkWidth(page, 'Semana em treino');
  await sheet.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
  await env.shot('treino');
  await sheet.getByText('Lembrar este foco').click();
  await sheet.getByText('Fechar').click();
  await page.locator('#shape').click();
  await sheet.getByText('Como foi minha semana?').click();
  await segment.waitFor();
  assert.equal(await segment.locator('[aria-pressed=true]').innerText(), 'Treino');
  await sheet.getByText('Esquecer meu foco').click();
  await segment.getByText('Refeições', { exact: true }).click();
  await sheet.locator('summary').click();
  await checkWidth(page, 'Semana em refeições');
  await env.shot('origem');
  await sheet.getByText('Abrir Refeição').click();
  await page.locator('#meal-search').waitFor();
}

async function labelRecipe(page, env) {
  env.api['/api/capabilities'] = { authMode: 'multi', storage: 'sqlite', features: { customFoods: true, foodTools: true, foodPortions: true } };
  env.api['/api/catalog'] = { account: 'demo', catalog: {
    ...sample, view: '', foods: ['Bebida de teste'], units: ['g', 'ml'], fu: ['ml'],
    fv: [[0, 0, 100, 120, 20, 6, 2, null, null]], foodBarcodes: { '00036000291452': 'Bebida de teste' },
    fav: ['Bolo de teste'], recipeMacros: { 'Bolo de teste': { kcal: 70, protein: 1, carbs: 12, fat: 2 } },
  } };
  env.api['/api/foods/custom'] = { foods: [], favorites: [] };
  await boot(page);
  await page.locator('#tab-food').click();
  const trigger = page.locator('#open-label-reader');
  await trigger.waitFor();
  await checkWidth(page, 'Refeição');
  await env.shot('prato');
  await trigger.click();
  const code = page.locator('#meal-barcode');
  await code.fill('036000291452');
  await code.press('Enter');
  await page.locator('#meal-code-confirm').waitFor();
  assert.match(await page.locator('#sheet').innerText(), /Bebida de teste/);
  await checkWidth(page, 'Código de barras');
  await page.locator('#sheet').evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
  await env.shot('leitor');
  await page.locator('#meal-code-confirm').click();
  const qty = page.locator('.qty-row input');
  await qty.fill('100');
  await page.getByRole('button', { name: 'Pôr no prato' }).click();
  assert.match(await page.locator('#meal-nutrition').innerText(), /120 kcal/);
  await page.locator('#plate-to-recipe').click();
  await page.locator('#p5-fav-servings').fill('2');
  await page.locator('#p5-fav-name').fill('Receita de teste');
  assert.match(await page.locator('#recipe-preview').innerText(), /60 kcal/);
  await checkWidth(page, 'Receita');
  await env.shot('receita');
  await page.locator('.p5-back-btn').click();
  await page.getByRole('button', { name: 'Favorita', exact: true }).click();
  await page.locator('button.fav').click();
  await page.getByRole('button', { name: 'Menos meia porção' }).click();
  assert.match(await page.locator('#meal-nutrition').innerText(), /155 kcal/);
  await checkWidth(page, 'Meia porção');
  await env.shot('meia');
}

// Two actual documents share storage and one login. The server reply is held
// in the second document until storage events have delivered the first edit.
async function sharedDraft(page, env) {
  const sessionKey = 'shape-standalone:session:v1';
  const snapshot = {
    account: 'demo', loginId: 'same-login',
    catalog: { ...sample, today: trainingDay(), view: 'workout' },
  };
  const init = ({ sessionKey, snapshot }) => {
    if (location.protocol !== 'https:') return;
    if (!localStorage.getItem(sessionKey)) localStorage.setItem(sessionKey, JSON.stringify(snapshot));
    window.mockConnected = false;
    Object.defineProperty(navigator, 'onLine', { get: () => window.mockConnected });
    const real = window.fetch;
    window.fetch = (url, init) => url !== '/api/catalog' ? real.call(window, url, init)
      : new Promise(resolve => {
        window.finishCatalog = status => resolve(new Response(JSON.stringify(status === 200 ? snapshot : { code: 'session' }),
          { status, headers: { 'Content-Type': 'application/json' } }));
      });
    window.nextDraft = '';
    window.addEventListener('storage', event => {
      if (event.key && event.key.startsWith('shape-miniapp:v2:w:')) window.nextDraft = event.newValue;
    });
  };
  await page.addInitScript(init, { sessionKey, snapshot });
  await boot(page);
  const weight = page.locator('.card.is-open .step-input').first();
  const inspect = () => page.evaluate(() => {
    const keys = Object.keys(localStorage).filter(key => key.startsWith('shape-miniapp:v2:w:'));
    if (keys.length === 1) return localStorage.getItem(keys[0]);
    return null;
  });
  for (const [status, kg] of [[200, '21'], [401, '59']]) {
    if (status === 401) {
      const card = page.locator('.card.is-open').first();
      await card.locator('.work-row .step-input').nth(1).fill('8');
      await card.locator('.confirm-set-btn').click();
      await page.locator('#rest-bar .rest-skip').click();
      await card.locator('.set-pill').first().click();
    }
    const other = await page.context().newPage();
    await other.addInitScript(init, { sessionKey, snapshot });
    await boot(other);
    const old = await other.locator('.card.is-open .step-input').first().inputValue();
    assert.equal(old, status === 200 ? '' : '21');
    await other.evaluate(() => {
      window.mockConnected = true;
      window.dispatchEvent(new Event('online'));
    });
    await other.waitForFunction(() => !!window.finishCatalog);
    await weight.fill(kg);
    const expected = await inspect();
    assert.equal(JSON.parse(expected).cards[0].sets[0].kg, kg);
    await other.waitForFunction(s => window.nextDraft === s, expected);
    if (status === 401) {
      await other.getByRole('button', { name: 'Ajustar série 2', exact: true }).first().tap();
      const shown = other.locator('.card.is-open .work-row:visible').first();
      assert.match(await shown.getAttribute('aria-label'), /^Série 2/);
      assert.equal(await inspect(), expected, 'Só abrir a segunda série sobrescreveu a carga de outra aba');
    }
    await other.evaluate(code => window.finishCatalog(code), status);
    if (status === 200) {
      await other.locator('.account-avatar:not(.is-offline)').waitFor();
      await other.locator('#tab-food').click();
      await other.locator('#tab-workout').click();
    } else {
      await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).locked === true, sessionKey);
      await page.locator('.card.is-open').waitFor({ state: 'detached' });
    }
    await other.close();
    assert.equal(await inspect(), expected, 'Autenticação ou navegação da outra aba alterou o rascunho');
  }
}

async function run(browser, screen, scenario, root = staged) {
  const { width, height, colorScheme, reducedMotion } = screen;
  const tag = `${width}-${colorScheme}`;
  const context = await browser.newContext({
    viewport: { width, height }, colorScheme, reducedMotion, isMobile: true, hasTouch: true,
    serviceWorkers: 'block', locale: 'pt-BR',
  });
  const env = { api: { ...api }, writes: [], errors: [], missing: [], catalogHits: 0, shot: async () => {} };
  context.setDefaultTimeout(12000);
  context.on('weberror', event => env.errors.push(event.error().stack || event.error().message));
  context.on('console', message => {
    if (message.type() !== 'error') return;
    if (env.signedOut && message.location().url === origin + '/api/catalog' &&
        message.text().includes('401 (Unauthorized)')) return;
    env.errors.push(message.text());
  });
  const page = await context.newPage();
  try {
    if (context.routeWebSocket) await context.routeWebSocket(/.*/, socket => socket.close());
    await context.route('**/*', route => serve(route, env, root));
    if (out) env.shot = name => page.screenshot({ path: path.join(out, `${tag}-${scenario.name}-${name.replace(/\s+/g, '-')}.png`) });
    await scenario(page, env);
    assert.deepEqual(env.missing, [], 'Arquivos ausentes no pacote');
    assert.deepEqual(env.writes, [], 'Nenhuma gravação no servidor');
    assert.deepEqual(env.errors, [], 'Erros no navegador');
  } catch (error) {
    if (out) await page.screenshot({ path: path.join(out, `${tag}-${scenario.name}-erro.png`) }).catch(() => {});
    error.message += [env.errors, env.missing, env.writes].some(list => list.length)
      ? '\n  ' + JSON.stringify({ erros: env.errors, ausentes: env.missing, gravações: env.writes }) : '';
    throw error;
  } finally {
    await context.close();
  }
}

let staged;
let out = '';
function serve(route, env, root) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== origin) return route.abort();
  const p = url.pathname.startsWith(base) ? url.pathname.slice(base.length - 1) : url.pathname;
  if (p.startsWith('/api/')) {
    if (env.pilot && request.method() === 'POST' && env.pilot.responses[p] && !url.search) {
      env.pilot.calls.push({ name: p.split('/').pop(), body: request.postDataJSON(), owner: request.headers()['x-shape-account'] });
      return route.fulfill({ json: env.pilot.responses[p] });
    }
    if (request.method() !== 'GET') {
      env.writes.push(request.method() + ' ' + p);
      return route.fulfill({ json: {} });
    }
    if (p === '/api/exercises/catalog') env.catalogHits++;
    if (p === '/api/exercises/history') env.historyHits = (env.historyHits || 0) + 1;
    if (p === '/api/shaping/week') env.weekHits = (env.weekHits || 0) + 1;
    if (env.signedOut && p === '/api/catalog') return route.fulfill({ status: 401, json: { code: 'session' } });
    return route.fulfill({ json: env.api[p] || {} });
  }
  const file = path.resolve(root, p === '/' ? 'index.html' : decodeURIComponent(p.slice(1)));
  if (!url.pathname.startsWith(base) || !file.startsWith(root + path.sep) ||
      !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    if (url.pathname !== '/favicon.ico') env.missing.push(url.pathname);
    return route.fulfill({ status: 404, body: '' });
  }
  return route.fulfill({ path: file });
}

async function main() {
  const playwright = require(process.argv[2] || 'playwright');
  out = process.argv[3] || '';
  const only = process.argv[4];
  const screens = process.env.SHAPE_TEST_SCREENS ? process.env.SHAPE_TEST_SCREENS.split(',').map(value => {
    const match = /^(\d{3,4})x(\d{3,4})x(light|dark)$/.exec(value);
    assert.ok(match, 'Tela inválida: ' + value);
    return { width: Number(match[1]), height: Number(match[2]), colorScheme: match[3], reducedMotion: 'reduce' };
  }) : [
    { width: 320, height: 680, colorScheme: 'dark', reducedMotion: 'reduce' },
    { width: 390, height: 844, colorScheme: 'light', reducedMotion: 'no-preference' },
  ];
  if (out) assert.ok(fs.statSync(out, { throwIfNoEntry: false })?.isDirectory(), 'Informe uma pasta de capturas existente');
  const scenarios = [sharedDraft, firstScreen, workoutControls, longSeries, progression, progressionWithTechniques, confirmButtonGuards, progressInsights, personalRecords, openCard, trainingFocus, workoutPicker, planEditor,
        guideVariants, variationJourney, savedVariantHistory, guideHistory, lateWorkoutCatalog, latePlanCatalog, rememberDevice, labelRecipe, shapingWeek, coachingPilot]
    .filter(s => !only || only.split(',').includes(s.name));
  assert.ok(scenarios.length, 'Cenário desconhecido: ' + only);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'shape-guias-'));
  staged = path.join(temp, 'shape');
  const failures = [];
  let browser;
  try {
    const { stageShape } = await import(pathToFileURL(path.join(repo, 'scripts', 'stage-shape.mjs')).href);
    const release = await stageShape(staged);
    checkPackage(staged);
    console.log('PWA', release.slice(0, 12), 'com guias e dicionário de', dictionary.length, 'exercícios');
    const engine = process.env.SHAPE_TEST_BROWSER || 'chromium';
    assert.ok(engine === 'chromium' || engine === 'webkit', 'Use chromium ou webkit');
    browser = await playwright[engine].launch(engine === 'chromium' ? { channel: 'chrome' } : {});
    console.log(engine, browser.version());
    for (const screen of screens) {
      for (const scenario of scenarios) {
        const label = `${scenario.name} ${screen.width}x${screen.height} ${screen.colorScheme}`;
        try {
          await run(browser, screen, scenario);
          console.log('OK', label);
        } catch (error) {
          failures.push(label);
          console.error('FALHOU', label + '\n ', error.message);
        }
      }
    }
  } finally {
    if (browser) await browser.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
  const total = screens.length * scenarios.length;
  console.log(`${total - failures.length}/${total} cenários OK`);
  if (failures.length) process.exitCode = 1;
}

if (require.main === module) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  module.exports = { run, sample, trainingDay, workoutLimits, origin, base };
}
