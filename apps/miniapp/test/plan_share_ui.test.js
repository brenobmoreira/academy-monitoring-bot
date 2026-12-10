'use strict';
/**
 * PR 3C-1 "Compartilhar e importar ficha por link": the `#ficha=CODE` fragment (read once, removed from
 * the address bar, kept until login), the share flow (preview, privacy highlights, link, revoke), the
 * import flow (full preview, explicit tap, undo) and the capability / offline gates. Synthetic data only.
 */
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { boot, storageWith, SAMPLE, slide } = require('./app_harness');
const P = require('../src/plan-share.js');

const CODE = 'ABCDEFGHJKMN';
const LINK_ORIGIN = 'https://shape.example.test';
const EVIL = '<img src=x onerror=alert(1)>';
const REQ_ID_RE = /^[A-Za-z0-9_-]{8,}$/;

async function flush(turns = 14) {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
}

const jsonRes = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const SNAPSHOT = {
  name: 'Upper/Lower 4x',
  sessions: [
    {
      name: 'Upper A',
      exercises: [
        { name: 'Supino Reto', muscleGroup: 'Peito', setsTarget: 4, repsMin: 6, repsMax: 10, rirTarget: 2, restSeconds: 120 },
        { name: EVIL, muscleGroup: 'Costas', setsTarget: 3, repsMin: 8, repsMax: 12, rirTarget: null, restSeconds: null },
      ],
    },
    { name: 'Lower A', exercises: [{ name: 'Agachamento Livre', muscleGroup: 'Quadríceps', setsTarget: null, repsMin: null, repsMax: null, rirTarget: null, restSeconds: null }] },
  ],
};
const DRAFT = {
  snapshot: SNAPSHOT,
  digest: 'd'.repeat(64),
  warnings: [{ code: 'no_range', session: 'Lower A', exercise: 'Agachamento Livre', message: 'Agachamento Livre ficou sem faixa de séries e repetições.' }],
  privacyWarnings: [],
};
const CREATED = { id: 'share-1', code: CODE, createdAt: 1_800_000_000, expiresAt: 1_800_000_000 + 30 * 86400, snapshot: SNAPSHOT, warnings: [], privacyWarnings: [] };
const LISTED = { id: 'share-1', name: 'Upper/Lower 4x', createdAt: 1_800_000_000, expiresAt: 1_800_000_000 + 30 * 86400, importCount: 2 };
const IMPORTED = { plan: { id: 'plan-new', name: 'Upper/Lower 4x' }, previousPlanId: 'plan-old', replayed: false };

const CATALOG = Object.assign({}, SAMPLE, { view: '' });

beforeEach(() => P.clearPending({ sessionStorage: storageWith() }));

