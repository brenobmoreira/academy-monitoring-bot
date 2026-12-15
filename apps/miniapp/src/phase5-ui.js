/**
 * Shape Phase 5 UI ("Zero Planilha"): Plan Editor, Progress/Check-ins, and Custom Foods/Favorites.
 * Classic browser script exposing global ShapePhase5UI. Zero external deps, strict DOM/XSS safety
 * (no innerHTML with user or API data; SVG charts built via createElementNS).
 */
(function (root) {
  'use strict';
  // Shared slide-to-confirm (src/slide-confirm.js, loaded first by index.html).
  var SlideConfirm = root.ShapeSlideConfirm || (typeof require === 'function' ? require('./slide-confirm.js') : null);

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var CUSTOM_FOOD_UNITS = ['g', 'ml', 'kg', 'l', 'un'];
  var REST_PRESETS = [60, 90, 120, 180];
  var PERIOD_OPTIONS = [
    { weeks: 4, label: '4 semanas' },
    { weeks: 8, label: '8 semanas' },
    { weeks: 12, label: '12 semanas' },
  ];
  var HEATMAP_LEVEL_LABELS = [
    'Sem registros',
    'Hidratação registrada',
    'Treino ou alimentação',
    'Dia completo (treino + alimentação/água)',
  ];
  var CHECKIN_WEIGHT_MIN = 20;
  var CHECKIN_WEIGHT_MAX = 350;
  var CHECKIN_WAIST_MIN = 10;
  var CHECKIN_WAIST_MAX = 250;
  var PR_PAGE_SIZE = 5;
  var PR_RECENT_DAYS = 30;
  var PR_HISTORY_LIMIT = 10; // the most GET /api/exercises/history accepts
  var PR_SOURCE_LABELS = { import_hevy: 'Hevy', import_strong: 'Strong' };

  function create(ctx) {
    var h = ctx.h;

    function isOffline() {
      return !!(root.navigator && root.navigator.onLine === false);
    }

    function focusById(id) {
      var d = root.document;
      var el = d && d.getElementById ? d.getElementById(id) : null;
      if (el && typeof el.focus === 'function') el.focus();
    }

    /** Deleting cannot be undone: it ends on the shared slide-to-confirm (src/slide-confirm.js). */
    function slideConfirm(opts) {
      return SlideConfirm.render(h, opts);
    }
    var C = ctx.C;

    /**
     * Messages are plain paragraphs: every render recreates them, so a live role would announce
     * them again on each redraw. Their text is spoken once through the app's fixed live region
     * (ctx.announce, one slot per key; see src/app.js).
     */
    function announce(key, text) {
      if (typeof ctx.announce === 'function') ctx.announce(text, 'p5:' + key);
    }
    /** Forgets a slot right before its message is set, so the same text twice is read twice. */
    function forget(key) {
      if (typeof ctx.forgetAnnouncement === 'function') ctx.forgetAnnouncement('p5:' + key);
    }
    function messageEl(key, className, text) {
      announce(key, text);
      return text ? h('p', { class: className, text: text }) : null;
    }
    var els = ctx.els;
    var S = ctx.S;

    // Monotonic request sequence counters (never reset on logout/resetState)
    var planReqSeq = 0;
    var foodsReqSeq = 0;
    var prReqSeq = 0;

    // -------------------------------------------------------------------------
    // Isolated in-memory state (cleared 100% on logout or account switch)
    // -------------------------------------------------------------------------
    var planState = makeEmptyPlanState();
    var pendingProgress = null;
    var progressState = makeEmptyProgressState();
    var foodsState = makeEmptyFoodsState();

    function makeEmptyPlanState() {
      return {
        status: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
        error: '',
        saveError: '',
        saving: false,
        catalogReloadPending: false,
        catalogReloadBusy: false,
        catalogReloadError: '',
        submitId: '',
        name: 'Minha Ficha',
        sessions: [],
        exercisesCatalog: [],
        muscleGroups: [],
        pickerSessionIdx: -1,
        pickerQuery: '',
        refillPicker: null,
        newExOpen: false,
        newExName: '',
        newExGroup: '',
        newExBusy: false,
        newExError: '',
        templateNotice: '',
      };
    }

    function makeEmptyProgressState() {
      return {
        status: 'idle',
        error: '',
        weeks: 12,
        data: null,
        checkinWeight: '',
        checkinWaist: '',
        checkinSubmitId: '',
        checkinBusy: false,
        checkinError: '',
        checkinNotice: '',
        prGroup: '', // '' = all muscle groups
        prQuery: '',
        prExpanded: false,
      };
    }

    function makeEmptyFoodsState() {
      return {
        status: 'idle',
        error: '',
        foods: [],
        favorites: [],
        confirmDeleteFoodId: null,
        confirmDeleteFavId: null,
        deletingKey: '',
        foodFormOpen: false,
        foodDraft: freshFoodDraft(),
        foodBusy: false,
        foodError: '',
        foodNotice: '',
        favFormOpen: false,
        favDraft: freshFavDraft(),
        favBusy: false,
        favError: '',
        favNotice: '',
        catalogReloadWarning: '',
        catalogReloadBusy: false,
      };
    }

    function freshFoodDraft() {
      return {
        name: '',
        barcode: '',
        baseUnit: 'g',
        baseQty: '100',
        kcal: '',
        protein: '',
        carbs: '',
        fat: '',
        fiber: '',
        altUnit: '',
        altUnitQty: '',
      };
    }

    function freshFavDraft() {
      return {
        name: '',
        servings: '1',
        items: [{ food: '', qty: '100', unit: 'g' }],
      };
    }

    function resetState() {
      pendingProgress = null;
      planState = makeEmptyPlanState();
      progressState = makeEmptyProgressState();
      foodsState = makeEmptyFoodsState();
    }

    // -------------------------------------------------------------------------
    // Shared helpers
    // -------------------------------------------------------------------------
    function parseNum(raw) {
      if (raw === null || raw === undefined) return null;
      var s = String(raw).trim();
      if (!s) return null;
      var n = C.parseDecimal(s);
      return Number.isFinite(n) ? n : null;
    }

    function parseIntVal(raw) {
      var n = parseNum(raw);
      if (n === null || Math.floor(n) !== n) return null;
      return n;
    }

    function fmtNum(n, digits) {
      if (!Number.isFinite(n)) return '—';
      if (typeof digits === 'number') {
        return n.toFixed(digits).replace('.', ',');
      }
      return C.formatBR(n);
    }

    function shortIsoDate(iso) {
      if (typeof iso !== 'string') return '';
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
      return m ? (m[3] + '/' + m[2]) : iso;
    }

    function formatApiError(err, fallback) {
      if (!err) return fallback;
      if (err.status === 409 && err.code === 'submission_conflict') {
        return 'Conflito de envio detectado. Confira os dados e tente salvar novamente.';
      }
      if (err.status === 409 && err.code === 'exercise_conflict') {
        return 'Já existe um exercício com este nome no catálogo.';
      }
      var shared = C && typeof C.apiErrorText === 'function' ? C.apiErrorText(err) : '';
      if (shared) return shared;
      if (err.status === 422 && Array.isArray(err.errors) && err.errors.length) {
        if (err.errors.some(function (item) { return item && item.path === 'expectedId'; })) {
          return 'Este nome já existe ou o cadastro mudou. Abra o item na lista para editar.';
        }
        var parts = err.errors.slice(0, 3).map(function (item) {
          var p = item && item.path ? String(item.path) : '';
          var m = item && item.message ? String(item.message) : '';
          return p && m ? (p + ': ' + m) : (m || p);
        }).filter(Boolean);
        if (parts.length) return 'Dados inválidos: ' + parts.join(' · ');
      }
      return fallback;
    }

    function currentGen() {
      return typeof ctx.getSessionGen === 'function' ? ctx.getSessionGen() : 0;
    }

    function isCurrentSession(gen, owner) {
      return !!owner && gen === currentGen() && owner === ctx.getAccount() &&
        (typeof ctx.currentCatalogOwner !== 'function' || ctx.currentCatalogOwner(owner, gen));
    }

    function handleAuthOrAccountError(err, owner, gen) {
      // Always validate session generation and account BEFORE interpreting 401/409
      // or triggering any side effect (saveDraft / lockStandalone).
      if (!isCurrentSession(gen, owner)) return true;
      // One rule for every PWA screen (app.js handleSessionError): 401/403 lock, except 403 forbidden.
      return typeof ctx.handleSessionError === 'function' && !!ctx.handleSessionError(err);
    }

    function apiRequest(path, method, body, owner, gen, isRelevant) {
      // A superseded read must not trigger session handling, even on a 401.
      function stale() {
        return (isRelevant && !isRelevant()) || !isCurrentSession(gen, owner);
      }
      return ctx.standaloneRequest(path, method, body, owner).then(function (data) {
        if (stale()) {
          return { ok: false, stale: true, handledAuth: false };
        }
        return { ok: true, stale: false, handledAuth: false, data: data };
      }, function (err) {
        if (stale()) {
          return { ok: false, stale: true, handledAuth: false };
        }
        if (handleAuthOrAccountError(err, owner, gen)) {
          return { ok: false, stale: false, handledAuth: true, err: err };
        }
        return { ok: false, stale: false, handledAuth: false, err: err };
      });
    }

    function enterScreen(screenName) {
      ctx.prepareSubScreen(screenName);
    }

    function svgEl(tag, attrs) {
      var node = document.createElementNS(SVG_NS, tag);
      if (attrs) {
        Object.keys(attrs).forEach(function (k) {
          if (attrs[k] !== undefined && attrs[k] !== null) {
            node.setAttribute(k, String(attrs[k]));
          }
        });
      }
      return node;
    }

    function normalizeTextKey(str) {
      return String(str || '').trim().toLowerCase();
    }

    // =========================================================================
    // 1. PLAN EDITOR (S.screen === 'plan_editor')
    // =========================================================================

    function clonePlanExercise(ex) {
      var sets = ex && ex.setsTarget !== null && ex.setsTarget !== undefined ? String(ex.setsTarget) : '';
      var rmin = ex && ex.repsMin !== null && ex.repsMin !== undefined ? String(ex.repsMin) : '';
      var rmax = ex && ex.repsMax !== null && ex.repsMax !== undefined ? String(ex.repsMax) : '';
      var rir = ex && ex.rirTarget !== null && ex.rirTarget !== undefined ? String(ex.rirTarget) : '';
      var restS = ex && ex.restSeconds !== null && ex.restSeconds !== undefined ? String(ex.restSeconds) : '';
      var presc = ex && typeof ex.prescription === 'string' ? ex.prescription : '';
      var isLegacy = !sets && !rmin && !rmax && !!presc;
      return {
        name: (ex && ex.name) ? String(ex.name) : '',
        muscleGroup: (ex && ex.muscleGroup) ? String(ex.muscleGroup) : '',
        setsTarget: sets,
        repsMin: rmin,
        repsMax: rmax,
        rirTarget: rir,
        restSeconds: restS,
        prescription: presc,
        legacyPrescription: isLegacy,
        alternative: (ex && ex.alternative) ? String(ex.alternative) : '',
        active: ex && ex.active === false ? false : true,
      };
    }

    function markPlanDirty() {
      planState.submitId = '';
      planState.saveError = '';
      planState.catalogReloadPending = false;
      planState.catalogReloadError = '';
      planState.templateNotice = '';
    }

    function openPlanEditor(opts) {
      if (!ctx.hasFeature('plan') || !ctx.getAccount()) return;
      var p6 = typeof ctx.getPhase6 === 'function' ? ctx.getPhase6() : null;
      var templates = !!(opts && opts.openTemplates && p6 && ctx.hasFeature('planTemplates'));
      // Back leaves the previous panel in memory. Close it before opening a different editor.
      if (!templates && p6 && p6.isTemplatesOpen()) p6.toggleTemplatesPanel();
      enterScreen('plan_editor');
      planState.firstSession = !!(opts && opts.firstSession && !templates);
      if (templates) p6.openTemplatesPanel();
      loadPlan();
    }

    function hasPlanSessions() {
      return planState.sessions.length > 0;
    }

    function isPlanBusy() {
      return Boolean(planState.saving || planState.catalogReloadBusy);
    }

    function applyTemplate(tpl) {
      if (isPlanBusy()) return false;
      if (!tpl || typeof tpl !== 'object') return false;
      planState.name = (typeof tpl.name === 'string' && tpl.name.trim()) ? tpl.name.trim() : 'Minha Ficha';
      planState.sessions = Array.isArray(tpl.sessions) ? tpl.sessions.map(function (sess) {
        return {
          name: (sess && sess.name) ? String(sess.name) : 'Sessão',
          exercises: Array.isArray(sess && sess.exercises) ? sess.exercises.map(clonePlanExercise) : [],
        };
      }) : [];
      planState.pickerSessionIdx = -1;
      planState.pickerQuery = '';
      planState.newExOpen = false;
      planState.newExError = '';
      markPlanDirty();
      planState.submitId = C.newSubmissionId();
      forget('templateNotice');
      planState.templateNotice = 'Ficha pronta carregada — revise ou toque em Salvar ficha.';
      if (S.screen === 'plan_editor') renderPlanEditor();
      return true;
    }

    function loadPlan() {
      var owner = ctx.getAccount();
      if (!owner) return;
      var gen = currentGen();
      var reqId = ++planReqSeq;
      planState.status = 'loading';
      planState.error = '';
      planState.saveError = '';
      planState.catalogReloadPending = false;
      planState.catalogReloadBusy = false;
      planState.catalogReloadError = '';
      planState.pickerSessionIdx = -1;
      planState.newExOpen = false;
      planState.templateNotice = '';
      renderPlanEditor();
      apiRequest('plan', 'GET', undefined, owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || reqId !== planReqSeq || !isCurrentSession(gen, owner)) return;
        if (!res.ok) {
          planState.status = 'error';
          planState.error = formatApiError(res.err, 'Não foi possível carregar sua ficha agora.');
          if (S.screen === 'plan_editor') renderPlanEditor();
          return;
        }
        var data = res.data;
        var plan = (data && data.plan && typeof data.plan === 'object') ? data.plan : { name: 'Minha Ficha', sessions: [] };
        planState.name = typeof plan.name === 'string' && plan.name.trim() ? plan.name : 'Minha Ficha';
        planState.sessions = Array.isArray(plan.sessions) ? plan.sessions.map(function (sess) {
          return {
            name: (sess && sess.name) ? String(sess.name) : 'Sessão',
            exercises: Array.isArray(sess && sess.exercises) ? sess.exercises.map(clonePlanExercise) : [],
          };
        }) : [];
        planState.exercisesCatalog = Array.isArray(data && data.exercisesCatalog) ? data.exercisesCatalog.slice() : [];
        planState.muscleGroups = Array.isArray(data && data.muscleGroups) ? data.muscleGroups.slice() : [];
        if (!planState.newExGroup && planState.muscleGroups.length) {
          planState.newExGroup = planState.muscleGroups[0];
        }
        planState.submitId = '';
        planState.status = 'ready';
        if (S.screen !== 'plan_editor') return;
        // Only start from scratch after the real plan is returned. Template previews
        // and edits of existing sessions must never acquire a phantom session.
        if (planState.firstSession && !planState.sessions.length) {
          planState.sessions.push({ name: nextSessionName(), exercises: [] });
          openPlanPicker(0, false);
        } else renderPlanEditor();
      });
    }

    function nextSessionName() {
      var letters = 'ABCDEFGHIJKL';
      var existing = {};
      planState.sessions.forEach(function (s) { existing[normalizeTextKey(s.name)] = true; });
      for (var i = 0; i < letters.length; i++) {
        var candidate = 'Treino ' + letters.charAt(i);
        if (!existing[normalizeTextKey(candidate)]) return candidate;
      }
      var n = planState.sessions.length + 1;
      while (existing[normalizeTextKey('Treino ' + n)]) n++;
      return 'Treino ' + n;
    }

    function addSession() {
      if (planState.sessions.length >= 12) return;
      planState.sessions.push({ name: nextSessionName(), exercises: [] });
      markPlanDirty();
      renderPlanEditor();
    }

    function moveSession(idx, delta) {
      var next = idx + delta;
      if (next < 0 || next >= planState.sessions.length) return;
      var item = planState.sessions.splice(idx, 1)[0];
      planState.sessions.splice(next, 0, item);
      if (planState.pickerSessionIdx === idx) planState.pickerSessionIdx = next;
      else if (planState.pickerSessionIdx === next) planState.pickerSessionIdx = idx;
      markPlanDirty();
      renderPlanEditor();
    }

    function removeSession(idx) {
      planState.sessions.splice(idx, 1);
      if (planState.pickerSessionIdx === idx) planState.pickerSessionIdx = -1;
      else if (planState.pickerSessionIdx > idx) planState.pickerSessionIdx--;
      markPlanDirty();
      renderPlanEditor();
    }

    function moveExercise(sIdx, eIdx, delta) {
      var list = planState.sessions[sIdx] && planState.sessions[sIdx].exercises;
      if (!list) return;
      var next = eIdx + delta;
      if (next < 0 || next >= list.length) return;
      var item = list.splice(eIdx, 1)[0];
      list.splice(next, 0, item);
      markPlanDirty();
      renderPlanEditor();
    }

    function removeExercise(sIdx, eIdx) {
      var list = planState.sessions[sIdx] && planState.sessions[sIdx].exercises;
      if (!list) return;
      list.splice(eIdx, 1);
      markPlanDirty();
      renderPlanEditor();
    }

    function openPlanPicker(index, focus) {
      planState.pickerSessionIdx = index;
      planState.pickerQuery = '';
      planState.pickerGroup = planState.pickerEquipment = '';
      planState.newExOpen = false;
      planState.newExError = '';
      renderPlanEditor();
      var field = els.view.querySelector('.p5-picker-search');
      if (focus && field) field.focus();
      if (typeof ctx.loadExerciseLibrary !== 'function') return;
      var opened = planState;
      ctx.loadExerciseLibrary().then(function (library) {
        if (library && opened === planState && opened.refillPicker && S.screen === 'plan_editor') opened.refillPicker();
      });
    }

    function appendCatalogExercise(sIdx, ex) {
      var sess = planState.sessions[sIdx];
      if (!sess || sess.exercises.length >= 30) return;
      sess.exercises.push({
        name: String(ex.name || ''),
        muscleGroup: String(ex.muscleGroup || planState.muscleGroups[0] || ''),
        setsTarget: '3',
        repsMin: '8',
        repsMax: '12',
        rirTarget: '',
        restSeconds: '90',
        prescription: '',
        legacyPrescription: false,
        alternative: '',
        active: true,
      });
      planState.pickerSessionIdx = -1;
      planState.pickerQuery = '';
      planState.newExOpen = false;
      markPlanDirty();
      renderPlanEditor();
      var row = els.view.querySelectorAll('.p5-session-card')[sIdx];
      var summaries = row && row.querySelectorAll('.p5-ex-summary');
      if (summaries && summaries.length) summaries[summaries.length - 1].focus();
    }

    function createCustomExerciseForSession(sIdx) {
      if (planState.newExBusy) return;
      var owner = ctx.getAccount();
      if (!owner) return;
      var gen = currentGen();
      var name = String(planState.newExName || '').trim();
      var group = String(planState.newExGroup || '').trim();
      if (!name) {
        forget('newExError');
        planState.newExError = 'Informe o nome do exercício.';
        renderPlanEditor();
        return;
      }
      if (!group) {
        forget('newExError');
        planState.newExError = 'Escolha o grupo muscular.';
        renderPlanEditor();
        return;
      }
      planState.newExBusy = true;
      planState.newExError = '';
      renderPlanEditor();
      apiRequest('exercises', 'POST', JSON.stringify({ name: name, muscleGroup: group }), owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || !isCurrentSession(gen, owner)) return;
        planState.newExBusy = false;
        if (!res.ok) {
          forget('newExError');
          planState.newExError = formatApiError(res.err, 'Não foi possível criar o exercício.');
          if (S.screen === 'plan_editor') renderPlanEditor();
          return;
        }
        var data = res.data;
        var created = (data && data.exercise) ? data.exercise : { name: name, muscleGroup: group, custom: true };
        var exists = planState.exercisesCatalog.some(function (c) {
          return normalizeTextKey(c.name) === normalizeTextKey(created.name);
        });
        if (!exists) planState.exercisesCatalog.push(created);
        planState.newExName = '';
        planState.newExOpen = false;
        appendCatalogExercise(sIdx, created);
      });
    }

    function buildPlanPayload() {
      var name = String(planState.name || '').trim() || 'Minha Ficha';
      var sessions = planState.sessions.map(function (sess) {
        return {
          name: String(sess.name || '').trim(),
          exercises: sess.exercises.map(function (ex) {
            var sets = parseIntVal(ex.setsTarget);
            var rmin = parseIntVal(ex.repsMin);
            var rmax = parseIntVal(ex.repsMax);
            var rir = parseNum(ex.rirTarget);
            var restS = parseIntVal(ex.restSeconds);
            var alt = String(ex.alternative || '').trim();
            var presc = String(ex.prescription || '').trim();
            var hasStructured = sets !== null && rmin !== null && rmax !== null;
            var obj = {
              name: String(ex.name || '').trim(),
              muscleGroup: String(ex.muscleGroup || '').trim(),
              setsTarget: sets,
              repsMin: rmin,
              repsMax: rmax,
              rirTarget: rir,
              restSeconds: restS,
              prescription: hasStructured ? null : (presc || null),
              alternative: alt || null,
              active: ex.active !== false,
            };
            return obj;
          }),
        };
      });
      if (!planState.submitId) planState.submitId = C.newSubmissionId();
      return { id: planState.submitId, name: name, sessions: sessions };
    }

    function runCatalogReloadAfterPlanSave(owner, gen) {
      planState.catalogReloadBusy = true;
      planState.saveError = '';
      if (S.screen === 'plan_editor') renderPlanEditor();
      return ctx.reloadCatalogAfterPlanSave(owner, gen).then(function (reloadRes) {
        if (!reloadRes || reloadRes.stale || !isCurrentSession(gen, owner)) return;
        planState.catalogReloadBusy = false;
        if (reloadRes.ok) {
          planState.catalogReloadPending = false;
          planState.catalogReloadError = '';
          ctx.showForm();
          ctx.say('happy', 'Ficha salva e atualizada!');
          return;
        }
        var reloadErr = reloadRes.err || { status: reloadRes.status, code: reloadRes.code, message: reloadRes.message };
        if (handleAuthOrAccountError(reloadErr, owner, gen)) return;
        planState.catalogReloadPending = true;
        planState.catalogReloadError = 'Ficha salva, mas não foi possível recarregar o catálogo agora.';
        if (S.screen === 'plan_editor') renderPlanEditor();
      });
    }

    function retryCatalogReload() {
      if (planState.saving || planState.catalogReloadBusy) return;
      var owner = ctx.getAccount();
      if (!owner) return;
      forget('planReload'); // the same failure again must be read again
      var gen = currentGen();
      runCatalogReloadAfterPlanSave(owner, gen);
    }

    function savePlan() {
      if (planState.saving || planState.catalogReloadBusy) return;
      var owner = ctx.getAccount();
      if (!owner) return;
      var gen = currentGen();
      var payload = buildPlanPayload();
      planState.saving = true;
      planState.saveError = '';
      planState.catalogReloadPending = false;
      planState.catalogReloadError = '';
      renderPlanEditor();
      apiRequest('plan', 'PUT', JSON.stringify(payload), owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || !isCurrentSession(gen, owner)) return;
        planState.saving = false;
        if (!res.ok) {
          if (res.err && res.err.status === 409 && res.err.code === 'submission_conflict') {
            planState.submitId = '';
          }
          forget('planSaveError');
          planState.saveError = formatApiError(res.err, 'Não foi possível salvar a ficha. Tente novamente.');
          if (S.screen === 'plan_editor') renderPlanEditor();
          return;
        }
        planState.submitId = '';
        return runCatalogReloadAfterPlanSave(owner, gen);
      });
    }

    function renderExercisePicker(sIdx) {
      var resultsList = h('div', { class: 'p5-picker-list', role: 'list' });
      var options, found, offset;
      var count = h('span', { role: 'status' });
      var group = h('select', { class: 'p5-select', 'aria-label': 'Grupo muscular', onchange: fill });
      var gear = h('select', { class: 'p5-select', 'aria-label': 'Equipamento', onchange: fill });
      var clear = h('button', { type: 'button', class: 'btn-text', text: 'Limpar filtros', onclick: function () {
        group.value = gear.value = searchInput.value = planState.pickerQuery = '';
        fill();
        searchInput.focus();
      } });
      function choices(select, values, label, value) {
        select.replaceChildren(h('option', { value: '', text: label }));
        values.forEach(function (item) { select.appendChild(h('option', { value: item.key, text: item.label })); });
        select.value = values.some(function (item) { return item.key === value; }) ? value : '';
      }
      function refresh() {
        options = C.pickerOptions(planState.exercisesCatalog,
          typeof ctx.getExerciseLibrary === 'function' ? ctx.getExerciseLibrary() : null,
          root.ShapeExerciseGuides && root.ShapeExerciseGuides.find);
        var facets = C.exerciseFacets(options);
        choices(group, facets.groups, 'Músculos', planState.pickerGroup);
        choices(gear, facets.equipment, 'Equipamento', planState.pickerEquipment);
        fill();
      }
      function more() {
        var first;
        found.slice(offset, offset + 20).forEach(function (item) {
          var add = h('button', {
            type: 'button',
            class: 'p5-picker-item',
            onclick: function () { appendCatalogExercise(sIdx, { name: item.name, muscleGroup: item.group }); },
          },
          h('span', { class: 'p5-picker-name', text: item.name }),
          h('span', { class: 'p5-picker-group', text: C.exerciseMeta(item) }));
          if (!first) first = add;
          resultsList.appendChild(h('div', { role: 'listitem', class: 'p5-picker-entry' }, add,
            ctx.exerciseGuideButton ? ctx.exerciseGuideButton(item, 'preview') : null));
          offset++;
        });
        if (offset < found.length) {
          var next = h('button', { type: 'button', class: 'btn-soft', text: 'Mostrar mais', onclick: function () {
            resultsList.removeChild(next);
            more().focus();
          } });
          resultsList.appendChild(next);
        }
        return first;
      }
      function fill() {
        planState.pickerGroup = group.value;
        planState.pickerEquipment = gear.value;
        var filtered = C.filterExercises(options, {
          groups: group.value ? [group.value] : [], equipment: gear.value ? [gear.value] : [],
        });
        found = C.searchExercises(planState.pickerQuery, filtered);
        count.textContent = found.length + (found.length === 1 ? ' exercício' : ' exercícios');
        clear.hidden = !(group.value || gear.value || planState.pickerQuery);
        resultsList.replaceChildren();
        resultsList.scrollTop = 0;
        offset = 0;
        if (found.length) more();
        else resultsList.appendChild(h('p', { class: 'p5-muted', text: 'Nenhum exercício encontrado no catálogo.' }));
      }
      refresh();
      planState.refillPicker = refresh;

      var searchInput = h('input', {
        type: 'search',
        class: 'text-input p5-picker-search',
        placeholder: 'Buscar exercício…',
        'aria-label': 'Buscar exercício no catálogo',
        value: planState.pickerQuery,
        oninput: function () {
          planState.pickerQuery = searchInput.value;
          // Update list in-place so the search input keeps focus while typing
          fill();
        },
      });

      var newExBox = null;
      if (planState.newExOpen) {
        var nameInput = h('input', {
          type: 'text',
          class: 'text-input',
          id: 'p5-new-ex-name',
          placeholder: 'Ex.: Elevação lateral cabo',
          maxlength: '80',
          value: planState.newExName,
          oninput: function () { planState.newExName = nameInput.value; },
        });
        var groupSelect = h('select', {
          class: 'p5-select',
          id: 'p5-new-ex-group',
          'aria-label': 'Grupo muscular do novo exercício',
          onchange: function () { planState.newExGroup = groupSelect.value; },
        }, planState.muscleGroups.map(function (g) {
          var opt = h('option', { value: g, text: g });
          if (g === planState.newExGroup) opt.selected = true;
          return opt;
        }));
        groupSelect.value = planState.newExGroup || (planState.muscleGroups[0] || '');
        newExBox = h('div', { class: 'p5-subpanel' },
          h('label', { class: 'field-label', for: 'p5-new-ex-name', text: 'Nome do exercício' }),
          nameInput,
          h('label', { class: 'field-label mt-8', for: 'p5-new-ex-group', text: 'Grupo muscular' }),
          groupSelect,
          messageEl('newExError', 'p5-error', planState.newExError),
          h('div', { class: 'p5-row-actions mt-8' },
            h('button', {
              type: 'button',
              class: 'btn-primary p5-btn-compact',
              disabled: planState.newExBusy,
              text: planState.newExBusy ? 'Criando…' : 'Criar e adicionar',
              onclick: function () { createCustomExerciseForSession(sIdx); },
            }),
            h('button', {
              type: 'button',
              class: 'btn-text',
              text: 'Cancelar',
              onclick: function () { planState.newExOpen = false; planState.newExError = ''; renderPlanEditor(); },
            })));
      }

      return h('div', { class: 'p5-picker' },
        h('div', { class: 'p5-picker-head' },
          h('strong', { text: 'Adicionar exercício' }),
          h('button', {
            type: 'button',
            class: 'btn-text',
            text: 'Fechar',
            onclick: function () { planState.pickerSessionIdx = -1; planState.newExOpen = false; renderPlanEditor(); },
          })),
        searchInput,
        h('div', { class: 'p5-picker-filters' }, group, gear),
        h('div', { class: 'p5-picker-summary' }, count, clear),
        resultsList,
        !planState.newExOpen ? h('button', {
          type: 'button',
          class: 'btn-soft btn-block mt-8',
          text: '+ Novo exercício',
          onclick: function () {
            planState.newExOpen = true;
            planState.newExError = '';
            if (!planState.newExGroup && planState.muscleGroups.length) {
              planState.newExGroup = planState.muscleGroups[0];
            }
            renderPlanEditor();
          },
        }) : newExBox);
    }

    function renderPlanExerciseRow(sIdx, eIdx, ex, total) {
      var prescription = h('span', { class: 'p5-ex-prescription' });
      function syncPrescription() {
        var reps = ex.repsMin + (ex.repsMax && ex.repsMax !== ex.repsMin ? '–' + ex.repsMax : '');
        var line = ex.setsTarget && ex.repsMin ? ex.setsTarget + ' × ' + reps :
          ex.legacyPrescription ? ex.prescription : 'Ajustar séries e repetições';
        if (ex.rirTarget !== '') line += ' · RIR ' + ex.rirTarget;
        if (ex.restSeconds !== '') line += ' · ' + ex.restSeconds + ' s';
        prescription.textContent = line;
      }
      syncPrescription();
      var groupSelect = h('select', {
        class: 'p5-select',
        'aria-label': 'Grupo muscular de ' + ex.name,
        onchange: function () { ex.muscleGroup = groupSelect.value; markPlanDirty(); },
      }, (planState.muscleGroups.indexOf(ex.muscleGroup) >= 0 || !ex.muscleGroup
        ? planState.muscleGroups
        : [ex.muscleGroup].concat(planState.muscleGroups)
      ).map(function (g) {
        var opt = h('option', { value: g, text: g });
        if (g === ex.muscleGroup) opt.selected = true;
        return opt;
      }));
      groupSelect.value = ex.muscleGroup;

      var setsIn = h('input', {
        type: 'text', inputmode: 'numeric', class: 'text-input p5-num',
        'aria-label': 'Séries de ' + ex.name, placeholder: '3', value: ex.setsTarget,
        oninput: function () { ex.setsTarget = setsIn.value; markPlanDirty(); syncPrescription(); },
      });
      var rminIn = h('input', {
        type: 'text', inputmode: 'numeric', class: 'text-input p5-num',
        'aria-label': 'Reps mínimas de ' + ex.name, placeholder: '8', value: ex.repsMin,
        oninput: function () { ex.repsMin = rminIn.value; markPlanDirty(); syncPrescription(); },
      });
      var rmaxIn = h('input', {
        type: 'text', inputmode: 'numeric', class: 'text-input p5-num',
        'aria-label': 'Reps máximas de ' + ex.name, placeholder: '12', value: ex.repsMax,
        oninput: function () { ex.repsMax = rmaxIn.value; markPlanDirty(); syncPrescription(); },
      });
      var rirIn = h('input', {
        type: 'text', inputmode: 'decimal', class: 'text-input p5-num',
        'aria-label': 'RIR alvo de ' + ex.name, placeholder: 'opc.', value: ex.rirTarget,
        oninput: function () { ex.rirTarget = rirIn.value; markPlanDirty(); syncPrescription(); },
      });
      var restIn = h('input', {
        type: 'text', inputmode: 'numeric', class: 'text-input p5-num',
        'aria-label': 'Descanso em segundos de ' + ex.name, placeholder: '90', value: ex.restSeconds,
        oninput: function () { ex.restSeconds = restIn.value; markPlanDirty(); syncPrescription(); },
      });
      var altIn = h('input', {
        type: 'text', class: 'text-input',
        'aria-label': 'Alternativa de ' + ex.name, placeholder: 'Alternativa (opcional)', maxlength: '80', value: ex.alternative,
        oninput: function () { ex.alternative = altIn.value; markPlanDirty(); },
      });

      var legacyNote = null;
      if (ex.legacyPrescription && ex.prescription) {
        legacyNote = h('p', { class: 'p5-legacy-presc' },
          h('strong', { text: 'Prescrição importada: ' }),
          h('span', { text: ex.prescription }));
      }

      var restChips = h('div', { class: 'p5-rest-presets' }, REST_PRESETS.map(function (sec) {
        return h('button', {
          type: 'button',
          class: 'p5-mini-chip' + (String(sec) === String(ex.restSeconds).trim() ? ' is-active' : ''),
          'aria-pressed': String(String(sec) === String(ex.restSeconds).trim()),
          text: sec + 's',
          onclick: function () {
            ex.restSeconds = String(sec);
            restIn.value = String(sec);
            markPlanDirty();
            syncPrescription();
            Array.prototype.forEach.call(restChips.querySelectorAll('button'), function (btn) {
              btn.classList.toggle('is-active', btn.textContent === sec + 's');
              btn.setAttribute('aria-pressed', String(btn.textContent === sec + 's'));
            });
          },
        });
      }));

      var detail = h('details', { class: 'p5-ex-card' },
        h('summary', { class: 'p5-ex-summary' },
          h('span', {}, h('strong', { class: 'p5-ex-name', text: ex.name }), prescription)),
        h('div', { class: 'p5-ex-head' },
          h('span', { class: 'p5-muted', text: 'Ordem' }),
          h('div', { class: 'p5-order-btns' },
            h('button', {
              type: 'button', class: 'p5-icon-btn', 'aria-label': 'Mover exercício para cima',
              disabled: eIdx === 0, text: '↑',
              onclick: function () { moveExercise(sIdx, eIdx, -1); },
            }),
            h('button', {
              type: 'button', class: 'p5-icon-btn', 'aria-label': 'Mover exercício para baixo',
              disabled: eIdx === total - 1, text: '↓',
              onclick: function () { moveExercise(sIdx, eIdx, 1); },
            }),
            h('button', {
              type: 'button', class: 'p5-icon-btn is-danger', 'aria-label': 'Remover ' + ex.name,
              text: '×',
              onclick: function () { removeExercise(sIdx, eIdx); },
            }))),
        legacyNote,
        h('div', { class: 'p5-ex-group-row' }, groupSelect),
        h('div', { class: 'p5-ex-grid' },
          h('label', { class: 'p5-mini-field' }, h('span', { text: 'Séries' }), setsIn),
          h('label', { class: 'p5-mini-field' }, h('span', { text: 'Reps mín' }), rminIn),
          h('label', { class: 'p5-mini-field' }, h('span', { text: 'Reps máx' }), rmaxIn),
          h('label', { class: 'p5-mini-field' }, h('span', { text: 'RIR' }), rirIn),
          h('label', { class: 'p5-mini-field' }, h('span', { text: 'Desc. (s)' }), restIn)),
        restChips,
        h('div', { class: 'mt-8' }, altIn));
      detail.open = !!ex.expanded;
      detail.addEventListener('toggle', function () { ex.expanded = detail.open; });
      return detail;
    }

    function renderPlanEditor() {
      if (S.screen !== 'plan_editor') return;
      var p6 = typeof ctx.getPhase6 === 'function' ? ctx.getPhase6() : null;
      var tplBtn = (p6 && ctx.hasFeature('planTemplates'))
        ? h('button', {
          type: 'button',
          id: 'btn-plan-templates',
          class: 'btn-soft p5-btn-compact',
          'aria-expanded': String(p6.isTemplatesOpen()),
          disabled: isPlanBusy(),
          text: 'Fichas prontas',
          onclick: function () { if (!isPlanBusy()) p6.toggleTemplatesPanel(); },
        })
        : null;
      var backBtn = h('button', {
        type: 'button', class: 'btn-text p5-back-btn', text: 'Voltar',
        onclick: function () { if (!planState.saving && !planState.catalogReloadBusy) ctx.showForm(); },
      });
      var header = h('div', { class: 'p5-head p5-plan-heading' },
        h('h1', { class: 'view-title', text: planState.firstSession ? 'Criar ficha' : 'Editar ficha' }),
        tplBtn ? h('div', { class: 'p6-head-actions' }, tplBtn, backBtn) : backBtn);

      announce('planError', planState.status === 'error' ? planState.error : '');
      announce('planSaveError', planState.saveError);
      announce('planReload', planState.catalogReloadPending ? planState.catalogReloadError : '');
      if (planState.status === 'loading') {
        els.view.replaceChildren(header, h('section', { class: 'p5-card p5-state', role: 'status', 'aria-busy': 'true' },
          h('p', { class: 'p5-muted', text: 'Carregando sua ficha…' })));
        return;
      }
      if (planState.status === 'error') {
        els.view.replaceChildren(header, h('section', { class: 'p5-card p5-state is-error' },
          h('p', { class: 'p5-error-text', text: planState.error }),
          h('button', { type: 'button', class: 'btn-soft mt-8', text: 'Tentar novamente', onclick: loadPlan })));
        return;
      }

      var planNameIn = h('input', {
        id: 'p5-plan-name',
        type: 'text',
        class: 'text-input',
        maxlength: '80',
        value: planState.name,
        oninput: function () { planState.name = planNameIn.value; markPlanDirty(); },
      });
      var nameCard = h('section', { class: 'p5-card' },
        h('label', { class: 'field-label', for: 'p5-plan-name', text: 'Nome da ficha' }),
        planNameIn);

      var sessionsBox = h('div', { class: 'p5-stack' });
      if (!planState.sessions.length) {
        sessionsBox.appendChild(h('div', { class: 'p5-card p5-empty' },
          h('p', { class: 'p5-muted', text: 'Nenhuma sessão ainda. Toque em "+ Nova sessão" para começar.' })));
      } else {
        planState.sessions.forEach(function (sess, sIdx) {
          var sNameIn = h('input', {
            type: 'text',
            class: 'text-input p5-session-name',
            'aria-label': 'Nome da sessão ' + (sIdx + 1),
            maxlength: '80',
            value: sess.name,
            oninput: function () { sess.name = sNameIn.value; markPlanDirty(); },
          });
          var sessHead = h('div', { class: 'p5-session-head' },
            sNameIn,
            h('div', { class: 'p5-order-btns' },
              h('button', {
                type: 'button', class: 'p5-icon-btn', 'aria-label': 'Mover sessão para cima',
                disabled: sIdx === 0, text: '↑',
                onclick: function () { moveSession(sIdx, -1); },
              }),
              h('button', {
                type: 'button', class: 'p5-icon-btn', 'aria-label': 'Mover sessão para baixo',
                disabled: sIdx === planState.sessions.length - 1, text: '↓',
                onclick: function () { moveSession(sIdx, 1); },
              }),
              h('button', {
                type: 'button', class: 'p5-icon-btn is-danger', 'aria-label': 'Remover sessão ' + sess.name,
                text: '×',
                onclick: function () { removeSession(sIdx); },
              })));

          var exList = h('div', { class: 'p5-ex-list' },
            sess.exercises.length
              ? sess.exercises.map(function (ex, eIdx) { return renderPlanExerciseRow(sIdx, eIdx, ex, sess.exercises.length); })
              : planState.pickerSessionIdx === sIdx ? [] : [h('p', { class: 'p5-muted', text: 'Sem exercícios nesta sessão.' })]);

          var addExArea = planState.pickerSessionIdx === sIdx
            ? renderExercisePicker(sIdx)
            : h('button', {
              type: 'button',
              class: 'btn-soft btn-block mt-8',
              disabled: sess.exercises.length >= 30,
              text: '+ Adicionar exercício',
              onclick: function () { openPlanPicker(sIdx, true); },
            });

          sessionsBox.appendChild(h('section', { class: 'p5-card p5-session-card' }, sessHead, exList, addExArea));
        });
      }

      var addSessBtn = h('button', {
        type: 'button',
        class: 'btn-soft btn-block',
        disabled: planState.sessions.length >= 12 || planState.saving,
        text: '+ Nova sessão',
        onclick: addSession,
      });

      var saveErr = planState.saveError ? h('p', { class: 'p5-error', text: planState.saveError }) : null;

      var reloadBanner = planState.catalogReloadPending
        ? h('section', { class: 'p5-card p5-state is-error' },
          h('p', { class: 'p5-error-text', text: planState.catalogReloadError }),
          h('button', {
            type: 'button',
            id: 'p5-retry-catalog-reload',
            class: 'btn-soft mt-8',
            disabled: planState.catalogReloadBusy || planState.saving,
            text: planState.catalogReloadBusy ? 'Recarregando…' : 'Recarregar catálogo',
            onclick: retryCatalogReload,
          }))
        : null;

      var busy = planState.saving || planState.catalogReloadBusy;
      var templatesPanel = (p6 && p6.isTemplatesOpen()) ? p6.renderTemplatesPanel() : null;
      var templateNotice = messageEl('templateNotice', 'p6-notice', planState.templateNotice);
      var picking = planState.pickerSessionIdx !== -1;
      var starting = planState.firstSession && planState.sessions.length === 1 && !planState.sessions[0].exercises.length;
      // Keep the exercise search above the fold. The name is already filled in.
      if (starting && picking) nameCard.hidden = true;
      var footer = h('div', { class: 'p5-footer-actions p5-plan-actions',
        hidden: !!templatesPanel || picking || starting || planState.catalogReloadPending },
        saveErr,
        h('button', {
          type: 'button',
          class: 'btn-primary',
          id: 'p5-save-plan',
          disabled: busy,
          text: planState.saving ? 'Salvando…' : (planState.catalogReloadBusy ? 'Atualizando…' : 'Salvar ficha'),
          onclick: savePlan,
        }));

      els.view.replaceChildren.apply(els.view, [header, templatesPanel, templateNotice, nameCard, sessionsBox, addSessBtn, reloadBanner, footer].filter(Boolean));
    }

    // =========================================================================
    // 2. PROGRESS & QUICK CHECK-IN (S.screen === 'progress')
    // =========================================================================

    function openProgressScreen() {
      if (!ctx.hasFeature('progress') || !ctx.getAccount()) return;
      enterScreen('progress');
      // Only navigation may reuse a read. A confirmed write invalidates it.
      if (pendingProgress && isCurrentSession(pendingProgress.gen, pendingProgress.owner) &&
          pendingProgress.weeks === progressState.weeks && currentProgressSource(pendingProgress)) {
        renderProgress();
        return;
      }
      loadProgress(progressState.weeks || 12);
    }

    function currentProgressSource(request) {
      return request.catalog === S.catalog && request.today === S.today &&
        request.water === (S.catalog && S.catalog.day && S.catalog.day.water);
    }

    // A confirmed write can precede the catalog refresh. Keep the period and check-in draft.
    function invalidateProgress() {
      pendingProgress = null;
      progressState.data = null;
      progressState.status = 'idle';
      progressState.error = '';
      if (S.screen === 'progress' && ctx.hasFeature('progress')) loadProgress(progressState.weeks);
    }

    function loadProgress(weeks) {
      var owner = ctx.getAccount();
      if (!owner) return;
      var gen = currentGen();
      var w = Number(weeks) || 12;
      progressState.weeks = w;
      var request = { owner: owner, gen: gen, weeks: w, catalog: S.catalog, today: S.today,
        water: S.catalog && S.catalog.day && S.catalog.day.water };
      pendingProgress = request;
      progressState.status = 'loading';
      progressState.error = '';
      renderProgress();
      function currentRead() {
        return pendingProgress === request && currentProgressSource(request);
      }
      apiRequest('progress?weeks=' + encodeURIComponent(String(w)), 'GET', undefined, owner, gen, currentRead).then(function (res) {
        if (pendingProgress !== request) return;
        pendingProgress = null;
        if (res.handledAuth || !isCurrentSession(gen, owner)) return;
        if (res.stale || !currentProgressSource(request)) {
          if (S.screen === 'progress') loadProgress(w);
          return;
        }
        if (!res.ok) {
          progressState.status = 'error';
          progressState.error = formatApiError(res.err, 'Não foi possível carregar seu progresso agora.');
          if (S.screen === 'progress') renderProgress();
          return;
        }
        progressState.data = res.data || null;
        progressState.status = 'ready';
        if (S.screen === 'progress') renderProgress();
      });
    }

    function parseCheckinMetric(raw, min, max, invalidLabel, unit) {
      var trimmed = raw === null || raw === undefined ? '' : String(raw).trim();
      if (!trimmed) return { empty: true, value: null, error: '' };
      var parsed = C.parseDecimal(trimmed);
      if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
        return {
          empty: false,
          value: null,
          error: invalidLabel + '. Informe um valor entre ' + min + ' e ' + max + ' ' + unit + '.',
        };
      }
      return { empty: false, value: parsed, error: '' };
    }

    function submitCheckin() {
      if (progressState.checkinBusy || !ctx.hasFeature('checkins')) return;
      var owner = ctx.getAccount();
      if (!owner) return;
      var gen = currentGen();
      var weightRes = parseCheckinMetric(progressState.checkinWeight, CHECKIN_WEIGHT_MIN, CHECKIN_WEIGHT_MAX, 'Peso inválido', 'kg');
      var waistRes = parseCheckinMetric(progressState.checkinWaist, CHECKIN_WAIST_MIN, CHECKIN_WAIST_MAX, 'Cintura inválida', 'cm');
      if (weightRes.error) {
        forget('checkinError');
        progressState.checkinError = weightRes.error;
        progressState.checkinNotice = '';
        renderProgress();
        return;
      }
      if (waistRes.error) {
        forget('checkinError');
        progressState.checkinError = waistRes.error;
        progressState.checkinNotice = '';
        renderProgress();
        return;
      }
      if (weightRes.empty && waistRes.empty) {
        forget('checkinError');
        progressState.checkinError = 'Informe ao menos o peso ou a cintura.';
        progressState.checkinNotice = '';
        renderProgress();
        return;
      }
      if (!progressState.checkinSubmitId) {
        progressState.checkinSubmitId = C.newSubmissionId();
      }
      var body = { id: progressState.checkinSubmitId };
      if (!weightRes.empty) body.weightKg = weightRes.value;
      if (!waistRes.empty) body.waistCm = waistRes.value;

      progressState.checkinBusy = true;
      progressState.checkinError = '';
      progressState.checkinNotice = '';
      renderProgress();

      apiRequest('checkins', 'POST', JSON.stringify(body), owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || !isCurrentSession(gen, owner)) return;
        progressState.checkinBusy = false;
        if (!res.ok || !res.data || res.data.status !== 'saved') {
          if (res.err && res.err.status === 409 && res.err.code === 'submission_conflict') {
            progressState.checkinSubmitId = '';
          }
          forget('checkinError');
          progressState.checkinError = formatApiError(res.err, 'Não foi possível confirmar o check-in. Tente novamente com as mesmas medidas.');
          if (S.screen === 'progress') renderProgress();
          return;
        }
        progressState.checkinSubmitId = '';
        progressState.checkinWeight = '';
        progressState.checkinWaist = '';
        forget('checkinNotice');
        var saved = res.data.checkin || {};
        var measures = [];
        if (!weightRes.empty && Number.isFinite(saved.weightKg)) measures.push(fmtNum(saved.weightKg) + ' kg');
        if (!waistRes.empty && Number.isFinite(saved.waistCm)) measures.push(fmtNum(saved.waistCm) + ' cm');
        progressState.checkinNotice = 'Check-in registrado' + (validDay(saved.date) ? ' em ' + shortIsoDate(saved.date) : '') +
          (measures.length ? ' · ' + measures.join(' · ') : '') + '.';
        if (root.ShapeProgressPhotos) root.ShapeProgressPhotos.invalidate();
        if (root.ShapeMotion && typeof root.ShapeMotion.toast === 'function') {
          root.ShapeMotion.toast('Check-in registrado!');
        }
        invalidateProgress();
      });
    }

    function buildLineChartCard(opts) {
      var points = opts.points || [];
      var title = opts.title;
      var unit = opts.unit;
      var emptyText = opts.emptyText;
      var digits = typeof opts.digits === 'number' ? opts.digits : 1;
      if (opts.reference && points.some(function (p) { return Number(p.value.toFixed(1)) !== p.value; })) digits = 2;

      if (points.length < 2) {
        var latestOne = points.length === 1
          ? h('p', { class: 'p5-chart-single', text: (opts.reference ? 'Referência · ' : 'Último registro: ') +
            fmtNum(points[0].value, digits) + ' ' + unit + ' (' + shortIsoDate(points[0].date) + ')' })
          : null;
        return h('section', { class: 'p5-card p5-flat-section' },
          h('h2', { class: 'p5-section-title', text: title }),
          latestOne,
          h('p', { class: 'p5-muted', text: latestOne && opts.reference ? 'A próxima medida em outro dia inicia a curva.' : emptyText }));
      }

      var vals = points.map(function (p) { return p.value; });
      var minV = Math.min.apply(null, vals);
      var maxV = Math.max.apply(null, vals);
      var span = maxV - minV;
      if (span < 0.0001) { minV -= 1; maxV += 1; span = 2; }

      var W = 320, H = 130, padL = 16, padR = 16, padT = 16, padB = 26;
      var innerW = W - padL - padR;
      var innerH = H - padT - padB;

      var coords = points.map(function (p, i) {
        var x = padL + (points.length === 1 ? innerW / 2 : (i / (points.length - 1)) * innerW);
        var y = padT + (1 - (p.value - minV) / span) * innerH;
        return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, date: p.date, value: p.value };
      });

      var first = points[0];
      var last = points[points.length - 1];
      var delta = Number((last.value - first.value).toFixed(digits));
      var deltaText = (delta > 0 ? '+' : '') + fmtNum(delta, digits) + ' ' + unit;

      var svg = svgEl('svg', {
        class: 'p5-chart-svg',
        viewBox: '0 0 ' + W + ' ' + H,
        role: 'img',
        'aria-label': title + ': atual ' + fmtNum(last.value, digits) + ' ' + unit + ', variação ' + deltaText,
      });

      // Baseline grid
      svg.appendChild(svgEl('line', {
        x1: padL, y1: padT + innerH, x2: W - padR, y2: padT + innerH,
        class: 'p5-chart-axis',
      }));

      // Polyline
      var polyPoints = coords.map(function (c) { return c.x + ',' + c.y; }).join(' ');
      svg.appendChild(svgEl('polyline', {
        points: polyPoints,
        fill: 'none',
        class: 'p5-chart-line',
      }));

      // Dots
      coords.forEach(function (c) {
        var dot = svgEl('circle', { cx: c.x, cy: c.y, r: 3.5, class: 'p5-chart-dot' });
        var t = svgEl('title');
        t.textContent = shortIsoDate(c.date) + ': ' + fmtNum(c.value, digits) + ' ' + unit;
        dot.appendChild(t);
        svg.appendChild(dot);
      });

      // Start & end labels
      var startTxt = svgEl('text', { x: padL, y: H - 6, class: 'p5-chart-label', 'text-anchor': 'start' });
      startTxt.textContent = shortIsoDate(first.date);
      svg.appendChild(startTxt);

      var endTxt = svgEl('text', { x: W - padR, y: H - 6, class: 'p5-chart-label', 'text-anchor': 'end' });
      endTxt.textContent = shortIsoDate(last.date);
      svg.appendChild(endTxt);

      return h('section', { class: 'p5-card p5-flat-section' },
        h('div', { class: 'p5-chart-head' },
          h('h2', { class: 'p5-section-title', text: title }),
          h('div', { class: 'p5-chart-stats' },
            h('strong', { class: 'p5-chart-current', text: fmtNum(last.value, digits) + ' ' + unit }),
            h('span', { class: 'p5-chart-delta', text: 'Δ ' + deltaText }))),
        svg);
    }

    function openProgressShareCard(data, triggerEl) {
      if (typeof ctx.openShareCard !== 'function' || !root.ShapeShareCard) return;
      var safeData = data && typeof data === 'object' ? data : {};
      var model = root.ShapeShareCard.buildStreakCardModel({
        source: 'progress',
        weeks: progressState.weeks,
        streak: safeData.streak,
        heatmap: safeData.heatmap,
        weeklyConsistency: safeData.weeklyConsistency,
        prs: safeData.prs,
        handle: ctx.getAccount(),
        displayName: typeof ctx.getDisplayName === 'function' ? ctx.getDisplayName() : '',
        date: validDay(safeData.today) ? safeData.today : (S.catalog && S.catalog.today) || '',
      });
      ctx.openShareCard(model, triggerEl);
    }

    // Private photos (PWA session + server flag). The card node and its cache live in the module,
    // so the replaceChildren re-renders below do not download anything again.
    function photosCard() {
      var photos = root.ShapeProgressPhotos;
      if (!photos) return null;
      if (!ctx.hasFeature('progressPhotos')) {
        photos.leave();
        return null;
      }
      return photos.card({
        env: root,
        h: h,
        announce: ctx.announce,
        forgetAnnouncement: ctx.forgetAnnouncement,
        getAccount: ctx.getAccount,
        getSessionGen: currentGen,
        getToday: function () {
          return (progressState.data && progressState.data.today) || (S.catalog && S.catalog.today) || S.today || '';
        },
        request: function (path, method, owner) {
          return ctx.standaloneRequest(path, method, undefined, owner);
        },
        handleAuthError: function (err) {
          return handleAuthOrAccountError(err, ctx.getAccount(), currentGen());
        },
        openSheet: ctx.openSheet,
        closeSheet: ctx.closeSheet,
      });
    }

    function validDay(iso) {
      return typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(iso) &&
        Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().slice(0, 10) === iso;
    }

    function countKnown(n) {
      return Number.isSafeInteger(n) && n >= 0;
    }

    function workoutCount(n) {
      return countKnown(n) ? n + (n === 1 ? ' treino' : ' treinos') : 'Sem dados';
    }

    // get_progress returns ISO weeks (Monday through Sunday), including today.
    // Use the account's calendar date, never the device clock or the array position.
    function progressWeeks(data) {
      var today = validDay(data.today) ? Date.parse(data.today) : NaN;
      var monday = today - ((new Date(today).getUTCDay() + 6) % 7) * 86400000;
      var weekMs = 7 * 86400000;
      var byStart = new Map();
      var rows = Array.isArray(data.weeklyConsistency) ? data.weeklyConsistency : [];
      rows.forEach(function (row) {
        if (!row || !validDay(row.weekStart)) return;
        var start = Date.parse(row.weekStart);
        if (new Date(start).getUTCDay() !== 1 || start > monday) return;
        // Conflicting duplicates cannot establish a total.
        byStart.set(start, byStart.has(start) ? { weekStart: row.weekStart } : row);
      });
      var starts = Array.from(byStart.keys()).sort(function (a, b) { return a - b; });
      // The API pads the range with zeroes, even before an account existed.
      // Without a first-activity date, start the comparison at the first
      // observed week. Keep real zeroes *after* that baseline, including gaps.
      var observed = starts.find(function (start) {
        var row = byStart.get(start);
        return (countKnown(row.workouts) && row.workouts > 0) ||
          (countKnown(row.activeDays) && row.activeDays > 0) ||
          [row.kcalAvg, row.proteinAvg, row.waterAvgL].some(function (v) { return Number.isFinite(v) && v > 0; });
      });
      var baseline = observed === undefined ? monday : observed;
      // Keep gaps in the plot so that separated weeks never look consecutive.
      var closed = [];
      var first = Math.max(baseline, monday - (progressState.weeks - 1) * weekMs);
      for (var cursor = first; cursor < monday; cursor += weekMs) {
        closed.push(byStart.get(cursor) || {});
      }
      return {
        all: starts.filter(function (start) { return !Number.isFinite(first) || start >= first; })
          .map(function (start) { return byStart.get(start); }),
        closed: closed,
        dated: Number.isFinite(today),
        current: byStart.get(monday),
        last: first <= monday - weekMs ? byStart.get(monday - weekMs) : null,
        previous: first <= monday - 2 * weekMs ? byStart.get(monday - 2 * weekMs) : null,
        firstWeek: baseline === monday,
      };
    }

    function weeklyChange(weeks) {
      if (!weeks.dated && weeks.all.length) return 'Falta a data de referência para comparar as semanas.';
      if (weeks.firstWeek && weeks.current && countKnown(weeks.current.workouts)) {
        return weeks.current.workouts > 0
          ? 'Esta semana é sua referência. Ainda não há duas semanas completas para comparar.'
          : 'Com o primeiro treino, você começa a acompanhar sua semana.';
      }
      var last = weeks.last;
      var prev = weeks.previous;
      if (!last || !countKnown(last.workouts)) {
        return weeks.all.length ? 'Sem dados da última semana completa.' : 'Ainda sem dados semanais.';
      }
      var date = shortIsoDate(last.weekStart);
      if (!prev || !countKnown(prev.workouts)) {
        return 'Semana de ' + date + ' · ' + workoutCount(last.workouts) + '. Sem dados da semana anterior.';
      }
      var diff = last.workouts - prev.workouts;
      if (!diff) return workoutCount(last.workouts) + ' em cada uma das duas últimas semanas completas.';
      return workoutCount(Math.abs(diff)) + (diff > 0 ? ' a mais' : ' a menos') +
        ' na semana de ' + date + ' do que na de ' + shortIsoDate(prev.weekStart) + '.';
    }

    function weeklyInsight(weeks) {
      // Walk back from the last complete week. Never bridge a gap or a duplicate.
      var counts = [];
      var total = 0;
      for (var i = weeks.closed.length - 1; i >= 0 && counts.length < 4; i--) {
        var count = weeks.closed[i].workouts;
        if (!countKnown(count)) break;
        counts.push(count);
        total += count;
      }
      if (counts.length < 3 || !countKnown(total)) return null;

      var active = counts.filter(function (n) { return n > 0; }).length;
      var period = ' nas últimas ' + counts.length + ' semanas completas';
      var title = (total ? workoutCount(total) : 'Nenhum treino registrado') + period;
      var tip;
      if (!active) {
        tip = 'Se quiser, escolha um horário que caiba na sua semana.';
      } else if (active < counts.length) {
        tip = 'Houve registro de treino em ' + active + ' das ' + counts.length +
          ' semanas. Se quiser, deixe um horário alternativo na agenda.';
      } else if (counts.every(function (n) { return n === counts[0]; })) {
        tip = workoutCount(counts[0]) + ' por semana. Se quiser, reserve horários fixos na agenda.';
      } else {
        tip = 'Houve treino em todas elas. Se quiser, escolha os horários no início de cada semana.';
      }
      return h('div', { class: 'p5-week-insight' },
        h('strong', { text: title }),
        h('p', { text: tip }));
    }

    function weeklyFigure(weeks) {
      var rows = weeks.closed;
      var max = 0;
      var hasCounts = false;
      var labels = rows.map(function (row) {
        if (countKnown(row.workouts)) {
          hasCounts = true;
          max = Math.max(max, row.workouts);
        }
        return row.weekStart ? shortIsoDate(row.weekStart) + ' · ' + workoutCount(row.workouts) : 'Semana sem dados';
      });
      if (!hasCounts) return null;
      var columns = rows.map(function (row, i) {
        var known = countKnown(row.workouts);
        var bar = h('i', { class: 'p5-progress-bar' });
        bar.style.height = (known && max ? 96 * row.workouts / max : 0) + 'px';
        var dated = rows.length <= 4 || i === 0 || i === Math.floor(rows.length / 2) || i === rows.length - 1;
        return h('span', {
          class: 'p5-progress-column' + (known && row === weeks.last ? ' is-latest' : ''),
          title: labels[i],
        },
        h('b', { text: known ? String(row.workouts) : '—' }),
        bar,
        h('small', { text: dated && row.weekStart ? shortIsoDate(row.weekStart) : '\u00a0' }));
      });
      return h('figure', { class: 'p5-progress-figure' },
        h('div', { class: 'p5-progress-bars', role: 'img', 'aria-label': 'Treinos por semana completa. ' + labels.join('. ') }, columns),
        h('figcaption', { class: 'p5-muted', text: 'Semanas completas · início na segunda-feira' +
          (rows.some(function (row) { return !countKnown(row.workouts); }) ? ' · — sem dados' : '') }));
    }

    function progressFocus(weeks, today) {
      var current = weeks.current;
      var summary = null;
      if (current) {
        var goal = current.strengthTarget;
        var count = countKnown(current.workouts) && countKnown(goal) && goal > 0
          ? current.workouts + ' de ' + workoutCount(goal) : workoutCount(current.workouts);
        var period = current.weekStart === today ? shortIsoDate(today) : shortIsoDate(current.weekStart) + ' a ' + shortIsoDate(today);
        summary = h('p', { id: 'progress-week', class: 'progress-week', text: 'Semana em curso · ' + period + ' · ' + count });
      }
      return h('section', { class: 'p5-progress-focus', 'aria-labelledby': 'p5-progress-question' },
        h('h2', { class: 'p5-progress-question', id: 'p5-progress-question', text: 'Quantos treinos por semana?' }),
        h('p', { class: 'p5-progress-change', text: weeklyChange(weeks) }),
        weeklyFigure(weeks), summary, weeklyInsight(weeks));
    }

    function weeklyDetails(weeks, heatmap) {
      if (!weeks.all.length) return null;
      return h('details', { class: 'p5-flat-section p5-week-details' },
        h('summary', { class: 'p5-section-title', text: 'Constância semanal' }),
        h('p', { class: 'p5-muted', text: 'Médias dos dias com registro. O traço indica que não foi possível confirmar a média. Sem treino registrado, a contagem é zero.' }),
        h('ul', { class: 'p5-weekly-list' }, weeks.all.slice().reverse().map(function (wk) {
          var goal = countKnown(wk.strengthTarget) && wk.strengthTarget > 0 && countKnown(wk.workouts);
          var bar = null;
          if (goal) {
            var fill = h('span', { class: 'p5-week-bar-fill' });
            fill.style.width = Math.min(100, 100 * wk.workouts / wk.strengthTarget) + '%';
            bar = h('div', { class: 'p5-week-bar', 'aria-hidden': 'true' }, fill);
          }
          // The API also sends zero averages for empty denominators. Food metrics
          // share a denominator, water has its own and activeDays includes workouts.
          var start = Date.parse(wk.weekStart);
          var days = heatmap.filter(function (cell) {
            var elapsed = Date.parse(cell.date) - start;
            return elapsed >= 0 && elapsed < 7 * 86400000;
          });
          var meals = (Number.isFinite(wk.kcalAvg) && wk.kcalAvg > 0) || (Number.isFinite(wk.proteinAvg) && wk.proteinAvg > 0) ||
            (wk.workouts === 0 && days.some(function (cell) { return cell.level === 2; }));
          var water = days.some(function (cell) { return cell.level === 1; });
          function metric(value, unit, recorded) {
            var known = Number.isFinite(value) && (value > 0 || (value === 0 && recorded));
            return h('span', { text: (known ? fmtNum(value) : '—') + ' ' + unit });
          }
          return h('li', { class: 'p5-week-item' },
            h('div', { class: 'p5-week-top' },
              h('strong', { text: (wk === weeks.current ? 'Em curso · ' : 'Sem. ') + shortIsoDate(wk.weekStart) }),
              h('span', { class: 'p5-week-workouts', text: goal ? wk.workouts + '/' + workoutCount(wk.strengthTarget) : workoutCount(wk.workouts) })),
            bar,
            h('div', { class: 'p5-week-metrics' },
              metric(wk.kcalAvg, 'kcal/d', meals),
              metric(wk.proteinAvg, 'g de proteína/d', meals),
              metric(wk.waterAvgL, 'L de água/d', water)));
        })));
    }

    function measurePoints(series, key) {
      return (Array.isArray(series) ? series : []).filter(function (point) {
        return point && validDay(point.date) && Number.isFinite(point[key]) && point[key] > 0;
      }).map(function (point) { return { date: point.date, value: point[key] }; });
    }

    function renderProgress() {
      if (S.screen !== 'progress') return;
      var canShareCard = progressState.status === 'ready'
        && typeof ctx.openShareCard === 'function'
        && !!root.ShapeShareCard;
      var shareBtn = canShareCard
        ? h('button', {
          type: 'button',
          id: 'p5-share-progress-card',
          class: 'btn-text sc-entry-btn',
          'aria-label': 'Compartilhar card de progresso',
          text: 'Card',
          onclick: function (ev) { openProgressShareCard(progressState.data, ev && ev.currentTarget); },
        })
        : null;
      var showBack = !els.tabBar || els.tabBar.hidden;
      var header = h('div', { class: 'p5-head view-head-compact' },
        h('h1', { class: 'view-title', text: 'Progresso' }),
        h('div', { class: 'p5-head-actions' },
          shareBtn,
          showBack ? h('button', {
            type: 'button', class: 'btn-text p5-back-btn', text: 'Voltar',
            onclick: function () { ctx.showForm(); },
          }) : null));

      var periodBar = h('div', { class: 'p5-period-row', role: 'group', 'aria-label': 'Período do progresso' },
        PERIOD_OPTIONS.map(function (opt) {
          return h('button', {
            type: 'button',
            class: 'chip p5-period-chip',
            'aria-pressed': String(progressState.weeks === opt.weeks),
            text: opt.label,
            onclick: function () {
              if (progressState.weeks !== opt.weeks) loadProgress(opt.weeks);
            },
          });
        }));

      function showProgress(content) {
        var focused = document.activeElement;
        var periodFocused = focused && focused.classList && focused.classList.contains('p5-period-chip');
        els.view.replaceChildren.apply(els.view, [header, periodBar].concat(content).filter(Boolean));
        if (periodFocused) {
          var selected = periodBar.querySelector('[aria-pressed="true"]');
          if (selected && selected.focus) selected.focus();
        }
      }

      // Quick Check-in card
      var checkinCard = null;
      if (ctx.hasFeature('checkins')) {
        var wIn = h('input', {
          id: 'checkin-weight',
          type: 'text',
          inputmode: 'decimal',
          class: 'text-input',
          placeholder: 'Ex.: 74,5',
          value: progressState.checkinWeight,
          disabled: progressState.checkinBusy,
          oninput: function () {
            progressState.checkinWeight = wIn.value;
            progressState.checkinSubmitId = '';
            progressState.checkinError = '';
          },
        });
        var waistIn = h('input', {
          id: 'checkin-waist',
          type: 'text',
          inputmode: 'decimal',
          class: 'text-input',
          placeholder: 'opcional',
          value: progressState.checkinWaist,
          disabled: progressState.checkinBusy,
          oninput: function () {
            progressState.checkinWaist = waistIn.value;
            progressState.checkinSubmitId = '';
            progressState.checkinError = '';
          },
        });
        checkinCard = h('section', { class: 'p5-card p5-flat-section p5-checkin-card' },
          h('h2', { class: 'p5-section-title', text: 'Check-in rápido' }),
          h('div', { class: 'p5-checkin-grid' },
            h('label', { class: 'p5-mini-field', for: 'checkin-weight' }, h('span', { text: 'Peso (kg)' }), wIn),
            h('label', { class: 'p5-mini-field', for: 'checkin-waist' }, h('span', { text: 'Cintura (cm)' }), waistIn),
            h('button', {
              type: 'button',
              id: 'btn-checkin-submit',
              class: 'btn-soft p5-btn-compact p5-checkin-btn',
              disabled: progressState.checkinBusy,
              text: progressState.checkinBusy ? 'Salvando…' : 'Registrar',
              onclick: submitCheckin,
            })),
          messageEl('checkinError', 'p5-error mt-8', progressState.checkinError),
          messageEl('checkinNotice', 'p5-notice mt-8', progressState.checkinNotice));
      }

      announce('progressError', progressState.status === 'error' ? progressState.error : '');
      if (progressState.status === 'loading') {
        showProgress([
          h('section', { class: 'p5-card p5-state', role: 'status', 'aria-busy': 'true' },
            h('p', { class: 'p5-muted', text: 'Carregando dados de progresso…' })),
          checkinCard,
        ]);
        return;
      }

      if (progressState.status === 'error') {
        showProgress([
          h('section', { class: 'p5-card p5-state is-error' },
            h('p', { class: 'p5-error-text', text: progressState.error }),
            h('button', {
              type: 'button', class: 'btn-soft mt-8', text: 'Tentar novamente',
              onclick: function () { loadProgress(progressState.weeks); },
            })),
          checkinCard, photosCard(),
        ]);
        return;
      }

      var data = progressState.data || {};
      var weeks = progressWeeks(data);
      var streak = data.streak || {};
      function streakValue(days) {
        return countKnown(days) ? days + (days === 1 ? ' dia' : ' dias') : 'Sem dados';
      }
      var streakSection = h('section', { class: 'p5-streak-grid', 'aria-label': 'Sequência de constância' },
        h('div', { class: 'p5-kpi' },
          h('span', { class: 'p5-kpi-label', text: 'Sequência atual' }),
          h('strong', { class: 'p5-kpi-value', text: streakValue(streak.currentDays) })),
        h('div', { class: 'p5-kpi' },
          h('span', { class: 'p5-kpi-label', text: 'Melhor sequência' }),
          h('strong', { class: 'p5-kpi-value', text: streakValue(streak.bestDays) })),
        typeof streak.activeToday === 'boolean' ? h('div', {
          class: 'p5-streak-badge' + (streak.activeToday ? ' is-active' : ''), role: 'status',
          text: streak.activeToday ? 'Hoje ativo' : 'Falta registrar hoje',
        }) : null);

      var heatmapItems = (Array.isArray(data.heatmap) ? data.heatmap : []).filter(function (cell) {
        return cell && validDay(cell.date);
      });
      var hmGrid = h('div', { class: 'p5-heatmap', role: 'list', 'aria-label': 'Mapa de constância' },
        heatmapItems.map(function (cell) {
          var known = countKnown(cell.level) && cell.level < HEATMAP_LEVEL_LABELS.length;
          var label = shortIsoDate(cell.date) + ' · ' + (known ? HEATMAP_LEVEL_LABELS[cell.level] : 'Sem dados');
          return h('span', {
            class: 'p5-hm-cell' + (known ? ' lv-' + cell.level : ' is-missing'),
            title: label,
            'aria-label': label,
            role: 'listitem',
            text: known ? '' : '–',
          });
        }));
      var heatmapCard = h('section', { class: 'p5-card p5-flat-section' },
        h('h2', { class: 'p5-section-title', text: 'Dias com registros' }),
        heatmapItems.length ? hmGrid : h('p', { class: 'p5-muted', text: 'Sem dados diários no período.' }));

      var weightChart = buildLineChartCard({
        title: 'Evolução de peso',
        unit: 'kg',
        points: measurePoints(data.weightSeries, 'weightKg'),
        reference: true,
        emptyText: 'Registre pelo menos 2 pesos em dias diferentes para ver a curva.',
      });
      var waistPoints = measurePoints(data.measuresSeries, 'waistCm');
      var waistChart = waistPoints.length ? buildLineChartCard({
        title: 'Evolução de cintura',
        unit: 'cm',
        points: waistPoints,
        reference: true,
      }) : null;

      // PRs
      var records = (Array.isArray(data.prs) ? data.prs : [])
        .filter(function (pr) { return pr && pr.exercise; })
        .map(listedPr);
      var prsCard = buildPrCard(records, data.today || (S.catalog && S.catalog.today) || '');

      prsCard.el.setAttribute('id', 'progress-records');
      prsCard.el.setAttribute('tabindex', '-1');
      showProgress([
        progressFocus(weeks, data.today), streakSection, checkinCard,
        heatmapCard, weeklyDetails(weeks, heatmapItems),
        h('h2', { class: 'section-title', text: 'Medidas e recordes' }),
        h('p', { class: 'p5-muted', text: 'Todo o histórico disponível, independentemente do período acima.' }),
        weightChart, waistChart, prsCard.el, photosCard(),
      ]);
      prsCard.align(); // needs layout, so only once the chips are on screen
    }

    // -------------------------------------------------------------------------
    // Personal records: filter by muscle, search, newest first, tap for evolution
    // -------------------------------------------------------------------------
    function isRecentPr(date, today) {
      var age = (Date.parse(today) - Date.parse(date)) / 86400000;
      return age >= 0 && age <= PR_RECENT_DAYS;
    }

    /** A bodyweight record has no load, so "0 kg" and "e1RM 0" would only be noise. */
    function prSetText(pr) {
      var reps = countKnown(pr.bestReps);
      if (pr.assisted && !reps) return 'Ver histórico';
      if (!Number.isFinite(pr.bestKg) || pr.bestKg === 0) {
        return reps ? pr.bestReps + (pr.bestReps === 1 ? ' rep' : ' reps') : 'Sem dados';
      }
      return fmtNum(pr.bestKg) + ' kg' + (reps ? ' × ' + pr.bestReps : '');
    }

    function prDetailText(pr) {
      if (pr.assisted && !pr.date) return 'Com assistência';
      var e1rm = pr.bestKg > 0 && Number.isFinite(pr.bestE1rm) ? 'e1RM ' + fmtNum(pr.bestE1rm, 1) + ' kg · ' : '';
      return e1rm + (validDay(pr.date) ? shortIsoDate(pr.date) : 'Sem data');
    }

    /** One real set of `pr.records` (load, reps and day), or null; `loaded` refuses a 0 kg set. */
    function recordSet(rec, loaded) {
      if (!rec || typeof rec !== 'object' || !validDay(rec.date) || !countKnown(rec.reps) ||
        rec.reps < C.LIMITS.REPS_MIN || rec.reps > C.LIMITS.REPS_MAX || !Number.isFinite(rec.kg) ||
        rec.kg < C.LIMITS.KG_MIN || rec.kg > C.LIMITS.KG_MAX || (loaded && rec.kg === 0)) return null;
      return rec;
    }

    /** Records span the whole history, so a day from another year shows its year. */
    function recordTail(rec, today) {
      var year = rec.date.slice(0, 4);
      var imported = Object.prototype.hasOwnProperty.call(PR_SOURCE_LABELS, rec.source);
      return ' · ' + shortIsoDate(rec.date) + (validDay(today) && year !== today.slice(0, 4) ? '/' + year : '') +
        (imported ? ' · ' + PR_SOURCE_LABELS[rec.source] : '');
    }

    /**
     * [label, text] of each record sent by a newer API, every one from a single set; null for an
     * older API. A loadless exercise only has the reps record: no "0 kg" load and no e1RM.
     */
    function prRecordRows(pr, today) {
      var all = pr.records;
      if (!all || typeof all !== 'object' || Array.isArray(all)) return null;
      var rows = [];
      var top = recordSet(all.e1rm, true);
      if (top && Number.isFinite(top.e1rm) && top.e1rm > 0) {
        rows.push(['Força estimada (e1RM)',
          fmtNum(top.e1rm, 1) + ' kg · ' + fmtNum(top.kg) + ' kg × ' + top.reps + recordTail(top, today)]);
      }
      var load = recordSet(all.load, true);
      if (load) rows.push(['Maior carga', fmtNum(load.kg) + ' kg × ' + load.reps + recordTail(load, today)]);
      var most = recordSet(all.reps, false);
      if (most) {
        rows.push(['Mais repetições', most.reps + (most.reps === 1 ? ' rep' : ' reps') +
          (most.kg > 0 ? ' com ' + fmtNum(most.kg) + (pr.assisted ? ' kg de assistência' : ' kg') : '') +
          recordTail(most, today)]);
      }
      return rows.length ? rows : null;
    }

    // The legacy best set is ranked by e1RM, so even its reps/date are not a reps record.
    function assistedPr(pr) {
      var most = recordSet(pr.records && pr.records.reps, false);
      return Object.assign({}, pr, { assisted: true, bestKg: null, bestE1rm: null,
        bestReps: most && most.reps, date: most && most.date, records: { reps: most } });
    }

    /**
     * A loadless exercise has no e1RM to rank by, and the older fields hold its latest session:
     * its row shows the most reps of the whole history, on the day they were done.
     */
    function listedPr(pr) {
      if (pr.assisted || C.assistedMovement(pr.exercise)) return assistedPr(pr);
      var all = pr.records;
      if (!all || typeof all !== 'object' || pr.bestKg > 0 || all.e1rm || all.load) return pr;
      var most = recordSet(all.reps, false);
      if (!most || most.kg > 0) return pr;
      var out = {};
      Object.keys(pr).forEach(function (key) { out[key] = pr[key]; });
      out.bestReps = most.reps;
      out.date = most.date;
      return out;
    }

    function prRow(pr, today) {
      var btn = h('button', {
        type: 'button',
        class: 'p5-pr-btn',
        'aria-haspopup': 'dialog',
        onclick: function () {
          // iOS does not focus a tapped button; the sheet returns focus to whatever has it now.
          if (btn.focus) btn.focus();
          openPrEvolution(pr, today);
        },
      },
      h('span', { class: 'p5-pr-main' },
        h('span', { class: 'p5-pr-title' },
          h('strong', { class: 'p5-pr-name', text: pr.exercise }),
          isRecentPr(pr.date, today) ? h('span', { class: 'p5-pr-recent', text: 'Recente' }) : null),
        pr.muscleGroup ? h('span', { class: 'p5-pr-group', text: pr.muscleGroup }) : null),
      h('span', { class: 'p5-pr-stats' },
        h('strong', { text: prSetText(pr) }),
        h('span', { class: 'p5-pr-meta', text: prDetailText(pr) })),
      h('span', { class: 'p5-pr-chevron', 'aria-hidden': 'true', text: '›' }));
      return h('li', {}, btn);
    }

    /** Filters redraw only the list, so the page does not jump and the keyboard stays up. */
    function buildPrCard(all, today) {
      var title = h('h2', { class: 'p5-section-title', text: 'Recordes pessoais (PRs)' });
      if (!all.length) {
        return {
          el: h('section', { class: 'p5-card p5-flat-section' }, title,
            h('p', { class: 'p5-muted', text: 'Registre seus treinos para acompanhar seus recordes por exercício.' })),
          align: function () {},
        };
      }
      var sorted = all.slice().sort(function (a, b) {
        return String(b.date || '').localeCompare(String(a.date || '')) || Number(b.bestE1rm) - Number(a.bestE1rm);
      });
      var groups = [];
      sorted.forEach(function (pr) {
        if (pr.muscleGroup && groups.indexOf(pr.muscleGroup) < 0) groups.push(pr.muscleGroup);
      });
      groups.sort(function (a, b) { return a.localeCompare(b, 'pt-BR'); });
      // A filter whose control is gone would hide records with no way back.
      if (groups.length < 2 || groups.indexOf(progressState.prGroup) < 0) progressState.prGroup = '';
      if (all.length <= PR_PAGE_SIZE) progressState.prQuery = '';

      var listBox = h('div', { class: 'p5-pr-box' });
      function fill() {
        var query = C.fold(progressState.prQuery);
        var found = sorted.filter(function (pr) {
          if (progressState.prGroup && pr.muscleGroup !== progressState.prGroup) return false;
          return !query || C.fold(pr.exercise).indexOf(query) >= 0 || C.fold(pr.muscleGroup).indexOf(query) >= 0;
        });
        var shown = query || progressState.prExpanded ? found : found.slice(0, PR_PAGE_SIZE);
        var more = !query && found.length > PR_PAGE_SIZE
          ? h('button', {
            type: 'button',
            class: 'btn-text p5-pr-more',
            'aria-expanded': String(progressState.prExpanded),
            text: progressState.prExpanded ? 'Mostrar menos' : 'Ver todos (' + found.length + ')',
            onclick: function () {
              progressState.prExpanded = !progressState.prExpanded;
              fill();
              var next = listBox.querySelector('.p5-pr-more');
              if (next && next.focus) next.focus({ preventScroll: true });
            },
          })
          : null;
        listBox.replaceChildren.apply(listBox, [
          found.length
            ? h('ul', { class: 'p5-pr-list' }, shown.map(function (pr) { return prRow(pr, today); }))
            : h('p', { class: 'p5-muted', role: 'status', text: 'Nenhum recorde encontrado com esse filtro.' }),
          more,
        ].filter(Boolean));
      }

      var chips = [];
      var chipRow = null;
      // Horizontal only: scrollIntoView would also move the page.
      function align() {
        var on = chips.filter(function (c) { return c.getAttribute('aria-pressed') === 'true'; })[0];
        if (on && chipRow) chipRow.scrollLeft = Math.max(0, on.offsetLeft - (chipRow.clientWidth - on.offsetWidth) / 2) || 0;
      }
      if (groups.length >= 2) {
        chips = [''].concat(groups).map(function (group) {
          return h('button', {
            type: 'button',
            class: 'chip p5-pr-chip',
            'data-group': group,
            'aria-pressed': String(progressState.prGroup === group),
            text: group || 'Todos',
            onclick: function () {
              progressState.prGroup = group;
              progressState.prExpanded = false;
              chips.forEach(function (c) { c.setAttribute('aria-pressed', String(c.getAttribute('data-group') === group)); });
              align();
              fill();
            },
          });
        });
        chipRow = h('div', { class: 'chip-row p5-pr-chips', role: 'group', 'aria-label': 'Filtrar recordes por músculo' }, chips);
      }

      var search = null;
      if (all.length > PR_PAGE_SIZE) {
        search = h('input', {
          id: 'p5-pr-search',
          type: 'search',
          class: 'text-input p5-pr-search',
          'aria-label': 'Buscar recorde por exercício ou músculo',
          placeholder: 'Buscar exercício ou músculo',
          autocomplete: 'off',
          value: progressState.prQuery,
          oninput: function () { progressState.prQuery = search.value; fill(); },
        });
      }

      fill();
      return { el: h('section', { class: 'p5-card p5-flat-section' }, title, chipRow, search, listBox), align: align };
    }

    function workSetText(set) {
      var kg = set && Number.isFinite(set.kg) ? set.kg : null;
      var reps = set && countKnown(set.reps) ? set.reps : null;
      if (kg !== null && reps !== null) return fmtNum(kg) + ' kg × ' + reps + (C.techniqueLabel(set) ? ' · ' + C.techniqueLabel(set) : '');
      if (kg !== null) return fmtNum(kg) + ' kg';
      return reps !== null ? reps + ' reps' : '—';
    }

    /** Best estimated 1RM (Epley, as the server computes it) and best reps of one session. */
    function sessionBest(session, assistedExercise) {
      if (!validDay(session.date)) return null;
      var sessionAssisted = !!(assistedExercise || session.assisted);
      var best = { date: session.date, e1rm: 0, reps: null, assisted: sessionAssisted };
      var hasAssistedSet = false;
      (Array.isArray(session.work) ? session.work : []).forEach(function (set) {
        if (!set || set.type === 'dropset' || !countKnown(set.reps)) return;
        var kg = set.kg;
        var reps = set.reps;
        best.reps = best.reps === null ? reps : Math.max(best.reps, reps);
        if (sessionAssisted || set.assisted || set.type === 'assisted') {
          hasAssistedSet = true;
          return;
        }
        if (!Number.isFinite(kg) || kg <= 0) return;
        best.e1rm = Math.max(best.e1rm, reps <= 1 ? kg : Math.round(kg * (1 + reps / 30) * 100) / 100);
      });
      if (best.reps === null) return null;
      if (hasAssistedSet && best.e1rm <= 0) best.assisted = true;
      return best;
    }

    function exerciseInsight(trend) {
      if (!trend) return null;
      var load = trend.metric === 'load';
      var title = trend.kind === 'up' ? 'Mais ' : 'Menos ';
      var comparison;
      function reps(n) { return n + (n === 1 ? ' repetição' : ' repetições'); }
      if (trend.kind === 'stable') {
        title = 'Mesma marca';
        var kg = load ? trend.last : trend.kg;
        var count = load ? trend.reps : trend.last;
        comparison = (kg ? fmtNum(kg) + ' kg × ' + count : reps(count)) +
          '. Se esperava avançar, confira se a meta da ficha ainda faz sentido.';
      } else if (load) {
        title += 'carga';
        comparison = 'De ' + fmtNum(trend.first) + ' kg para ' + fmtNum(trend.last) +
          ' kg com ' + reps(trend.reps) + '.';
      } else {
        title += 'repetições';
        comparison = 'De ' + trend.first + ' para ' + reps(trend.last) +
          (trend.kg ? ' com ' + fmtNum(trend.kg) + ' kg' : '') + '.';
      }
      return h('div', { class: 'p5-evo-insight' },
        h('strong', { text: title + ' em ' + trend.count + ' sessões' }),
        h('p', { text: comparison }),
        h('small', { text: (trend.kg ? 'Maior carga de cada sessão' : 'Mais repetições por sessão') +
          ' · ' + shortIsoDate(trend.from) + ' a ' + shortIsoDate(trend.to) }));
    }

    function evolutionContent(history, today, assisted) {
      var sessions = history.sessions;
      var trend = assisted ? null : C.exerciseTrend(sessions, today);
      sessions = sessions.filter(Boolean);
      if (!sessions.length) {
        return [h('p', { class: 'p5-muted', role: 'status', text: 'Nenhuma sessão registrada para este exercício.' })];
      }
      var bests = sessions.map(function (session) {
        return sessionBest(session, assisted);
      }).filter(Boolean).reverse(); // the API sends newest first
      // Bodyweight and assisted moves have no external load to estimate from, so they chart repetitions.
      var byReps = bests.every(function (b) { return b.e1rm <= 0; });
      // In a mixed history, an unloaded or assisted session is not a drop to 0 kg: it stays off the curve.
      var plotted = byReps ? bests : bests.filter(function (b) { return b.e1rm > 0; });
      var omitted = bests.filter(function (b) { return !byReps && b.e1rm <= 0; });
      var omittedAssisted = omitted.filter(function (b) { return b.assisted; }).length;
      var omittedUnloaded = omitted.length - omittedAssisted;
      var caption = (sessions.length === 1 ? 'Última sessão' : 'Últimas ' + sessions.length + ' sessões') +
        (omittedUnloaded ? ' · sem carga fora da curva: ' + omittedUnloaded : '') +
        (omittedAssisted ? ' · com assistência fora da curva: ' + omittedAssisted : '');
      return [
        exerciseInsight(trend),
        plotted.length ? buildLineChartCard({
          title: byReps ? 'Repetições por sessão' : 'Evolução do e1RM',
          unit: byReps ? 'reps' : 'kg',
          digits: byReps ? 0 : 1,
          points: plotted.map(function (b) { return { date: b.date, value: byReps ? b.reps : b.e1rm }; }),
          emptyText: 'Registre mais uma sessão para ver a curva de evolução.',
        }) : h('p', { class: 'p5-muted', text: 'Sem dados suficientes para traçar a curva.' }),
        h('p', { class: 'p5-evo-caption', text: caption }),
        h('h3', { class: 'p5-evo-heading', text: 'Últimas sessões' }),
        h('ol', { class: 'p5-evo-list' }, sessions.map(function (session) {
          var work = Array.isArray(session.work) ? session.work : [];
          return h('li', {},
            h('strong', { text: validDay(session.date) ? shortIsoDate(session.date) : 'Sem data' }),
            h('span', { text: (session.supersetWith ? 'Supersérie com ' + session.supersetWith + ' · ' : '') +
              (work.map(workSetText).join(' · ') || 'Sem séries registradas') }));
        })),
      ].filter(Boolean);
    }

    function guideHistory(item, row) {
      var owner = ctx.getAccount(), gen = currentGen();
      var body = h('div', { class: 'guide-history', 'aria-live': 'polite' });
      function load() {
        if (!owner || !isCurrentSession(gen, owner)) return;
        body.setAttribute('aria-busy', 'true');
        body.replaceChildren(h('p', { class: 'p5-muted', text: 'Buscando suas sessões…' }));
        var path = 'exercises/history?name=' + encodeURIComponent(item.name) + '&limit=' + PR_HISTORY_LIMIT;
        apiRequest(path, 'GET', undefined, owner, gen).then(function (res) {
          if (res.stale || res.handledAuth || !body.isConnected) return;
          body.removeAttribute('aria-busy');
          if (res.ok && res.data && Array.isArray(res.data.sessions)) {
            var assisted = item.assisted || res.data.assisted || C.assistedMovement(row.name) || C.assistedMovement(item.name);
            var today = (progressState.data && progressState.data.today) || (S.catalog && S.catalog.today) || S.today;
            body.replaceChildren.apply(body, evolutionContent(res.data, today, assisted));
          } else if (res.err && res.err.status === 404) {
            body.replaceChildren(h('p', { text: 'Você ainda não tem sessões para este exercício.' }));
          } else {
            body.replaceChildren(h('p', { text: 'Não foi possível consultar o histórico. O guia continua disponível.' }),
              h('button', { type: 'button', class: 'btn-soft', text: 'Tentar de novo', onclick: load }));
          }
        });
      }
      load();
      return body;
    }

    function openPrEvolution(pr, today) {
      var owner = ctx.getAccount();
      if (!owner) return;
      var gen = currentGen();
      // The cached catalog date is suitable for record labels, not for aging recent sessions.
      var trendToday = progressState.data && progressState.data.today;
      var close = h('button', { type: 'button', class: 'btn-text p5-evo-close', text: 'Fechar', onclick: ctx.closeSheet });
      var body = h('div', { class: 'p5-evo-body', 'aria-live': 'polite' });
      var title = h('p', { class: 'p5-evo-best' });
      var scroll = h('div', { class: 'p5-evo-scroll' });
      var sheet = h('div', { class: 'sheet-col p5-evo' },
        h('div', { class: 'p5-evo-toolbar' }, title, close), scroll);
      function showRecords(item) {
        var rows = prRecordRows(item, today);
        title.textContent = rows ? 'Recordes de todo o histórico' : item.assisted
          ? 'Exercício com assistência' : 'Melhor: ' + prSetText(item) + ' · ' + prDetailText(item);
        if (!rows) return scroll.replaceChildren(body);
        scroll.replaceChildren(h('dl', { class: 'p5-evo-records' }, rows.map(function (row) {
          return h('div', { class: 'p5-evo-record' }, h('dt', { text: row[0] }), h('dd', { text: row[1] }));
        })), body);
      }
      showRecords(pr);

      function load() {
        var reqId = ++prReqSeq;
        body.setAttribute('aria-busy', 'true');
        body.replaceChildren(h('p', { class: 'p5-muted', role: 'status', text: 'Carregando evolução…' }));
        var path = 'exercises/history?name=' + encodeURIComponent(pr.exercise) + '&limit=' + PR_HISTORY_LIMIT;
        apiRequest(path, 'GET', undefined, owner, gen).then(function (res) {
          // Closed, or the sheet now shows something else.
          if (res.stale || res.handledAuth || reqId !== prReqSeq || !S.sheetOpen || sheet.parentNode !== els.sheet) return;
          body.removeAttribute('aria-busy');
          if (res.ok && res.data && Array.isArray(res.data.sessions)) {
            var assisted = pr.assisted || res.data.assisted || C.assistedMovement(res.data.name);
            if (assisted && !pr.assisted) showRecords(assistedPr(pr));
            body.replaceChildren.apply(body, evolutionContent(res.data, trendToday, assisted));
            return;
          }
          var missing = !!(res.err && res.err.status === 404);
          body.replaceChildren.apply(body, [
            // No role: the sheet body is itself a fixed aria-live region, written once per request.
            h('p', { class: 'p5-error-text', text: missing
              ? 'Não encontramos o histórico deste exercício.'
              : 'Não foi possível carregar a evolução agora. Confira sua conexão.' }),
            missing ? null : h('button', {
              type: 'button', class: 'btn-soft p5-evo-retry', text: 'Tentar novamente',
              onclick: function () { if (close.focus) close.focus(); load(); },
            }),
          ].filter(Boolean));
        });
      }

      ctx.openSheet(pr.exercise, sheet, close);
      load();
    }

    // =========================================================================
    // 3. CUSTOM FOODS & FAVORITES (S.screen === 'custom_foods')
    // =========================================================================

    function openCustomFoodsScreen(seed) {
      if (!ctx.hasFeature('customFoods') || !ctx.getAccount()) return;
      if (ctx.hasFeature('foodTools') && seed && !foodsState.foodBusy && !foodsState.favBusy) {
        if (seed.barcode) {
          foodsState.foodDraft = Object.assign(freshFoodDraft(), { barcode: seed.barcode });
          foodsState.foodFormOpen = true;
          foodsState.foodError = foodsState.foodNotice = '';
          foodsState.savedCode = '';
          foodsState.favFormOpen = false;
        } else if (Array.isArray(seed.items) && seed.items.length) {
          foodsState.favDraft = { name: '', servings: '1', items: seed.items };
          foodsState.favFormOpen = true;
          foodsState.favError = foodsState.favNotice = '';
          foodsState.foodFormOpen = false;
        }
      }
      enterScreen('custom_foods');
      loadCustomFoods();
    }

    function loadCustomFoods() {
      var owner = ctx.getAccount();
      if (!owner) return;
      var gen = currentGen();
      var reqId = ++foodsReqSeq;
      foodsState.status = 'loading';
      foodsState.error = '';
      renderCustomFoods();
      apiRequest('foods/custom', 'GET', undefined, owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || reqId !== foodsReqSeq || !isCurrentSession(gen, owner)) return;
        if (!res.ok) {
          foodsState.status = 'error';
          foodsState.error = formatApiError(res.err, 'Não foi possível carregar seus alimentos agora.');
          if (S.screen === 'custom_foods') renderCustomFoods();
          return;
        }
        var data = res.data;
        foodsState.foods = Array.isArray(data && data.foods) ? data.foods : [];
        foodsState.favorites = Array.isArray(data && data.favorites) ? data.favorites : [];
        foodsState.status = 'ready';
        if (S.screen === 'custom_foods') renderCustomFoods();
      });
    }

    function syncNutritionCatalogAfterMutation(owner, gen) {
      foodsState.catalogReloadWarning = '';
      foodsState.catalogReloadBusy = true;
      var p = ctx.invalidateNutritionCatalog(owner, gen);
      if (!p || typeof p.then !== 'function') {
        foodsState.catalogReloadBusy = false;
        return;
      }
      p.then(function (reloadRes) {
        if (!reloadRes || reloadRes.stale || reloadRes.handledAuth || !isCurrentSession(gen, owner)) return;
        foodsState.catalogReloadBusy = false;
        if (reloadRes.ok) {
          foodsState.catalogReloadWarning = '';
        } else {
          foodsState.foodNotice = '';
          foodsState.favNotice = '';
          foodsState.catalogReloadWarning = 'Alteração salva, mas não foi possível atualizar o catálogo de alimentos agora.';
        }
        if (S.screen === 'custom_foods') renderCustomFoods();
      });
    }

    function retryNutritionCatalogReload() {
      if (foodsState.catalogReloadBusy) return;
      var owner = ctx.getAccount();
      if (!owner) return;
      forget('nutritionReload'); // the same failure again must be read again
      var gen = currentGen();
      foodsState.catalogReloadBusy = true;
      renderCustomFoods();
      var p = ctx.invalidateNutritionCatalog(owner, gen);
      if (!p || typeof p.then !== 'function') {
        foodsState.catalogReloadBusy = false;
        if (S.screen === 'custom_foods') renderCustomFoods();
        return;
      }
      p.then(function (reloadRes) {
        if (!reloadRes || reloadRes.stale || reloadRes.handledAuth || !isCurrentSession(gen, owner)) return;
        foodsState.catalogReloadBusy = false;
        if (reloadRes.ok) {
          foodsState.catalogReloadWarning = '';
          forget('foodNotice');
          foodsState.foodNotice = 'Catálogo de alimentos atualizado!';
        } else {
          foodsState.catalogReloadWarning = 'Ainda não foi possível atualizar o catálogo de alimentos. Tente novamente.';
        }
        if (S.screen === 'custom_foods') renderCustomFoods();
      });
    }

    function submitCustomFood() {
      if (foodsState.foodBusy) return;
      var owner = ctx.getAccount();
      if (!owner) return;
      var gen = currentGen();
      var d = foodsState.foodDraft;
      var name = String(d.name || '').trim();
      var baseQty = parseNum(d.baseQty);
      var kcal = parseNum(d.kcal);
      var protein = parseNum(d.protein);
      var carbs = parseNum(d.carbs);
      var fat = parseNum(d.fat);
      var fiber = parseNum(d.fiber);
      var altUnit = String(d.altUnit || '').trim();
      var altUnitQty = parseNum(d.altUnitQty);

      if (!name || baseQty === null || kcal === null || protein === null || carbs === null || fat === null) {
        forget('foodError');
        foodsState.foodError = 'Preencha nome, quantidade base e todos os macros (kcal, proteína, carbo e gordura).';
        renderCustomFoods();
        return;
      }

      var payload = {
        name: name,
        baseUnit: d.baseUnit || 'g',
        baseQty: baseQty,
        kcal: kcal,
        protein: protein,
        carbs: carbs,
        fat: fat,
      };
      if (fiber !== null) payload.fiber = fiber;
      if (ctx.hasFeature('foodTools')) {
        payload.expectedId = d.editId || 0;
        var code = String(d.barcode || '').trim();
        if (code) {
          payload.barcode = window.ShapeFoodScanner && window.ShapeFoodScanner.normalize(code);
          if (!payload.barcode) {
            forget('foodError');
            foodsState.foodError = 'Confira o código de barras, incluindo o último dígito.';
            renderCustomFoods();
            return;
          }
        } else if (d.originalCode) payload.barcode = '';
      }
      if (altUnit || altUnitQty !== null) {
        payload.altUnit = altUnit;
        payload.altUnitQty = altUnitQty;
      }

      foodsState.foodBusy = true;
      foodsState.foodError = '';
      foodsState.foodNotice = '';
      renderCustomFoods();

      apiRequest('foods/custom', 'POST', JSON.stringify(payload), owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || !isCurrentSession(gen, owner)) return;
        foodsState.foodBusy = false;
        if (!res.ok) {
          forget('foodError');
          foodsState.foodError = formatApiError(res.err, 'Não foi possível salvar o alimento.');
          if (S.screen === 'custom_foods') renderCustomFoods();
          return;
        }
        foodsState.foodFormOpen = false;
        foodsState.savedCode = payload.barcode ? window.ShapeFoodScanner.key(payload.barcode) : '';
        foodsState.foodDraft = freshFoodDraft();
        forget('foodNotice');
        foodsState.foodNotice = d.editId && ctx.hasFeature('foodTools')
          ? 'Rótulo salvo. Para atualizar as receitas que usam este alimento, abra e salve cada uma.'
          : 'Alimento salvo!';
        syncNutritionCatalogAfterMutation(owner, gen);
        loadCustomFoods();
      });
    }

    function deleteCustomFood(foodId) {
      var owner = ctx.getAccount();
      if (!owner || foodsState.deletingKey) return false;
      var gen = currentGen();
      foodsState.deletingKey = 'food:' + foodId;
      foodsState.foodError = '';
      renderCustomFoods();
      apiRequest('foods/custom/' + encodeURIComponent(String(foodId)), 'DELETE', undefined, owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || !isCurrentSession(gen, owner)) return;
        foodsState.deletingKey = '';
        foodsState.confirmDeleteFoodId = null;
        if (!res.ok) {
          forget('foodError');
          foodsState.foodError = formatApiError(res.err, 'Não foi possível remover o alimento.');
          if (S.screen === 'custom_foods') renderCustomFoods();
          return;
        }
        forget('foodNotice');
        foodsState.foodNotice = 'Alimento removido.';
        syncNutritionCatalogAfterMutation(owner, gen);
        loadCustomFoods();
      });
      return true;
    }

    function submitFavorite() {
      if (foodsState.favBusy) return;
      var owner = ctx.getAccount();
      if (!owner) return;
      var gen = currentGen();
      var d = foodsState.favDraft;
      var name = String(d.name || '').trim();
      var items = d.items.map(function (it) {
        var obj = { food: String(it.food || '').trim(), qty: parseNum(it.qty) };
        var u = String(it.unit || '').trim();
        if (u) obj.unit = u;
        return obj;
      });
      if (!name || !items.length || items.some(function (it) { return !it.food || it.qty === null || it.qty <= 0; })) {
        forget('favError');
        foodsState.favError = 'Informe o nome do combo e preencha alimento e quantidade (> 0) de cada ingrediente.';
        renderCustomFoods();
        return;
      }

      var payload = { name: name, items: items };
      if (ctx.hasFeature('foodTools')) {
        payload.expectedId = d.editId || 0;
        payload.servings = parseIntVal(d.servings);
        if (!payload.servings || payload.servings < 1 || payload.servings > 100) {
          forget('favError');
          foodsState.favError = 'Informe um rendimento de 1 a 100 porções inteiras.';
          renderCustomFoods();
          return;
        }
        if (d.legacyCombo && payload.servings === 1) delete payload.servings;
      }
      foodsState.favBusy = true;
      foodsState.favError = '';
      foodsState.favNotice = '';
      renderCustomFoods();

      apiRequest('foods/favorites', 'POST', JSON.stringify(payload), owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || !isCurrentSession(gen, owner)) return;
        foodsState.favBusy = false;
        if (!res.ok) {
          forget('favError');
          foodsState.favError = formatApiError(res.err, 'Não foi possível salvar o combo favorito.');
          if (S.screen === 'custom_foods') renderCustomFoods();
          return;
        }
        foodsState.favFormOpen = false;
        foodsState.favDraft = freshFavDraft();
        forget('favNotice');
        foodsState.favNotice = payload.servings ? 'Receita salva em Favoritas.' : 'Combo favorito salvo!';
        syncNutritionCatalogAfterMutation(owner, gen);
        loadCustomFoods();
      });
    }

    function deleteFavorite(favId) {
      var owner = ctx.getAccount();
      if (!owner || foodsState.deletingKey) return false;
      var gen = currentGen();
      foodsState.deletingKey = 'fav:' + favId;
      foodsState.favError = '';
      renderCustomFoods();
      apiRequest('foods/favorites/' + encodeURIComponent(String(favId)), 'DELETE', undefined, owner, gen).then(function (res) {
        if (res.stale || res.handledAuth || !isCurrentSession(gen, owner)) return;
        foodsState.deletingKey = '';
        foodsState.confirmDeleteFavId = null;
        if (!res.ok) {
          forget('favError');
          foodsState.favError = formatApiError(res.err, 'Não foi possível remover o favorito.');
          if (S.screen === 'custom_foods') renderCustomFoods();
          return;
        }
        forget('favNotice');
        foodsState.favNotice = 'Favorito removido.';
        syncNutritionCatalogAfterMutation(owner, gen);
        loadCustomFoods();
      });
      return true;
    }

    function allKnownFoodNames() {
      var seen = {};
      var out = [];
      function pushName(n) {
        var s = String(n || '').trim();
        if (!s) return;
        var k = s.toLowerCase();
        if (seen[k]) return;
        seen[k] = true;
        out.push(s);
      }
      foodsState.foods.forEach(function (f) { pushName(f.name); });
      if (S.catalog && Array.isArray(S.catalog.foods)) {
        S.catalog.foods.forEach(pushName);
      }
      return out;
    }

    function renderCustomFoods() {
      if (S.screen !== 'custom_foods') return;
      var tools = ctx.hasFeature('foodTools');
      var header = h('div', { class: 'p5-head' },
        h('div', {},
          h('h1', { class: 'view-title', text: 'Meus alimentos' }),
          h('p', { class: 'view-sub', text: tools ? 'Seus rótulos e receitas por porção.' : 'Cadastre alimentos próprios e combos favoritos.' })),
        h('button', {
          type: 'button', class: 'btn-text p5-back-btn', text: 'Voltar',
          onclick: function () { ctx.showForm(); },
        }));

      announce('foodsError', foodsState.status === 'error' ? foodsState.error : '');
      announce('foodError', foodsState.foodError);
      announce('foodNotice', foodsState.foodNotice);
      announce('favError', foodsState.favError);
      announce('favNotice', foodsState.favNotice);
      announce('nutritionReload', foodsState.catalogReloadWarning);
      if (foodsState.status === 'loading') {
        els.view.replaceChildren(header, h('section', { class: 'p5-card p5-state', role: 'status', 'aria-busy': 'true' },
          h('p', { class: 'p5-muted', text: 'Carregando alimentos próprios e favoritos…' })));
        return;
      }
      if (foodsState.status === 'error') {
        els.view.replaceChildren(header, h('section', { class: 'p5-card p5-state is-error' },
          h('p', { class: 'p5-error-text', text: foodsState.error }),
          h('button', { type: 'button', class: 'btn-soft mt-8', text: 'Tentar novamente', onclick: loadCustomFoods })));
        return;
      }

      // ---- Section 1: Custom Foods ----
      var foodsList = foodsState.foods.length
        ? h('ul', { class: 'p5-list' }, foodsState.foods.map(function (food) {
          var confirming = foodsState.confirmDeleteFoodId === food.id;
          var busy = foodsState.deletingKey === 'food:' + food.id;
          var macroLine = fmtNum(Number(food.baseQty)) + ' ' + food.baseUnit + ' · ' +
            fmtNum(Number(food.kcal)) + ' kcal · P ' + fmtNum(Number(food.protein)) + 'g · C ' +
            fmtNum(Number(food.carbs)) + 'g · G ' + fmtNum(Number(food.fat)) + 'g' +
            (Number(food.fiber) > 0 ? (' · F ' + fmtNum(Number(food.fiber)) + 'g') : '') +
            (food.altUnit && food.altUnitQty ? (' · 1 ' + food.altUnit + ' = ' + fmtNum(Number(food.altUnitQty)) + ' ' + food.baseUnit) : '');
          var actions = confirming
            ? h('div', { class: 'p5-confirm-row has-slide' },
              slideConfirm({
                id: 'p5-del-yes-food-' + food.id,
                label: 'Deslize para excluir',
                ariaLabel: 'Excluir ' + String(food.name || 'o alimento'),
                busyLabel: 'Excluindo…',
                doneLabel: 'Excluindo…',
                busy: busy,
                disabled: !!foodsState.deletingKey && !busy,
                offline: isOffline(),
                onConfirm: function () { return deleteCustomFood(food.id); },
              }),
              h('button', {
                type: 'button', class: 'btn-text', disabled: busy, text: 'Cancelar',
                onclick: function () {
                  foodsState.confirmDeleteFoodId = null;
                  renderCustomFoods();
                  focusById('p5-del-food-' + food.id);
                },
              }))
            : h('button', {
              type: 'button', id: 'p5-del-food-' + food.id, class: 'btn-text p5-del-btn', text: 'Excluir',
              onclick: function () {
                foodsState.confirmDeleteFoodId = food.id;
                renderCustomFoods();
                focusById('p5-del-yes-food-' + food.id);
              },
            });
          return h('li', { class: 'p5-list-item' },
            h('div', { class: 'p5-list-main' },
              h('strong', { text: food.name }),
              h('span', { class: 'p5-muted', text: macroLine }),
              tools && food.barcode ? h('span', { class: 'p5-muted', text: 'GTIN ' + food.barcode }) : null,
              tools && !confirming && !foodsState.foodBusy ? h('button', {
                type: 'button', class: 'btn-text', text: 'Editar rótulo',
                onclick: function () {
                  var draft = freshFoodDraft();
                  Object.keys(draft).forEach(function (k) {
                    if (food[k] != null) draft[k] = String(food[k]);
                  });
                  draft.originalCode = draft.barcode;
                  draft.editId = food.id;
                  foodsState.foodDraft = draft;
                  foodsState.savedCode = foodsState.foodError = foodsState.foodNotice = '';
                  foodsState.foodFormOpen = true;
                  renderCustomFoods();
                  focusById('p5-food-name');
                },
              }) : null),
            actions);
        }))
        : h('p', { class: 'p5-muted', text: 'Nenhum alimento próprio cadastrado ainda.' });

      var foodForm = null;
      if (foodsState.foodFormOpen) {
        var fd = foodsState.foodDraft;
        var fName = h('input', { id: 'p5-food-name', type: 'text', class: 'text-input', maxlength: '80', readonly: !!fd.editId,
          placeholder: 'Ex.: Whey isolado', value: fd.name, oninput: function () { if (!fd.editId) fd.name = fName.value; } });
        var fUnit = h('select', { id: 'p5-food-unit', class: 'p5-select', onchange: function () { fd.baseUnit = fUnit.value; } },
          CUSTOM_FOOD_UNITS.map(function (u) {
            var opt = h('option', { value: u, text: u });
            if (u === fd.baseUnit) opt.selected = true;
            return opt;
          }));
        fUnit.value = fd.baseUnit;
        var fQty = h('input', { id: 'p5-food-qty', type: 'text', inputmode: 'decimal', class: 'text-input', value: fd.baseQty, oninput: function () { fd.baseQty = fQty.value; } });
        var fKcal = h('input', { id: 'p5-food-kcal', type: 'text', inputmode: 'decimal', class: 'text-input', placeholder: '0', value: fd.kcal, oninput: function () { fd.kcal = fKcal.value; } });
        var fProt = h('input', { id: 'p5-food-protein', type: 'text', inputmode: 'decimal', class: 'text-input', placeholder: '0', value: fd.protein, oninput: function () { fd.protein = fProt.value; } });
        var fCarbs = h('input', { id: 'p5-food-carbs', type: 'text', inputmode: 'decimal', class: 'text-input', placeholder: '0', value: fd.carbs, oninput: function () { fd.carbs = fCarbs.value; } });
        var fFat = h('input', { id: 'p5-food-fat', type: 'text', inputmode: 'decimal', class: 'text-input', placeholder: '0', value: fd.fat, oninput: function () { fd.fat = fFat.value; } });
        var fFiber = h('input', { id: 'p5-food-fiber', type: 'text', inputmode: 'decimal', class: 'text-input', placeholder: 'opc.', value: fd.fiber, oninput: function () { fd.fiber = fFiber.value; } });
        var fAltU = h('input', { id: 'p5-food-alt-unit', type: 'text', class: 'text-input', maxlength: '20', placeholder: 'Ex.: scoop', value: fd.altUnit, oninput: function () { fd.altUnit = fAltU.value; } });
        var fAltQ = h('input', { id: 'p5-food-alt-qty', type: 'text', inputmode: 'decimal', class: 'text-input', placeholder: 'Ex.: 30', value: fd.altUnitQty, oninput: function () { fd.altUnitQty = fAltQ.value; } });

        var fCode = tools ? h('input', { id: 'p5-food-code', type: 'text', inputmode: 'numeric',
          autocomplete: 'off', class: 'text-input', maxlength: '22', value: fd.barcode,
          oninput: function () { fd.barcode = fCode.value; } }) : null;
        foodForm = h('div', { class: 'p5-subpanel mt-12' },
          h('label', { class: 'field-label', for: 'p5-food-name', text: 'Nome do alimento' }), fName,
          fd.editId ? h('p', { class: 'hint', text: 'O nome identifica o alimento e fica fixo na edição.' }) : null,
          tools ? h('label', { class: 'field-label mt-8', for: 'p5-food-code', text: 'Código de barras (opcional)' }) : null, fCode,
          tools ? h('p', { class: 'hint', text: fd.originalCode
            ? 'Para trocar o código, apague o atual e salve antes de vincular outro.'
            : 'Copie os valores da mesma coluna do rótulo. Confira a unidade e o tamanho da porção.' }) : null,
          h('div', { class: 'p5-grid-2 mt-8' },
            h('label', { class: 'p5-mini-field', for: 'p5-food-unit' }, h('span', { text: 'Unidade base' }), fUnit),
            h('label', { class: 'p5-mini-field', for: 'p5-food-qty' }, h('span', { text: 'Qtd base' }), fQty)),
          h('div', { class: 'p5-grid-3 mt-8' },
            h('label', { class: 'p5-mini-field', for: 'p5-food-kcal' }, h('span', { text: 'Kcal' }), fKcal),
            h('label', { class: 'p5-mini-field', for: 'p5-food-protein' }, h('span', { text: 'Prot (g)' }), fProt),
            h('label', { class: 'p5-mini-field', for: 'p5-food-carbs' }, h('span', { text: 'Carbo (g)' }), fCarbs),
            h('label', { class: 'p5-mini-field', for: 'p5-food-fat' }, h('span', { text: 'Gord (g)' }), fFat),
            h('label', { class: 'p5-mini-field', for: 'p5-food-fiber' }, h('span', { text: 'Fibra (g)' }), fFiber)),
          h('div', { class: 'p5-grid-2 mt-8' },
            h('label', { class: 'p5-mini-field', for: 'p5-food-alt-unit' }, h('span', { text: 'Medida caseira (opc.)' }), fAltU),
            h('label', { class: 'p5-mini-field', for: 'p5-food-alt-qty' }, h('span', { text: 'Qtd na medida' }), fAltQ)),
          foodsState.foodError ? h('p', { class: 'p5-error mt-8', text: foodsState.foodError }) : null,
          h('div', { class: 'p5-row-actions mt-12' },
            h('button', {
              type: 'button', id: 'p5-submit-food', class: 'btn-primary p5-btn-compact',
              disabled: foodsState.foodBusy, text: foodsState.foodBusy ? 'Salvando…' : 'Salvar alimento',
              onclick: submitCustomFood,
            }),
            h('button', {
              type: 'button', class: 'btn-text', text: 'Cancelar',
              onclick: function () { foodsState.foodDraft = freshFoodDraft(); foodsState.foodFormOpen = false; foodsState.foodError = ''; renderCustomFoods(); },
            })));
      }

      var customFoodsCard = h('section', { class: 'p5-card' },
        h('div', { class: 'p5-card-head' },
          h('h2', { class: 'p5-section-title', text: 'Alimentos próprios' }),
          !foodsState.foodFormOpen ? h('button', {
            type: 'button', id: 'p5-open-food-form', class: 'btn-soft p5-btn-compact', text: '+ Novo alimento próprio',
            onclick: function () { foodsState.foodFormOpen = true; foodsState.foodError = ''; foodsState.foodNotice = ''; renderCustomFoods(); },
          }) : null),
        foodsState.foodNotice ? h('p', { class: 'p5-notice', text: foodsState.foodNotice }) : null,
        !foodsState.foodFormOpen && foodsState.foodError ? h('p', { class: 'p5-error', text: foodsState.foodError }) : null,
        tools && foodsState.savedCode && !foodsState.catalogReloadBusy && !foodsState.catalogReloadWarning &&
          S.catalog.foodBarcodes[foodsState.savedCode] && S.view === 'food' && !foodsState.foodFormOpen ? h('button', {
            type: 'button', id: 'use-saved-label', class: 'btn-soft', text: 'Usar na refeição',
            onclick: function () {
              var name = S.catalog.foodBarcodes[foodsState.savedCode];
              if (!name || S.screen !== 'custom_foods') return;
              foodsState.savedCode = '';
              ctx.showForm();
              ctx.selectLabeledFood(name);
            },
          }) : null,
        foodForm,
        foodsList);

      // ---- Section 2: Favorite Combos ----
      var datalist = h('datalist', { id: 'p5-foods-datalist' },
        allKnownFoodNames().slice(0, 300).map(function (n) { return h('option', { value: n }); }));

      var favsList = foodsState.favorites.length
        ? h('ul', { class: 'p5-list' }, foodsState.favorites.map(function (fav) {
          var confirming = foodsState.confirmDeleteFavId === fav.id;
          var busy = foodsState.deletingKey === 'fav:' + fav.id;
          var summary = Array.isArray(fav.items) ? fav.items.map(function (it) {
            return it.food + ' (' + fmtNum(Number(it.qty)) + (it.unit ? ' ' + it.unit : '') + ')';
          }).join(' + ') : '';
          if (tools && fav.perServing) {
            summary = 'Rende ' + fav.servings + (fav.servings === 1 ? ' porção' : ' porções') +
              ' · ' + fmtNum(fav.perServing.kcal) + ' kcal por porção · ' + summary;
          }
          var actions = confirming
            ? h('div', { class: 'p5-confirm-row has-slide' },
              slideConfirm({
                id: 'p5-del-yes-fav-' + fav.id,
                label: 'Deslize para excluir',
                ariaLabel: 'Excluir ' + String(fav.name || 'o favorito'),
                busyLabel: 'Excluindo…',
                doneLabel: 'Excluindo…',
                busy: busy,
                disabled: !!foodsState.deletingKey && !busy,
                offline: isOffline(),
                onConfirm: function () { return deleteFavorite(fav.id); },
              }),
              h('button', {
                type: 'button', class: 'btn-text', disabled: busy, text: 'Cancelar',
                onclick: function () {
                  foodsState.confirmDeleteFavId = null;
                  renderCustomFoods();
                  focusById('p5-del-fav-' + fav.id);
                },
              }))
            : h('button', {
              type: 'button', id: 'p5-del-fav-' + fav.id, class: 'btn-text p5-del-btn', text: 'Excluir',
              onclick: function () {
                foodsState.confirmDeleteFavId = fav.id;
                renderCustomFoods();
                focusById('p5-del-yes-fav-' + fav.id);
              },
            });
          return h('li', { class: 'p5-list-item' },
            h('div', { class: 'p5-list-main' },
              h('strong', { text: fav.name }),
              h('span', { class: 'p5-muted', text: summary }),
              tools && !confirming && !foodsState.favBusy ? h('button', {
                type: 'button', class: 'btn-text', text: 'Editar receita',
                onclick: function () {
                  foodsState.favDraft = {
                    name: fav.name, editId: fav.id, legacyCombo: !fav.servings, servings: String(fav.servings || 1),
                    savedServing: fav.perServing || null,
                    items: fav.items.map(function (item) {
                      return { food: item.food, qty: String(item.qty), unit: item.unit || '' };
                    }),
                  };
                  foodsState.favFormOpen = true;
                  foodsState.favError = foodsState.favNotice = '';
                  renderCustomFoods();
                  focusById('p5-fav-name');
                },
              }) : null),
            actions);
        }))
        : h('p', { class: 'p5-muted', text: 'Nenhum combo favorito cadastrado ainda.' });

      var favForm = null;
      if (foodsState.favFormOpen) {
        var favD = foodsState.favDraft;
        var estimate = h('p', { class: 'recipe-summary', id: 'recipe-preview', role: 'status' });
        function previewServing() {
          if (!tools) return;
          var count = parseIntVal(favD.servings);
          var total = C.mealNutrition(favD.items.map(function (it) {
            return { kind: 'food', food: it.food, qty: it.qty, unit: it.unit };
          }), S.catalog);
          if (!count || count < 1 || count > 100 || !total.included || total.excluded) {
            estimate.textContent = 'Complete o rendimento, os alimentos e as medidas para estimar cada porção.';
            return;
          }
          ['kcal', 'protein', 'carbs', 'fat'].forEach(function (key) { total[key] /= count; });
          estimate.textContent = (favD.savedServing ? 'Prévia por porção · ' : 'Por porção · ') + C.nutritionText(total);
        }
        var yieldInput = h('input', {
          type: 'text', class: 'text-input', inputmode: 'numeric', id: 'p5-fav-servings', maxlength: '3',
          value: favD.servings, oninput: function () { favD.servings = yieldInput.value; previewServing(); },
        });
        previewServing();
        var favNameIn = h('input', {
          id: 'p5-fav-name', type: 'text', class: 'text-input', maxlength: '80',
          placeholder: 'Ex.: Café reforçado', value: favD.name, readonly: !!favD.editId,
          oninput: function () { if (!favD.editId) favD.name = favNameIn.value; },
        });
        var ingRows = favD.items.map(function (it, idx) {
          var foodIn = h('input', {
            type: 'text', class: 'text-input p5-fav-food', list: 'p5-foods-datalist',
            'aria-label': 'Alimento do ingrediente ' + (idx + 1),
            placeholder: 'Nome do alimento', value: it.food,
            oninput: function () { it.food = foodIn.value; previewServing(); },
          });
          var qtyIn = h('input', {
            type: 'text', inputmode: 'decimal', class: 'text-input p5-fav-qty',
            'aria-label': 'Quantidade do ingrediente ' + (idx + 1),
            placeholder: '100', value: it.qty,
            oninput: function () { it.qty = qtyIn.value; previewServing(); },
          });
          var unitIn = h('input', {
            type: 'text', class: 'text-input p5-fav-unit',
            'aria-label': 'Unidade do ingrediente ' + (idx + 1),
            placeholder: 'g', maxlength: '20', value: it.unit,
            oninput: function () { it.unit = unitIn.value; previewServing(); },
          });
          return h('div', { class: 'p5-fav-ing-row' },
            foodIn, qtyIn, unitIn,
            favD.items.length > 1 ? h('button', {
              type: 'button', class: 'p5-icon-btn is-danger', 'aria-label': 'Remover ingrediente ' + (idx + 1),
              text: '×',
              onclick: function () { favD.items.splice(idx, 1); renderCustomFoods(); },
            }) : null);
        });
        favForm = h('div', { class: 'p5-subpanel mt-12' },
          h('label', { class: 'field-label', for: 'p5-fav-name', text: tools ? 'Nome da receita' : 'Nome do combo' }), favNameIn,
          favD.editId ? h('p', { class: 'hint', text: 'O nome fica fixo na edição.' +
            (favD.legacyCombo ? ' Com mais de 1 porção o favorito vira receita.' : '') }) : null,
          tools ? h('label', { class: 'field-label mt-8', for: 'p5-fav-servings', text: 'Quantas porções rende?' }) : null,
          tools ? yieldInput : null,
          tools ? h('p', { class: 'hint', text: 'Use as quantidades da receita inteira. Para um prato individual, deixe 1 porção.' }) : null,
          h('div', { class: 'p5-stack mt-8' }, ingRows),
          h('button', {
            type: 'button', class: 'btn-soft mt-8',
            disabled: favD.items.length >= 25,
            text: '+ Adicionar ingrediente',
            onclick: function () { favD.items.push({ food: '', qty: '100', unit: 'g' }); renderCustomFoods(); },
          }),
          tools ? estimate : null,
          tools && favD.savedServing ? h('p', { class: 'hint recipe-saved-serving',
            text: 'Salva por porção · ' + C.nutritionText(Object.assign({ included: 1 }, favD.savedServing)) +
              '. A prévia usa os rótulos atuais. Salvar atualiza os próximos registros e mantém as refeições anteriores.',
          }) : null,
          foodsState.favError ? h('p', { class: 'p5-error mt-8', text: foodsState.favError }) : null,
          h('div', { class: 'p5-row-actions mt-12' },
            h('button', {
              type: 'button', id: 'p5-submit-fav', class: 'btn-primary p5-btn-compact',
              disabled: foodsState.favBusy, text: foodsState.favBusy ? 'Salvando…' : 'Salvar favorito',
              onclick: submitFavorite,
            }),
            h('button', {
              type: 'button', class: 'btn-text', text: 'Cancelar',
              onclick: function () { foodsState.favDraft = freshFavDraft(); foodsState.favFormOpen = false; foodsState.favError = ''; renderCustomFoods(); },
            })));
      }

      var favsCard = h('section', { class: 'p5-card' },
        h('div', { class: 'p5-card-head' },
          h('h2', { class: 'p5-section-title', text: tools ? 'Receitas e favoritos' : 'Combos favoritos' }),
          !foodsState.favFormOpen ? h('button', {
            type: 'button', id: 'p5-open-fav-form', class: 'btn-soft p5-btn-compact', text: tools ? '+ Nova receita' : '+ Novo favorito',
            onclick: function () { foodsState.favFormOpen = true; foodsState.favError = ''; foodsState.favNotice = ''; renderCustomFoods(); },
          }) : null),
        foodsState.favNotice ? h('p', { class: 'p5-notice', text: foodsState.favNotice }) : null,
        !foodsState.favFormOpen && foodsState.favError ? h('p', { class: 'p5-error', text: foodsState.favError }) : null,
        favForm,
        favsList);

      var catalogReloadBanner = foodsState.catalogReloadWarning
        ? h('section', { class: 'p5-card p5-state is-error' },
          h('p', { class: 'p5-error-text', text: foodsState.catalogReloadWarning }),
          h('button', {
            type: 'button', id: 'p5-retry-nutrition-reload', class: 'btn-soft mt-8',
            disabled: foodsState.catalogReloadBusy,
            text: foodsState.catalogReloadBusy ? 'Recarregando…' : 'Recarregar catálogo',
            onclick: retryNutritionCatalogReload,
          }))
        : null;

      var panels = foodsState.favFormOpen && !foodsState.foodFormOpen ? [favsCard, customFoodsCard] : [customFoodsCard, favsCard];
      els.view.replaceChildren.apply(els.view, [header, catalogReloadBanner, datalist].concat(panels).filter(Boolean));
    }

    return {
      resetState: resetState,
      openPlanEditor: openPlanEditor,
      hasPlanSessions: hasPlanSessions,
      isPlanBusy: isPlanBusy,
      applyTemplate: applyTemplate,
      openProgressScreen: openProgressScreen,
      invalidateProgress: invalidateProgress,
      openCustomFoodsScreen: openCustomFoodsScreen,
      renderPlanEditor: renderPlanEditor,
      renderProgress: renderProgress,
      guideHistory: guideHistory,
      renderCustomFoods: renderCustomFoods,
    };
  }

  var api = { create: create };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.ShapePhase5UI = api;
})(typeof window !== 'undefined' ? window : globalThis);
