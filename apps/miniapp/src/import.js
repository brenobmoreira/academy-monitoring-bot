/**
 * "Trazer treinos do Hevy ou Strong" (standalone PWA only): pick the CSV, send it raw to the
 * server's preview, solve the names it did not recognize, confirm, and undo an earlier import.
 * The file is never kept on the device. Everything that came from it is rendered as text.
 * Classic script (ES5 syntax) like voice.js, so `node --check` and Node tests run it directly.
 *
 * Contract: docs/specs/2026-12-08-bloco2-exercicios-hevy-progressao.md §4 and §5.
 */
(function (root) {
  'use strict';

  var MAX_BYTES = 5 * 1024 * 1024; // same ceiling as the server
  var UPLOAD_TIMEOUT_MS = 60000;
  var SEARCH_LIMIT = 20;
  var GROUPS = ['Peito', 'Costas', 'Ombros', 'Bíceps', 'Tríceps', 'Antebraços', 'Abdômen', 'Trapézio',
    'Lombar', 'Quadríceps', 'Posteriores', 'Glúteos', 'Adutores', 'Panturrilhas'];
  var EQUIPMENT = [['barra', 'Barra'], ['halter', 'Halter'], ['maquina', 'Máquina'], ['polia', 'Polia'],
    ['smith', 'Smith'], ['peso_corporal', 'Peso corporal'], ['kettlebell', 'Kettlebell'],
    ['elastico', 'Elástico'], ['anilha', 'Anilha'], ['outro', 'Outro']];
  var MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  var SOURCE_LABELS = { hevy: 'Hevy', strong: 'Strong', import_hevy: 'Hevy', import_strong: 'Strong' };
  var ENTRY_TITLE = 'Trazer treinos do Hevy ou Strong';
  var OFFLINE_HINT = 'Você está sem internet. A importação volta quando a conexão voltar.';
  var UPLOAD_ERRORS = {
    too_large: 'O arquivo passa de 5 MB. Exporte um período menor.',
    too_many_rows: 'O arquivo tem linhas demais. Exporte um período menor.',
    too_many_workouts: 'O arquivo tem treinos demais. Exporte um período menor.',
    too_many_exercises: 'O arquivo tem mais de 500 nomes de exercício diferentes. Exporte um período menor.',
    unknown_format: 'Este arquivo não parece uma exportação do Hevy ou do Strong.',
    invalid_csv: 'Não consegui ler esse CSV. Exporte de novo, sem editar o arquivo.',
    invalid_encoding: 'Não consegui ler esse arquivo. Exporte de novo, sem editar o arquivo.',
    rate_limited: 'Você já fez 5 prévias hoje. Tente de novo amanhã.',
    timeout: 'O envio demorou demais. Verifique a conexão e tente de novo.',
  };
  var COMMIT_ERRORS = {
    import_not_found: 'Esta prévia expirou. Escolha o arquivo de novo.',
    body_size: 'São nomes demais de uma vez. Marque alguns como "Não importar".',
    unresolved_exercises: 'Ainda há nomes sem destino. Escolha o arquivo de novo para conferir.',
  };

  /** "Hevy" / "Strong" for an imported record, '' for anything else. */
  function sourceLabel(source) {
    return Object.prototype.hasOwnProperty.call(SOURCE_LABELS, source) ? SOURCE_LABELS[source] : '';
  }

  function count(n, one, many) {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ' ' + (n === 1 ? one : many);
  }

  function monthLabel(iso) {
    var m = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(iso || ''));
    return m && MONTHS[Number(m[2]) - 1] ? MONTHS[Number(m[2]) - 1] + '/' + m[1] : '';
  }

  function periodText(range) {
    var from = range ? monthLabel(range.from) : '';
    var to = range ? monthLabel(range.to) : '';
    if (!from || !to) return '';
    return from === to ? ' de ' + from : ' de ' + from + ' a ' + to;
  }

  /** "142 treinos de mar/2024 a dez/2026 · 3.104 séries · 6 parecem repetidos" */
  function summaryText(preview) {
    var parts = [count(preview.workouts, 'treino', 'treinos') + periodText(preview.dateRange),
      count(preview.sets, 'série', 'séries')];
    if (preview.duplicates) parts.push(count(preview.duplicates, 'parece repetido', 'parecem repetidos'));
    if (preview.alreadyImported) parts.push(count(preview.alreadyImported, 'já importado', 'já importados'));
    return parts.join(' · ');
  }

  function skippedText(skipped) {
    var parts = [];
    if (skipped && skipped.cardio) {
      parts.push(count(skipped.cardio, 'série de cardio não importada', 'séries de cardio não importadas'));
    }
    if (skipped && skipped.invalid) {
      parts.push(count(skipped.invalid, 'linha inválida ignorada', 'linhas inválidas ignoradas'));
    }
    if (skipped && skipped.future) {
      parts.push(count(skipped.future, 'série com data no futuro ignorada', 'séries com data no futuro ignoradas'));
    }
    return parts.join(' · ');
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

    function resetState() {
      epoch++;
      state = {
        stage: 'start', // start | reading | preview | committing | done
        unit: 'kg',
        error: '',
        preview: null,
        choices: Object.create(null),
        open: null, // {raw, mode: 'search' | 'create'}
        skipDuplicates: true,
        result: null,
        imports: null,
        importsError: '',
        confirmUndo: '',
        undoing: '',
        library: null,
      };
    }

    function offline() {
      return !!(env.navigator && env.navigator.onLine === false);
    }

    function isBusy() {
      return state.stage === 'reading' || state.stage === 'committing' || !!state.undoing;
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

    /** Session errors follow the app-wide rule (app.js handleSessionError): 401/403, 409 account. */
    function authFailed(err) {
      return typeof ctx.handleSessionError === 'function' && !!ctx.handleSessionError(err);
    }

    function say(mood, text) {
      if (S.screen === 'import') ctx.say(mood, text);
    }

    /* entry in "Meu perfil" ------------------------------------------------------------------- */

    function renderEntry() {
      if (!ctx.hasFeature('workoutImport')) return null;
      var off = offline();
      return h('section', { class: 'import-entry', 'aria-label': ENTRY_TITLE },
        h('button', { type: 'button', class: 'btn-soft btn-block import-open', disabled: off, text: ENTRY_TITLE, onclick: open }),
        h('p', { class: 'hint', text: off ? OFFLINE_HINT : 'Seu histórico vem junto. Dá para desfazer quando quiser.' }));
    }

    function open() {
      if (!ctx.hasFeature('workoutImport') || !ctx.getAccount()) return;
      if (!isBusy()) resetState();
      ctx.prepareSubScreen('import');
      render();
      say('idle', 'Traga seu histórico: é só o arquivo CSV.');
      loadImports();
    }

    function loadImports() {
      if (offline()) return Promise.resolve();
      var current = guard();
      return ctx.standaloneRequest('import/workouts', 'GET', undefined, ctx.getAccount()).then(function (data) {
        if (!current()) return;
        state.imports = data && Array.isArray(data.imports) ? data.imports : [];
        state.importsError = '';
        render();
      }).catch(function (err) {
        if (!current() || authFailed(err)) return;
        forget('importsError');
        state.importsError = 'Não consegui listar as importações agora.';
        render();
      });
    }

    /* upload ---------------------------------------------------------------------------------- */

    function fail(message) {
      state.stage = 'start';
      forget('error');
      state.error = message;
      render();
      say('alert', message);
    }

    function upload(csv, owner) {
      var abort = typeof env.AbortController === 'function' ? new env.AbortController() : null;
      var timer;
      var late = new Promise(function (_, reject) {
        timer = env.setTimeout(function () {
          if (abort) abort.abort();
          reject({ code: 'timeout' });
        }, UPLOAD_TIMEOUT_MS);
      });
      var sent = env.fetch('/api/import/workouts/preview?unit=' + state.unit, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'text/csv', 'X-Shape-Account': owner },
        body: csv,
        signal: abort ? abort.signal : undefined,
      }).then(function (res) {
        return res.json().catch(function () { return null; }).then(function (body) {
          if (!res.ok) throw { status: res.status, code: (body && body.code) || '' };
          if (!body || !body.importId || !Array.isArray(body.exercises)) throw { code: 'invalid' };
          return body;
        });
      });
      var done = function () { env.clearTimeout(timer); };
      return Promise.race([sent, late]).then(function (body) { done(); return body; }, function (err) { done(); throw err; });
    }

    function pickFile(file) {
      if (!file || isBusy() || offline()) return;
      if (file.size > MAX_BYTES) { fail(UPLOAD_ERRORS.too_large); return; }
      var current = guard();
      var owner = ctx.getAccount();
      state.stage = 'reading';
      state.error = '';
      render();
      say('thinking', 'Lendo seus treinos…');
      Promise.resolve().then(function () { return file.text(); }).then(function (csv) {
        if (!current()) return null;
        return upload(csv, owner);
      }).then(function (preview) {
        if (!preview || !current()) return;
        state.stage = 'preview';
        state.preview = preview;
        state.choices = Object.create(null);
        state.open = null;
        render();
        sayPending();
        loadLibrary();
      }).catch(function (err) {
        if (!current() || authFailed(err)) return;
        fail(UPLOAD_ERRORS[err && err.code] || 'Não consegui enviar o arquivo. Tente de novo.');
      });
    }

    /* names ----------------------------------------------------------------------------------- */

    function unknownNames() {
      return state.preview.exercises.filter(function (e) { return !e.match; });
    }

    function pending() {
      return unknownNames().filter(function (e) { return !state.choices[e.raw]; }).length;
    }

    function sayPending() {
      var left = pending();
      if (left) say('idle', 'Quase lá — só ' + count(left, 'nome para conferir', 'nomes para conferir') + '.');
      else if (newCount()) say('happy', 'Tudo conferido. É só confirmar.');
      else say('idle', 'Nada novo neste arquivo.');
    }

    function newCount() {
      var p = state.preview;
      return Math.max(0, p.workouts - p.alreadyImported - (state.skipDuplicates ? p.duplicates : 0));
    }

    function choose(raw, choice) {
      state.choices[raw] = choice;
      state.open = null;
      render();
      sayPending();
    }

    function loadLibrary() {
      var current = guard();
      return ctx.standaloneRequest('exercises/catalog', 'GET', undefined, ctx.getAccount(), 'no-cache').then(function (data) {
        if (!current()) return;
        // Unlike the workout picker, the mapping needs the id of each exercise.
        state.library = (data && Array.isArray(data.exercises) ? data.exercises : []).filter(function (e) {
          return e && typeof e.name === 'string' && typeof e.id === 'number';
        }).map(function (e) {
          return { id: e.id, name: e.name, group: e.group || '', equipment: e.equipment || '', aliases: Array.isArray(e.aliases) ? e.aliases : [] };
        });
        if (state.open && state.open.mode === 'search') render();
      }).catch(function (err) {
        if (current()) authFailed(err);
      });
    }

    function searchPanel(item) {
      var list = h('ul', { class: 'results' });
      var input = h('input', {
        class: 'text-input', type: 'search', placeholder: 'Buscar no catálogo', autocomplete: 'off',
        'aria-label': 'Buscar exercício para ' + item.raw, oninput: function () { fill(); },
      });
      function fill() {
        var found = state.library ? C.searchExercises(input.value, state.library, SEARCH_LIMIT) : [];
        var empty = state.library ? 'Nada com esse nome no catálogo.' : 'Carregando o catálogo…';
        list.replaceChildren.apply(list, found.length ? found.map(function (e) {
          return h('li', {}, h('button', {
            type: 'button', class: 'result',
            onclick: function () { choose(item.raw, { exerciseId: e.id, name: e.name }); },
          }, h('span', { text: e.name }), h('span', { class: 'tag', text: C.exerciseMeta(e) })));
        }) : [h('li', { class: 'hint', text: empty })]);
      }
      fill();
      return h('div', { class: 'import-panel' }, input, list);
    }

    function createPanel(item) {
      // role=alert kept: inserted empty and filled in place by the button below (no redraw), which
      // is exactly when an alert is announced.
      var error = h('p', { class: 'hint warn', role: 'alert' });
      var name = h('input', { class: 'text-input', type: 'text', maxlength: '80', 'aria-label': 'Nome do exercício', value: item.raw.slice(0, 80) });
      var select = function (label, blank, options) {
        var el = h('select', { class: 'import-select', 'aria-label': label },
          h('option', { value: '', text: blank }),
          options.map(function (o) { return h('option', { value: o[0], text: o[1] }); }));
        el.value = '';
        return el;
      };
      var group = select('Grupo muscular', 'Grupo muscular (obrigatório)', GROUPS.map(function (g) { return [g, g]; }));
      var equipment = select('Equipamento', 'Equipamento (opcional)', EQUIPMENT);
      return h('div', { class: 'import-panel' }, name, group, equipment, error,
        h('button', {
          type: 'button', class: 'btn-soft btn-block import-create-ok', text: 'Usar este exercício',
          onclick: function () {
            var clean = String(name.value || '').trim();
            if (!clean) { error.textContent = 'Dê um nome ao exercício.'; return; }
            if (!group.value) { error.textContent = 'Escolha o grupo muscular.'; return; }
            var made = { name: clean, group: group.value };
            if (equipment.value) made.equipment = equipment.value;
            choose(item.raw, { create: made, name: clean });
          },
        }));
    }

    function nameRow(item) {
      var choice = state.choices[item.raw];
      var openMode = state.open && state.open.raw === item.raw ? state.open.mode : '';
      var option = function (label, pressed, onclick) {
        return h('button', {
          type: 'button', class: 'chip import-choice', 'aria-pressed': pressed ? 'true' : 'false', text: label, onclick: onclick,
        });
      };
      var toggle = function (mode) {
        return function () {
          state.open = openMode === mode ? null : { raw: item.raw, mode: mode };
          render();
        };
      };
      var suggestions = (item.suggestions || []).slice(0, 3).map(function (s) {
        return option(s.name, !!choice && choice.exerciseId === s.id, function () { choose(item.raw, { exerciseId: s.id, name: s.name }); });
      });
      var status = !choice ? 'Escolha o destino'
        : choice.skip ? 'Não será importado'
          : choice.create ? 'Novo exercício seu: ' + choice.name : 'Vira: ' + choice.name;
      return h('li', { class: 'import-name', 'data-done': choice ? 'true' : 'false' },
        h('div', { class: 'import-name-head' },
          h('strong', { class: 'import-raw', text: item.raw }),
          h('span', { class: 'hint', text: 'em ' + count(item.count, 'treino', 'treinos') })),
        h('p', { class: 'import-status', text: status }),
        h('div', { class: 'import-options' }, suggestions,
          option('Buscar no catálogo', openMode === 'search', toggle('search')),
          option('Criar como meu exercício', !!(choice && choice.create), toggle('create')),
          option('Não importar', !!(choice && choice.skip), function () { choose(item.raw, { skip: true }); })),
        openMode === 'search' ? searchPanel(item) : openMode === 'create' ? createPanel(item) : null);
    }

    /* commit and undo ------------------------------------------------------------------------- */

    function commit() {
      if (state.stage !== 'preview' || offline() || pending()) return;
      var current = guard();
      var owner = ctx.getAccount();
      var mapping = {};
      unknownNames().forEach(function (item) {
        var c = state.choices[item.raw];
        mapping[item.raw] = c.skip ? { skip: true } : c.create ? { create: c.create } : { exerciseId: c.exerciseId };
      });
      var body = JSON.stringify({ mapping: mapping, remember: true, skipDuplicates: state.skipDuplicates });
      state.stage = 'committing';
      state.error = '';
      render();
      say('thinking', 'Guardando seus treinos…');
      var path = 'import/workouts/' + encodeURIComponent(state.preview.importId) + '/commit';
      ctx.standaloneRequest(path, 'POST', body, owner).then(function (result) {
        if (!current()) return;
        state.stage = 'done';
        state.result = result;
        state.preview = null;
        ctx.onHistoryChanged(owner);
        render();
        say('happy', 'Seu histórico chegou.');
        loadImports();
      }).catch(function (err) {
        if (!current() || authFailed(err)) return;
        var code = err && err.code;
        state.stage = code === 'import_not_found' ? 'start' : 'preview';
        forget('error');
        state.error = COMMIT_ERRORS[code] || 'Não consegui importar agora. Tente de novo: nada é duplicado.';
        render();
        say('alert', state.error);
      });
    }

    function undo(importId) {
      if (state.undoing || offline()) return;
      var current = guard();
      var owner = ctx.getAccount();
      state.undoing = importId;
      state.importsError = '';
      render();
      ctx.standaloneRequest('import/' + encodeURIComponent(importId), 'DELETE', undefined, owner).then(function () {
        if (!current()) return;
        state.undoing = '';
        state.confirmUndo = '';
        state.imports = (state.imports || []).filter(function (i) { return i.importId !== importId; });
        if (state.stage === 'done') state.stage = 'start';
        ctx.onHistoryChanged(owner);
        render();
        say('idle', 'Importação desfeita.');
      }).catch(function (err) {
        if (!current() || authFailed(err)) return;
        state.undoing = '';
        forget('importsError');
        state.importsError = 'Não consegui desfazer agora. Tente de novo.';
        render();
      });
    }

    /* screen ---------------------------------------------------------------------------------- */

    function startPanel(off) {
      var reading = state.stage === 'reading';
      var input = h('input', {
        id: 'import-file', class: 'import-file', type: 'file', accept: '.csv,text/csv', disabled: reading || off,
        onchange: function () {
          var file = input.files && input.files[0];
          input.value = '';
          pickFile(file);
        },
      });
      var unit = h('select', {
        id: 'import-unit', class: 'import-select', disabled: reading,
        onchange: function () { state.unit = unit.value === 'lb' ? 'lb' : 'kg'; },
      }, h('option', { value: 'kg', text: 'Quilos (kg)' }), h('option', { value: 'lb', text: 'Libras (lb)' }));
      unit.value = state.unit;
      return h('div', { class: 'import-start' },
        h('h2', { class: 'import-title', text: 'Onde exportar' }),
        h('ul', { class: 'import-steps' },
          h('li', { text: 'Hevy: Perfil → Ajustes → Export & Import Data → Export Workouts.' }),
          h('li', { text: 'Strong: Perfil → Ajustes → Export Strong Data.' })),
        h('label', { class: 'import-label', for: 'import-unit', text: 'Se o arquivo do Strong não disser a unidade' }),
        unit,
        h('label', { class: 'import-label', for: 'import-file', text: 'Arquivo CSV (até 5 MB)' }),
        input,
        reading ? h('p', { class: 'hint', role: 'status', text: 'Lendo o arquivo…' }) : null);
    }

    function previewPanel(off) {
      var preview = state.preview;
      var unknown = unknownNames();
      var known = preview.exercises.length - unknown.length;
      var left = pending();
      var total = newCount();
      var committing = state.stage === 'committing';
      var skipped = skippedText(preview.skipped);
      var repeated = null;
      if (preview.duplicates) {
        var box = h('input', {
          type: 'checkbox', id: 'import-skip-duplicates',
          onchange: function () { state.skipDuplicates = !!box.checked; render(); },
        });
        box.checked = state.skipDuplicates;
        repeated = h('label', { class: 'import-check' }, box, h('span', { text: 'Pular os que parecem repetidos' }));
      }
      return h('div', { class: 'import-preview' },
        h('p', { class: 'import-summary', text: summaryText(preview) }),
        skipped ? h('p', { class: 'hint', text: skipped }) : null,
        known ? h('p', { class: 'hint', text: count(known, 'nome reconhecido', 'nomes reconhecidos') + ' automaticamente.' }) : null,
        unknown.length ? h('h2', { class: 'import-title', text: 'Nomes para conferir' }) : null,
        unknown.length ? h('ul', { class: 'import-names' }, unknown.map(nameRow)) : null,
        repeated,
        h('p', { class: 'hint', text: 'Treinos importados não contam pontos na liga.' }),
        h('button', {
          type: 'button', class: 'btn-primary btn-block import-confirm',
          disabled: committing || off || left > 0 || total === 0,
          'aria-busy': committing ? 'true' : null,
          text: committing ? 'Importando…' : total ? 'Importar ' + count(total, 'treino', 'treinos') : 'Nada novo para importar',
          onclick: commit,
        }),
        h('button', {
          type: 'button', class: 'btn-text import-cancel', disabled: committing, text: 'Escolher outro arquivo',
          onclick: function () { state.stage = 'start'; state.preview = null; state.error = ''; render(); },
        }));
    }

    function donePanel() {
      var r = state.result;
      var parts = [count(r.imported, 'treino importado', 'treinos importados')];
      if (r.skippedDuplicates) parts.push(count(r.skippedDuplicates, 'repetido pulado', 'repetidos pulados'));
      if (r.createdExercises) parts.push(count(r.createdExercises, 'exercício criado', 'exercícios criados'));
      return h('div', { class: 'import-done', role: 'status' },
        h('h2', { class: 'import-title', text: 'Pronto' }),
        h('p', { class: 'import-summary', text: parts.join(' · ') }));
    }

    /** Spoken once through the app's fixed live region (ctx.announce, one slot per key). */
    function announce(key, text) {
      if (typeof ctx.announce === 'function') ctx.announce(text, 'import:' + key);
    }

    /** Forgets a slot right before its message is set, so the same text twice is read twice. */
    function forget(key) {
      if (typeof ctx.forgetAnnouncement === 'function') ctx.forgetAnnouncement('import:' + key);
    }

    function recentPanel(off) {
      var items = state.imports || [];
      announce('importsError', state.importsError);
      if (!items.length && !state.importsError) return null;
      return h('div', { class: 'import-recent' },
        h('h2', { class: 'import-title', text: 'Importações recentes' }),
        state.importsError ? h('p', { class: 'hint warn', text: state.importsError }) : null,
        h('ul', { class: 'import-list' }, items.map(function (item) {
          var busy = state.undoing === item.importId;
          var confirming = state.confirmUndo === item.importId;
          return h('li', { class: 'import-item' },
            h('span', {
              class: 'import-item-text',
              text: (sourceLabel(item.format) || 'CSV') + ' · ' + count(item.workouts, 'treino', 'treinos') + periodText(item.dateRange),
            }),
            h('button', {
              type: 'button', class: 'btn-text danger import-undo', disabled: off || !!state.undoing,
              text: busy ? 'Desfazendo…' : confirming ? 'Confirmar: desfazer' : 'Desfazer importação',
              onclick: function () {
                if (confirming) { undo(item.importId); return; }
                state.confirmUndo = item.importId;
                render();
              },
            }));
        })));
    }

    function render() {
      ctx.onBusyChange();
      if (S.screen !== 'import') return;
      var off = offline();
      announce('offline', off ? OFFLINE_HINT : '');
      announce('error', state.error);
      var body = state.stage === 'preview' || state.stage === 'committing' ? previewPanel(off)
        : state.stage === 'done' ? donePanel() : startPanel(off);
      els.view.replaceChildren(h('section', { class: 'standalone-panel import-screen', 'aria-label': ENTRY_TITLE },
        h('div', { class: 'profile-head' },
          h('h1', { class: 'view-title', text: ENTRY_TITLE }),
          h('button', {
            type: 'button', class: 'btn-soft profile-back-btn', disabled: state.stage === 'committing', text: 'Voltar',
            onclick: ctx.openProfile,
          })),
        off ? h('p', { class: 'hint warn', text: OFFLINE_HINT }) : null,
        state.error ? h('p', { class: 'errors', text: state.error }) : null,
        body,
        recentPanel(off)));
    }

    return {
      renderEntry: renderEntry,
      render: render,
      open: open,
      isBusy: isBusy,
      resetState: resetState,
    };
  }

  var api = { create: create, sourceLabel: sourceLabel, summaryText: summaryText, MAX_BYTES: MAX_BYTES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ShapeImportUI = api;
})(typeof window !== 'undefined' ? window : globalThis);
