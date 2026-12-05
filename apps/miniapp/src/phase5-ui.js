/**
 * Shape Phase 5 UI ("Zero Planilha"): Plan Editor, Progress/Check-ins, and Custom Foods/Favorites.
 * Classic browser script exposing global ShapePhase5UI. Zero external deps, strict DOM/XSS safety
 * (no innerHTML with user or API data; SVG charts built via createElementNS).
 */
(function (root) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var CUSTOM_FOOD_UNITS = ['g', 'ml', 'kg', 'l', 'un'];
  var REST_PRESETS = [60, 90, 120, 180];
  var PERIOD_OPTIONS = [
    { weeks: 4, label: '4s' },
    { weeks: 8, label: '8s' },
    { weeks: 12, label: '12s' },
  ];
  var HEATMAP_LEVEL_LABELS = [
    'Sem registros',
    'Hidratação registrada',
    'Treino ou alimentação',
    'Dia completo (treino + alimentação/água)',
  ];

  function create(ctx) {
    var h = ctx.h;
    var C = ctx.C;
    var els = ctx.els;
    var S = ctx.S;

    // -------------------------------------------------------------------------
    // Isolated in-memory state (cleared 100% on logout or account switch)
    // -------------------------------------------------------------------------
    var planState = makeEmptyPlanState();
    var progressState = makeEmptyProgressState();
    var foodsState = makeEmptyFoodsState();

    function makeEmptyPlanState() {
      return {
        status: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
        error: '',
        saveError: '',
        saving: false,
        reqSeq: 0,
        submitId: '',
        name: 'Minha Ficha',
        sessions: [],
        exercisesCatalog: [],
        muscleGroups: [],
        pickerSessionIdx: -1,
        pickerQuery: '',
        newExOpen: false,
        newExName: '',
        newExGroup: '',
        newExBusy: false,
        newExError: '',
      };
    }

    function makeEmptyProgressState() {
      return {
        status: 'idle',
        error: '',
        reqSeq: 0,
        weeks: 12,
        data: null,
        checkinWeight: '',
        checkinWaist: '',
        checkinSubmitId: '',
        checkinBusy: false,
        checkinError: '',
        checkinNotice: '',
      };
    }

    function makeEmptyFoodsState() {
      return {
        status: 'idle',
        error: '',
        reqSeq: 0,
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
      };
    }

    function freshFoodDraft() {
      return {
        name: '',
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
        items: [{ food: '', qty: '100', unit: 'g' }],
      };
    }

    function resetState() {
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
      if (err.status === 422 && Array.isArray(err.errors) && err.errors.length) {
        var parts = err.errors.slice(0, 3).map(function (item) {
          var p = item && item.path ? String(item.path) : '';
          var m = item && item.message ? String(item.message) : '';
          return p && m ? (p + ': ' + m) : (m || p);
        }).filter(Boolean);
        if (parts.length) return 'Dados inválidos: ' + parts.join(' · ');
      }
      if (err.message === 'timeout') {
        return 'O servidor demorou para responder. Tente novamente.';
      }
      return fallback;
    }

    function handleAuthOrAccountError(err, owner) {
      if (ctx.standAuthFailure(err)) {
        ctx.saveDraft();
        ctx.lockStandalone('A sessão expirou. Entre novamente para continuar.', true);
        return true;
      }
      if (err && err.status === 409 && err.code === 'account') {
        ctx.saveDraft();
        ctx.lockStandalone('A sessão mudou para outra conta. Entre novamente para abrir sua ficha.', false);
        return true;
      }
      if (owner !== ctx.getAccount()) return true;
      return false;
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
    }

    function openPlanEditor() {
      if (!ctx.hasFeature('plan') || !ctx.getAccount()) return;
      enterScreen('plan_editor');
      loadPlan();
    }

    function loadPlan() {
      var owner = ctx.getAccount();
      if (!owner) return;
      var reqId = ++planState.reqSeq;
      planState.status = 'loading';
      planState.error = '';
      planState.saveError = '';
      planState.pickerSessionIdx = -1;
      planState.newExOpen = false;
      renderPlanEditor();
      ctx.standaloneRequest('plan', 'GET', undefined, owner).then(function (res) {
        if (reqId !== planState.reqSeq || owner !== ctx.getAccount()) return;
        var plan = (res && res.plan && typeof res.plan === 'object') ? res.plan : { name: 'Minha Ficha', sessions: [] };
        planState.name = typeof plan.name === 'string' && plan.name.trim() ? plan.name : 'Minha Ficha';
        planState.sessions = Array.isArray(plan.sessions) ? plan.sessions.map(function (sess) {
          return {
            name: (sess && sess.name) ? String(sess.name) : 'Sessão',
            exercises: Array.isArray(sess && sess.exercises) ? sess.exercises.map(clonePlanExercise) : [],
          };
        }) : [];
        planState.exercisesCatalog = Array.isArray(res && res.exercisesCatalog) ? res.exercisesCatalog.slice() : [];
        planState.muscleGroups = Array.isArray(res && res.muscleGroups) ? res.muscleGroups.slice() : [];
        if (!planState.newExGroup && planState.muscleGroups.length) {
          planState.newExGroup = planState.muscleGroups[0];
        }
        planState.submitId = '';
        planState.status = 'ready';
        if (S.screen === 'plan_editor') renderPlanEditor();
      }).catch(function (err) {
        if (reqId !== planState.reqSeq) return;
        if (handleAuthOrAccountError(err, owner)) return;
        planState.status = 'error';
        planState.error = formatApiError(err, 'Não foi possível carregar sua ficha agora.');
        if (S.screen === 'plan_editor') renderPlanEditor();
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
    }

    function createCustomExerciseForSession(sIdx) {
      if (planState.newExBusy) return;
      var owner = ctx.getAccount();
      var name = String(planState.newExName || '').trim();
      var group = String(planState.newExGroup || '').trim();
      if (!name) {
        planState.newExError = 'Informe o nome do exercício.';
        renderPlanEditor();
        return;
      }
      if (!group) {
        planState.newExError = 'Escolha o grupo muscular.';
        renderPlanEditor();
        return;
      }
      planState.newExBusy = true;
      planState.newExError = '';
      renderPlanEditor();
      ctx.standaloneRequest('exercises', 'POST', JSON.stringify({ name: name, muscleGroup: group }), owner).then(function (res) {
        if (owner !== ctx.getAccount()) return;
        planState.newExBusy = false;
        var created = (res && res.exercise) ? res.exercise : { name: name, muscleGroup: group, custom: true };
        var exists = planState.exercisesCatalog.some(function (c) {
          return normalizeTextKey(c.name) === normalizeTextKey(created.name);
        });
        if (!exists) planState.exercisesCatalog.push(created);
        planState.newExName = '';
        planState.newExOpen = false;
        appendCatalogExercise(sIdx, created);
      }).catch(function (err) {
        if (handleAuthOrAccountError(err, owner)) return;
        planState.newExBusy = false;
        planState.newExError = formatApiError(err, 'Não foi possível criar o exercício.');
        if (S.screen === 'plan_editor') renderPlanEditor();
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

    function savePlan() {
      if (planState.saving) return;
      var owner = ctx.getAccount();
      if (!owner) return;
      var payload = buildPlanPayload();
      planState.saving = true;
      planState.saveError = '';
      renderPlanEditor();
      ctx.standaloneRequest('plan', 'PUT', JSON.stringify(payload), owner).then(function () {
        if (owner !== ctx.getAccount()) return;
        planState.saving = false;
        planState.submitId = '';
        return ctx.reloadCatalogAfterPlanSave(owner).then(function () {
          if (owner !== ctx.getAccount()) return;
          ctx.showForm();
          ctx.say('happy', 'Ficha salva e atualizada!');
        });
      }).catch(function (err) {
        if (handleAuthOrAccountError(err, owner)) return;
        planState.saving = false;
        if (err && err.status === 409 && err.code === 'submission_conflict') {
          planState.submitId = '';
        }
        planState.saveError = formatApiError(err, 'Não foi possível salvar a ficha. Tente novamente.');
        if (S.screen === 'plan_editor') renderPlanEditor();
      });
    }

    function renderExercisePicker(sIdx) {
      var q = normalizeTextKey(planState.pickerQuery);
      var filtered = planState.exercisesCatalog.filter(function (item) {
        if (!q) return true;
        return normalizeTextKey(item.name).indexOf(q) >= 0 || normalizeTextKey(item.muscleGroup).indexOf(q) >= 0;
      });
      var resultsList = h('div', { class: 'p5-picker-list', role: 'list' });
      if (!filtered.length) {
        resultsList.appendChild(h('p', { class: 'p5-muted', text: 'Nenhum exercício encontrado no catálogo.' }));
      } else {
        filtered.slice(0, 20).forEach(function (item) {
          resultsList.appendChild(h('button', {
            type: 'button',
            class: 'p5-picker-item',
            onclick: function () { appendCatalogExercise(sIdx, item); },
          },
          h('span', { class: 'p5-picker-name', text: item.name }),
          h('span', { class: 'p5-picker-group', text: item.muscleGroup })));
        });
      }

      var searchInput = h('input', {
        type: 'search',
        class: 'text-input p5-picker-search',
        placeholder: 'Buscar exercício ou músculo…',
        'aria-label': 'Buscar exercício no catálogo',
        value: planState.pickerQuery,
        oninput: function () {
          planState.pickerQuery = searchInput.value;
          // Update list in-place so the search input keeps focus while typing
          var nextQ = normalizeTextKey(planState.pickerQuery);
          var nextFiltered = planState.exercisesCatalog.filter(function (item) {
            if (!nextQ) return true;
            return normalizeTextKey(item.name).indexOf(nextQ) >= 0 || normalizeTextKey(item.muscleGroup).indexOf(nextQ) >= 0;
          });
          if (!nextFiltered.length) {
            resultsList.replaceChildren(h('p', { class: 'p5-muted', text: 'Nenhum exercício encontrado no catálogo.' }));
          } else {
            resultsList.replaceChildren.apply(resultsList, nextFiltered.slice(0, 20).map(function (item) {
              return h('button', {
                type: 'button',
                class: 'p5-picker-item',
                onclick: function () { appendCatalogExercise(sIdx, item); },
              },
              h('span', { class: 'p5-picker-name', text: item.name }),
              h('span', { class: 'p5-picker-group', text: item.muscleGroup }));
            }));
          }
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
          planState.newExError ? h('p', { class: 'p5-error', role: 'alert', text: planState.newExError }) : null,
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
        oninput: function () { ex.setsTarget = setsIn.value; markPlanDirty(); },
      });
      var rminIn = h('input', {
        type: 'text', inputmode: 'numeric', class: 'text-input p5-num',
        'aria-label': 'Reps mínimas de ' + ex.name, placeholder: '8', value: ex.repsMin,
        oninput: function () { ex.repsMin = rminIn.value; markPlanDirty(); },
      });
      var rmaxIn = h('input', {
        type: 'text', inputmode: 'numeric', class: 'text-input p5-num',
        'aria-label': 'Reps máximas de ' + ex.name, placeholder: '12', value: ex.repsMax,
        oninput: function () { ex.repsMax = rmaxIn.value; markPlanDirty(); },
      });
      var rirIn = h('input', {
        type: 'text', inputmode: 'decimal', class: 'text-input p5-num',
        'aria-label': 'RIR alvo de ' + ex.name, placeholder: 'opc.', value: ex.rirTarget,
        oninput: function () { ex.rirTarget = rirIn.value; markPlanDirty(); },
      });
      var restIn = h('input', {
        type: 'text', inputmode: 'numeric', class: 'text-input p5-num',
        'aria-label': 'Descanso em segundos de ' + ex.name, placeholder: '90', value: ex.restSeconds,
        oninput: function () { ex.restSeconds = restIn.value; markPlanDirty(); },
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
          text: sec + 's',
          onclick: function () {
            ex.restSeconds = String(sec);
            restIn.value = String(sec);
            markPlanDirty();
            renderPlanEditor();
          },
        });
      }));

      return h('div', { class: 'p5-ex-card' },
        h('div', { class: 'p5-ex-head' },
          h('strong', { class: 'p5-ex-name', text: ex.name }),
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
    }

    function renderPlanEditor() {
      if (S.screen !== 'plan_editor') return;
      var header = h('div', { class: 'p5-head' },
        h('div', {},
          h('h1', { class: 'view-title', text: 'Editar ficha' }),
          h('p', { class: 'view-sub', text: 'Monte suas sessões e exercícios sem sair do app.' })),
        h('button', {
          type: 'button', class: 'btn-text p5-back-btn', text: 'Voltar',
          onclick: function () { if (!planState.saving) ctx.showForm(); },
        }));

      if (planState.status === 'loading') {
        els.view.replaceChildren(header, h('section', { class: 'p5-card p5-state', role: 'status', 'aria-busy': 'true' },
          h('p', { class: 'p5-muted', text: 'Carregando sua ficha…' })));
        return;
      }
      if (planState.status === 'error') {
        els.view.replaceChildren(header, h('section', { class: 'p5-card p5-state is-error', role: 'alert' },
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
              : [h('p', { class: 'p5-muted', text: 'Sem exercícios nesta sessão.' })]);

          var addExArea = planState.pickerSessionIdx === sIdx
            ? renderExercisePicker(sIdx)
            : h('button', {
              type: 'button',
              class: 'btn-soft btn-block mt-8',
              disabled: sess.exercises.length >= 30,
              text: '+ Adicionar exercício',
              onclick: function () {
                planState.pickerSessionIdx = sIdx;
                planState.pickerQuery = '';
                planState.newExOpen = false;
                planState.newExError = '';
                renderPlanEditor();
              },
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

      var saveErr = planState.saveError
        ? h('p', { class: 'p5-error', role: 'alert', text: planState.saveError })
        : null;

      var footer = h('div', { class: 'p5-footer-actions' },
        h('button', {
          type: 'button',
          class: 'btn-primary',
          id: 'p5-save-plan',
          disabled: planState.saving,
          text: planState.saving ? 'Salvando…' : 'Salvar ficha',
          onclick: savePlan,
        }),
        h('button', {
          type: 'button',
          class: 'btn-text',
          disabled: planState.saving,
          text: 'Voltar',
          onclick: function () { ctx.showForm(); },
        }));

      els.view.replaceChildren.apply(els.view, [header, nameCard, sessionsBox, addSessBtn, saveErr, footer].filter(Boolean));
    }

    // =========================================================================
    // 2. PROGRESS & QUICK CHECK-IN (S.screen === 'progress')
    // =========================================================================

    function openProgressScreen() {
      if (!ctx.hasFeature('progress') || !ctx.getAccount()) return;
      enterScreen('progress');
      loadProgress(progressState.weeks || 12);
    }

    function loadProgress(weeks) {
      var owner = ctx.getAccount();
      if (!owner) return;
      var w = Number(weeks) || 12;
      progressState.weeks = w;
      var reqId = ++progressState.reqSeq;
      progressState.status = 'loading';
      progressState.error = '';
      renderProgress();
      ctx.standaloneRequest('progress?weeks=' + encodeURIComponent(String(w)), 'GET', undefined, owner).then(function (data) {
        if (reqId !== progressState.reqSeq || owner !== ctx.getAccount()) return;
        progressState.data = data || null;
        progressState.status = 'ready';
        if (S.screen === 'progress') renderProgress();
      }).catch(function (err) {
        if (reqId !== progressState.reqSeq) return;
        if (handleAuthOrAccountError(err, owner)) return;
        progressState.status = 'error';
        progressState.error = formatApiError(err, 'Não foi possível carregar seu progresso agora.');
        if (S.screen === 'progress') renderProgress();
      });
    }

    function submitCheckin() {
      if (progressState.checkinBusy || !ctx.hasFeature('checkins')) return;
      var owner = ctx.getAccount();
      if (!owner) return;
      var weight = parseNum(progressState.checkinWeight);
      var waist = parseNum(progressState.checkinWaist);
      if (weight === null && waist === null) {
        progressState.checkinError = 'Informe ao menos o peso ou a cintura.';
        renderProgress();
        return;
      }
      if (!progressState.checkinSubmitId) {
        progressState.checkinSubmitId = C.newSubmissionId();
      }
      var body = { id: progressState.checkinSubmitId };
      if (weight !== null) body.weightKg = weight;
      if (waist !== null) body.waistCm = waist;

      progressState.checkinBusy = true;
      progressState.checkinError = '';
      progressState.checkinNotice = '';
      renderProgress();

      ctx.standaloneRequest('checkins', 'POST', JSON.stringify(body), owner).then(function () {
        if (owner !== ctx.getAccount()) return;
        progressState.checkinBusy = false;
        progressState.checkinSubmitId = '';
        progressState.checkinWeight = '';
        progressState.checkinWaist = '';
        progressState.checkinNotice = 'Check-in registrado!';
        loadProgress(progressState.weeks);
      }).catch(function (err) {
        if (handleAuthOrAccountError(err, owner)) return;
        progressState.checkinBusy = false;
        if (err && err.status === 409 && err.code === 'submission_conflict') {
          progressState.checkinSubmitId = '';
        }
        progressState.checkinError = formatApiError(err, 'Não foi possível registrar o check-in.');
        if (S.screen === 'progress') renderProgress();
      });
    }

    function buildLineChartCard(opts) {
      var points = opts.points || [];
      var title = opts.title;
      var unit = opts.unit;
      var emptyText = opts.emptyText;

      if (points.length < 2) {
        var latestOne = points.length === 1
          ? h('p', { class: 'p5-chart-single', text: 'Último registro: ' + fmtNum(points[0].value, 1) + ' ' + unit + ' (' + shortIsoDate(points[0].date) + ')' })
          : null;
        return h('section', { class: 'p5-card' },
          h('h2', { class: 'p5-section-title', text: title }),
          latestOne,
          h('p', { class: 'p5-muted', text: emptyText }));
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
      var delta = Math.round((last.value - first.value) * 10) / 10;
      var deltaText = (delta > 0 ? '+' : '') + fmtNum(delta, 1) + ' ' + unit;

      var svg = svgEl('svg', {
        class: 'p5-chart-svg',
        viewBox: '0 0 ' + W + ' ' + H,
        role: 'img',
        'aria-label': title + ': atual ' + fmtNum(last.value, 1) + ' ' + unit + ', variação ' + deltaText,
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
        t.textContent = shortIsoDate(c.date) + ': ' + fmtNum(c.value, 1) + ' ' + unit;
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

      return h('section', { class: 'p5-card' },
        h('div', { class: 'p5-chart-head' },
          h('h2', { class: 'p5-section-title', text: title }),
          h('div', { class: 'p5-chart-stats' },
            h('strong', { class: 'p5-chart-current', text: fmtNum(last.value, 1) + ' ' + unit }),
            h('span', { class: 'p5-chart-delta', text: 'Δ ' + deltaText }))),
        svg);
    }

    function renderProgress() {
      if (S.screen !== 'progress') return;
      var header = h('div', { class: 'p5-head' },
        h('div', {},
          h('h1', { class: 'view-title', text: 'Progresso' }),
          h('p', { class: 'view-sub', text: 'Constância, medidas e recordes pessoais.' })),
        h('button', {
          type: 'button', class: 'btn-text p5-back-btn', text: 'Voltar',
          onclick: function () { ctx.showForm(); },
        }));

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
        checkinCard = h('section', { class: 'p5-card p5-checkin-card' },
          h('h2', { class: 'p5-section-title', text: 'Check-in rápido' }),
          h('div', { class: 'p5-checkin-grid' },
            h('label', { class: 'p5-mini-field', for: 'checkin-weight' }, h('span', { text: 'Peso (kg)' }), wIn),
            h('label', { class: 'p5-mini-field', for: 'checkin-waist' }, h('span', { text: 'Cintura (cm)' }), waistIn),
            h('button', {
              type: 'button',
              id: 'btn-checkin-submit',
              class: 'btn-primary p5-btn-compact',
              disabled: progressState.checkinBusy,
              text: progressState.checkinBusy ? 'Salvando…' : 'Registrar',
              onclick: submitCheckin,
            })),
          progressState.checkinError ? h('p', { class: 'p5-error mt-8', role: 'alert', text: progressState.checkinError }) : null,
          progressState.checkinNotice ? h('p', { class: 'p5-notice mt-8', role: 'status', text: progressState.checkinNotice }) : null);
      }

      if (progressState.status === 'loading') {
        els.view.replaceChildren.apply(els.view, [
          header, periodBar, checkinCard,
          h('section', { class: 'p5-card p5-state', role: 'status', 'aria-busy': 'true' },
            h('p', { class: 'p5-muted', text: 'Carregando dados de progresso…' })),
        ].filter(Boolean));
        return;
      }

      if (progressState.status === 'error') {
        els.view.replaceChildren.apply(els.view, [
          header, periodBar, checkinCard,
          h('section', { class: 'p5-card p5-state is-error', role: 'alert' },
            h('p', { class: 'p5-error-text', text: progressState.error }),
            h('button', {
              type: 'button', class: 'btn-soft mt-8', text: 'Tentar novamente',
              onclick: function () { loadProgress(progressState.weeks); },
            })),
        ].filter(Boolean));
        return;
      }

      var data = progressState.data || {};
      var streak = data.streak || { currentDays: 0, bestDays: 0, activeToday: false };
      var streakSection = h('section', { class: 'p5-streak-grid', 'aria-label': 'Sequência de constância' },
        h('div', { class: 'p5-card p5-kpi' },
          h('span', { class: 'p5-kpi-label', text: 'Sequência atual' }),
          h('strong', { class: 'p5-kpi-value', text: streak.currentDays + (streak.currentDays === 1 ? ' dia' : ' dias') })),
        h('div', { class: 'p5-card p5-kpi' },
          h('span', { class: 'p5-kpi-label', text: 'Melhor sequência' }),
          h('strong', { class: 'p5-kpi-value', text: streak.bestDays + (streak.bestDays === 1 ? ' dia' : ' dias') })),
        h('div', { class: 'p5-streak-badge' + (streak.activeToday ? ' is-active' : ''), role: 'status',
          text: streak.activeToday ? 'Hoje ativo' : 'Falta registrar hoje' }));

      // Heatmap
      var heatmapItems = Array.isArray(data.heatmap) ? data.heatmap : [];
      var hmGrid = h('div', { class: 'p5-heatmap', role: 'grid', 'aria-label': 'Mapa de constância' },
        heatmapItems.map(function (cell) {
          var lv = Math.max(0, Math.min(3, Number(cell.level) || 0));
          var label = shortIsoDate(cell.date) + ' · ' + (HEATMAP_LEVEL_LABELS[lv] || '');
          return h('span', {
            class: 'p5-hm-cell lv-' + lv,
            title: label,
            'aria-label': label,
            role: 'gridcell',
          });
        }));
      var heatmapCard = h('section', { class: 'p5-card' },
        h('h2', { class: 'p5-section-title', text: 'Heatmap de constância' }),
        heatmapItems.length ? hmGrid : h('p', { class: 'p5-muted', text: 'Nenhum dia no período.' }));

      // Weight & Waist charts
      var weightPoints = Array.isArray(data.weightSeries)
        ? data.weightSeries.filter(function (p) { return p && Number.isFinite(Number(p.weightKg)); })
          .map(function (p) { return { date: p.date, value: Number(p.weightKg) }; })
        : [];
      var weightChart = buildLineChartCard({
        title: 'Evolução de peso',
        unit: 'kg',
        points: weightPoints,
        emptyText: 'Registre pelo menos 2 pesos no check-in para ver a curva de evolução.',
      });

      var waistPoints = Array.isArray(data.measuresSeries)
        ? data.measuresSeries.filter(function (p) { return p && p.waistCm !== null && p.waistCm !== undefined && Number.isFinite(Number(p.waistCm)); })
          .map(function (p) { return { date: p.date, value: Number(p.waistCm) }; })
        : [];
      var waistChart = waistPoints.length >= 2 ? buildLineChartCard({
        title: 'Evolução de cintura',
        unit: 'cm',
        points: waistPoints,
        emptyText: '',
      }) : null;

      // Weekly consistency
      var weekly = Array.isArray(data.weeklyConsistency) ? data.weeklyConsistency.slice().reverse() : [];
      var weeklyCard = h('section', { class: 'p5-card' },
        h('h2', { class: 'p5-section-title', text: 'Constância semanal' }),
        weekly.length ? h('ul', { class: 'p5-weekly-list' }, weekly.map(function (wk) {
          var target = Number(wk.strengthTarget) > 0 ? Number(wk.strengthTarget) : null;
          var ratio = target ? Math.min(100, Math.round((Number(wk.workouts) / target) * 100)) : (Number(wk.workouts) > 0 ? 100 : 0);
          var wLabel = target ? (wk.workouts + '/' + target + ' treinos') : (wk.workouts + (wk.workouts === 1 ? ' treino' : ' treinos'));
          var barFill = h('span', { class: 'p5-week-bar-fill' });
          barFill.style.width = ratio + '%';
          return h('li', { class: 'p5-week-item' },
            h('div', { class: 'p5-week-top' },
              h('strong', { text: 'Sem. ' + shortIsoDate(wk.weekStart) }),
              h('span', { class: 'p5-week-workouts', text: wLabel })),
            h('div', { class: 'p5-week-bar', 'aria-hidden': 'true' }, barFill),
            h('div', { class: 'p5-week-metrics' },
              h('span', { text: Math.round(Number(wk.kcalAvg) || 0) + ' kcal/d' }),
              h('span', { text: fmtNum(Number(wk.proteinAvg) || 0, 0) + 'g prot/d' }),
              h('span', { text: fmtNum(Number(wk.waterAvgL) || 0, 1) + 'L água/d' })));
        })) : h('p', { class: 'p5-muted', text: 'Ainda sem semanas registradas.' }));

      // PRs
      var prs = Array.isArray(data.prs) ? data.prs : [];
      var prsCard = h('section', { class: 'p5-card' },
        h('h2', { class: 'p5-section-title', text: 'Recordes pessoais (PRs)' }),
        prs.length ? h('ul', { class: 'p5-pr-list' }, prs.map(function (pr) {
          return h('li', { class: 'p5-pr-item' },
            h('div', { class: 'p5-pr-main' },
              h('strong', { class: 'p5-pr-name', text: pr.exercise }),
              pr.muscleGroup ? h('span', { class: 'p5-pr-group', text: pr.muscleGroup }) : null),
            h('div', { class: 'p5-pr-stats' },
              h('strong', { text: fmtNum(Number(pr.bestKg)) + ' kg × ' + pr.bestReps }),
              h('span', { class: 'p5-pr-meta', text: 'e1RM ' + fmtNum(Number(pr.bestE1rm), 1) + ' kg · ' + shortIsoDate(pr.date) })));
        })) : h('p', { class: 'p5-muted', text: 'Registre seus treinos para acompanhar seus recordes por exercício.' }));

      els.view.replaceChildren.apply(els.view, [
        header, periodBar, checkinCard, streakSection, heatmapCard, weightChart, waistChart, weeklyCard, prsCard,
      ].filter(Boolean));
    }

    // =========================================================================
    // 3. CUSTOM FOODS & FAVORITES (S.screen === 'custom_foods')
    // =========================================================================

    function openCustomFoodsScreen() {
      if (!ctx.hasFeature('customFoods') || !ctx.getAccount()) return;
      enterScreen('custom_foods');
      loadCustomFoods();
    }

    function loadCustomFoods() {
      var owner = ctx.getAccount();
      if (!owner) return;
      var reqId = ++foodsState.reqSeq;
      foodsState.status = 'loading';
      foodsState.error = '';
      renderCustomFoods();
      ctx.standaloneRequest('foods/custom', 'GET', undefined, owner).then(function (res) {
        if (reqId !== foodsState.reqSeq || owner !== ctx.getAccount()) return;
        foodsState.foods = Array.isArray(res && res.foods) ? res.foods : [];
        foodsState.favorites = Array.isArray(res && res.favorites) ? res.favorites : [];
        foodsState.status = 'ready';
        if (S.screen === 'custom_foods') renderCustomFoods();
      }).catch(function (err) {
        if (reqId !== foodsState.reqSeq) return;
        if (handleAuthOrAccountError(err, owner)) return;
        foodsState.status = 'error';
        foodsState.error = formatApiError(err, 'Não foi possível carregar seus alimentos agora.');
        if (S.screen === 'custom_foods') renderCustomFoods();
      });
    }

    function submitCustomFood() {
      if (foodsState.foodBusy) return;
      var owner = ctx.getAccount();
      if (!owner) return;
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
      if (altUnit || altUnitQty !== null) {
        payload.altUnit = altUnit;
        payload.altUnitQty = altUnitQty;
      }

      foodsState.foodBusy = true;
      foodsState.foodError = '';
      foodsState.foodNotice = '';
      renderCustomFoods();

      ctx.standaloneRequest('foods/custom', 'POST', JSON.stringify(payload), owner).then(function () {
        if (owner !== ctx.getAccount()) return;
        foodsState.foodBusy = false;
        foodsState.foodFormOpen = false;
        foodsState.foodDraft = freshFoodDraft();
        foodsState.foodNotice = 'Alimento salvo!';
        ctx.invalidateNutritionCatalog();
        loadCustomFoods();
      }).catch(function (err) {
        if (handleAuthOrAccountError(err, owner)) return;
        foodsState.foodBusy = false;
        foodsState.foodError = formatApiError(err, 'Não foi possível salvar o alimento.');
        if (S.screen === 'custom_foods') renderCustomFoods();
      });
    }

    function deleteCustomFood(foodId) {
      var owner = ctx.getAccount();
      if (!owner || foodsState.deletingKey) return;
      foodsState.deletingKey = 'food:' + foodId;
      foodsState.foodError = '';
      renderCustomFoods();
      ctx.standaloneRequest('foods/custom/' + encodeURIComponent(String(foodId)), 'DELETE', undefined, owner).then(function () {
        if (owner !== ctx.getAccount()) return;
        foodsState.deletingKey = '';
        foodsState.confirmDeleteFoodId = null;
        foodsState.foodNotice = 'Alimento removido.';
        ctx.invalidateNutritionCatalog();
        loadCustomFoods();
      }).catch(function (err) {
        if (handleAuthOrAccountError(err, owner)) return;
        foodsState.deletingKey = '';
        foodsState.confirmDeleteFoodId = null;
        foodsState.foodError = formatApiError(err, 'Não foi possível remover o alimento.');
        if (S.screen === 'custom_foods') renderCustomFoods();
      });
    }

    function submitFavorite() {
      if (foodsState.favBusy) return;
      var owner = ctx.getAccount();
      if (!owner) return;
      var d = foodsState.favDraft;
      var name = String(d.name || '').trim();
      var items = d.items.map(function (it) {
        var obj = { food: String(it.food || '').trim(), qty: parseNum(it.qty) };
        var u = String(it.unit || '').trim();
        if (u) obj.unit = u;
        return obj;
      });
      if (!name || !items.length || items.some(function (it) { return !it.food || it.qty === null || it.qty <= 0; })) {
        foodsState.favError = 'Informe o nome do combo e preencha alimento e quantidade (> 0) de cada ingrediente.';
        renderCustomFoods();
        return;
      }

      foodsState.favBusy = true;
      foodsState.favError = '';
      foodsState.favNotice = '';
      renderCustomFoods();

      ctx.standaloneRequest('foods/favorites', 'POST', JSON.stringify({ name: name, items: items }), owner).then(function () {
        if (owner !== ctx.getAccount()) return;
        foodsState.favBusy = false;
        foodsState.favFormOpen = false;
        foodsState.favDraft = freshFavDraft();
        foodsState.favNotice = 'Combo favorito salvo!';
        ctx.invalidateNutritionCatalog();
        loadCustomFoods();
      }).catch(function (err) {
        if (handleAuthOrAccountError(err, owner)) return;
        foodsState.favBusy = false;
        foodsState.favError = formatApiError(err, 'Não foi possível salvar o combo favorito.');
        if (S.screen === 'custom_foods') renderCustomFoods();
      });
    }

    function deleteFavorite(favId) {
      var owner = ctx.getAccount();
      if (!owner || foodsState.deletingKey) return;
      foodsState.deletingKey = 'fav:' + favId;
      foodsState.favError = '';
      renderCustomFoods();
      ctx.standaloneRequest('foods/favorites/' + encodeURIComponent(String(favId)), 'DELETE', undefined, owner).then(function () {
        if (owner !== ctx.getAccount()) return;
        foodsState.deletingKey = '';
        foodsState.confirmDeleteFavId = null;
        foodsState.favNotice = 'Favorito removido.';
        ctx.invalidateNutritionCatalog();
        loadCustomFoods();
      }).catch(function (err) {
        if (handleAuthOrAccountError(err, owner)) return;
        foodsState.deletingKey = '';
        foodsState.confirmDeleteFavId = null;
        foodsState.favError = formatApiError(err, 'Não foi possível remover o favorito.');
        if (S.screen === 'custom_foods') renderCustomFoods();
      });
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
      var header = h('div', { class: 'p5-head' },
        h('div', {},
          h('h1', { class: 'view-title', text: 'Meus alimentos' }),
          h('p', { class: 'view-sub', text: 'Cadastre alimentos próprios e combos favoritos.' })),
        h('button', {
          type: 'button', class: 'btn-text p5-back-btn', text: 'Voltar',
          onclick: function () { ctx.showForm(); },
        }));

      if (foodsState.status === 'loading') {
        els.view.replaceChildren(header, h('section', { class: 'p5-card p5-state', role: 'status', 'aria-busy': 'true' },
          h('p', { class: 'p5-muted', text: 'Carregando alimentos próprios e favoritos…' })));
        return;
      }
      if (foodsState.status === 'error') {
        els.view.replaceChildren(header, h('section', { class: 'p5-card p5-state is-error', role: 'alert' },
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
            ? h('div', { class: 'p5-confirm-row' },
              h('button', {
                type: 'button', class: 'btn-danger p5-btn-compact', disabled: busy,
                text: busy ? 'Excluindo…' : 'Confirmar',
                onclick: function () { deleteCustomFood(food.id); },
              }),
              h('button', {
                type: 'button', class: 'btn-text', disabled: busy, text: 'Cancelar',
                onclick: function () { foodsState.confirmDeleteFoodId = null; renderCustomFoods(); },
              }))
            : h('button', {
              type: 'button', class: 'btn-text p5-del-btn', text: 'Excluir',
              onclick: function () { foodsState.confirmDeleteFoodId = food.id; renderCustomFoods(); },
            });
          return h('li', { class: 'p5-list-item' },
            h('div', { class: 'p5-list-main' },
              h('strong', { text: food.name }),
              h('span', { class: 'p5-muted', text: macroLine })),
            actions);
        }))
        : h('p', { class: 'p5-muted', text: 'Nenhum alimento próprio cadastrado ainda.' });

      var foodForm = null;
      if (foodsState.foodFormOpen) {
        var fd = foodsState.foodDraft;
        var fName = h('input', { id: 'p5-food-name', type: 'text', class: 'text-input', maxlength: '80', placeholder: 'Ex.: Whey isolado', value: fd.name, oninput: function () { fd.name = fName.value; } });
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

        foodForm = h('div', { class: 'p5-subpanel mt-12' },
          h('label', { class: 'field-label', for: 'p5-food-name', text: 'Nome do alimento' }), fName,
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
          foodsState.foodError ? h('p', { class: 'p5-error mt-8', role: 'alert', text: foodsState.foodError }) : null,
          h('div', { class: 'p5-row-actions mt-12' },
            h('button', {
              type: 'button', id: 'p5-submit-food', class: 'btn-primary p5-btn-compact',
              disabled: foodsState.foodBusy, text: foodsState.foodBusy ? 'Salvando…' : 'Salvar alimento',
              onclick: submitCustomFood,
            }),
            h('button', {
              type: 'button', class: 'btn-text', text: 'Cancelar',
              onclick: function () { foodsState.foodFormOpen = false; foodsState.foodError = ''; renderCustomFoods(); },
            })));
      }

      var customFoodsCard = h('section', { class: 'p5-card' },
        h('div', { class: 'p5-card-head' },
          h('h2', { class: 'p5-section-title', text: 'Alimentos próprios' }),
          !foodsState.foodFormOpen ? h('button', {
            type: 'button', id: 'p5-open-food-form', class: 'btn-soft p5-btn-compact', text: '+ Novo alimento próprio',
            onclick: function () { foodsState.foodFormOpen = true; foodsState.foodError = ''; foodsState.foodNotice = ''; renderCustomFoods(); },
          }) : null),
        foodsState.foodNotice ? h('p', { class: 'p5-notice', role: 'status', text: foodsState.foodNotice }) : null,
        !foodsState.foodFormOpen && foodsState.foodError ? h('p', { class: 'p5-error', role: 'alert', text: foodsState.foodError }) : null,
        foodsList,
        foodForm);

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
          var actions = confirming
            ? h('div', { class: 'p5-confirm-row' },
              h('button', {
                type: 'button', class: 'btn-danger p5-btn-compact', disabled: busy,
                text: busy ? 'Excluindo…' : 'Confirmar',
                onclick: function () { deleteFavorite(fav.id); },
              }),
              h('button', {
                type: 'button', class: 'btn-text', disabled: busy, text: 'Cancelar',
                onclick: function () { foodsState.confirmDeleteFavId = null; renderCustomFoods(); },
              }))
            : h('button', {
              type: 'button', class: 'btn-text p5-del-btn', text: 'Excluir',
              onclick: function () { foodsState.confirmDeleteFavId = fav.id; renderCustomFoods(); },
            });
          return h('li', { class: 'p5-list-item' },
            h('div', { class: 'p5-list-main' },
              h('strong', { text: fav.name }),
              h('span', { class: 'p5-muted', text: summary })),
            actions);
        }))
        : h('p', { class: 'p5-muted', text: 'Nenhum combo favorito cadastrado ainda.' });

      var favForm = null;
      if (foodsState.favFormOpen) {
        var favD = foodsState.favDraft;
        var favNameIn = h('input', {
          id: 'p5-fav-name', type: 'text', class: 'text-input', maxlength: '80',
          placeholder: 'Ex.: Café reforçado', value: favD.name,
          oninput: function () { favD.name = favNameIn.value; },
        });
        var ingRows = favD.items.map(function (it, idx) {
          var foodIn = h('input', {
            type: 'text', class: 'text-input p5-fav-food', list: 'p5-foods-datalist',
            'aria-label': 'Alimento do ingrediente ' + (idx + 1),
            placeholder: 'Nome do alimento', value: it.food,
            oninput: function () { it.food = foodIn.value; },
          });
          var qtyIn = h('input', {
            type: 'text', inputmode: 'decimal', class: 'text-input p5-fav-qty',
            'aria-label': 'Quantidade do ingrediente ' + (idx + 1),
            placeholder: '100', value: it.qty,
            oninput: function () { it.qty = qtyIn.value; },
          });
          var unitIn = h('input', {
            type: 'text', class: 'text-input p5-fav-unit',
            'aria-label': 'Unidade do ingrediente ' + (idx + 1),
            placeholder: 'g', maxlength: '20', value: it.unit,
            oninput: function () { it.unit = unitIn.value; },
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
          h('label', { class: 'field-label', for: 'p5-fav-name', text: 'Nome do combo' }), favNameIn,
          h('div', { class: 'p5-stack mt-8' }, ingRows),
          h('button', {
            type: 'button', class: 'btn-soft mt-8',
            disabled: favD.items.length >= 25,
            text: '+ Adicionar ingrediente',
            onclick: function () { favD.items.push({ food: '', qty: '100', unit: 'g' }); renderCustomFoods(); },
          }),
          foodsState.favError ? h('p', { class: 'p5-error mt-8', role: 'alert', text: foodsState.favError }) : null,
          h('div', { class: 'p5-row-actions mt-12' },
            h('button', {
              type: 'button', id: 'p5-submit-fav', class: 'btn-primary p5-btn-compact',
              disabled: foodsState.favBusy, text: foodsState.favBusy ? 'Salvando…' : 'Salvar favorito',
              onclick: submitFavorite,
            }),
            h('button', {
              type: 'button', class: 'btn-text', text: 'Cancelar',
              onclick: function () { foodsState.favFormOpen = false; foodsState.favError = ''; renderCustomFoods(); },
            })));
      }

      var favsCard = h('section', { class: 'p5-card' },
        h('div', { class: 'p5-card-head' },
          h('h2', { class: 'p5-section-title', text: 'Combos favoritos' }),
          !foodsState.favFormOpen ? h('button', {
            type: 'button', id: 'p5-open-fav-form', class: 'btn-soft p5-btn-compact', text: '+ Novo favorito',
            onclick: function () { foodsState.favFormOpen = true; foodsState.favError = ''; foodsState.favNotice = ''; renderCustomFoods(); },
          }) : null),
        foodsState.favNotice ? h('p', { class: 'p5-notice', role: 'status', text: foodsState.favNotice }) : null,
        !foodsState.favFormOpen && foodsState.favError ? h('p', { class: 'p5-error', role: 'alert', text: foodsState.favError }) : null,
        favsList,
        favForm);

      els.view.replaceChildren(header, datalist, customFoodsCard, favsCard);
    }

    return {
      resetState: resetState,
      openPlanEditor: openPlanEditor,
      openProgressScreen: openProgressScreen,
      openCustomFoodsScreen: openCustomFoodsScreen,
      renderPlanEditor: renderPlanEditor,
      renderProgress: renderProgress,
      renderCustomFoods: renderCustomFoods,
    };
  }

  var api = { create: create };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.ShapePhase5UI = api;
})(typeof window !== 'undefined' ? window : globalThis);