async function bootPlanShare({ planShare = true, hash = '', onLine = true, replies = {}, shares = [], telegram = null } = {}) {
  const calls = [];
  const navigator = { onLine, clipboard: { writeText: async () => {} } };
  const windowListeners = {};
  const replaceCalls = [];
  const sessionStorage = storageWith();
  let list = shares.slice();
  const fetch = async (url, init) => {
    const method = (init && init.method) || 'GET';
    calls.push({ url, method, body: init && init.body, headers: init && init.headers });
    const custom = replies[`${method} ${url}`];
    if (custom) return custom();
    if (url === '/api/capabilities') return jsonRes(200, { authMode: 'multi', features: { plan: true, planShare } });
    if (url.startsWith('/api/catalog')) return jsonRes(200, { account: 'luan', catalog: CATALOG });
    if (url === '/api/profile') return jsonRes(200, { profile: null, onboardingDismissed: true });
    if (url === '/api/plan-shares/draft') return jsonRes(200, DRAFT);
    if (url === '/api/plan-shares' && method === 'GET') return jsonRes(200, { shares: list });
    if (url === '/api/plan-shares' && method === 'POST') { list = [LISTED]; return jsonRes(201, CREATED); }
    if (url.startsWith('/api/plan-shares/') && method === 'DELETE') { list = []; return jsonRes(200, {}); }
    if (url === '/api/plan-shares/preview') return jsonRes(200, { snapshot: SNAPSHOT, warnings: DRAFT.warnings, privacyWarnings: [], expiresAt: CREATED.expiresAt });
    if (url === '/api/plan-shares/import') return jsonRes(200, IMPORTED);
    if (url === '/api/plan/activate') return jsonRes(200, { ok: true });
    return jsonRes(404, { error: 'not_found' });
  };
  const app = await boot({
    telegram,
    hash: hash === null ? undefined : hash, // null: keep the harness default (Telegram start hash)
    storage: storageWith(),
    navigator,
    fetch,
    globals: (ctx) => {
      if (telegram === null) ctx.location.search = '?mode=standalone';
      ctx.location.pathname = '/shape/';
      ctx.location.origin = LINK_ORIGIN;
      ctx.location.href = `${LINK_ORIGIN}/shape/`;
      return {
        ShapePlanShare: P,
        ShapePhase5UI: require('../src/phase5-ui.js'),
        AbortController,
        sessionStorage,
        history: {
          // Like a browser: the address bar really loses the fragment.
          replaceState(...args) {
            replaceCalls.push(args);
            const at = String(args[2]).indexOf('#');
            ctx.location.hash = at < 0 ? '' : String(args[2]).slice(at);
          },
        },
        addEventListener(type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn); },
        removeEventListener() {},
      };
    },
  });
  await flush();
  const doc = app.doc;
  const $ = (id) => doc.getElementById(id);
  const buttons = (text) => doc.querySelectorAll('button').filter((b) => b.textContent === text);
  const button = (text) => buttons(text)[0];
  const text = () => $('view').textContent;
  const setOnline = (value) => {
    navigator.onLine = value;
    (windowListeners[value ? 'online' : 'offline'] || []).forEach((fn) => fn({}));
  };
  const planCalls = () => calls.filter((c) => c.url.startsWith('/api/plan'));
  return { app, calls, doc, $, button, buttons, text, setOnline, replaceCalls, sessionStorage, planCalls, windowListeners, navigator };
}

const importCalls = (calls) => calls.filter((c) => c.url === '/api/plan-shares/import');

test('extractCode reads a code, a link or a fragment and forgives spaces, dashes and case', () => {
  assert.equal(P.extractCode(CODE), CODE);
  assert.equal(P.extractCode('abcd-efgh jkmn'), CODE);
  assert.equal(P.extractCode(`https://shape.example.test/shape/#ficha=${CODE}`), CODE);
  assert.equal(P.extractCode(`#ficha=${CODE}&x=1`), CODE);
  assert.equal(P.extractCode(`?ficha=${CODE.toLowerCase()}`), CODE);
  assert.equal(P.extractCode('ficha=ABC'), '');
  assert.equal(P.extractCode('ABCDEFGHJKM0'), '', '0 and O/I/1 are not in the alphabet');
  assert.equal(P.extractCode(''), '');
  assert.equal(P.extractCode(null), '');
  assert.equal(P.normalizeCode('x'.repeat(40)), '');
});

test('range text never invents numbers', () => {
  assert.equal(P.rangeText(SNAPSHOT.sessions[0].exercises[0]), '4×6–10 · RIR 2 · 120s');
  assert.equal(P.rangeText({ setsTarget: 3, repsMin: 8, repsMax: 8, rirTarget: null, restSeconds: null }), '3×8');
  assert.equal(P.rangeText(SNAPSHOT.sessions[1].exercises[0]), 'sem faixa');
});

