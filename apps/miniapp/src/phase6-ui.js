/**
 * Shape Phase 6 UI: 1-Tap Plan Templates & Private Monthly Leagues (Strava/Ember minimalist).
 * Classic browser script exposing global ShapePhase6UI. Zero external deps, strict DOM/XSS safety
 * (no innerHTML with user or API data; exclusively createElement + textContent).
 */
(function (root) {
  'use strict';
  // Shared slide-to-confirm (src/slide-confirm.js, loaded first by index.html).
  var SlideConfirm = root.ShapeSlideConfirm || (typeof require === 'function' ? require('./slide-confirm.js') : null);

  var MONTH_NAMES = [
    'JANEIRO', 'FEVEREIRO', 'MARÇO', 'ABRIL', 'MAIO', 'JUNHO',
    'JULHO', 'AGOSTO', 'SETEMBRO', 'OUTUBRO', 'NOVEMBRO', 'DEZEMBRO',
  ];
  var PASSWORD_WHITESPACE_MSG = 'A senha não pode começar nem terminar com espaços.';

  function create(ctx) {
    var h = ctx.h;

    function isOffline() {
      return !!(root.navigator && root.navigator.onLine === false);
    }

    /** Shared sliding indicator for segmented controls (src/seg-pill.js); a no-op without it. */
    function segPill(el, key) {
      if (root.ShapeSegPill && typeof root.ShapeSegPill.attach === 'function') root.ShapeSegPill.attach(el, key);
      return el;
    }

    /** Irreversible actions end on the shared slide-to-confirm (src/slide-confirm.js). */
    function slideConfirm(opts) {
      return SlideConfirm.render(h, opts);
    }
    var els = ctx.els;
    var S = ctx.S;

    // Monotonic request & view sequence counters (never reset on logout/resetState)
    var templatesReqSeq = 0;
    var leaguesListReqSeq = 0;
    var leagueDetailReqSeq = 0;
    var detailViewSeq = 0;
    var tokensListReqSeq = 0;
    var profileVisitSeq = 0;
    var aiCopySeq = 0;

    // -------------------------------------------------------------------------
    // Isolated in-memory state (cleared 100% on logout or account switch)
    // -------------------------------------------------------------------------
    var templatesState = makeEmptyTemplatesState();
    var leaguesState = makeEmptyLeaguesState();
    var aiConnectState = makeEmptyAiConnectState();
    var passwordState = makeEmptyPasswordState();

    /**
     * A visible message without a live role: the view is redrawn on every change, so the text is
     * spoken once through the app's fixed live region (announce, one slot per key, src/app.js).
     */
    function announce(key, text) {
      if (typeof ctx.announce === 'function') ctx.announce(text, 'p6:' + key);
    }
    /** Forgets a slot right before its message is set, so the same text twice is read twice. */
    function forget(key) {
      if (typeof ctx.forgetAnnouncement === 'function') ctx.forgetAnnouncement('p6:' + key);
    }
    function messageEl(key, className, text) {
      announce(key, text);
      return text ? h('p', { class: className, text: text }) : null;
    }

    // Feed tab, fire reaction and member removal (src/league-social.js).
    var social = root.ShapeLeagueSocial
      ? root.ShapeLeagueSocial.create({
        h: h,
        announce: ctx.announce,
        forgetAnnouncement: ctx.forgetAnnouncement,
        hasFeature: ctx.hasFeature,
        todayIso: todayIso,
        request: function (path, method, body) {
          return apiRequest(path, method, body, ctx.getAccount(), currentGen());
        },
        isViewing: function (leagueId) {
          return S.screen === 'leagues' && leaguesState.mode === 'detail' && leaguesState.detailId === leagueId;
        },
        render: function () { renderLeagues(); },
        focus: focusById,
        reloadDetail: function () { loadLeagueDetail(leaguesState.detailId, leaguesState.detailMonth); },
        askRotateCode: function () {
          leaguesState.confirmAction = 'rotate';
          leaguesState.actionError = '';
          renderLeagues();
          focusById('p6-confirm-rotate');
          // The confirm box renders below the board; focus uses preventScroll, so bring it into view.
          var box = els.view && typeof els.view.querySelector === 'function'
            ? els.view.querySelector('#p6-confirm-rotate')
            : null;
          if (box && typeof box.scrollIntoView === 'function') {
            try { box.scrollIntoView({ block: 'nearest' }); } catch (_) { /* old engines */ }
          }
        },
      })
      : null;

    function focusById(id) {
      var node = els.view && typeof els.view.querySelector === 'function' ? els.view.querySelector('#' + id) : null;
      if (!node || typeof node.focus !== 'function') return;
      try { node.focus({ preventScroll: true }); } catch (_) { node.focus(); }
    }

    function makeEmptyTemplatesState() {
      return {
        open: false,
        status: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
        error: '',
        templates: [],
        expandedId: '',
        confirmReplaceId: '',
      };
    }

    function makeEmptyLeaguesState() {
      return {
        mode: 'list', // 'list' | 'detail'
        listStatus: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
        listError: '',
        listNotice: '',
        leagues: [],
        formMode: '', // '' | 'create' | 'join'
        createName: '',
        createBusy: false,
        createError: '',
        joinCode: '',
        joinBusy: false,
        joinError: '',
        detailId: '',
        detailMonth: '',
        currentMonth: '',
        detailStatus: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
        detailError: '',
        detail: null,
        detailNotice: '',
        expandedMemberSlug: '',
        copyFeedback: '',
        optionsOpen: false,
        confirmAction: '', // '' | 'leave' | 'rotate' | 'delete'
        busyLeagueOps: {},
        actionError: '',
      };
    }

    function makeEmptyAiConnectState() {
      return {
        visitSeq: profileVisitSeq,
        status: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
        error: '',
        notice: '',
        tokens: [],
        mcpPath: '/mcp',
        maxActive: 10,
        formOpen: false,
        formName: '',
        formScope: 'read', // 'read' | 'read_write'
        createBusy: false,
        createError: '',
        oneTimeSecret: '',
        oneTimeTokenInfo: null,
        copyFeedback: '',
        confirmRevokeId: '',
        busyRevokeIds: {},
        actionError: '',
        pendingFocusId: '',
      };
    }

    function makeEmptyPasswordState() {
      return {
        visitSeq: profileVisitSeq,
        formOpen: false,
        currentPassword: '',
        newPassword: '',
        confirmPassword: '',
        busy: false,
        error: '',
        pendingFocusId: '',
      };
    }

    function onEnterProfile() {
      profileVisitSeq += 1;
      aiConnectState.visitSeq = profileVisitSeq;
      passwordState.visitSeq = profileVisitSeq;
    }

    function clearAiConnectSecret() {
      profileVisitSeq += 1;
      aiConnectState.visitSeq = profileVisitSeq;
      aiConnectState.oneTimeSecret = '';
      aiConnectState.oneTimeTokenInfo = null;
      aiConnectState.copyFeedback = '';
      aiConnectState.confirmRevokeId = '';
      passwordState.visitSeq = profileVisitSeq;
      passwordState.currentPassword = '';
      passwordState.newPassword = '';
      passwordState.confirmPassword = '';
      passwordState.formOpen = false;
      passwordState.error = '';
      passwordState.pendingFocusId = '';
    }

    function resetState() {
      profileVisitSeq += 1;
      aiCopySeq += 1;
      templatesState = makeEmptyTemplatesState();
      leaguesState = makeEmptyLeaguesState();
      if (social) social.reset('');
      aiConnectState = makeEmptyAiConnectState();
      passwordState = makeEmptyPasswordState();
    }

    // -------------------------------------------------------------------------
    // Session & API helpers (strict sessionGen + owner guards)
    // -------------------------------------------------------------------------
    function currentGen() {
      return typeof ctx.getSessionGen === 'function' ? ctx.getSessionGen() : 0;
    }

    function isCurrentSession(gen, owner) {
      return !!owner && gen === currentGen() && owner === ctx.getAccount();
    }

    function handleAuthOrAccountError(err, owner, gen) {
      if (!isCurrentSession(gen, owner)) return true;
      // One rule for every PWA screen (app.js handleSessionError): 401/403 lock, except a 403
      // `forbidden` (only the league owner may do that), which stays with the screen.
      return typeof ctx.handleSessionError === 'function' && !!ctx.handleSessionError(err);
    }

    function apiRequest(path, method, body, owner, gen) {
      return ctx.standaloneRequest(path, method, body, owner).then(function (data) {
        if (!isCurrentSession(gen, owner)) {
          return { ok: false, stale: true, handledAuth: false };
        }
        return { ok: true, stale: false, handledAuth: false, data: data };
      }, function (err) {
        if (!isCurrentSession(gen, owner)) {
          return { ok: false, stale: true, handledAuth: false };
        }
        if (handleAuthOrAccountError(err, owner, gen)) {
          return { ok: false, stale: false, handledAuth: true, err: err };
        }
        return { ok: false, stale: false, handledAuth: false, err: err };
      });
    }

    // "Apague alguns itens" means nothing for an invite code: these limits are on how often it changes.
    var ROTATE_ERRORS = {
      limit_reached: 'Você já trocou o código muitas vezes. Use o código atual ou tente de novo mais tarde.',
      rate_limited: 'Muitas trocas de código seguidas. Aguarde um pouco e tente de novo.',
      attempt_limit: 'Muitas trocas de código seguidas. Aguarde um pouco e tente de novo.',
    };

    function formatApiError(err, fallback) {
      if (!err) return fallback;
      if (err.status === 409 && err.code === 'league_full') {
        return 'Esta liga já atingiu o limite de membros.';
      }
      if (err.status === 409 && err.code === 'league_limit') {
        return 'Você atingiu o limite de ligas ativas.';
      }
      if (err.status === 403 && err.code === 'forbidden') {
        return 'Apenas o criador da liga pode fazer esta ação.';
      }
      // 429, 409 limit_reached, 422 invalid_text, 400 json and timeouts: same text as phase 5.
      var shared = apiErrorText(err);
      if (shared) return shared;
      if (err.status === 422 && Array.isArray(err.errors) && err.errors.length) {
        var parts = err.errors.slice(0, 3).map(function (item) {
          var p = item && item.path ? String(item.path) : '';
          var m = item && item.message ? String(item.message) : '';
          return p && m ? (p + ': ' + m) : (m || p);
        }).filter(Boolean);
        if (parts.length) return 'Dados inválidos: ' + parts.join(' · ');
      }
      return fallback;
    }

    function apiErrorText(err) {
      var core = ctx.C || root.ShapeCore;
      return core && typeof core.apiErrorText === 'function' ? core.apiErrorText(err) : '';
    }

    // -------------------------------------------------------------------------
    // Date & formatting helpers
    // -------------------------------------------------------------------------
    function nowDateObj() {
      var ms = (typeof root.__shapeNow === 'function') ? root.__shapeNow() : Date.now();
      return new Date(ms);
    }

    function todayIso() {
      var catalogToday = (S && S.catalog && typeof S.catalog.today === 'string')
        ? S.catalog.today.trim()
        : '';
      if (/^\d{4}-\d{2}-\d{2}$/.test(catalogToday)) {
        return catalogToday;
      }
      var accountTz = (S && S.catalog && typeof S.catalog.tz === 'string' && S.catalog.tz.trim())
        ? S.catalog.tz.trim()
        : 'America/Sao_Paulo';
      var d = nowDateObj();
      try {
        var parts = new Intl.DateTimeFormat('en-CA', {
          timeZone: accountTz,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).formatToParts(d);
        var map = {};
        parts.forEach(function (p) { map[p.type] = p.value; });
        if (map.year && map.month && map.day) {
          return map.year + '-' + map.month + '-' + map.day;
        }
      } catch (e) { /* fallback to local */ }
      var y = d.getFullYear();
      var m = String(d.getMonth() + 1).padStart(2, '0');
      var day = String(d.getDate()).padStart(2, '0');
      return y + '-' + m + '-' + day;
    }

    function shiftMonth(monthStr, delta) {
      var m = /^(\d{4})-(\d{2})$/.exec(String(monthStr || ''));
      if (!m) return '';
      var year = Number(m[1]);
      var mon = Number(m[2]) - 1 + delta;
      var d = new Date(Date.UTC(year, mon, 1));
      return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
    }

    function formatMonthLabel(monthStr) {
      var m = /^(\d{4})-(\d{2})$/.exec(String(monthStr || ''));
      if (!m) return String(monthStr || '').toUpperCase();
      var idx = Number(m[2]) - 1;
      var name = MONTH_NAMES[idx] || m[2];
      return name + ' ' + m[1];
    }

    function seasonStatusTag(season, currentMonth) {
      var monthStr = season && season.month ? String(season.month) : '';
      var endDate = season && season.endDate ? String(season.endDate) : '';
      var cur = currentMonth || todayIso().slice(0, 7);
      if (monthStr && cur && monthStr < cur) {
        return { closed: true, text: 'ENCERRADA' };
      }
      if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
        var today = todayIso();
        var tMs = Date.parse(today + 'T00:00:00Z');
        var eMs = Date.parse(endDate + 'T00:00:00Z');
        if (Number.isFinite(tMs) && Number.isFinite(eMs)) {
          var diff = Math.round((eMs - tMs) / 86400000);
          if (diff < 0) return { closed: true, text: 'ENCERRADA' };
          if (diff === 0) return { closed: false, text: 'ÚLTIMO DIA' };
          if (diff === 1) return { closed: false, text: 'FALTA 1 DIA' };
          return { closed: false, text: 'FALTAM ' + diff + ' DIAS' };
        }
      }
      return { closed: false, text: 'EM ANDAMENTO' };
    }

    function initialsFor(name) {
      var clean = String(name || '').trim();
      if (!clean) return '?';
      var words = clean.split(/\s+/).filter(Boolean);
      if (words.length >= 2) {
        return (words[0].charAt(0) + words[words.length - 1].charAt(0)).toUpperCase();
      }
      return clean.slice(0, 2).toUpperCase();
    }

    function normalizeInviteCode(raw) {
      return String(raw || '').trim().toUpperCase().replace(/[\s-]+/g, '');
    }

    function pluralize(n, singular, plural) {
      return n + ' ' + (n === 1 ? singular : plural);
    }

    function speakMascot(mood, text, screen) {
      if (!text) return;
      if (screen && S.screen !== screen) return;
      if (typeof ctx.setMascot === 'function') {
        ctx.setMascot(mood, text, { screen: screen });
      } else if (typeof ctx.say === 'function') {
        var alias = { proud: 'happy', focus: 'focused', acknowledge: 'idle' };
        ctx.say(alias[mood] || mood || 'idle', text);
      }
    }

    function flashCopiedBtn(btn) {
      var M = root.ShapeMotion;
      if (btn && M && typeof M.flashCopied === 'function') M.flashCopied(btn);
    }

    function showToast(text, opts) {
      var M = root.ShapeMotion;
      if (M && typeof M.toast === 'function') M.toast(text, opts);
    }

    function announceLeagueDetail(detail) {
      if (!detail || S.screen !== 'leagues') return;
      var season = detail.season || null;
      var leaderboard = Array.isArray(detail.leaderboard) ? detail.leaderboard : [];
      var me = leaderboard.find(function (m) { return !!m.isMe; }) || null;
      if (!me || !leaderboard.length) return;

      var activeMonth = (season && season.month) || leaguesState.detailMonth || leaguesState.currentMonth || todayIso().slice(0, 7);
      var currentMonth = leaguesState.currentMonth || todayIso().slice(0, 7);
      var statusInfo = seasonStatusTag(season || { month: activeMonth }, currentMonth);
      var myRank = Number(me.rank) || 0;
      var myPoints = Number(me.totalPoints) || 0;
      var leaderPoints = Number(leaderboard[0].totalPoints) || 0;

      if (statusInfo.closed) {
        if (myRank === 1) {
          speakMascot('proud', 'Campeão da temporada! Bora defender o título neste mês.', 'leagues');
        } else if (myRank > 1) {
          speakMascot('idle', 'Temporada encerrada em #' + myRank + '. Mês novo, placar zerado!', 'leagues');
        }
        return;
      }

      if (leaderPoints === 0) {
        speakMascot('focus', 'Placar zerado! Um treino hoje já te coloca na liderança.', 'leagues');
        return;
      }

      if (myRank === 1 && myPoints > 0) {
        speakMascot('proud', 'Você está liderando! Mantém a constância que ninguém encosta.', 'leagues');
        return;
      }

      if (myRank > 1) {
        var meIdx = leaderboard.indexOf(me);
        var above = null;
        for (var i = meIdx - 1; i >= 0; i--) {
          if ((Number(leaderboard[i].totalPoints) || 0) > myPoints) {
            above = leaderboard[i];
            break;
          }
        }
        if (!above) above = meIdx > 0 ? leaderboard[meIdx - 1] : leaderboard[0];
        var diff = Math.max(0, (Number(above && above.totalPoints) || 0) - myPoints);
        var aboveName = String((above && (above.displayName || above.slug)) || 'o líder');
        speakMascot('focus', 'Faltam ' + diff + ' pts pra passar ' + aboveName + '. Um treino hoje já aproxima!', 'leagues');
      }
    }

    // =========================================================================
    // 1. 1-TAP PLAN TEMPLATES (inside Plan Editor)
    // =========================================================================

    function isTemplatesOpen() {
      return !!templatesState.open;
    }

    function openTemplatesPanel() {
      if (!ctx.hasFeature('planTemplates') || !ctx.getAccount()) return;
      templatesState.open = true;
      templatesState.confirmReplaceId = '';
      if (templatesState.status === 'idle' || templatesState.status === 'error') {
        loadTemplates();
      } else if (S.screen === 'plan_editor') {
        ctx.renderPlanEditor();
      }
    }

    function toggleTemplatesPanel() {
      if (templatesState.open) {
        templatesState.open = false;
        templatesState.confirmReplaceId = '';
        if (S.screen === 'plan_editor') ctx.renderPlanEditor();
        return;
      }
      openTemplatesPanel();
    }

    function loadTemplates() {
      var owner = ctx.getAccount();
      if (!owner) return;
      var gen = currentGen();
      var reqId = ++templatesReqSeq;
      templatesState.status = 'loading';
      templatesState.error = '';
      if (S.screen === 'plan_editor') ctx.renderPlanEditor();
      apiRequest('plan/templates', 'GET', undefined, owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || reqId !== templatesReqSeq || !isCurrentSession(gen, owner)) return;
        if (!res.ok) {
          templatesState.status = 'error';
          templatesState.error = formatApiError(res.err, 'Não foi possível carregar as fichas prontas agora.');
          if (S.screen === 'plan_editor') ctx.renderPlanEditor();
          return;
        }
        var data = res.data;
        templatesState.templates = Array.isArray(data && data.templates) ? data.templates.slice() : [];
        templatesState.status = 'ready';
        if (S.screen === 'plan_editor') ctx.renderPlanEditor();
      });
    }

    function isPlanBusy() {
      return typeof ctx.isPlanBusy === 'function' && !!ctx.isPlanBusy();
    }

    function commitTemplate(tpl) {
      if (!tpl || isPlanBusy() || typeof ctx.applyTemplateToPlan !== 'function') return false;
      var applied = ctx.applyTemplateToPlan(tpl);
      if (applied === true) {
        templatesState.open = false;
        templatesState.confirmReplaceId = '';
        templatesState.expandedId = '';
        if (S.screen === 'plan_editor') {
          ctx.renderPlanEditor();
          speakMascot('happy', 'Ficha pronta carregada! Agora é só revisar e salvar.', 'plan_editor');
        }
        return true;
      }
      return false;
    }

    function requestApplyTemplate(tpl) {
      if (!tpl || isPlanBusy()) return;
      var hasSessions = typeof ctx.hasPlanDraftSessions === 'function' && ctx.hasPlanDraftSessions();
      if (hasSessions) {
        templatesState.confirmReplaceId = String(tpl.id || '');
        if (S.screen === 'plan_editor') ctx.renderPlanEditor();
        return;
      }
      commitTemplate(tpl);
    }

    function renderTemplatesPanel() {
      if (!templatesState.open || !ctx.hasFeature('planTemplates')) return null;

      var head = h('div', { class: 'p6-tpl-head' },
        h('div', {},
          h('span', { class: 'p6-eyebrow', text: 'COMECE EM 1 TOQUE' }),
          h('h2', { class: 'p6-section-title', text: 'Fichas prontas' })),
        h('button', {
          type: 'button',
          class: 'btn-text',
          text: 'Fechar',
          onclick: function () {
            templatesState.open = false;
            templatesState.confirmReplaceId = '';
            if (S.screen === 'plan_editor') ctx.renderPlanEditor();
          },
        }));

      announce('tplError', templatesState.status === 'error' ? templatesState.error : '');
      if (templatesState.status === 'loading') {
        return h('section', { class: 'p6-tpl-panel', id: 'p6-templates-panel', role: 'status', 'aria-busy': 'true' },
          head,
          h('p', { class: 'p6-muted', text: 'Carregando fichas prontas…' }));
      }

      if (templatesState.status === 'error') {
        return h('section', { class: 'p6-tpl-panel', id: 'p6-templates-panel' },
          head,
          h('p', { class: 'p6-error', text: templatesState.error }),
          h('button', {
            type: 'button',
            class: 'btn-soft mt-8',
            text: 'Tentar novamente',
            onclick: loadTemplates,
          }));
      }

      if (!templatesState.templates.length) {
        return h('section', { class: 'p6-tpl-panel', id: 'p6-templates-panel' },
          head,
          h('p', { class: 'p6-muted', text: 'Nenhuma ficha pronta disponível no momento.' }));
      }

      var planBusy = isPlanBusy();
      var list = h('ul', { class: 'p6-flat-list' }, templatesState.templates.map(function (tpl) {
        var tplId = String(tpl.id || '');
        var expanded = templatesState.expandedId === tplId;
        var confirming = templatesState.confirmReplaceId === tplId;
        var sessions = Array.isArray(tpl.sessions) ? tpl.sessions : [];
        var daysLabel = tpl.daysPerWeek ? (tpl.daysPerWeek + 'x/sem') : (sessions.length + 'x/sem');

        var toggleBtn = h('button', {
          type: 'button',
          class: 'p6-tpl-toggle',
          'aria-expanded': String(expanded),
          onclick: function () {
            templatesState.expandedId = expanded ? '' : tplId;
            if (expanded) templatesState.confirmReplaceId = '';
            if (S.screen === 'plan_editor') ctx.renderPlanEditor();
          },
        },
        h('div', { class: 'p6-tpl-row-top' },
          h('strong', { class: 'p6-tpl-name', text: String(tpl.name || 'Ficha') }),
          h('span', { class: 'p6-tpl-meta', text: daysLabel })),
        tpl.description ? h('p', { class: 'p6-tpl-desc', text: String(tpl.description) }) : null);

        var detailEl = null;
        if (expanded) {
          var sessNames = sessions.map(function (s) { return String(s && s.name || 'Sessão'); }).join(' · ');
          var actionRow = confirming
            ? h('div', { class: 'p6-inline-confirm', role: 'group', 'aria-label': 'Substituir ficha em edição?' },
              h('span', { class: 'p6-confirm-label', text: 'Substituir ficha em edição?' }),
              h('div', { class: 'p6-confirm-btns' },
                h('button', {
                  type: 'button',
                  class: 'btn-primary p6-btn-compact',
                  disabled: planBusy,
                  text: 'Confirmar',
                  onclick: function () { commitTemplate(tpl); },
                }),
                h('button', {
                  type: 'button',
                  class: 'btn-text',
                  disabled: planBusy,
                  text: 'Cancelar',
                  onclick: function () {
                    templatesState.confirmReplaceId = '';
                    if (S.screen === 'plan_editor') ctx.renderPlanEditor();
                  },
                })))
            : h('div', { class: 'p6-tpl-actions' },
              h('button', {
                type: 'button',
                class: 'btn-primary p6-btn-compact',
                disabled: planBusy,
                text: 'Usar esta ficha',
                onclick: function () { requestApplyTemplate(tpl); },
              }));

          detailEl = h('div', { class: 'p6-tpl-detail' },
            sessNames ? h('p', { class: 'p6-tpl-sessions', text: sessNames }) : null,
            actionRow);
        }

        return h('li', { class: 'p6-flat-row' }, toggleBtn, detailEl);
      }));

      return h('section', { class: 'p6-tpl-panel', id: 'p6-templates-panel' }, head, list);
    }

    // =========================================================================
    // 2. PRIVATE MONTHLY LEAGUES (S.screen === 'leagues')
    // =========================================================================

    function isLeagueActionBusy(leagueId) {
      return !!(leagueId && leaguesState.busyLeagueOps && leaguesState.busyLeagueOps[leagueId] > 0);
    }

    function setLeagueActionBusy(leagueId, delta) {
      if (!leagueId) return;
      if (!leaguesState.busyLeagueOps) leaguesState.busyLeagueOps = {};
      var next = (leaguesState.busyLeagueOps[leagueId] || 0) + delta;
      if (next > 0) leaguesState.busyLeagueOps[leagueId] = next;
      else delete leaguesState.busyLeagueOps[leagueId];
    }

    function isSameDetailView(gen, owner, leagueId, viewSeq) {
      return isCurrentSession(gen, owner)
        && leaguesState.mode === 'detail'
        && leaguesState.detailId === leagueId
        && detailViewSeq === viewSeq;
    }

    function removeLeagueFromListMemory(leagueId) {
      if (!leagueId || !Array.isArray(leaguesState.leagues)) return;
      leaguesState.leagues = leaguesState.leagues.filter(function (item) {
        return !item || String(item.id) !== leagueId;
      });
    }

    function leaveDetailToList(notice) {
      if (social) social.reset('');
      detailViewSeq++;
      leaguesState.detail = null;
      leaguesState.detailId = '';
      leaguesState.optionsOpen = false;
      leaguesState.confirmAction = '';
      leaguesState.actionError = '';
      leaguesState.copyFeedback = '';
      leaguesState.mode = 'list';
      forget('listNotice');
      leaguesState.listNotice = notice ? String(notice) : '';
      if (S.screen === 'leagues') loadLeaguesList();
    }

    function openLeaguesScreen(notice) {
      if (!ctx.hasFeature('leagues') || !ctx.getAccount()) return;
      ctx.prepareSubScreen('leagues');
      detailViewSeq++;
      leaguesState.mode = 'list';
      leaguesState.formMode = '';
      leaguesState.createError = '';
      leaguesState.joinError = '';
      forget('listNotice');
      leaguesState.listNotice = notice ? String(notice) : '';
      leaguesState.optionsOpen = false;
      leaguesState.confirmAction = '';
      leaguesState.actionError = '';
      leaguesState.copyFeedback = '';
      loadLeaguesList();
    }

    function loadLeaguesList(background) {
      var owner = ctx.getAccount();
      if (!owner) return;
      var gen = currentGen();
      var reqId = ++leaguesListReqSeq;
      if (!background) {
        leaguesState.listStatus = 'loading';
        leaguesState.listError = '';
        renderLeagues();
      }
      apiRequest('leagues', 'GET', undefined, owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || reqId !== leaguesListReqSeq || !isCurrentSession(gen, owner)) return;
        if (!res.ok) {
          if (background && leaguesState.mode !== 'list') return;
          leaguesState.listStatus = 'error';
          leaguesState.listError = formatApiError(res.err, 'Não foi possível carregar suas ligas agora.');
          if (S.screen === 'leagues' && leaguesState.mode === 'list') renderLeagues();
          return;
        }
        leaguesState.leagues = Array.isArray(res.data && res.data.leagues) ? res.data.leagues.slice() : [];
        leaguesState.listStatus = 'ready';
        if (S.screen === 'leagues' && leaguesState.mode === 'list') renderLeagues();
      });
    }

    function openLeagueDetail(leagueId, notice, monthOverride) {
      var owner = ctx.getAccount();
      if (!owner || !leagueId) return;
      detailViewSeq++;
      leaguesState.mode = 'detail';
      leaguesState.detailId = String(leagueId);
      leaguesState.detail = null;
      leaguesState.detailMonth = monthOverride ? String(monthOverride) : '';
      forget('detailNotice');
      leaguesState.detailNotice = notice ? String(notice) : '';
      leaguesState.expandedMemberSlug = '';
      leaguesState.copyFeedback = '';
      leaguesState.optionsOpen = false;
      leaguesState.confirmAction = '';
      leaguesState.actionError = '';
      if (social) social.reset(leaguesState.detailId);
      if (ctx.challengesUI && typeof ctx.challengesUI.refresh === 'function') {
        ctx.challengesUI.refresh(leaguesState.detailId);
      }
      loadLeagueDetail(leaguesState.detailId, leaguesState.detailMonth);
    }

    function loadLeagueDetail(leagueId, monthStr) {
      var owner = ctx.getAccount();
      if (!owner || !leagueId) return;
      var gen = currentGen();
      var reqId = ++leagueDetailReqSeq;
      var lid = String(leagueId);
      var viewSeq = detailViewSeq;
      leaguesState.detailStatus = 'loading';
      leaguesState.detailError = '';
      if (S.screen === 'leagues') renderLeagues();
      var path = 'leagues/' + encodeURIComponent(lid);
      if (monthStr) path += '?month=' + encodeURIComponent(String(monthStr));
      apiRequest(path, 'GET', undefined, owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || reqId !== leagueDetailReqSeq || !isSameDetailView(gen, owner, lid, viewSeq)) return;
        if (!res.ok) {
          leaguesState.detailStatus = 'error';
          leaguesState.detailError = res.err && res.err.status === 404
            ? 'Liga não encontrada ou você não faz mais parte dela.'
            : formatApiError(res.err, 'Não foi possível carregar os detalhes da liga.');
          if (S.screen === 'leagues') renderLeagues();
          return;
        }
        leaguesState.detail = res.data || null;
        if (!monthStr && res.data && res.data.season && res.data.season.month) {
          leaguesState.currentMonth = String(res.data.season.month);
        }
        leaguesState.detailStatus = 'ready';
        if (S.screen === 'leagues') {
          renderLeagues();
          announceLeagueDetail(res.data);
        }
      });
    }

    function submitCreateLeague() {
      if (leaguesState.createBusy) return;
      var owner = ctx.getAccount();
      if (!owner) return;
      var gen = currentGen();
      var name = String(leaguesState.createName || '').trim();
      if (name.length < 2 || name.length > 50) {
        forget('createError');
        leaguesState.createError = 'Informe um nome entre 2 e 50 caracteres.';
        renderLeagues();
        return;
      }
      leaguesState.createBusy = true;
      leaguesState.createError = '';
      renderLeagues();
      apiRequest('leagues', 'POST', JSON.stringify({ name: name }), owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || !isCurrentSession(gen, owner)) return;
        leaguesState.createBusy = false;
        if (!res.ok) {
          forget('createError');
          leaguesState.createError = formatApiError(res.err, 'Não foi possível criar a liga.');
          if (S.screen === 'leagues') renderLeagues();
          return;
        }
        var league = res.data && res.data.league;
        leaguesState.createName = '';
        leaguesState.formMode = '';
        if (league && league.id) {
          var codeText = league.inviteCode ? (' Código de convite: ' + league.inviteCode) : '';
          openLeagueDetail(league.id, 'Liga criada!' + codeText);
        } else {
          loadLeaguesList();
        }
      });
    }

    function submitJoinLeague() {
      if (leaguesState.joinBusy) return;
      var owner = ctx.getAccount();
      if (!owner) return;
      var gen = currentGen();
      var code = normalizeInviteCode(leaguesState.joinCode);
      if (code.length !== 8) {
        forget('joinError');
        leaguesState.joinError = 'Informe os 8 caracteres do código de convite.';
        renderLeagues();
        return;
      }
      leaguesState.joinBusy = true;
      leaguesState.joinError = '';
      renderLeagues();
      apiRequest('leagues/join', 'POST', JSON.stringify({ inviteCode: code }), owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || !isCurrentSession(gen, owner)) return;
        leaguesState.joinBusy = false;
        if (!res.ok) {
          if (res.err && res.err.status === 404) {
            forget('joinError');
            leaguesState.joinError = 'Código de convite inválido ou não encontrado.';
          } else {
            forget('joinError');
            leaguesState.joinError = formatApiError(res.err, 'Não foi possível entrar na liga.');
          }
          if (S.screen === 'leagues') renderLeagues();
          return;
        }
        var league = res.data && res.data.league;
        var already = !!(res.data && res.data.alreadyMember);
        leaguesState.joinCode = '';
        leaguesState.formMode = '';
        if (league && league.id) {
          openLeagueDetail(league.id, already ? 'Você já faz parte desta liga.' : 'Você entrou na liga!');
        } else {
          loadLeaguesList();
        }
      });
    }

    function copyInviteCode(code) {
      var clean = String(code || '').trim();
      if (!clean) return;
      var owner = ctx.getAccount();
      var gen = currentGen();
      var lid = leaguesState.detailId;
      var viewSeq = detailViewSeq;
      var clip = root.navigator && root.navigator.clipboard;
      if (clip && typeof clip.writeText === 'function') {
        Promise.resolve(clip.writeText(clean)).then(function () {
          if (!isSameDetailView(gen, owner, lid, viewSeq) || S.screen !== 'leagues') return;
          forget('copyFeedback');
          leaguesState.copyFeedback = '✓ Código copiado';
          renderLeagues();
          var copyBtn = els.view && typeof els.view.querySelector === 'function'
            ? els.view.querySelector('#p6-copy-code')
            : null;
          flashCopiedBtn(copyBtn);
          showToast('Código copiado!');
          speakMascot('happy', 'Código copiado! Chama a turma pra temporada.', 'leagues');
        }, function () {
          if (!isSameDetailView(gen, owner, lid, viewSeq) || S.screen !== 'leagues') return;
          forget('copyFeedback');
          leaguesState.copyFeedback = 'Código: ' + clean;
          renderLeagues();
        });
      } else {
        forget('copyFeedback');
        leaguesState.copyFeedback = 'Código: ' + clean;
        renderLeagues();
      }
    }

    function runLeaveLeague() {
      var lid = leaguesState.detailId;
      if (!lid || isLeagueActionBusy(lid)) return false;
      var owner = ctx.getAccount();
      if (!owner) return false;
      var gen = currentGen();
      var viewSeq = detailViewSeq;
      setLeagueActionBusy(lid, 1);
      leaguesState.actionError = '';
      renderLeagues();
      apiRequest('leagues/' + encodeURIComponent(lid) + '/leave', 'POST', '{}', owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || !isCurrentSession(gen, owner)) return;
        setLeagueActionBusy(lid, -1);
        var sameView = isSameDetailView(gen, owner, lid, viewSeq);
        var viewingSameLeague = leaguesState.mode === 'detail' && leaguesState.detailId === lid;
        if (!res.ok) {
          if (res.err && res.err.status === 404) {
            removeLeagueFromListMemory(lid);
            if (sameView || viewingSameLeague) {
              leaveDetailToList('Esta liga não está mais disponível.');
            } else {
              loadLeaguesList(true);
            }
            return;
          }
          if (sameView) {
            forget('league-action-error');
            leaguesState.actionError = formatApiError(res.err, 'Não foi possível sair da liga.');
            if (S.screen === 'leagues') renderLeagues();
          } else if (viewingSameLeague && S.screen === 'leagues') {
            renderLeagues();
          }
          return;
        }
        removeLeagueFromListMemory(lid);
        if (sameView || viewingSameLeague) {
          leaveDetailToList('Você saiu da liga.');
        } else {
          loadLeaguesList(true);
        }
      });
      return true;
    }

    function runRotateCode() {
      var lid = leaguesState.detailId;
      if (!lid || isLeagueActionBusy(lid)) return false;
      var owner = ctx.getAccount();
      if (!owner) return false;
      var gen = currentGen();
      var viewSeq = detailViewSeq;
      setLeagueActionBusy(lid, 1);
      leaguesState.actionError = '';
      renderLeagues();
      apiRequest('leagues/' + encodeURIComponent(lid) + '/rotate-code', 'POST', '{}', owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || !isCurrentSession(gen, owner)) return;
        setLeagueActionBusy(lid, -1);
        var sameView = isSameDetailView(gen, owner, lid, viewSeq);
        var viewingSameLeague = leaguesState.mode === 'detail' && leaguesState.detailId === lid;
        if (!res.ok) {
          if (res.err && res.err.status === 404) {
            removeLeagueFromListMemory(lid);
            if (sameView || viewingSameLeague) {
              leaveDetailToList('Esta liga não está mais disponível.');
            } else {
              loadLeaguesList(true);
            }
            return;
          }
          if (sameView) {
            forget('league-action-error');
            leaguesState.actionError = ROTATE_ERRORS[res.err && res.err.code] ||
              formatApiError(res.err, 'Não foi possível gerar um novo código.');
            if (S.screen === 'leagues') renderLeagues();
          } else if (viewingSameLeague && S.screen === 'leagues') {
            renderLeagues();
          }
          return;
        }
        var newCode = res.data && res.data.inviteCode ? String(res.data.inviteCode) : '';
        if (newCode && Array.isArray(leaguesState.leagues)) {
          leaguesState.leagues.forEach(function (item) {
            if (item && String(item.id) === lid) item.inviteCode = newCode;
          });
        }
        if (sameView) {
          if (newCode && leaguesState.detail && leaguesState.detail.league) {
            leaguesState.detail.league.inviteCode = newCode;
          }
          leaguesState.confirmAction = '';
          leaguesState.optionsOpen = false;
          leaguesState.copyFeedback = '';
          forget('detailNotice');
          leaguesState.detailNotice = newCode ? ('Novo código gerado: ' + newCode) : 'Novo código gerado.';
          if (S.screen === 'leagues') renderLeagues();
        } else if (viewingSameLeague) {
          if (newCode && leaguesState.detail && leaguesState.detail.league) {
            leaguesState.detail.league.inviteCode = newCode;
          }
          leaguesState.confirmAction = '';
          leaguesState.optionsOpen = false;
          leaguesState.copyFeedback = '';
          forget('detailNotice');
          leaguesState.detailNotice = newCode ? ('Novo código gerado: ' + newCode) : 'Novo código gerado.';
          openLeagueDetail(lid, leaguesState.detailNotice, leaguesState.detailMonth || '');
        }
      });
      return true;
    }

    function runDeleteLeague() {
      var lid = leaguesState.detailId;
      if (!lid || isLeagueActionBusy(lid)) return false;
      var owner = ctx.getAccount();
      if (!owner) return false;
      var gen = currentGen();
      var viewSeq = detailViewSeq;
      setLeagueActionBusy(lid, 1);
      leaguesState.actionError = '';
      renderLeagues();
      apiRequest('leagues/' + encodeURIComponent(lid), 'DELETE', undefined, owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || !isCurrentSession(gen, owner)) return;
        setLeagueActionBusy(lid, -1);
        var sameView = isSameDetailView(gen, owner, lid, viewSeq);
        var viewingSameLeague = leaguesState.mode === 'detail' && leaguesState.detailId === lid;
        if (!res.ok) {
          if (res.err && res.err.status === 404) {
            removeLeagueFromListMemory(lid);
            if (sameView || viewingSameLeague) {
              leaveDetailToList('Esta liga não está mais disponível.');
            } else {
              loadLeaguesList(true);
            }
            return;
          }
          if (sameView) {
            forget('league-action-error');
            leaguesState.actionError = formatApiError(res.err, 'Não foi possível excluir a liga.');
            if (S.screen === 'leagues') renderLeagues();
          } else if (viewingSameLeague && S.screen === 'leagues') {
            renderLeagues();
          }
          return;
        }
        removeLeagueFromListMemory(lid);
        if (sameView || viewingSameLeague) {
          leaveDetailToList('Liga excluída.');
        } else {
          loadLeaguesList(true);
        }
      });
      return true;
    }

    function renderInlineForm() {
      if (leaguesState.formMode === 'create') {
        var nameInput = h('input', {
          type: 'text',
          id: 'p6-create-name',
          class: 'text-input',
          placeholder: 'Ex.: Turma da Academia',
          maxlength: '50',
          value: leaguesState.createName,
          oninput: function () { leaguesState.createName = nameInput.value; leaguesState.createError = ''; },
        });
        return h('form', {
          class: 'p6-inline-form',
          onsubmit: function (ev) { ev.preventDefault(); submitCreateLeague(); },
        },
        h('label', { class: 'field-label', for: 'p6-create-name', text: 'Nome da nova liga' }),
        nameInput,
        messageEl('createError', 'p6-error mt-8', leaguesState.createError),
        h('div', { class: 'p6-form-actions mt-12' },
          h('button', {
            type: 'submit',
            id: 'p6-submit-create',
            class: 'btn-primary p6-btn-compact',
            disabled: leaguesState.createBusy,
            text: leaguesState.createBusy ? 'Criando…' : 'Criar liga',
          }),
          h('button', {
            type: 'button',
            class: 'btn-text',
            disabled: leaguesState.createBusy,
            text: 'Cancelar',
            onclick: function () { leaguesState.formMode = ''; leaguesState.createError = ''; renderLeagues(); },
          })));
      }

      if (leaguesState.formMode === 'join') {
        var codeInput = h('input', {
          type: 'text',
          id: 'p6-join-code',
          class: 'text-input p6-code-input',
          placeholder: 'Ex.: ABCD1234',
          maxlength: '12',
          autocapitalize: 'characters',
          spellcheck: 'false',
          value: leaguesState.joinCode,
          oninput: function () { leaguesState.joinCode = codeInput.value; leaguesState.joinError = ''; },
        });
        return h('form', {
          class: 'p6-inline-form',
          onsubmit: function (ev) { ev.preventDefault(); submitJoinLeague(); },
        },
        h('label', { class: 'field-label', for: 'p6-join-code', text: 'Código de convite (8 caracteres)' }),
        codeInput,
        messageEl('joinError', 'p6-error mt-8', leaguesState.joinError),
        h('div', { class: 'p6-form-actions mt-12' },
          h('button', {
            type: 'submit',
            id: 'p6-submit-join',
            class: 'btn-primary p6-btn-compact',
            disabled: leaguesState.joinBusy,
            text: leaguesState.joinBusy ? 'Entrando…' : 'Entrar na liga',
          }),
          h('button', {
            type: 'button',
            class: 'btn-text',
            disabled: leaguesState.joinBusy,
            text: 'Cancelar',
            onclick: function () { leaguesState.formMode = ''; leaguesState.joinError = ''; renderLeagues(); },
          })));
      }

      return null;
    }

    function renderLeaguesList() {
      var hasLeagues = leaguesState.listStatus === 'ready' && leaguesState.leagues.length > 0;
      var showBack = !els.tabBar || els.tabBar.hidden;
      var backBtn = showBack
        ? h('button', {
          type: 'button',
          class: 'btn-text p6-back-btn',
          text: 'Voltar',
          onclick: function () { ctx.showForm(); },
        })
        : null;
      var topActions = hasLeagues
        ? h('div', { class: 'p6-head-actions' },
          h('button', {
            type: 'button',
            id: 'p6-open-create',
            class: 'btn-text p6-head-action is-primary' + (leaguesState.formMode === 'create' ? ' is-active' : ''),
            'aria-pressed': String(leaguesState.formMode === 'create'),
            text: '+ Criar',
            onclick: function () {
              leaguesState.formMode = leaguesState.formMode === 'create' ? '' : 'create';
              leaguesState.createError = '';
              renderLeagues();
            },
          }),
          h('button', {
            type: 'button',
            id: 'p6-open-join',
            class: 'btn-text p6-head-action' + (leaguesState.formMode === 'join' ? ' is-active' : ''),
            'aria-pressed': String(leaguesState.formMode === 'join'),
            text: 'Entrar',
            onclick: function () {
              leaguesState.formMode = leaguesState.formMode === 'join' ? '' : 'join';
              leaguesState.joinError = '';
              renderLeagues();
            },
          }),
          backBtn)
        : backBtn;

      var header = h('div', { class: 'p6-head' },
        h('div', {},
          h('span', { class: 'p6-eyebrow', text: 'TEMPORADA MENSAL' }),
          h('h1', { class: 'view-title', text: 'Ligas' })),
        topActions);

      var noticeEl = messageEl('listNotice', 'p6-notice', leaguesState.listNotice);
      announce('listError', leaguesState.listStatus === 'error' ? leaguesState.listError : '');

      var inlineForm = renderInlineForm();

      if (leaguesState.listStatus === 'loading') {
        els.view.replaceChildren.apply(els.view, [
          header,
          noticeEl,
          h('div', { class: 'p6-state', role: 'status', 'aria-busy': 'true' },
            h('p', { class: 'p6-muted', text: 'Carregando suas ligas…' })),
        ].filter(Boolean));
        return;
      }

      if (leaguesState.listStatus === 'error') {
        els.view.replaceChildren.apply(els.view, [
          header,
          h('div', { class: 'p6-state is-error' },
            h('p', { class: 'p6-error', text: leaguesState.listError }),
            h('button', { type: 'button', class: 'btn-soft mt-8', text: 'Tentar novamente', onclick: loadLeaguesList })),
        ].filter(Boolean));
        return;
      }

      if (!leaguesState.leagues.length) {
        var emptyEl = h('section', { class: 'p6-empty' },
          h('p', {
            class: 'p6-empty-lead',
            text: 'Compita com amigos por disciplina e PRs próprios — o placar zera todo dia 1º.',
          }),
          h('div', { class: 'p6-empty-actions' },
            h('button', {
              type: 'button',
              id: 'p6-open-create',
              class: 'btn-primary',
              text: 'Criar liga',
              onclick: function () {
                leaguesState.formMode = 'create';
                leaguesState.createError = '';
                renderLeagues();
              },
            }),
            h('button', {
              type: 'button',
              id: 'p6-open-join',
              class: 'btn-soft',
              text: 'Entrar com código',
              onclick: function () {
                leaguesState.formMode = 'join';
                leaguesState.joinError = '';
                renderLeagues();
              },
            })));

        els.view.replaceChildren.apply(els.view, [header, noticeEl, inlineForm, emptyEl].filter(Boolean));
        return;
      }

      var listEl = h('ul', { class: 'p6-flat-list p6-leagues-list' }, leaguesState.leagues.map(function (lg) {
        var rankStr = lg.myRank ? ('#' + lg.myRank) : '—';
        var ptsStr = (Number(lg.myPoints) || 0) + ' pts';
        var membersStr = pluralize(Number(lg.memberCount) || 0, 'membro', 'membros');
        return h('li', { class: 'p6-flat-row' },
          h('button', {
            type: 'button',
            class: 'p6-league-row-btn',
            onclick: function () { openLeagueDetail(lg.id); },
          },
          h('div', { class: 'p6-league-row-main' },
            h('strong', { class: 'p6-league-name', text: String(lg.name || 'Liga') }),
            h('span', { class: 'p6-league-sub', text: membersStr })),
          h('div', { class: 'p6-league-row-right' },
            h('span', { class: 'p6-league-rank' + (lg.myRank === 1 ? ' is-first' : ''), text: rankStr + ' · ' + ptsStr }),
            h('span', { class: 'p6-league-chev', 'aria-hidden': 'true', text: '›' }))));
      }));

      var privacyNote = h('p', {
        class: 'p6-privacy-note',
        text: 'Apenas disciplina e PRs próprios — peso, calorias e cargas ficam privados.',
      });

      els.view.replaceChildren.apply(els.view, [header, noticeEl, inlineForm, listEl, privacyNote].filter(Boolean));
    }

    function buildHeroContextLine(me, leaderboard, closed) {
      var suffix = closed ? ' · temporada encerrada' : ' · zera dia 1º';
      if (!me || !leaderboard.length) return '';
      var leader = leaderboard[0];
      if (!leader || (Number(leader.totalPoints) || 0) === 0) {
        return closed ? 'Nenhum ponto registrado nesta temporada.' : 'Temporada aberta · zera dia 1º';
      }
      if (me.rank === 1) {
        var rival = leaderboard.find(function (m) { return !m.isMe; });
        if (!rival) return 'Você lidera a temporada!' + suffix;
        var leadDiff = (Number(me.totalPoints) || 0) - (Number(rival.totalPoints) || 0);
        if (leadDiff > 0) {
          return leadDiff + ' pts à frente de ' + rival.displayName + suffix;
        }
        return 'Empatado na liderança com ' + rival.displayName + suffix;
      }
      var gap = (Number(leader.totalPoints) || 0) - (Number(me.totalPoints) || 0);
      return gap + ' pts atrás de ' + leader.displayName + suffix;
    }

    function renderLeagueDetail() {
      var detail = leaguesState.detail;
      var league = detail && detail.league ? detail.league : null;
      var season = detail && detail.season ? detail.season : null;
      var leaderboard = (detail && Array.isArray(detail.leaderboard)) ? detail.leaderboard : [];

      var activeMonth = (season && season.month) || leaguesState.detailMonth || leaguesState.currentMonth || todayIso().slice(0, 7);
      var currentMonth = leaguesState.currentMonth || todayIso().slice(0, 7);
      var prevMonth = shiftMonth(currentMonth, -1);
      var statusInfo = seasonStatusTag(season || { month: activeMonth }, currentMonth);
      var eyebrowText = 'TEMPORADA · ' + formatMonthLabel(activeMonth) + ' · ' + statusInfo.text;

      var header = h('div', { class: 'p6-head' },
        h('div', { class: 'p6-head-title' },
          h('span', { class: 'p6-eyebrow', text: eyebrowText }),
          h('h1', { class: 'view-title', text: league ? String(league.name || 'Liga') : 'Liga' })),
        h('button', {
          type: 'button',
          class: 'btn-text p6-back-btn',
          text: 'Voltar',
          onclick: function () {
            leaveDetailToList('');
          },
        }));

      var monthSwitcher = segPill(h('div', { class: 'p6-month-switch', role: 'group', 'aria-label': 'Mês da temporada' },
        h('button', {
          type: 'button',
          id: 'p6-month-current',
          class: 'p6-month-btn',
          'aria-pressed': String(activeMonth === currentMonth),
          disabled: leaguesState.detailStatus === 'loading',
          text: 'Mês atual',
          onclick: function () {
            if (activeMonth === currentMonth) return;
            leaguesState.detailMonth = currentMonth;
            leaguesState.expandedMemberSlug = '';
            loadLeagueDetail(leaguesState.detailId, currentMonth);
          },
        }),
        h('button', {
          type: 'button',
          id: 'p6-month-prev',
          class: 'p6-month-btn',
          'aria-pressed': String(activeMonth === prevMonth),
          disabled: leaguesState.detailStatus === 'loading',
          text: 'Mês anterior',
          onclick: function () {
            if (activeMonth === prevMonth) return;
            leaguesState.detailMonth = prevMonth;
            leaguesState.expandedMemberSlug = '';
            loadLeagueDetail(leaguesState.detailId, prevMonth);
          },
        })), 'league-month');

      announce('detailError', leaguesState.detailStatus === 'error' || !league
        ? (leaguesState.detailError || 'Liga indisponível.') : '');
      if (leaguesState.detailStatus === 'loading') {
        els.view.replaceChildren(header, monthSwitcher,
          h('div', { class: 'p6-state', role: 'status', 'aria-busy': 'true' },
            h('p', { class: 'p6-muted', text: 'Carregando placar da liga…' })));
        return;
      }

      if (leaguesState.detailStatus === 'error' || !league) {
        els.view.replaceChildren(header,
          h('div', { class: 'p6-state is-error' },
            h('p', { class: 'p6-error', text: leaguesState.detailError || 'Liga indisponível.' }),
            h('button', {
              type: 'button',
              class: 'btn-soft mt-8',
              text: 'Tentar novamente',
              onclick: function () { loadLeagueDetail(leaguesState.detailId, leaguesState.detailMonth); },
            })));
        return;
      }

      var noticeEl = messageEl('detailNotice', 'p6-notice', leaguesState.detailNotice);

      var me = leaderboard.find(function (m) { return !!m.isMe; }) || null;
      var tabs = social ? social.renderTabs() : null;
      var removedNotice = social ? social.renderRemovedNotice() : null;
      if (social && social.isFeedActive()) {
        els.view.replaceChildren.apply(els.view, [
          header,
          tabs,
          noticeEl,
          social.renderFeed(me ? me.slug : ''),
        ].filter(Boolean));
        return;
      }
      var leaderPoints = leaderboard.length ? (Number(leaderboard[0].totalPoints) || 0) : 0;
      var allZero = leaderPoints === 0;

      // Pure typography hero (zero boxed cards)
      var heroEl = me
        ? h('section', { class: 'p6-hero' },
          h('div', { class: 'p6-hero-nums' },
            h('span', { class: 'p6-hero-rank' + (me.rank === 1 && !allZero ? ' is-first' : ''), text: me.rank + 'º' }),
            h('span', { class: 'p6-hero-pts', text: (Number(me.totalPoints) || 0) + ' pts' })),
          h('p', { class: 'p6-hero-context', text: buildHeroContextLine(me, leaderboard, statusInfo.closed) }))
        : null;

      var zeroStateEl = allZero
        ? h('div', { class: 'p6-zero-cta' },
          h('p', { class: 'p6-muted', text: 'Ninguém pontuou neste mês ainda. Registre um treino para abrir o placar.' }),
          h('button', {
            type: 'button',
            id: 'p6-go-workout',
            class: 'btn-primary p6-btn-compact mt-8',
            text: 'Ir para Treino',
            onclick: function () { ctx.showForm(); },
          }))
        : null;

      // Sticky/highlighted self strip when > 6 members and user outside Top 3
      var meStripEl = (leaderboard.length > 6 && me && me.rank > 3)
        ? h('div', { class: 'p6-me-strip', role: 'status' },
          h('span', { text: 'Você · #' + me.rank }),
          h('strong', { class: 'p6-me-strip-pts', text: (Number(me.totalPoints) || 0) + ' pts' }))
        : null;

      // Flat leaderboard with subtle hairlines
      var lbList = h('ul', { class: 'p6-flat-list p6-lb-list' }, leaderboard.map(function (m) {
        var isExpanded = leaguesState.expandedMemberSlug === m.slug;
        var pts = Number(m.totalPoints) || 0;
        var pct = leaderPoints > 0 ? Math.max(pts > 0 ? 4 : 0, Math.round((pts / leaderPoints) * 100)) : 0;
        var accentRow = (m.rank === 1 && leaderPoints > 0) || !!m.isMe;

        var barFill = h('span', { class: 'p6-lb-bar-fill' + (accentRow ? ' is-accent' : '') });
        barFill.style.width = pct + '%';

        var rowBtn = h('button', {
          type: 'button',
          class: 'p6-lb-row' + (m.isMe ? ' is-me' : ''),
          'aria-expanded': String(isExpanded),
          onclick: function () {
            leaguesState.expandedMemberSlug = isExpanded ? '' : String(m.slug || '');
            renderLeagues();
          },
        },
        h('span', { class: 'p6-lb-rank' + (m.rank === 1 && leaderPoints > 0 ? ' is-first' : ''), text: m.rank + 'º' }),
        h('span', { class: 'p6-avatar' + (m.isMe ? ' is-me' : ''), 'aria-hidden': 'true', text: initialsFor(m.displayName) }),
        h('div', { class: 'p6-lb-main' },
          h('div', { class: 'p6-lb-name-row' },
            h('span', { class: 'p6-lb-name', text: String(m.displayName || m.slug || 'Membro') }),
            m.isMe ? h('span', { class: 'p6-me-tag', text: 'você' }) : null),
          h('div', { class: 'p6-lb-bar', 'aria-hidden': 'true' }, barFill)),
        h('span', { class: 'p6-lb-pts', text: pts + ' pts' }));

        var breakdownEl = null;
        if (isExpanded) {
          var bd = m.breakdown || {};
          var wCount = Number(m.workoutsCount) || 0;
          var prCount = Number(m.prCount) || 0;
          var bdText = pluralize(wCount, 'treino', 'treinos') + ' (+' + (Number(bd.workouts) || 0) + ')'
            + ' · dieta (+' + (Number(bd.nutrition) || 0) + ')'
            + ' · água (+' + (Number(bd.water) || 0) + ')'
            + ' · streak (+' + (Number(bd.streaks) || 0) + ')'
            + ' · ' + pluralize(prCount, 'PR', 'PRs') + ' (+' + (Number(bd.prs) || 0) + ')';
          breakdownEl = h('p', { class: 'p6-lb-breakdown', text: bdText });
        }

        var memberAction = isExpanded && social ? social.renderMemberAction(m, league.role === 'owner') : null;
        return h('li', { class: 'p6-flat-row p6-lb-item' }, rowBtn, breakdownEl, memberAction);
      }));

      var privacyNote = h('p', {
        class: 'p6-privacy-note',
        text: 'Apenas disciplina e PRs próprios — peso, calorias e cargas ficam privados.',
      });

      // Discreet footer actions
      var isOwner = league.role === 'owner';
      var inviteCode = String(league.inviteCode || '');
      var actionBusy = isLeagueActionBusy(leaguesState.detailId);

      var confirmBox = null;
      if (leaguesState.confirmAction === 'leave') {
        confirmBox = h('div', { class: 'p6-inline-confirm', role: 'group', 'aria-label': 'Sair desta liga?' },
          h('span', { class: 'p6-confirm-label', text: 'Sair desta liga?' }),
          h('div', { class: 'p6-confirm-btns' },
            slideConfirm({
              id: 'p6-confirm-leave',
              label: 'Deslize para sair',
              ariaLabel: 'Sair desta liga',
              busyLabel: 'Saindo…',
              doneLabel: 'Saindo…',
              busy: actionBusy,
              offline: isOffline(),
              onConfirm: runLeaveLeague,
            }),
            h('button', {
              type: 'button',
              class: 'btn-text',
              disabled: actionBusy,
              text: 'Cancelar',
              onclick: function () { leaguesState.confirmAction = ''; leaguesState.actionError = ''; renderLeagues(); },
            })));
      } else if (leaguesState.confirmAction === 'rotate') {
        confirmBox = h('div', { class: 'p6-inline-confirm', role: 'group', 'aria-label': 'Gerar novo código? O anterior deixará de funcionar.' },
          h('span', { class: 'p6-confirm-label', text: 'Gerar novo código? O anterior deixará de funcionar.' }),
          h('div', { class: 'p6-confirm-btns' },
            slideConfirm({
              id: 'p6-confirm-rotate',
              label: 'Deslize para gerar',
              ariaLabel: 'Gerar novo código de convite',
              busyLabel: 'Gerando…',
              doneLabel: 'Gerando…',
              busy: actionBusy,
              offline: isOffline(),
              onConfirm: runRotateCode,
            }),
            h('button', {
              type: 'button',
              class: 'btn-text',
              disabled: actionBusy,
              text: 'Cancelar',
              onclick: function () { leaguesState.confirmAction = ''; leaguesState.actionError = ''; renderLeagues(); },
            })));
      } else if (leaguesState.confirmAction === 'delete') {
        confirmBox = h('div', { class: 'p6-inline-confirm', role: 'group', 'aria-label': 'Excluir esta liga para todos os membros?' },
          h('span', { class: 'p6-confirm-label', text: 'Excluir esta liga para todos os membros?' }),
          h('div', { class: 'p6-confirm-btns' },
            slideConfirm({
              id: 'p6-confirm-delete',
              label: 'Deslize para excluir',
              ariaLabel: 'Excluir esta liga para todos os membros',
              busyLabel: 'Excluindo…',
              doneLabel: 'Excluindo…',
              busy: actionBusy,
              offline: isOffline(),
              onConfirm: runDeleteLeague,
            }),
            h('button', {
              type: 'button',
              class: 'btn-text',
              disabled: actionBusy,
              text: 'Cancelar',
              onclick: function () { leaguesState.confirmAction = ''; leaguesState.actionError = ''; renderLeagues(); },
            })));
      }

      var shareLeagueBtn = (typeof ctx.openShareCard === 'function' && root.ShapeShareCard)
        ? h('button', {
          type: 'button',
          id: 'p6-share-league-card',
          class: 'btn-text sc-entry-btn',
          'aria-label': 'Compartilhar card da liga',
          text: 'Card',
          onclick: function (ev) {
            var myPts = me ? (Number(me.totalPoints) || 0) : 0;
            var ptsToNext = 0;
            if (me && me.rank > 1) {
              var myIdx = leaderboard.indexOf(me);
              for (var k = myIdx - 1; k >= 0; k--) {
                var upPts = Number(leaderboard[k].totalPoints) || 0;
                if (upPts > myPts) { ptsToNext = upPts - myPts; break; }
              }
            }
            var model = root.ShapeShareCard.buildStreakCardModel({
              source: 'league',
              leagueName: league.name,
              month: activeMonth,
              rank: me ? me.rank : 0,
              points: myPts,
              workoutsCount: me ? me.workoutsCount : 0,
              leaderPoints: leaderPoints,
              pointsToNext: ptsToNext,
              handle: (me && me.slug) || ctx.getAccount(),
              displayName: (me && me.displayName) || (typeof ctx.getDisplayName === 'function' ? ctx.getDisplayName() : ''),
            });
            ctx.openShareCard(model, ev && ev.currentTarget);
          },
        })
        : null;

      var footerActions = h('div', { class: 'p6-footer-actions' },
        h('div', { class: 'p6-footer-left' },
          h('button', {
            type: 'button',
            id: 'p6-copy-code',
            class: 'btn-soft p6-btn-compact',
            text: 'Convidar · ' + inviteCode,
            onclick: function () { copyInviteCode(inviteCode); },
          }),
          shareLeagueBtn),
        h('button', {
          type: 'button',
          id: 'p6-league-options',
          class: 'btn-text p6-options-toggle',
          'aria-expanded': String(!!leaguesState.optionsOpen),
          text: 'Opções',
          onclick: function () {
            leaguesState.optionsOpen = !leaguesState.optionsOpen;
            if (!leaguesState.optionsOpen && !actionBusy) {
              leaguesState.confirmAction = '';
              leaguesState.actionError = '';
            }
            renderLeagues();
            var nextBtn = els.view && typeof els.view.querySelector === 'function'
              ? els.view.querySelector('#p6-league-options')
              : null;
            if (nextBtn && typeof nextBtn.focus === 'function') {
              try { nextBtn.focus({ preventScroll: true }); } catch (_) { nextBtn.focus(); }
            }
          },
        }));

      var footerOptions = leaguesState.optionsOpen
        ? h('div', { class: 'p6-footer-options', id: 'p6-league-options-menu' },
          h('button', {
            type: 'button',
            id: 'p6-leave-league',
            class: 'btn-text',
            disabled: actionBusy,
            text: 'Sair da liga',
            onclick: function () {
              leaguesState.confirmAction = 'leave';
              leaguesState.actionError = '';
              renderLeagues();
            },
          }),
          isOwner ? h('button', {
            type: 'button',
            id: 'p6-rotate-code',
            class: 'btn-text',
            disabled: actionBusy,
            text: 'Novo código',
            onclick: function () {
              leaguesState.confirmAction = 'rotate';
              leaguesState.actionError = '';
              renderLeagues();
            },
          }) : null,
          isOwner ? h('button', {
            type: 'button',
            id: 'p6-delete-league',
            class: 'btn-text p6-danger-btn',
            disabled: actionBusy,
            text: 'Excluir liga',
            onclick: function () {
              leaguesState.confirmAction = 'delete';
              leaguesState.actionError = '';
              renderLeagues();
            },
          }) : null)
        : null;

      var copyStatusEl = messageEl('copyFeedback', 'p6-copy-feedback', leaguesState.copyFeedback);

      var actionErrEl = messageEl('league-action-error', 'p6-error', leaguesState.actionError);

      var challengesEl = (league && ctx.challengesUI && typeof ctx.challengesUI.renderBlock === 'function')
        ? ctx.challengesUI.renderBlock(String(league.id))
        : null;

      var boardParts = [
        monthSwitcher,
        noticeEl,
        removedNotice,
        heroEl,
        zeroStateEl,
        meStripEl,
        lbList,
        challengesEl,
        privacyNote,
        copyStatusEl,
        actionErrEl,
        confirmBox,
        footerActions,
        footerOptions,
      ].filter(Boolean);
      // With the Placar/Marcos tabs on, the board is the Placar tab's panel.
      var boardNodes = tabs
        ? [h.apply(null, ['div', { id: 'lsoc-board-panel', role: 'tabpanel', 'aria-labelledby': 'lsoc-tab-board' }].concat(boardParts))]
        : boardParts;
      els.view.replaceChildren.apply(els.view, [header, tabs].concat(boardNodes).filter(Boolean));
    }

    function renderLeagues() {
      if (S.screen !== 'leagues') return;
      if (leaguesState.mode === 'detail') {
        renderLeagueDetail();
      } else {
        renderLeaguesList();
      }
    }

    // -------------------------------------------------------------------------
    // AI Connect (Personal Access Tokens + MCP Streamable HTTP) in Profile
    // -------------------------------------------------------------------------
    function rerenderProfile() {
      if (S.screen === 'profile' && typeof ctx.renderProfile === 'function') {
        ctx.renderProfile();
      }
    }

    function mcpEndpointUrl() {
      var origin = '';
      try {
        if (typeof window !== 'undefined' && window.location && window.location.origin &&
          window.location.origin !== 'null') {
          origin = window.location.origin;
        }
      } catch (e) { /* ignore */ }
      var path = aiConnectState.mcpPath || '/mcp';
      return origin ? (origin + path) : path;
    }

    function formatTokenDate(unixSec) {
      if (typeof unixSec !== 'number' || !isFinite(unixSec) || unixSec <= 0) return '';
      try {
        var dt = new Date(unixSec * 1000);
        var dd = String(dt.getDate()).padStart(2, '0');
        var mm = String(dt.getMonth() + 1).padStart(2, '0');
        var hh = String(dt.getHours()).padStart(2, '0');
        var mi = String(dt.getMinutes()).padStart(2, '0');
        return dd + '/' + mm + ' ' + hh + ':' + mi;
      } catch (e) {
        return '';
      }
    }

    function scopeLabel(scope) {
      return scope === 'read_write' ? 'Leitura e escrita' : 'Só leitura';
    }

    function schedulePendingFocus() {
      var targetId = aiConnectState.pendingFocusId;
      if (!targetId) return;
      aiConnectState.pendingFocusId = '';
      setTimeout(function () {
        if (S.screen !== 'profile') return;
        try {
          var el = typeof document !== 'undefined' && document.getElementById
            ? document.getElementById(targetId)
            : null;
          if (el && typeof el.focus === 'function') el.focus();
        } catch (e) { /* ignore */ }
      }, 0);
    }

    function copyAiText(text, successMsg, triggerBtn) {
      var owner = ctx.getAccount();
      var gen = currentGen();
      var visit = aiConnectState.visitSeq;
      aiCopySeq += 1;
      var seq = aiCopySeq;
      var fallbackMsg = 'Não foi possível copiar automaticamente. Selecione e copie o texto acima.';

      function applyCopyFeedback(msg, copied) {
        if (!isCurrentSession(gen, owner) || aiConnectState.visitSeq !== visit || S.screen !== 'profile') return;
        if (seq !== aiCopySeq) return;
        aiConnectState.copyFeedback = msg;
        var statusEl = typeof document !== 'undefined' && document.getElementById
          ? document.getElementById('p6-ai-copy-status')
          : null;
        if (statusEl) {
          statusEl.textContent = msg;
          statusEl.hidden = !msg;
          if (typeof statusEl.removeAttribute === 'function' && typeof statusEl.setAttribute === 'function') {
            if (msg) statusEl.removeAttribute('hidden');
            else statusEl.setAttribute('hidden', '');
          }
        }
        if (copied) {
          flashCopiedBtn(triggerBtn);
          showToast(msg);
        }
      }

      var clip = root.navigator && root.navigator.clipboard;
      if (clip && typeof clip.writeText === 'function') {
        clip.writeText(text).then(function () {
          applyCopyFeedback(successMsg, true);
        }, function () {
          applyCopyFeedback(fallbackMsg, false);
        });
      } else {
        applyCopyFeedback(fallbackMsg, false);
      }
    }

    function buildMcpConfigSnippet(secret) {
      return JSON.stringify({
        mcpServers: {
          shape: {
            url: mcpEndpointUrl(),
            headers: {
              Authorization: 'Bearer ' + secret,
            },
          },
        },
      }, null, 2);
    }

    function loadAiTokens(force) {
      if (!ctx.hasFeature('aiConnect')) return Promise.resolve();
      if (!force && (aiConnectState.status === 'loading' || aiConnectState.status === 'ready')) {
        return Promise.resolve();
      }
      var owner = ctx.getAccount();
      var gen = currentGen();
      if (!owner) return Promise.resolve();

      tokensListReqSeq += 1;
      var reqSeq = tokensListReqSeq;
      aiConnectState.status = 'loading';
      aiConnectState.error = '';

      return apiRequest('tokens', 'GET', undefined, owner, gen).then(function (res) {
        if (res.stale || reqSeq !== tokensListReqSeq) return;
        if (!res.ok) {
          if (res.handledAuth) return;
          aiConnectState.status = 'error';
          aiConnectState.error = (res.err && res.err.status === 501)
            ? 'Conectar minha IA indisponível neste modo.'
            : 'Não foi possível carregar suas chaves de IA agora.';
          rerenderProfile();
          return;
        }
        var data = res.data || {};
        aiConnectState.tokens = Array.isArray(data.tokens) ? data.tokens.slice() : [];
        if (typeof data.mcpPath === 'string' && data.mcpPath) {
          aiConnectState.mcpPath = data.mcpPath;
        }
        if (typeof data.maxActive === 'number' && data.maxActive > 0) {
          aiConnectState.maxActive = data.maxActive;
        }
        aiConnectState.status = 'ready';
        aiConnectState.error = '';
        rerenderProfile();
      });
    }

    function submitCreateToken() {
      if (aiConnectState.createBusy || !ctx.hasFeature('aiConnect')) return;
      var trimmed = String(aiConnectState.formName || '').trim();
      if (!trimmed || trimmed.length > 48) {
        forget('aiCreateError');
        aiConnectState.createError = 'Informe um nome de 1 a 48 caracteres (ex.: Claude).';
        rerenderProfile();
        return;
      }
      var scope = aiConnectState.formScope === 'read_write' ? 'read_write' : 'read';
      var owner = ctx.getAccount();
      var gen = currentGen();
      var visit = aiConnectState.visitSeq;
      if (!owner) return;

      aiConnectState.createBusy = true;
      aiConnectState.createError = '';
      aiConnectState.actionError = '';
      aiConnectState.notice = '';
      rerenderProfile();

      apiRequest('tokens', 'POST', JSON.stringify({ name: trimmed, scope: scope }), owner, gen).then(function (res) {
        if (res.stale) return;
        aiConnectState.createBusy = false;
        var leftScreen = aiConnectState.visitSeq !== visit || S.screen !== 'profile';
        if (!res.ok) {
          if (res.handledAuth) return;
          if (leftScreen) {
            if (S.screen === 'profile') rerenderProfile();
            return;
          }
          if (res.err && res.err.status === 409 && res.err.code === 'limit_reached') {
            forget('aiCreateError');
            aiConnectState.createError = 'Limite de ' + aiConnectState.maxActive +
              ' chaves ativas atingido. Revogue uma chave antiga para gerar outra.';
          } else if (res.err && res.err.status === 429) {
            forget('aiCreateError');
            aiConnectState.createError = 'Muitas solicitações seguidas. Aguarde um minuto e tente novamente.';
          } else if (res.err && (res.err.status === 400 || res.err.status === 422)) {
            forget('aiCreateError');
            aiConnectState.createError = 'Nome ou permissão inválidos. Use de 1 a 48 caracteres.';
          } else {
            forget('aiCreateError');
            aiConnectState.createError = 'Não foi possível gerar a chave agora. Tente novamente.';
          }
          rerenderProfile();
          return;
        }
        var data = res.data || {};
        var rawToken = typeof data.token === 'string' ? data.token : '';
        var info = data.tokenInfo && typeof data.tokenInfo === 'object' ? data.tokenInfo : null;
        if (info && info.id) {
          aiConnectState.tokens = [info].concat(
            aiConnectState.tokens.filter(function (t) { return t && t.id !== info.id; })
          );
          aiConnectState.status = 'ready';
        } else {
          aiConnectState.status = 'idle';
        }
        aiConnectState.formOpen = false;
        aiConnectState.formName = '';
        aiConnectState.formScope = 'read';
        aiConnectState.createError = '';
        if (leftScreen) {
          aiConnectState.oneTimeSecret = '';
          aiConnectState.oneTimeTokenInfo = null;
          forget('aiNotice');
          aiConnectState.notice = 'Uma chave foi criada após você sair da tela. Como o segredo só aparece na hora, revogue e gere outra se precisar copiá-la.';
          if (S.screen === 'profile') rerenderProfile();
          return;
        }
        if (rawToken) {
          aiConnectState.oneTimeSecret = rawToken;
          aiConnectState.oneTimeTokenInfo = info;
          aiConnectState.copyFeedback = '';
        }
        aiConnectState.notice = '';
        aiConnectState.pendingFocusId = rawToken ? 'p6-ai-copy-secret' : 'p6-ai-new-btn';
        rerenderProfile();
        showToast('Chave gerada!');
        speakMascot('happy', 'Chave gerada! Copie agora — ela só aparece uma vez.', 'profile');
      });
    }

    function confirmRevokeToken(tokenId) {
      if (!tokenId || aiConnectState.busyRevokeIds[tokenId] || !ctx.hasFeature('aiConnect')) return false;
      var owner = ctx.getAccount();
      var gen = currentGen();
      if (!owner) return false;

      aiConnectState.busyRevokeIds[tokenId] = true;
      aiConnectState.actionError = '';
      aiConnectState.notice = '';
      rerenderProfile();

      apiRequest('tokens/' + encodeURIComponent(tokenId), 'DELETE', undefined, owner, gen).then(function (res) {
        if (res.stale) return;
        delete aiConnectState.busyRevokeIds[tokenId];
        if (!res.ok) {
          if (res.handledAuth) return;
          if (res.err && res.err.status === 404) {
            aiConnectState.tokens = aiConnectState.tokens.filter(function (t) { return t && t.id !== tokenId; });
            aiConnectState.confirmRevokeId = '';
            if (aiConnectState.oneTimeTokenInfo && aiConnectState.oneTimeTokenInfo.id === tokenId) {
              clearAiConnectSecret();
            }
            forget('aiNotice');
            aiConnectState.notice = 'Esta chave já havia sido revogada.';
            aiConnectState.pendingFocusId = 'p6-ai-new-btn';
            rerenderProfile();
            return;
          }
          forget('aiActionError');
          aiConnectState.actionError = (res.err && res.err.status === 429)
            ? 'Muitas solicitações seguidas. Aguarde um minuto e tente novamente.'
            : 'Não foi possível revogar a chave agora. Tente novamente.';
          rerenderProfile();
          return;
        }
        aiConnectState.tokens = aiConnectState.tokens.filter(function (t) { return t && t.id !== tokenId; });
        aiConnectState.confirmRevokeId = '';
        if (aiConnectState.oneTimeTokenInfo && aiConnectState.oneTimeTokenInfo.id === tokenId) {
          clearAiConnectSecret();
        }
        forget('aiNotice');
        aiConnectState.notice = 'Chave revogada.';
        aiConnectState.pendingFocusId = 'p6-ai-new-btn';
        rerenderProfile();
        showToast('Chave revogada.');
        speakMascot('acknowledge', 'Chave revogada. O acesso dessa IA foi encerrado.', 'profile');
      });
      return true;
    }

    function renderAiConnectSection() {
      if (!ctx.hasFeature('aiConnect')) return null;
      if (aiConnectState.status === 'idle') {
        loadAiTokens(false);
      }

      var endpoint = mcpEndpointUrl();
      var head = h('div', { class: 'p6-ai-head' },
        h('h2', { class: 'section-title m-0', text: 'Conectar minha IA (MCP)' }),
        h('p', {
          class: 'p6-ai-sub',
          text: 'Conecte Claude, ChatGPT ou outro cliente MCP aos seus dados do Shape com chaves pessoais revogáveis.',
        }));

      var endpointRow = h('div', { class: 'p6-ai-endpoint-row' },
        h('div', { class: 'p6-ai-endpoint-info' },
          h('span', { class: 'p6-ai-endpoint-label', text: 'Endpoint MCP' }),
          h('code', { id: 'p6-ai-endpoint', class: 'p6-ai-endpoint-code', text: endpoint })),
        h('button', {
          type: 'button',
          id: 'p6-ai-copy-url',
          class: 'btn-soft p6-ai-btn',
          text: 'Copiar URL',
          onclick: function (ev) { copyAiText(endpoint, 'URL do endpoint MCP copiada.', ev && ev.currentTarget); },
        }));

      var secretBanner = null;
      if (aiConnectState.oneTimeSecret) {
        var secretVal = aiConnectState.oneTimeSecret;
        var secretLabel = aiConnectState.oneTimeTokenInfo && aiConnectState.oneTimeTokenInfo.name
          ? 'Chave "' + aiConnectState.oneTimeTokenInfo.name + '" criada. Salve agora — por segurança, ela só aparece uma vez.'
          : 'Chave criada. Salve agora — por segurança, ela só aparece uma vez.';
        secretBanner = h('div', { class: 'p6-ai-secret-box', id: 'p6-ai-secret-box', role: 'region', 'aria-label': 'Nova chave gerada' },
          h('p', { class: 'p6-ai-secret-warn', role: 'status', text: secretLabel }),
          h('code', { id: 'p6-ai-secret-value', class: 'p6-ai-secret-code', text: secretVal }),
          h('div', { class: 'p6-ai-secret-actions' },
            h('button', {
              type: 'button',
              id: 'p6-ai-copy-secret',
              class: 'btn-primary p6-ai-btn',
              text: 'Copiar chave',
              onclick: function (ev) { copyAiText(secretVal, 'Chave copiada para a área de transferência.', ev && ev.currentTarget); },
            }),
            h('button', {
              type: 'button',
              id: 'p6-ai-copy-config',
              class: 'btn-soft p6-ai-btn',
              text: 'Copiar config MCP',
              onclick: function (ev) {
                copyAiText(buildMcpConfigSnippet(secretVal), 'Configuração MCP copiada.', ev && ev.currentTarget);
              },
            }),
            h('button', {
              type: 'button',
              id: 'p6-ai-dismiss-secret',
              class: 'btn-text p6-ai-btn',
              text: 'Já salvei',
              onclick: function () {
                clearAiConnectSecret();
                aiConnectState.pendingFocusId = 'p6-ai-new-btn';
                rerenderProfile();
              },
            })));
      }

      var copyFeedbackEl = h('p', {
        id: 'p6-ai-copy-status',
        class: 'p6-copy-feedback',
        role: 'status',
        'aria-live': 'polite',
        hidden: !aiConnectState.copyFeedback,
        text: aiConnectState.copyFeedback || '',
      });

      var noticeEl = messageEl('aiNotice', 'standalone-nutrition-status', aiConnectState.notice);

      var actionErrEl = messageEl('aiActionError', 'p6-error', aiConnectState.actionError);

      var formOrTrigger = null;
      if (aiConnectState.formOpen) {
        var nameInput = h('input', {
          id: 'p6-ai-name',
          class: 'text-input',
          type: 'text',
          maxlength: '48',
          placeholder: 'Ex.: Claude / ChatGPT',
          value: aiConnectState.formName,
          disabled: aiConnectState.createBusy,
          oninput: function () {
            aiConnectState.formName = String(nameInput.value || '');
            aiConnectState.createError = '';
          },
        });
        var scopeReadBtn = h('button', {
          type: 'button',
          id: 'p6-ai-scope-read',
          class: 'p6-ai-scope-pill',
          'aria-pressed': String(aiConnectState.formScope !== 'read_write'),
          disabled: aiConnectState.createBusy,
          text: 'Só leitura',
          onclick: function () {
            aiConnectState.formScope = 'read';
            scopeReadBtn.setAttribute('aria-pressed', 'true');
            scopeWriteBtn.setAttribute('aria-pressed', 'false');
            scopeGroup.setAttribute('data-active-idx', '0');
          },
        });
        var scopeWriteBtn = h('button', {
          type: 'button',
          id: 'p6-ai-scope-write',
          class: 'p6-ai-scope-pill',
          'aria-pressed': String(aiConnectState.formScope === 'read_write'),
          disabled: aiConnectState.createBusy,
          text: 'Leitura e escrita',
          onclick: function () {
            aiConnectState.formScope = 'read_write';
            scopeReadBtn.setAttribute('aria-pressed', 'false');
            scopeWriteBtn.setAttribute('aria-pressed', 'true');
            scopeGroup.setAttribute('data-active-idx', '1');
          },
        });
        var scopeGroup = h('div', {
          class: 'p6-ai-scope-group',
          role: 'group',
          'aria-label': 'Permissão da chave',
          'data-active-idx': aiConnectState.formScope === 'read_write' ? '1' : '0',
        }, scopeReadBtn, scopeWriteBtn);
        formOrTrigger = h('form', {
          class: 'p6-ai-form',
          id: 'p6-ai-form',
          onsubmit: function (ev) {
            if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
            submitCreateToken();
          },
        },
          h('label', { class: 'p6-ai-field-label', for: 'p6-ai-name', text: 'Nome da conexão' }),
          nameInput,
          h('span', { class: 'p6-ai-field-label', text: 'Permissão' }),
          scopeGroup,
          messageEl('aiCreateError', 'p6-error', aiConnectState.createError),
          h('div', { class: 'p6-ai-form-actions' },
            h('button', {
              type: 'submit',
              id: 'p6-ai-submit-btn',
              class: 'btn-primary p6-ai-btn',
              disabled: aiConnectState.createBusy,
              'aria-busy': aiConnectState.createBusy ? 'true' : null,
              text: aiConnectState.createBusy ? 'Gerando…' : 'Gerar chave',
            }),
            h('button', {
              type: 'button',
              id: 'p6-ai-cancel-btn',
              class: 'btn-text p6-ai-btn',
              disabled: aiConnectState.createBusy,
              text: 'Cancelar',
              onclick: function () {
                aiConnectState.formOpen = false;
                aiConnectState.createError = '';
                aiConnectState.pendingFocusId = 'p6-ai-new-btn';
                rerenderProfile();
              },
            })));
      } else {
        formOrTrigger = h('div', { class: 'p6-ai-toolbar' },
          h('button', {
            type: 'button',
            id: 'p6-ai-new-btn',
            class: 'btn-soft p6-ai-btn',
            text: '+ Gerar chave',
            onclick: function () {
              aiConnectState.formOpen = true;
              aiConnectState.createError = '';
              aiConnectState.notice = '';
              aiConnectState.pendingFocusId = 'p6-ai-name';
              rerenderProfile();
            },
          }),
          h('span', {
            class: 'p6-ai-count',
            text: aiConnectState.tokens.length + '/' + aiConnectState.maxActive + ' ativas',
          }));
      }

      var listBody = null;
      announce('aiListError', aiConnectState.status === 'error' && aiConnectState.tokens.length === 0 ? aiConnectState.error : '');
      if (aiConnectState.status === 'loading' && aiConnectState.tokens.length === 0) {
        listBody = h('p', { class: 'hint', role: 'status', 'aria-busy': 'true', text: 'Carregando chaves…' });
      } else if (aiConnectState.status === 'error' && aiConnectState.tokens.length === 0) {
        listBody = h('div', { class: 'p6-ai-error-state' },
          h('p', { class: 'p6-error', text: aiConnectState.error }),
          h('button', {
            type: 'button',
            id: 'p6-ai-retry-btn',
            class: 'btn-soft p6-ai-btn',
            text: 'Tentar novamente',
            onclick: function () { loadAiTokens(true); },
          }));
      } else if (aiConnectState.tokens.length === 0) {
        listBody = h('p', { class: 'p6-ai-empty', text: 'Nenhuma chave ativa ainda.' });
      } else {
        listBody = h('ul', { class: 'p6-ai-list', 'aria-label': 'Chaves de IA ativas' },
          aiConnectState.tokens.map(function (tok) {
            var id = String(tok.id || '');
            var isConfirming = aiConnectState.confirmRevokeId === id;
            var isBusy = !!aiConnectState.busyRevokeIds[id];
            var lastUsed = tok.lastUsedAt
              ? ('Último uso: ' + formatTokenDate(tok.lastUsedAt))
              : 'Nunca usada';

            var actionNode = isConfirming
              ? h('div', { class: 'p6-ai-confirm-row' },
                slideConfirm({
                  id: 'p6-ai-revoke-confirm-' + id,
                  label: 'Deslize para revogar',
                  ariaLabel: 'Revogar a chave ' + String(tok.name || ''),
                  busyLabel: 'Revogando…',
                  doneLabel: 'Revogando…',
                  busy: isBusy,
                  offline: isOffline(),
                  onConfirm: function () { return confirmRevokeToken(id); },
                }),
                h('button', {
                  type: 'button',
                  id: 'p6-ai-revoke-cancel-' + id,
                  class: 'btn-text p6-ai-btn',
                  disabled: isBusy,
                  text: 'Cancelar',
                  onclick: function () {
                    aiConnectState.confirmRevokeId = '';
                    aiConnectState.pendingFocusId = 'p6-ai-revoke-btn-' + id;
                    rerenderProfile();
                  },
                }))
              : h('button', {
                type: 'button',
                id: 'p6-ai-revoke-btn-' + id,
                class: 'btn-text p6-danger-btn p6-ai-btn',
                disabled: isBusy,
                text: 'Revogar',
                onclick: function () {
                  aiConnectState.confirmRevokeId = id;
                  aiConnectState.actionError = '';
                  aiConnectState.pendingFocusId = 'p6-ai-revoke-confirm-' + id;
                  rerenderProfile();
                },
              });

            return h('li', { class: 'p6-ai-row', 'data-token-id': id },
              h('div', { class: 'p6-ai-row-main' },
                h('div', { class: 'p6-ai-row-top' },
                  h('strong', { class: 'p6-ai-row-name', text: String(tok.name || '') }),
                  h('span', { class: 'p6-ai-scope-badge', text: scopeLabel(tok.scope) })),
                h('div', { class: 'p6-ai-row-meta' },
                  h('code', { class: 'p6-ai-prefix', text: String(tok.tokenPrefix || '') + '…' }),
                  h('span', { class: 'p6-ai-last-used', text: lastUsed }))),
              actionNode);
          }));
      }

      schedulePendingFocus();

      return h('div', {
        class: 'profile-section p6-ai-section',
        id: 'p6-ai-connect-section',
        'aria-label': 'Conectar minha IA',
      },
        head,
        endpointRow,
        secretBanner,
        copyFeedbackEl,
        noticeEl,
        actionErrEl,
        formOrTrigger,
        listBody);
    }

    // -------------------------------------------------------------------------
    // Level 1 · Segurança · Alterar senha (Meu Perfil)
    // -------------------------------------------------------------------------
    function schedulePasswordFocus() {
      var targetId = passwordState.pendingFocusId;
      if (!targetId) return;
      passwordState.pendingFocusId = '';
      var gen = currentGen();
      var owner = ctx.getAccount();
      var focusNow = function () {
        if (!isCurrentSession(gen, owner) || S.screen !== 'profile') return;
        var el = document.getElementById(targetId);
        if (el && typeof el.focus === 'function') el.focus();
      };
      if (typeof queueMicrotask === 'function') queueMicrotask(focusNow);
      else Promise.resolve().then(focusNow);
    }

    function submitPasswordChange() {
      if (passwordState.busy || !ctx.hasFeature('changePassword')) return;
      var cur = String(passwordState.currentPassword || '');
      var next = String(passwordState.newPassword || '');
      var conf = String(passwordState.confirmPassword || '');
      if (!cur) {
        forget('passwordError');
        passwordState.error = 'Informe sua senha atual.';
        passwordState.pendingFocusId = 'p6-pw-current';
        rerenderProfile();
        return;
      }
      if (next.length < 8 || next.length > 128 || !next.trim()) {
        forget('passwordError');
        passwordState.error = 'A nova senha deve ter entre 8 e 128 caracteres.';
        passwordState.pendingFocusId = 'p6-pw-new';
        rerenderProfile();
        return;
      }
      if (next !== next.trim()) {
        forget('passwordError');
        passwordState.error = PASSWORD_WHITESPACE_MSG;
        passwordState.pendingFocusId = 'p6-pw-new';
        rerenderProfile();
        return;
      }
      if (next !== conf) {
        forget('passwordError');
        passwordState.error = 'As novas senhas não conferem.';
        passwordState.pendingFocusId = 'p6-pw-confirm';
        rerenderProfile();
        return;
      }

      var gen = currentGen();
      var owner = ctx.getAccount();
      var visit = passwordState.visitSeq;
      setPasswordBusy(true);
      passwordState.error = '';
      rerenderProfile();

      // Re-render after the response: same visit shows the outcome; a later visit to
      // Profile only gets the unlocked form (never a stale error from the earlier visit).
      function settle(applyOutcome) {
        var sameVisit = passwordState.visitSeq === visit;
        if (sameVisit) applyOutcome();
        else passwordState.error = '';
        if (S.screen === 'profile') rerenderProfile();
      }

      ctx.standaloneRequest(
        'account/password',
        'POST',
        JSON.stringify({ currentPassword: cur, newPassword: next }),
        owner
      ).then(function () {
        if (!isCurrentSession(gen, owner)) { notifyBusyChange(); return; }
        setPasswordBusy(false);
        passwordState.currentPassword = '';
        passwordState.newPassword = '';
        passwordState.confirmPassword = '';
        passwordState.formOpen = false;
        passwordState.error = '';
        if (typeof ctx.toast === 'function') {
          ctx.toast('Senha atualizada. Outras sessões foram desconectadas.');
        }
        speakMascot('happy', 'Senha atualizada! Suas outras sessões foram desconectadas.', 'profile');
        settle(function () { passwordState.pendingFocusId = 'p6-pw-open-btn'; });
      }).catch(function (err) {
        if (!isCurrentSession(gen, owner)) { notifyBusyChange(); return; }
        setPasswordBusy(false);
        if (err && err.status === 401 && err.code === 'invalid_credentials') {
          passwordState.currentPassword = '';
          settle(function () {
            forget('passwordError');
            passwordState.error = 'Senha atual incorreta.';
            passwordState.pendingFocusId = 'p6-pw-current';
          });
          return;
        }
        if (handleAuthOrAccountError(err, owner, gen)) return;
        var msg;
        if (!err || typeof err.status !== 'number') {
          // Network error / timeout: the server may or may not have applied the change.
          msg = 'Não foi possível confirmar a alteração. Se a senha tiver sido atualizada, tente entrar com a nova senha.';
        } else if (err.status === 429) {
          msg = 'Muitas tentativas seguidas. Aguarde alguns minutos e tente novamente.';
        } else if (err.status === 422 && err.code === 'password_whitespace') {
          msg = PASSWORD_WHITESPACE_MSG;
        } else if (err.status === 400 || err.status === 422) {
          msg = 'Nova senha inválida. Use pelo menos 8 caracteres.';
        } else {
          msg = 'Não foi possível atualizar a senha agora. Tente novamente.';
        }
        settle(function () { passwordState.error = msg; });
      });
    }

    function notifyBusyChange() {
      if (typeof ctx.onBusyChange === 'function') {
        try { ctx.onBusyChange(); } catch (e) { /* ignore */ }
      }
    }

    function setPasswordBusy(value) {
      passwordState.busy = !!value;
      notifyBusyChange();
    }

    function isBusy() {
      return !!passwordState.busy || !!(social && social.isBusy());
    }

    function renderSecuritySection() {
      if (!ctx.hasFeature('changePassword')) return null;

      var head = h('div', { class: 'p6-ai-head' },
        h('h2', { class: 'section-title m-0', text: 'Segurança' }),
        h('p', {
          class: 'p6-ai-sub',
          text: 'Altere sua senha de acesso. Outras sessões ativas serão desconectadas.',
        }));

      var bodyNode;
      if (passwordState.formOpen) {
        var curInput = h('input', {
          id: 'p6-pw-current',
          class: 'p6-input',
          type: 'password',
          autocomplete: 'current-password',
          maxlength: '256',
          required: true,
          value: passwordState.currentPassword,
          disabled: passwordState.busy,
          oninput: function () {
            passwordState.currentPassword = String(curInput.value || '');
            passwordState.error = '';
          },
        });
        var newInput = h('input', {
          id: 'p6-pw-new',
          class: 'p6-input',
          type: 'password',
          autocomplete: 'new-password',
          minlength: '8',
          maxlength: '128',
          required: true,
          value: passwordState.newPassword,
          disabled: passwordState.busy,
          oninput: function () {
            passwordState.newPassword = String(newInput.value || '');
            passwordState.error = '';
          },
        });
        var confInput = h('input', {
          id: 'p6-pw-confirm',
          class: 'p6-input',
          type: 'password',
          autocomplete: 'new-password',
          minlength: '8',
          maxlength: '128',
          required: true,
          value: passwordState.confirmPassword,
          disabled: passwordState.busy,
          oninput: function () {
            passwordState.confirmPassword = String(confInput.value || '');
            passwordState.error = '';
          },
        });

        bodyNode = h('form', {
          class: 'p6-pw-form family-tray-in',
          onsubmit: function (e) {
            e.preventDefault();
            submitPasswordChange();
          },
        },
          h('label', { class: 'p6-ai-field-label', for: 'p6-pw-current', text: 'Senha atual' }),
          curInput,
          h('label', { class: 'p6-ai-field-label', for: 'p6-pw-new', text: 'Nova senha (mín. 8 caracteres)' }),
          newInput,
          h('label', { class: 'p6-ai-field-label', for: 'p6-pw-confirm', text: 'Confirmar nova senha' }),
          confInput,
          messageEl('passwordError', 'p6-error', passwordState.error),
          h('div', { class: 'p6-ai-form-actions' },
            h('button', {
              type: 'submit',
              class: 'btn-primary p6-ai-btn',
              disabled: passwordState.busy,
              'aria-busy': passwordState.busy ? 'true' : null,
              text: passwordState.busy ? 'Salvando…' : 'Salvar nova senha',
            }),
            h('button', {
              type: 'button',
              class: 'btn-soft p6-ai-btn',
              disabled: passwordState.busy,
              text: 'Cancelar',
              onclick: function () {
                passwordState.formOpen = false;
                passwordState.currentPassword = '';
                passwordState.newPassword = '';
                passwordState.confirmPassword = '';
                passwordState.error = '';
                passwordState.pendingFocusId = 'p6-pw-open-btn';
                rerenderProfile();
              },
            })));
      } else {
        bodyNode = h('div', { class: 'p6-ai-toolbar' },
          h('button', {
            id: 'p6-pw-open-btn',
            type: 'button',
            class: 'btn-soft p6-ai-btn',
            disabled: passwordState.busy,
            'aria-busy': passwordState.busy ? 'true' : null,
            text: passwordState.busy ? 'Salvando…' : 'Alterar senha',
            onclick: function () {
              if (passwordState.busy) return;
              passwordState.formOpen = true;
              passwordState.currentPassword = '';
              passwordState.newPassword = '';
              passwordState.confirmPassword = '';
              passwordState.error = '';
              passwordState.pendingFocusId = 'p6-pw-current';
              rerenderProfile();
            },
          }));
      }

      schedulePasswordFocus();

      return h('div', {
        class: 'profile-section p6-sec-section',
        id: 'p6-security-section',
        'aria-label': 'Segurança',
      },
        head,
        bodyNode);
    }

    return {
      resetState: resetState,
      isTemplatesOpen: isTemplatesOpen,
      openTemplatesPanel: openTemplatesPanel,
      toggleTemplatesPanel: toggleTemplatesPanel,
      renderTemplatesPanel: renderTemplatesPanel,
      openLeaguesScreen: openLeaguesScreen,
      renderLeagues: renderLeagues,
      // online/offline: only the league detail has buttons that follow the connection (challenges,
      // feed, member removal). The list holds the create/join forms: a redraw there would drop the
      // focus and close the phone keyboard, so it is left alone.
      refreshLeaguesForNetwork: function () {
        if (S.screen === 'leagues' && leaguesState.mode === 'detail') renderLeagues();
      },
      onEnterProfile: onEnterProfile,
      clearAiConnectSecret: clearAiConnectSecret,
      loadAiTokens: loadAiTokens,
      renderAiConnectSection: renderAiConnectSection,
      renderSecuritySection: renderSecuritySection,
      isBusy: isBusy,
    };
  }

  var api = { create: create };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.ShapePhase6UI = api;
})(typeof window !== 'undefined' ? window : globalThis);
