/**
 * "Compartilhar ficha" and "Importar ficha por código" (standalone PWA only).
 * The link is `/shape/#ficha=CODE`: the fragment never reaches a server log, is read once and removed
 * from the address bar. Nothing is imported without a tap, and a link gives no access to the app:
 * without an account the code waits until the person signs in. Everything that came from the
 * server (names, texts) is rendered as text, never as markup.
 * Classic script (ES5 syntax) like import.js, so `node --check` and Node tests run it directly.
 *
 * Contract: docs/specs/2026-12-08-bloco3-fotos-progresso-e-social-ligas.md section 5.
 */
(function (root) {
  'use strict';
  // Shared slide-to-confirm (src/slide-confirm.js, loaded first by index.html).
  var SlideConfirm = root.ShapeSlideConfirm || (typeof require === 'function' ? require('./slide-confirm.js') : null);

  var PENDING_KEY = 'shape-plan-share:pending';
  var INVALID = 'INVALID';
  var CODE_RE = /^[A-HJ-NP-Z2-9]{12}$/;
  var OFFLINE_HINT = 'Você está sem internet. Compartilhar e importar voltam quando a conexão voltar.';
  var SCREEN = 'plan_share';
  var KEPT_NOTE = 'Sua ficha atual fica guardada. Você pode desfazer.';
  var NOT_SENT = 'Não vão: cargas, histórico, recordes, peso, metas, dor, notas, textos de prescrição, ' +
    'alternativas nem seu nome.';
  var LINK_ERRORS = {
    share_not_found: 'Este link não vale mais: ele pode estar errado, vencido ou ter sido cancelado. Peça um novo.',
    rate_limited: 'Muitas tentativas seguidas. Espere um minuto e tente de novo.',
    invalid_share: 'Esta ficha não pôde ser lida. Peça um novo link.',
    submission_conflict: 'Este envio já foi usado com outro código. Comece de novo.',
  };
  var SHARE_ERRORS = {
    empty_plan: 'Sua ficha ainda não tem exercícios. Monte a ficha para poder compartilhar.',
    plan_not_shareable: 'Sua ficha tem algo que não dá para enviar ainda. Abra "Editar ficha" e confira nomes e números.',
    plan_changed: 'A ficha mudou desde a prévia. Confira de novo antes de criar o link.',
    share_limit: 'Você já tem 5 links ativos. Revogue um para criar outro.',
    limit_reached: 'Você chegou ao limite de links ativos. Revogue um para criar outro.',
    rate_limited: 'Muitas tentativas seguidas. Espere um minuto e tente de novo.',
  };

  /* the code in the address bar ------------------------------------------------------------------ */

  /** "abcd-efgh jkmn" -> "ABCDEFGHJKMN"; '' when it is not a code. */
  function normalizeCode(raw) {
    var code = String(raw || '').replace(/[\s-]/g, '').toUpperCase();
    return CODE_RE.test(code) ? code : '';
  }

  /** The code out of a pasted code, a full link or a `#ficha=...` fragment; '' when there is none. */
  function extractCode(raw) {
    var text = String(raw || '').trim();
    var at = text.search(/[#?&]ficha=|^ficha=/i);
    if (at >= 0) {
      var value = text.slice(at).replace(/^[#?&]/, '').slice(6).split(/[&#]/)[0];
      try { value = decodeURIComponent(value.replace(/\+/g, ' ')); } catch (e) { /* keep raw */ }
      return normalizeCode(value);
    }
    return normalizeCode(text);
  }

  /** `#ficha=CODE&x=1` -> { value, rest: '#x=1' }; null when the fragment has no `ficha`. */
  function splitFragment(hash) {
    var body = String(hash || '');
    if (body.charAt(0) === '#') body = body.slice(1);
    var value = null;
    var kept = [];
    body.split('&').forEach(function (pair) {
      if (!pair) return;
      var i = pair.indexOf('=');
      var key = i < 0 ? pair : pair.slice(0, i);
      if (key === 'ficha') {
        if (value === null) value = i < 0 ? '' : pair.slice(i + 1);
        return;
      }
      kept.push(pair);
    });
    if (value === null) return null;
    return { value: value, rest: kept.length ? '#' + kept.join('&') : '' };
  }

  var memoryPending = '';

  function readSession(env) {
    try { return env.sessionStorage ? env.sessionStorage.getItem(PENDING_KEY) || '' : ''; } catch (e) { return ''; }
  }

  function pendingCode(env) {
    return memoryPending || readSession(env || root);
  }

  function setPending(env, code) {
    memoryPending = code || '';
    try {
      if (!env.sessionStorage) return;
      if (code) env.sessionStorage.setItem(PENDING_KEY, code);
      else env.sessionStorage.removeItem(PENDING_KEY);
    } catch (e) { /* private mode: the memory copy still works */ }
  }

  function clearPending(env) {
    setPending(env || root, '');
  }

  /**
   * Read `#ficha=CODE` and take it off the address bar at once, so it cannot leak through a
   * screenshot, a copied URL or the history. The code waits (memory + sessionStorage) until a
   * signed-in person sees the confirmation. Returns true when a link was found.
   */
  function consumeFromUrl(env) {
    var win = env || root;
    if (!win || !win.location) return false;
    var parts = splitFragment(win.location.hash);
    if (!parts) return false;
    var code = normalizeCode(decodeSafe(parts.value));
    setPending(win, code || INVALID);
    if (win.history && typeof win.history.replaceState === 'function') {
      try {
        win.history.replaceState(null, '', (win.location.pathname || '/') + (win.location.search || '') + parts.rest);
      } catch (e) { /* restricted history */ }
    }
    return true;
  }

  function decodeSafe(value) {
    try { return decodeURIComponent(String(value).replace(/\+/g, ' ')); } catch (e) { return String(value); }
  }

  /* text ------------------------------------------------------------------------------------------ */

  function rangeText(ex) {
    var parts = [];
    var reps = '';
    if (ex.repsMin !== null && ex.repsMin !== undefined && ex.repsMax !== null && ex.repsMax !== undefined) {
      reps = ex.repsMin === ex.repsMax ? String(ex.repsMax) : ex.repsMin + '–' + ex.repsMax;
    }
    if (ex.setsTarget !== null && ex.setsTarget !== undefined && reps) parts.push(ex.setsTarget + '×' + reps);
    else parts.push('sem faixa');
    if (ex.rirTarget !== null && ex.rirTarget !== undefined) parts.push('RIR ' + ex.rirTarget);
    if (ex.restSeconds !== null && ex.restSeconds !== undefined) parts.push(ex.restSeconds + 's');
    return parts.join(' · ');
  }

  function count(n, one, many) {
    return n + ' ' + (n === 1 ? one : many);
  }

  function dayText(unix) {
    var d = new Date(unix * 1000);
    if (isNaN(d.getTime())) return '';
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear();
  }

  function validSnapshot(snap) {
    return !!snap && typeof snap === 'object' && typeof snap.name === 'string' && Array.isArray(snap.sessions) &&
      snap.sessions.every(function (s) { return s && typeof s.name === 'string' && Array.isArray(s.exercises); });
  }

  function totals(snap) {
    var n = 0;
    snap.sessions.forEach(function (s) { n += s.exercises.length; });
    return count(snap.sessions.length, 'sessão', 'sessões') + ' · ' + count(n, 'exercício', 'exercícios');
  }

  function create(ctx) {
    var h = ctx.h;
    var C = ctx.C;
    var els = ctx.els;
    var S = ctx.S;
    var env = ctx.env || root;

    var state;
    var epoch = 0;
    resetState();

    function freshShare() {
      return {
        stage: 'loading', draft: null, shares: [], error: '', created: null, notice: '',
        // Revoking has its own messages, shown with the links in every stage, so it never hides
        // (or wipes) the reason of an 'error' stage.
        busyId: '', confirmId: '', revokeError: '', revokeNotice: '',
      };
    }

    function freshImport() {
      return { stage: 'input', input: '', code: '', preview: null, error: '', requestId: '', result: null };
    }

    function resetState() {
      epoch++;
      state = { mode: '', share: freshShare(), imp: freshImport(), undo: null };
    }

    /** A new visit to the share/import screens starts clean but keeps the undo of the last import. */
    function restartKeepingUndo() {
      var keep = state.undo;
      resetState();
      state.undo = keep;
    }

    function offline() {
      return !!(env.navigator && env.navigator.onLine === false);
    }

    function enabled() {
      return ctx.hasFeature('planShare') && !!ctx.getAccount();
    }

    function isBusy() {
      return state.share.stage === 'creating' || state.imp.stage === 'loading' ||
        state.imp.stage === 'importing' || !!state.share.busyId || !!(state.undo && state.undo.busy);
    }

    function notifyBusy() {
      if (typeof ctx.onBusyChange === 'function') ctx.onBusyChange();
    }

    /** Answers to a request made for another account, session or visit are dropped. */
    function guard() {
      var owner = ctx.getAccount();
      var gen = ctx.getSessionGen();
      var at = epoch;
      return function () {
        return at === epoch && !!owner && owner === ctx.getAccount() && gen === ctx.getSessionGen();
      };
    }

    /** 429, 409 limit_reached, 422 invalid_text, 400 json: the text every screen uses (core.js). */
    function sharedError(err) {
      return C && typeof C.apiErrorText === 'function' ? C.apiErrorText(err) : '';
    }

    /** Session errors follow the app-wide rule (app.js handleSessionError): 401/403, 409 account. */
    function authFailed(err) {
      return typeof ctx.handleSessionError === 'function' && !!ctx.handleSessionError(err);
    }

    function say(mood, text) {
      if (S.screen === SCREEN) ctx.say(mood, text);
    }

    function post(path, body) {
      return ctx.standaloneRequest(path, 'POST', JSON.stringify(body), ctx.getAccount());
    }

    /* entry on the workout screen ------------------------------------------------------------- */

    function renderEntry(opts) {
      if (!enabled()) return null;
      var off = offline();
      announce('offline', off ? OFFLINE_HINT : '');
      var hasPlan = !!(opts && opts.hasPlan);
      var buttons = [];
      if (hasPlan) {
        buttons.push(h('button', {
          type: 'button', class: 'btn-soft plan-share-open', id: 'btn-share-plan', disabled: off,
          text: 'Compartilhar ficha', onclick: openShare,
        }));
      }
      buttons.push(h('button', {
        type: 'button', class: 'btn-soft plan-share-open', id: 'btn-import-plan', disabled: off,
        text: 'Importar ficha por código', onclick: function () { openImport(''); },
      }));
      return h('section', { class: 'plan-share-entry', 'aria-label': 'Compartilhar e importar ficha' },
        h('div', { class: 'plan-share-actions' }, buttons),
        off ? h('p', { class: 'hint', text: OFFLINE_HINT }) : null);
    }

    function undoText() {
      return state.undo.error ||
        ('Ficha “' + state.undo.planName + '” importada.' + (state.undo.previousPlanId ? ' A anterior ficou guardada.' : ''));
    }

    function undoBanner() {
      if (!state.undo) return null;
      return h('div', { class: 'plan-share-undo' },
        h('p', { class: 'plan-share-undo-text', text: undoText() }),
        h('div', { class: 'plan-share-actions' },
          state.undo.previousPlanId ? h('button', {
            type: 'button', class: 'btn-soft', id: 'btn-undo-import', disabled: offline() || state.undo.busy,
            text: state.undo.busy ? 'Voltando…' : 'Desfazer importação', onclick: undoImport,
          }) : null,
          h('button', {
            type: 'button', class: 'btn-text', disabled: state.undo.busy, text: 'Manter',
            onclick: function () { state.undo = null; refreshHost(); },
          })));
    }

    function refreshHost() {
      if (S.screen === SCREEN) render();
      else if (typeof ctx.rerender === 'function') ctx.rerender();
    }

    /* share ----------------------------------------------------------------------------------- */

    function openShare() {
      if (!enabled() || offline()) return;
      if (!isBusy()) restartKeepingUndo();
      state.mode = 'share';
      ctx.prepareSubScreen(SCREEN);
      render();
      say('idle', 'Confira o que vai no link antes de criar.');
      loadShare();
    }

    function loadShare() {
      var current = guard();
      state.share.stage = 'loading';
      state.share.error = '';
      render();
      var draftReq = post('plan-shares/draft', {});
      var listReq = ctx.standaloneRequest('plan-shares', 'GET', undefined, ctx.getAccount());
      return Promise.all([draftReq.then(function (d) { return { d: d }; }, function (e) { return { e: e }; }),
        listReq.then(function (l) { return { l: l }; }, function () { return { l: null }; })]).then(function (pair) {
        if (!current()) return;
        var list = pair[1].l;
        state.share.shares = list && Array.isArray(list.shares) ? list.shares : [];
        if (pair[0].e) {
          if (authFailed(pair[0].e)) return;
          state.share.stage = 'error';
          forget('shareError');
          state.share.error = SHARE_ERRORS[pair[0].e.code] || sharedError(pair[0].e) || 'Não consegui preparar a prévia agora. Tente de novo.';
        } else if (!pair[0].d || !validSnapshot(pair[0].d.snapshot)) {
          state.share.stage = 'error';
          forget('shareError');
          state.share.error = 'Não consegui preparar a prévia agora. Tente de novo.';
        } else {
          state.share.draft = pair[0].d;
          state.share.stage = 'ready';
        }
        render();
      });
    }

    function createLink() {
      var share = state.share;
      if (share.stage !== 'ready' || offline() || !share.draft) return;
      var current = guard();
      share.stage = 'creating';
      share.error = '';
      render();
      notifyBusy();
      post('plan-shares', { digest: share.draft.digest }).then(function (res) {
        if (!current()) return;
        if (!res || typeof res.code !== 'string' || !validSnapshot(res.snapshot)) throw { code: 'invalid' };
        share.created = { code: res.code, link: linkFor(res.code), expiresAt: res.expiresAt };
        share.stage = 'created';
        share.notice = '';
        notifyBusy();
        render();
        say('happy', 'Link criado. O código aparece só agora.');
        refreshList(current);
      }).catch(function (err) {
        if (!current() || authFailed(err)) return;
        share.stage = err && err.code === 'plan_changed' ? 'error' : 'ready';
        forget('shareError');
        share.error = SHARE_ERRORS[err && err.code] || sharedError(err) || 'Não consegui criar o link. Tente de novo.';
        notifyBusy();
        if (err && err.code === 'plan_changed') {
          // The preview is reloaded; the reason stays visible so the new preview is not a silent swap.
          forget('shareNotice');
          share.notice = share.error;
          share.error = '';
          loadShare();
          return;
        }
        render();
        say('alert', share.error);
      });
    }

    function refreshList(current) {
      ctx.standaloneRequest('plan-shares', 'GET', undefined, ctx.getAccount()).then(function (list) {
        if (!current()) return;
        state.share.shares = list && Array.isArray(list.shares) ? list.shares : [];
        render();
      }).catch(function () { /* the list is a convenience */ });
    }

    /**
     * Revoking cannot be undone, so it ends on the slide-to-confirm. Returns false when nothing was
     * sent (busy or offline), else a Promise of true once revoked / false when it failed, so the
     * slider springs back to the start.
     */
    function revoke(id) {
      if (state.share.busyId) return false;
      if (offline()) { render(); return false; }
      var current = guard();
      state.share.busyId = id;
      state.share.revokeError = '';
      state.share.revokeNotice = '';
      render();
      notifyBusy();
      return ctx.standaloneRequest('plan-shares/' + id, 'DELETE', undefined, ctx.getAccount()).then(function () {
        if (!current()) return false;
        state.share.busyId = '';
        state.share.confirmId = '';
        state.share.shares = state.share.shares.filter(function (s) { return s.id !== id; });
        forget('revokeNotice');
        state.share.revokeNotice = 'Link cancelado. Quem tiver o código não consegue mais abrir.';
        notifyBusy();
        render();
        focusAfterRevoke();
        return true;
      }).catch(function (err) {
        if (!current() || authFailed(err)) return false;
        state.share.busyId = '';
        forget('revokeError');
        state.share.revokeError = err && err.status === 404 ? 'Este link já não existe.' : 'Não consegui cancelar o link. Tente de novo.';
        notifyBusy();
        if (err && err.status === 404) {
          state.share.confirmId = '';
          refreshList(current);
        }
        render();
        if (state.share.confirmId === id) focusById(revokeThumbId(id));
        return false;
      });
    }

    function revokeThumbId(id) { return 'plan-share-revoke-' + id; }
    function revokeButtonId(id) { return 'plan-share-revoke-btn-' + id; }

    /** After a redraw the focused node is gone: put focus back where the person was working. */
    function focusById(id) {
      var doc = env.document || root.document;
      var el = doc && typeof doc.getElementById === 'function' ? doc.getElementById(id) : null;
      if (el && typeof el.focus === 'function') el.focus();
    }

    /** The revoked row is gone: focus the next "Revogar", else the "Links ativos" title. */
    function focusAfterRevoke() {
      var doc = env.document || root.document;
      if (!doc || typeof doc.querySelector !== 'function') return;
      var next = doc.querySelector('.plan-share-revoke');
      var target = next && !next.disabled && !next.hasAttribute('disabled') ? next : doc.getElementById('plan-share-links-title');
      if (target && typeof target.focus === 'function') target.focus();
    }

    function revokeRow(s) {
      var share = state.share;
      if (share.confirmId !== s.id) {
        return h('button', {
          type: 'button', class: 'btn-text plan-share-revoke', id: revokeButtonId(s.id), 'aria-label': 'Revogar link de ' + s.name,
          disabled: !!share.busyId || offline(),
          text: 'Revogar',
          onclick: function () {
            if (share.busyId) return;
            share.confirmId = s.id;
            share.revokeError = '';
            share.revokeNotice = '';
            render();
            focusById(revokeThumbId(s.id));
          },
        });
      }
      var busy = share.busyId === s.id;
      return h('div', { class: 'plan-share-revoke-confirm', role: 'group', 'aria-label': 'Revogar o link de ' + s.name + '?' },
        h('p', { class: 'hint', text: 'Quem tiver o código não vai mais conseguir abrir.' }),
        SlideConfirm.render(h, {
          id: revokeThumbId(s.id),
          className: 'plan-share-revoke-yes',
          label: 'Deslize para revogar',
          ariaLabel: 'Revogar link de ' + s.name,
          busyLabel: 'Revogando…',
          doneLabel: 'Revogando…',
          busy: busy,
          disabled: !!share.busyId && !busy,
          offline: offline(),
          onConfirm: function () { return revoke(s.id); },
        }),
        h('button', {
          type: 'button', class: 'btn-text', text: 'Voltar', disabled: busy,
          onclick: function () {
            share.confirmId = '';
            share.revokeError = '';
            render();
            focusById(revokeButtonId(s.id));
          },
        }));
    }

    function linkFor(code) {
      var loc = env.location || {};
      var origin = loc.origin || ((loc.protocol || 'https:') + '//' + (loc.host || ''));
      var path = String(loc.pathname || '/').replace(/index\.html$/, '');
      return origin + path + '#ficha=' + code;
    }

    function copyLink(link) {
      var nav = env.navigator || {};
      var done = function () { forget('shareNotice'); state.share.notice = 'Link copiado.'; render(); };
      var failed = function () {
        forget('shareNotice');
        state.share.notice = 'Não consegui copiar. Segure o link para copiar à mão.';
        render();
      };
      if (nav.clipboard && typeof nav.clipboard.writeText === 'function') {
        nav.clipboard.writeText(link).then(done, failed);
      } else {
        failed();
      }
    }

    function shareLink(link) {
      var nav = env.navigator || {};
      if (typeof nav.share !== 'function') { copyLink(link); return; }
      Promise.resolve().then(function () {
        return nav.share({ title: 'Ficha de treino no Shape', text: 'Abra no Shape para ver a ficha:', url: link });
      }).catch(function (err) {
        if (err && err.name === 'AbortError') return; // closed the share sheet: not an error
        copyLink(link);
      });
    }

    function sessionList(snapshot, flagged) {
      return h('div', { class: 'plan-share-sessions' }, snapshot.sessions.map(function (session) {
        return h('section', { class: 'plan-share-session' },
          h('h3', { class: 'plan-share-session-name', text: session.name }),
          session.exercises.length
            ? h('ul', { class: 'plan-share-exercises' }, session.exercises.map(function (ex) {
              var bad = flagged && flagged.indexOf(ex.name) >= 0;
              return h('li', { class: 'plan-share-exercise' + (bad ? ' is-flagged' : '') },
                h('span', { class: 'plan-share-ex-name', text: ex.name }),
                h('span', { class: 'plan-share-ex-meta', text: ex.muscleGroup + ' · ' + rangeText(ex) }));
            }))
            : h('p', { class: 'hint', text: 'Sem exercícios nesta sessão.' }));
      }));
    }

    function warningList(warnings) {
      if (!warnings || !warnings.length) return null;
      return h('ul', { class: 'plan-share-warnings' }, warnings.map(function (w) {
        return h('li', { text: String(w.message || '') });
      }));
    }

    function privacyBlock(items) {
      if (!items || !items.length) return null;
      return h('section', { class: 'plan-share-privacy' },
        h('p', { class: 'plan-share-privacy-title',
          text: 'Estes nomes parecem ter carga ou medida e iriam no link:' }),
        h('ul', {}, items.map(function (item) {
          return h('li', {},
            h('mark', { class: 'plan-share-mark', text: String(item.text) }),
            ' ',
            h('span', { class: 'hint', text: item.field === 'plan' ? '(nome da ficha)' : item.field === 'session' ? '(nome da sessão)' : '(exercício)' }));
        })),
        h('p', { class: 'hint', text: 'Se for isso mesmo, abra “Editar ficha”, troque o nome e volte aqui.' }));
    }

    function activeLinks() {
      var shares = state.share.shares;
      return h('section', { class: 'plan-share-links', 'aria-label': 'Links ativos' },
        h('h2', { class: 'plan-share-subtitle', id: 'plan-share-links-title', tabindex: '-1', text: 'Links ativos' }),
        state.share.revokeError ? h('p', { class: 'errors plan-share-revoke-error', text: state.share.revokeError }) : null,
        state.share.revokeNotice ? h('p', { class: 'hint plan-share-revoke-notice', text: state.share.revokeNotice }) : null,
        shares.length
          ? h('ul', { class: 'plan-share-list' }, shares.map(function (s) {
            return h('li', { class: 'plan-share-link-row' },
              h('div', { class: 'plan-share-link-info' },
                h('b', { text: s.name }),
                h('span', { class: 'hint', text: 'vale até ' + dayText(s.expiresAt) + ' · ' +
                  count(s.importCount, 'importação', 'importações') })),
              revokeRow(s));
          }))
          : h('p', { class: 'hint', text: 'Nenhum link ativo.' }),
        h('p', { class: 'hint', text: 'Cada link vale 30 dias; até 5 ao mesmo tempo.' }));
    }

    function sharePanel() {
      var share = state.share;
      if (share.stage === 'loading') {
        return h('p', { class: 'hint', role: 'status', 'aria-busy': 'true', text: 'Preparando a prévia…' });
      }
      if (share.stage === 'error') {
        return h('div', {},
          h('p', { class: 'errors', text: share.error }),
          h('button', { type: 'button', class: 'btn-soft', text: 'Tentar de novo', disabled: offline(), onclick: loadShare }),
          activeLinks());
      }
      if (share.stage === 'created' && share.created) {
        var link = share.created.link;
        return h('div', {},
          h('section', { class: 'plan-share-created', 'aria-label': 'Link criado' },
            h('p', { class: 'plan-share-lead', text: 'Pronto! Envie este link para quem vai receber a ficha.' }),
            h('p', { class: 'plan-share-code', 'aria-label': 'Código', text: share.created.code }),
            h('p', { class: 'plan-share-url', id: 'plan-share-url', text: link }),
            h('div', { class: 'plan-share-actions' },
              h('button', { type: 'button', class: 'btn-primary', id: 'btn-send-link', text: 'Enviar link', onclick: function () { shareLink(link); } }),
              h('button', { type: 'button', class: 'btn-soft', id: 'btn-copy-link', text: 'Copiar link', onclick: function () { copyLink(link); } })),
            share.notice ? h('p', { class: 'hint', text: share.notice }) : null,
            h('p', { class: 'hint', text: 'O código aparece só agora e vale até ' + dayText(share.created.expiresAt) +
              '. Quem abrir precisa ter conta no Shape.' })),
          activeLinks());
      }
      var draft = share.draft;
      var flagged = (draft.privacyWarnings || []).filter(function (p) { return p.field === 'exercise'; })
        .map(function (p) { return p.text; });
      return h('div', {},
        h('section', { class: 'plan-share-preview', 'aria-label': 'O que será enviado' },
          h('h2', { class: 'plan-share-subtitle', text: 'O que será enviado' }),
          h('p', { class: 'plan-share-plan-name', text: draft.snapshot.name }),
          h('p', { class: 'hint', text: totals(draft.snapshot) }),
          sessionList(draft.snapshot, flagged),
          warningList(draft.warnings),
          privacyBlock(draft.privacyWarnings),
          h('p', { class: 'hint', text: NOT_SENT })),
        share.error ? h('p', { class: 'errors', text: share.error }) : null,
        share.notice ? h('p', { class: 'hint', text: share.notice }) : null,
        h('div', { class: 'plan-share-actions' },
          h('button', {
            type: 'button', class: 'btn-primary', id: 'btn-create-link', disabled: offline() || share.stage === 'creating',
            text: share.stage === 'creating' ? 'Criando…' : 'Criar link', onclick: createLink,
          })),
        activeLinks());
    }

    /* import ---------------------------------------------------------------------------------- */

    function openImport(prefill) {
      if (!enabled()) return;
      if (!isBusy()) restartKeepingUndo();
      state.mode = 'import';
      ctx.prepareSubScreen(SCREEN);
      var code = prefill ? extractCode(prefill) : '';
      state.imp.input = prefill && prefill !== INVALID ? String(prefill) : '';
      render();
      say('idle', 'Cole o código ou o link que você recebeu.');
      if (prefill === INVALID) {
        forget('importError');
        state.imp.error = 'Este link não é válido. Peça um novo a quem enviou.';
        render();
      } else if (code) {
        loadPreview(code);
      }
    }

    /**
     * A link opened before sign-in. Called once the person is in and the app is idle: shows the
     * confirmation, imports nothing. Returns true when it took over the screen.
     */
    function openPending() {
      var code = pendingCode(env);
      if (!code || !enabled() || offline() || isBusy()) return false;
      openImport(code);
      return true;
    }

    function loadPreview(code) {
      if (offline()) { state.imp.error = OFFLINE_HINT; render(); return; }
      var current = guard();
      var imp = state.imp;
      imp.stage = 'loading';
      imp.error = '';
      imp.code = code;
      imp.requestId = C.newSubmissionId();
      render();
      notifyBusy();
      say('thinking', 'Abrindo a ficha…');
      post('plan-shares/preview', { code: code }).then(function (res) {
        if (!current()) return;
        if (!res || !validSnapshot(res.snapshot)) throw { code: 'invalid_share' };
        imp.preview = res;
        imp.stage = 'preview';
        notifyBusy();
        render();
        say('idle', 'Veja a ficha. Nada muda até você confirmar.');
      }).catch(function (err) {
        if (!current() || authFailed(err)) return;
        imp.stage = 'input';
        imp.code = '';
        forget('importError');
        imp.error = LINK_ERRORS[err && err.code] || 'Não consegui abrir a ficha agora. Tente de novo.';
        if (err && err.code === 'share_not_found') clearPending(env);
        notifyBusy();
        render();
        say('alert', imp.error);
      });
    }

    function submitInput() {
      var imp = state.imp;
      if (imp.stage === 'loading') return;
      var code = extractCode(imp.input);
      if (!code) {
        forget('importError');
        imp.error = 'Esse código não parece válido. São 12 letras e números, ou o link completo.';
        render();
        say('alert', imp.error);
        return;
      }
      loadPreview(code);
    }

    function doImport() {
      var imp = state.imp;
      if (imp.stage !== 'preview' || offline()) return;
      var current = guard();
      var owner = ctx.getAccount();
      var gen = ctx.getSessionGen();
      imp.stage = 'importing';
      imp.error = '';
      render();
      notifyBusy();
      say('thinking', 'Importando a ficha…');
      post('plan-shares/import', { code: imp.code, id: imp.requestId }).then(function (res) {
        if (!current()) return;
        if (!res || !res.plan || typeof res.plan.name !== 'string') throw { code: 'invalid_share' };
        clearPending(env);
        imp.result = res;
        imp.stage = 'done';
        state.undo = { previousPlanId: res.previousPlanId || '', planName: res.plan.name, busy: false, error: '' };
        notifyBusy();
        render();
        say('happy', res.previousPlanId ? 'Ficha importada. Sua anterior ficou guardada.' : 'Ficha importada.');
        return ctx.onPlanChanged ? ctx.onPlanChanged(owner, gen) : null;
      }).catch(function (err) {
        if (!current() || authFailed(err)) return;
        var known = LINK_ERRORS[err && err.code];
        // Unknown outcome (network, timeout, 5xx): the same id is kept, so trying again cannot duplicate.
        imp.stage = known ? 'input' : 'preview';
        if (known) imp.code = '';
        forget('importError');
        imp.error = known || 'Não consegui confirmar a importação. Toque de novo para tentar: não duplica.';
        if (err && err.code === 'share_not_found') clearPending(env);
        notifyBusy();
        render();
        say('alert', imp.error);
      });
    }

    function cancelImport() {
      if (isBusy()) return;
      clearPending(env);
      state.imp = freshImport();
      ctx.showForm();
    }

    function undoImport() {
      var undo = state.undo;
      if (!undo || !undo.previousPlanId || undo.busy || offline()) return;
      var current = guard();
      var owner = ctx.getAccount();
      var gen = ctx.getSessionGen();
      undo.busy = true;
      undo.error = '';
      refreshHost();
      notifyBusy();
      post('plan/activate', { planId: undo.previousPlanId }).then(function () {
        if (!current()) return;
        state.undo = null;
        state.imp = freshImport();
        notifyBusy();
        say('happy', 'Voltei para a sua ficha anterior.');
        return Promise.resolve(ctx.onPlanChanged ? ctx.onPlanChanged(owner, gen) : null).then(function () {
          if (!current()) return;
          if (S.screen === SCREEN) ctx.showForm(); else refreshHost();
        });
      }).catch(function (err) {
        if (!current() || authFailed(err)) return;
        undo.busy = false;
        undo.error = err && err.status === 404
          ? 'A ficha anterior não está mais disponível.'
          : 'Não consegui desfazer agora. Tente de novo.';
        if (err && err.status === 404) undo.previousPlanId = '';
        notifyBusy();
        refreshHost();
      });
    }

    function importPanel() {
      var imp = state.imp;
      if (imp.stage === 'preview' || imp.stage === 'importing') {
        var busy = imp.stage === 'importing';
        return h('div', {},
          h('section', { class: 'plan-share-preview', 'aria-label': 'Ficha recebida' },
            h('h2', { class: 'plan-share-subtitle', text: 'Ficha recebida' }),
            h('p', { class: 'plan-share-plan-name', text: imp.preview.snapshot.name }),
            h('p', { class: 'hint', text: totals(imp.preview.snapshot) }),
            sessionList(imp.preview.snapshot, null),
            warningList(imp.preview.warnings),
            h('p', { class: 'plan-share-kept', text: KEPT_NOTE })),
          imp.error ? h('p', { class: 'errors', text: imp.error }) : null,
          h('div', { class: 'plan-share-actions' },
            h('button', {
              type: 'button', class: 'btn-primary', id: 'btn-confirm-import', disabled: busy || offline(),
              text: busy ? 'Importando…' : 'Importar esta ficha', onclick: doImport,
            }),
            h('button', { type: 'button', class: 'btn-text', id: 'btn-cancel-import', disabled: busy, text: 'Cancelar', onclick: cancelImport })));
      }
      if (imp.stage === 'done') {
        return h('div', {},
          h('section', { class: 'plan-share-created', 'aria-label': 'Ficha importada' },
            h('p', { class: 'plan-share-lead', text: 'Ficha importada!' }),
            imp.result && imp.result.previousPlanId ? h('p', { class: 'hint', text: KEPT_NOTE }) : null),
          undoBanner(),
          h('div', { class: 'plan-share-actions' },
            h('button', { type: 'button', class: 'btn-primary', id: 'btn-go-workout', text: 'Ir para o treino', onclick: function () { ctx.showForm(); } })));
      }
      var loading = imp.stage === 'loading';
      var input = h('input', {
        id: 'plan-share-code', type: 'text', class: 'text-input', autocomplete: 'off', autocapitalize: 'characters',
        spellcheck: 'false', maxlength: '200', 'aria-label': 'Código ou link da ficha',
        placeholder: 'Código ou link', value: imp.input,
        oninput: function () { imp.input = input.value; },
        onkeydown: function (e) { if (e && e.key === 'Enter') submitInput(); },
      });
      return h('div', {},
        h('label', { class: 'field-label', for: 'plan-share-code', text: 'Cole o código ou o link que recebeu' }),
        input,
        imp.error ? h('p', { class: 'errors', text: imp.error }) : null,
        h('div', { class: 'plan-share-actions' },
          h('button', {
            type: 'button', class: 'btn-primary', id: 'btn-preview-code', disabled: loading || offline(),
            text: loading ? 'Abrindo…' : 'Ver ficha', onclick: submitInput,
          })),
        h('p', { class: 'hint', text: 'Você vê a ficha inteira antes de importar. Nada é importado sem o seu toque.' }));
    }

    /* screen ---------------------------------------------------------------------------------- */

    function back() {
      if (isBusy()) return;
      if (state.mode === 'import') clearPending(env);
      restartKeepingUndo();
      ctx.showForm();
    }

    /**
     * The screen redraws every message on each change, so none carries a live role: the text is
     * spoken once through the app's fixed live region (ctx.announce, one slot per key; src/app.js).
     */
    function announce(key, text) {
      if (typeof ctx.announce === 'function') ctx.announce(text, 'ps:' + key);
    }

    /** Forgets a slot right before its message is set, so the same text twice is read twice. */
    function forget(key) {
      if (typeof ctx.forgetAnnouncement === 'function') ctx.forgetAnnouncement('ps:' + key);
    }

    function privacyText(items) {
      if (!items || !items.length) return '';
      return 'Estes nomes parecem ter carga ou medida e iriam no link: ' +
        items.map(function (item) { return String(item.text); }).join(', ') + '.';
    }

    function announceScreen(off) {
      var share = state.mode === 'import' ? null : state.share;
      var imp = state.mode === 'import' ? state.imp : null;
      announce('offline', off ? OFFLINE_HINT : '');
      announce('shareError', share ? share.error : '');
      announce('shareNotice', share ? share.notice : '');
      announce('revokeError', share ? share.revokeError : '');
      announce('revokeNotice', share ? share.revokeNotice : '');
      announce('privacy', share && share.draft && share.stage !== 'error' && share.stage !== 'created'
        ? privacyText(share.draft.privacyWarnings) : '');
      announce('importError', imp ? imp.error : '');
      announce('undo', imp && imp.stage === 'done' && state.undo ? undoText() : '');
    }

    function render() {
      if (S.screen !== SCREEN) return;
      var off = offline();
      announceScreen(off);
      var title = state.mode === 'import' ? 'Importar ficha' : 'Compartilhar ficha';
      els.view.replaceChildren(h('section', { class: 'standalone-panel plan-share-screen', 'aria-label': title },
        h('div', { class: 'profile-head' },
          h('h1', { class: 'view-title', text: title }),
          h('button', { type: 'button', class: 'btn-soft profile-back-btn', disabled: isBusy(), text: 'Voltar', onclick: back })),
        off ? h('p', { class: 'hint warn', text: OFFLINE_HINT }) : null,
        state.mode === 'import' ? importPanel() : sharePanel()));
    }

    return {
      renderEntry: renderEntry,
      renderUndo: function () {
        if (!enabled()) return null;
        announce('undo', state.undo ? undoText() : '');
        return undoBanner();
      },
      render: render,
      openShare: openShare,
      openImport: openImport,
      openPending: openPending,
      hasPending: function () { return !!pendingCode(env); },
      isBusy: isBusy,
      resetState: resetState,
    };
  }

  var api = {
    create: create,
    consumeFromUrl: consumeFromUrl,
    pendingCode: pendingCode,
    clearPending: clearPending,
    extractCode: extractCode,
    normalizeCode: normalizeCode,
    rangeText: rangeText,
    SCREEN: SCREEN,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ShapePlanShare = api;
})(typeof window !== 'undefined' ? window : globalThis);