test('consumeFromUrl removes only the fragment key, keeps the rest and stores the code', () => {
  const calls = [];
  const win = {
    location: { hash: `#ficha=${CODE}&x=1`, pathname: '/shape/', search: '?mode=standalone' },
    history: { replaceState: (...a) => calls.push(a) },
    sessionStorage: storageWith(),
  };
  assert.equal(P.consumeFromUrl(win), true);
  assert.deepEqual(calls, [[null, '', '/shape/?mode=standalone#x=1']]);
  assert.equal(P.pendingCode(win), CODE);

  const other = { location: { hash: '#v=workout', pathname: '/', search: '' }, history: { replaceState: () => assert.fail('untouched') }, sessionStorage: storageWith() };
  assert.equal(P.consumeFromUrl(other), false);
});

test('a malformed fragment is consumed too and becomes the invalid marker, never a request', () => {
  const calls = [];
  const win = {
    location: { hash: '#ficha=curto', pathname: '/shape/', search: '' },
    history: { replaceState: (...a) => calls.push(a) },
    sessionStorage: storageWith(),
  };
  assert.equal(P.consumeFromUrl(win), true);
  assert.equal(calls[0][2], '/shape/');
  assert.equal(P.pendingCode(win), 'INVALID');
});

test('the link is read at start, removed from the address bar and confirmed (not imported) after login', async () => {
  const t = await bootPlanShare({ hash: `#ficha=${CODE}` });
  assert.ok(t.replaceCalls.length >= 1, 'the fragment is removed with replaceState');
  assert.ok(t.replaceCalls.every((c) => !String(c[2]).includes('ficha')), 'no code is left in the URL');
  assert.match(t.text(), /Ficha recebida/);
  assert.match(t.text(), /Sua ficha atual fica guardada\. Você pode desfazer\./);
  assert.match(t.text(), /Upper\/Lower 4x/);
  assert.match(t.text(), /Upper A/);
  assert.match(t.text(), /sem faixa/);
  const preview = t.calls.find((c) => c.url === '/api/plan-shares/preview');
  assert.deepEqual(JSON.parse(preview.body), { code: CODE });
  assert.equal(importCalls(t.calls).length, 0, 'nothing is imported without a tap');
  assert.equal(t.doc.querySelectorAll('img').length, 0, 'texts from the server are text, never markup');
  assert.ok(t.text().includes(EVIL));
});

test('the confirmation imports once with a stable id, then offers the undo that re-activates the old plan', async () => {
  const t = await bootPlanShare({ hash: `#ficha=${CODE}` });
  t.button('Importar esta ficha').click();
  await flush();
  const [imp] = importCalls(t.calls);
  const body = JSON.parse(imp.body);
  assert.equal(body.code, CODE);
  assert.match(body.id, REQ_ID_RE);
  assert.match(t.text(), /Ficha importada!/);
  assert.match(t.text(), /A anterior ficou guardada/);
  assert.equal(P.pendingCode({ sessionStorage: t.sessionStorage }), '', 'the pending code is cleared after the import');

  t.button('Desfazer importação').click();
  await flush();
  const activate = t.calls.find((c) => c.url === '/api/plan/activate');
  assert.equal(activate.method, 'POST');
  assert.deepEqual(JSON.parse(activate.body), { planId: 'plan-old' });
  assert.equal(t.button('Desfazer importação'), undefined, 'the undo is gone once used');
});

test('an unknown outcome keeps the same request id, so tapping again cannot duplicate', async () => {
  let fail = true;
  const t = await bootPlanShare({
    hash: `#ficha=${CODE}`,
    replies: {
      'POST /api/plan-shares/import': () => (fail ? jsonRes(503, { error: 'unavailable' }) : jsonRes(200, IMPORTED)),
    },
  });
  t.button('Importar esta ficha').click();
  await flush();
  assert.match(t.text(), /não duplica/);
  fail = false;
  t.button('Importar esta ficha').click();
  await flush();
  const ids = importCalls(t.calls).map((c) => JSON.parse(c.body).id);
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
  assert.match(t.text(), /Ficha importada!/);
});

