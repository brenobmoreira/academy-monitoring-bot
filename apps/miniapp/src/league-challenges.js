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
    if (typeof target !== 'number' || typeof duration !== 'number' || !isFinite(target) || !isFinite(duration) || target <= 0 || duration <= 0) {
      return '';
    }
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

  function dateRangeText(startDate, endDate) {
    var start = dayLabel(startDate);
    var end = dayLabel(endDate);
    return start && end ? ' · ' + start + ' a ' + end : '';
  }

  function safeCount(value) {
    return typeof value === 'number' && isFinite(value) && value > 0 ? Math.floor(value) : 0;
  }

  function safeTarget(value) {
    return typeof value === 'number' && isFinite(value) && value >= 1 ? Math.floor(value) : 0;
  }

  function validParticipants(list) {
    return Array.isArray(list) ? list.filter(function (p) { return !!p && typeof p === 'object'; }) : [];
  }

  function isParticipantDone(p, target) {
    if (!p || typeof p !== 'object') return false;
    var done = safeCount(p.done);
    return !!p.completed || (target > 0 && done >= target);
  }

  /**
   * Compact personal + group summary computed solely from the challenge payload already on screen.
   * Never ranks participants by name and never recommends compensatory workouts.
   */
  function challengeSummary(c) {
    var target = safeTarget(c && c.target);
    var people = validParticipants(c && c.participants);
    var me = null;
    var completedParticipants = 0;
    people.forEach(function (p) {
      if (isParticipantDone(p, target)) completedParticipants++;
      if (!me && p.isMe === true) me = p;
    });
    var joined = c && c.joined === false ? false : !!(c && (c.joined || me));
    var myDone = joined && me ? safeCount(me.done) : 0;
    var myCompleted = joined && (me ? isParticipantDone(me, target) : false);
    var remaining = target > 0 ? Math.max(0, target - myDone) : 0;
    var status = c && typeof c.status === 'string' && STATUS_LABELS[c.status] ? c.status : '';
    var state = 'unknown';
    if (joined && myCompleted) state = 'completed';
    else if (status === 'upcoming') state = 'upcoming';
    else if (status === 'ended') state = 'ended';
    else if (status === 'active') state = 'active';

    var personalText = '';
    if (target <= 0) {
      personalText = joined ? 'Seu progresso: ' + daysText(myDone) + '.' : 'Dados da meta indisponíveis.';
    } else if (joined) {
      if (myCompleted) {
        personalText = status === 'ended'
          ? 'Você concluiu a meta: ' + daysText(myDone) + ' de ' + daysText(target) + ' (finalizado).'
          : 'Meta concluída: ' + daysText(myDone) + ' de ' + daysText(target) + '.';
      } else if (status === 'upcoming') {
        personalText = 'Você está dentro · começa amanhã · ' +
          (remaining === 1 ? 'falta 1 dia' : 'faltam ' + remaining + ' dias') +
          ' para a meta (' + myDone + '/' + target + ').';
      } else if (status === 'ended') {
        personalText = 'Desafio finalizado · seu resultado: ' + daysText(myDone) + ' de ' + daysText(target) +
          ' (' + (remaining === 1 ? 'faltou 1 dia' : 'faltaram ' + remaining + ' dias') + ').';
      } else {
        personalText = 'Seu progresso: ' + myDone + '/' + target + ' · ' +
          (remaining === 1 ? 'falta 1 dia para a meta.' : 'faltam ' + remaining + ' dias para a meta.');
      }
    } else if (status === 'upcoming') {
      personalText = 'Desafio futuro · você ainda não entrou (meta: ' + daysText(target) + ').';
    } else if (status === 'ended') {
      personalText = 'Desafio finalizado · você não participou.';
    } else {
      personalText = 'Você ainda não entrou · meta de ' + daysText(target) + '.';
    }

    var total = people.length;
    var groupText = total === 0
      ? '0 participantes atingiram a meta.'
      : completedParticipants + ' de ' + total +
        (total === 1 ? ' participante atingiu a meta.' : (completedParticipants === 1 ? ' participantes atingiu a meta.' : ' participantes atingiram a meta.'));

    return {
      joined: joined,
      target: target,
      myDone: myDone,
      remaining: remaining,
      myCompleted: myCompleted,
      status: status,
      state: state,
      totalParticipants: total,
      completedParticipants: completedParticipants,
      personalText: personalText,
      groupText: groupText,
    };
  }

  /**
   * Generic pt-BR share text with ONLY challenge kind, personal days and target.
   * Never includes league name, people, exact dates, invite codes, links, images or third-party data.
   */
  function buildShareText(c, summary) {
    if (!c || !KIND_LABELS[c.kind]) return '';
    var s = summary || challengeSummary(c);
    if (!s.joined || s.target <= 0) return '';
    var kindLabel = KIND_LABELS[c.kind];
    if (s.myCompleted) {
      return 'Concluí minha meta no desafio de ' + kindLabel + ': ' + daysText(s.myDone) + ' de ' + daysText(s.target) + '.';
    }
    return 'Meu progresso no desafio de ' + kindLabel + ': ' + daysText(s.myDone) + ' de ' + daysText(s.target) + '.';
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
    var shareSeq = 0;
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

    function freshShare() {
      shareSeq++;
      return { id: '', text: '', notice: '', error: '', busy: false, seq: shareSeq };
    }

    function clearShare() {
      forget('share-notice');
      forget('share-error');
      state.share = freshShare();
    }

    function resetState() {
      epoch++;
      state = {
        leagueId: '', account: '', sessionGen: null,
        status: 'idle', error: '', challenges: [], notice: '', busyId: '', confirmId: '',
        creator: freshCreator(), share: freshShare(), loadSeq: 0, writes: 0,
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
        syncShareWithChallenges();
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
      if (state.account && (state.account !== ctx.getAccount() || state.sessionGen !== ctx.getSessionGen())) {
        resetState();
        return;
      }
      state.notice = '';
      state.confirmId = '';
      clearShare();
      if (!state.creator.busy) state.creator = freshCreator();
      load();
    }

    /** Discards an open share preview if its challenge disappeared, is no longer joined or changed text. */
    function syncShareWithChallenges() {
      if (!state.share || !state.share.id) return;
      var match = null;
      state.challenges.forEach(function (item) {
        if (item.id === state.share.id) match = item;
      });
      if (!match) { clearShare(); return; }
      var nextText = buildShareText(match);
      if (!nextText || nextText !== state.share.text) clearShare();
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
      syncShareWithChallenges();
    }

    function failure(err) {
      var shared = ctx.C && typeof ctx.C.apiErrorText === 'function' ? ctx.C.apiErrorText(err) : '';
      return ERRORS[err && err.code] || shared || 'Não consegui concluir agora. Tente de novo.';
    }

    /* creation: type -> duration -> goal (three taps) -------------------------------------------- */

    function openCreator() {
      clearShare();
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
      clearShare();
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
        syncShareWithChallenges();
        forget('notice');
        state.notice = 'Desafio cancelado.';
      }));
    }

    /* personal progress share (explicit preview, gesture-only, no network) ----------------------- */

    function findChallengeById(id) {
      var found = null;
      state.challenges.forEach(function (c) {
        if (c.id === id) found = c;
      });
      return found;
    }

    function canShareId(id) {
      if (!enabled() || !state.share || state.share.id !== id || !state.share.text) return false;
      var c = findChallengeById(id);
      if (!c) return false;
      var summary = challengeSummary(c);
      return summary.joined && summary.target > 0;
    }

    function openShare(c) {
      if (!enabled() || state.busyId) return;
      var text = buildShareText(c);
      if (!text) return;
      state.confirmId = '';
      clearShare();
      state.share.id = c.id;
      state.share.text = text;
      repaint();
    }

    function closeShare() {
      clearShare();
      repaint();
    }

    function selectPreviewText(id) {
      try {
        var doc = env.document;
        if (!doc || typeof doc.querySelectorAll !== 'function') return;
        var cards = doc.querySelectorAll('.lc-card');
        for (var i = 0; i < cards.length; i++) {
          if (cards[i].getAttribute('data-challenge') === id) {
            var field = typeof cards[i].querySelector === 'function' ? cards[i].querySelector('.lc-share-text') : null;
            if (field) {
              if (typeof field.focus === 'function') field.focus();
              if (typeof field.select === 'function') field.select();
            }
            break;
          }
        }
      } catch (e) { /* manual selection fallback only */ }
    }

    function copyShareText(id) {
      if (!canShareId(id) || state.share.busy || state.busyId) return false;
      var nav = env.navigator || {};
      var current = guard();
      var seq = state.share.seq;
      var text = state.share.text;
      var onFail = function () {
        if (!current() || !state.share || state.share.seq !== seq || state.share.id !== id) return;
        state.share.busy = false;
        state.share.notice = '';
        forget('share-error');
        state.share.error = 'Não consegui copiar automaticamente. Selecione e copie o texto da prévia manualmente.';
        repaint();
        selectPreviewText(id);
      };
      if (!nav.clipboard || typeof nav.clipboard.writeText !== 'function') {
        onFail();
        return false;
      }
      state.share.busy = true;
      state.share.notice = '';
      state.share.error = '';
      repaint();
      try {
        Promise.resolve(nav.clipboard.writeText(text)).then(function () {
          if (!current() || !state.share || state.share.seq !== seq || state.share.id !== id) return;
          state.share.busy = false;
          state.share.error = '';
          forget('share-notice');
          state.share.notice = 'Texto copiado.';
          repaint();
        }, onFail);
      } catch (e) {
        onFail();
        return false;
      }
      return true;
    }

    function shareViaWeb(id) {
      if (!canShareId(id) || state.share.busy || state.busyId) return false;
      var nav = env.navigator || {};
      if (typeof nav.share !== 'function') {
        forget('share-error');
        state.share.notice = '';
        state.share.error = 'Compartilhamento direto indisponível aqui. Use Copiar texto ou copie da prévia.';
        repaint();
        return false;
      }
      var current = guard();
      var seq = state.share.seq;
      var text = state.share.text;
      var onError = function (err) {
        if (!current() || !state.share || state.share.seq !== seq || state.share.id !== id) return;
        state.share.busy = false;
        if (err && err.name === 'AbortError') {
          repaint();
          return;
        }
        state.share.notice = '';
        forget('share-error');
        state.share.error = 'Não consegui abrir o compartilhamento. Você pode copiar o texto da prévia.';
        repaint();
      };
      state.share.busy = true;
      state.share.notice = '';
      state.share.error = '';
      repaint();
      try {
        Promise.resolve(nav.share({ text: text })).then(function () {
          if (!current() || !state.share || state.share.seq !== seq || state.share.id !== id) return;
          state.share.busy = false;
          state.share.error = '';
          forget('share-notice');
          state.share.notice = 'Texto enviado para compartilhamento.';
          repaint();
        }, onError);
      } catch (err) {
        onError(err);
        return false;
      }
      return true;
    }

    /* rendering ---------------------------------------------------------------------------------- */

    function bar(done, target, name) {
      var safeDone = safeCount(done);
      var safeT = safeTarget(target);
      var complete = safeT > 0 && safeDone >= safeT;
      var pct = safeT > 0 ? Math.max(0, Math.min(100, Math.round(safeDone / safeT * 100))) : 0;
      var fill = h('span', { class: 'lc-bar-fill' });
      if (fill.style) fill.style.width = pct + '%';
      return h('span', {
        class: 'lc-bar' + (complete ? ' is-done' : ''), role: 'progressbar',
        'aria-valuemin': '0', 'aria-valuemax': String(safeT), 'aria-valuenow': String(safeT > 0 ? Math.min(safeDone, safeT) : 0),
        'aria-label': 'Progresso de ' + (name || 'participante'),
      }, fill);
    }

    function participantRow(p, target) {
      var name = String(p.displayName || '');
      var done = safeCount(p.done);
      var safeT = safeTarget(target);
      var complete = isParticipantDone(p, safeT);
      return h('li', { class: 'lc-person' + (complete ? ' is-done' : '') + (p.isMe ? ' is-me' : '') },
        h('div', { class: 'lc-person-line' },
          h('span', { class: 'lc-person-name', text: p.isMe ? name + ' (você)' : name }),
          h('span', { class: 'lc-person-count', text: done + '/' + safeT + (complete ? ' · concluído' : '') })),
        bar(done, safeT, name));
    }

    /** Cancelling cannot be undone: it ends on the shared slide-to-confirm (src/slide-confirm.js). */
    function slideConfirm(opts) {
      return SlideConfirm.render(h, opts);
    }

    function actionButton(label, className, onclick, disabled) {
      return h('button', { type: 'button', class: className, text: label, onclick: onclick, disabled: disabled });
    }

    function sharePreviewPanel(c) {
      var share = state.share;
      if (!share || share.id !== c.id || !share.text) return null;
      var nav = env.navigator || {};
      var canWebShare = typeof nav.share === 'function';
      var shareActions = [];
      if (canWebShare) {
        shareActions.push(actionButton(
          share.busy ? 'Compartilhando…' : 'Compartilhar agora',
          'btn-soft lc-share-web',
          function () { shareViaWeb(c.id); },
          share.busy || !!state.busyId
        ));
      }
      shareActions.push(actionButton(
        'Copiar texto',
        'btn-soft lc-share-copy',
        function () { copyShareText(c.id); },
        share.busy || !!state.busyId
      ));
      shareActions.push(actionButton(
        'Fechar prévia',
        'btn-text lc-share-close',
        closeShare,
        false
      ));
      var feedback = share.error
        ? note('share-error', 'lc-error lc-share-feedback', share.error)
        : note('share-notice', 'lc-notice lc-share-feedback', share.notice);
      return h('div', { class: 'lc-share-preview', role: 'region', 'aria-label': 'Prévia do texto para compartilhar' },
        h('p', { class: 'lc-share-title', text: 'Prévia para compartilhar' }),
        h('textarea', {
          class: 'lc-share-text',
          readonly: true,
          rows: '3',
          'aria-label': 'Texto para compartilhar',
          value: share.text,
          text: share.text,
        }),
        h('p', { class: 'lc-hint lc-share-note', text: 'Vai só este texto: sem nome da liga, pessoas, datas, links ou outros dados.' }),
        feedback,
        h('div', { class: 'lc-actions' }, shareActions));
    }

    function challengeCard(c) {
      var busy = state.busyId === c.id;
      var anyBusy = !!state.busyId || offline();
      var ended = c.status === 'ended';
      var summary = challengeSummary(c);
      var participants = validParticipants(c.participants);
      var people = participants.length
        ? h('ul', { class: 'lc-people' }, participants.map(function (p) { return participantRow(p, summary.target); }))
        : h('p', { class: 'lc-empty', text: 'Ninguém entrou ainda.' });
      var buttons = [];
      // Leaving an ended challenge would drop the result for good (re-entry is closed), so hide it.
      if (summary.joined && !ended) {
        buttons.push(actionButton('Sair', 'btn-text lc-leave', function () { leaveChallenge(c); }, anyBusy));
      } else if (!ended) {
        buttons.push(actionButton('Entrar', 'btn-soft lc-join', function () { joinChallenge(c); }, anyBusy));
      }
      if (summary.joined && summary.target > 0 && state.share.id !== c.id) {
        buttons.push(actionButton(
          summary.myCompleted ? 'Compartilhar conquista' : 'Compartilhar progresso',
          'btn-soft lc-share-open',
          function () { openShare(c); },
          !!state.busyId
        ));
      }
      if (c.canCancel && state.confirmId !== c.id) {
        buttons.push(actionButton('Cancelar', 'btn-text lc-cancel', function () {
          clearShare();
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
      var duration = safeTarget(c.durationDays);
      var rate = perWeekText(summary.target, duration);
      var metaText = (summary.target > 0 && duration > 0
        ? 'Meta: ' + daysText(summary.target) + ' de ' + daysText(duration) + (rate ? ' (' + rate + ')' : '')
        : 'Meta indisponível') + dateRangeText(c.startDate, c.endDate);
      var summaryBlock = h('div', { class: 'lc-summary', 'data-state': summary.state },
        h('p', { class: 'lc-summary-me', text: summary.personalText }),
        h('p', { class: 'lc-summary-group', text: summary.groupText }));
      return h('li', { class: 'lc-card' + (ended ? ' is-ended' : ''), 'data-challenge': c.id, 'aria-busy': busy ? 'true' : null },
        h('div', { class: 'lc-card-head' },
          h('h3', { class: 'lc-card-title', text: KIND_LABELS[c.kind] }),
          h('span', { class: 'lc-status', text: STATUS_LABELS[c.status] || '' })),
        h('p', { class: 'lc-card-meta', text: metaText }),
        summaryBlock,
        people,
        h('div', { class: 'lc-actions' }, buttons),
        sharePreviewPanel(c),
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
      var acct = ctx.getAccount();
      var gen = ctx.getSessionGen();
      var ownerChanged = !!state.account && (state.account !== acct || state.sessionGen !== gen);
      if (state.leagueId !== String(leagueId) || ownerChanged) {
        if (off) {
          if (ownerChanged) resetState();
          else clearShare();
          return null;
        }
        resetState();
        state.leagueId = String(leagueId);
        state.account = acct;
        state.sessionGen = gen;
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
    challengeSummary: challengeSummary,
    buildShareText: buildShareText,
    OFFLINE_HINT: OFFLINE_HINT,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ShapeLeagueChallenges = api;
})(typeof window !== 'undefined' ? window : globalThis);
