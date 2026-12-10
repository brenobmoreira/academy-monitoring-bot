/**
 * "Desafios" block of the league detail (standalone PWA only): short 7/14/30-day challenges.
 * Joining is voluntary and is the consent to show your own `done/target`; nobody is ranked and the
 * ones who are behind are not singled out (the bar is neutral, the Ember accent only marks "done").
 * No water amount or goal exists in the data this file receives. Everything that came from the
 * server (names) is rendered as text, never as markup.
 * Classic script (ES5 syntax) like plan-share.js, so `node --check` and Node tests run it directly.
 *
 * Contract: docs/specs/2026-12-08-bloco3-fotos-progresso-e-social-ligas.md section 7.
 */
(function (root) {
  'use strict';
  // Shared slide-to-confirm (src/slide-confirm.js, loaded first by index.html).
  var SlideConfirm = root.ShapeSlideConfirm || (typeof require === 'function' ? require('./slide-confirm.js') : null);

  var FEATURE = 'leagueChallenges';
  var DURATIONS = [7, 14, 30];
  var MAX_ACTIVE = 3;
  var KIND_LABELS = {
    workout_days: 'Dias de treino',
    water_days: 'Dias na meta de água',
  };
  var KIND_HINTS = {
    workout_days: 'Conta o dia em que você treinou.',
    water_days: 'Conta o dia em que você bateu a sua própria meta de água.',
  };
  var STATUS_LABELS = { upcoming: 'Começa amanhã', active: 'Em andamento', ended: 'Encerrado' };
  var OFFLINE_HINT = 'Você está sem internet. Entrar, sair e criar desafios voltam quando a conexão voltar.';
  var ERRORS = {
    water_goal_required: 'Defina a sua meta de água no perfil para entrar neste desafio.',
    challenge_limit: 'Esta liga já tem ' + MAX_ACTIVE + ' desafios ativos. Se algum acabou ontem, tente de novo em algumas horas, ou cancele um.',
    rate_limited: 'Muitas tentativas seguidas. Aguarde um pouco e tente de novo.',
    challenge_closed: 'Este desafio já terminou.',
    forbidden: 'Só quem criou o desafio ou o dono da liga pode cancelar.',
    not_found: 'Este desafio não existe mais.',
    invalid_challenge: 'Esse desafio não é válido. Confira o tipo, a duração e a meta.',
  };

  /** "≈ 3,5 por semana" for `target` days spread over `duration` days. */
  function perWeekText(target, duration) {
    var perWeek = Math.round((target * 7 / duration) * 10) / 10;
    return '≈ ' + String(perWeek).replace('.', ',') + ' por semana';
  }

  /** Four distinct meal-sized goals for a duration, 1..duration, ascending. */
  function targetChoices(duration) {
    var out = [];
    [0.3, 0.5, 0.7, 1].forEach(function (share) {
      var n = Math.min(duration, Math.max(1, Math.ceil(duration * share)));
      if (out.indexOf(n) < 0) out.push(n);
    });
    return out;
  }

  function dayLabel(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    return m ? m[3] + '/' + m[2] : '';
  }

  function daysText(n) {
    return n + (n === 1 ? ' dia' : ' dias');
  }

  function validChallenge(c) {
    return !!c && typeof c === 'object' && typeof c.id === 'string' && !!KIND_LABELS[c.kind] &&
      typeof c.target === 'number' && typeof c.durationDays === 'number' && Array.isArray(c.participants);
  }

  function create(ctx) {
    var h = ctx.h;
    var env = ctx.env || root;

    var state;
    var epoch = 0;
    resetState();

    /**
     * A visible message without a live role: the whole league view is redrawn on every change, so
     * the text is spoken once through the app's fixed live region (ctx.announce, one slot per key).
     */
    /** Forgets a slot right before its message is set, so the same text twice is read twice. */
    function forget(key) {
      if (typeof ctx.forgetAnnouncement === 'function') ctx.forgetAnnouncement('lc:' + key);
    }

    function note(key, className, text) {
      if (typeof ctx.announce === 'function') ctx.announce(text, 'lc:' + key);
      return text ? h('p', { class: className, text: text }) : null;
    }

    function freshCreator() {
      return { open: false, kind: '', duration: 0, tomorrow: false, busy: false, error: '' };
    }

    function resetState() {
      epoch++;
      state = {
        leagueId: '', status: 'idle', error: '', challenges: [], notice: '', busyId: '', confirmId: '',
        creator: freshCreator(), loadSeq: 0, writes: 0,
      };
    }

    function offline() {
      return !!(env.navigator && env.navigator.onLine === false);
    }

    function enabled() {
      return ctx.hasFeature(FEATURE) && !!ctx.getAccount();
    }

    function isBusy() {
      return !!(state.busyId || state.creator.busy);
    }

    function guard() {
      var owner = ctx.getAccount();
      var gen = ctx.getSessionGen();
      var at = epoch;
      var leagueId = state.leagueId;
      return function () {
        return at === epoch && !!owner && owner === ctx.getAccount() && gen === ctx.getSessionGen() &&
          leagueId === state.leagueId;
      };
    }

    /** Session errors follow the app-wide rule (app.js handleSessionError): 401/403, 409 account. */
    function authFailed(err) {
      return typeof ctx.handleSessionError === 'function' && !!ctx.handleSessionError(err);
    }

    function request(path, method, body) {
      return ctx.standaloneRequest(
        'leagues/' + encodeURIComponent(state.leagueId) + '/challenges' + path, method,
        body === undefined ? undefined : JSON.stringify(body), ctx.getAccount());
    }

    function notifyBusy() {
      if (typeof ctx.onBusyChange === 'function') ctx.onBusyChange();
    }

    function repaint() {
      if (typeof ctx.rerender === 'function') ctx.rerender();
    }

    /* loading ----------------------------------------------------------------------------------- */

    /** A list already on screen stays there while it reloads. `keepError` keeps the message shown. */
    function load(opts) {
      var current = guard();
      var seq = ++state.loadSeq;
      var writes = state.writes;
      var keepError = !!(opts && opts.keepError);
      if (state.status !== 'ready') state.status = 'loading';
      if (!keepError) state.error = '';
      request('', 'GET').then(function (data) {
        if (!current() || seq !== state.loadSeq) return;
        // A write happened while this was in flight: the answer may predate it, so ask again.
        if (writes !== state.writes) { load(opts); return; }
        var list = data && Array.isArray(data.challenges) ? data.challenges.filter(validChallenge) : [];
        state.challenges = list;
        state.status = 'ready';
        repaint();
      }, function (err) {
        if (!current() || seq !== state.loadSeq || authFailed(err)) return;
        if (state.status !== 'ready') {
          state.status = 'error';
          forget('error');
          state.error = 'Não consegui carregar os desafios agora.';
        } else if (!keepError) {
          forget('error');
          state.error = 'Não consegui atualizar os desafios agora.';
        }
        repaint();
      });
    }

    /**
     * Called when a league detail is opened: other members may have joined, advanced or created
     * since the last visit. A league not loaded yet is left to `renderBlock`.
     */
    function refresh(leagueId) {
      if (!enabled() || offline() || state.leagueId !== String(leagueId) || state.status === 'loading') return;
      state.notice = '';
      state.confirmId = '';
      if (!state.creator.busy) state.creator = freshCreator();
      load();
    }

    /** Replaces (or adds) one challenge that came back from a write. */
    function applyChallenge(challenge) {
      if (!validChallenge(challenge)) return;
      var seen = false;
      state.challenges = state.challenges.map(function (c) {
        if (c.id !== challenge.id) return c;
        seen = true;
        return challenge;
      });
      if (!seen) state.challenges.push(challenge);
    }

    function failure(err) {
      var shared = ctx.C && typeof ctx.C.apiErrorText === 'function' ? ctx.C.apiErrorText(err) : '';
      return ERRORS[err && err.code] || shared || 'Não consegui concluir agora. Tente de novo.';
    }

    /* creation: type -> duration -> goal (three taps) -------------------------------------------- */

    function openCreator() {
      state.creator = freshCreator();
      state.creator.open = true;
      state.notice = '';
      repaint();
    }

    function closeCreator() {
      if (state.creator.busy) return;
      state.creator = freshCreator();
      repaint();
    }

    function chooseKind(kind) {
      if (state.creator.busy) return;
      state.creator.kind = kind;
      state.creator.duration = 0;
      state.creator.error = '';
      repaint();
    }

    function chooseDuration(days) {
      if (state.creator.busy) return;
      state.creator.duration = days;
      state.creator.error = '';
      repaint();
    }

    function createWith(target) {
      var creator = state.creator;
      if (creator.busy || !creator.kind || !creator.duration) return;
      // Offline before the 'offline' event reached the page: nothing is sent, the redraw says why.
      if (offline()) { repaint(); return; }
      var current = guard();
      creator.busy = true;
      creator.error = '';
      state.writes++;
      notifyBusy();
      repaint();
      request('', 'POST', {
        kind: creator.kind,
        durationDays: creator.duration,
        target: target,
        startOffset: creator.tomorrow ? 'tomorrow' : 'today',
      }).then(function (res) {
        if (!current()) return;
        state.writes++;
        applyChallenge(res && res.challenge);
        state.creator = freshCreator();
        forget('notice');
        state.notice = 'Desafio criado. Você já está dentro.';
        notifyBusy();
        repaint();
      }, function (err) {
        if (!current()) return;
        creator.busy = false;
        notifyBusy();
        if (authFailed(err)) return;
        forget('creator-error');
        creator.error = failure(err);
        repaint();
      });
    }

    /* join / leave / cancel ---------------------------------------------------------------------- */

    /** Returns false when nothing was sent (busy or offline), true once the request is out. */
    function act(id, method, path, onDone) {
      if (state.busyId || offline()) return false;
      var current = guard();
      state.busyId = id;
      state.writes++;
      state.error = '';
      state.notice = '';
      notifyBusy();
      repaint();
      request(path, method).then(function (res) {
        if (!current()) return;
        state.writes++;
        state.busyId = '';
        state.confirmId = '';
        onDone(res);
        notifyBusy();
        repaint();
      }, function (err) {
        if (!current()) return;
        state.busyId = '';
        state.confirmId = '';
        notifyBusy();
        if (authFailed(err)) return;
        forget('error');
        state.error = failure(err);
        if (err && err.status === 404) load({ keepError: true });
        repaint();
      });
      return true;
    }

    /** A tap that sent nothing because the connection is gone redraws with the offline hint. */
    function refused(sent) {
      if (!sent && offline()) repaint();
      return sent;
    }

    function joinChallenge(c) {
      return refused(act(c.id, 'PUT', '/' + encodeURIComponent(c.id) + '/participation', function (res) {
        applyChallenge(res && res.challenge);
      }));
    }

    function leaveChallenge(c) {
      // standaloneRequest drops the body of a DELETE, so the change is applied here.
      return refused(act(c.id, 'DELETE', '/' + encodeURIComponent(c.id) + '/participation', function () {
        var left = {};
        Object.keys(c).forEach(function (k) { left[k] = c[k]; });
        left.joined = false;
        left.participants = c.participants.filter(function (p) { return !p.isMe; });
        applyChallenge(left);
      }));
    }

    function cancelChallenge(c) {
      return refused(act(c.id, 'DELETE', '/' + encodeURIComponent(c.id), function () {
        state.challenges = state.challenges.filter(function (x) { return x.id !== c.id; });
        forget('notice');
        state.notice = 'Desafio cancelado.';
      }));
    }

    /* rendering ---------------------------------------------------------------------------------- */

    function bar(done, target, name) {
      var complete = done >= target;
      var pct = target > 0 ? Math.max(0, Math.min(100, Math.round(done / target * 100))) : 0;
      var fill = h('span', { class: 'lc-bar-fill' });
      if (fill.style) fill.style.width = pct + '%';
      return h('span', {
        class: 'lc-bar' + (complete ? ' is-done' : ''), role: 'progressbar',
        'aria-valuemin': '0', 'aria-valuemax': String(target), 'aria-valuenow': String(Math.min(done, target)),
        'aria-label': 'Progresso de ' + name,
      }, fill);
    }

    function participantRow(p, target) {
      var name = String(p.displayName || '');
      var done = typeof p.done === 'number' ? p.done : 0;
      var complete = !!p.completed || done >= target;
      return h('li', { class: 'lc-person' + (complete ? ' is-done' : '') + (p.isMe ? ' is-me' : '') },
        h('div', { class: 'lc-person-line' },
          h('span', { class: 'lc-person-name', text: p.isMe ? name + ' (você)' : name }),
          h('span', { class: 'lc-person-count', text: done + '/' + target + (complete ? ' · concluído' : '') })),
        bar(done, target, name));
    }

    /** Cancelling cannot be undone: it ends on the shared slide-to-confirm (src/slide-confirm.js). */
    function slideConfirm(opts) {
      return SlideConfirm.render(h, opts);
    }

    function actionButton(label, className, onclick, disabled) {
      return h('button', { type: 'button', class: className, text: label, onclick: onclick, disabled: disabled });
    }

    function challengeCard(c) {
      var busy = state.busyId === c.id;
      var anyBusy = !!state.busyId || offline();
      var ended = c.status === 'ended';
      var people = c.participants.length
        ? h('ul', { class: 'lc-people' }, c.participants.map(function (p) { return participantRow(p, c.target); }))
        : h('p', { class: 'lc-empty', text: 'Ninguém entrou ainda.' });
      var buttons = [];
      // Leaving an ended challenge would drop the result for good (re-entry is closed), so hide it.
      if (c.joined && !ended) {
        buttons.push(actionButton('Sair', 'btn-text lc-leave', function () { leaveChallenge(c); }, anyBusy));
      } else if (!ended) {
        buttons.push(actionButton('Entrar', 'btn-soft lc-join', function () { joinChallenge(c); }, anyBusy));
      }
      if (c.canCancel && state.confirmId !== c.id) {
        buttons.push(actionButton('Cancelar', 'btn-text lc-cancel', function () {
          state.confirmId = c.id;
          repaint();
        }, anyBusy));
      }
      var confirm = c.canCancel && state.confirmId === c.id
        ? h('div', { class: 'lc-confirm', role: 'group', 'aria-label': 'Confirmar cancelamento' },
          h('p', { class: 'lc-confirm-text', text: 'Cancelar para todo mundo?' }),
          h('div', { class: 'lc-actions' },
            slideConfirm({
              id: 'lc-cancel-yes-' + c.id,
              className: 'lc-cancel-yes',
              label: 'Deslize para cancelar',
              ariaLabel: 'Cancelar desafio para todo mundo',
              busyLabel: 'Cancelando…',
              doneLabel: 'Cancelando…',
              busy: busy,
              disabled: !!state.busyId && !busy,
              offline: offline(),
              onConfirm: function () { return cancelChallenge(c); },
            }),
            actionButton('Voltar', 'btn-text lc-cancel-no', function () {
              state.confirmId = '';
              repaint();
            }, false)))
        : null;
      return h('li', { class: 'lc-card' + (ended ? ' is-ended' : ''), 'data-challenge': c.id, 'aria-busy': busy ? 'true' : null },
        h('div', { class: 'lc-card-head' },
          h('h3', { class: 'lc-card-title', text: KIND_LABELS[c.kind] }),
          h('span', { class: 'lc-status', text: STATUS_LABELS[c.status] || '' })),
        h('p', { class: 'lc-card-meta', text: 'Meta: ' + daysText(c.target) + ' de ' + daysText(c.durationDays) +
          ' (' + perWeekText(c.target, c.durationDays) + ') · ' + dayLabel(c.startDate) + ' a ' + dayLabel(c.endDate) }),
        people,
        h('div', { class: 'lc-actions' }, buttons),
        confirm);
    }

    function choiceButton(label, pressed, onclick, extra) {
      return h('button', {
        type: 'button', class: 'lc-choice' + (extra ? ' ' + extra : ''), text: label, onclick: onclick,
        'aria-pressed': String(!!pressed), disabled: state.creator.busy || offline(),
      });
    }

    function creatorPanel() {
      var creator = state.creator;
      var kids = [h('h3', { class: 'lc-step-title', text: 'Novo desafio' })];
      kids.push(h('p', { class: 'lc-step-label', text: '1. O que conta' }));
      kids.push(h('div', { class: 'lc-choices', role: 'group', 'aria-label': 'Tipo do desafio' },
        Object.keys(KIND_LABELS).map(function (kind) {
          return choiceButton(KIND_LABELS[kind], creator.kind === kind, function () { chooseKind(kind); }, 'lc-kind');
        })));
      if (creator.kind) {
        kids.push(h('p', { class: 'lc-hint', text: KIND_HINTS[creator.kind] }));
        kids.push(h('p', { class: 'lc-step-label', text: '2. Duração' }));
        kids.push(h('div', { class: 'lc-choices', role: 'group', 'aria-label': 'Duração' },
          DURATIONS.map(function (days) {
            return choiceButton(days + ' dias', creator.duration === days, function () { chooseDuration(days); }, 'lc-duration');
          })));
      }
      if (creator.kind && creator.duration) {
        kids.push(h('p', { class: 'lc-step-label', text: '3. Meta: toque para criar' }));
        kids.push(h('div', { class: 'lc-choices', role: 'group', 'aria-label': 'Meta de dias' },
          targetChoices(creator.duration).map(function (n) {
            return h('button', {
              type: 'button', class: 'lc-choice lc-target', disabled: creator.busy || offline(),
              onclick: function () { createWith(n); },
            },
            h('span', { class: 'lc-target-days', text: daysText(n) }),
            h('span', { class: 'lc-target-rate', text: perWeekText(n, creator.duration) }));
          })));
        kids.push(choiceButton(creator.tomorrow ? 'Começa amanhã' : 'Começa hoje', creator.tomorrow, function () {
          creator.tomorrow = !creator.tomorrow;
          repaint();
        }, 'lc-start'));
      }
      var creatorError = note('creator-error', 'lc-error', creator.error);
      if (creatorError) kids.push(creatorError);
      kids.push(actionButton('Fechar', 'btn-text lc-close', closeCreator, creator.busy));
      return h('div', { class: 'lc-creator' }, kids);
    }

    /**
     * The block for a league detail. Starts the first load for that league by itself and repaints
     * through `ctx.rerender` once it is in. Hidden without the capability and in Telegram, and
     * offline until a list is in; a list already on screen stays offline with its buttons disabled
     * and the offline hint, so a tap that could not be sent is never silent.
     */
    function renderBlock(leagueId) {
      if (!enabled() || !leagueId) return null;
      var off = offline();
      if (state.leagueId !== String(leagueId)) {
        if (off) return null;
        resetState();
        state.leagueId = String(leagueId);
        load();
      }
      if (off && state.status !== 'ready') return null;
      var kids = [h('h2', { class: 'lc-title p6-section-title', text: 'Desafios' })];
      var offlineNote = note('offline', 'lc-hint lc-offline', off ? OFFLINE_HINT : '');
      if (offlineNote) kids.push(offlineNote);
      var noticeNote = note('notice', 'lc-notice', state.notice);
      if (noticeNote) kids.push(noticeNote);
      var errorNote = note('error', 'lc-error', state.error);
      if (errorNote) kids.push(errorNote);
      if (state.status === 'loading' || state.status === 'idle') {
        kids.push(h('p', { class: 'lc-empty', role: 'status', text: 'Carregando desafios...' }));
      } else if (state.status === 'error') {
        kids.push(actionButton('Tentar de novo', 'btn-soft lc-retry', load, false));
      } else {
        if (state.challenges.length) {
          kids.push(h('ul', { class: 'lc-list' }, state.challenges.map(challengeCard)));
        } else {
          kids.push(h('p', { class: 'lc-empty', text: 'Nenhum desafio ativo. Comece um com a liga.' }));
        }
        var live = state.challenges.filter(function (c) { return c.status !== 'ended'; }).length;
        if (state.creator.open) kids.push(creatorPanel());
        else if (live < MAX_ACTIVE) kids.push(actionButton('Novo desafio', 'btn-soft lc-new', openCreator, offline()));
        else kids.push(h('p', { class: 'lc-hint', text: 'Limite de ' + MAX_ACTIVE + ' desafios ativos na liga.' }));
      }
      kids.push(h('p', { class: 'lc-privacy', text: 'Entrar mostra só quantos dias você já fez para quem está na liga. Você pode sair quando quiser.' }));
      return h('section', { class: 'lc-block', id: 'league-challenges', 'aria-label': 'Desafios da liga' }, kids);
    }

    return {
      renderBlock: renderBlock,
      refresh: refresh,
      resetState: resetState,
      isBusy: isBusy,
    };
  }

  var api = {
    create: create,
    perWeekText: perWeekText,
    targetChoices: targetChoices,
    OFFLINE_HINT: OFFLINE_HINT,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ShapeLeagueChallenges = api;
})(typeof window !== 'undefined' ? window : globalThis);