test('a link for a missing/expired/revoked share shows the one generic message and clears the pending code', async () => {
  const t = await bootPlanShare({
    hash: `#ficha=${CODE}`,
    replies: { 'POST /api/plan-shares/preview': () => jsonRes(404, { code: 'share_not_found' }) },
  });
  assert.match(t.text(), /não vale mais/);
  assert.equal(P.pendingCode({ sessionStorage: t.sessionStorage }), '');
  assert.equal(importCalls(t.calls).length, 0);
  assert.ok(t.$('plan-share-code'), 'the person can paste another code');
});

test('an invalid fragment never reaches the server and says so', async () => {
  const t = await bootPlanShare({ hash: '#ficha=curto' });
  assert.match(t.text(), /Este link não é válido/);
  assert.equal(t.calls.filter((c) => c.url.startsWith('/api/plan-shares')).length, 0);
});

test('cancelling the confirmation imports nothing', async () => {
  const t = await bootPlanShare({ hash: `#ficha=${CODE}` });
  t.button('Cancelar').click();
  await flush();
  assert.equal(importCalls(t.calls).length, 0);
  assert.equal(P.pendingCode({ sessionStorage: t.sessionStorage }), '');
});

test('hidden without the planShare capability, even with a link in the URL', async () => {
  const t = await bootPlanShare({ planShare: false, hash: `#ficha=${CODE}` });
  assert.equal(t.button('Importar ficha por código'), undefined);
  assert.equal(t.button('Compartilhar ficha'), undefined);
  assert.equal(t.calls.filter((c) => c.url.startsWith('/api/plan-shares')).length, 0);
  assert.doesNotMatch(t.text(), /Ficha recebida/);
});

test('inside Telegram the feature does not exist (no module, no request)', async () => {
  const t = await bootPlanShare({ telegram: false, hash: null });
  assert.equal(t.button('Importar ficha por código'), undefined);
  assert.equal(t.calls.filter((c) => c.url.startsWith('/api/plan-shares')).length, 0);
});

test('the entry on the workout screen opens the manual import and is disabled while offline', async () => {
  const t = await bootPlanShare();
  const entry = () => t.button('Importar ficha por código');
  assert.ok(entry(), 'expected the entry button');
  assert.equal(entry().hasAttribute('disabled'), false);
  t.setOnline(false);
  assert.equal(entry().hasAttribute('disabled'), true);
  assert.match(t.text(), /sem internet/);
  t.setOnline(true);
  entry().click();
  await flush();
  assert.ok(t.$('plan-share-code'));
  assert.equal(t.calls.filter((c) => c.url.startsWith('/api/plan-shares')).length, 0, 'opening the input asks nothing');
});

test('pasting a link or a code in the manual import opens the same preview', async () => {
  const t = await bootPlanShare();
  t.button('Importar ficha por código').click();
  await flush();
  const input = t.$('plan-share-code');
  t.app.input(input, `https://shape.example.test/shape/#ficha=${CODE.toLowerCase()}`);
  t.button('Ver ficha').click();
  await flush();
  const preview = t.calls.find((c) => c.url === '/api/plan-shares/preview');
  assert.deepEqual(JSON.parse(preview.body), { code: CODE });
  assert.match(t.text(), /Ficha recebida/);

  const bad = await bootPlanShare();
  bad.button('Importar ficha por código').click();
  await flush();
  bad.app.input(bad.$('plan-share-code'), 'não é código');
  bad.button('Ver ficha').click();
  await flush();
  assert.match(bad.text(), /não parece válido/);
  assert.equal(bad.calls.filter((c) => c.url === '/api/plan-shares/preview').length, 0);
});

test('share flow: draft preview, create once, link built from the page, copy and revoke', async () => {
  const t = await bootPlanShare();
  const open = t.button('Compartilhar ficha');
  assert.ok(open, 'expected the share entry when the workout has a session');
  open.click();
  await flush();
  assert.match(t.text(), /O que será enviado/);
  assert.match(t.text(), /Upper A/);
  assert.match(t.text(), /Não vão: cargas/);
  assert.equal(t.doc.querySelectorAll('img').length, 0);
  assert.equal(t.calls.filter((c) => c.url === '/api/plan-shares' && c.method === 'POST').length, 0, 'no link before the tap');

  t.button('Criar link').click();
  await flush();
  const create = t.calls.find((c) => c.url === '/api/plan-shares' && c.method === 'POST');
  assert.deepEqual(JSON.parse(create.body), { digest: DRAFT.digest });
  assert.match(t.text(), new RegExp(CODE));
  assert.match(t.text(), new RegExp(`${LINK_ORIGIN.replace(/[.]/g, '\\.')}/shape/#ficha=${CODE}`));
  assert.match(t.text(), /O código aparece só agora/);

  t.button('Copiar link').click();
  await flush();
  assert.match(t.text(), /Link copiado/);

  t.button('Revogar').click();
  await flush();
  const revokeDeletes = () => t.calls.filter((c) => c.method === 'DELETE' && c.url === '/api/plan-shares/share-1');
  assert.equal(revokeDeletes().length, 0, 'one tap on Revogar only opens the slide-to-confirm');
  const group = t.doc.querySelector('.plan-share-revoke-confirm');
  assert.equal(group.getAttribute('role'), 'group');
  assert.match(group.getAttribute('aria-label'), /Revogar o link de/);
  const thumb = () => t.doc.querySelector('.plan-share-revoke-yes .slide-confirm-thumb');
  thumb().click();
  await flush();
  assert.equal(revokeDeletes().length, 0, 'a tap on the thumb confirms nothing');
  slide(thumb());
  await flush();
  assert.equal(revokeDeletes().length, 1);
  assert.match(t.text(), /Link cancelado/);
});

test('revoke: Voltar backs out, offline sends nothing, a failed request brings the slider back', async () => {
  let fail = true;
  const t = await bootPlanShare({
    shares: [LISTED],
    replies: {
      'DELETE /api/plan-shares/share-1': () => (fail ? jsonRes(500, { code: 'internal' }) : jsonRes(200, { ok: true })),
    },
  });
  t.button('Compartilhar ficha').click();
  await flush();
  const deletes = () => t.calls.filter((c) => c.method === 'DELETE');
  const track = () => t.doc.querySelector('.plan-share-revoke-yes');

  t.button('Revogar').click();
  await flush();
  assert.ok(track());
  t.doc.querySelector('.plan-share-revoke-confirm').querySelectorAll('button').find((b) => b.textContent === 'Voltar').click();
  await flush();
  assert.equal(track(), null);
  assert.equal(deletes().length, 0);

  t.button('Revogar').click();
  await flush();
  t.navigator.onLine = false; // dropped without an 'offline' event reaching the page yet
  slide(track());
  await flush();
  assert.equal(deletes().length, 0, 'offline: nothing sent');
  assert.match(t.text(), /Você está sem internet/);
  t.setOnline(true);
  await flush();

  slide(track());
  await flush();
  assert.equal(deletes().length, 1);
  assert.match(t.text(), /Não consegui cancelar o link/);
  assert.ok(track(), 'the confirmation stays open after a failure');
  assert.equal(track().querySelector('.slide-confirm-thumb').getAttribute('aria-valuenow'), '0', 'slider back at the start');

  fail = false;
  slide(track());
  await flush();
  assert.equal(deletes().length, 2);
  assert.match(t.text(), /Link cancelado/);
  assert.equal(track(), null);
});

test('creating a link reads limit_reached (409) and rate_limited (429) in plain Portuguese', async () => {
  for (const [status, code, re] of [[409, 'limit_reached', /limite de links ativos\. Revogue um para criar outro/], [429, 'rate_limited', /Muitas tentativas seguidas/]]) {
    const t = await bootPlanShare({ replies: { 'POST /api/plan-shares': () => jsonRes(status, { code }) } });
    t.button('Compartilhar ficha').click();
    await flush();
    t.button('Criar link').click();
    await flush();
    assert.match(t.text(), re, code);
  }
});

test('privacy warnings highlight the names that would carry a load and are rendered as text', async () => {
  const flagged = Object.assign({}, DRAFT, { privacyWarnings: [{ field: 'exercise', text: EVIL }] });
  const t = await bootPlanShare({ replies: { 'POST /api/plan-shares/draft': () => jsonRes(200, flagged) } });
  const open = t.button('Compartilhar ficha');
  assert.ok(open, 'expected the share entry when the workout has a session');
  open.click();
  await flush();
  assert.match(t.text(), /parecem ter carga ou medida/);
  assert.equal(t.doc.querySelectorAll('img').length, 0);
  assert.ok(t.doc.querySelectorAll('mark').some((m) => m.textContent === EVIL));
});

test('B1: a plan that changed since the preview reloads it and keeps the reason on screen', async () => {
  let first = true;
  const t = await bootPlanShare({
    replies: {
      'POST /api/plan-shares': () => {
        if (first) { first = false; return jsonRes(409, { code: 'plan_changed' }); }
        return jsonRes(201, CREATED);
      },
    },
  });
  t.button('Compartilhar ficha').click();
  await flush();
  t.button('Criar link').click();
  await flush();
  assert.equal(t.calls.filter((c) => c.url === '/api/plan-shares/draft').length, 2, 'the preview is reloaded');
  assert.match(t.text(), /A ficha mudou desde a prévia/);
  assert.match(t.text(), /O que será enviado/);
  assert.ok(t.button('Criar link'), 'the new preview waits for another tap');
});

test('B2: the undo of an import survives opening the share and import screens again', async () => {
  const t = await bootPlanShare({ hash: `#ficha=${CODE}` });
  t.button('Importar esta ficha').click();
  await flush();
  t.button('Ir para o treino').click();
  await flush();
  assert.ok(t.button('Desfazer importação'), 'the banner is on the workout screen');

  t.button('Compartilhar ficha').click();
  await flush();
  t.button('Voltar').click();
  await flush();
  assert.ok(t.button('Desfazer importação'), 'still there after the share screen');

  t.button('Importar ficha por código').click();
  await flush();
  t.button('Voltar').click();
  await flush();
  assert.ok(t.button('Desfazer importação'), 'still there after the import screen');
});

test('B3: without a previous plan nothing says it was kept and there is no undo', async () => {
  const t = await bootPlanShare({
    hash: `#ficha=${CODE}`,
    replies: { 'POST /api/plan-shares/import': () => jsonRes(200, Object.assign({}, IMPORTED, { previousPlanId: null })) },
  });
  t.button('Importar esta ficha').click();
  await flush();
  assert.match(t.text(), /Ficha importada!/);
  assert.doesNotMatch(t.text(), /anterior ficou guardada/);
  assert.doesNotMatch(t.text(), /Você pode desfazer/);
  assert.equal(t.button('Desfazer importação'), undefined);
  assert.doesNotMatch(t.app.say(), /anterior/);
});

test('B4: signing out forgets a received link, in memory and in sessionStorage', async () => {
  const t = await bootPlanShare({ hash: `#ficha=${CODE}` });
  assert.equal(P.pendingCode({ sessionStorage: t.sessionStorage }), CODE, 'waiting for the tap');
  t.$('btn-logout').click();
  await flush();
  assert.equal(P.pendingCode({ sessionStorage: t.sessionStorage }), '');
  assert.equal(t.sessionStorage.getItem('shape-plan-share:pending'), null);
  assert.equal(importCalls(t.calls).length, 0);
});

test('the module never writes server text as markup', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'plan-share.js'), 'utf8');
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

test('session errors follow the app-wide rule: 401/403 and 409 account lock, a 403 forbidden does not', async () => {
  for (const [status, code, locks] of [[401, 'unauthenticated', true], [403, 'origin', true], [409, 'account', true], [403, 'forbidden', false]]) {
    const t = await bootPlanShare({ replies: { 'POST /api/plan-shares': () => jsonRes(status, { code }) } });
    t.button('Compartilhar ficha').click();
    await flush();
    t.button('Criar link').click();
    await flush();
    assert.equal(!!t.$('standalone-code'), locks, `${status} ${code}`);
  }
});

test('a failed revoke right after creating the link says so (created stage) and is announced', async () => {
  const t = await bootPlanShare({
    replies: { 'DELETE /api/plan-shares/share-1': () => jsonRes(500, { code: 'internal' }) },
  });
  t.button('Compartilhar ficha').click();
  await flush();
  t.button('Criar link').click();
  await flush();
  assert.match(t.text(), /O código aparece só agora/, 'created stage');
  t.button('Revogar').click();
  await flush();
  slide(t.doc.querySelector('.plan-share-revoke-yes'));
  await flush();
  assert.match(t.text(), /Não consegui cancelar o link/);
  const shown = t.doc.querySelector('.plan-share-revoke-error');
  assert.ok(shown, 'shown with the links');
  assert.equal(shown.getAttribute('role'), null);
  assert.match(t.doc.getElementById('sr-announcer').textContent, /Não consegui cancelar o link/);
  assert.equal(t.doc.querySelector('.plan-share-revoke-yes .slide-confirm-thumb').getAttribute('aria-valuenow'), '0');
});

test('Revogar / Voltar keep the reason of the error stage on screen', async () => {
  const t = await bootPlanShare({
    shares: [LISTED],
    replies: { 'POST /api/plan-shares/draft': () => jsonRes(422, { code: 'empty_plan' }) },
  });
  t.button('Compartilhar ficha').click();
  await flush();
  const REASON = /Sua ficha ainda não tem exercícios/;
  assert.match(t.text(), REASON);
  t.button('Revogar').click();
  await flush();
  assert.match(t.text(), REASON);
  t.doc.querySelector('.plan-share-revoke-confirm').querySelectorAll('button').find((b) => b.textContent === 'Voltar').click();
  await flush();
  assert.match(t.text(), REASON);
});

test('focus: the slider thumb when the confirmation opens, Revogar again after Voltar', async () => {
  const t = await bootPlanShare({ shares: [LISTED] });
  t.button('Compartilhar ficha').click();
  await flush();
  t.button('Revogar').click();
  await flush();
  assert.equal(t.doc.activeElement, t.doc.querySelector('.plan-share-revoke-yes .slide-confirm-thumb'));
  t.doc.querySelector('.plan-share-revoke-confirm').querySelectorAll('button').find((b) => b.textContent === 'Voltar').click();
  await flush();
  assert.equal(t.doc.activeElement, t.button('Revogar'));
});

test('the privacy warning has no live role and is announced once, not on every Revogar / Voltar', async () => {
  const flagged = Object.assign({}, DRAFT, { privacyWarnings: [{ field: 'exercise', text: 'Supino 80kg' }] });
  const t = await bootPlanShare({ shares: [LISTED], replies: { 'POST /api/plan-shares/draft': () => jsonRes(200, flagged) } });
  t.button('Compartilhar ficha').click();
  await flush();
  assert.equal(t.doc.querySelector('.plan-share-privacy').getAttribute('role'), null);
  const announcer = t.doc.getElementById('sr-announcer');
  assert.match(announcer.textContent, /Supino 80kg/);
  announcer.textContent = '';
  t.button('Revogar').click();
  await flush();
  t.doc.querySelector('.plan-share-revoke-confirm').querySelectorAll('button').find((b) => b.textContent === 'Voltar').click();
  await flush();
  assert.equal(announcer.textContent, '', 'not spoken again');
});

test('R2 M1: a second identical invalid code is announced again (cleared, then rewritten)', async () => {
  const t = await bootPlanShare();
  t.button('Importar ficha por código').click();
  await flush();
  t.app.input(t.$('plan-share-code'), 'não é código');
  t.button('Ver ficha').click();
  await flush();
  const announcer = t.doc.getElementById('sr-announcer');
  assert.match(announcer.textContent, /não parece válido/);
  t.button('Ver ficha').click();
  await flush();
  assert.equal(announcer.textContent, '', 'cleared first');
  t.app.timers.run(100);
  assert.match(announcer.textContent, /não parece válido/, 'written again');
});

test('R2 B1: "Link copiado." is announced on every copy', async () => {
  const t = await bootPlanShare();
  t.button('Compartilhar ficha').click();
  await flush();
  t.button('Criar link').click();
  await flush();
  t.button('Copiar link').click();
  await flush();
  const announcer = t.doc.getElementById('sr-announcer');
  assert.match(announcer.textContent, /Link copiado/);
  t.button('Copiar link').click();
  await flush();
  assert.equal(announcer.textContent, '', 'cleared first');
  t.app.timers.run(100);
  assert.match(announcer.textContent, /Link copiado/);
});

test('R2 B2: leaving the screen empties the live region', async () => {
  const t = await bootPlanShare();
  t.button('Importar ficha por código').click();
  await flush();
  t.app.input(t.$('plan-share-code'), 'não é código');
  t.button('Ver ficha').click();
  await flush();
  const announcer = t.doc.getElementById('sr-announcer');
  assert.match(announcer.textContent, /não parece válido/);
  t.doc.querySelector('.profile-back-btn').click();
  await flush();
  assert.doesNotMatch(announcer.textContent, /não parece válido/);
});

test('R2 B2: a locked session empties the live region', async () => {
  const t = await bootPlanShare({ replies: { 'POST /api/plan-shares': () => jsonRes(401, { code: 'unauthenticated' }) } });
  t.button('Importar ficha por código').click();
  await flush();
  t.app.input(t.$('plan-share-code'), 'não é código');
  t.button('Ver ficha').click();
  await flush();
  const announcer = t.doc.getElementById('sr-announcer');
  assert.match(announcer.textContent, /não parece válido/);
  t.doc.querySelector('.profile-back-btn').click();
  await flush();
  t.button('Compartilhar ficha').click();
  await flush();
  announcer.textContent = 'Código ABCD-1234'; // whatever this screen last said
  t.button('Criar link').click();
  await flush();
  assert.ok(t.$('standalone-code'), 'locked');
  assert.equal(announcer.textContent, '');
});

test('R2 B4: after a revoke, focus goes to the next Revogar, then to the "Links ativos" title', async () => {
  const OTHER = Object.assign({}, LISTED, { id: 'share-2', name: 'Full Body' });
  const t = await bootPlanShare({
    shares: [LISTED, OTHER],
    replies: {
      'DELETE /api/plan-shares/share-1': () => jsonRes(200, { ok: true }),
      'DELETE /api/plan-shares/share-2': () => jsonRes(200, { ok: true }),
    },
  });
  t.button('Compartilhar ficha').click();
  await flush();
  t.buttons('Revogar')[0].click();
  await flush();
  slide(t.doc.querySelector('.plan-share-revoke-yes'));
  await flush();
  assert.match(t.text(), /Link cancelado/);
  const next = t.doc.querySelector('.plan-share-revoke');
  assert.ok(next);
  assert.equal(t.doc.activeElement, next, 'the next Revogar');

  t.button('Revogar').click();
  await flush();
  slide(t.doc.querySelector('.plan-share-revoke-yes'));
  await flush();
  const title = t.$('plan-share-links-title');
  assert.equal(t.doc.querySelector('.plan-share-revoke'), null);
  assert.equal(title.getAttribute('tabindex'), '-1');
  assert.equal(t.doc.activeElement, title, 'no link left: the title');
});
