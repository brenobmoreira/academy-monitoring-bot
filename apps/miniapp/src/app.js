/**
 * Shape mini app: DOM, Telegram glue and the mascot. Classic script; pure logic lives in core.js
 * (global ShapeCore). Both launch modes review the same workout payload before submitting it.
 */
(function () {
  'use strict';

  // Older Android/iOS WebViews lack replaceChildren; everything else used here is older than it.
  if (!Element.prototype.replaceChildren) {
    Element.prototype.replaceChildren = function () {
      while (this.firstChild) this.removeChild(this.firstChild);
      for (var i = 0; i < arguments.length; i++) {
        var c = arguments[i];
        this.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      }
    };
  }

  var C = window.ShapeCore;
  var V = window.ShapeVoice || null;
  var VS = window.ShapeVoiceStub || null;
  var Photo = window.ShapePhoto || null;
  function isStandaloneMode() {
    var bySearch = typeof URLSearchParams === 'function'
      ? new URLSearchParams(location.search).get('mode') === 'standalone'
      : /(?:^|[?&])mode=standalone(?:&|$)/.test(location.search);
    if (bySearch) return true;
    try {
      return !!document.querySelector('meta[name="shape-mode"][content="standalone"]');
    } catch (e) {
      return Array.prototype.some.call(document.querySelectorAll('meta'), function (m) {
        return m.getAttribute('name') === 'shape-mode' && m.getAttribute('content') === 'standalone';
      });
    }
  }
  var standalone = isStandaloneMode();
  var tg = !standalone && window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  var launch = C.parseHash(location.hash, location.search);
  // KeyboardButton launches (the ones sendData needs) get an EMPTY initData, so "inside Telegram"
  // comes from the platform the SDK detected or from Telegram's tgWebApp* launch params.
  var inTelegram = !standalone && !!((tg && tg.platform && tg.platform !== 'unknown') || launch.telegram);
  var LEGACY_DRAFT_KEY = 'shape-miniapp:draft:v1';
  var PASSWORD_WHITESPACE_MSG = 'A senha não pode começar nem terminar com espaços.';
  var storage = null;
  try { storage = window.localStorage; } catch (e) { storage = null; }
  var store = null; // C.draftStore, once the catalog (client) is known

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    banner: $('preview-banner'), coach: $('coach'), shape: $('shape'), say: $('say'), restBar: $('rest-bar'), tabs: document.querySelectorAll('.tab'),
    tabBar: document.querySelector('.tabs'), dates: $('dates'), view: $('view'),
    voicePanel: $('voice-panel'), review: $('review'),
    dock: $('dock'), dockRow: $('dock-row'), dockPrimary: $('dock-primary'), dockSecondary: $('dock-secondary'), dockMic: $('dock-mic'),
    sheet: $('sheet'), backdrop: $('sheet-backdrop'),
  };

  // Quick guides ("?" buttons). h, openSheet and closeSheet are hoisted function declarations.
  var guides = window.ShapeGuides ? window.ShapeGuides.create({
    h: h,
    openSheet: openSheet,
    closeSheet: closeSheet,
    // Half sets for secondary muscles come from the SQLite backend only (not Telegram/Sheets).
    countsSecondary: function () { return hasFeature('progress'); },
  }) : null;
  function guideHelp(id) { return guides ? guides.helpButton(id) : null; }

  var S = {
    catalog: null,
    view: 'workout',
    screen: 'form',
    reviewView: '',
    today: '',
    dates: [],
    showErrors: false,
    focus: null,
    // One form per (date, session): {complete, cards}. Only the visible one is sent.
    workout: { date: '', session: '', forms: {} },
    food: { date: '', meal: '', items: [], mode: 'food', compose: null, waterAdd: 0, waterId: '', waterLegacyL: null },
    sheetOpen: false,
    bodyOpen: false, // the week's muscle map on the workout form
    sessionPickerOpen: false, // the workout session selector drawer
    profile: null,
    capabilities: null,
  };

  /* helpers ---------------------------------------------------------------------------------- */

  function h(tag, attrs) {
    var el = document.createElement(tag);
    var a = attrs || {};
    Object.keys(a).forEach(function (k) {
      var v = a[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  /** Shared sliding indicator for segmented controls (src/seg-pill.js); a no-op without it. */
  function segPill(el, key) {
    if (window.ShapeSegPill && typeof window.ShapeSegPill.attach === 'function') window.ShapeSegPill.attach(el, key);
    return el;
  }
  function append(el, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) { child.forEach(function (c) { append(el, c); }); return; }
    el.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }

  var ICONS = {
    repeat: '<path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.5"/><path d="M20 4v4.5h-4.5"/><path d="M20 12a8 8 0 0 1-13.7 5.6L4 15.5"/><path d="M4 20v-4.5h4.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M12 17v4M8 21h8"/>',
    star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" fill="currentColor" stroke="none"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    drop: '<path d="M12 2.7 6.3 8.4a8 8 0 1 0 11.4 0L12 2.7z"/>',
    swap: '<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>',
    volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
    volumeOff: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  };
  function icon(name) {
    var span = document.createElement('span');
    span.className = 'ic';
    span.setAttribute('aria-hidden', 'true');
    // Constant markup only (never user text).
    span.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + '</svg>';
    var svg = span.firstChild;
    if (svg && svg.setAttribute) svg.setAttribute('aria-hidden', 'true');
    return svg;
  }

  function haptic(kind) {
    if (!tg || !tg.HapticFeedback || !versionAtLeast('6.1')) return;
    try {
      if (kind === 'select') tg.HapticFeedback.selectionChanged();
      else if (kind === 'error' || kind === 'success' || kind === 'warning') tg.HapticFeedback.notificationOccurred(kind);
      else tg.HapticFeedback.impactOccurred(kind || 'light');
    } catch (e) { /* older client */ }
  }
  function versionAtLeast(v) {
    try { return !!(tg && tg.isVersionAtLeast && tg.isVersionAtLeast(v)); } catch (e) { return false; }
  }

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function capFirst(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; }
  function dateLabel(key) {
    var opt = S.dates.filter(function (d) { return d.key === key; })[0];
    return (opt ? opt.label + ', ' : '') + C.weekday(key) + ' ' + C.shortDate(key);
  }

  /* Shape (mascot) --------------------------------------------------------------------------- */

  // Artwork stays swappable; context/reaction decisions come from ShapeCore.
  var Avatar = window.ShapeAvatar;
  var MM = window.MuscleMotion || null; // progressive enhancement – absent = no-op
  var Body = window.ShapeBody || null; // the muscle map (src/body.js); the page works without it
  var Stroll = window.ShapeStroll || null; // Ember's stroll between exercises (src/stroll.js); optional
  var ShareCard = window.ShapeShareCard || null; // Shareable Ember PNG cards (src/share-card.js); optional
  var ProgressPhotos = window.ShapeProgressPhotos || null; // Private photos (src/progress-photos.js); PWA only
  if (Avatar) Avatar.mount(els.shape, els.say);
  if (MM && typeof MM.attachLife === 'function') {
    try { MM.attachLife(els.shape); } catch (e) { /* ignore */ }
  }
  if (Avatar && Avatar.intro) Avatar.intro('Abrindo sua ficha', standalone); // lands in the header on the first say()

  function nowMs() {
    return typeof window.__shapeNow === 'function' ? window.__shapeNow() : Date.now();
  }

  // Rest state stays separate from drafts and sendData payloads.
  var rest = {
    active: false, completed: false, alertActive: false, totalMs: 0, endAt: 0, label: '', warned10: false,
    timer: null, lastShownSec: -1, timeEl: null, labelEl: null, soundBtn: null, wakeBtn: null,
    alertEl: null, alertTextEl: null,
  };
  var restStorageKey = 'shape-standalone:rest:v1';
  var REST_SOUND_KEY = 'shape-rest:sound:v1';
  var REST_WAKELOCK_KEY = 'shape-rest:wakelock:v1';
  var REST_STALE_ALERT_MS = 15000;
  var restPageSuspended = false;
  var restCachedAccount = false;
  var restWriteFailed = false;
  var restAudioCtx = null;
  var restWakeLock = null;
  var restWakeLockPending = false;
  var restWakeLockGen = 0;
  var restWakeLockReacquire = false;

  function readRestPref(key, fallback) {
    if (!storage) return fallback;
    try {
      var v = storage.getItem(key);
      if (v === 'on') return true;
      if (v === 'off') return false;
      return fallback;
    } catch (e) { return fallback; }
  }
  function writeRestPref(key, enabled) {
    if (!storage) return;
    try { storage.setItem(key, enabled ? 'on' : 'off'); } catch (e) {
      // Both delivery preferences default to off, including when quota is exhausted.
      if (!enabled && /^shape:rest-(notice|push):/.test(key)) localWrite(key, null);
    }
  }
  var restSoundEnabled = readRestPref(REST_SOUND_KEY, true);
  var restWakeLockEnabled = readRestPref(REST_WAKELOCK_KEY, false);

  function syncForm(extra) {
    if (!Avatar || !Avatar.setForm) return;
    var ctx = {
      view: S.view,
      screen: sending ? 'sent' : S.screen,
      dozing: !!(Avatar.dozing && Avatar.dozing()),
      resting: rest.active,
      intro: !S.catalog,
    };
    if (extra) Object.keys(extra).forEach(function (k) { ctx[k] = extra[k]; });
    var nextForm = (ctx.screen === 'onboarding' || ctx.screen === 'profile' || ctx.screen === 'plan_editor' || ctx.screen === 'progress' || ctx.screen === 'custom_foods' || ctx.screen === 'leagues' || ctx.screen === 'import' || ctx.screen === 'plan_share') ? 'base'
      : Avatar.formFor ? Avatar.formFor(ctx)
        : (ctx.dozing ? 'descanso' : (ctx.screen === 'review' || ctx.screen === 'sent') ? 'revisao'
          : ctx.resting ? 'descanso'
            : ctx.intro ? 'base' : ctx.view === 'workout' ? 'treino' : ctx.view === 'food' ? 'refeicao'
              : ctx.view === 'water' ? 'agua' : 'base');
    var currentForm = els.shape && els.shape.getAttribute ? els.shape.getAttribute('data-form') : null;
    if (MM && typeof MM.morph === 'function' && currentForm !== nextForm) {
      try { MM.morph(els.shape, nextForm); } catch (e) { Avatar.setForm(nextForm); }
    } else {
      Avatar.setForm(nextForm);
    }
  }
  syncForm({ intro: true });

  function syncCoachHeight() {
    var rootStyle = document.documentElement && document.documentElement.style;
    if (!els.coach || !rootStyle) return;
    var safeTopPx = 0;
    if (!els.banner || els.banner.hidden) {
      try {
        var cs = typeof getComputedStyle === 'function' ? getComputedStyle(els.coach) : null;
        var padTop = cs ? parseFloat(cs.paddingTop) : NaN;
        if (Number.isFinite(padTop)) safeTopPx = Math.max(0, padTop - 6);
      } catch (e) { safeTopPx = 0; }
    }
    var h = Math.max(60, Math.ceil((els.coach.offsetHeight || 0) - safeTopPx));
    if (h > 60) {
      if (typeof rootStyle.setProperty === 'function') rootStyle.setProperty('--coach-h', h + 'px');
    } else if (typeof rootStyle.removeProperty === 'function') {
      rootStyle.removeProperty('--coach-h');
    }
  }
  if (typeof ResizeObserver === 'function' && els.coach) {
    try {
      var coachRo = new ResizeObserver(syncCoachHeight);
      try { coachRo.observe(els.coach, { box: 'border-box' }); }
      catch (e1) { coachRo.observe(els.coach); }
    } catch (e2) { /* ignore unsupported observer */ }
  }

  function say(mood, text) {
    if (!Avatar) { if (text) els.say.textContent = text; syncCoachHeight(); return; }
    var wasDozing = Avatar.dozing && Avatar.dozing();
    if (Avatar.setDozing) Avatar.setDozing(false);
    if (wasDozing) syncForm();
    Avatar.setMood(mood);
    Avatar.say(text);
    els.say.scrollTop = 0;
    syncCoachHeight();
  }

  var tipTap = 0, tipKey = '', focusedCard = null, gazeTarget = null, idleTimer = null;
  var observedForm = null, observedCards = [];

  function currentPlan() {
    return S.catalog ? S.catalog.plan.filter(function (row) { return row.s === S.workout.session; }) : [];
  }

  function pulsoContext() {
    if (S.reviewView === 'water') {
      if (S.food.waterLegacyL !== null) {
        return { view: 'water', waterTotal: S.food.waterLegacyL };
      }
      var known = S.food.waterRestored ? null : loggedWater(S.food.date);
      return {
        view: 'water',
        waterDeltaL: S.food.waterAdd || 0,
        waterTotal: known !== null ? Math.round((known + (S.food.waterAdd || 0)) * 1000) / 1000 : null,
      };
    }
    var compose = S.food.compose;
    return { view: S.view, cards: S.catalog && S.workout.session ? cards() : [], cardIndex: focusedCard, plan: currentPlan(),
      items: S.food.items, compose: compose && S.food.mode === 'description'
        ? { kind: 'description', description: compose.description, qty: compose.dqty } : null };
  }

  function react(reaction) {
    if (!reaction) return;
    say(reaction.mood, reaction.line);
    if (Avatar && Avatar.pulse) Avatar.pulse(reaction.pulse);
    if (reaction.pulse === 'full') choreograph('milestone');
    else if (reaction.pulse === 'celebrate') choreograph('proud');
    else if (reaction.pulse === 'nod') choreograph('acknowledge');
  }

  function glance(target) {
    gazeTarget = target;
    if (Avatar && Avatar.glance) Avatar.glance(target);
    if (MM && typeof MM.anticipateLook === 'function' && els.shape) {
      try { MM.anticipateLook(els.shape, target); } catch (e) { /* ignore */ }
    }
  }

  function choreograph(name, target, opts) {
    if (!MM || typeof MM.playSequence !== 'function' || !els.shape) return null;
    try {
      return MM.playSequence(els.shape, name, Object.assign({ target: target || gazeTarget }, opts || {}));
    } catch (e) { return null; }
  }

  function perch(target, opts) {
    if (Avatar && typeof Avatar.perch === 'function') {
      try { Avatar.perch(target, opts); } catch (e) { /* ignore */ }
    }
  }

  function wake() {
    var wasDozing = Avatar && Avatar.dozing && Avatar.dozing();
    if (Avatar && Avatar.setDozing) Avatar.setDozing(false);
    if (wasDozing) {
      syncForm();
      if (gazeTarget && Avatar.glance) Avatar.glance(gazeTarget);
    }
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function restIdle() {
      if (C.pulsoDozing(C.PULSO_IDLE_MS, !S.catalog || sending || reviewTimer !== null || S.sheetOpen || rest.active || isVoiceActive())) {
        if (Avatar && Avatar.setDozing) Avatar.setDozing(true);
        syncForm();
      } else idleTimer = setTimeout(restIdle, C.PULSO_IDLE_MS);
    }, C.PULSO_IDLE_MS);
  }

  els.shape.addEventListener('pointerdown', function (e) { e.preventDefault(); }); // keep the typing field focused
  els.shape.addEventListener('click', function () {
    wake();
    if (S.screen === 'onboarding') {
      var guide = $('guide-help');
      if (guide) guide.click();
      return;
    }
    perch(null);
    if (openShaping()) return;
    var context = pulsoContext(), key = C.pulsoTips(context).join('\n');
    if (key !== tipKey) { tipKey = key; tipTap = 0; }
    react(C.pulsoTip(context, tipTap++));
  });
  function nextExerciseIndex(list) {
    var current = focusedCard !== null && list[focusedCard];
    if (current && current.open && cardUnfinished(current)) return focusedCard;
    var idx = list.findIndex(function (c) { return c.open && cardUnfinished(c); });
    return idx >= 0 ? idx : list.findIndex(cardUnfinished);
  }

  // Resume from the account's existing drafts. No second copy of health data,
  // no background requests, and no shortcut that submits or changes a record.
  function openShaping() {
    var owner = account, screen = S.screen, view = S.view, generation = sessionGen;
    var weekAvailable = S.catalog && hasFeature('shapingWeek') && hasFeature('progress') && window.ShapeWeek && !S.catalog.view;
    function available() {
      return standalone && owner && owner === account && generation === sessionGen && S.catalog && screen === S.screen && view === S.view &&
        !standaloneBusy && !pending && !nutritionSubmitting && !isVoiceActive() &&
        !isStrollActive() && reviewTimer === null && !rest.alertActive;
    }
    if (!available() || S.sheetOpen || (screen !== 'form' && screen !== 'progress')) return false;
    var active = document.activeElement;
    if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return false;
    var panel = h('div', { class: 'shaping-help' });
    function line(text) { panel.appendChild(h('p', { text: text })); }
    function action(label, run) {
      panel.appendChild(h('button', {
        type: 'button', class: 'btn-soft', text: label,
        onclick: function () {
          if (!S.sheetOpen || !isElementConnected(panel)) return;
          closeSheet();
          if (available()) run();
        },
      }));
    }
    function reveal(node) {
      if (!node || !isElementConnected(node)) return;
      if (node.focus) node.focus();
      scrollInto(node, 'center');
    }
    if (screen === 'progress') {
      var week = $('progress-week');
      line(week ? week.textContent : 'Escolha o período para consultar sua evolução.');
      var period = els.view.querySelector('.p5-period-row');
      if (period) line('O período muda as semanas e o mapa de registros. Medidas e recordes usam todo o histórico.');
      if ($('checkin-weight')) action('Registrar medidas', function () { reveal($('checkin-weight')); });
      if ($('progress-records')) action('Ver recordes', function () { reveal($('progress-records')); });
    } else if (view === 'workout' && S.workout.session && cards().length) {
      var list = cards();
      var i = nextExerciseIndex(list);
      var card = list[i];
      if (card) {
        var count = doneSets(card), planned = targetRows(card);
        line(card.name + ' · ' + (planned ? count + ' de ' + planned + ' séries' : plural(count, 'série', 'séries')));
        var next = nextWorkSetIndex(card);
        if (next >= 0) {
          var hint = workHint(card, next, C.parseLastWork(card.l) || []);
          if (hint) line('Referência para a série ' + (next + 1) + ': ' + C.describeSet({
            kg: hint.kg, reps: hint.reps, rir: C.parseDecimal(hint.rir),
          }) + '.');
          action('Ir para a série ' + (next + 1), function () {
            if (cards()[i] !== card) return;
            if (!card.open) cardEls[i].querySelector('.card-head').click();
            if (next < card.sets.length) focusCardSetField(i, next, firstInvalidFieldOffset(card.sets[next]));
            else {
              var pill = cardEls[i]._trail.querySelector('.is-current');
              if (pill) pill.click();
            }
          });
        }
        if (card.l) action('Consultar última sessão', function () { openExerciseHistory(card.name); });
      } else line('Você preencheu todos os exercícios da ficha.');
      if (list.some(function (c) { return doneSets(c) > 0; })) action('Revisar treino', goReview);
    } else if (view === 'food' && $('daily-balance')) {
      var meal = S.food;
      line(meal.meal ? meal.meal + ' · ' + plural(meal.items.length, 'item', 'itens') + ' no prato' :
        'Escolha a refeição para organizar seu registro.');
      if (!meal.meal) action('Escolher refeição', function () {
        var choices = $('meal-choices');
        if (choices) reveal(choices.querySelector('button'));
      });
      if ($('meal-search')) action('Buscar alimento', function () { reveal($('meal-search')); });
      action('Ver saldo e água', function () { reveal($('daily-balance')); });
    } else if (weekAvailable) {
      line('Quer conferir o que ficou registrado na semana?');
    } else return false;
    if (weekAvailable) action('Como foi minha semana?', function () {
      var key = 'shape:week-focus:' + encodeURIComponent(owner);
      var currentDraft = S.workout.forms[formKey(S.workout.date, S.workout.session)];
      window.ShapeWeek.open({
        h: h,
        open: function (title, content) { openSheet(title, content); sheetOpener = els.shape; },
        close: closeSheet, auth: handleSessionError,
        current: function (node) {
          return S.sheetOpen && isElementConnected(node) && available() && currentCatalogOwner(owner, generation);
        },
        fetch: function () {
          if (navigator.onLine === false) return Promise.resolve(null);
          return standaloneRequest('shaping/week', 'GET', undefined, owner);
        },
        read: function () { return localRead(key) || ''; },
        write: function (topic) { localWrite(key, topic || null); return localRead(key) || ''; },
        draft: {
          training: !!(currentDraft && currentDraft.cards.some(function (c) { return !C.cardIsEmpty(c); })),
          food: !!(S.food && S.food.items && S.food.items.length),
        },
        go: function (where) {
          closeSheet();
          if (!available()) return;
          if (where === 'progress') {
            if (S.screen !== 'progress') phase5.openProgressScreen();
            else reveal($('progress-week'));
            return;
          }
          if (S.screen !== 'form') showForm();
          if (S.view !== (where === 'food' ? 'food' : 'workout')) $(where === 'food' ? 'tab-food' : 'tab-workout').click();
          else if (where === 'food') reveal($('meal-plate-title') || $('meal-search'));
          else reveal($('daily-entry'));
        },
      });
    });
    if (screen !== 'form' || view !== 'workout') {
      var draft = S.workout.forms[formKey(S.workout.date, S.workout.session)];
      if (draft && draft.cards.some(function (c) { return !C.cardIsEmpty(c); })) {
        action('Retomar ' + S.workout.session + ' · ' + C.shortDate(S.workout.date), function () {
          if (draft !== S.workout.forms[formKey(S.workout.date, S.workout.session)]) return;
          $('tab-workout').click();
          var idx = nextExerciseIndex(draft.cards);
          if (idx < 0 || !cardEls[idx] || S.view !== 'workout') return;
          var head = cardEls[idx].querySelector('.card-head');
          if (!draft.cards[idx].open) head.click();
          reveal(cardEls[idx].querySelector('.card-head'));
        });
      }
    }
    if (screen === 'form') action('Mais uma dica', function () { react(C.pulsoTip(pulsoContext(), tipTap++)); });
    panel.appendChild(h('button', { type: 'button', class: 'btn-text', text: 'Fechar', onclick: closeSheet }));
    openSheet('Shaping', panel);
    sheetOpener = els.shape;
    return true;
  }
  document.addEventListener('pointerdown', wake);
  document.addEventListener('keydown', wake);
  document.addEventListener('input', wake);
  document.addEventListener('scroll', function () { if (gazeTarget) glance(gazeTarget); }, true);
  if (window.addEventListener) window.addEventListener('resize', function () { if (gazeTarget) glance(gazeTarget); });
  wake();

  /** A large Shape for empty, error and success states (its own, independent mood and form). */
  function mascot(mood, title, text, formName) {
    var f = formName || 'base';
    var box = Avatar ? Avatar.create(mood, f) : h('div', { class: 'shape' });
    if (box && box.setAttribute && !box.getAttribute('data-form')) box.setAttribute('data-form', f);
    return h('div', { class: 'mascot-scene' }, box, h('p', {}, title ? h('b', { text: title }) : null, text));
  }

  /** Motion is decoration (src/motion.js): a missing or failing call changes nothing. */
  function motion(name) {
    var M = window.ShapeMotion;
    if (!M || typeof M[name] !== 'function') return null;
    try { return M[name].apply(M, Array.prototype.slice.call(arguments, 1)); } catch (e) { return null; }
  }
  function scrollInto(el, block) {
    if (!el || typeof el.scrollIntoView !== 'function') return;
    var smooth = !!(window.ShapeMotion && typeof window.ShapeMotion.enabled === 'function' && window.ShapeMotion.enabled());
    el.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: block || 'center' });
  }
  /** Run a re-render that drops `el`: its ghost fades out and what was below closes the gap. */
  function dropping(el, fn) {
    var after = motion('leave', el, els.view);
    fn();
    if (after) after();
  }
  /** "This needs a fix": shake the target; Shape shakes too (setMood only does it on a mood change). */
  function nudge(target) {
    motion('shake', target);
    if (Avatar && Avatar.pulse && Avatar.mood() === 'alert') Avatar.pulse('no');
  }

  /** Resolve the core's first error to a visible field, without moving keyboard focus. */
  function errorTarget(error, composerOnly) {
    var container = els.view, path = error.path || '';
    if (error.card !== undefined) {
      container = cardEls[error.card] || els.view;
      path = path.replace(/^exercises\[\d+\]\./, '');
    } else if (error.item !== undefined) {
      return els.view.querySelectorAll('.plate-item')[error.item] || els.view;
    } else if (path === 'date') return els.dates;
    else if (path === 'session') return els.view.querySelector('.chip-row');
    else if (path === 'meal') return els.view.querySelector('.chip-row, .chip-wrap');
    if (composerOnly) container = els.view.querySelector('.panel') || els.view;
    var fields = container.querySelectorAll('input');
    var texts = container.querySelectorAll('textarea');
    var candidates = Array.prototype.slice.call(fields).concat(Array.prototype.slice.call(texts));
    return candidates.filter(function (field) { return field.getAttribute('data-error-path') === path; })[0] || container;
  }

  /** A work set that counts: kg and reps in range. */
  function setDone(s) {
    return C.workSetDone(s);
  }
  function doneSets(card) { return C.filledSets(card).filter(setDone).length; }

  /* rest timer ------------------------------------------------------------------------------- */

  function restAnchor() {
    if (els.dates && els.dates.parentNode) return els.dates;
    if (els.view && els.view.parentNode) return els.view;
    if (els.tabBar && els.tabBar.parentNode) return els.tabBar;
    return null;
  }

  function ensureRestBar() {
    var anchor = restAnchor();
    if (els.restBar || !anchor || !anchor.parentNode) return els.restBar;
    var bar = h('div', { class: 'rest-bar', id: 'rest-bar', hidden: true });
    bar.hidden = true;
    anchor.parentNode.insertBefore(bar, anchor);
    els.restBar = bar;
    return bar;
  }

  function ensureRestAlert() {
    var anchor = restAnchor();
    if (rest.alertEl || !anchor || !anchor.parentNode) return rest.alertEl;
    var textEl = h('span', { class: 'rest-alert-text', text: '' });
    var dismissBtn = h('button', {
      type: 'button',
      class: 'rest-alert-dismiss',
      'aria-label': 'Dispensar aviso de descanso',
      text: 'Ok',
      onclick: function () { clearRestAlert(); },
    });
    var alertEl = h('div', {
      class: 'rest-alert',
      id: 'rest-alert',
      role: 'status',
      'aria-live': 'polite',
      hidden: true,
    }, textEl, dismissBtn);
    alertEl.hidden = true;
    anchor.parentNode.insertBefore(alertEl, anchor);
    rest.alertEl = alertEl;
    rest.alertTextEl = textEl;
    return alertEl;
  }

  function showRestAlert(label) {
    var alertEl = ensureRestAlert();
    rest.alertActive = true;
    if (els.shape && els.shape.classList) els.shape.classList.add('is-rest-done');
    if (els.shape && els.shape.parentNode && els.shape.parentNode.classList) {
      els.shape.parentNode.classList.add('is-rest-done');
    }
    if (alertEl && rest.alertTextEl) {
      alertEl.hidden = false;
      rest.alertTextEl.textContent = '';
      rest.alertTextEl.textContent = 'Hora da próxima série!' + (label ? ' · ' + label : '');
    }
  }

  function clearRestAlert() {
    if (!rest.alertActive) return;
    rest.alertActive = false;
    if (els.shape && els.shape.classList) els.shape.classList.remove('is-rest-done');
    if (els.shape && els.shape.parentNode && els.shape.parentNode.classList) {
      els.shape.parentNode.classList.remove('is-rest-done');
    }
    if (rest.alertEl) rest.alertEl.hidden = true;
    if (rest.alertTextEl) rest.alertTextEl.textContent = '';
  }

  function getRestAudioContext() {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (typeof Ctx !== 'function') return null;
    try {
      if (!restAudioCtx || restAudioCtx.state === 'closed') restAudioCtx = new Ctx();
      return restAudioCtx;
    } catch (e) { return null; }
  }

  function unlockRestAudio() {
    if (!restSoundEnabled) return;
    var ctx = getRestAudioContext();
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        var p = ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      }
    } catch (e) { /* silent fallback */ }
  }

  function playRestBeep() {
    if (!restSoundEnabled) return;
    var ctx = getRestAudioContext();
    if (!ctx || typeof ctx.createOscillator !== 'function' || typeof ctx.createGain !== 'function') return;
    try {
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        var p = ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      }
      var now = typeof ctx.currentTime === 'number' ? ctx.currentTime : 0;
      var pulses = [
        { start: now, freq: 880, dur: 0.14 },
        { start: now + 0.2, freq: 1174.66, dur: 0.18 },
      ];
      pulses.forEach(function (tone) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = 'sine';
        if (osc.frequency && typeof osc.frequency.setValueAtTime === 'function') {
          osc.frequency.setValueAtTime(tone.freq, tone.start);
        } else if (osc.frequency) {
          osc.frequency.value = tone.freq;
        }
        if (gain.gain && typeof gain.gain.setValueAtTime === 'function') {
          gain.gain.setValueAtTime(0.001, tone.start);
          if (typeof gain.gain.exponentialRampToValueAtTime === 'function') {
            gain.gain.exponentialRampToValueAtTime(0.18, tone.start + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, tone.start + tone.dur);
          } else {
            gain.gain.setValueAtTime(0.18, tone.start + 0.02);
            gain.gain.setValueAtTime(0.001, tone.start + tone.dur);
          }
        }
        osc.connect(gain);
        if (ctx.destination) gain.connect(ctx.destination);
        osc.start(tone.start);
        osc.stop(tone.start + tone.dur + 0.01);
      });
    } catch (e) { /* silent fallback when Web Audio fails */ }
  }

  function vibrateRestDone() {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
    try { navigator.vibrate([180, 90, 180]); } catch (e) { /* ignore unsupported/blocked vibration */ }
  }

  function supportsWakeLock() {
    return typeof navigator !== 'undefined' && !!navigator.wakeLock && typeof navigator.wakeLock.request === 'function';
  }

  function releaseRestWakeLock() {
    restWakeLockGen++;
    restWakeLockReacquire = false;
    var sentinel = restWakeLock;
    restWakeLock = null;
    if (sentinel && typeof sentinel.release === 'function') {
      try {
        var p = sentinel.release();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      } catch (e) { /* ignore */ }
    }
  }

  function acquireRestWakeLock() {
    if (!rest.active || !restWakeLockEnabled || !supportsWakeLock() || document.hidden || restWakeLock) return;
    if (restWakeLockPending) {
      restWakeLockReacquire = true;
      return;
    }
    var gen = ++restWakeLockGen;
    restWakeLockPending = true;
    restWakeLockReacquire = false;
    try {
      Promise.resolve(navigator.wakeLock.request('screen')).then(function (sentinel) {
        restWakeLockPending = false;
        var stale = gen !== restWakeLockGen || !rest.active || !restWakeLockEnabled || document.hidden;
        if (stale) {
          if (sentinel && typeof sentinel.release === 'function') {
            try {
              var p = sentinel.release();
              if (p && typeof p.catch === 'function') p.catch(function () {});
            } catch (e) { /* ignore */ }
          }
          if (restWakeLockReacquire && rest.active && restWakeLockEnabled && !document.hidden && !restWakeLock) {
            restWakeLockReacquire = false;
            acquireRestWakeLock();
          }
          return;
        }
        if (!sentinel) return;
        restWakeLock = sentinel;
        if (typeof sentinel.addEventListener === 'function') {
          sentinel.addEventListener('release', function () {
            if (restWakeLock === sentinel) restWakeLock = null;
          });
        }
      }).catch(function () {
        restWakeLockPending = false;
        if (gen !== restWakeLockGen && restWakeLockReacquire && rest.active && restWakeLockEnabled && !document.hidden && !restWakeLock) {
          restWakeLockReacquire = false;
          acquireRestWakeLock();
        }
      });
    } catch (e) {
      restWakeLockPending = false;
    }
  }

  var restDelivery = standalone && window.ShapeRestDelivery;
  var restSending = Promise.resolve();
  var restReschedule = null;

  function nativeRest() { return !!(restDelivery && restDelivery.native()); }
  function pushKey() { return standaloneCapabilities && standaloneCapabilities.restPushPublicKey; }
  function pushEnabled() {
    return restDelivery && restDelivery.available(pushKey()) && readRestPref('shape:rest-push:' + account, false);
  }
  function deliveryRevoked() {
    // Permission and subscription preferences survive a reload. Capabilities
    // are fetched after the timer is restored and can be absent while offline.
    return !readRestPref('shape:rest-notice:' + account, false) || (!nativeRest() &&
      (!readRestPref('shape:rest-push:' + account, false) ||
       (window.Notification && window.Notification.permission !== 'granted') ||
       (standaloneCapabilities && !pushKey())));
  }
  function supportsRestNotice() {
    return nativeRest() || (standalone && !!window.Notification && typeof window.Notification.requestPermission === 'function' &&
      navigator.serviceWorker && typeof navigator.serviceWorker.getRegistration === 'function');
  }

  function restNoticeEnabled() {
    return supportsRestNotice() && (nativeRest() || window.Notification.permission === 'granted') &&
      readRestPref('shape:rest-notice:' + account, false);
  }

  // Per-tab snapshots survive reload. The opaque ID in localStorage also lets
  // another tab withdraw the one remote reminder for this browser session.
  function pushMarkerKey(owner) { return 'shape:rest-delivery:v1:' + owner; }
  function sharedPush(owner) {
    var marker = localRead(pushMarkerKey(owner));
    return marker && marker.loginId === activeLoginId && typeof marker.id === 'string' &&
      /^[0-9a-f]{32}$/.test(marker.id) ? marker : null;
  }
  function forgetPush(item) {
    if (!item || item.native) return;
    var marker = sharedPush(item.owner);
    if (marker && marker.id === item.id) localWrite(pushMarkerKey(item.owner), null);
  }
  function cancelDeliveryItem(item) {
    if (!item || !restDelivery) return;
    forgetPush(item);
    restDelivery.cancel(item, standaloneRequest).catch(function () { /* best effort, including offline */ });
  }
  function cancelRestDelivery() {
    clearTimeout(restReschedule);
    restReschedule = null;
    var item = rest.delivery;
    rest.delivery = null;
    cancelDeliveryItem(item);
  }
  function withdrawRestDelivery() {
    cancelRestDelivery();
    if (account && !nativeRest() && restDelivery && ownsSnapshot(localRead(sessionKey))) {
      var marker = sharedPush(account);
      if (marker) cancelDeliveryItem({ id: marker.id, owner: account, native: false });
    }
    if (rest.active && !restPageSuspended) persistRest();
  }

  function scheduleRestDelivery(adjusted) {
    cancelRestDelivery();
    if (!rest.active || !restNoticeEnabled() || (!nativeRest() && !pushEnabled())) return;
    if (adjusted && !nativeRest()) {
      restReschedule = setTimeout(function () { scheduleRestDelivery(false); }, 450);
      return;
    }
    var generation = sessionGen;
    var item;
    try {
      item = { native: nativeRest(), id: restDelivery.makeId(), owner: account, endAt: rest.endAt };
    } catch (e) { return; }
    rest.delivery = item;
    // Save the cancellation handle before dispatch, even when the acknowledgement
    // will arrive only after a reload. Do not arm a timer we cannot later identify.
    persistRest();
    // There is only one worker slot per browser, even with a countdown per
    // tab. Revoke the previous ID before we lose it to an unconfirmed request.
    if (!item.native && ownsSnapshot(localRead(sessionKey))) {
      var old = sharedPush(item.owner);
      if (old && old.id !== item.id) cancelDeliveryItem({ id: old.id, owner: item.owner, native: false });
    }
    if (restWriteFailed || !ownsSnapshot(localRead(sessionKey)) ||
        (!item.native && !localWrite(pushMarkerKey(item.owner), { id: item.id, loginId: activeLoginId }))) {
      rest.delivery = null;
      persistRest();
      if (rest.noticeStatus) rest.noticeStatus.textContent = 'Sem acesso ao armazenamento. Use o relógio do Shape.';
      return;
    }
    function current() {
      // A newer document in this tab may have skipped or replaced this break.
      var saved;
      try { saved = JSON.parse(window.sessionStorage.getItem(restStorageKey)); } catch (e) { return false; }
      if (!saved || saved.deliveryId !== item.id || saved.account !== item.owner) return false;
      var marker = !item.native && sharedPush(item.owner);
      return rest.delivery === item && generation === sessionGen && account === item.owner &&
        (item.native || (pushEnabled() && marker && marker.id === item.id)) &&
        ownsSnapshot(localRead(sessionKey)) && rest.active && rest.endAt === item.endAt && restNoticeEnabled();
    }
    // If adjustments arrive quickly only submit the latest deadline. A late acknowledgement
    // is cancelled by its own ID and cannot cancel its replacement.
    restSending = restSending.then(async function () {
      var ok = false;
      try { if (current()) ok = await restDelivery.send(item, pushKey(), standaloneRequest, current); } catch (e) { /* offline */ }
      if (ok && current()) {
        item.scheduled = true;
        if (!restPageSuspended) persistRest();
        return;
      }
      if (ok && rest.completed && rest.delivery === item) return;
      if (rest.delivery === item) {
        rest.delivery = null;
        if (rest.active && !restPageSuspended) {
          // Never put an obsolete break back after another page removed it.
          var snapshot;
          try { snapshot = JSON.parse(window.sessionStorage.getItem(restStorageKey)); } catch (e) { /* in memory only */ }
          if (snapshot && snapshot.deliveryId === item.id) persistRest();
        }
        if (item.reconnect && generation === sessionGen && account === item.owner) {
          writeRestPref('shape:rest-push:' + account, false);
          syncRestToggleButtons();
        }
        if (rest.active && generation === sessionGen && rest.noticeStatus) {
          rest.noticeStatus.textContent = item.reconnect ? 'Reconecte os avisos fora do app. O aviso local continua.' :
            'Sem aviso externo nesta pausa. Acompanhe o relógio no Shape.';
        }
      }
      // A missing native reply or a lost POST response does not imply failure.
      cancelDeliveryItem(item);
    }).catch(function () { /* never interrupt the in-app timer */ });
  }

  async function toggleRestPush() {
    var owner = account, generation = sessionGen;
    var key = 'shape:rest-push:' + owner;
    rest.pushBtn.disabled = true;
    try {
      if (pushEnabled()) {
        writeRestPref(key, false);
        withdrawRestDelivery();
      } else {
        if (!await restDelivery.subscribe(pushKey())) throw new Error();
        if (owner !== account || generation !== sessionGen || !restNoticeEnabled()) return;
        writeRestPref(key, true);
        if (!pushEnabled()) throw new Error();
        scheduleRestDelivery();
      }
      syncRestToggleButtons();
    } catch (e) {
      if (generation === sessionGen) rest.noticeStatus.textContent = 'Não foi possível ativar fora do app. O aviso local continua.';
    } finally {
      rest.pushBtn.disabled = false;
    }
  }

  async function toggleRestNotice() {
    var owner = account, generation = sessionGen;
    var key = 'shape:rest-notice:' + owner;
    rest.noticeBtn.disabled = true;
    try {
      if (restNoticeEnabled()) {
        writeRestPref(key, false);
        writeRestPref('shape:rest-push:' + owner, false);
        withdrawRestDelivery();
        if (nativeRest()) await restDelivery.command('disable');
        return;
      }
      if (nativeRest()) {
        var accepted = await restDelivery.command('enable');
        if (owner !== account || generation !== sessionGen) return;
        if (!accepted) throw new Error();
        writeRestPref(key, true);
        if (!restNoticeEnabled()) throw new Error();
        scheduleRestDelivery();
        return;
      }
      var permission = window.Notification.permission;
      if (permission === 'default') permission = await window.Notification.requestPermission();
      if (!owner || owner !== account || generation !== sessionGen) return;
      if (permission !== 'granted') {
        rest.noticeStatus.textContent = 'Avisos sem permissão. Confira os ajustes do aparelho.';
        return;
      }
      var registration = await navigator.serviceWorker.getRegistration();
      if (generation !== sessionGen) return;
      if (!registration || !registration.active || !registration.showNotification) throw new Error();
      writeRestPref(key, true);
      if (!restNoticeEnabled()) throw new Error();
    } catch (e) {
      if (generation === sessionGen) rest.noticeStatus.textContent = 'Avisos indisponíveis. Confira a permissão no aparelho.';
    } finally {
      rest.noticeBtn.disabled = false;
      syncRestToggleButtons();
    }
  }

  async function notifyRestEnd() {
    if (!restNoticeEnabled() || nativeRest()) return;
    var generation = sessionGen, deadline = rest.endAt, item = rest.delivery;
    try {
      var registration = await navigator.serviceWorker.getRegistration();
      // Acknowledging a timer is not proof of delivery. A live page can still notify
      // after a push service failure, using the worker's tag and opaque ID.
      if (item && registration && registration.getNotifications) {
        var notices = await registration.getNotifications({ tag: 'shape-rest' }).catch(function () { return []; });
        if (notices.some(function (n) { return n.data && n.data.id === item.id; })) return;
      }
      if (!registration || !registration.active || !rest.completed || !rest.alertActive ||
          generation !== sessionGen || !ownsSnapshot(localRead(sessionKey)) || !restNoticeEnabled() ||
          rest.endAt !== deadline || nowMs() - deadline > REST_STALE_ALERT_MS) return;
      await registration.showNotification('Shape', {
        body: 'Descanso concluído. Hora da próxima série!', tag: 'shape-rest',
        data: item ? { id: item.id } : undefined, silent: !restSoundEnabled || document.visibilityState === 'visible',
      });
    } catch (e) { /* The in-app alert remains available without system notifications. */ }
  }

  function syncRestToggleButtons() {
    if (rest.noticeBtn) {
      var on = restNoticeEnabled();
      rest.noticeBtn.setAttribute('aria-pressed', String(on));
      rest.noticeBtn.textContent = on ? 'Avisos ✓' : 'Avisos';
      var canPush = on && restDelivery && restDelivery.available(pushKey());
      rest.pushBtn.hidden = !canPush;
      if (canPush) {
        var enabled = pushEnabled();
        rest.pushBtn.textContent = enabled ? 'Fora do app ✓' : 'Ativar fora do app';
        rest.pushBtn.setAttribute('aria-pressed', String(enabled));
        rest.noticeStatus.textContent = enabled ? 'Pode atrasar. O som do aviso externo segue os ajustes do aparelho.' :
          'Fora do app, o Shape envia ao servidor o tempo e o endereço de notificação deste navegador.';
      } else if (on) rest.noticeStatus.textContent = nativeRest() ? 'Pode atrasar. O som do aviso segue os ajustes do aparelho.' :
        'Com o app suspenso, o aviso pode atrasar.';
    }
    if (rest.soundBtn) {
      rest.soundBtn.setAttribute('aria-pressed', restSoundEnabled ? 'true' : 'false');
      var soundLabel = nativeRest() || pushEnabled() ? 'Som no app' : 'Som';
      rest.soundBtn.setAttribute('aria-label', soundLabel + (restSoundEnabled ? ' ligado' : ' desligado'));
      rest.soundBtn.replaceChildren(icon(restSoundEnabled ? 'volume' : 'volumeOff'), soundLabel);
    }
    if (rest.wakeBtn) {
      rest.wakeBtn.setAttribute('aria-pressed', restWakeLockEnabled ? 'true' : 'false');
      rest.wakeBtn.setAttribute('aria-label', restWakeLockEnabled ? 'Manter tela acesa: ligado' : 'Manter tela acesa: desligado');
      rest.wakeBtn.replaceChildren(icon('sun'), 'Tela');
    }
  }

  function toggleRestSound() {
    restSoundEnabled = !restSoundEnabled;
    writeRestPref(REST_SOUND_KEY, restSoundEnabled);
    if (restSoundEnabled) unlockRestAudio();
    syncRestToggleButtons();
    haptic('select');
  }

  function toggleRestWakeLock() {
    restWakeLockEnabled = !restWakeLockEnabled;
    writeRestPref(REST_WAKELOCK_KEY, restWakeLockEnabled);
    if (restWakeLockEnabled && rest.active) acquireRestWakeLock();
    else releaseRestWakeLock();
    syncRestToggleButtons();
    haptic('select');
  }

  function clearRestTimer() {
    if (rest.timer !== null) {
      clearTimeout(rest.timer);
      rest.timer = null;
    }
  }

  // The standalone pilot keeps at most one countdown per tab.
  function writeRestSnapshot(snapshot) {
    if (!standalone) return;
    try {
      if (snapshot) {
        window.sessionStorage.setItem(restStorageKey, JSON.stringify(snapshot));
      } else {
        var saved;
        try { saved = JSON.parse(window.sessionStorage.getItem(restStorageKey)); } catch (e) { /* discard malformed entry */ }
        // Another document in this tab may now own the stored countdown.
        if (saved && [saved.account, saved.session, saved.date].every(function (part) {
          return typeof part === 'string' && part.trim().length > 0;
        }) &&
            (saved.account !== account || saved.date !== S.workout.date || saved.session !== S.workout.session)) return;
        window.sessionStorage.removeItem(restStorageKey);
      }
      restWriteFailed = false;
    } catch (e) { restWriteFailed = !!snapshot; }
  }

  function persistRest() {
    if (!standalone || !account) return;
    writeRestSnapshot({
      account: account, date: S.workout.date, session: S.workout.session, today: S.today,
      endAt: rest.endAt, totalMs: rest.totalMs, label: rest.label,
      deliveryId: rest.delivery ? rest.delivery.id : undefined,
      deliveryPending: rest.delivery && !rest.delivery.scheduled ? true : undefined,
      loginId: activeLoginId,
    });
  }

  function canResumeRest() {
    return account && S.catalog && !pending && !standaloneBusy &&
      S.view === 'workout' && S.screen === 'form' &&
      S.catalog.sessions.indexOf(S.workout.session) >= 0 &&
      C.dateOptions(S.catalog.tz)[0].key === S.today;
  }

  // Keep a running break attached to its exercise across plan refreshes and
  // reloads. A display-name change must not restart the timer or its delivery.
  function reconcileRestLabel(list) {
    if (!rest.active || !rest.label) return;
    var match = list.find(function (card) { return C.sameName(card.name, rest.label); });
    if (!match) { stopRest(true); return; }
    if (match.name !== rest.label) {
      rest.label = match.name;
      if (rest.labelEl) rest.labelEl.textContent = match.name;
      persistRest();
    }
  }

  function restoreRest() {
    if (restWriteFailed && rest.active) { resumeRest(); return; }
    var raw;
    try {
      raw = window.sessionStorage.getItem(restStorageKey);
    } catch (e) { resumeRest(); return; } // A suspended page can still use its in-memory clock.
    if (raw === null) { stopRest(true); return; }
    var saved;
    try { saved = JSON.parse(raw); } catch (e) { stopRest(true); return; }
    if (!saved || !canResumeRest() || saved.account !== account || saved.loginId !== activeLoginId || saved.date !== S.workout.date ||
        saved.session !== S.workout.session || saved.today !== S.today ||
        !Number.isFinite(saved.endAt) || !Number.isFinite(saved.totalMs) ||
        saved.totalMs <= 0 || saved.totalMs > C.REST_LIMITS.MAX * 1000 ||
        saved.endAt - nowMs() > C.REST_LIMITS.MAX * 1000 + 1000 ||
        typeof saved.label !== 'string') {
      if (saved && saved.account === account && !rest.delivery && restDelivery &&
          typeof saved.deliveryId === 'string' && /^[0-9a-f]{32}$/.test(saved.deliveryId)) {
        rest.delivery = { native: nativeRest(), id: saved.deliveryId, owner: account };
      }
      stopRest(true);
      return;
    }
    rest.active = true;
    rest.completed = false;
    rest.endAt = Math.min(saved.endAt, nowMs() + saved.totalMs);
    rest.totalMs = saved.totalMs;
    rest.label = saved.label;
    if (/^[0-9a-f]{32}$/.test(saved.deliveryId) && typeof saved.deliveryId === 'string' && restDelivery) {
      rest.delivery = { native: nativeRest(), id: saved.deliveryId, owner: account, endAt: rest.endAt,
        scheduled: saved.deliveryPending !== true };
      if (deliveryRevoked()) {
        cancelRestDelivery();
        persistRest();
      }
    }
    reconcileRestLabel(cards());
    if (rest.active) resumeRest();
  }

  function resumeRest() {
    if (!rest.active) return;
    clearRestTimer();
    var remMs = rest.endAt - nowMs();
    if (!canResumeRest() || remMs <= 0) {
      stopRest(true);
      return;
    }
    rest.warned10 = remMs <= 10000;
    rest.lastShownSec = Math.ceil(remMs / 1000);
    renderRestBar();
    syncForm();
    syncProgress();
    acquireRestWakeLock();
    rest.timer = setTimeout(tickRest, 250);
  }

  function suspendRest() {
    if (trainingFocus) trainingFocus.arrival = null;
    restPageSuspended = true;
    var cached = localRead(sessionKey);
    restCachedAccount = !!(cached && cached.account === account);
    clearRestTimer();
    releaseRestWakeLock();
    if (els.restBar) els.restBar.hidden = true;
  }

  function renderRestBar() {
    syncDailyEntry();
    var bar = ensureRestBar();
    if (!bar) return;
    if (!rest.timeEl) {
      rest.timeEl = h('b', { class: 'rest-time' });
      rest.labelEl = h('span', { class: 'rest-label' });
      rest.soundBtn = h('button', {
        type: 'button',
        class: 'rest-btn rest-toggle rest-sound',
        onclick: toggleRestSound,
      });
      var controls = [rest.soundBtn];
      if (supportsRestNotice()) {
        rest.noticeStatus = h('small', { class: 'rest-notice-status', role: 'status' });
        rest.noticeBtn = h('button', { type: 'button', class: 'rest-btn rest-toggle rest-notice',
          'aria-label': 'Notificações de descanso neste aparelho',
          onclick: function () {
            rest.noticeStatus.textContent = '';
            toggleRestNotice();
          } });
        rest.pushBtn = h('button', { type: 'button', class: 'rest-btn rest-toggle rest-push', hidden: true,
          onclick: toggleRestPush });
        controls.push(rest.noticeBtn, rest.pushBtn);
      }
      if (supportsWakeLock()) {
        rest.wakeBtn = h('button', {
          type: 'button',
          class: 'rest-btn rest-toggle rest-wakelock',
          onclick: toggleRestWakeLock,
        });
        controls.push(rest.wakeBtn);
      }
      rest.progressFillEl = h('span', { class: 'rest-progress-fill', style: 'width:100%' });
      var progressBar = h('div', { class: 'rest-progress', 'aria-hidden': 'true' }, rest.progressFillEl);
      bar.replaceChildren(
        h('div', { class: 'rest-bar-main' }, icon('clock'), rest.timeEl, rest.labelEl),
        h('div', { class: 'rest-actions' },
          h('button', { type: 'button', class: 'rest-btn rest-minus', 'aria-label': 'Tirar 15 segundos de descanso', text: '−15s', onclick: function () { adjustRest(-C.REST_LIMITS.STEP); } }),
          h('button', { type: 'button', class: 'rest-btn rest-plus', 'aria-label': 'Somar 15 segundos de descanso', text: '+15s', onclick: function () { adjustRest(C.REST_LIMITS.STEP); } }),
          h('button', { type: 'button', class: 'rest-btn rest-skip', text: 'Pular', onclick: function () { stopRest(false); } })),
        h('div', { class: 'rest-controls' }, controls, rest.noticeStatus),
        progressBar);
    }
    syncRestToggleButtons();
    bar.hidden = !rest.active;
    var sec = rest.active ? Math.max(0, Math.ceil((rest.endAt - nowMs()) / 1000)) : 0;
    rest.timeEl.textContent = C.formatRestClock(sec);
    rest.labelEl.textContent = rest.label || 'Descanso';
  }

  function syncRestRing(remMs) {
    var frac = C.restProgress(remMs, rest.totalMs);
    syncFocusDial(remMs);
    if (Avatar && Avatar.setProgress) {
      Avatar.setProgress(frac, { silent: true });
    }
    if (rest.progressFillEl) {
      rest.progressFillEl.style.width = Math.round(frac * 1000) / 10 + '%';
    }
  }

  function finishRest(overdueMs) {
    if (!rest.active || rest.completed) return;
    var label = rest.label;
    var lateMs = typeof overdueMs === 'number' ? overdueMs : Math.max(0, nowMs() - rest.endAt);
    rest.completed = true;
    rest.active = false;
    forgetPush(rest.delivery);
    writeRestSnapshot(null);
    clearRestTimer();
    releaseRestWakeLock();
    rest.lastShownSec = -1;
    if (els.restBar) els.restBar.hidden = true;
    syncForm();
    syncProgress();
    if (lateMs <= REST_STALE_ALERT_MS) {
      playRestBeep();
      vibrateRestDone();
      haptic('success');
    }
    say('happy', 'Descanso acabou! Próxima série' + (label ? ' de ' + label : '') + '.');
    showRestAlert(label);
    if (lateMs <= REST_STALE_ALERT_MS) notifyRestEnd();
    refreshWorkoutDay();
    if (trainingFocus && trainingFocus.pause) drawTrainingFocus();
    if (Avatar && Avatar.pulse) Avatar.pulse('full');
    choreograph('milestone');
  }

  function stopRest(silent) {
    cancelRestDelivery();
    writeRestSnapshot(null);
    clearRestAlert();
    releaseRestWakeLock();
    if (!rest.active && rest.timer === null) return;
    clearRestTimer();
    rest.active = false;
    rest.completed = false;
    rest.lastShownSec = -1;
    if (els.restBar) els.restBar.hidden = true;
    syncForm();
    syncProgress();
    if (!silent) {
      haptic('light');
      updateMood();
      refreshWorkoutDay();
    }
    if (trainingFocus && trainingFocus.pause) drawTrainingFocus();
  }

  function syncRestClock() {
    if (!rest.active || restPageSuspended) return;
    clearRestTimer();
    tickRest();
  }

  function tickRest() {
    if (!rest.active || rest.completed) return;
    var remMs = rest.endAt - nowMs();
    if (remMs <= 0) {
      finishRest();
      return;
    }
    var sec = Math.ceil(remMs / 1000);
    if (sec <= 10 && !rest.warned10) {
      rest.warned10 = true;
      haptic('light');
    }
    if (sec !== rest.lastShownSec) {
      rest.lastShownSec = sec;
      if (rest.timeEl) rest.timeEl.textContent = C.formatRestClock(sec);
    }
    syncRestRing(remMs);
    rest.timer = setTimeout(tickRest, 250);
  }

  function startRest(seconds, label) {
    userInteractedSinceBoot = true;
    restPageSuspended = false;
    clearRestAlert();
    unlockRestAudio();
    var parsed = Math.round(Number(seconds));
    var sec = Number.isFinite(parsed)
      ? Math.min(C.REST_LIMITS.MAX, Math.max(C.REST_LIMITS.MIN, parsed))
      : C.REST_LIMITS.DEFAULT;
    clearRestTimer();
    rest.active = true;
    rest.completed = false;
    rest.totalMs = sec * 1000;
    rest.endAt = nowMs() + rest.totalMs;
    rest.label = label || '';
    rest.warned10 = sec <= 10;
    rest.lastShownSec = sec;
    scheduleRestDelivery();
    persistRest();
    wake();
    perch(null);
    haptic('light');
    renderRestBar();
    syncForm();
    syncRestRing(rest.totalMs);
    acquireRestWakeLock();
    say('focused', rest.label ? 'Descanso · ' + rest.label : 'Descanso entre séries');
    choreograph('focus', els.restBar);
    rest.timer = setTimeout(tickRest, 250);
  }

  function adjustRest(deltaSec) {
    if (!rest.active || rest.completed) return;
    unlockRestAudio();
    var now = nowMs();
    var maxMs = C.REST_LIMITS.MAX * 1000;
    var nextRem = Math.min(maxMs, (rest.endAt - now) + deltaSec * 1000);
    if (nextRem <= 0) {
      cancelRestDelivery();
      finishRest(0);
      return;
    }
    rest.endAt = now + nextRem;
    rest.totalMs = Math.max(rest.totalMs, nextRem);
    scheduleRestDelivery(true);
    persistRest();
    if (nextRem > 10000) rest.warned10 = false;
    rest.lastShownSec = Math.ceil(nextRem / 1000);
    if (rest.timeEl) rest.timeEl.textContent = C.formatRestClock(rest.lastShownSec);
    haptic('select');
    syncRestRing(nextRem);
  }

  /** Avatar ring: rest countdown while active, else explicit planned sets or exercises; meal = items / 3. */
  function syncProgress() {
    if (!S.catalog) return;
    syncDailyEntry();
    if (S.view === 'workout' && S.workout.session) {
      observedForm = form();
      observedCards = JSON.parse(JSON.stringify(cards()));
    }
    if (rest.active && S.view === 'workout' && S.screen === 'form' && !isVoiceActive()) {
      syncRestRing(Math.max(0, rest.endAt - nowMs()));
      return;
    }
    if (!Avatar || !Avatar.setProgress) return;
    if (S.view !== 'workout') {
      var hasTodaySnap = isFoodToday() && !(S.catalog.today && S.catalog.today !== S.today);
      var bal = C.dailyBalance(S.catalog, S.food.items, { isToday: hasTodaySnap, waterAddL: S.food.waterAdd });
      if (bal.targets.kcal && bal.targets.kcal > 0) {
        Avatar.setProgress(bal.ratio.kcal);
      } else {
        Avatar.setProgress(Math.min(S.food.items.length / 3, 1));
      }
      return;
    }
    var list = cards();
    var planned = C.pulsoPlan(list, currentPlan());
    // Unknown prescriptions retain the old exercise meter; explicit plans count every set.
    var total = planned.known ? planned.total : list.length;
    var done = planned.known ? planned.done : list.filter(function (c) { return doneSets(c) > 0; }).length;
    Avatar.setProgress(total ? done / total : 0);
  }

  /** Mood from the current state: focused while typing, alert on errors shown, happy when ready. */
  function updateMood() {
    if (!S.catalog) return;
    if (S.screen === 'onboarding' || S.screen === 'profile' || S.screen === 'plan_editor' || S.screen === 'progress' || S.screen === 'custom_foods' || S.screen === 'leagues' || S.screen === 'import' || S.screen === 'plan_share') {
      syncForm();
      return;
    }
    syncForm();
    syncProgress();
    if (S.screen === 'review') {
      say('happy', standalone
        ? 'Ainda não foi salvo. Confira os dados antes de continuar.'
        : 'Revise e envie. A planilha confere, e o bot confirma o que gravou.');
      return;
    }
    if (S.focus) { say('focused', S.focus); return; }
    var r = build();
    if (S.showErrors && r.errors.length) {
      var error = C.pulsoError(r.errors);
      say(error.mood, error.line);
      return;
    }
    if (S.view === 'workout') {
      var n = r.args ? r.args.exercises.length : filledCount();
      var list = standalone && S.workout.session ? cards() : [];
      var daily = $('daily-entry');
      var next = list.length && n ? list[daily ? dailyIndex(list) : nextExerciseIndex(list)] : null;
      if (next && !form().complete && !rest.active) {
        var idx = daily ? analyzeConfirmAction(next).idx : nextWorkSetIndex(next);
        var partial = idx >= 0 && next.sets[idx];
        var missing = partial && !isBlank(partial.kg) && isBlank(partial.reps) ? 'Faltam as repetições' :
          partial && isBlank(partial.kg) && !isBlank(partial.reps) ? 'Falta a carga' : '';
        say('idle', missing ? missing + ' da série ' + (idx + 1) + '.' :
          daily ? 'Seu treino ficou aqui. Vamos continuar?' :
          next.name + (idx >= 0 ? ' · próxima série: ' + (idx + 1) : '') + '. Toque em mim para retomar.');
      } else if (next && rest.active) say('focused', 'Descanso · ' + (rest.label || next.name));
      else if (r.args && (n || form().complete)) say('happy', n ? plural(n, 'exercício pronto', 'exercícios prontos') + '. Pode revisar.' : 'Sessão marcada como concluída. Pode revisar.');
      else if (!S.workout.session) say('idle', hasFeature('plan') ? 'Vamos montar seu primeiro treino?' : 'Escolha a sessão de hoje.');
      else if (!cards().length) say('idle', S.workout.session + ' não tem exercícios na ficha. Adicione do catálogo.');
      else if (n) say('idle', n + ' de ' + plural(cards().length, 'exercício', 'exercícios') + ' com séries.');
      else say('idle', daily ? 'Vamos fazer uma série de cada vez?' : standalone ? 'Toque em mim para ver a próxima série.' : S.workout.session + ': registre série por série.');
    } else {
      if (standalone && nutritionState === 'loading') { say('thinking', 'Carregando alimentos e saldo do dia…'); return; }
      if (standalone && nutritionState === 'error') { say('alert', (nutritionError && nutritionError.message) || 'Não foi possível carregar os alimentos.'); return; }
      var k = S.food.items.length;
      if (r.args) say('happy', S.food.meal + ', ' + plural(k, 'item', 'itens') + '. Pode revisar.');
      else if (!k && S.food.waterAdd > 0) say('happy', C.formatWaterDelta(S.food.waterAdd) + ' de água pronto para revisar.');
      else if (!k && S.food.waterLegacyL !== null) say('happy', C.formatLiters(S.food.waterLegacyL) + ' de água pronto para revisar.');
      else if (!S.food.meal) say('idle', standalone ? 'Escolha a refeição. Toque em mim para ver os atalhos.' : 'Escolha a refeição.');
      else if (!k) say('idle', S.food.meal + ': adicione o que você comeu.');
      else say('idle', S.food.meal + ' com ' + plural(k, 'item', 'itens') + '.');
    }
  }

  document.addEventListener('focusin', function (e) {
    var t = e.target;
    wake();
    if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) {
      var cardEl = null;
      for (var parent = t; parent && parent.getAttribute; parent = parent.parentNode) {
        if (parent.hasAttribute('data-card-index')) {
          focusedCard = Number(parent.getAttribute('data-card-index'));
          cardEl = parent;
          break;
        }
      }
      glance(t);
      if (cardEl) perch(cardEl, { mode: 'card' });
      if (t.getAttribute('data-say')) { S.focus = t.getAttribute('data-say'); updateMood(); }
    }
  });
  function retryPlanAfterFocus() {
    var w = S.workout;
    if (!standalone || !w || !w.planRetry || w.planPointer != null || focusedField() ||
        S.view !== 'workout' || S.screen !== 'form') return;
    var previous = document.activeElement;
    var inForm = contains(els.view, previous);
    reconcileOfflinePlan();
    if (inForm && !contains(els.view, previous) && cardEls[0]) focusNoScroll(cardEls[0].querySelector('.card-head'));
  }
  // Keyboard focus can move to a button without an edit. A pointer press on
  // that same button must finish before a rerender can detach its target.
  if (standalone) {
    document.addEventListener('pointerdown', function (e) {
      var w = S.workout;
      if (w && S.view === 'workout' && (w.planRetry || focusedField()) && contains(els.view, e.target)) {
        w.planPointer = e.pointerId;
      }
    }, true);
    var releasePlanPointer = function (e) {
      var w = S.workout;
      if (!w || w.planPointer == null || w.planPointer !== e.pointerId) return;
      w.planPointer = null;
      if (w.planRetry) setTimeout(retryPlanAfterFocus, 0);
    };
    document.addEventListener('pointerup', releasePlanPointer, true);
    document.addEventListener('pointercancel', releasePlanPointer, true);
  }
  document.addEventListener('focusout', function (e) {
    var leaving = e.target;
    setTimeout(function () {
      var a = document.activeElement;
      if (!(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) {
        S.focus = null;
        // Validation may have just installed a new target while removing the old input.
        if (gazeTarget === leaving) {
          glance(null);
          // An exercise beat is about to start from this card: Ember stays perched on it.
          if (!strollPending) perch(null);
        }
        retryPlanAfterFocus();
        strollKick();
      }
    }, 0);
  });

  /* draft ------------------------------------------------------------------------------------ */

  var saveTimer = null;
  function scheduleSave(edited) {
    clearTimeout(saveTimer);
    if (standalone) { saveDraft(edited); return; }
    saveTimer = setTimeout(saveDraft, 350);
  }
  // One tab may reconnect or close after another tab of the *same* login
  // edited this slot. Only real changes to this form may write it. The local
  // fingerprint excludes UI state, refreshed plan hints and wall-clock order.
  var seenDrafts = new WeakMap();
  function draftContents(f, food) {
    if (!f) return '';
    if (food) {
      if (C.foodFormEmpty(f)) return '';
      // The nutrition catalog may correct spelling without a user edit.
      var items = Array.isArray(f.items) ? f.items.map(function (item) {
        return item && item.kind === 'food' ? Object.assign({}, item, { food: C.foodKey(item.food) }) : item;
      }) : [];
      return JSON.stringify([f.id, f.date, f.meal, items]);
    }
    if (!C.validWorkoutCards(f.cards) || C.workoutFormEmpty(f)) return '';
    return JSON.stringify([f.id, f.date, f.session, !!f.complete, f.cards.map(function (card) {
      // Visiting S2 or S3 may materialize empty rows for the controls. Keep
      // planned techniques, partial edits and the positions of later values.
      var sets = card.sets;
      var end = sets.length;
      while (end > 1 && !sets[end - 1].type && C.setBlank(sets[end - 1])) end--;
      return [card.name, card.group, end < sets.length ? sets.slice(0, end) : sets,
        card.warmup, card.feeder, card.pain, card.note, card.supersetWith];
    })]);
  }

  function rememberDraft(f, food) {
    if (standalone) seenDrafts.set(f, draftContents(f, food));
  }

  function ownsDraftVersion(f, food) {
    var key = food ? store.foodKey : store.workoutKey(f.date, f.session);
    return draftContents(localRead(key), food) === (seenDrafts.get(f) || '');
  }

  function saveFormDraft(f, food, edited) {
    if (standalone) {
      var content = draftContents(f, food);
      if (content === (seenDrafts.get(f) || '')) return;
      // Reconnecting, leaving, or retrying a failed write must never replace a
      // newer version. Even an explicit clear may only delete this tab's version.
      if ((!content || edited !== f) && !ownsDraftVersion(f, food)) {
        if (!content) rememberDraft(f, food);
        return;
      }
      if (content) draftId(f);
    }
    var ok = food
      ? store.saveFood({ id: f.id, date: f.date, meal: f.meal, items: f.items })
      : store.saveWorkout({ id: f.id, date: f.date, session: f.session, complete: f.complete, cards: f.cards, savedAt: f.touchedAt });
    if (ok) rememberDraft(f, food);
  }

  /** Every workout form (one per date+session) and the meal are saved separately. */
  function saveDraft(edited) {
    if (!store) return;
    // A late callback can run before the storage event for a new login.
    // Never write this tab's stale forms into the new session's draft slots.
    if (standalone && account && !ownsActiveStorage(localRead(sessionKey))) return;
    clearTimeout(saveTimer);
    Object.keys(S.workout.forms).forEach(function (k) { saveFormDraft(S.workout.forms[k], false, edited); });
    saveFormDraft(S.food, true, edited);
  }

  /** Before clearing what was sent, keep it in the "last sent" history (5 entries). */
  function recordAndClearSent(t, json) {
    if (!store) return;
    clearTimeout(saveTimer);
    if (t === 'workout') {
      var f = form();
      store.recordSent({ t: t, label: f.session + ', ' + C.weekday(f.date) + ' ' + C.shortDate(f.date), json: json,
        form: JSON.parse(JSON.stringify({ id: f.id, date: f.date, session: f.session, complete: f.complete, cards: f.cards })) });
      store.clearWorkout(f.date, f.session);
    } else if (t === 'water') {
      var knownWater = loggedWater(S.food.date);
      var isLegacyWater = S.food.waterLegacyL !== null;
      var waterLabel = isLegacyWater
        ? 'Água ' + C.formatLiters(S.food.waterLegacyL)
        : 'Água ' + C.formatWaterDelta(S.food.waterAdd) + (knownWater !== null ? ' (' + C.formatLiters(knownWater + (S.food.waterAdd || 0)) + ')' : '');
      store.recordSent({
        t: 'water',
        label: waterLabel + ', ' + C.weekday(S.food.date) + ' ' + C.shortDate(S.food.date),
        json: json,
        form: isLegacyWater
          ? { id: S.food.waterId, date: S.food.date, waterL: S.food.waterLegacyL }
          : { id: S.food.waterId, date: S.food.date, waterDeltaL: S.food.waterAdd },
      });
    } else {
      store.recordSent({ t: t, label: S.food.meal + ', ' + C.weekday(S.food.date) + ' ' + C.shortDate(S.food.date), json: json,
        form: JSON.parse(JSON.stringify({ id: S.food.id, date: S.food.date, meal: S.food.meal, items: S.food.items })) });
      store.clearFood();
    }
  }

  /* Telegram buttons / dock ------------------------------------------------------------------ */

  function isDockQuiet() {
    if (S.screen !== 'form' || isVoiceActive()) return false;
    if (S.view === 'workout') {
      var list = cards();
      if (!list.length) return true;
      var planned = C.pulsoPlan(list, currentPlan());
      var allDone = planned.known
        ? planned.complete
        : list.every(function (c) { return !C.cardIsEmpty(c); });
      if (allDone || form().complete) return false;
      var hasOpen = list.some(function (c) { return !!c.open; });
      var hasFilled = filledCount() > 0;
      return hasOpen || !hasFilled;
    }
    if (S.view === 'food') {
      return S.food.items.length === 0 && !(S.food.waterAdd > 0) && S.food.waterLegacyL === null;
    }
    return false;
  }

  function syncDockQuiet() {
    if (els.dockPrimary) {
      els.dockPrimary.classList.toggle('is-quiet', isDockQuiet());
    }
  }

  var mainHandler = null;
  function setMain(text, handler) {
    mainHandler = handler;
    if (inTelegram && tg.MainButton) {
      var cs = getComputedStyle(document.documentElement);
      try {
        tg.MainButton.setParams({
          text: text, is_visible: true, is_active: true,
          color: cs.getPropertyValue('--accent').trim() || undefined,
          text_color: cs.getPropertyValue('--accent-ink').trim() || undefined,
        });
      } catch (e) { tg.MainButton.setText(text); tg.MainButton.show(); }
    } else {
      els.dockPrimary.hidden = false;
      els.dockPrimary.disabled = false;
      els.dockPrimary.textContent = text;
      syncDockQuiet();
      syncVoiceDock();
    }
  }
  function hideMain() {
    mainHandler = null;
    if (inTelegram && tg.MainButton) {
      try { tg.MainButton.setParams({ is_visible: false }); }
      catch (e) { try { tg.MainButton.hide(); } catch (ignore) { /* ignore */ } }
    } else {
      els.dockPrimary.hidden = true;
      syncVoiceDock();
    }
  }
  function onMain() { if (mainHandler) mainHandler(); }
  /** Turns the main button (and its handler) off while a send is in flight, back on if it fails. */
  function setMainActive(on, handler) {
    mainHandler = on ? handler : null;
    if (inTelegram && tg.MainButton) {
      try { tg.MainButton.setParams({ is_active: on }); } catch (e) { if (on) tg.MainButton.enable(); else tg.MainButton.disable(); }
    } else {
      els.dockPrimary.disabled = !on;
    }
  }

  function setSecondary(text, handler) {
    if (inTelegram) return; // BackButton covers it inside Telegram.
    els.dockSecondary.hidden = !text;
    els.dockSecondary.textContent = text || '';
    els.dockSecondary.onclick = handler || null;
    syncVoiceDock();
  }

  function updateBack() {
    if (!inTelegram || !tg.BackButton || !versionAtLeast('6.1')) return;
    if (S.sheetOpen || S.screen === 'review') tg.BackButton.show(); else tg.BackButton.hide();
  }
  function onBack() {
    if (Stroll && Stroll.finaleOpen()) Stroll.closeFinale('back');
    else if (S.sheetOpen) closeSheet();
    else if (S.screen === 'review') showForm();
  }

  function updateMainForForm() {
    if (isVoiceActive()) return;
    if (standalone && ((S.view === 'food' && nutritionState !== 'ready') ||
        (S.view === 'workout' && !S.workout.session))) {
      hideMain();
      setSecondary(null);
      syncVoiceDock();
      return;
    }
    var label;
    var handler = goReview;
    if (S.view === 'workout') {
      var n = filledCount();
      label = n ? 'Revisar treino (' + n + ')' : 'Revisar treino';
    } else if (!S.food.items.length && (S.food.waterAdd > 0 || S.food.waterLegacyL !== null)) {
      label = 'Revisar água (' + (S.food.waterAdd > 0 ? C.formatWaterDelta(S.food.waterAdd) : C.formatLiters(S.food.waterLegacyL)) + ')';
      handler = goWaterReview;
    } else {
      var k = S.food.items.length;
      label = k ? 'Revisar refeição (' + k + ')' : 'Revisar refeição';
    }
    setMain(label, handler);
    setSecondary(null);
    syncVoiceDock();
  }

  /* model shortcuts -------------------------------------------------------------------------- */

  function formKey(date, session) { return date + '|' + session; }
  /** The visible workout form; created from the plan the first time a (date, session) is opened. */
  function form() {
    var w = S.workout;
    var k = formKey(w.date, w.session);
    if (!w.forms[k]) w.forms[k] = { date: w.date, session: w.session, complete: false, cards: C.planCards(S.catalog, w.session) };
    return w.forms[k];
  }
  /** The submission id of a form (workout form or S.food), made when the draft is started. */
  function draftId(f) {
    if (!C.isSubmissionId(f.id)) f.id = C.newSubmissionId();
    return f.id;
  }
  function currentId() { return draftId(S.view === 'workout' ? form() : S.food); }
  function cards() {
    if (!S.workout.session) return [];
    return form().cards;
  }
  function filledCount() {
    return cards().filter(function (c) { return !C.cardIsEmpty(c); }).length;
  }
  function planRowFor(name, session) {
    var rows = S.catalog.plan.filter(function (r) { return C.sameName(r.e, name); });
    var mine = rows.filter(function (r) { return r.s === (session || S.workout.session); })[0];
    // Loading another session's draft must not borrow this one's prescription.
    return mine || (!session && rows[0]) || null;
  }
  function serializePayload(kind, args, id) {
    return C.serializePayload(kind, args, id, S.catalog);
  }

  function build() {
    var opts = { today: S.today };
    if (S.view === 'workout') {
      return C.buildWorkout({ date: S.workout.date, session: S.workout.session, complete: S.workout.session ? form().complete : false, cards: cards() }, S.catalog, opts);
    }
    return C.buildFood({ date: S.food.date, meal: S.food.meal, items: S.food.items, source: foodSource() }, S.catalog, opts);
  }
  /** "photo" when the plate holds items estimated from a photo, else "voice" when it holds items
   *  the voice draft filled in (they carry its `foodId`). Only sent to a backend that knows the
   *  field (it advertises foodPortions with it). */
  function foodSource() {
    if (!hasFeature('foodPortions')) return '';
    if (S.food.items.some(function (it) { return it && it.photo; })) return 'photo';
    if (hasFeature('foodTools') && S.food.items.some(function (it) { return it && it.byCode; })) return 'barcode';
    return S.food.items.some(function (it) { return it && it.kind === 'food' && it.foodId; }) ? 'voice' : '';
  }

  function touchWorkoutDraft(edited) {
    // Keep the link to any queued version. submitStandalone separates a
    // divergent edit for confirmation, or settleDraft rekeys it after sync.
    edited.touchedAt = Date.now();
  }

  /** After any edit: draft, button label, live errors once they were shown. */
  function changed(structural, options) {
    userInteractedSinceBoot = true;
    clearRestAlert();
    var opts = options || {};
    opts.plan = currentPlan();
    var reaction = S.view === 'workout' && S.workout.session && observedForm === form()
      ? C.pulsoReaction(observedCards, cards(), opts.cardIndex, opts.setIndex, opts) : null;
    // A review being prepared would show what the form no longer holds; back to the form's mood.
    if (cancelReview()) structural = true;
    // Remember which workout form was edited last, so the app reopens there.
    var edited;
    if (!opts.navigation && S.screen === 'form') {
      if (S.view === 'workout' && S.workout.session) {
        edited = form();
        touchWorkoutDraft(edited);
      } else if (S.view === 'food') edited = S.food;
    }
    scheduleSave(edited);
    updateMainForForm();
    if (S.showErrors) refreshErrors();
    if (reaction && !opts.quiet) { syncProgress(); react(reaction); }
    else if (!opts.quiet && (structural || S.showErrors)) updateMood(); else syncProgress();
    syncBody();
    if (S.view === 'food') {
      clearNutritionStatusNotice();
      syncNutrition();
    }
  }

  /* chrome: tabs and dates ------------------------------------------------------------------- */

  function renderChrome() {
    if (standalone && S.view === 'workout' && (S.workout.rollover || S.today !== C.todayIn(S.catalog.tz))) {
      var w = S.workout;
      var followToday = (w.date === S.today || w.rollover === w.date) && !w.dateChosen &&
        (!w.session || (!form().complete && !filledCount()));
      w.rollover = followToday && (rest.active || isVoiceActive() || S.sheetOpen) ? w.date : null;
      S.dates = C.dateOptions(S.catalog.tz);
      S.today = S.dates[0].key;
      if (followToday && !w.rollover) w.date = S.today;
    }
    if (standalone && S.view === 'workout') els.view.setAttribute('data-daily-workout', '');
    else els.view.removeAttribute('data-daily-workout');
    if (standalone && S.view === 'food') els.view.setAttribute('data-plate', '');
    else els.view.removeAttribute('data-plate');
    els.tabBar.hidden = !!S.catalog.view;
    els.tabBar.setAttribute('data-view', S.view); // styles.css slides the selected pill
    Array.prototype.forEach.call(els.tabs, function (t) {
      var viewName = t.getAttribute('data-view');
      var selected = S.screen === 'form' && viewName === S.view;
      t.setAttribute('aria-selected', String(selected));
    });
    if (standalone) syncStandaloneNavTabs();
    else if (els.tabBar) els.tabBar.setAttribute('data-cols', '2');
    if (standalone) els.dates.hidden = S.view === 'workout' && !S.workout.session && hasFeature('plan');
    var current = S.view === 'workout' ? S.workout.date : S.food.date;
    els.dates.replaceChildren.apply(els.dates, S.dates.map(function (d) {
      var shortDt = C.shortDate(d.key);
      var fullLabel = d.label + ', ' + C.weekday(d.key) + ' ' + shortDt;
      return h('button', {
        type: 'button', role: 'radio', class: 'date-chip', 'aria-checked': String(d.key === current),
        'aria-label': fullLabel,
        onclick: function () {
          if (isVoiceActive()) return;
          if (S.view === 'workout') {
            if (standalone && d.key !== current) stopRest(true);
            S.workout.dateChosen = d.key !== S.today;
            S.workout.rollover = null;
            S.workout.date = d.key;
          }
          else { S.food.date = d.key; S.food.waterAdd = 0; S.food.waterId = ''; S.food.waterLegacyL = null; S.food.waterRestored = false; motion('clearToasts'); }
          haptic('select');
          render();
          motion('settle', els.view);
          changed(true, { navigation: true });
        },
      }, d.label + ' · ', h('small', { text: shortDt }));
    }));
    segPill(els.dates, 'dates');
    if (isVoiceActive()) setFormLocked(true);
  }

  Array.prototype.forEach.call(els.tabs, function (t) {
    t.addEventListener('click', function () {
      if (isVoiceActive() || (standalone && (standaloneBusy || nutritionSubmitting || profileSubmitting))) return;
      userInteractedSinceBoot = true;
      var v = t.getAttribute('data-view');
      if (S.catalog && S.catalog.view && S.catalog.view !== v) return;
      if (S.screen === 'form' && v === S.view) return;
      if (v !== 'workout') {
        stopRest(true);
        S.sessionPickerOpen = false;
        detachSessionPickerKey();
      }
      var fromSubScreen = S.screen !== 'form';
      S.view = v;
      S.showErrors = false;
      nutritionStatusNotice = '';
      if (standalone) closeAccountMenu(false);
      haptic('select');
      if (standalone && v === 'food') ensureStandaloneNutrition(false, false);
      if (fromSubScreen) {
        showForm();
      } else {
        if (standalone) syncStandaloneConnection();
        render();
        motion('viewIn', els.view, v === 'food' ? 1 : -1); // Refeição sits to the right of Treino
      }
      scheduleSave();
    });
  });

  /* stepper ---------------------------------------------------------------------------------- */

  /**
   * opts: {value, step, min, max, start, unit, label, big, integer, say, onChange}
   * `start` (e.g. last work) shows as a ghost placeholder and is what the first tap fills in.
   */
  function stepper(opts) {
    var startText = opts.start === null || opts.start === undefined ? '' : C.formatBR(opts.start);
    var input = h('input', {
      class: 'step-input', type: 'text', inputmode: opts.integer ? 'numeric' : 'decimal',
      autocomplete: 'off', enterkeyhint: 'done', value: opts.value || '', placeholder: startText || '–',
      'aria-label': opts.label, 'data-say': opts.say, 'data-error-path': opts.path,
      oninput: function () { opts.onChange(input.value); },
      onkeydown: function (e) { if (e.key === 'Enter') input.blur(); },
    });
    input._setStart = function (value) {
      opts.start = C.parseDecimal(value);
      startText = C.formatBR(opts.start);
      input.setAttribute('placeholder', startText || '–');
    };
    function step(sign) {
      var from = opts.adjustFromHint && isBlank(input.value) ? startText : input.value;
      input.value = C.stepValue(from, sign * opts.step, opts.min, opts.max, opts.start);
      haptic('select');
      opts.onChange(input.value);
    }
    var stepText = C.formatBR(opts.step);
    var minus = h('button', { type: 'button', class: 'step-btn', 'aria-label': 'Menos ' + stepText + ' em ' + opts.label, onclick: function () { step(-1); } }, opts.big ? '−' + stepText : '−');
    var plus = h('button', { type: 'button', class: 'step-btn', 'aria-label': 'Mais ' + stepText + ' em ' + opts.label, onclick: function () { step(1); } }, opts.big ? '+' + stepText : '+');
    var field = h('label', { class: 'step-field' }, input, opts.unit ? h('span', { class: 'step-unit', text: opts.unit }) : null);
    var wrap = h('div', {}, h('div', { class: 'stepper' + (opts.big ? ' big' : '') }, minus, field, plus));
    if (opts.fixed) {
      input.readOnly = true;
      minus.hidden = plus.hidden = true;
      wrap.className = 'fixed-rir';
    }
    if (opts.caption) wrap.appendChild(h('span', { class: 'step-label' + (opts.help ? ' has-help' : ''), text: opts.caption }, opts.help));
    return wrap;
  }

  /* workout view ----------------------------------------------------------------------------- */

  var cardEls = [];

  /* body map ----------------------------------------------------------------------------------- */

  var bodyEl = null;   // the map on the workout form
  var displayedLevels = null;
  var bodyNote = null; // its sentence ("Músculos trabalhados: …")
  var bodyMeta = null; // compact summary count in the collapsed row

  /** The group of the card named `name`: an exercise from the full catalog is not in S.catalog.ex. */
  function cardGroup(name) {
    var card = S.workout.session ? cards().filter(function (c) { return C.sameName(c.name, name); })[0] : null;
    return card ? card.group : '';
  }

  /** Map levels for `items` ([{name, sets}]), on top of the last 7 days when `withWeek`. */
  function bodyLevels(items, withWeek) {
    return Body.levels(C.muscleEntries(S.catalog, items, withWeek));
  }
  function bodyMetaText(levels) {
    var count = Object.keys(levels || {}).length;
    return count ? plural(count, 'grupo', 'grupos') : '';
  }
  function draftSets() {
    return cards().map(function (c) { return { name: c.name, sets: doneSets(c), group: c.group }; });
  }
  /** The week's map follows the form: a muscle lights up when its first valid set is typed. */
  function syncBody() {
    if (!bodyEl || S.view !== 'workout') return;
    var levels = bodyLevels(draftSets(), true);
    var keys = Object.keys(levels);
    if (keys.length === Object.keys(displayedLevels).length &&
        keys.every(function (key) { return levels[key] === displayedLevels[key]; })) return;
    Body.update(bodyEl, levels);
    bodyNote.textContent = Body.describe(levels);
    if (bodyMeta) bodyMeta.textContent = bodyMetaText(levels);
    displayedLevels = levels;
  }
  function bodyPanel() {
    bodyEl = bodyNote = bodyMeta = null;
    if (!Body) return null;
    var levels = bodyLevels(draftSets(), true);
    bodyEl = Body.create(levels, { title: 'Músculos nos últimos 7 dias' });
    displayedLevels = levels;
    bodyNote = h('p', { class: 'body-note', text: Body.describe(levels) });
    bodyMeta = h('span', { class: 'body-summary-meta', text: bodyMetaText(levels) });
    var box = h('details', { class: 'body-panel', ontoggle: function () { S.bodyOpen = !!box.open; } },
      h('summary', {}, h('span', { class: 'body-summary-title', text: 'Músculos nos últimos 7 dias' }), bodyMeta),
      bodyEl, bodyNote);
    box.open = !!S.bodyOpen;
    if (!box.open && box.removeAttribute) box.removeAttribute('open');
    // <summary> is itself a control, so the "?" is its sibling, laid over the header by CSS.
    var help = guideHelp('volume');
    return help ? h('div', { class: 'body-panel-wrap' }, box, help) : box;
  }

  function workoutEvolution() {
    var counts = S.catalog.weeklyWorkouts;
    if (!counts) return null;
    var scale = Math.max.apply(null, counts) || 1;
    var weeks = ['Há 3 semanas', 'Há 2 semanas', 'Semana passada', 'Semana atual (parcial)'];
    var options = standalone && account ? historyExerciseOptions() : [];
    var historyBtn = options.length
      ? h('button', {
        type: 'button',
        class: 'btn-soft btn-block evolution-history-btn',
        onclick: function () { openExerciseHistory(options[0]); },
      }, icon('clock'), 'Histórico por exercício')
      : null;
    return h('section', { class: 'panel workout-evolution', 'aria-labelledby': 'workout-evolution-title' },
      h('h2', { id: 'workout-evolution-title', text: 'Evolução' }),
      h('p', { text: 'Treinos concluídos por semana' }),
      h('ol', { class: 'evolution-weeks', role: 'list' }, counts.map(function (count, i) {
        return h('li', {},
          h('span', { class: 'evolution-week', text: weeks[i] }),
          h('span', { class: 'evolution-track', 'aria-hidden': 'true' },
            h('span', { class: 'evolution-bar', style: 'width: ' + (count / scale * 100) + '%' })),
          h('strong', { class: 'evolution-count', text: String(count) }));
      })),
      historyBtn);
  }

  var sessionPickerKeyDown = null;
  function detachSessionPickerKey() {
    if (sessionPickerKeyDown && document && typeof document.removeEventListener === 'function') {
      document.removeEventListener('keydown', sessionPickerKeyDown);
    }
    sessionPickerKeyDown = null;
  }
  function syncSessionPickerKey() {
    detachSessionPickerKey();
    if (!S.sessionPickerOpen || S.view !== 'workout' || S.screen !== 'form' || !document || typeof document.addEventListener !== 'function') return;
    sessionPickerKeyDown = function (ev) {
      if (!S.sessionPickerOpen) return;
      if (S.view !== 'workout' || S.screen !== 'form') {
        S.sessionPickerOpen = false;
        detachSessionPickerKey();
        return;
      }
      if (ev && ev.key === 'Escape') {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        S.sessionPickerOpen = false;
        detachSessionPickerKey();
        renderWorkout();
        var nextBtn = $('btn-session-picker');
        if (nextBtn && typeof nextBtn.focus === 'function') {
          try { nextBtn.focus(); } catch (e) { /* ignore */ }
        }
      }
    };
    document.addEventListener('keydown', sessionPickerKeyDown);
  }

  // Use the same confirmation state as the dialog. Filled inputs alone do not
  // advance the workout, even when the last prescribed set has been typed.
  function dailyIndex(list) {
    if (rest.active && rest.label) return list.findIndex(function (c) { return c.name === rest.label; });
    if (form().complete && filledCount()) return -1;
    function ready(c) {
      var a = analyzeConfirmAction(c);
      return a.kind === 'confirm_filled' || a.kind === 'fill_and_confirm' ||
        (a.kind === 'add_set' && c.open);
    }
    if (list[focusedCard] && list[focusedCard].open && ready(list[focusedCard])) return focusedCard;
    var open = list.findIndex(function (c) { return c.open && ready(c); });
    return open >= 0 ? open : list.findIndex(ready);
  }

  function syncDailyEntry() {
    var entry = $('daily-entry');
    if (!entry || S.screen !== 'form' || S.view !== 'workout' || !S.workout.session) return;
    var list = cards(), i = dailyIndex(list), card = list[i];
    entry.hidden = !card;
    if (!card) {
      entry.parentNode.classList.remove('is-brief');
      return; // The dock already offers review.
    }
    var action = analyzeConfirmAction(card);
    var step = 'Exercício ' + (i + 1) + ' de ' + list.length;
    var detail = rest.active ? 'Descanso' : 'Série ' + (action.idx + 1) + (action.planned ? ' de ' + action.planned : '');
    var saved = savedWorkouts.has(formKey(S.workout.date, S.workout.session));
    var label = rest.active ? 'Voltar ao descanso' : filledCount() ? 'Continuar treino' :
      saved ? 'Registrar novamente' : 'Começar treino';
    if (saved && !rest.active && !filledCount()) step = 'Treino já salvo · ' + step;
    if (S.workout.date !== C.todayIn(S.catalog.tz)) label += ' · ' + C.shortDate(S.workout.date);
    var position = entry.querySelector('.daily-step');
    position.textContent = step + ' · ' + detail;
    var heading = entry.querySelector('h2');
    heading.textContent = card.name;
    heading.hidden = i === 0 && card.open;
    var brief = heading.hidden && !(saved && !filledCount());
    entry.parentNode.classList.toggle('is-brief', brief);
    position.classList.toggle('sr-only', brief);
    var primary = entry.querySelector('button');
    primary.textContent = label;
    primary.setAttribute('aria-label', label + ' · ' + card.name);
  }

  function refreshWorkoutDay() {
    if (!standalone || !account || !S.catalog || S.view !== 'workout' || S.screen !== 'form') return;
    // Keep the draft on its original date even if the app slept overnight.
    if (S.today === C.todayIn(S.catalog.tz) && !S.workout.rollover) return;
    var previous = S.workout.date;
    var origin = trainingFocus && trainingFocus.i;
    renderChrome();
    if (previous !== S.workout.date) {
      renderWorkout();
      updateMainForForm();
      updateMood();
      if (origin !== null && cards()[origin]) {
        if (!cards()[origin].open) {
          cards()[origin].open = true;
          replaceCard(origin, false, true);
        }
        openTrainingFocus(origin);
      }
    } else if (trainingFocus) {
      syncFocusDate(trainingFocus);
    }
    syncDailyEntry();
  }

  function dailyEntry() {
    var owner = account;
    return h('section', { id: 'daily-entry', 'aria-label': 'Próxima ação' },
      h('p', { id: 'daily-step', class: 'daily-step' }), h('h2', {}),
      h('button', { type: 'button', class: 'btn-primary', 'aria-describedby': 'daily-step', onclick: function () {
        if (owner !== account || S.screen !== 'form' || S.view !== 'workout' || trainingFocus ||
            standaloneBusy || (pending && !pending.queued) || sending || S.sheetOpen || isVoiceActive() || reviewTimer !== null) return;
        if (rest.active && rest.endAt <= nowMs()) stopRest(true);
        var list = cards(), i = dailyIndex(list);
        if (i < 0) return syncDailyEntry();
        if (!list[i].open) {
          list[i].open = true;
          replaceCard(i, false, true);
        }
        focusedCard = i;
        openTrainingFocus(i);
        if (trainingFocus) trainingFocus.entry = this;
      } }));
  }

  // The day is a glance from the workout, never a detour before the next set.
  function todayButton() {
    if (!standalone || !account) return null;
    var button = h('button', {
      id: 'today-summary', type: 'button', class: 'today-summary', 'aria-haspopup': 'dialog',
      'aria-label': 'Resumo de hoje',
      onclick: function () {
        if ($('today-summary') !== button || S.screen !== 'form' || S.view !== 'workout' ||
            standaloneBusy || S.sheetOpen || trainingFocus || isVoiceActive() || reviewTimer !== null) return;
        openToday();
      },
    }, icon('sun'), h('span', {}, 'Resumo', h('span', { class: 'today-tail', text: ' de hoje' })), icon('chevron'));
    return button;
  }

  function openToday() {
    var owner = account, gen = sessionGen, today = C.todayIn(S.catalog.tz);
    var panel = h('div', { class: 'today-panel' });
    var totals = h('div', { class: 'today-totals', role: 'status', 'aria-live': 'polite' });
    var queue = readPending();
    function active() {
      return owner === account && gen === sessionGen && S.sheetOpen && isElementConnected(panel);
    }
    function note(text) { return h('p', { class: 'today-note', text: text }); }
    function row(label, value) {
      return h('div', { class: 'today-row' }, h('span', { text: label }), h('strong', { text: value }));
    }
    var sessions = S.catalog.sessions || [];
    var hasWorkout = false;
    sessions.forEach(function (name) {
      var key = formKey(today, name);
      var draft = S.workout.forms[key];
      if (savedWorkouts.has(key)) {
        hasWorkout = true;
        panel.appendChild(row(name, 'Salvo neste acesso'));
      }
      if (!draft || C.workoutFormEmpty(draft)) return;
      hasWorkout = true;
      if (draftSends(draft, queuedWorkout(draft.id))) return;
      var count = draft.cards.reduce(function (sum, card) { return sum + doneSets(card); }, 0);
      panel.appendChild(row(name, count ? plural(count, 'série no rascunho', 'séries no rascunho') : 'Rascunho'));
    });
    if (!hasWorkout && !queue) {
      var next = S.workout.date === today ? S.workout.session : S.catalog.next;
      if (next) panel.appendChild(row('Próximo treino', next));
    }
    if (S.food.date === today && S.food.items.length) {
      panel.appendChild(row(S.food.meal || 'Refeição', plural(S.food.items.length, 'item no prato', 'itens no prato') + ' · rascunho'));
    }
    if (S.food.date === today && S.food.waterAdd > 0) {
      panel.appendChild(row('Água a revisar', C.formatWaterDelta(S.food.waterAdd)));
    }
    if (queue) {
      var queued = JSON.parse(queue.json).args;
      panel.appendChild(h('button', {
        type: 'button', class: 'today-pending',
        text: 'Ver pendência · ' + queued.session + ' · ' + C.shortDate(queued.date),
        onclick: function () {
          if (!active() || standaloneBusy) return;
          var current = readPending();
          closeSheet();
          if (!current || current.id !== queue.id) return;
          pending = current;
          showPending(current.conflict ? 'conflict' : current.held ? 'divergent' : current.queued ? 'waiting' : 'uncertain');
        },
      }));
    }
    panel.appendChild(h('h3', { class: 'section-title', text: 'Alimentação registrada' }));
    panel.appendChild(totals);
    var done = h('button', { type: 'button', class: 'btn-soft btn-block', text: 'Voltar ao treino', onclick: closeSheet });
    panel.appendChild(done);
    openSheet('Hoje · ' + C.shortDate(today), panel, done);

    // Only a deliberate open reads nutrition. This read cannot swap the live
    // workout catalog, touch either draft or count unsent items in the totals.
    function showTotals(day) {
      if (!day) { totals.replaceChildren(note('Sem totais disponíveis para hoje.')); return; }
      totals.replaceChildren(
        row('Energia', day.kcal === null ? '—' : C.formatBR(day.kcal) + ' kcal'),
        row('Proteína', day.protein === null ? '—' : C.formatBR(day.protein) + ' g'),
        row('Água', day.water === null ? '—' : C.formatLiters(day.water)));
    }
    function load() {
      if (!active()) return;
      if (navigator.onLine === false) { unavailable('Sem conexão para conferir o saldo.'); return; }
      var cached = nutritionCache;
      if (cached.owner === owner && cached.raw && cached.raw.today === today && cached.asOf === today &&
          C.todayIn(S.catalog.tz) === today && nowMs() - cached.loadedAt >= 0 && nowMs() - cached.loadedAt < 30000) {
        showTotals(C.normalizeCatalog(cached.raw).day);
        return;
      }
      totals.replaceChildren(note('Consultando o saldo…'));
      standaloneRequest('catalog?include=nutrition', 'GET', undefined, owner).then(function (response) {
        if (!active()) return;
        if (response && response.account && response.account !== owner) {
          handleSessionError({ status: 409, code: 'account' });
          return;
        }
        var raw = response && response.account === owner && response.catalog;
        if (!raw || raw.today !== today || C.todayIn(S.catalog.tz) !== today) {
          unavailable('Não foi possível confirmar a data do saldo.');
          return;
        }
        showTotals(C.normalizeCatalog(raw).day);
      }).catch(function (err) {
        if (!active()) return;
        if (handleSessionError(err)) return;
        unavailable('Não consegui consultar o saldo agora.');
      });
    }
    function unavailable(message) {
      totals.replaceChildren(note(message), h('button', {
        type: 'button', class: 'btn-text', text: 'Tentar de novo', onclick: load,
      }));
    }
    load();
  }

  // An offline session can disappear from the plan while its draft is still
  // valid. Keep it readable under its own date and name, never in a new workout.
  function previousWorkoutDrafts() {
    var drafts = S.workout.previous || [];
    if (!standalone || !drafts.length) return null;
    function describeCard(card) {
      var lines = [];
      function appendSet(label, set) {
        var items = [C.techniqueLabel(set)];
        if (!C.setBlank(set)) {
          if (!isBlank(set.kg)) items.push(set.kg + ' kg');
          if (!isBlank(set.reps)) items.push(set.reps + ' reps');
          if (!isBlank(set.rir)) items.push('RIR ' + set.rir);
        }
        if (items.some(Boolean)) lines.push(label + ' · ' + items.filter(Boolean).join(' · '));
      }
      if (card.supersetWith) lines.push('Supersérie com ' + card.supersetWith);
      appendSet('Aquecimento', card.warmup);
      appendSet('Feeder', card.feeder);
      card.sets.forEach(function (set, index) { appendSet('Série ' + (index + 1), set); });
      if (!isBlank(card.pain)) lines.push('Dor ' + card.pain + '/10');
      if (card.note) lines.push(card.note);
      return lines.length ? h('p', {}, h('b', { text: card.name }),
        lines.map(function (line) { return h('span', { text: line }); })) : null;
    }
    return h('details', { class: 'previous-workout' },
      h('summary', { text: plural(drafts.length, 'rascunho da ficha anterior', 'rascunhos da ficha anterior') }),
      h('p', { text: 'A ficha mudou. Estas anotações ficam separadas do treino atual.' }),
      drafts.map(function (draft) {
        return h('div', {}, h('b', { text: draft.session + ' · ' + C.shortDate(draft.date) }),
          draft.complete ? h('span', { text: 'Marcado para concluir' }) : null, draft.cards.map(describeCard).filter(Boolean));
      }));
  }

  function renderWorkout(validationErrors) {
    leaveTrainingFocus(false);
    strollStop();
    var w = S.workout;
    if (w.planRetry) reconcileOfflinePlan(true);
    var list = cards();
    var errors = S.showErrors ? (validationErrors || build().errors) : [];
    var isNext = w.session && w.session === S.catalog.next;
    var planCount = w.session ? S.catalog.plan.filter(function (r) { return r.s === w.session; }).length : 0;
    var canPickSession = !!(w.session && S.catalog.sessions && S.catalog.sessions.length > 1);
    var pickerOpen = !w.session || !!S.sessionPickerOpen;
    var firstPlan = !w.session && hasFeature('plan');
    if (standalone && S.screen === 'form') els.dates.hidden = firstPlan;
    var headAction = w.session && hasFeature('plan')
      ? h('button', {
        type: 'button',
        id: 'btn-edit-plan',
        class: 'btn-text p5-inline-btn',
        text: 'Editar ficha',
        onclick: function () { if (phase5) phase5.openPlanEditor(); },
      })
      : null;
    var titleEl = canPickSession
      ? h('h1', { class: 'view-title view-title-session' },
        h('button', {
          type: 'button',
          id: 'btn-session-picker',
          class: 'session-picker-btn' + (S.sessionPickerOpen ? ' is-open' : ''),
          'aria-expanded': String(!!S.sessionPickerOpen),
          'aria-controls': 'session-chips',
          onclick: function () {
            S.sessionPickerOpen = !S.sessionPickerOpen;
            haptic('select');
            renderWorkout();
            var nextBtn = $('btn-session-picker');
            if (nextBtn && typeof nextBtn.focus === 'function') {
              try { nextBtn.focus(); } catch (e) { /* ignore */ }
            }
          },
        }, h('span', { text: w.session }), icon('chevron')))
      : h('h1', { class: 'view-title', text: w.session || 'Treino' });
    var head = h('div', { class: 'view-head view-head-compact' + (headAction ? ' view-head-row' : '') },
      h('div', {},
        titleEl,
        h('p', { class: 'view-sub', text: w.session
          ? (isNext ? 'Próxima da rotação · ' : '') + plural(planCount, 'exercício', 'exercícios')
          : 'Escolha a sessão.' })),
      headAction);

    var chips = h('div', {
      id: 'session-chips',
      class: 'chip-row' + (pickerOpen ? '' : ' is-collapsed'),
      role: 'radiogroup',
      'aria-label': 'Sessão',
      hidden: canPickSession ? !pickerOpen : (!!w.session && S.catalog.sessions.length <= 1),
    }, S.catalog.sessions.map(function (s) {
      return h('button', {
        type: 'button', role: 'radio', class: 'chip', 'aria-checked': String(s === w.session),
        onclick: function () {
          var wasPickerOpen = !!S.sessionPickerOpen;
          if (s === w.session) {
            if (wasPickerOpen) {
              S.sessionPickerOpen = false;
              renderWorkout();
              var sameBtn = $('btn-session-picker');
              if (sameBtn && typeof sameBtn.focus === 'function') {
                try { sameBtn.focus(); } catch (e) { /* ignore */ }
              }
            }
            return;
          }
          if (standalone) stopRest(true);
          w.session = s;
          S.sessionPickerOpen = false;
          focusedCard = null;
          S.focus = null;
          glance(null);
          haptic('select');
          renderWorkout();
          if (wasPickerOpen) {
            var nextBtn = $('btn-session-picker');
            if (nextBtn && typeof nextBtn.focus === 'function') {
              try { nextBtn.focus(); } catch (e) { /* ignore */ }
            }
          }
          motion('stagger', cardEls);
          changed(true, { navigation: true });
        },
      }, s, s === S.catalog.next ? h('span', { class: 'tag', text: 'próxima' }) : null);
    }));
    syncSessionPickerKey();

    var cardsBox = h('div', { class: 'cards' });
    cardEls = [];
    if (!list.length) {
      if (firstPlan) {
        var canTemplates = hasFeature('planTemplates');
        var createPlan = function () { if (phase5) phase5.openPlanEditor({ firstSession: true }); };
        var emptyActions = canTemplates
          ? h('div', { class: 'p6-empty-plan-actions mt-12' },
            h('button', {
              type: 'button',
              id: 'btn-pick-template',
              class: 'btn-primary',
              text: 'Escolher ficha pronta',
              onclick: function () { if (phase5) phase5.openPlanEditor({ openTemplates: true }); },
            }),
            h('button', {
              type: 'button',
              id: 'btn-build-plan',
              class: 'btn-soft',
              text: 'Montar minha ficha',
              onclick: createPlan,
            }))
          : h('button', {
            type: 'button',
            id: 'btn-build-plan',
            class: 'btn-primary mt-12',
            text: 'Montar minha ficha',
            onclick: createPlan,
          });
        cardsBox.appendChild(h('section', { class: 'first-plan' },
          h('h1', { class: 'view-title', text: 'Seu primeiro treino' }),
          h('p', { class: 'view-sub', text: canTemplates
            ? 'Escolha uma ficha pronta ou selecione os exercícios que você já faz. Dá para ajustar tudo depois.'
            : 'Selecione os exercícios que você já faz. Dá para ajustar as séries e as cargas depois.' }),
          emptyActions));
      } else if (!w.session && standalone && !standaloneCapabilities) {
        cardsBox.appendChild(h('p', { class: 'view-sub', role: 'status', text: standaloneOffline
          ? 'Conecte-se para montar a primeira ficha.' : capabilitiesPromise
            ? 'Carregando opções de treino…' : 'Não foi possível carregar as opções. Confira a conexão e reabra o Shape.' }));
      } else {
        cardsBox.appendChild(h('div', { class: 'empty-plan' }, mascot('idle', w.session ? 'Ficha vazia nesta sessão' : 'Nenhuma sessão na ficha',
          w.session ? 'Adicione exercícios do catálogo logo abaixo.' : 'Cadastre a ficha na planilha e mande /app de novo.', 'base')));
      }
    }
    list.forEach(function (card, i) {
      var el = renderCard(card, i, errors);
      cardEls.push(el);
      cardsBox.appendChild(el);
    });

    var addBtn = h('button', { type: 'button', class: 'btn-soft btn-block add-ex', onclick: openExercisePicker }, icon('plus'), 'Adicionar exercício');

    var sw = h('input', {
      type: 'checkbox', role: 'switch',
      onchange: function () {
        form().complete = sw.checked;
        haptic('select');
        changed(true);
        if (sw.checked) choreograph('milestone');
      },
    });
    sw.checked = w.session ? !!form().complete : false;
    var complete = h('label', { class: 'switch-row' },
      h('span', {}, h('b', { text: 'Marcar sessão como concluída' }), h('small', { text: 'Desligado, o treino entra como parcial e pode ser retomado.' })),
      h('span', { class: 'switch' }, sw, h('span', {})));

    var reset = h('div', { class: 'foot-actions' }, restoreButton('workout'), h('button', { type: 'button', class: 'btn-text', onclick: resetWorkout, text: 'Limpar este treino' }));

    var shareEntry = planShareUI ? planShareUI.renderEntry({ hasPlan: !!w.session }) : null;
    var daily = standalone && account && list.length && !pickerOpen && window.HTMLDialogElement &&
      window.HTMLDialogElement.prototype.showModal ? dailyEntry() : null;
    var shortcuts = firstPlan ? null : daily ? h('div', { class: 'workout-shortcuts' }, daily, todayButton()) : todayButton();
    var intro = [firstPlan ? null : head, previousWorkoutDrafts(), planShareUI ? planShareUI.renderUndo() : null,
      renderVoiceBanner('workout'), firstPlan ? null : chips, shortcuts];
    els.view.replaceChildren.apply(els.view, intro.concat(w.session ? [cardsBox, addBtn, complete, bodyPanel(), reset, shareEntry] :
      [cardsBox, shareEntry], firstPlan ? [todayButton()] : workoutEvolution()).filter(function (el) { return !!el; }));
    syncDailyEntry();
    if (!w.session) bodyEl = bodyNote = null;
    if (isVoiceActive()) setFormLocked(true);
  }

  function cardSummary(card) {
    var sets = C.filledSets(card);
    if (!sets.length) return '';
    return sets.map(function (s) {
      var kg = C.parseDecimal(s.kg), reps = C.parseDecimal(s.reps);
      return (Number.isFinite(kg) ? C.formatBR(kg) : '?') + '×' + (Number.isFinite(reps) ? reps : '?');
    }).join('  ');
  }

  function formatSetPillValue(set) {
    var kg = C.parseDecimal(set && set.kg);
    var reps = C.parseDecimal(set && set.reps);
    if (!Number.isFinite(kg) || !Number.isFinite(reps)) return '';
    return C.formatBR(kg) + '×' + reps;
  }

  function focusCardSetInput(cardIndex, kind, setIndex) {
    var root = cardEls[cardIndex];
    if (!root) return;
    var target = null;
    if (kind === 'pain' || kind === 'note') {
      target = root.querySelector(kind === 'pain' ? '.pain-row .step-input' : '.textarea');
    } else if (kind === 'warmup') {
      target = root.querySelector('.set-warmup .step-input');
    } else if (kind === 'feeder') {
      target = root.querySelector('.set-feeder .step-input');
    } else {
      var row = root._workRows[setIndex];
      if (standalone) {
        root._editSet = cards()[cardIndex].sets[setIndex];
        syncWorkSeries(root, cards()[cardIndex], cardIndex);
      }
      if (row) row.hidden = false;
      target = row ? row.querySelector('.step-input') : null;
    }
    if (target) {
      if (typeof target.focus === 'function') target.focus();
      scrollInto(target);
    }
  }

  // Explicitly added sets are part of this attempt. Keep the prescription
  // itself unchanged for history, plan progress and the legacy mini app.
  function targetRows(card) {
    var n = C.plannedRows(card);
    return standalone && n !== null ? Math.max(n, card.sets.length) : n;
  }

  function nextWorkSetIndex(card, action) {
    if (standalone) {
      action = action || analyzeConfirmAction(card);
      return action.kind === 'fill_and_confirm' || action.kind === 'confirm_filled' ? action.idx : -1;
    }
    for (var j = 0; j < card.sets.length; j++) {
      if (!C.workSetDone(card.sets[j])) return j;
    }
    var planned = C.plannedRows(card);
    if (planned !== null && card.sets.length < planned) return card.sets.length;
    return -1;
  }

  function revealSeries(trail, button) {
    if (!button || !window.requestAnimationFrame) return;
    trail._reveal = button;
    // The first pill always starts at zero. Skip layout reads (and a frame) on the common path.
    if (button === trail.children[0]) {
      trail.scrollLeft = 0;
      return;
    }
    if (trail._pendingScroll) return;
    trail._pendingScroll = true;
    window.requestAnimationFrame(function () {
      trail._pendingScroll = false;
      var target = trail._reveal;
      if (!trail.isConnected || !target || target.parentNode !== trail || trail.scrollWidth <= trail.clientWidth) return;
      var frame = trail.getBoundingClientRect(), box = target.getBoundingClientRect();
      // Horizontal only. scrollIntoView would also move the card and keyboard.
      if (box.left < frame.left || box.width > frame.width) trail.scrollLeft += box.left - frame.left;
      else if (box.right > frame.right) trail.scrollLeft += box.right - frame.right;
    });
  }

  function renderSetTrail(trailEl, card, i, curIdx, editIdx, planned) {
    if (!trailEl) return;
    var pills = [], selected = null, resized = false;
    // Rows are structurally rebuilt with the card. A keystroke only needs
    // to update the affected labels, preserving keyboard focus and scrolling.
    function pill(attrs, show) {
      var el = standalone && trailEl.children[pills.length];
      if (!el) {
        el = h('button', attrs);
        resized = true;
      } else {
        if (el.className !== attrs.class) { el.className = attrs.class; resized = true; }
        if (el.textContent !== attrs.text) { el.textContent = attrs.text; resized = true; }
        if (attrs['aria-label'] && el.getAttribute('aria-label') !== attrs['aria-label']) {
          el.setAttribute('aria-label', attrs['aria-label']);
        }
        if (attrs['aria-current'] && !el.hasAttribute('aria-current')) el.setAttribute('aria-current', 'step');
        if (!attrs['aria-current'] && el.hasAttribute('aria-current')) el.removeAttribute('aria-current');
      }
      if (show) selected = el;
      pills.push(el);
    }
    [['warmup', 'Aq'], ['feeder', 'Fd']].forEach(function (pair) {
      var k = pair[0];
      var s = card[k];
      if (!s) return;
      var val = formatSetPillValue(s);
      pill({
        type: 'button',
        class: 'set-pill' + (val ? ' is-done' : ''),
        text: val ? pair[1] + ' ' + val : pair[1],
        onclick: function () { focusCardSetInput(i, k, 0); },
      });
    });
    var total = Math.max(card.sets.length, Math.min(planned || 0, C.maxWorkSets(S.catalog)));
    for (var j = 0; j < total; j++) {
      (function (idx) {
        var set = card.sets[idx];
        var filled = !!(set && C.workSetDone(set));
        var done = filled && (!standalone || isSetConfirmed(set));
        var isCur = idx === curIdx;
        var val = filled ? formatSetPillValue(set) : '';
        var label = val ? 'S' + (idx + 1) + ' ' + val : 'S' + (idx + 1);
        var technique = C.techniqueLabel(set);
        if (technique) label += ' · ' + technique;
        var pending = isCur && !set && idx > 0 && isSetConfirmed(card.sets[idx - 1]);
        pill({
          type: 'button',
          class: 'set-pill' + (done ? ' is-done' : isCur ? ' is-current' : '') +
            (editIdx === idx && !isCur ? ' is-editing' : ''),
          'aria-current': isCur ? 'step' : null,
          'aria-label': (pending ? 'Ajustar série ' : set ? 'Editar série ' : 'Adicionar série ') + (idx + 1) +
            (val ? ', ' + val : '') + (technique ? ', ' + technique : '') +
            (standalone && filled ? (done ? ', confirmada' : ', falta confirmar') : ''),
          text: pending ? 'Ajustar série ' + (idx + 1) : standalone && (isCur || editIdx === idx) ? 'S' + (idx + 1) : label,
          onclick: function () {
            if (idx >= card.sets.length) {
              while (card.sets.length <= idx && card.sets.length < C.maxWorkSets(S.catalog)) {
                card.sets.push(C.newSet());
              }
              haptic('light');
              replaceCard(i);
              changed(true, { navigation: standalone });
            }
            focusCardSetInput(i, 'work', idx);
          },
        }, idx === (editIdx >= 0 ? editIdx : curIdx));
      })(j);
    }
    if (!standalone || trailEl.children.length !== pills.length) trailEl.replaceChildren.apply(trailEl, pills);
    if (standalone && (resized || selected !== trailEl._reveal)) revealSeries(trailEl, selected);
  }

  // Keep the draft untouched when inspecting a previous set or a future reference.
  // The confirmation target is shared by the trail, daily entry and focus mode.
  function syncWorkSeries(el, card, i) {
    var action = analyzeConfirmAction(card);
    var current = nextWorkSetIndex(card, action);
    var edit = el._editSet ? card.sets.indexOf(el._editSet) : -1;
    if (edit === current || edit < 0) {
      el._editSet = null;
      edit = -1;
    }
    if (standalone) {
      // "Concluir exercício" may confirm several repeated sets together. Show all
      // the values it will commit, just as we do when correcting validation errors.
      var visible = edit >= 0 ? edit : current < 0 ? card.sets.length - 1 : current;
      el._workRows.forEach(function (row, j) {
        row.hidden = !el._showAll && !action.bulk && j !== visible;
      });
      el._returnToSet = edit >= 0 && current >= 0 && !action.bulk;
      var planned = action.planned;
      if (action.kind === 'confirm_filled' || (planned && action.doneCount < planned)) {
        el.setAttribute('data-incomplete', 'true');
      } else el.removeAttribute('data-incomplete');
    }
    renderSetTrail(el._trail, card, i, current, edit, action.planned);
    if (el._returnToSet) el._confirmBtn.textContent = 'Voltar à série ' + (current + 1);
    else syncConfirmSetBtn(el._confirmBtn, card, action);
  }

  // In the PWA a confirmed set must stay confirmed after reopening the draft.
  // buildSet serializes only workout fields, never this local UI flag.
  var confirmedSets = !standalone && typeof WeakSet === 'function' ? new WeakSet() : null;
  // Only a deliberate "Repetir última" may offer a single confirmation for
  // multiple filled rows. Typing ahead must keep each set independent.
  var repeatedBatches = new WeakMap();
  function isSetConfirmed(set) {
    if (!set) return false;
    return confirmedSets ? confirmedSets.has(set) : set._v3Confirmed === true;
  }
  function markSetConfirmed(set, on) {
    if (!set) return;
    if (confirmedSets) {
      if (on) confirmedSets.add(set);
      else confirmedSets.delete(set);
    } else {
      if (on) set._v3Confirmed = true;
      else delete set._v3Confirmed;
    }
  }

  function hasInvalidSetField(set) {
    if (!set) return false;
    if (!isBlank(set.kg)) {
      var kg = C.parseDecimal(set.kg);
      if (!Number.isFinite(kg) || kg < C.LIMITS.KG_MIN || kg > C.LIMITS.KG_MAX) return true;
    }
    if (!isBlank(set.reps)) {
      var reps = C.parseDecimal(set.reps);
      if (!Number.isFinite(reps) || !Number.isInteger(reps) || reps < C.LIMITS.REPS_MIN || reps > C.LIMITS.REPS_MAX) return true;
    }
    if (!isBlank(set.rir)) {
      var rir = C.parseDecimal(set.rir);
      if (!Number.isFinite(rir) || rir < C.LIMITS.RIR_MIN || rir > C.LIMITS.RIR_MAX) return true;
    }
    return false;
  }

  function firstInvalidFieldOffset(set) {
    if (!set) return 0;
    if (!isBlank(set.kg)) {
      var kg = C.parseDecimal(set.kg);
      if (!Number.isFinite(kg) || kg < C.LIMITS.KG_MIN || kg > C.LIMITS.KG_MAX) return 0;
    }
    if (!isBlank(set.reps)) {
      var reps = C.parseDecimal(set.reps);
      if (!Number.isFinite(reps) || !Number.isInteger(reps) || reps < C.LIMITS.REPS_MIN || reps > C.LIMITS.REPS_MAX) return 1;
    }
    if (!isBlank(set.rir)) {
      var rir = C.parseDecimal(set.rir);
      if (!Number.isFinite(rir) || rir < C.LIMITS.RIR_MIN || rir > C.LIMITS.RIR_MAX) return 2;
    }
    return isBlank(set.kg) ? 0 : isBlank(set.reps) ? 1 : 0;
  }

  function focusCardSetField(cardIndex, setIndex, fieldOffset) {
    var root = cardEls[cardIndex];
    if (!root) return;
    var row = root._workRows && root._workRows[setIndex];
    if (row && row.hidden) {
      root._editSet = cards()[cardIndex].sets[setIndex];
      syncWorkSeries(root, cards()[cardIndex], cardIndex);
      row.hidden = false;
    }
    var inputs = row ? row.querySelectorAll('.step-input') : [];
    var target = inputs[fieldOffset || 0] || inputs[0] || null;
    if (target) {
      if (fieldOffset === 2 && row.querySelector('.series-extra')) row.querySelector('.series-extra').open = true;
      if (typeof target.focus === 'function') target.focus();
      scrollInto(target);
    }
  }

  function pairIndex(card) {
    if (!C.techniquesEnabled(S.catalog) || !card.supersetWith) return -1;
    return cards().findIndex(function (c) {
      return c !== card && c.name === card.supersetWith && c.supersetWith === card.name;
    });
  }

  function unlinkPair(card) {
    var other = cards().find(function (c) { return c.name === card.supersetWith; });
    if (other && other.supersetWith === card.name) delete other.supersetWith;
    delete card.supersetWith;
  }

  function pairPicker(card, i) {
    var choices = cards().filter(function (c) {
      return c !== card && (!c.supersetWith || c.supersetWith === card.name);
    });
    if (!choices.length && !card.supersetWith) return null;
    var select = h('select', { class: 'pair-picker', 'aria-label': 'Supersérie com ' + card.name,
      onchange: function () {
        var partner = choices.find(function (c) { return c.name === select.value; });
        if (cards()[i] !== card || (partner && (cards().indexOf(partner) < 0 ||
            (partner.supersetWith && partner.supersetWith !== card.name)))) return;
        strollStop();
        unlinkPair(card);
        if (partner) {
          card.supersetWith = partner.name;
          partner.supersetWith = card.name;
        }
        renderWorkout();
        changed(true);
        saveDraft();
        var picker = cardEls[i].querySelector('.pair-picker');
        if (picker) {
          cardEls[i].querySelector('.work-extras').open = true;
          picker.focus({ preventScroll: true });
        }
      } },
      h('option', { value: '', text: 'Sem dupla' }),
      choices.map(function (c) { return h('option', { value: c.name, text: c.name }); }));
    select.value = card.supersetWith || '';
    return h('label', { class: 'pair-row' }, h('span', { text: 'Supersérie' }), select);
  }

  function dropCountPicker(card, idx, set, i, focus) {
    if (!C.techniquesEnabled(S.catalog) || set.type === 'dropset') return null;
    var sets = card.sets[idx] ? card.sets : card.sets.concat(set);
    var total = 0;
    while (sets[idx + total + 1] && sets[idx + total + 1].type === 'dropset') total++;
    var max = total + C.maxWorkSets(S.catalog) - sets.length;
    if (max < 1) return null;
    var picker = h('select', { class: focus ? 'focus-drop' : 'drop-count',
      'aria-label': 'Drops após a série ' + (idx + 1) + ' de ' + card.name,
      onchange: function () {
        if (cards()[i] !== card || (focus && (!validFocus(focus) || focus.pause))) return;
        var next = C.planDrops(sets, idx, Number(picker.value), S.catalog);
        if (!next || sets.some(function (row) { return isSetConfirmed(row) && !next.includes(row); })) {
          picker.value = String(total);
          return;
        }
        if (rest.active && rest.label === card.name && next.length > sets.length &&
            idx + total === sets.length - 1 && isSetConfirmed(sets[idx + total])) stopRest(true);
        card.sets = next;
        strollDisarm();
        replaceCard(i, null, true);
        changed(true);
        saveDraft();
        if (focus) {
          drawTrainingFocus();
          var control = focus.panel.querySelector('.focus-drop');
          if (control) control.focus({ preventScroll: true });
        } else {
          var row = cardEls[i].querySelectorAll('.series-extra')[idx];
          if (row) {
            row.open = true;
            row.querySelector('.drop-count').focus({ preventScroll: true });
          }
        }
      } });
    for (var n = 0; n <= max; n++) {
      picker.appendChild(h('option', { value: String(n),
        disabled: n < total && !C.planDrops(sets, idx, n, S.catalog),
        text: n === 0 ? (total ? 'Sem drops' : '+ Drop set') : n + (n === 1 ? ' drop' : ' drops') + (focus ? ' a seguir' : '') }));
    }
    picker.value = String(total);
    return picker;
  }

  function techniquePicker(card, idx, set, i, focus) {
    if (!C.techniquesEnabled(S.catalog)) return null;
    var select = h('select', { class: 'set-technique', 'aria-label': 'Tipo da série ' + (idx + 1),
      onchange: function () {
        if (cards()[i] !== card || (focus && !validFocus(focus))) return;
        if (!card.sets[idx]) card.sets.push(set);
        if (set.type === 'failure') {
          set.rir = set._rirBeforeFailure || '';
          delete set._rirBeforeFailure;
        }
        if (select.value) set.type = select.value;
        else delete set.type;
        if (set.type === 'failure') {
          set._rirBeforeFailure = set.rir;
          set.rir = '0';
        }
        markSetConfirmed(set, false);
        strollDisarm();
        replaceCard(i, null, true);
        changed(true);
        saveDraft();
        if (focus) drawTrainingFocus();
        else {
          var row = cardEls[i].querySelectorAll('.set-technique')[idx];
          if (row) row.focus({ preventScroll: true });
        }
      } },
      h('option', { value: '', text: 'Normal' }),
      h('option', { value: 'failure', text: 'Até a falha' }),
      idx > 0 || set.type === 'dropset' ? h('option', { value: 'dropset', text: 'Drop set' }) : null);
    select.value = set.type || '';
    return select;
  }

  function analyzeConfirmAction(card) {
    var planned = targetRows(card);
    var doneCount = 0;
    var unconfirmedDoneIdx = -1;
    var unconfirmedCount = 0;
    var firstUndoneIdx = -1;
    for (var j = 0; j < card.sets.length; j++) {
      var done = C.workSetDone(card.sets[j]);
      if (done) doneCount++;
      if (done && !isSetConfirmed(card.sets[j])) {
        unconfirmedCount++;
        if (unconfirmedDoneIdx < 0) unconfirmedDoneIdx = j;
      }
      if (!done && firstUndoneIdx < 0) firstUndoneIdx = j;
    }
    // Previewing or prefilling a later row must not skip an earlier set.
    if (firstUndoneIdx >= 0 && firstUndoneIdx < unconfirmedDoneIdx &&
        (standalone || card.sets[firstUndoneIdx].type === 'dropset' || card.sets[unconfirmedDoneIdx].type === 'dropset')) {
      return { kind: 'fill_and_confirm', idx: firstUndoneIdx, completes: false, planned: planned, doneCount: doneCount };
    }
    if (unconfirmedDoneIdx >= 0) {
      var full = planned !== null && doneCount >= planned;
      var bulk = standalone && full && unconfirmedCount > 1 && repeatedBatches.get(card.sets) === card.sets.length &&
        pairIndex(card) < 0 && !card.sets.some(C.techniqueLabel);
      return {
        kind: 'confirm_filled',
        idx: unconfirmedDoneIdx,
        bulk: bulk,
        completes: full && (!standalone || unconfirmedCount === 1 || bulk),
        planned: planned,
        doneCount: doneCount,
      };
    }
    if (planned !== null && doneCount >= planned) {
      return {
        kind: 'finish',
        idx: -1,
        completes: true,
        planned: planned,
        doneCount: doneCount,
      };
    }
    if (planned === null && firstUndoneIdx < 0) {
      return {
        kind: card.sets.length < C.maxWorkSets(S.catalog) ? 'add_set' : 'rest_only',
        idx: card.sets.length,
        completes: false,
        planned: planned,
        doneCount: doneCount,
      };
    }
    var targetIdx = firstUndoneIdx >= 0 ? firstUndoneIdx : card.sets.length;
    if (targetIdx >= C.maxWorkSets(S.catalog)) {
      return { kind: 'rest_only', idx: targetIdx, completes: false, planned: planned, doneCount: doneCount };
    }
    return {
      kind: 'fill_and_confirm',
      idx: targetIdx,
      completes: planned !== null && (doneCount + 1) >= planned,
      planned: planned,
      doneCount: doneCount,
    };
  }

  function syncConfirmSetBtn(btn, card, action) {
    if (!btn) return;
    var restInfo = C.restPresetsFor(card.p);
    var restClock = C.formatRestClock(restInfo.suggested);
    if (action.idx >= 0 && (action.kind === 'fill_and_confirm' || action.kind === 'confirm_filled') &&
        (pairIndex(card) >= 0 || card.sets.some(C.techniqueLabel))) {
      btn.textContent = 'Confirmar série ' + (action.idx + 1);
      return;
    }
    if (action.kind === 'fill_and_confirm' && action.idx === card.sets.length && action.idx > 0) {
      var previous = card.sets[action.idx - 1];
      if (C.workSetDone(previous)) {
        btn.textContent = 'Repetir ' + C.formatBR(C.parseDecimal(previous.kg)) + ' kg × ' + previous.reps +
          (action.completes ? ' · concluir' : ' · série ' + (action.idx + 1));
        return;
      }
    }
    if (action.completes) {
      btn.textContent = 'Concluir exercício';
      return;
    }
    if (action.kind === 'add_set') {
      btn.textContent = 'Adicionar série ' + (action.idx + 1);
      return;
    }
    if (action.kind === 'rest_only') {
      btn.textContent = 'Descanso · ' + restClock;
      return;
    }
    btn.textContent = 'Confirmar série ' + (action.idx + 1) + ' · inicia ' + restClock;
  }

  function finishExerciseFromButton(card) {
    if (rest.active && (!rest.label || rest.label === card.name)) {
      stopRest(true);
    }
    var activeField = focusedField();
    if (activeField && typeof activeField.blur === 'function') activeField.blur();
    strollDisarm();
    strollPending = { card: card, timer: null };
    strollFire();
  }

  function workHint(card, idx, last) {
    if (idx < 0 || (card.sets[idx] && card.sets[idx].type === 'dropset')) return null;
    if (idx > 0 && C.workSetDone(card.sets[idx - 1]) && card.sets[idx - 1].type !== 'dropset') {
      var prev = card.sets[idx - 1];
      return { kg: C.parseDecimal(prev.kg), reps: C.parseDecimal(prev.reps), rir: prev.type === 'failure' ? '' : prev.rir };
    }
    var hint = C.workReference(card, idx, last, true);
    if (hint && hint.type === 'failure') return { kg: hint.kg, reps: hint.reps };
    return hint;
  }

  // The focus view edits the same set as the open exercise. Opening it is read-only:
  // a suggested next set becomes part of the draft only on edit or confirmation.
  var trainingFocus = null;

  function leaveTrainingFocus(restore) {
    var f = trainingFocus;
    if (!f) return;
    closeExerciseGuide();
    var origin = restore && f.face.getBoundingClientRect();
    trainingFocus = null;
    f.app.removeAttribute('data-training-focus');
    f.app.removeAttribute('data-focus-rest');
    if (f.orb) f.orb.destroy();
    clearTimeout(f.lookTimer);
    clearTimeout(f.reaction);
    if (f.anchor.parentNode) f.anchor.replaceWith(els.restBar);
    if (rest.timeEl) rest.timeEl.classList.remove('focus-clock');
    f.dialog.close();
    f.dialog.remove();
    if (restore && (f.refreshCapabilities || S.workout.planRetry) && f.owner === account && S.screen === 'form' && S.view === 'workout') {
      renderWorkout();
      if (f.entry) f.entry = $('daily-entry') && $('daily-entry').querySelector('button');
    }
    if (origin) moveGuide(els.shape.querySelector('.dt-svg'), origin);
    if (restore && cardEls[f.i]) {
      syncDailyEntry();
      var target = f.entry && f.entry.isConnected && !f.entry.parentNode.hidden
        ? f.entry : cardEls[f.i].querySelector('.focus-enter');
      if (target) target.focus({ preventScroll: true });
    }
  }

  function openTrainingFocus(i) {
    if (trainingFocus || S.screen !== 'form' || S.view !== 'workout' || isVoiceActive() || sending || S.sheetOpen) return;
    var card = cards()[i];
    if (!card || !card.open || !account) return;
    if (rest.active && rest.label && rest.label !== card.name) {
      say('focused', 'Termine ou pule o descanso de ' + rest.label + ' antes de trocar de exercício.');
      return;
    }
    strollStop();
    var origin = els.shape.getBoundingClientRect();
    var dialog = h('dialog', { class: 'training-focus', 'aria-label': 'Modo foco · ' + card.name,
      oncancel: function (e) { e.preventDefault(); leaveTrainingFocus(true); } });
    if (!dialog.showModal) return;
    var app = $('app');
    var canvas = h('canvas', { 'aria-hidden': 'true' });
    var face = h('span', { class: 'focus-face', 'aria-hidden': 'true' }, canvas);
    var panel = h('div', { class: 'focus-panel' });
    var anchor = document.createComment('rest-bar');
    var bar = ensureRestBar();
    bar.before(anchor);
    dialog.appendChild(panel);
    app.appendChild(dialog);
    var f = trainingFocus = { app: app, i: i, card: card, owner: account, dialog: dialog, panel: panel,
      anchor: anchor, face: face, orb: null, pause: false, lookTimer: null };
    app.setAttribute('data-training-focus', '');
    dialog.showModal();
    if (Avatar && Avatar.mountFocus) f.orb = Avatar.mountFocus(canvas);
    if (!f.orb && Avatar) face.replaceChildren(Avatar.create('idle', 0));
    function look(e) {
      if (!f.orb || f.pause || authV4ReducedMotion()) return;
      var r = face.getBoundingClientRect(), t = e.target.getBoundingClientRect();
      var x = t.left + t.width / 2 - r.left - r.width / 2;
      var y = t.top + t.height / 2 - r.top - r.height / 2;
      var d = Math.max(1, Math.hypot(x, y));
      f.orb.look(x / d, y / d);
      clearTimeout(f.lookTimer);
      f.lookTimer = setTimeout(function () { if (trainingFocus === f) f.orb.look(0, 0); }, 950);
    }
    dialog.addEventListener('pointerdown', look);
    dialog.addEventListener('focusin', look);
    drawTrainingFocus();
    moveGuide(face, origin);
  }

  function validFocus(f) {
    return trainingFocus === f && f.owner === account && S.screen === 'form' && S.view === 'workout' &&
      cards()[f.i] === f.card && !sending && !isVoiceActive();
  }

  function focusRuler(input) {
    var min = C.LIMITS.KG_MIN, max = C.LIMITS.KG_MAX;
    var ruler = h('div', { class: 'focus-ruler', 'aria-hidden': 'true' });
    for (var n = 0; n < 41; n++) ruler.appendChild(h('i'));
    var drag;
    ruler.addEventListener('pointerdown', function (e) {
      if (!e.isPrimary || e.button !== 0) return;
      var v = C.parseDecimal(input.value || input.placeholder);
      if (!Number.isFinite(v)) return;
      ruler.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, x: e.clientX, v: v, delta: 0 };
    });
    ruler.addEventListener('pointermove', function (e) {
      if (!drag || drag.id !== e.pointerId) return;
      var delta = Math.round((e.clientX - drag.x) / 16);
      if (delta === drag.delta) return;
      drag.delta = delta;
      var next = C.formatBR(Math.min(max, Math.max(min, drag.v + delta * 2.5)));
      if (input.value === next) return;
      input.value = next;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      ruler.style.setProperty('--shift', (delta % 4) * 3 + 'px');
      haptic('select');
    });
    ruler.addEventListener('lostpointercapture', function () { drag = null; ruler.style.removeProperty('--shift'); });
    return ruler;
  }

  function syncFocusDate(f) {
    var date = f.panel.querySelector('.focus-date');
    if (date) date.textContent = S.workout.date === S.today ? '' : ' · ' + C.shortDate(S.workout.date);
  }

  function drawTrainingFocus(confirmed) {
    var f = trainingFocus;
    if (!f) return;
    if (!validFocus(f)) { leaveTrainingFocus(false); return; }
    var card = f.card, action = analyzeConfirmAction(card);
    var idx = action.idx, count = action.planned;
    var atLimit = idx >= C.maxWorkSets(S.catalog);
    var set = card.sets[idx] || C.newSet();
    var hint = workHint(card, idx, C.parseLastWork(card.l) || []);
    var pause = f.pause = rest.active && (!rest.label || rest.label === card.name);
    // Keep the eyes open on the way to the dial. Only a fresh confirmation
    // owns this arrival; a redraw or a restored pause invalidates it.
    var arrival = f.arrival = confirmed === true && pause && f.orb && !document.hidden &&
      !authV4ReducedMotion() ? {} : null;
    f.app.toggleAttribute('data-focus-rest', pause);
    var origin = f.face.isConnected ? f.face.getBoundingClientRect() : null;
    var guideTitle = exerciseGuideButton(card, 'title');
    var title = h('h2', { class: 'focus-title', tabindex: '-1', 'aria-label': card.name }, guideTitle || card.name);
    var meta = h('p', { class: 'focus-meta' });
    var exit = h('button', { type: 'button', class: 'focus-exit', text: 'Voltar à ficha',
      onclick: function () { leaveTrainingFocus(true); } });
    var step = idx < 0 ? 'Séries concluídas' : 'Série ' + (idx + 1) + (count && idx < count ? ' de ' + count : '');
    var bar = els.restBar;
    var header = h('div', { class: 'focus-header' },
      h('span', {}, pause ? null : f.face, pause ? 'Descanso' : atLimit ? 'Limite de séries' : step,
        h('span', { class: 'focus-date' })), exit);
    var finished = atLimit || action.kind === 'finish' || action.kind === 'rest_only';
    var content = f.panel;
    if (!pause && !finished) {
      content = h('div', { class: 'focus-fields' });
      f.panel.replaceChildren(content);
    }
    content.replaceChildren(header, title, meta);
    syncFocusDate(f);
    clearTimeout(f.reaction);
    if (f.orb) { f.orb.look(0, 0); f.orb.mood(pause && !arrival ? 'rest' : 'idle'); }
    function reference(row) {
      return row && C.workSetDone(row) ? C.formatBR(C.parseDecimal(row.kg)) + ' kg × ' + row.reps : '';
    }
    if (pause) {
      var prev = idx > 0 && card.sets[idx - 1];
      meta.textContent = prev && isSetConfirmed(prev) ? 'Série ' + idx + ' · ' + reference(prev) : 'Descanso em curso';
      var dial = h('div', { class: 'focus-dial', 'aria-hidden': 'true' }, f.face);
      rest.timeEl.classList.add('focus-clock');
      f.panel.appendChild(h('div', { class: 'focus-break' }, dial, bar));
      if (idx >= 0 && !atLimit) f.panel.appendChild(h('div', { class: 'focus-next' },
        h('span', { text: 'A seguir' }), h('b', { text: step + (reference(set) || reference(hint) ? ' · ' + (reference(set) || reference(hint)) : '') })));
      syncFocusDial(rest.endAt - nowMs());
    } else if (finished) {
      meta.textContent = atLimit ? 'Você chegou ao limite de ' + C.maxWorkSets(S.catalog) + ' séries por exercício.' : 'Confira as séries na ficha para continuar.';
      f.panel.appendChild(h('button', { type: 'button', class: 'focus-confirm', text: 'Ver ficha',
        onclick: function () { leaveTrainingFocus(true); } }));
    } else {
      meta.textContent = reference(hint) ? (idx ? 'Referência · ' : 'Última sessão · ') + reference(hint) : card.p || 'Preencha a carga e as repetições.';
      var suggestion = idx === 0 ? focusSuggestionBox(f, card, set) : null;
      var error = h('p', { class: 'focus-error', role: 'alert' });
      function control(key, label, stepSize, min, max, unit) {
        var start = hint && !isBlank(hint[key]) ? C.parseDecimal(hint[key]) : null;
        return stepper({ value: set[key], start: start, adjustFromHint: true, step: stepSize, min: min, max: max,
          unit: unit, label: label + ' da série ' + (idx + 1), integer: key === 'reps',
          onChange: function (v) {
            if (!validFocus(f)) return;
            error.textContent = '';
            if (!card.sets[idx]) {
              card.sets.push(set);
              replaceCard(f.i, null, true);
            }
            set[key] = v;
            var source = cardEls[f.i].querySelector('[data-error-path="work[' + idx + '].' + key + '"]');
            if (source) source.value = v;
            liveCard(f.i, idx);
            if (suggestion) suggestion._sync();
          }
        });
      }
      var L = C.LIMITS;
      var kg = control('kg', 'Carga', 2.5, L.KG_MIN, L.KG_MAX, 'kg');
      var reps = control('reps', 'Repetições', 1, L.REPS_MIN, L.REPS_MAX, 'reps');
      var rir = control('rir', 'RIR', 1, L.RIR_MIN, L.RIR_MAX, 'RIR');
      var extra = h('details', { class: 'focus-rir' }, h('summary', { text: 'Repetições em reserva (RIR)' }), rir);
      function syncRir() {
        var value = isBlank(set.rir) && hint ? hint.rir : set.rir;
        extra.querySelector('summary').textContent = 'Repetições em reserva (RIR)' + (isBlank(value) ? '' : ' · ' + value);
      }
      syncRir();
      rir.addEventListener('click', syncRir);
      rir.addEventListener('input', syncRir);
      extra.open = !isBlank(set.rir);
      var controls = h('div', { class: 'focus-set' },
        techniquePicker(card, idx, set, f.i, f),
        h('span', { class: 'focus-label', text: card.supersetWith ? 'Carga · ' + card.name : 'Carga' }), kg, focusRuler(kg.querySelector('input')),
        h('span', { class: 'focus-label', text: 'Repetições' }), reps,
        set.type === 'failure' ? h('p', { class: 'focus-meta', text: 'Até a falha · RIR 0' }) : extra);
      var btn = h('button', { type: 'button', class: 'focus-confirm', text: 'Confirmar série ' + (idx + 1),
        onclick: function () {
          if (!validFocus(f) || f.pause) return;
          var candidate = workCandidate(set, hint);
          if (!C.workSetDone(candidate) || hasInvalidSetField(candidate)) {
            var offset = firstInvalidFieldOffset(candidate);
            if (offset === 2) extra.open = true;
            error.textContent = ['Confira a carga em kg.', 'Informe as repetições em números inteiros.', 'Confira o RIR ou deixe em branco.'][offset];
            controls.querySelectorAll('input')[offset].focus();
            haptic('error');
            return;
          }
          var before = f.card;
          confirmCardSet(f.i, { idx: idx, candidate: candidate });
          if (f.card !== before) return;
          if (trainingFocus === f) drawTrainingFocus(true);
        } });
      var info = C.restPresetsFor(card.p);
      var note = count && idx + 1 >= count ? 'Última série planejada' : idx + 1 >= C.maxWorkSets(S.catalog) ? 'Última série disponível' : 'Descanso de ' + C.formatRestClock(info.suggested) + ' após confirmar';
      var nextDrop = card.sets[idx + 1] && card.sets[idx + 1].type === 'dropset';
      var paired = pairIndex(card);
      if (paired >= 0) note = 'Supersérie com ' + cards()[paired].name + ' · cargas separadas';
      if (nextDrop) note = 'A seguir · drop set sem descanso';
      if (rest.alertActive) {
        meta.insertBefore(h('strong', { class: 'focus-rest-done', role: 'status', text: 'Descanso concluído' }), meta.firstChild);
      }
      append(controls, dropCountPicker(card, idx, set, f.i, f));
      if (suggestion) content.appendChild(suggestion);
      content.appendChild(controls);
      f.panel.appendChild(error);
      f.panel.appendChild(h('div', { class: 'focus-footer' }, h('p', { text: note }), btn));
    }
    f.dialog.scrollTop = 0;
    title.focus({ preventScroll: true });
    moveGuide(f.face, origin);
    if (arrival) {
      var flight = f.face.getAnimations && f.face.getAnimations().find(function (a) {
        return a.id === 'guide-travel';
      });
      function land(completed) {
        if (trainingFocus !== f || f.arrival !== arrival || !f.pause || !rest.active) return;
        f.arrival = null;
        var remaining = rest.endAt - nowMs();
        syncFocusDial(remaining);
        if (completed && remaining > 5000 && !document.hidden && !restPageSuspended &&
            !authV4ReducedMotion() && validFocus(f)) f.orb.nod();
      }
      if (flight && flight.finished) {
        flight.finished.then(function () { land(true); }, function () { land(false); });
      } else land(true);
    }
  }

  function syncFocusDial(remMs) {
    var f = trainingFocus;
    if (!f || !f.pause) return;
    f.panel.style.setProperty('--remaining', (C.restProgress(remMs, rest.totalMs) * 360) + 'deg');
    if (remMs <= 5000) f.arrival = null;
    if (f.orb && !f.arrival) f.orb.mood(remMs <= 5000 ? 'focus' : 'rest');
  }

  function confirmCardSet(i, focusTarget) {
    var card = cards()[i];
    if (!card) return;
    if (focusTarget && (!Number.isInteger(focusTarget.idx) || focusTarget.idx < 0 ||
        focusTarget.idx > card.sets.length || focusTarget.idx >= C.maxWorkSets(S.catalog))) return;
    userInteractedSinceBoot = true;
    wake();
    clearRestAlert();
    var restInfo = C.restPresetsFor(card.p);
    // The visible set stays selected even if another row is already filled.
    var action = focusTarget ? { kind: 'fill_and_confirm', idx: focusTarget.idx } : analyzeConfirmAction(card);

    if (action.kind === 'confirm_filled') {
      if (standalone) {
        var invalid = action.completes ? card.sets.findIndex(hasInvalidSetField) :
          (hasInvalidSetField(card.sets[action.idx]) ? action.idx : -1);
        if (invalid >= 0) {
          strollDisarm();
          var offset = firstInvalidFieldOffset(card.sets[invalid]);
          focusCardSetField(i, invalid, offset);
          say('focused', 'Confira ' + ['a carga', 'as repetições', 'o RIR'][offset] + ' da série ' + (invalid + 1) + '.');
          haptic('error');
          return;
        }
      }
      if (action.bulk) {
        // "Concluir exercício" applies to the whole card, unlike the focus dialog.
        card.sets.forEach(function (set) {
          if (C.workSetDone(set) && !hasInvalidSetField(set)) markSetConfirmed(set, true);
        });
      } else markSetConfirmed(card.sets[action.idx], true);
      if (standalone) saveDraft(form());
      var el1 = cardEls[i];
      if (el1 && el1._trail) syncWorkSeries(el1, card, i);
      if (el1 && el1._suggest) el1._suggest._sync();
      if (Avatar && Avatar.pulse) Avatar.pulse('nod');
      syncProgress();
      updateMainForForm();
      if (advanceTechnique(i, action.idx)) return;
      if (action.completes && analyzeConfirmAction(card).kind === 'finish') {
        finishExerciseFromButton(card);
      } else {
        startRest(restInfo.suggested, card.name);
      }
      return;
    }

    if (action.kind === 'finish') {
      if (Avatar && Avatar.pulse) Avatar.pulse('nod');
      finishExerciseFromButton(card);
      return;
    }

    if (action.kind === 'add_set') {
      card.sets.push(C.newSet());
      haptic('light');
      replaceCard(i);
      changed(true);
      focusCardSetInput(i, 'work', card.sets.length - 1);
      return;
    }

    if (action.kind === 'rest_only') {
      startRest(restInfo.suggested, card.name);
      return;
    }

    // action.kind === 'fill_and_confirm'
    var targetIdx = action.idx;
    var existing = targetIdx < card.sets.length ? card.sets[targetIdx] : null;
    if (existing && hasInvalidSetField(existing)) {
      focusCardSetField(i, targetIdx, firstInvalidFieldOffset(existing));
      haptic('light');
      say('focused', 'Confira ' + ['a carga', 'as repetições', 'o RIR'][firstInvalidFieldOffset(existing)] +
        ' da série ' + (targetIdx + 1) + ' para confirmar.');
      return;
    }

    var cand = focusTarget ? focusTarget.candidate : workCandidate(existing, workHint(card, targetIdx, C.parseLastWork(card.l) || []));
    if (!C.workSetDone(cand) || hasInvalidSetField(cand)) {
      var field = firstInvalidFieldOffset(cand);
      focusCardSetField(i, existing ? targetIdx : Math.max(0, targetIdx - 1), field);
      haptic('light');
      say('focused', 'Confira ' + ['a carga', 'as repetições', 'o RIR'][field] + ' da série ' + (targetIdx + 1) + ' para confirmar.');
      return;
    }
    var targetSet = existing || cand;
    if (!existing) card.sets.push(targetSet);
    else Object.assign(targetSet, cand);
    repeatedBatches.delete(card.sets);
    markSetConfirmed(targetSet, true);
    replaceCard(i);
    if (Avatar && Avatar.pulse) Avatar.pulse('nod');
    changed(false, { cardIndex: i, setIndex: targetIdx });
    if (standalone) saveDraft(form());

    if (advanceTechnique(i, targetIdx)) return;
    var next = (standalone || focusTarget) && analyzeConfirmAction(card);
    if (next ? next.kind === 'finish' : plannedDone(card)) {
      finishExerciseFromButton(card);
    } else if (!focusTarget || next.kind !== 'rest_only') {
      startRest(restInfo.suggested, card.name);
    }
  }

  // A drop continues the current exercise. In a pair the side with fewer
  // confirmed rounds goes next; rest starts only after both sides finished.
  function advanceTechnique(i, idx) {
    var list = cards(), card = list[i];
    if (!C.techniquesEnabled(S.catalog)) return false;
    var following = card.sets[idx + 1];
    if (following && following.type === 'dropset' && !isSetConfirmed(following)) {
      if (rest.active) stopRest(true);
      if (!trainingFocus) focusCardSetInput(i, 'work', idx + 1);
      return true;
    }
    var k = pairIndex(card);
    if (k < 0) return false;
    var other = list[k], next = analyzeConfirmAction(other);
    if (next.kind === 'finish' || next.kind === 'rest_only') return false;
    function rounds(c) {
      return c.sets.filter(function (s) { return isSetConfirmed(s) && s.type !== 'dropset'; }).length;
    }
    var pause = rounds(card) <= rounds(other);
    if (rest.active) stopRest(true);
    strollStop();
    card.open = false;
    other.open = true;
    focusedCard = k;
    replaceCard(i, null, true);
    replaceCard(k, null, true);
    var f = trainingFocus;
    if (f) {
      f.card = other;
      f.i = k;
      f.dialog.setAttribute('aria-label', 'Modo foco · ' + other.name);
    }
    saveDraft();
    if (pause) startRest(C.restPresetsFor(card.p).suggested, other.name);
    else say('focused', 'Supersérie · ' + other.name);
    syncDailyEntry();
    if (f) drawTrainingFocus(pause);
    else scrollInto(cardEls[k], 'start');
    return true;
  }

  function workCandidate(existing, hint) {
    var cand = existing
      ? { kg: existing.kg, reps: existing.reps, rir: existing.rir }
      : C.newSet();
    if (isBlank(cand.kg) && hint && !isBlank(hint.kg)) {
      var kgNum = C.parseDecimal(hint.kg);
      cand.kg = Number.isFinite(kgNum) ? C.formatBR(kgNum) : String(hint.kg);
    }
    if (isBlank(cand.reps) && hint && !isBlank(hint.reps)) {
      cand.reps = String(hint.reps);
    }
    if (isBlank(cand.rir) && hint && hint.rir !== undefined && !isBlank(hint.rir)) {
      cand.rir = String(hint.rir);
    }
    return cand;
  }

  /* load suggestion (standalone) --------------------------------------------------------------- */

  var suggestionHidden = {}; // survives a blocked localStorage for the length of the page

  function suggestionHiddenKey() {
    return 'shape-standalone:progression-dismiss:v1:' + encodeURIComponent(account);
  }

  /** Dismissed until the exercise has a newer session (the next workout). */
  function suggestionDismissed(name, date) {
    var id = C.fold(name);
    var saved = localRead(suggestionHiddenKey());
    return suggestionHidden[account + '|' + id] === date || !!(saved && saved[id] === date);
  }

  function dismissSuggestion(name, date) {
    var id = C.fold(name);
    var saved = localRead(suggestionHiddenKey()) || {};
    saved[id] = date;
    suggestionHidden[account + '|' + id] = date;
    localWrite(suggestionHiddenKey(), saved);
  }

  /** The server's suggestion for this card today, or null (Telegram, another day, stale cache, hidden). */
  function suggestionFor(card) {
    if (!standalone || !account || !card || !S.workout.session) return null;
    // Logging a past date: the suggestion may come from a session that happened after it.
    if (S.workout.date !== S.today) return null;
    // This session's row only: the same exercise in another session follows another prescription.
    var row = S.catalog.plan.filter(function (r) {
      return r.s === S.workout.session && C.sameName(r.e, card.name);
    })[0];
    var next = row && row.next;
    if (!next || suggestionDismissed(card.name, next.date)) return null;
    // A cached catalog can be old: same limits as the server (not logged today, 21 days at most).
    var age = (Date.parse(S.today) - Date.parse(next.date)) / 86400000;
    if (!(age >= 1 && age <= 21)) return null;
    return next;
  }

  /** Shown only while series 1 can take it or already holds it; pain or other values drop it. */
  function suggestionShown(card, next) {
    var state = next ? C.suggestionState(card, next, isSetConfirmed(card.sets[0])) : '';
    return state === 'ready' || state === 'applied';
  }

  /** Series 1 gets the suggested kg and reps. RIR, type and confirmation stay as they were. */
  function applySuggestion(card, next, blankSet) {
    if (!card.sets[0]) card.sets.push(blankSet || C.newSet());
    card.sets[0].kg = C.formatBR(next.kg);
    card.sets[0].reps = String(next.reps);
  }

  function focusSuggestionChip(root) {
    var chip = root && root.querySelector('.suggest-chip');
    if (chip) chip.focus({ preventScroll: true });
  }

  // Why a suggestion no longer takes the fill: [short line on the chip, what a reader hears].
  var SUGGESTION_OFF = {
    pain: ['Dor registrada', 'dor registrada no exercício'],
    confirmed: ['Já confirmada', 'série 1 já confirmada'],
    filled: ['Já preenchida', 'série 1 já preenchida'],
  };

  /**
   * The suggestion block, in the card or in the focus view. A tap fills series 1 only while it
   * has no kg nor reps; it never confirms, sends or starts a rest. While the user types, the
   * block keeps its place and height (no jump under a finger on a stepper): a state that no
   * longer takes the fill turns the chip inert and says why; the card's next render drops it.
   * In the focus view the date and reason sit inside the chip, to keep "Confirmar" on screen.
   */
  function suggestionBox(card, next, opts) {
    var text = C.suggestionText(next);
    var basisText = text.date + (text.why ? ' · ' + text.why : '');
    var kind = h('span', { class: 'suggest-kind' });
    var target = h('b', { class: 'suggest-target' });
    var basis = h(opts.focus ? 'span' : 'p', { class: 'suggest-why' },
      h('span', { class: 'suggest-date', text: text.date }), text.why ? ' · ' + text.why : null);
    var chip = h('button', { type: 'button', class: 'suggest-chip',
      onclick: function () { if (box._sync() === 'ready') opts.apply(); } }, kind, target, opts.focus ? basis : null);
    var help = opts.focus ? null : guideHelp('progression');
    var hide = opts.dismiss ? h('button', { type: 'button', class: 'btn-x', text: '×',
      'aria-label': 'Esconder sugestão de ' + card.name, onclick: opts.dismiss }) : null;
    var box = h('div', { class: 'suggest' + (help ? ' has-help' : '') + (hide ? '' : ' is-bare') },
      chip, help, hide, opts.focus ? null : basis);
    // In the focus view the date and reason are inside the button, so its name carries them too.
    var tail = opts.focus ? ' ' + basisText + '.' : '';
    box._sync = function () {
      var state = C.suggestionState(card, next, isSetConfirmed(card.sets[0]));
      var off = SUGGESTION_OFF[state];
      box.setAttribute('data-state', state);
      kind.textContent = state === 'ready' ? text.action : state === 'applied' ? 'Falta confirmar' : 'Sugestão pausada';
      target.textContent = off ? off[0] : text.target;
      chip.setAttribute('aria-label', (state === 'ready'
        ? text.action + ' ' + text.target + '. Toque para preencher a série 1 de ' + card.name + ', sem confirmar.'
        : state === 'applied' ? 'Falta confirmar ' + text.target + ' na série 1 de ' + card.name + '.'
          : 'Sugestão pausada: ' + off[1] + '.') + tail);
      // Inert but still focusable, so a reader hears the new state after the tap.
      if (state === 'ready') chip.removeAttribute('aria-disabled');
      else chip.setAttribute('aria-disabled', 'true');
      return state;
    };
    box._sync();
    return box;
  }

  /** The suggestion under the card's reference row. A tap only fills series 1; nothing is sent. */
  function loadSuggestionRow(card, i) {
    var next = suggestionFor(card);
    if (!suggestionShown(card, next)) return null;
    return suggestionBox(card, next, {
      apply: function () {
        applySuggestion(card, next);
        haptic('light');
        replaceCard(i);
        motion('fill', cardEls[i]);
        // Quiet: filled is not lifted, so no celebration yet.
        changed(true, { quiet: true });
        focusSuggestionChip(cardEls[i]);
      },
      dismiss: function () {
        dismissSuggestion(card.name, next.date);
        replaceCard(i);
        var head = cardEls[i] && cardEls[i].querySelector('.card-head');
        if (head) head.focus({ preventScroll: true });
      },
    });
  }

  /** Series 1 in the focus view: the same block, without ×; hiding stays a choice made in the card. */
  function focusSuggestionBox(f, card, blankSet) {
    var next = suggestionFor(card);
    if (!suggestionShown(card, next)) return null;
    return suggestionBox(card, next, { focus: true,
      apply: function () {
        if (!validFocus(f) || f.pause) return;
        applySuggestion(card, next, blankSet);
        haptic('light');
        replaceCard(f.i, null, true);
        changed(true, { quiet: true });
        if (trainingFocus !== f) return;
        drawTrainingFocus();
        focusSuggestionChip(f.panel);
      },
    });
  }

  function renderCard(card, i, errors) {
    var errs = errors.filter(function (e) { return e.card === i; });
    var status = errs.length ? 'error' : C.cardIsEmpty(card) ? 'empty' : 'filled';
    var bodyId = 'card-body-' + i;
    var summary = h('span', { class: 'card-summary', text: cardSummary(card) });
    var headBtn = h('button', {
      type: 'button', class: 'card-head', 'aria-expanded': String(!!card.open), 'aria-controls': bodyId,
      onclick: function () {
        clearRestAlert();
        strollStop();
        focusedCard = i;
        card.open = !card.open;
        replaceCard(i);
        syncDailyEntry();
        perch(card.open ? cardEls[i] : null, { mode: 'card' });
        if (card.open) choreograph('notice', cardEls[i]);
        syncDockQuiet();
        scheduleSave();
      },
    },
    h('span', { class: 'dot', 'aria-hidden': 'true' }),
    h('span', {}, h('span', { class: 'card-name', text: card.name }),
      card.supersetWith ? h('span', { class: 'card-group pair-tag', text: 'Supersérie · ' + card.supersetWith }) : card.group ? h('span', { class: 'card-group', text: card.group }) : null),
    h('span', {}, summary, h('span', { class: 'chev', 'aria-hidden': 'true' }, icon('chevron'))));

    var el = h('article', { class: 'card' + (standalone ? ' workout-card' : '') + (card.open ? ' is-open' : ''), 'data-status': status, 'data-card-index': i }, headBtn);
    var planned = targetRows(card);
    if ((planned && doneSets(card) < planned) || (standalone && analyzeConfirmAction(card).kind === 'confirm_filled')) {
      el.setAttribute('data-incomplete', 'true');
    }
    el._summary = summary;
    el._done = doneSets(card);
    if (!card.open) return el;

    var guide = exerciseGuideButton(card, 'card');
    if (guide) el.appendChild(guide);
    var body = h('div', { class: 'card-body', id: bodyId });
    var last = C.parseLastWork(card.l) || [];
    var refs = h('div', { class: 'ref' },
      h('div', { class: 'ref-box' + (card.p ? '' : ' empty') },
        card.p ? h('b', { text: card.p, 'aria-label': 'Plano · ' + card.p }) : null));
    body.appendChild(refs);


    var refActions = [];
    if (C.repeatSets(card.l, S.catalog)) {
      refActions.push(h('button', {
        type: 'button', class: 'btn-soft repeat',
        onclick: function () {
          var repeated = C.repeatSets(card.l, S.catalog);
          if (!repeated) { say('alert', 'Confira as séries no histórico antes de continuar.'); return; }
          card.sets = repeated;
          if (standalone) repeatedBatches.set(repeated, repeated.length);
          haptic('light');
          replaceCard(i);
          motion('fill', cardEls[i]);
          changed(true, { action: 'repeat', cardIndex: i });
        },
      }, icon('repeat'), 'Repetir última'));
    } else if (last.length > C.maxWorkSets(S.catalog)) {
      refActions.push(h('small', { text: 'A última sessão tem ' + last.length +
        ' séries. Nesta versão, cabem até ' + C.maxWorkSets(S.catalog) + ' por exercício.' }));
    }
    if (standalone && account) {
      refActions.push(h('button', {
        type: 'button',
        class: 'btn-soft history-btn',
        'aria-label': 'Ver histórico de ' + card.name,
        onclick: function () { openExerciseHistory(card.name); },
      }, icon('clock'), 'Ver histórico'));
    }
    if (card.l || refActions.length) {
      refs.appendChild(h('details', { class: 'work-history' },
        h('summary', {}, last.length ? 'Última · ' + formatSetPillValue(last[0]) : 'Histórico'),
        h('div', { class: 'ref-box' }, h('small', { text: 'Última sessão' }), h('b', { text: card.l || 'Sem registro' })),
        h('div', { class: 'ref-actions' }, refActions)));
    }
    var pair = C.techniquesEnabled(S.catalog) ? pairPicker(card, i) : null;
    var options = h('details', { class: 'work-extras' },
      h('summary', { text: pair ? 'Supersérie, descanso e mais' : 'Descanso e mais' }), pair);
    if (pair && card.supersetWith) {
      body.appendChild(h('button', { type: 'button', class: 'pair-link',
        text: 'Editar carga de ' + card.supersetWith + ' ↗',
        onclick: function () {
          var k = pairIndex(card);
          if (k < 0) return;
          if (!cards()[k].open) cardEls[k].querySelector('.card-head').click();
          else {
            focusedCard = k;
            syncDailyEntry();
            scheduleSave();
          }
          scrollInto(cardEls[k], 'start');
        } }));
    }
    var suggestion = loadSuggestionRow(card, i);
    if (suggestion) body.appendChild(suggestion);
    el._suggest = suggestion;

    var trail = h('div', { class: 'set-trail', role: 'group', 'aria-label': 'Séries de ' + card.name });
    el._trail = trail;
    el._workRows = [];
    el._showAll = !!errs.length;
    if (standalone && account && window.HTMLDialogElement && window.HTMLDialogElement.prototype.showModal) {
      var focusEntry = h('button', { type: 'button', class: 'focus-enter', text: 'Modo foco',
        'aria-label': 'Modo foco · ' + card.name, onclick: function () { openTrainingFocus(i); } });
      body.appendChild(h('div', { class: 'focus-tools' }, trail, focusEntry));
    } else body.appendChild(trail);

    card.sets.forEach(function (s, j) {
      var hint = workHint(card, j, last);
      var label = 'Série ' + (j + 1) + (planned && j < planned ? ' de ' + planned : '');
      var type = techniquePicker(card, j, s, i);
      var remove = card.sets.length > 1 ? h('button', { type: 'button', class: 'btn-x', 'aria-label': 'Remover série ' + (j + 1), text: '×',
          onclick: function (e) {
            if (s.type !== 'dropset' && card.sets[j + 1] && card.sets[j + 1].type === 'dropset') {
              focusCardSetInput(i, 'work', j + 1);
              say('alert', 'Antes de remover a série, altere ou remova os drops seguintes.');
              return;
            }
            card.sets.splice(j, 1);
            replaceCard(i, e.currentTarget.closest('.set'));
            changed(true);
          } }) : null;
      var load = stepper({ value: s.kg, step: 2.5, min: C.LIMITS.KG_MIN, max: C.LIMITS.KG_MAX,
        start: hint ? hint.kg : null, adjustFromHint: standalone, unit: standalone ? null : 'kg',
        label: 'kg da série ' + (j + 1), big: !standalone, caption: standalone ? 'Carga (kg)' : null,
        path: 'work[' + j + '].kg', say: 'Os botões andam 2,5 kg. Vírgula vale: 82,5.',
        onChange: function (v) { s.kg = v; liveCard(i, j); } });
      var reps = stepper({ value: s.reps, step: 1, min: C.LIMITS.REPS_MIN, max: C.LIMITS.REPS_MAX,
        start: hint ? hint.reps : null, adjustFromHint: standalone, label: 'reps da série ' + (j + 1), integer: true,
        caption: standalone ? 'Repetições' : 'reps', path: 'work[' + j + '].reps',
        say: 'Reps de trabalho, sem contar aquecimento.', onChange: function (v) { s.reps = v; liveCard(i, j); } });
      var drops = dropCountPicker(card, j, s, i);
      var extraTitle = h('summary', {});
      function refreshExtraTitle() {
        var title = !standalone || isBlank(s.rir) ? 'RIR' : 'RIR ' + s.rir;
        var count = drops && Number(drops.value);
        if (count) title += ' · ' + plural(count, 'drop', 'drops');
        else if (drops) title += ' e drops';
        extraTitle.textContent = title;
      }
      refreshExtraTitle();
      var rir = stepper({ value: s.rir, fixed: s.type === 'failure', step: 1, min: C.LIMITS.RIR_MIN,
        max: C.LIMITS.RIR_MAX, start: hint ? C.parseDecimal(hint.rir) : null, label: 'RIR da série ' + (j + 1),
        caption: s.type === 'failure' ? 'RIR na falha' : 'RIR (opcional)', path: 'work[' + j + '].rir',
        say: 'RIR: quantas reps ainda sobravam.', help: j === 0 ? guideHelp('rir') : null,
        onChange: function (v) { s.rir = v; refreshExtraTitle(); liveCard(i, j); } });
      var extra = h('details', { class: 'series-extra', open: !!errs.length || (!standalone && !isBlank(s.rir)) },
        extraTitle, h('div', { class: 'series-adjustments' }, rir, drops));
      var workRow;
      if (standalone) {
        workRow = h('div', { class: 'set work-row', role: 'group', 'aria-label': label },
          h('span', { class: 'set-label', text: label }),
          h('div', { class: 'work-values' }, load, reps),
          h('div', { class: 'set-head' }, type, remove), extra);
      } else {
        workRow = h('div', { class: 'set', hidden: j < card.sets.length - 1 && isSetConfirmed(s) &&
            C.workSetDone(s) && !hasInvalidSetField(s) && !errs.length },
          h('div', { class: 'set-head' }, h('span', { class: 'set-label', text: label }), type, remove),
          load, h('div', { class: 'pair' }, reps, extra));
      }
      el._workRows.push(workRow);
      body.appendChild(workRow);
    });

    var confirmBtn = h('button', {
      type: 'button',
      class: 'confirm-set-btn',
      onclick: function () {
        if (el._returnToSet) {
          el._editSet = null;
          syncWorkSeries(el, card, i);
          return;
        }
        confirmCardSet(i);
      },
    });
    el._confirmBtn = confirmBtn;
    syncWorkSeries(el, card, i);
    body.appendChild(confirmBtn);

    var restInfo = C.restPresetsFor(card.p);
    options.appendChild(h('div', { class: 'rest-row' },
      h('span', { class: 'rest-row-label' }, icon('clock'), 'Descanso'),
      h('div', { class: 'rest-chips' }, restInfo.presets.map(function (sec) {
        var chipLabel = C.formatRestChip(sec);
        var cls = 'rest-chip' + (sec === restInfo.prescribed ? ' is-suggested' : '');
        return h('button', {
          type: 'button',
          class: cls,
          'aria-label': 'Descanso de ' + chipLabel + ' para ' + card.name,
          text: chipLabel,
          onclick: function () { startRest(sec, card.name); },
        });
      }))));

    [['warmup', 'Aquecimento'], ['feeder', 'Feeder']].forEach(function (pair) {
      var k = pair[0];
      var set = card[k];
      if (!set) return;
      body.appendChild(h('div', { class: 'set warm set-' + k },
        h('div', { class: 'set-head' },
          h('span', { class: 'set-label' }, h('span', { class: 'kind-dot' }), pair[1]),
          h('button', { type: 'button', class: 'btn-x', 'aria-label': 'Remover ' + pair[1].toLowerCase(), text: '×', onclick: function (e) { card[k] = null; replaceCard(i, e.currentTarget.closest('.set')); changed(true); } })),
        h('div', { class: 'pair' },
          stepper({ value: set.kg, step: 2.5, min: C.LIMITS.KG_MIN, max: C.LIMITS.KG_MAX, label: 'kg do ' + pair[1].toLowerCase(), caption: 'kg',
            path: k + '.kg', say: pair[1] + ' não conta como série de trabalho.', onChange: function (v) { set.kg = v; liveCard(i); } }),
          stepper({ value: set.reps, step: 1, min: C.LIMITS.REPS_MIN, max: C.LIMITS.REPS_MAX, label: 'reps do ' + pair[1].toLowerCase(), integer: true, caption: 'reps',
            path: k + '.reps', say: pair[1] + ' não conta como série de trabalho.', onChange: function (v) { set.reps = v; liveCard(i); } }))));
    });

    if (card.showPain || !isBlank(card.pain)) {
      body.appendChild(h('div', { class: 'field-row' },
        h('div', { class: 'field-label' }, h('span', { text: 'Dor (0 a 10)' })),
        h('div', { class: 'pain-row pair' },
          h('div', {},
            stepper({ value: card.pain, step: 1, min: C.LIMITS.PAIN_MIN, max: C.LIMITS.PAIN_MAX, start: 0, label: 'dor de 0 a 10', integer: true,
              path: 'pain', say: 'Dor: 0 é nenhuma, 10 é parar na hora.', onChange: function (v) { card.pain = v; liveCard(i); } })),
          h('p', { class: 'hint m-0', text: 'Vazio = não informado.' }))));
    }

    if (card.showNote || !isBlank(card.note)) {
      var counter = h('span', { class: 'counter', text: (card.note || '').length + '/' + C.LIMITS.NOTE_MAX });
      var ta = h('textarea', {
        class: 'textarea', rows: '2', maxlength: String(C.LIMITS.NOTE_MAX), placeholder: 'Ex.: ombro ok, pegada fechada',
        'aria-label': 'Nota do exercício', 'data-error-path': 'note', 'data-say': 'Nota curta, até 200 caracteres.', value: card.note || '',
        oninput: function () { card.note = ta.value; counter.textContent = ta.value.length + '/' + C.LIMITS.NOTE_MAX; noteErr.check(); liveCard(i); },
      });
      var noteErr = formulaHint(ta, 'A nota');
      body.appendChild(h('div', { class: 'field-row' }, h('label', { class: 'field-label' }, h('span', { text: 'Nota' }), counter), ta, noteErr));
    }

    var extras = [];
    if (card.sets.length < C.maxWorkSets(S.catalog)) extras.push(['Série ' + (card.sets.length + 1), 'work', function () { card.sets.push(C.newSet()); }]);
    if (!card.warmup) extras.push(['Aquecimento', 'warmup', function () { card.warmup = { kg: '', reps: '' }; }]);
    if (!card.feeder) extras.push(['Feeder', 'feeder', function () { card.feeder = { kg: '', reps: '' }; }]);
    if (!card.showPain && isBlank(card.pain)) extras.push(['Dor', 'pain', function () { card.showPain = true; }]);
    if (!card.showNote && isBlank(card.note)) extras.push(['Nota', 'note', function () { card.showNote = true; }]);
    if (extras.length) {
      options.appendChild(h('div', { class: 'extras' }, extras.map(function (x) {
        return h('button', { type: 'button', class: 'extra', text: x[0], onclick: function () {
          x[2]();
          haptic('light');
          replaceCard(i);
          changed(true);
          if (standalone) focusCardSetInput(i, x[1], card.sets.length - 1);
        } });
      })));
    }
    body.appendChild(options);

    var ul = h('ul', { class: 'errors' });
    errs.forEach(function (e) { ul.appendChild(h('li', { text: capFirst(e.message.replace(card.name + ': ', '')) })); });
    ul.hidden = !errs.length;
    el._errors = ul;
    body.appendChild(ul);

    if (!card.fromPlan) {
      body.appendChild(h('div', { class: 'card-foot' }, h('button', {
        type: 'button', class: 'btn-text danger', text: 'Remover exercício',
        onclick: function () { dropping(el, function () { unlinkPair(card); cards().splice(i, 1); renderWorkout(); changed(true); }); },
      })));
    }
    el.appendChild(body);
    return el;
  }

  function isBlank(v) { return v === null || v === undefined || String(v).trim() === ''; }

  /** Inline message under a free-text field that starts with = + - or @ (the bot refuses those). */
  function formulaHint(field, label) {
    var p = h('p', { class: 'field-error', role: 'alert' });
    p.check = function () {
      var m = C.formulaProblem(field.value);
      p.textContent = m ? label + ' ' + m + '.' : '';
      p.hidden = !m;
      field.classList.toggle('is-bad', !!m);
    };
    p.check();
    return p;
  }

  /** `leaving`: the block of the old card this re-render drops (it fades out instead of vanishing).
   *  `still`: no motion here (the exercise beat in src/stroll.js animates the swap itself). */
  function replaceCard(i, leaving, still) {
    var old = cardEls[i];
    var card = cards()[i];
    var fresh = renderCard(card, i, S.showErrors ? build().errors : []);
    if (standalone && fresh._trail && old && old._editSet && card.sets.includes(old._editSet)) {
      fresh._editSet = old._editSet;
      syncWorkSeries(fresh, card, i);
    }
    cardEls[i] = fresh;
    if (!old || !old.parentNode) return;
    var after = still ? null : motion('snapshot', old, leaving);
    old.parentNode.replaceChild(fresh, old);
    if (after) after(fresh, els.view);
    if (isVoiceActive()) setFormLocked(true);
  }

  /** Typing inside a card: refresh its head (summary, status) without rebuilding the inputs. */
  function liveCard(i, j) {
    var card = cards()[i];
    var el = cardEls[i];
    if (el) {
      var was = el.getAttribute('data-status'), done = doneSets(card);
      el._summary.textContent = cardSummary(card);
      if (!S.showErrors) el.setAttribute('data-status', C.cardIsEmpty(card) ? 'empty' : 'filled');
      if (was === 'empty' && el.getAttribute('data-status') === 'filled') motion('pop', el.querySelector('.dot'));
      if (done > el._done) { // one more set with kg and reps: the summary and Shape acknowledge it
        motion('pop', el._summary);
        if (Avatar && Avatar.pulse) Avatar.pulse('nod');
      }
      if (j !== undefined && card.sets[j] && (!C.workSetDone(card.sets[j]) || hasInvalidSetField(card.sets[j]))) {
        markSetConfirmed(card.sets[j], false);
      }
      if (j !== undefined && card.sets[j + 1]) {
        var hint = workHint(card, j + 1, C.parseLastWork(card.l) || []);
        var inputs = el.querySelectorAll('.step-input');
        ['kg', 'reps', 'rir'].forEach(function (key, offset) {
          inputs[(j + 1) * 3 + offset]._setStart(hint && hint[key]);
        });
      }
      if (el._trail) syncWorkSeries(el, card, i);
      if (el._suggest) el._suggest._sync();
      if (!trainingFocus) strollWatch(i, card, el._done, done, j);
      var planned = targetRows(card);
      if (!standalone || !el._trail) {
        if (planned && done < planned) el.setAttribute('data-incomplete', 'true');
        else el.removeAttribute('data-incomplete');
      }
      el._done = done;
    }
    changed(false, { cardIndex: i, setIndex: j });
  }

  /* exercise beat: Ember strolls to the next exercise (src/stroll.js) --------------------------- */

  // The last planned set is "done" as soon as kg and reps are valid, while the user may still be
  // typing (10 reps passes through 1). The beat waits until focus has left the card's fields and
  // nothing was touched for a moment, so it never interrupts typing or steals focus.
  var STROLL_QUIET_MS = 1800;
  var strollPending = null; // { card, timer }

  /** An explicit NxReps target whose sets are all filled (prose prescriptions never are). */
  function plannedDone(card) {
    var n = targetRows(card);
    return n !== null && card.sets.filter(C.workSetDone).length >= n;
  }
  function cardUnfinished(card) {
    var n = targetRows(card);
    return n !== null ? card.sets.filter(C.workSetDone).length < n : C.cardIsEmpty(card);
  }
  /** The next exercise to open: the first unfinished card after `i`, then from the top. */
  function nextUnfinished(i) {
    var list = cards();
    for (var k = 1; k < list.length; k++) {
      var j = (i + k) % list.length;
      if (cardUnfinished(list[j])) return j;
    }
    return -1;
  }
  function strollDisarm() {
    if (!strollPending) return;
    clearTimeout(strollPending.timer);
    strollPending = null;
  }
  function strollKick() {
    if (!strollPending) return;
    clearTimeout(strollPending.timer);
    strollPending.timer = setTimeout(strollFire, STROLL_QUIET_MS);
  }
  /** Drop a pending beat and land a running one on its end state; `all` also closes the finale. */
  function strollStop(all) {
    strollDisarm();
    if (!Stroll) return;
    if (Stroll.active()) Stroll.settle('cancel');
    if (all && Stroll.finaleOpen()) Stroll.closeFinale('cancel');
  }
  /** Called by liveCard after every work-set edit (`j` = the set typed in). */
  function strollWatch(i, card, before, now, j) {
    var n = targetRows(card);
    if (n === null) return;
    var mine = strollPending && strollPending.card === card;
    if (now >= n && before < n && j !== undefined && card.open) {
      strollDisarm();
      strollPending = { card: card, timer: null };
      strollKick();
    } else if (mine && now < n) strollDisarm();
    else if (mine) strollKick();
  }
  document.addEventListener('pointerdown', function () { strollKick(); }, true);

  function focusedField() {
    var a = document.activeElement;
    return a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) ? a : null;
  }
  function contains(box, el) {
    for (var n = el; n; n = n.parentNode) if (n === box) return true;
    return false;
  }
  function strollFire() {
    var p = strollPending;
    if (!p) return;
    p.timer = null;
    var i = cards().indexOf(p.card);
    if (i < 0 || !cardEls[i] || S.view !== 'workout' || S.screen !== 'form' || S.sheetOpen || isVoiceActive() ||
        sending || reviewTimer !== null || !p.card.open || !plannedDone(p.card)) { strollDisarm(); return; }
    var field = focusedField();
    if (field) {
      if (!contains(cardEls[i], field)) strollDisarm(); // typing somewhere else: the user took over
      return; // still typing in this card: focusout starts the quiet timer again
    }
    strollDisarm();
    var action = standalone && analyzeConfirmAction(p.card);
    if (action && action.kind === 'confirm_filled') {
      syncDailyEntry();
      say('focused', !action.completes || pairIndex(p.card) >= 0 || p.card.sets.some(C.techniqueLabel) ?
        'Confirme a série ' + (action.idx + 1) + ' de ' + p.card.name + ' para continuar.' :
        'Toque em Concluir exercício para confirmar as séries de ' + p.card.name + '.');
      return;
    }
    var k = nextUnfinished(i);
    if (k >= 0) runExerciseBeat(i, k);
    else if (C.pulsoPlan(cards(), currentPlan()).complete) runFinale(i);
  }

  function coachBottom() {
    var coach = els.shape && els.shape.parentNode;
    var r = coach && coach.getBoundingClientRect ? coach.getBoundingClientRect() : null;
    return r ? r.bottom || 0 : 0;
  }
  function dockInset() {
    if (!els.dock || els.dock.hidden || !els.dock.getBoundingClientRect) return 0;
    var r = els.dock.getBoundingClientRect();
    return r && r.height ? Math.max(0, (window.innerHeight || 0) - r.top) : 0;
  }
  function strollCue(name) {
    if (!Avatar || !Avatar.setMood) return;
    if (name === 'read' || name === 'perch') Avatar.setMood('idle');
    else if (name === 'grab') Avatar.setMood('focused');
  }
  /** What Ember looks at while it rests on the card: the next empty field, then the next card. */
  function ambientTargets() {
    var i = focusedCard;
    var el = Number.isInteger(i) ? cardEls[i] : null;
    if (!el || !el.parentNode) return {};
    var look = null;
    var inputs = el.querySelectorAll('.step-input');
    for (var n = 0; n < inputs.length; n++) if (!inputs[n].value) { look = inputs[n]; break; }
    var peek = cardEls[i + 1] ? cardEls[i + 1].querySelector('.card-head') : null;
    return { look: look, peek: peek };
  }

  function runExerciseBeat(i, k) {
    var list = cards(), done = list[i], next = list[k];
    var oldEl = cardEls[i], headEl = cardEls[k];
    var commit = function () {
      done.open = false;
      next.open = true;
      replaceCard(i, null, true);
      replaceCard(k, null, true);
      focusedCard = k;
      syncDailyEntry();
      syncDockQuiet();
      scheduleSave();
      return { chip: cardEls[i], card: cardEls[k] };
    };
    var settled = function (how) {
      if (how === 'cancel') return;
      var last = C.parseLastWork(next.l);
      say('idle', next.name + (last && last[0] ? ': última vez ' + C.describeSet(last[0]) + '.' : ': bora pra primeira série.'));
      if (Stroll) Stroll.ambient({ avatar: Avatar, targets: ambientTargets });
    };
    glance(null);
    // aria-live: the bubble announces what the stroll shows.
    say('happy', done.name + ' fechado. Agora: ' + next.name + '.');
    haptic('success');
    if (trainingFocus && trainingFocus.card === done) {
      var f = trainingFocus;
      commit();
      f.card = next;
      f.i = k;
      f.dialog.setAttribute('aria-label', 'Modo foco · ' + next.name);
      drawTrainingFocus();
      if (f.orb && trainingFocus === f) {
        f.orb.mood('happy');
        f.reaction = setTimeout(function () {
          if (trainingFocus === f && !f.pause) f.orb.mood('idle');
        }, 850);
      }
      return;
    }
    var started = !!(Stroll && Stroll.exercise({
      avatar: Avatar, oldCard: oldEl, nextHead: headEl, commit: commit, root: els.view,
      topInset: coachBottom(), bottomInset: dockInset(), nextName: next.name,
      onCue: strollCue, onSettle: settled,
    }));
    if (!started) {
      if (done.open) commit();
      perch(cardEls[k], { mode: 'card' });
      settled('end');
    }
  }

  function runFinale(i) {
    // A filled prescription can still include a repeated set awaiting confirmation.
    var unfinished = standalone ? cards().findIndex(function (card) {
      return analyzeConfirmAction(card).kind === 'confirm_filled';
    }) : -1;
    if (unfinished >= 0) {
      var pendingCard = cards()[unfinished];
      if (trainingFocus) {
        runExerciseBeat(i, unfinished);
      } else {
        pendingCard.open = true;
        focusedCard = unfinished;
        replaceCard(unfinished, null, true);
        scrollInto(cardEls[unfinished].querySelector('.confirm-set-btn'));
      }
      syncDailyEntry();
      say('focused', 'Falta confirmar a série ' + (analyzeConfirmAction(pendingCard).idx + 1) + ' de ' + pendingCard.name + '.');
      return;
    }
    var refresh = trainingFocus && trainingFocus.refreshCapabilities;
    leaveTrainingFocus(false);
    if (refresh) renderWorkout();
    var list = cards();
    var worked = list.filter(function (c) { return doneSets(c) > 0; });
    var total = worked.reduce(function (sum, c) { return sum + doneSets(c); }, 0);
    list[i].open = false;
    replaceCard(i, null, true);
    focusedCard = null;
    syncDockQuiet();
    scheduleSave();
    glance(null);
    perch(null);
    say('record', standalone ? 'Séries feitas. Confira a sessão antes de salvar.' :
      'Treino feito! ' + plural(worked.length, 'exercício completo', 'exercícios completos') + '.');
    haptic('success');
    if (!Stroll) return;
    if (Avatar && Avatar.setForm) Avatar.setForm('revisao');
    Stroll.finale({
      avatar: Avatar,
      studio: standalone,
      title: standalone ? 'Séries feitas' : 'Treino feito',
      sub: standalone
        ? (S.workout.session || 'Treino') + ' · ' + C.shortDate(S.workout.date) + ' · Falta salvar'
        : (S.workout.session || 'Treino') + ' completo. Bom trabalho!',
      stats: [
        { value: worked.length, label: worked.length === 1 ? 'exercício' : 'exercícios' },
        { value: total, label: total === 1 ? 'série feita' : 'séries feitas' },
      ],
      items: worked.map(function (c) { return { name: c.name, meta: plural(doneSets(c), 'série', 'séries') }; }),
      primary: { text: 'Revisar e salvar', onClick: function () { goReview(); } },
      secondary: { text: 'Voltar à ficha' },
      onClose: function () { updateMood(); },
    });
  }

  function refreshErrors() {
    if (S.view === 'workout') {
      var errs = build().errors;
      cards().forEach(function (card, i) {
        var el = cardEls[i];
        if (!el) return;
        var mine = errs.filter(function (e) { return e.card === i; });
        el.setAttribute('data-status', mine.length ? 'error' : C.cardIsEmpty(card) ? 'empty' : 'filled');
        if (el._errors) {
          el._errors.replaceChildren.apply(el._errors, mine.map(function (e) { return h('li', { text: capFirst(e.message.replace(card.name + ': ', '')) }); }));
          el._errors.hidden = !mine.length;
        }
      });
    } else {
      var ferrs = build().errors;
      document.querySelectorAll('.plate-item').forEach(function (li, i) {
        var mine = ferrs.filter(function (e) { return e.item === i; });
        var bad = mine.length > 0;
        li.classList.toggle('bad', bad);
        if (li._error) {
          li._error.textContent = bad ? mine.map(function (e) { return capFirst(e.message.replace('Item ' + (i + 1) + ': ', '')); }).join(' · ') : '';
          if (bad) li._error.setAttribute('role', 'alert'); else li._error.removeAttribute('role');
          li._error.hidden = !bad;
        }
      });
    }
  }

  function resetWorkout() {
    var go = function () {
      stopRest(true);
      var f = form();
      f.cards = C.planCards(S.catalog, S.workout.session);
      f.complete = false;
      f.id = C.newSubmissionId(); // a new draft: sending it again on purpose is a new write
      S.showErrors = false;
      if (voiceBanner && voiceBanner.view === 'workout') voiceBanner = null;
      renderWorkout();
      changed(true);
    };
    if (!filledCount()) { go(); return; }
    confirmDialog('Apagar o que foi preenchido neste treino?', go);
  }

  function confirmDialog(text, ok) {
    if (inTelegram && tg.showConfirm && versionAtLeast('6.2')) {
      tg.showConfirm(text, function (yes) { if (yes) ok(); });
    } else if (window.confirm(text)) ok();
  }

  /* exercise picker (bottom sheet) ---------------------------------------------------------- */

  var sheetOpener = null;
  var sheetFocusTimer = null;

  function isElementConnected(el) {
    if (!el) return false;
    if (typeof el.isConnected === 'boolean') return el.isConnected;
    if (typeof document.contains === 'function') return document.contains(el);
    for (var cur = el; cur; cur = cur.parentNode) {
      if (cur === document || cur === document.body || cur === document.documentElement) return true;
    }
    return false;
  }

  function isSheetElVisible(el) {
    if (!el || el.hidden) return false;
    for (var cur = el; cur && cur !== document && cur.nodeType !== 9; cur = cur.parentNode) {
      if (cur.hidden || (cur.hasAttribute && cur.hasAttribute('hidden'))) return false;
      if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return false;
      if (cur === els.sheet) break;
    }
    if (typeof window.getComputedStyle === 'function') {
      try {
        var cs = window.getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
      } catch (e) { /* ignore */ }
    }
    return true;
  }

  function isSheetFocusable(el) {
    if (!el || !el.tagName || el.disabled || (el.hasAttribute && el.hasAttribute('disabled'))) return false;
    if (!isSheetElVisible(el)) return false;
    var ti = el.getAttribute ? el.getAttribute('tabindex') : null;
    if (ti === '-1') return false;
    var tag = el.tagName;
    if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return true;
    if (tag === 'A' && el.hasAttribute && el.hasAttribute('href')) return true;
    return ti !== null && ti !== '';
  }

  function sheetFocusables() {
    var out = [];
    function walk(node) {
      var kids = node && node.children ? node.children : [];
      for (var i = 0; i < kids.length; i++) {
        var c = kids[i];
        if (isSheetFocusable(c)) out.push(c);
        walk(c);
      }
    }
    walk(els.sheet);
    return out;
  }

  function onSheetKeydown(e) {
    if (!S.sheetOpen || exerciseGuideDialog) return;
    if (e.key === 'Escape') {
      closeSheet();
      return;
    }
    if (e.key !== 'Tab') return;
    var list = sheetFocusables();
    if (!list.length) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      var titleEl = $('sheet-title');
      if (titleEl && typeof titleEl.focus === 'function') titleEl.focus();
      return;
    }
    var first = list[0];
    var last = list[list.length - 1];
    var idx = list.indexOf(document.activeElement);
    if (e.shiftKey) {
      if (idx <= 0) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        last.focus();
      }
    } else if (idx < 0 || idx === list.length - 1) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      first.focus();
    }
  }

  var sheetDragDetach = null;
  function detachSheetDrag() {
    if (typeof sheetDragDetach === 'function') {
      try { sheetDragDetach(); } catch (e) { /* ignore */ }
      sheetDragDetach = null;
    }
  }

  var labelReader = null;
  function closeLabelReader() {
    if (labelReader) labelReader();
    labelReader = null;
  }
  var pilotCleanup = null;
  function discardPilot() {
    if (pilotCleanup) pilotCleanup();
    pilotCleanup = null;
  }
  function openPilot() {
    if (!window.ShapePilot || !hasFeature('pilotManagement') || !account || !S.catalog || S.catalog.view ||
      standaloneBusy || profileSubmitting || nutritionSubmitting) return;
    var owner = account;
    var gen = sessionGen;
    if (!currentCatalogOwner(owner, gen)) return;
    pilotCleanup = window.ShapePilot.open({
      h: h, coaching: hasFeature('coaching'), offer: hasFeature('offerSurvey'),
      present: function (root) { openSheet('Permissões e pesquisa', root, root); },
      close: closeSheet,
      current: function (root) {
        return S.sheetOpen && isElementConnected(root) && currentCatalogOwner(owner, gen);
      },
      request: function (path, method, data) {
        return standaloneRequest(path, method, data === undefined ? undefined : JSON.stringify(data), owner);
      },
      authError: function (error) {
        return (error.status === 401 || (error.status === 409 && error.code === 'account')) && handleSessionError(error);
      },
    });
  }
  function openSheet(title, content, focusEl) {
    discardPilot();
    closeLabelReader();
    userInteractedSinceBoot = true;
    strollStop(true);
    resetExerciseHistoryState();
    if (!S.sheetOpen) sheetOpener = document.activeElement || null;
    clearTimeout(sheetFocusTimer);
    sheetFocusTimer = null;
    detachSheetDrag();
    var gripEl = h('div', { class: 'sheet-grip', 'aria-hidden': 'true' });
    var titleEl = h('h2', { class: 'sheet-title', id: 'sheet-title', tabindex: '-1', text: title });
    els.sheet.replaceChildren(gripEl, titleEl, content);
    cancelReview();
    motion('keep', els.sheet); // reopened while it was still sliding out
    motion('keep', els.backdrop);
    els.sheet.hidden = false;
    els.backdrop.hidden = false;
    S.sheetOpen = true;
    sheetDragDetach = motion('attachSheetDrag', els.sheet, gripEl, closeSheet);
    document.removeEventListener('keydown', onSheetKeydown);
    document.addEventListener('keydown', onSheetKeydown);
    updateBack();
    syncVoiceDock();
    var target = focusEl || sheetFocusables()[0] || titleEl;
    if (target && typeof target.focus === 'function') {
      sheetFocusTimer = setTimeout(function () {
        sheetFocusTimer = null;
        if (S.sheetOpen && typeof target.focus === 'function') target.focus();
      }, 60);
    }
  }
  /** The state closes at once; the sheet and backdrop only finish sliding out (taps pass through). */
  function closeSheet() {
    discardPilot();
    closeLabelReader();
    resetExerciseHistoryState();
    clearTimeout(sheetFocusTimer);
    sheetFocusTimer = null;
    detachSheetDrag();
    document.removeEventListener('keydown', onSheetKeydown);
    [els.sheet, els.backdrop].forEach(function (el) {
      if (el.hidden) return;
      if (!motion('out', el, function () { el.hidden = true; })) el.hidden = true;
    });
    S.sheetOpen = false;
    updateBack();
    syncVoiceDock();
    var opener = sheetOpener;
    sheetOpener = null;
    if (opener && isElementConnected(opener) && typeof opener.focus === 'function') opener.focus();
    refreshWorkoutDay();
    if (S.workout && S.workout.planRetry) {
      // Let the sheet's action complete and mark any edits before reconciling.
      setTimeout(function () {
        if (S.workout && S.workout.planRetry && S.screen === 'form') reconcileOfflinePlan();
      }, 0);
    }
  }
  els.backdrop.addEventListener('click', closeSheet);

  /** Rows the exercise picker draws at a time; "Mostrar mais" adds the next ones. */
  var PICKER_PAGE = 60;

  function pickerCountText(total, drawn) {
    var label = total === 1 ? '1 exercício' : total + ' exercícios';
    return drawn < total ? label + ' · mostrando ' + drawn : label;
  }

  function openExercisePicker() {
    var resolveGuide = standalone && window.ShapeExerciseGuides && window.ShapeExerciseGuides.find;
    var present = cards().map(function (c) { return C.fold(c.name); });
    var options = [];
    var filters = { groups: [], equipment: [] };
    var chips = { groups: [], equipment: [] };
    var visible = [];
    var drawn = PICKER_PAGE;
    var filterBox = h('div', { class: 'ex-picker-filters' });
    var facetsOpen = '';
    var facetToggles = {};
    var count = h('p', { class: 'ex-picker-count', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' });
    var clearBtn = h('button', {
      type: 'button', class: 'btn-text ex-picker-clear', hidden: true, text: 'Limpar filtros',
      onclick: function () {
        filters.groups = [];
        filters.equipment = [];
        drawn = PICKER_PAGE;
        fill();
        input.focus();
      },
    });
    function facetRow(facet, label, values) {
      chips[facet] = values.map(function (f) {
        var tag = h('span', { class: 'tag' });
        var el = h('button', {
          type: 'button', class: 'chip', 'aria-pressed': String(filters[facet].indexOf(f.key) >= 0),
          onclick: function () {
            var chosen = filters[facet];
            var at = chosen.indexOf(f.key);
            if (at < 0) chosen.push(f.key);
            else chosen.splice(at, 1);
            drawn = PICKER_PAGE;
            haptic('select');
            fill();
          },
        }, h('span', { text: f.label }), tag);
        return { key: f.key, el: el, tag: tag };
      });
      if (!chips[facet].length) return null;
      var row = h('div', { class: 'ex-picker-chips', role: 'group', 'aria-label': label },
        chips[facet].map(function (c) { return c.el; }));
      if (!standalone) return row;
      var toggle = h('button', { type: 'button', class: 'btn-soft ex-picker-facet',
        onclick: function () { facetsOpen = facetsOpen === facet ? '' : facet; updateFacets(); } });
      facetToggles[facet] = { row: row, toggle: toggle, title: facet === 'groups' ? 'Músculos' : 'Equipamento' };
      return row;
    }
    function updateFacets() {
      Object.keys(facetToggles).forEach(function (key) {
        var facet = facetToggles[key], chosen = filters[key];
        facet.row.hidden = facetsOpen !== key;
        facet.toggle.setAttribute('aria-expanded', String(!facet.row.hidden));
        facet.toggle.textContent = facet.title + (chosen.length ? ' · ' + chosen.length : '');
        facet.toggle.setAttribute('aria-label', facet.toggle.textContent);
      });
    }
    function build() {
      options = C.pickerOptions(S.catalog.ex, knownExerciseLibrary(), resolveGuide)
        .filter(function (e) { return present.indexOf(C.fold(e.name)) < 0; });
      var facets = C.exerciseFacets(options);
      ['groups', 'equipment'].forEach(function (facet) {
        filters[facet] = filters[facet].filter(function (k) {
          return facets[facet].some(function (f) { return f.key === k; });
        });
      });
      var active = document.activeElement;
      var refocus = null;
      ['groups', 'equipment'].forEach(function (facet) {
        chips[facet].forEach(function (c) { if (c.el === active) refocus = { facet: facet, key: c.key }; });
      });
      var activeFacet = Object.keys(facetToggles).find(function (key) { return facetToggles[key].toggle === active; });
      facetToggles = {};
      var rows = [
        facetRow('groups', 'Filtrar por grupo muscular', facets.groups),
        facetRow('equipment', 'Filtrar por equipamento', facets.equipment),
      ].filter(Boolean);
      if (standalone && rows.length) {
        rows.unshift(h('div', { class: 'ex-picker-toggles' },
          Object.keys(facetToggles).map(function (key) { return facetToggles[key].toggle; })));
      }
      filterBox.replaceChildren.apply(filterBox, rows);
      if (activeFacet && facetToggles[activeFacet]) facetToggles[activeFacet].toggle.focus({ preventScroll: true });
      if (refocus) {
        var again = chips[refocus.facet].filter(function (c) { return c.key === refocus.key; })[0];
        if (again) again.el.focus();
      }
    }
    var list = h('ul', { class: 'results' });
    var input = h('input', {
      class: 'text-input', type: 'search', placeholder: 'Buscar no catálogo', autocomplete: 'off', enterkeyhint: 'search',
      'aria-label': 'Buscar exercício', oninput: function () { drawn = PICKER_PAGE; fill(); },
    });
    function moreRow() {
      var rest = visible.length - drawn;
      if (rest <= 0) return null;
      var li = h('li', { class: 'ex-picker-more' });
      li.appendChild(h('button', {
        type: 'button', class: 'btn-soft btn-block', text: 'Mostrar mais ' + Math.min(rest, PICKER_PAGE),
        onclick: function () {
          var from = drawn;
          drawn = Math.min(visible.length, drawn + PICKER_PAGE);
          var rows = visible.slice(from, drawn).map(resultRow);
          list.removeChild(li);
          rows.forEach(function (r) { list.appendChild(r); });
          var next = moreRow();
          if (next) list.appendChild(next);
          count.textContent = pickerCountText(visible.length, drawn);
          if (rows[0] && rows[0].firstChild) rows[0].firstChild.focus();
        },
      }));
      return li;
    }
    function fill() {
      var found = C.searchExercises(input.value, options);
      updateFacets();
      var counts = C.facetCounts(found, filters);
      ['groups', 'equipment'].forEach(function (facet) {
        chips[facet].forEach(function (c) {
          c.el.setAttribute('aria-pressed', String(filters[facet].indexOf(c.key) >= 0));
          c.tag.textContent = String(counts[facet][c.key] || 0);
        });
      });
      visible = C.filterExercises(found, filters);
      drawn = Math.min(Math.max(drawn, PICKER_PAGE), Math.max(visible.length, PICKER_PAGE));
      clearBtn.hidden = !(filters.groups.length || filters.equipment.length);
      count.textContent = options.length ? pickerCountText(visible.length, Math.min(drawn, visible.length)) : '';
      if (!visible.length) {
        list.replaceChildren(h('li', {
          class: 'hint',
          text: standalone && capabilitiesPromise && !hasFeature('plan') ? 'Consultando o catálogo…'
            : !options.length ? 'Todos os exercícios do catálogo já estão na lista.'
              : !found.length ? 'Nada com esse nome no catálogo.' : 'Nenhum exercício com esses filtros.',
        }));
        return;
      }
      list.replaceChildren.apply(list, visible.slice(0, drawn).map(resultRow).concat(moreRow() || []));
    }
    // A guide is always read-only. Only an explicit request changes the query.
    // Never replace an existing card, carry over weights or add the variant on preview.
    function showInPicker(item, row) {
      var match = options.find(function (entry) {
        return C.sameName(entry.name, item.name) && resolveGuide(entry) === row;
      });
      if (!match) return null;
      return h('button', { type: 'button', class: 'btn-soft guide-locate', text: 'Mostrar na busca', onclick: function () {
        if (!S.sheetOpen || !isElementConnected(list)) return;
        closeExerciseGuide();
        input.value = match.name;
        filters.groups = [];
        filters.equipment = [];
        facetsOpen = '';
        drawn = PICKER_PAGE;
        fill();
        var first = list.querySelector('.result');
        if (first) first.focus();
      } });
    }
    function resultRow(e) {
      return h('li', { class: 'ex-picker-row' }, h('button', {
        type: 'button', class: 'result',
        onclick: function () {
          var row = planRowFor(e.name);
          var card = C.newCard(e.name, e.group, row);
          card.fromPlan = false;
          if (!S.catalog.ex.some(function (x) { return x.name === e.name; })) card.library = true;
          card.open = true;
          cards().push(card);
          closeSheet();
          haptic('light');
          renderWorkout();
          changed(true);
          say('idle', e.name + ' entrou na lista. Preencha as séries.');
          var el = cardEls[cardEls.length - 1];
          motion('enter', el);
          scrollInto(el, 'center');
        },
      }, h('span', { text: e.name }), h('span', { class: 'tag', text: C.exerciseMeta(e) })), exerciseGuideButton(e, 'preview', showInPicker));
    }
    var picker = h('div', { class: 'sheet-col ex-picker' },
      h('label', { class: 'search' }, icon('search'), input), filterBox,
      h('div', { class: 'ex-picker-bar' }, count, clearBtn), list);
    function rebuild() {
      if (exerciseGuideDialog || !S.sheetOpen || !isElementConnected(list)) return;
      build();
      fill();
    }
    function refreshLibrary() {
      loadExerciseLibrary().then(function (library) { if (library) rebuild(); });
    }
    // The picker can already be open when a slow capabilities request finishes.
    // Bind the update to this sheet so a later response cannot revive a closed one.
    picker._capabilitiesReady = function () { rebuild(); refreshLibrary(); };
    build();
    fill();
    openSheet('Adicionar exercício', picker, input);
    refreshLibrary();
  }

  /* full exercise catalog (standalone only; memory only, one account at a time) ----------------- */

  var exerciseLib = { owner: '', list: null, pending: null };

  // A separate native modal preserves the picker query, scroll, and any active focus set.
  var exerciseGuideDialog = null;
  function closeExerciseGuide() {
    if (!exerciseGuideDialog) return;
    var dialog = exerciseGuideDialog;
    exerciseGuideDialog = null;
    dialog.close();
    dialog.remove();
  }

  function renderExerciseGuide(dialog, row, item, inPicker, previewed) {
    var guides = window.ShapeExerciseGuides;
    function preview(other, entry) {
      if (exerciseGuideDialog !== dialog) return;
      renderExerciseGuide(dialog, other, entry || other, inPicker, true);
      dialog.querySelector('#exercise-guide-title').focus({ preventScroll: true });
    }
    var execution = guides.content(row, h, preview, S.catalog.ex);
    var panels = [{ label: 'Execução', content: execution }];
    if (guides.muscleDetail) panels.push({ label: 'Músculos', make: function () { return guides.muscleDetail(row, h); } });
    if (phase5 && phase5.guideHistory && hasFeature('progress')) {
      panels.push({ label: 'Histórico', make: function () { return phase5.guideHistory(item, row); } });
    }
    var body = h('div', { class: 'guide-panel' }, execution);
    var nav = h('div', { class: 'guide-nav', role: 'group', 'aria-label': 'Sobre o exercício' });
    panels.forEach(function (pane, index) {
      pane.button = h('button', { type: 'button', text: pane.label, 'aria-pressed': String(!index), onclick: function () {
        if (pane.button.getAttribute('aria-pressed') === 'true') return;
        panels.forEach(function (p) { p.button.setAttribute('aria-pressed', String(p === pane)); });
        if (!pane.content) pane.content = pane.make();
        // Keep a pending history result bound to this dialog, even on a tab switch.
        if (!pane.content.parentNode) body.appendChild(pane.content);
        panels.forEach(function (p) { if (p.content) p.content.hidden = p !== pane; });
        dialog.querySelector('.exercise-guide-scroll').scrollTop = 0;
      } });
      nav.appendChild(pane.button);
    });
    var scroll = h('div', { class: 'exercise-guide-scroll' },
      h('header', {}, h('div', {},
        h('small', { text: C.exerciseMeta(row) }),
        h('h2', { id: 'exercise-guide-title', tabindex: '-1', text: previewed ? item.name : row.name })),
        h('button', { type: 'button', class: 'btn-text', text: 'Fechar', onclick: closeExerciseGuide })),
      panels.length > 1 ? nav : null,
      inPicker && previewed ? inPicker(item, row) : null, body);
    dialog.replaceChildren(scroll);
  }

  function exerciseGuideButton(item, kind, inPicker) {
    var guides = window.ShapeExerciseGuides;
    if (!standalone || !account || !guides || !guides.find || !window.HTMLDialogElement ||
        !window.HTMLDialogElement.prototype.showModal) return null;
    var row = guides.find(item);
    if (!row) return null;
    var label = guides.illustrated(row) ? 'Ver execução' : 'Ver músculos';
    var mini = (kind === 'preview' || kind === 'card') && guides.thumbnail && guides.thumbnail(item, h);
    var button = h('button', {
      type: 'button', class: 'exercise-guide-btn' + (mini ? ' is-preview' : kind === 'title' ? ' is-title' : ''),
      text: mini ? null : kind === 'title' ? item.name : label,
      'aria-haspopup': 'dialog', 'aria-label': label + ' de ' + item.name,
      onclick: function () {
        if (exerciseGuideDialog) return;
        var dialog = h('dialog', { class: 'exercise-guide', 'aria-labelledby': 'exercise-guide-title',
          oncancel: function (event) { event.preventDefault(); closeExerciseGuide(); },
          onclick: function (event) { if (event.target === dialog) closeExerciseGuide(); },
        });
        renderExerciseGuide(dialog, row, item, inPicker, false);
        exerciseGuideDialog = dialog;
        button.focus({ preventScroll: true });
        document.body.appendChild(dialog);
        dialog.showModal();
      },
    });
    if (mini) {
      append(button, mini);
      if (kind === 'card') append(button, h('span', { class: 'work-guide-label', text: 'Guia' }));
    }
    return button;
  }

  function knownExerciseLibrary() {
    if (exerciseLib.owner === account && exerciseLib.list) return exerciseLib.list;
    // A flexible workout identifies SQLite even before capabilities arrive.
    // This only exposes the packaged public dictionary. Sheet mode stays unchanged.
    var flex = (standaloneOffline || !standaloneCapabilities) && C.maxWorkSets(S.catalog) === C.LIMITS.FLEX_WORK_SETS;
    return standalone && account && (hasFeature('plan') || flex) && window.ShapeExerciseGuides
      ? window.ShapeExerciseGuides.library : null;
  }

  /** Resolves to the catalog, or to what is already known (maybe null) when it cannot be fetched.
   *  The browser revalidates by ETag, so asking on every opening is cheap. */
  function loadExerciseLibrary() {
    if (!standalone || !account || !hasFeature('plan')) return Promise.resolve(null);
    if (exerciseLib.owner !== account) exerciseLib = { owner: account, list: null, pending: null };
    var slot = exerciseLib;
    if (slot.pending) return slot.pending;
    var done = function (data) {
      slot.pending = null;
      if (slot !== exerciseLib || slot.owner !== account) return null;
      var list = C.exerciseLibrary(data);
      if (list.length) slot.list = list;
      // Replacing the results behind a guide would remove the button that regains focus.
      // Keep the refreshed list for the next opening in this case.
      return exerciseGuideDialog ? null : slot.list;
    };
    slot.pending = standaloneRequest('exercises/catalog', 'GET', undefined, slot.owner, 'no-cache')
      .then(done, function () { return done(null); });
    return slot.pending;
  }

  /* food view -------------------------------------------------------------------------------- */

  function isFoodToday() {
    return !!(S.today && S.food.date === S.today);
  }

  function hasTodaySnapshot() {
    return !!(isFoodToday() && !(S.catalog && S.catalog.today && S.catalog.today !== S.today));
  }

  /** Today's water snapshot from the link, or null when unknown (yesterday, trimmed `day`, or stale link). */
  function loggedWater(date) {
    var c = S.catalog;
    if (!S.today || date !== S.today || !c || !c.day || c.day.water === null || (c.today && c.today !== S.today)) return null;
    return c.day.water;
  }

  function currentWaterId() {
    if (!C.isSubmissionId(S.food.waterId)) S.food.waterId = C.newSubmissionId();
    return S.food.waterId;
  }

  function buildWaterState() {
    if (S.food.waterLegacyL !== null) {
      var errors = [];
      if (!C.isDateKey(S.food.date)) errors.push({ path: 'date', message: 'Data inválida' });
      else if (S.today && S.food.date > S.today) errors.push({ path: 'date', message: 'Data no futuro' });
      var legacy = C.parseDecimal(S.food.waterLegacyL);
      if (legacy === null || !Number.isFinite(legacy) || legacy < C.WATER_LIMITS.MIN || legacy > C.WATER_LIMITS.MAX) {
        errors.push({ path: 'waterL', message: 'Água deve ficar entre ' + C.formatBR(C.WATER_LIMITS.MIN) + ' e ' + C.formatBR(C.WATER_LIMITS.MAX) + ' L' });
      }
      return { args: errors.length ? null : { date: S.food.date, waterL: Math.round(legacy * 1000) / 1000 }, errors: errors };
    }
    return C.buildWater(
      { date: S.food.date, baseWaterL: loggedWater(S.food.date), addWaterL: S.food.waterAdd },
      { today: S.today, restored: !!S.food.waterRestored }
    );
  }

  function stepWater(deltaL) {
    userInteractedSinceBoot = true;
    wake();
    cancelReview();
    clearNutritionStatusNotice();
    S.food.waterRestored = false;
    if (S.food.waterLegacyL !== null) {
      S.food.waterLegacyL = null;
      S.food.waterAdd = 0;
      S.food.waterId = '';
    }
    var known = loggedWater(S.food.date);
    var maxAdd = known !== null
      ? Math.max(0, Math.round((C.WATER_LIMITS.MAX - known) * 100) / 100)
      : C.WATER_LIMITS.MAX;
    var cur = S.food.waterAdd || 0;
    var next = Math.round(Math.max(0, Math.min(maxAdd, cur + deltaL)) * 100) / 100;
    if (next === cur) return;
    var actualDelta = Math.round((next - cur) * 100) / 100;
    var hasSnap = hasTodaySnapshot();
    var balBefore = C.dailyBalance(S.catalog, S.food.items, { isToday: hasSnap, waterAddL: cur });
    S.food.waterAdd = next;
    if (!next) S.food.waterId = '';
    var balAfter = C.dailyBalance(S.catalog, S.food.items, { isToday: hasSnap, waterAddL: next });
    if (standalone) {
      haptic('light');
      say('idle', next > 0 ? C.formatWaterDelta(next) + ' de água para revisar.' : 'Sem água para enviar.');
    } else if (known !== null && next > 0 && balBefore.total.water < balAfter.targets.water && balAfter.total.water >= balAfter.targets.water) {
      haptic('success');
      if (Avatar && Avatar.pulse) Avatar.pulse('full');
      choreograph('proud', $('daily-balance'));
      say('happy', 'Meta de água batida: ' + C.formatLiters(balAfter.total.water) + '!');
    } else {
      haptic('light');
      say(next > 0 ? 'happy' : 'idle',
        next > 0
          ? (known !== null
            ? C.formatWaterDelta(next) + ' de água (' + C.formatLiters(balAfter.total.water) + ' no dia).'
            : C.formatWaterDelta(next) + ' de água para somar em ' + C.shortDate(S.food.date) + '.')
          : 'Água zerada para este envio.');
    }
    if (deltaL > 0 && actualDelta > 0) {
      var snapDate = S.food.date;
      var snapFood = S.food;
      var undone = false;
      motion('toast', standalone ? 'A revisar · ' + C.formatWaterDelta(next) : 'Água · ' + C.formatLiters(balAfter.total.water), {
        actionLabel: 'Desfazer',
        onAction: function () {
          if (undone || S.screen !== 'form' || S.view !== 'food' || sending || S.sending || standaloneBusy ||
              nutritionSubmitting || S.food !== snapFood || S.food.date !== snapDate || S.food.waterAdd !== next) {
            return;
          }
          undone = true;
          stepWater(-Math.min(actualDelta, S.food.waterAdd));
        },
      });
    }
    syncDailyBalance();
    updateMainForForm();
  }

  function renderDailyBalance(box) {
    if (!box || !S.catalog) return;
    var hasTodaySnap = isFoodToday() && !(S.catalog.today && S.catalog.today !== S.today);
    var balanceCatalog = S.catalog;
    var profileWaterGoal = S.profile && S.profile.goals && typeof S.profile.goals.waterL === 'number' && isFinite(S.profile.goals.waterL) && S.profile.goals.waterL > 0
      ? S.profile.goals.waterL : null;
    if (profileWaterGoal !== null && (!S.catalog.goal || !S.catalog.goal.waterL)) {
      balanceCatalog = Object.assign({}, S.catalog, {
        goal: Object.assign({}, S.catalog.goal || {}, { water: profileWaterGoal, waterL: profileWaterGoal }),
      });
    }
    var bal = C.dailyBalance(balanceCatalog, S.food.items, { isToday: hasTodaySnap, waterAddL: S.food.waterAdd });
    var snapshot = bal.isToday && balanceCatalog.day;
    function hasTotal(key) {
      return !standalone || (snapshot && snapshot[key] !== null) || bal.plate.included > 0;
    }
    var kcalNow = Math.round(bal.total.kcal);
    var kcalText = !hasTotal('kcal') ? '— kcal' : bal.targets.kcal ? kcalNow + ' / ' + Math.round(bal.targets.kcal) + ' kcal' : kcalNow + ' kcal';
    var plateKcal = Math.round(bal.plate.kcal);
    var deltaEl = bal.isToday && bal.hasLoggedFood && plateKcal > 0
      ? h('span', { class: 'balance-delta', text: '+' + plateKcal + ' no prato' })
      : null;

    var pctOf = function (v, t) {
      if (!(t > 0)) return 0;
      return Math.round(Math.max(0, Math.min(1, v / t)) * 100);
    };
    var remEl = null;
    var kcalBar = null;
    if (bal.targets.kcal && hasTotal('kcal')) {
      var diff = Math.round(bal.targets.kcal - bal.total.kcal);
      var loggedPct = pctOf(bal.logged.kcal, bal.targets.kcal);
      var ghostPct = bal.plate.kcal > 0 ? Math.round(bal.ratio.kcal * 100) : 0;
      var okBand = bal.total.kcal >= bal.targets.kcal * 0.9 && bal.total.kcal <= bal.targets.kcal * 1.05;
      var overCap = bal.total.kcal > bal.targets.kcal * 1.05;
      var cls = overCap ? ' is-over' : okBand ? ' is-ok' : '';
      remEl = h('span', {
        class: 'balance-rem' + cls,
        text: !bal.isToday || (standalone && (!snapshot || snapshot.kcal === null || bal.plate.excluded))
          ? 'Referência diária' : diff >= 0 ? 'Faltam ' + diff + ' kcal' : '+' + Math.abs(diff) + ' kcal',
      });
      kcalBar = h('div', { class: 'balance-track' },
        h('span', { class: 'balance-fill-ghost' + cls, 'aria-hidden': 'true', style: 'width:' + ghostPct + '%' }),
        h('i', { class: 'balance-fill' + cls, style: 'width:' + loggedPct + '%' }));
    }

    var macroSpecs = [
      ['protein', 'Proteína', ' is-protein'],
      ['carbs', 'Carbo', ' is-carbs'],
      ['fat', 'Gordura', ' is-fat'],
    ];
    var macrosGrid = h('div', { class: 'balance-macros' }, macroSpecs.map(function (spec) {
      var key = spec[0];
      var val = C.formatBR(Math.round(bal.total[key] * 10) / 10);
      var target = hasTotal(key) && bal.targets[key];
      var valText = !hasTotal(key) ? '— g' : target ? val + ' / ' + C.formatBR(target) + ' g' : val + ' g';
      var loggedPct = target ? pctOf(bal.logged[key], target) : 0;
      var ghostPct = target && bal.plate[key] > 0 ? Math.round(bal.ratio[key] * 100) : 0;
      return h('div', { class: 'macro-cell' + spec[2] + (bal.over[key] ? ' is-over' : '') },
        h('div', { class: 'macro-head' }, h('span', { text: spec[1] })),
        h('span', { class: 'macro-val', text: valText }),
        target ? h('div', { class: 'balance-track' },
          h('span', { class: 'balance-fill-ghost', 'aria-hidden': 'true', style: 'width:' + ghostPct + '%' }),
          h('i', { class: 'balance-fill', style: 'width:' + loggedPct + '%' })) : null);
    }));

    var waterPct = Math.round(bal.ratio.water * 100);
    var waterActions = [
      h('button', { type: 'button', class: 'water-chip', 'data-water-add': '0.25', text: '+250 ml', onclick: function () { stepWater(C.WATER_LIMITS.STEP_SM); } }),
      h('button', { type: 'button', class: 'water-chip', 'data-water-add': '0.5', text: '+500 ml', onclick: function () { stepWater(C.WATER_LIMITS.STEP_LG); } }),
    ];
    if (S.food.waterAdd > 0) {
      waterActions.push(
        h('button', { type: 'button', class: 'water-chip water-undo', 'aria-label': 'Tirar 250 ml', text: '−250 ml', onclick: function () { stepWater(-C.WATER_LIMITS.STEP_SM); } })
      );
    }
    if (S.food.waterAdd > 0 || S.food.waterLegacyL !== null) {
      waterActions.push(
        h('button', { type: 'button', class: 'water-send', id: 'water-send', text: standalone ? 'Revisar água' : 'Registrar água', onclick: goWaterReview })
      );
    }
    var waterShown = S.food.waterLegacyL !== null && !(S.food.waterAdd > 0) ? S.food.waterLegacyL : bal.total.water;
    var waterKnown = !standalone || S.food.waterLegacyL !== null || loggedWater(S.food.date) !== null;
    var waterBox = h('div', { class: 'water-box' },
      h('div', { class: 'water-head' },
        h('span', { class: 'water-title' }, icon('drop'), 'Água'),
        h('span', { class: 'water-val' },
          (waterKnown ? C.formatLiters(waterShown) : '—') + ' / ' + C.formatLiters(bal.targets.water),
          S.food.waterAdd > 0 ? ' ' : null,
          S.food.waterAdd > 0 ? h('span', { class: 'water-delta', text: C.formatWaterDelta(S.food.waterAdd) }) : null)),
      waterKnown ? h('div', { class: 'water-track' }, h('i', { class: 'water-fill' + (bal.over.water ? ' is-done' : ''), style: 'width:' + waterPct + '%' })) : null,
      h('div', { class: 'water-actions' }, waterActions));

    var balanceParts = [
      h('div', { class: 'balance-head' },
        h('div', { class: 'balance-title-wrap' },
          h('span', { class: 'balance-title', text: standalone && S.food.items.length
            ? (snapshot && snapshot.kcal !== null ? 'Hoje com o prato · prévia' : 'Só o prato · prévia')
            : bal.isToday ? 'Hoje vs. meta' : 'Nesta refeição' }),
          guideHelp('nutrition'),
          h('b', { class: 'balance-kcal', text: kcalText }),
          deltaEl),
        remEl),
      kcalBar,
      macrosGrid,
    ].filter(function (node) { return !!node; });
    if (standalone) balanceParts.unshift(waterBox);
    else balanceParts.push(waterBox);
    box.replaceChildren.apply(box, balanceParts);
  }

  function syncDailyBalance() {
    var box = $('daily-balance');
    if (box) renderDailyBalance(box);
  }

  var FOOD_SOURCE_CREDIT = 'Base nutricional: TACO 4ª ed. (NEPA/Unicamp) e USDA FoodData Central.';

  function freshCompose() {
    return { query: '', food: '', qty: '', unit: S.catalog.units[0] || '', measure: '', description: '', dqty: '', dunit: '' };
  }

  function repeatMealButton() {
    if (!standalone || !store || S.food.items.length) return null;
    var last = store.loadLastMeal(S.today, S.catalog);
    if (!last) return null;
    var summary = last.meal + (last.date === S.today ? '' : ' de ontem') + ' · ' + last.items.map(itemName).join(', ');
    var button = h('button', {
      type: 'button', id: 'repeat-meal', class: 'repeat-meal',
      onclick: function () {
        // A detached shortcut must never overwrite a plate, even on a second tap.
        if ($('repeat-meal') !== button || S.screen !== 'form' || S.view !== 'food' ||
            nutritionSubmitting || isVoiceActive() || S.food.items.length) return;
        var current = store.loadLastMeal(S.today, S.catalog);
        if (JSON.stringify(current) !== JSON.stringify(last)) {
          renderFood();
          say('idle', 'A última refeição mudou. Confira o prato antes de repetir.');
          return;
        }
        S.food.id = C.newSubmissionId();
        S.food.meal = S.food.meal || last.meal;
        S.food.items = current.items;
        S.showErrors = false;
        renderFood();
        changed(true, { quiet: true });
        focusNoScroll($('meal-plate-title'));
        scrollInto($('meal-plate-title'));
        say('idle', S.food.meal === last.meal
          ? 'Rascunho pronto. Ajuste as porções antes de revisar.'
          : 'Itens de ' + last.meal + ' no rascunho de ' + S.food.meal + '.');
      },
    }, icon('repeat'), h('span', {}, h('strong', { text: 'Repetir refeição' }),
      h('span', { class: 'repeat-meal-detail', text: summary })));
    return button;
  }

  function mealSection(title) {
    return h('div', { class: 'meal-section' }, title, h('button', {
      type: 'button', id: 'meal-water', class: 'btn-text',
      onclick: function () {
        var water = els.view.querySelector('.water-box');
        if (!water) return;
        focusNoScroll(water.querySelector('.water-chip'));
        scrollInto(water, 'start');
      },
    }, icon('drop'), 'Água'));
  }

  function renderFood() {
    var f = S.food;
    if (standalone && nutritionState !== 'ready') {
      var loading = nutritionState !== 'error';
      var stateHead = h('div', { class: 'view-head' },
        h('h1', { class: 'view-title', text: 'Refeição' }),
        h('p', { class: 'view-sub', text: loading ? 'Carregando catálogo nutricional…' : 'Não foi possível carregar os alimentos.' }));
      var nutritionLoadText = (nutritionError && nutritionError.message) || 'Não foi possível carregar os alimentos agora. Tente novamente.';
      // The food screen is redrawn on every change: the error is spoken once, not on each redraw.
      announce(loading ? '' : nutritionLoadText, 'app:nutritionLoadError');
      var stateBody = loading
        ? h('section', { class: 'standalone-nutrition-state is-loading', role: 'status', 'aria-busy': 'true' },
          h('p', { class: 'standalone-nutrition-state-text', text: 'Carregando alimentos e saldo do dia…' }))
        : h('section', { class: 'standalone-nutrition-state is-error' },
          h('p', { class: 'standalone-nutrition-state-text', text: nutritionLoadText }),
          h('button', {
            type: 'button',
            class: 'btn-soft standalone-nutrition-retry',
            text: 'Tentar novamente',
            onclick: function () { ensureStandaloneNutrition(true, false); },
          }));
      els.view.replaceChildren(stateHead, stateBody);
      return;
    }
    if (!f.compose) f.compose = freshCompose();
    var foodHeadAction = hasFeature('customFoods')
      ? h('button', {
        type: 'button',
        id: 'btn-custom-foods',
        class: 'btn-text p5-inline-btn',
        text: 'Meus alimentos',
        onclick: function () { if (phase5) phase5.openCustomFoodsScreen(); },
      })
      : null;
    var head = h('div', { class: 'view-head view-head-compact' + (foodHeadAction ? ' view-head-row' : '') },
      h('div', {},
        h('h1', { class: 'view-title', text: f.meal || 'Refeição' }),
        h('p', { class: 'view-sub', text: f.items.length
          ? (standalone ? 'Rascunho · ' : '') + plural(f.items.length, 'item', 'itens') + ' no prato'
          : 'Escolha a refeição e monte o prato.' })),
      foodHeadAction);
    var savedStatus = standalone && nutritionStatusNotice
      ? h('p', { class: 'standalone-nutrition-status', role: 'status', text: nutritionStatusNotice })
      : null;
    var balanceBox = h('section', { id: 'daily-balance', tabindex: '-1', class: 'balance-card', 'aria-label': 'Saldo do dia e hidratação' });

    var activeMealChip = null;
    var meals = h('div', { id: 'meal-choices', class: 'chip-row', role: 'radiogroup', 'aria-label': 'Refeição' }, S.catalog.meals.map(function (m) {
      var btn = h('button', {
        type: 'button', role: 'radio', class: 'chip', 'aria-checked': String(m === f.meal), text: m,
        onclick: function () { f.meal = m; haptic('select'); renderFood(); changed(true); },
      });
      if (m === f.meal) activeMealChip = btn;
      return btn;
    }));

    var modes = [['food', 'Alimento'], ['favorite', 'Favorita'], ['description', 'Sem cálculo']];
    var seg = segPill(h('div', { class: 'seg', role: 'group', 'aria-label': 'Tipo de item' }, modes.map(function (m) {
      return h('button', {
        type: 'button', 'aria-pressed': String(f.mode === m[0]), text: m[1],
        onclick: function () {
          if (m[0] !== f.mode) f.compose.replace = null; // leaving the swap keeps the estimated item
          f.mode = m[0];
          haptic('select');
          renderFood();
        },
      });
    })), 'food-mode');
    var panel = h('div', { class: 'panel' }, seg, h('div', { class: 'panel-body' }, composer()));

    var plateTitle = h('h2', { class: 'section-title' }, 'No prato', h('span', { class: 'count', text: f.items.length + '/' + C.LIMITS.MAX_FOOD_ITEMS }));
    var errs = S.showErrors ? build().errors : [];
    var plate = f.items.length ? h('ul', { class: 'plate' }, f.items.map(function (it, i) {
      return plateItem(it, i, errs.filter(function (e) { return e.item === i; }));
    })) : h('div', { class: 'empty-plate' }, mascot('idle', 'Prato vazio', 'Busque um alimento, toque numa favorita ou descreva sem cálculo.', 'base'));

    var reset = h('div', { class: 'foot-actions' }, restoreButton(['food', 'water']), f.items.length ? h('button', {
      type: 'button', class: 'btn-text', text: 'Limpar prato',
      onclick: function () { confirmDialog('Tirar todos os itens do prato?', function () { f.items = []; f.id = C.newSubmissionId(); S.showErrors = false; if (voiceBanner && voiceBanner.view === 'food') voiceBanner = null; renderFood(); changed(true); }); },
    }) : null);

    var status = S.catalog.tableStatus;
    var notice = h('p', { id: 'food-table-status', class: 'hint', role: 'status', text: status === 'loading'
      ? 'Lista completa indisponível enquanto carrega.' : status === 'unavailable' ? 'Lista completa indisponível.'
        : status === 'values_unavailable' ? 'Valores da tabela indisponíveis; soma parcial.' : '' });
    notice.hidden = !status || status === 'ready';
    var total = h('p', { id: 'meal-nutrition', class: 'meal-nutrition', 'aria-live': 'polite', 'aria-atomic': 'true' });
    // Source attribution required by TACO (and courtesy for USDA FoodData Central, CC0).
    var credit = S.catalog.foods ? h('p', { class: 'hint food-source-credit', text: FOOD_SOURCE_CREDIT }) : null;
    var addTitle = h('h2', { class: 'section-title', text: 'Adicionar' });
    var plateFirst = standalone && f.items.length > 0;
    if (plateFirst) {
      plateTitle.id = 'meal-plate-title';
      plateTitle.tabIndex = -1;
      plateTitle = mealSection(plateTitle);
    } else if (standalone) addTitle = mealSection(addTitle);
    var adding = [addTitle, renderPhotoBlock(), notice, panel];
    var editing = [plateTitle, renderPhotoSeal(), plate, total, plateToRecipe(f), reset];
    var foodNodes = [head, renderVoiceBanner('food'), savedStatus, meals, repeatMealButton()]
      .concat(plateFirst ? editing : [], adding, balanceBox, plateFirst ? [] : editing, credit)
      .filter(function (node) { return !!node; });
    els.view.replaceChildren.apply(els.view, foodNodes);
    if (activeMealChip) {
      var alignMealChips = function () {
        var maxScroll = Math.max(0, (meals.scrollWidth || 0) - (meals.clientWidth || 0));
        var target = (activeMealChip.offsetLeft || 0) - ((meals.clientWidth || 0) - (activeMealChip.offsetWidth || 0)) / 2;
        meals.scrollLeft = Math.max(0, Math.min(maxScroll, target));
      };
      alignMealChips();
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(alignMealChips);
    }
    syncNutrition();
    if (isVoiceActive()) setFormLocked(true);
  }

  function syncNutrition() {
    var line = $('meal-nutrition');
    if (line) line.textContent = S.food.items.length ? C.nutritionText(C.mealNutrition(S.food.items, S.catalog)) : 'Adicione itens para ver a soma.';
    syncDailyBalance();
  }

  function unitChips(current, onPick, optional) {
    return h('div', { class: 'chip-wrap', role: 'radiogroup', 'aria-label': 'Unidade' }, S.catalog.units.map(function (u) {
      return h('button', {
        type: 'button', role: 'radio', class: 'chip', 'aria-checked': String(u === current), text: u,
        onclick: function () { onPick(optional && u === current ? '' : u); haptic('select'); },
      });
    }));
  }

  function qtyField(value, say, onInput, unitText) {
    var parsed = h('span', { class: 'parsed', 'aria-live': 'polite' });
    var show = function (v) {
      var n = C.parseDecimal(v);
      parsed.classList.toggle('bad', Number.isNaN(n));
      parsed.textContent = n === null ? '' : Number.isNaN(n) ? (/\s/.test(String(v).trim()) ? 'sem espaço no meio' : 'número inválido') : '= ' + C.formatBR(n) + (unitText() ? ' ' + unitText() : '');
    };
    var input = h('input', {
      class: 'text-input', type: 'text', inputmode: 'decimal', autocomplete: 'off', enterkeyhint: 'done',
      placeholder: 'Quantidade', 'aria-label': 'Quantidade', 'data-error-path': 'qty', 'data-say': say, value: value,
      oninput: function () { onInput(input.value); show(input.value); },
    });
    show(value);
    var row = h('div', { class: 'qty-row' }, input, parsed);
    row._refresh = function () { show(input.value); };
    return row;
  }

  function selectLabeledFood(name) {
    var c = S.food.compose, food = S.catalog.nutrition[C.foodKey(name)];
    c.query = ''; c.food = name; c.byCode = true; c.manual = false;
    c.qty = ''; c.measure = ''; c.unit = food ? food.baseUnit : '';
    haptic('select');
    renderFood();
    focusQty();
  }

  function openLabelReader() {
    if (!hasFeature('foodTools') || !window.ShapeFoodTools || !window.ShapeFoodScanner || isVoiceActive()) return;
    var gen = sessionGen, owner = account, meal = S.food, compose = meal.compose;
    labelReader = window.ShapeFoodTools.open({
      h: h, open: openSheet, close: closeSheet,
      isCurrent: function () {
        return owner && account === owner && sessionGen === gen && S.sheetOpen && S.screen === 'form' &&
          S.view === 'food' && S.food === meal && meal.compose === compose && !nutritionSubmitting;
      },
      find: function (key) { return S.catalog.foodBarcodes[key] || ''; },
      confirm: function (code, name) {
        closeSheet();
        if (name) selectLabeledFood(name);
        else phase5.openCustomFoodsScreen({ barcode: code });
      },
    });
  }

  function plateToRecipe(f) {
    if (!hasFeature('foodTools') || !f.items.length || f.items.length > 25 ||
        !f.items.every(function (item) { return item.kind === 'food' && C.foodNutrition(item, S.catalog); })) return null;
    return h('button', {
      type: 'button', id: 'plate-to-recipe', class: 'btn-text', text: 'Salvar como receita',
      onclick: function () {
        if (S.food !== f || S.screen !== 'form' || S.view !== 'food' || nutritionSubmitting || isVoiceActive()) return;
        phase5.openCustomFoodsScreen({ items: f.items.map(function (item) {
          return { food: item.food, qty: String(item.qty), unit: item.unit || '' };
        }) });
      },
    });
  }

  function composer() {
    var f = S.food, c = f.compose;
    if (f.mode === 'favorite') {
      if (!S.catalog.fav.length) return h('p', { class: 'hint', text: 'Você ainda não tem refeições favoritas.' });
      return h('div', {},
        h('div', { class: 'chip-wrap' }, S.catalog.fav.map(function (name) {
          return h('button', {
            type: 'button', class: 'chip fav',
            onclick: function () { addItem({ kind: 'favorite', favorite: name, portions: '1' }); },
          }, icon('star'), name, S.catalog.recipeMacros[name] ? ' · ' + Math.round(S.catalog.recipeMacros[name].kcal) + ' kcal' : '');
        })),
        h('p', { class: 'hint', text: 'Um toque põe 1 porção; ajuste as porções no prato.' }));
    }

    if (f.mode === 'description') {
      var counter = h('span', { class: 'counter', text: c.description.length + '/' + C.LIMITS.DESCRIPTION_MAX });
      var ta = h('textarea', {
        class: 'textarea', rows: '2', maxlength: String(C.LIMITS.DESCRIPTION_MAX), placeholder: 'Ex.: pastel de feira',
        'aria-label': 'Descrição do item', 'data-error-path': 'description', 'data-say': 'Sem cálculo: entra na refeição sem calorias nem macros.', value: c.description,
        oninput: function () { c.description = ta.value; counter.textContent = ta.value.length + '/' + C.LIMITS.DESCRIPTION_MAX; descErr.check(); },
      });
      var descErr = formulaHint(ta, 'A descrição');
      var dq = qtyField(c.dqty, 'Quantidade é opcional aqui.', function (v) { c.dqty = v; }, function () { return c.dunit; });
      return h('div', {},
        h('label', { class: 'field-label' }, h('span', { text: 'Descrição' }), counter), ta, descErr,
        h('p', { class: 'sub-label', text: 'Quantidade (opcional)' }), dq,
        h('div', { class: 'mt-8' }, unitChips(c.dunit, function (u) { c.dunit = u; renderFood(); }, true)),
        h('p', { class: 'hint warn', text: 'Sem cálculo: o item entra na refeição sem calorias nem macros.' }),
        h('button', {
          type: 'button', class: 'btn-primary',
          onclick: function () {
            var item = { kind: 'description', description: c.description };
            if (!isBlank(c.dqty)) item.qty = c.dqty;
            if (c.dunit) item.unit = c.dunit;
            if (addItem(item)) { c.description = ''; c.dqty = ''; c.dunit = ''; renderFood(); }
          },
        }, icon('plus'), 'Pôr no prato'));
    }

    // Catalog food (or free name when the catalog's food list did not fit in the link).
    var free = !S.catalog.foods || c.manual;
    var parts = [];
    var swap = c.replace && f.items.indexOf(c.replace) >= 0
      ? h('div', { class: 'photo-replacing' },
        h('p', { class: 'hint', text: 'Trocando “' + itemName(c.replace) + '” do prato.' }),
        h('button', { type: 'button', class: 'btn-text', text: 'Manter como está', onclick: function () { f.compose = freshCompose(); renderFood(); } }))
      : null;
    if (swap) parts.push(swap);
    if (!free && !c.food) {
      var results = h('ul', { class: 'results' });
      var input = h('input', {
        id: 'meal-search', class: 'text-input', type: 'search', placeholder: 'Buscar alimento', autocomplete: 'off', enterkeyhint: 'search',
        'aria-label': 'Buscar alimento', 'data-say': 'Busca sem acento funciona: feijao acha Feijão.', value: c.query,
        oninput: function () { c.query = input.value; fillResults(); },
      });
      var fillResults = function () {
        if (!c.query.trim()) {
          results.replaceChildren(h('li', { class: 'hint', text: plural(S.catalog.foods.length, 'alimento', 'alimentos') + ' no catálogo. Digite parte do nome.' }));
          return;
        }
        var found = C.search(c.query, S.catalog.foods, 7, null, {
          aliases: function (name) { return C.foodAliases(name, S.catalog); },
          typos: true,
        });
        results.replaceChildren.apply(results, found.length ? found.map(function (name) {
          return h('li', {}, h('button', {
            type: 'button', class: 'result', text: name,
            onclick: function () { c.food = name; c.query = ''; haptic('select'); renderFood(); focusQty(); },
          }));
        }) : [h('li', { class: 'hint', text: 'Não está no catálogo. Use "Sem cálculo" para registrar mesmo assim.' })]);
      };
      fillResults();
      var scan = hasFeature('foodTools') && window.ShapeFoodTools && window.ShapeFoodScanner ? h('button', {
        type: 'button', id: 'open-label-reader', class: 'btn-soft', text: 'Código de barras', onclick: openLabelReader,
      }) : null;
      return h('div', {}, swap, h('div', { class: scan ? 'food-find' : '' },
        h('label', { class: 'search' }, icon('search'), input), scan), results,
        S.catalog.freeFoods ? h('button', { type: 'button', class: 'btn-text', text: 'Digitar outro nome', onclick: function () { c.manual = true; renderFood(); } }) : null);
    }

    if (free) {
      var nameInput = h('input', {
        class: 'text-input', type: 'text', placeholder: 'Nome do alimento', autocomplete: 'off', 'aria-label': 'Nome do alimento',
        'data-error-path': 'food', 'data-say': 'Escreva como está na planilha; ela confere o nome.', value: c.food,
        oninput: function () { c.food = nameInput.value; },
      });
      parts.push(nameInput, h('p', { class: 'hint warn', text: 'A lista de alimentos não coube no link. Escreva o nome como está na planilha: ela confere e sugere se errar.' }));
    } else {
      parts.push(h('div', { class: 'picked' }, h('span', { text: c.food }),
        h('button', { type: 'button', class: 'btn-x', 'aria-label': 'Trocar alimento', text: '×', onclick: function () { c.food = ''; c.byCode = false; renderFood(); } })));
      var portionRow = portionChips(c);
      if (portionRow) parts.push(h('p', { class: 'sub-label', text: 'Porções' }), portionRow);
    }
    var qty = qtyField(c.qty, 'Quantidade com vírgula vale: 82,5.', function (v) { c.qty = v; }, function () { return c.unit; });
    parts.push(h('p', { class: 'sub-label', text: 'Quantidade' }), qty,
      h('div', { class: 'mt-8' }, unitChips(c.unit, function (u) { c.unit = u; qty._refresh(); renderUnitsOnly(); })),
      h('p', { class: 'sub-label', text: 'Medição' }),
      segPill(h('div', { class: 'seg small', role: 'group', 'aria-label': 'Medição' }, C.MEASURES.map(function (m) {
        return h('button', {
          type: 'button', 'aria-pressed': String(c.measure === m), text: m,
          onclick: function () { c.measure = c.measure === m ? '' : m; haptic('select'); renderFood(); },
        });
      })), 'food-measure'),
      h('button', {
        type: 'button', class: 'btn-primary',
        onclick: function () {
          var item = { kind: 'food', food: c.food, qty: c.qty };
          if (c.byCode) item.byCode = true;
          if (c.unit) item.unit = c.unit;
          if (c.measure) item.measure = c.measure;
          var at = c.replace ? S.food.items.indexOf(c.replace) : -1;
          if (at >= 0) item.photo = true; // the plate was still filled by the photo
          if (addItem(item, at)) { var keepUnit = c.unit; S.food.compose = freshCompose(); S.food.compose.unit = keepUnit; renderFood(); }
        },
      }, icon('plus'), 'Pôr no prato'));
    return h('div', {}, parts);
  }

  /** Household portions of the picked food (Shape BR catalog): a tap fills the grams. */
  function portionChips(c) {
    if (!hasFeature('foodPortions')) return null;
    var portions = C.foodPortions(c.food, S.catalog);
    if (!portions.length) return null;
    var picked = C.parseDecimal(c.qty);
    return h('div', { class: 'chip-wrap portion-chips', role: 'group', 'aria-label': 'Porções' }, portions.map(function (p) {
      var grams = C.formatBR(p.g);
      return h('button', {
        type: 'button', class: 'chip', text: p.label + ' · ' + grams + ' g',
        'aria-pressed': String(c.unit === 'g' && picked === p.g),
        onclick: function () { c.qty = grams; c.unit = 'g'; haptic('select'); renderFood(); },
      });
    }));
  }

  function renderUnitsOnly() { renderFood(); }
  function focusQty() {
    setTimeout(function () {
      var q = els.view.querySelector('.qty-row input');
      if (q) q.focus();
    }, 30);
  }

  function clearComposerError(panel) {
    if (!panel) return;
    var prevErr = panel.querySelector('.composer-error');
    if (prevErr && prevErr.parentNode) prevErr.parentNode.removeChild(prevErr);
    if (panel._errTarget) {
      var t = panel._errTarget;
      if (!(t.getAttribute('data-error-path') === 'description' && C.formulaProblem(t.value))) {
        t.classList.remove('is-bad');
      }
      if (panel._errHandler) {
        t.removeEventListener('input', panel._errHandler);
        t.removeEventListener('change', panel._errHandler);
      }
      panel._errTarget = null;
    }
    panel.classList.remove('is-bad');
    if (panel._errHandler) {
      panel.removeEventListener('input', panel._errHandler);
      panel.removeEventListener('change', panel._errHandler);
      panel._errHandler = null;
    }
  }

  /** Puts an item on the plate; with `replaceAt` >= 0 it takes that item's place instead. */
  function addItem(item, replaceAt) {
    var replacing = replaceAt >= 0;
    if (!replacing && S.food.items.length >= C.LIMITS.MAX_FOOD_ITEMS) {
      haptic('error');
      nudge(els.view.querySelector('.plate'));
      say('alert', 'O prato já tem ' + C.LIMITS.MAX_FOOD_ITEMS + ' itens. Envie esta refeição e abra outra.');
      return false;
    }
    var r = C.buildFoodItem(item, S.catalog);
    if (r.errors.length) {
      var panel = els.view.querySelector('.panel');
      clearComposerError(panel);
      haptic('error');
      nudge(panel);
      var error = C.pulsoError(r.errors);
      var target = errorTarget(error, true);
      if (target) target.classList.add('is-bad');
      if (panel) {
        var msg = h('p', { class: 'field-error composer-error', role: 'alert', text: capFirst(error.line) });
        var body = panel.querySelector('.panel-body') || panel;
        body.appendChild(msg);
        var clear = function () { clearComposerError(panel); };
        panel._errTarget = target;
        panel._errHandler = clear;
        panel.addEventListener('input', clear);
        panel.addEventListener('change', clear);
        if (target && target !== panel) {
          target.addEventListener('input', clear);
          target.addEventListener('change', clear);
        }
      }
      react(error);
      glance(target);
      return false;
    }
    if (replacing) S.food.items.splice(replaceAt, 1, item);
    else S.food.items.push(item);
    haptic('light');
    renderFood();
    // After this tap's last re-render (the composer resets too), the new item arrives on the plate.
    if (!replacing) Promise.resolve().then(function () { motion('enter', els.view.querySelector('.plate > :last-child')); });
    changed(true, { quiet: true });
    say(S.food.meal ? 'happy' : 'idle', itemName(item) + ' no prato.' + (S.food.meal ? '' : ' Falta escolher a refeição.'));
    choreograph('acknowledge');
    return true;
  }

  function itemName(it) {
    return it.kind === 'food' ? it.food : it.kind === 'favorite' ? it.favorite : it.description.trim();
  }
  /** Kind and measure under the name; the amount goes in its own right-aligned column. */
  function itemMeta(it) {
    if (it.kind === 'food') {
      var value = C.foodNutrition(it, S.catalog);
      return (it.measure ? 'catálogo, ' + it.measure.toLowerCase() : 'catálogo') + (value ? ' · ' + Math.round(value.kcal) + ' kcal' : '');
    }
    if (it.kind === 'favorite') return 'favorita, porções';
    return 'sem cálculo';
  }
  function itemQty(it) {
    if (it.kind === 'favorite') return '';
    var n = C.parseDecimal(it.qty);
    return Number.isFinite(n) ? C.formatBR(n) + (it.unit ? ' ' + it.unit : '') : '';
  }

  function formatSwapMacros(n) {
    var r1 = function (v) { return Math.round((v || 0) * 10) / 10; };
    return Math.round(n.kcal) + ' kcal · P ' + C.formatBR(r1(n.protein)) + ' g · C ' + C.formatBR(r1(n.carbs)) + ' g · G ' + C.formatBR(r1(n.fat)) + ' g';
  }
  function formatSwapDelta(diffKcal) {
    var d = Math.round(diffKcal);
    return d > 0 ? '+' + d + ' kcal' : d < 0 ? '-' + Math.abs(d) + ' kcal' : '= kcal';
  }

  function openSwapSheet(index) {
    var it = S.food.items[index];
    var base = C.foodNutrition(it, S.catalog);
    if (!it || it.kind !== 'food' || !base) return;
    var criterion = C.defaultSwapCriterion(base);
    var query = '';
    var pickedName = '';

    var curMeta = (it.qty ? it.qty + (it.unit ? ' ' + it.unit : '') + ' · ' : '') + formatSwapMacros(base);
    var currentEl = h('div', { class: 'swap-current' },
      h('b', { text: it.food }),
      h('span', { class: 'swap-sub', text: curMeta }));

    var criteriaButtons = [];
    var criteriaRow = h('div', { class: 'seg small swap-criteria', role: 'group', 'aria-label': 'Manter equivalente por' },
      C.SWAP_CRITERIA.map(function (key) {
        var btn = h('button', {
          type: 'button',
          'aria-pressed': String(key === criterion),
          text: C.SWAP_CRITERION_LABELS[key],
          onclick: function () {
            if (criterion === key) return;
            criterion = key;
            haptic('select');
            criteriaButtons.forEach(function (pair) { pair[1].setAttribute('aria-pressed', String(pair[0] === criterion)); });
            if (window.ShapeSegPill) window.ShapeSegPill.refresh(criteriaRow);
            renderResults();
            renderPreview();
          },
        });
        criteriaButtons.push([key, btn]);
        return btn;
      }));
    segPill(criteriaRow, 'swap-criteria');

    var searchInput = h('input', {
      class: 'text-input', type: 'search', placeholder: 'Buscar substituto (ex.: batata, frango)',
      autocomplete: 'off', enterkeyhint: 'search', 'aria-label': 'Buscar substituto', value: '',
      oninput: function () { query = searchInput.value; renderResults(); },
    });
    var previewEl = h('div', { class: 'swap-preview', hidden: true });
    var resultsEl = h('ul', { class: 'results swap-results' });

    function applySwap() {
      var res = C.computeSwap(it, pickedName, criterion, S.catalog);
      if (!res.ok) return;
      var nextItem = { kind: 'food', food: res.target.food, qty: res.target.qtyText, unit: res.target.unit };
      if (it.measure) nextItem.measure = it.measure;
      if (it.photo) nextItem.photo = true;
      S.food.items[index] = nextItem;
      closeSheet();
      haptic('success');
      renderFood();
      changed(true, { quiet: true });
      say('happy', 'Troquei ' + res.base.food + ' por ' + res.target.food + ' (' + res.target.qtyText + ' ' + res.target.unit + ').');
      choreograph('acknowledge');
    }

    function renderPreview() {
      if (!pickedName) {
        previewEl.hidden = true;
        previewEl.replaceChildren();
        return;
      }
      var res = C.computeSwap(it, pickedName, criterion, S.catalog);
      previewEl.hidden = false;
      if (!res.ok) {
        previewEl.replaceChildren(
          h('b', { class: 'swap-compare', text: pickedName }),
          h('p', { class: 'field-error m-0', role: 'alert', text: res.error }),
          h('button', { type: 'button', class: 'btn-primary', disabled: true, text: 'Aplicar troca' }));
        return;
      }
      previewEl.replaceChildren(
        h('div', { class: 'swap-preview-head' },
          h('b', { class: 'swap-compare', text: res.base.food + ' (' + res.base.qty + ' ' + res.base.unit + ') → ' + res.target.food + ' (' + res.target.qtyText + ' ' + res.target.unit + ')' }),
          h('span', { class: 'swap-diff', text: formatSwapDelta(res.diff.kcal) })),
        h('p', { class: 'swap-sub m-0', text: formatSwapMacros(res.target.nutrition) }),
        h('button', { type: 'button', class: 'btn-primary', text: 'Aplicar troca', onclick: applySwap }));
    }

    function renderCandidate(res, fallbackName) {
      if (res && res.ok) {
        var isPicked = pickedName && C.foodKey(pickedName) === C.foodKey(res.target.food);
        return h('li', {}, h('button', {
          type: 'button',
          class: 'result' + (isPicked ? ' is-picked' : ''),
          onclick: function () { pickedName = res.target.food; haptic('select'); renderPreview(); renderResults(); },
        },
          h('span', { text: res.target.food }),
          h('span', { class: 'tag', text: res.target.qtyText + ' ' + res.target.unit + ' (' + Math.round(res.target.nutrition.kcal) + ' kcal)' })));
      }
      return h('li', {}, h('button', {
        type: 'button',
        class: 'result is-disabled',
        disabled: true,
        'aria-disabled': 'true',
      },
        h('span', { text: fallbackName }),
        h('span', { class: 'tag', text: res && res.reason === 'out_of_range' ? 'fora do limite' : 'sem ' + C.SWAP_CRITERION_LABELS[criterion].toLowerCase() })));
    }

    function renderResults() {
      if (!query.trim()) {
        var list = C.swapSuggestions(it, criterion, S.catalog, 6);
        resultsEl.replaceChildren.apply(resultsEl, list.length
          ? list.map(function (res) { return renderCandidate(res, res.target.food); })
          : [h('li', { class: 'hint', text: 'Nenhum substituto equivalente encontrado neste critério.' })]);
        return;
      }
      var map = S.catalog.nutrition || {};
      var curKey = C.foodKey(it.food);
      var seen = Object.create(null);
      var valued = [];
      (S.catalog.foods || []).forEach(function (name) {
        var key = C.foodKey(name);
        if (!key || seen[key] || key === curKey || !map[key]) return;
        seen[key] = true;
        valued.push(name);
      });
      var found = C.search(query, valued, 10);
      resultsEl.replaceChildren.apply(resultsEl, found.length
        ? found.map(function (name) { return renderCandidate(C.computeSwap(it, name, criterion, S.catalog), name); })
        : [h('li', { class: 'hint', text: 'Nenhum alimento com tabela encontrado para essa busca.' })]);
    }

    renderResults();
    openSheet('Trocar alimento', h('div', { class: 'sheet-col swap-col' },
      currentEl,
      criteriaRow,
      h('label', { class: 'search mt-8' }, icon('search'), searchInput),
      previewEl,
      resultsEl), searchInput);
  }

  function plateItem(it, i, itemErrs) {
    var bad = Array.isArray(itemErrs) ? itemErrs.length > 0 : !!itemErrs;
    var errText = Array.isArray(itemErrs) && itemErrs.length
      ? itemErrs.map(function (e) { return capFirst(e.message.replace('Item ' + (i + 1) + ': ', '')); }).join(' · ')
      : '';
    var errEl = h('span', { class: 'field-error plate-error', text: errText });
    if (bad) errEl.setAttribute('role', 'alert');
    errEl.hidden = !bad;
    var right = h('div', { class: 'plate-right' });
    var meta = h('span', { class: 'plate-meta', text: itemMeta(it) });
    if (it.kind === 'food' || (standalone && it.kind === 'description' && it.qty !== undefined)) {
      // Edited in place (no re-render, the keyboard stays up): macros follow each keystroke.
      var qtyInput = h('input', {
        class: 'plate-qty-input', type: 'text', inputmode: 'decimal', autocomplete: 'off', enterkeyhint: 'done',
        'aria-label': 'Quantidade de ' + itemName(it), value: it.qty,
        oninput: function () { it.qty = qtyInput.value; meta.textContent = itemMeta(it); changed(false); },
      });
      right.appendChild(h('label', { class: 'plate-qty-edit' }, qtyInput, it.unit ? h('span', { text: it.unit }) : null));
    } else if (itemQty(it)) right.appendChild(h('span', { class: 'plate-qty', text: itemQty(it) }));
    if (it.kind === 'favorite') {
      var out = h('output', { text: C.formatBR(C.parseDecimal(it.portions) || 1) });
      var stepP = function (sign) {
        it.portions = C.stepValue(it.portions || '1', sign * 0.5, 0.5, C.LIMITS.PORTIONS_MAX);
        out.textContent = it.portions;
        haptic('select');
        changed(false);
      };
      right.appendChild(h('div', { class: 'mini-step', 'aria-label': 'Porções' },
        h('button', { type: 'button', 'aria-label': 'Menos meia porção', text: '−', onclick: function () { stepP(-1); } }),
        out,
        h('button', { type: 'button', 'aria-label': 'Mais meia porção', text: '+', onclick: function () { stepP(1); } })));
    }
    if (it.kind === 'food' && C.foodNutrition(it, S.catalog)) {
      right.appendChild(h('button', {
        type: 'button', class: 'btn-swap', 'aria-label': 'Trocar ' + itemName(it), title: 'Trocar alimento',
        onclick: function () { openSwapSheet(i); },
      }, icon('swap')));
    }
    right.appendChild(h('button', {
      type: 'button', class: 'btn-x', 'aria-label': 'Tirar ' + itemName(it) + ' do prato', text: '×',
      onclick: function (e) {
        var food = S.food;
        if (food.items[i] !== it || S.screen !== 'form' || nutritionSubmitting) return;
        dropping(e.currentTarget.closest('.plate-item'), function () {
          food.items.splice(i, 1);
          haptic('light');
          renderFood();
          changed(true);
          if (!standalone) return;
          var after = food.items.slice(), date = food.date, meal = food.meal, id = food.id;
          motion('toast', 'Item retirado do prato', { actionLabel: 'Desfazer', onAction: function () {
            if (S.food !== food || S.view !== 'food' || S.screen !== 'form' ||
                standaloneBusy || nutritionSubmitting || isVoiceActive()) return;
            if (food.id !== id || food.date !== date || food.meal !== meal || food.items.length !== after.length ||
                after.some(function (item, j) { return food.items[j] !== item; })) {
              say('idle', 'O prato mudou. Adicione o item de novo se quiser recuperá-lo.');
              return;
            }
            food.items.splice(i, 0, it);
            renderFood();
            changed(true);
            say('idle', 'Item de volta no prato.');
          } });
        });
      },
    }));
    var li = h('li', { class: 'plate-item k-' + it.kind + (bad ? ' bad' : '') + (it.lowConfidence ? ' photo-low' : '') },
      h('span', { class: 'plate-bar', 'aria-hidden': 'true' }),
      h('span', {}, h('span', { class: 'plate-name', text: itemName(it) }), meta, errEl, photoItemExtras(it)),
      right);
    li._error = errEl;
    return li;
  }

  /* review & send ---------------------------------------------------------------------------- */

  var reviewTimer = null;
  /** Drop a pending "conferindo" beat (the user moved on); true if there was one. */
  function cancelReview() {
    if (reviewTimer === null) return false;
    clearTimeout(reviewTimer);
    reviewTimer = null;
    if (S.screen === 'form') S.reviewView = '';
    return true;
  }

  function goWaterReview() {
    cancelReview();
    var r = buildWaterState();
    if (r.errors.length) {
      haptic('error');
      react(C.pulsoError(r.errors));
      return;
    }
    var p = serializePayload('water', r.args, currentWaterId());
    if (!p.ok) {
      haptic('error');
      say('alert', 'Passou do limite ' + (standalone ? 'do registro' : 'do Telegram') + '.');
      return;
    }
    S.showErrors = false;
    stopRest(true);
    S.reviewView = 'water';
    say('thinking', 'Conferindo a água');
    reviewTimer = setTimeout(function () {
      reviewTimer = null;
      var now = S.view === 'food' && S.screen === 'form' ? buildWaterState() : null;
      if (!now || !now.args || serializePayload('water', now.args, currentWaterId()).json !== p.json) {
        S.reviewView = '';
        updateMood();
        return;
      }
      S.screen = 'review';
      renderReview(r.args, p, 'water');
      motion('review', els.review);
      haptic('success');
      updateMood();
    }, 320);
  }

  function goReview() {
    strollStop(true);
    cancelReview(); // a double tap builds the review once
    var r = build();
    if (r.errors.length) {
      S.showErrors = true;
      haptic('error');
      if (S.view === 'workout') {
        var firstCard = r.errors.filter(function (e) { return e.card !== undefined; })[0];
        if (firstCard) cards()[firstCard.card].open = true;
        renderWorkout(r.errors);
        var el = firstCard ? cardEls[firstCard.card] : null;
        scrollInto(el, 'start');
        nudge(el);
      } else {
        renderFood();
        nudge(els.view.querySelectorAll('.plate-item.bad'));
      }
      S.focus = null;
      syncProgress();
      var error = C.pulsoError(r.errors);
      react(error);
      glance(errorTarget(error));
      return;
    }
    var view = S.view;
    var p = serializePayload(view, r.args, currentId());
    if (!p.ok) {
      haptic('error');
      nudge(null);
      say('alert', 'Passou do limite ' + (standalone ? 'do registro' : 'do Telegram') + ' (' + p.bytes + ' de ' + C.payloadLimit(view, S.catalog) + ' bytes). Encurte as notas ou envie em duas partes.');
      return;
    }
    S.showErrors = false;
    stopRest(true);
    S.reviewView = view;
    // A short "thinking" beat while the review is built (the avatar sweeps its ring).
    say('thinking', 'Conferindo o registro');
    // Any navigation or edit before it fires cancels it (render, changed, openSheet).
    reviewTimer = setTimeout(function () {
      reviewTimer = null;
      // This also refuses a snapshot that went stale without cancelling the timer.
      var now = S.view === view && S.screen === 'form' ? build() : null;
      if (!now || !now.args || serializePayload(view, now.args, currentId()).json !== p.json) { S.reviewView = ''; updateMood(); return; }
      S.screen = 'review';
      renderReview(r.args, p, view);
      motion('review', els.review);
      haptic('success');
      updateMood();
    }, 320);
  }

  var copyTimer = null;
  function clearCopyTimer() {
    if (copyTimer !== null) {
      clearTimeout(copyTimer);
      copyTimer = null;
    }
  }

  // There is no reliable equipment/laterality flag on a workout. Let the person
  // pick the eligible exercises for this calculation without changing the log.
  function volumeReview(exercises) {
    var choices = [];
    var total = h('output', { class: 'volume-total' });
    function sum() {
      var selected = choices.filter(function (item) { return item.box.checked; });
      var kg = selected.reduce(function (n, item) { return n + item.kg; }, 0);
      total.textContent = selected.length
        ? C.formatBR(Math.round(kg * 100) / 100) + ' kg de volume externo'
        : 'Marque os exercícios para somar.';
    }
    exercises.forEach(function (ex) {
      if (!ex.work || !ex.work.length || ex.work.some(function (s) { return !(s.kg > 0 && s.reps > 0); })) return;
      var kg = ex.work.reduce(function (n, s) { return n + s.kg * s.reps; }, 0);
      if (!Number.isFinite(kg)) return;
      var box = h('input', { type: 'checkbox', onchange: sum });
      choices.push({ box: box, kg: kg, name: ex.name });
    });
    if (!choices.length) return null;
    sum();
    return h('details', { class: 'volume-review' },
      h('summary', { text: 'Calcular volume externo' }),
      h('p', { text: 'Carga total em kg × repetições das séries de trabalho. Deixe de fora exercícios unilaterais, assistidos ou com peso corporal.' }),
      choices.map(function (item) { return h('label', {}, item.box, item.name); }),
      total, h('p', { text: 'Cálculo só para conferência. A seleção não altera o treino.' }));
  }

  function renderReview(args, p, view) {
    stopRest(true);
    S.sessionPickerOpen = false;
    detachSessionPickerKey();
    motion('clearToasts');
    clearCopyTimer();
    els.view.hidden = true;
    els.tabBar.hidden = true;
    els.dates.hidden = true;
    els.review.hidden = false;
    window.scrollTo(0, 0);

    var facts, list, completion;
    if (view === 'workout') {
      facts = h('dl', { class: 'facts' },
        h('dt', { text: 'Data' }), h('dd', { text: dateLabel(args.date) }),
        h('dt', { text: 'Sessão' }), h('dd', { text: args.session }));
      // Finishing the sets is distinct from choosing to advance the session.
      // A completion-only submission (no exercises) cannot be made partial.
      if (standalone && args.exercises.length) {
        var reviewGeneration = sessionGen;
        var statusHint = h('small', { id: 'review-complete-hint' });
        var statusSwitch = h('input', { id: 'review-complete', type: 'checkbox', role: 'switch',
          'aria-label': 'Concluir sessão ao salvar', 'aria-describedby': 'review-complete-hint',
          onchange: function () {
            var selected = statusSwitch.checked;
            statusSwitch.checked = args.complete;
            if (selected === args.complete || !account || sessionGen !== reviewGeneration || isMutationInFlight() ||
                S.screen !== 'review' || S.reviewView !== 'workout' || S.view !== 'workout' ||
                !isElementConnected(statusSwitch)) return;
            var current = build().args;
            if (!current || serializePayload('workout', current, currentId()).json !== p.json) {
              showForm();
              say('alert', 'O treino mudou. Confira a ficha antes de revisar.');
              return;
            }
            current.complete = selected;
            var nextPayload = serializePayload('workout', current, currentId());
            if (!nextPayload.ok) {
              say('alert', 'O registro passou do limite. Encurte as notas antes de mudar o status.');
              return;
            }
            form().complete = selected;
            touchWorkoutDraft(form());
            scheduleSave(form());
            args = current;
            p = nextPayload;
            syncReviewCompletion();
            haptic('select');
          } });
        var syncReviewCompletion = function () {
          statusSwitch.checked = args.complete;
          statusHint.textContent = args.complete
            ? 'Concluída. A ficha avança para o próximo treino.'
            : 'Parcial. Ative para avançar na ficha.';
          if (els.dockPrimary && S.screen === 'review') els.dockPrimary.textContent = args.complete ? 'Salvar treino' : 'Salvar parcial';
        };
        syncReviewCompletion();
        completion = h('label', { class: 'switch-row review-complete' },
          h('span', {}, h('b', { text: 'Concluir sessão ao salvar' }), statusHint),
          h('span', { class: 'switch' }, statusSwitch, h('span', {})));
      } else {
        facts.appendChild(h('dt', { text: 'Status' }));
        facts.appendChild(h('dd', { text: args.complete ? 'Concluída' : 'Parcial' }));
      }
      list = args.exercises.length ? h('ul', { class: 'review-list' }, args.exercises.map(function (ex) {
        var lines = ex.work.map(function (s, j) { return 'Série ' + (j + 1) + ': ' + C.describeSet(s); });
        if (ex.supersetWith) lines.unshift('Supersérie com ' + ex.supersetWith);
        if (ex.warmup) lines.push('Aquecimento: ' + C.describeSet(ex.warmup));
        if (ex.feeder) lines.push('Feeder: ' + C.describeSet(ex.feeder));
        if (ex.pain !== undefined) lines.push('Dor: ' + ex.pain);
        if (ex.note) lines.push('Nota: ' + ex.note);
        return h('li', { class: 'review-item' }, h('b', { text: ex.name }), lines.map(function (l) { return h('span', { text: l }); }));
      })) : h('p', { class: 'empty-plate p-16', text: 'Sem exercícios: só marca a sessão como concluída.' });
    } else if (view === 'water') {
      if (args.waterDeltaL !== undefined) {
        var knownBase = S.food.waterRestored ? null : loggedWater(args.date);
        var deltaText = '+' + C.formatBR(args.waterDeltaL) + ' L';
        var waterDetail = knownBase !== null
          ? deltaText + ' (total estimado: ' + C.formatLiters(knownBase + args.waterDeltaL) + ')'
          : deltaText + (standalone ? ' para somar ao total do dia' : ' (será somado ao total já registrado na planilha)');
        facts = h('dl', { class: 'facts' },
          h('dt', { text: 'Data' }), h('dd', { text: dateLabel(args.date) }),
          h('dt', { text: 'Água' }), h('dd', { text: waterDetail }));
      } else {
        facts = h('dl', { class: 'facts' },
          h('dt', { text: 'Data' }), h('dd', { text: dateLabel(args.date) }),
          h('dt', { text: 'Água total' }), h('dd', { text: C.formatLiters(args.waterL) }));
      }
      list = null;
    } else {
      facts = h('dl', { class: 'facts' },
        h('dt', { text: 'Data' }), h('dd', { text: dateLabel(args.date) }),
        h('dt', { text: 'Refeição' }), h('dd', { text: args.meal }));
      list = h('ul', { class: 'review-list' }, args.items.map(function (it) {
        var name, meta;
        if (it.food !== undefined) { name = it.food; meta = C.formatBR(it.qty) + (it.unit ? ' ' + it.unit : '') + (it.measure ? ', ' + it.measure.toLowerCase() : ''); }
        else if (it.favorite !== undefined) { var por = it.portions === undefined ? 1 : it.portions; name = it.favorite; meta = 'favorita, ' + C.formatBR(por) + (por === 1 ? ' porção' : ' porções'); }
        else { name = it.description; meta = 'sem cálculo' + (it.qty !== undefined ? ', ' + C.formatBR(it.qty) + (it.unit ? ' ' + it.unit : '') : ''); }
        return h('li', { class: 'review-item' }, h('b', { text: name }), h('span', { text: meta }));
      }));
    }

    var map = null;
    if (view === 'workout' && Body) {
      var levels = bodyLevels(args.exercises.map(function (ex) { return { name: ex.name, sets: ex.work.length, group: cardGroup(ex.name) }; }), false);
      if (Object.keys(levels).length) {
        map = h('div', { class: 'body-review' },
          Body.create(levels, { title: 'Músculos deste treino' }),
          h('p', { class: 'body-note', text: Body.describe(levels) }));
      }
    }

    var showMeter = !standalone && (!inTelegram || !p.ok || p.bytes > C.LIMITS.PAYLOAD_BYTES * 0.75);
    var pct = Math.min(100, Math.round(p.bytes / C.LIMITS.PAYLOAD_BYTES * 100));
    var meter = showMeter ? h('div', { class: 'meter' + (p.ok ? '' : ' over') },
      h('div', { class: 'meter-bar' }, h('i', { style: 'width:' + pct + '%' })),
      h('p', { text: p.bytes + ' de ' + C.LIMITS.PAYLOAD_BYTES + ' bytes do limite do Telegram' })) : null;

    var pretty = JSON.stringify(JSON.parse(p.json), null, 2);
    var raw = standalone ? null : inTelegram
      ? (!p.ok ? h('details', { class: 'raw' }, h('summary', { text: 'Ver o JSON' }), h('pre', { class: 'json', text: pretty })) : null)
      : h('div', {}, h('h2', { class: 'section-title', text: 'JSON que iria para o bot' }), h('pre', { class: 'json', id: 'json-out', text: pretty }));

    var shareWorkoutWrap = null;
    if (standalone && view === 'workout' && ShareCard && typeof ShareCard.openShareModal === 'function') {
      var reviewValidSets = args.exercises.reduce(function (acc, ex) {
        return acc + (Array.isArray(ex.work) ? ex.work.length : 0);
      }, 0);
      if (reviewValidSets > 0) {
        shareWorkoutWrap = h('div', { class: 'mt-12' },
          h('button', {
            type: 'button',
            id: 'btn-share-workout-card',
            class: 'btn-soft btn-block sc-entry-btn',
            text: 'Compartilhar card',
            onclick: function (ev) {
              var model = ShareCard.buildWorkoutCardModel(extractWorkoutCardInput(args));
              openShareCard(model, ev && ev.currentTarget);
            },
          }));
      }
    }

    var scene = mascot('happy', null, C.pulsoSummary(pulsoContext()), 'revisao');
    var reviewTitle = view === 'workout' ? 'Revisar treino' : view === 'water' ? 'Revisar água' : 'Revisar refeição';
    var reviewNodes = (standalone ? [
      h('div', { class: 'work-review-head' },
        h('h1', { class: 'view-title', text: reviewTitle }), scene),
      facts, completion,
      view === 'workout' && savedWorkouts.has(formKey(args.date, args.session))
        ? h('p', { class: 'review-existing', text: 'Este treino já foi salvo nessa data. ' + resendNote() }) : null,
      list,
      view === 'workout' ? volumeReview(args.exercises) : null,
      view === 'food' ? h('p', { class: 'review-nutrition', text: C.nutritionText(C.mealNutrition(S.food.items, S.catalog)) }) : null,
      view === 'water' && S.food.items.length ? h('p', { class: 'review-nutrition', text: 'Seu prato continua como rascunho.' }) : null,
      map, shareWorkoutWrap,
    ] : [
      scene,
      h('div', { class: 'view-head mt-12' },
        h('h1', { class: 'view-title', text: 'Confira o envio' }),
        h('p', { class: 'view-sub', text: 'Confira os dados abaixo antes de enviar.' })),
      facts, map, shareWorkoutWrap, list, meter, raw,
    ]).filter(function (node) { return !!node; });
    els.review.replaceChildren.apply(els.review, reviewNodes);
    var reviewOrb = els.review.querySelector ? els.review.querySelector('.mascot-scene .shape') : null;
    if (reviewOrb) perch(reviewOrb, { mode: 'stage' });

    if (standalone) {
      var saveLabel = view === 'workout' ? (args.complete ? 'Salvar treino' : 'Salvar parcial') :
        view === 'water' ? 'Salvar água' : 'Salvar refeição';
      if (els.dockPrimary) els.dockPrimary.removeAttribute('aria-busy');
      if (els.dockSecondary) els.dockSecondary.disabled = false;
      setMain(saveLabel, function () {
        if (view === 'workout') submitStandalone(p.json);
        else submitStandaloneNutrition(view, p.json);
      });
      setSecondary('Editar', showForm);
    } else if (inTelegram) {
      setMain('Enviar ao bot', function () { send(p.json); });
    } else {
      setMain('Copiar JSON', function () { copyJson(p.json); });
      setSecondary('Editar', showForm);
    }
    updateBack();
    syncVoiceDock();
  }

  var sending = false; // between the tap on "Enviar" and Telegram closing the app
  var updateGuardListeners = [];
  function isMutationInFlight() {
    return !!(sending || standaloneBusy || nutritionSubmitting || profileSubmitting || voiceParsing || photoBusy || isPhase6Busy() || (importUI && importUI.isBusy()) || (planShareUI && planShareUI.isBusy()) || (leagueChallengesUI && leagueChallengesUI.isBusy()) || (lastSaved && lastSaved.status === 'undoing'));
  }
  function isPhase6Busy() {
    return !!(phase6 && typeof phase6.isBusy === 'function' && phase6.isBusy());
  }
  function notifyUpdateGuard() {
    var busy = isMutationInFlight();
    updateGuardListeners.slice().forEach(function (fn) {
      try { fn(busy); } catch (e) { /* ignore */ }
    });
  }
  function setStandaloneBusy(value) {
    standaloneBusy = !!value;
    notifyUpdateGuard();
  }
  window.__shapeUpdateGuard = {
    isBusy: isMutationInFlight,
    subscribe: function (fn) {
      if (typeof fn !== 'function') return function () {};
      updateGuardListeners.push(fn);
      return function () {
        updateGuardListeners = updateGuardListeners.filter(function (f) { return f !== fn; });
      };
    },
  };
  var lift = null;     // the review's hand-off animation

  var sendTimer = null; // gives up waiting for Telegram to close the app
  var SEND_WAIT_MS = 8000;

  function endSend() {
    sending = false;
    notifyUpdateGuard();
    clearTimeout(sendTimer);
    sendTimer = null;
    if (lift) { lift.cancel(); lift = null; }
    if (S.catalog) syncForm();
  }

  function showForm() {
    var fromEditor = S.screen === 'plan_editor';
    var guideOrigin = S.screen === 'onboarding' ? guidePosition(els.view) : null;
    var back = S.screen === 'review' || S.screen === 'profile' || S.screen === 'onboarding' ||
      S.screen === 'plan_editor' || S.screen === 'progress' || S.screen === 'custom_foods' || S.screen === 'leagues' ||
      S.screen === 'import' || S.screen === 'plan_share';
    if (S.screen === 'profile' && phase6 && typeof phase6.clearAiConnectSecret === 'function') {
      phase6.clearAiConnectSecret();
    }
    clearCopyTimer();
    endSend();
    S.screen = 'form';
    resetAnnouncer();
    S.reviewView = '';
    els.review.hidden = true;
    els.view.hidden = false;
    els.tabBar.hidden = !!S.catalog.view;
    els.dates.hidden = false;
    if (standalone) {
      closeAccountMenu(false);
      els.dock.hidden = false;
      renderSessionControls();
    }
    render();
    // An editor can be many viewports long. Return to the workout, not its footer.
    if (fromEditor) window.scrollTo(0, 0);
    var travelMs = 0;
    if (guideOrigin && els.shape && S.screen === 'form') {
      // Animate only the artwork. The header button stays in its hit area.
      travelMs = moveGuide(els.shape.querySelector('.dt-svg'), guideOrigin);
    }
    if (travelMs && els.view.animate) {
      // Reveal the destination as the orb clears the first exercise.
      els.view.animate([{ opacity: 0 }, { opacity: 1 }],
        { delay: travelMs * .38, duration: 240, fill: 'backwards', easing: 'ease-out' });
    } else if (back) motion('settle', els.view);
    updateBack();
    syncVoiceDock();
    if (standalone) maybeOpenPlanShare();
  }

  function send(json) {
    if (sending) return; // a second tap while the first send is in flight
    var targetView = S.reviewView || S.view;
    // Rebuild right before sending so what goes out is what the review showed.
    var r = targetView === 'water' ? buildWaterState() : build();
    var id = targetView === 'water' ? currentWaterId() : currentId();
    var p = r.args ? serializePayload(targetView, r.args, id) : null;
    if (!p || !p.ok || p.json !== json) { showForm(); if (targetView === 'water') goWaterReview(); else goReview(); return; }
    sending = true;
    notifyUpdateGuard();
    syncForm();
    var again = mainHandler;
    setMainActive(false); // off before sendData; back only if it fails
    recordAndClearSent(targetView, p.json);
    say('thinking', 'Enviando para o bot');
    lift = motion('handoff', els.review); // a hand-off, not a confirmation: that is the bot's reply
    try {
      tg.sendData(p.json); // Telegram closes the app; the bot's reply is the confirmation.
      var scene = els.review.querySelector('.mascot-scene');
      if (scene) els.review.replaceChild(mascot('happy', 'Envio solicitado', C.pulsoSummary(pulsoContext()), 'revisao'), scene);
      // If it does not close, stop waiting: nothing is known about delivery, so say only that.
      sendTimer = setTimeout(function () {
        endSend();
        setMainActive(true, again);
        say('focused', 'O Telegram não fechou o formulário. Veja no chat se o bot respondeu; se não, envie de novo sem mudar nada: a planilha não grava duas vezes.');
      }, SEND_WAIT_MS);
    } catch (e) {
      endSend();
      setMainActive(true, again);
      saveDraft(); // the form is still in memory: put its draft back
      haptic('error');
      say('alert', 'O Telegram não aceitou o envio. Abra pelo botão do teclado do bot (mande /app).');
    }
  }

  /** "Restaurar último envio": reopen something sent before (e.g. the bot answered "não gravei"). */
  function restoreButton(t) {
    if (standalone || !store || !store.sent(t).length) return null;
    return h('button', { type: 'button', class: 'btn-text', text: 'Restaurar último envio', onclick: function () { openRestore(t); } });
  }

  function openRestore(t) {
    var list = store.sent(t);
    var ul = h('ul', { class: 'results' }, list.map(function (e) {
      var when = new Date(e.at);
      var time = String(when.getHours()).padStart(2, '0') + ':' + String(when.getMinutes()).padStart(2, '0');
      return h('li', {}, h('button', {
        type: 'button', class: 'result',
        onclick: function () { closeSheet(); restoreSent(e); },
      }, h('span', { text: e.label }), h('span', { class: 'tag', text: 'enviado ' + C.shortDate(C.todayIn(S.catalog.tz, when)) + ' ' + time })));
    }));
    openSheet('Restaurar último envio', h('div', { class: 'sheet-col' },
      h('p', { class: 'hint m-0', text: 'Use se o bot respondeu que não gravou. O formulário volta como estava no envio; revise e envie de novo.' }), ul));
  }

  function extractLegacyWaterL(e, src) {
    if (src.waterDeltaL !== undefined) return null;
    var direct = C.parseDecimal(src.waterL);
    if (direct !== null && Number.isFinite(direct) && direct > 0) return direct;
    try {
      var parsed = e && e.json ? JSON.parse(e.json) : null;
      var fromJson = parsed && parsed.args ? C.parseDecimal(parsed.args.waterL) : null;
      if (fromJson !== null && Number.isFinite(fromJson) && fromJson > 0) return fromJson;
    } catch (err) { /* ignore */ }
    return null;
  }

  function restoreSent(e) {
    var src = JSON.parse(JSON.stringify(e.form || {}));
    var parsedJson = null;
    try { parsedJson = e && e.json ? JSON.parse(e.json) : null; } catch (err) { parsedJson = null; }
    var srcDate = src.date || (parsedJson && parsedJson.args && parsedJson.args.date) || '';
    var srcId = C.isSubmissionId(src.id) ? src.id : (parsedJson && C.isSubmissionId(parsedJson.id) ? parsedJson.id : C.newSubmissionId());
    var offered = S.dates.map(function (d) { return d.key; });
    var dateOk = offered.indexOf(srcDate) >= 0;
    var date = dateOk ? srcDate : S.today;
    var legacyWaterL = e.t === 'water' ? extractLegacyWaterL(e, src) : null;
    var rawDelta = legacyWaterL !== null ? undefined
      : src.waterDeltaL !== undefined ? src.waterDeltaL
        : src.addWaterL !== undefined ? src.addWaterL
          : (parsedJson && parsedJson.args ? parsedJson.args.waterDeltaL : undefined);
    var deltaWaterL = C.parseDecimal(rawDelta);
    var hasDelta = deltaWaterL !== null && Number.isFinite(deltaWaterL) && deltaWaterL > 0;
    if (e.t === 'water' && legacyWaterL !== null && !dateOk) {
      haptic('error');
      say('alert', 'Esse envio antigo usava água total de outro dia. Use +250 ml ou +500 ml para somar hoje.');
      return;
    }
    if (e.t === 'water' && legacyWaterL === null && !hasDelta) {
      haptic('error');
      say('alert', 'Não consegui recuperar a quantidade de água desse envio.');
      return;
    }
    var targetId = dateOk ? srcId : C.newSubmissionId();
    var apply = function () {
      if (e.t === 'workout') {
        if (S.catalog.sessions.indexOf(src.session) < 0) { say('alert', 'A sessão ' + src.session + ' não está mais na ficha.'); return; }
        S.view = 'workout';
        S.workout.date = date;
        S.workout.session = src.session;
        S.workout.forms[formKey(date, src.session)] = { id: targetId, date: date, session: src.session, complete: !!src.complete, cards: src.cards || [] };
      } else if (e.t === 'water') {
        S.view = 'food';
        S.food.date = date;
        if (legacyWaterL !== null) {
          S.food.waterId = targetId;
          S.food.waterLegacyL = legacyWaterL;
          S.food.waterAdd = 0;
          S.food.waterRestored = true;
        } else {
          S.food.waterId = targetId;
          S.food.waterLegacyL = null;
          S.food.waterAdd = deltaWaterL;
          S.food.waterRestored = dateOk;
        }
      } else {
        S.view = 'food';
        if (S.food.date !== date) {
          S.food.waterAdd = 0;
          S.food.waterId = '';
          S.food.waterLegacyL = null;
          S.food.waterRestored = false;
        }
        S.food.id = targetId; // same id only when the original date is preserved
        S.food.date = date;
        S.food.meal = src.meal || '';
        S.food.items = src.items || [];
      }
      S.showErrors = false;
      voiceBanner = null;
      haptic('success');
      render();
      saveDraft(e.t === 'workout' ? form() : e.t === 'water' ? null : S.food);
      say('idle', dateOk
        ? 'Voltou como estava no envio. Revise e envie de novo.'
        : 'Data original (' + (srcDate ? C.shortDate(srcDate) : 'anterior') + ') saiu da lista: preparado como novo lançamento em Hoje. Revise antes de enviar.');
    };
    var busy = e.t === 'workout'
      ? (S.catalog.sessions.indexOf(src.session) >= 0 && !C.workoutFormEmpty(S.workout.forms[formKey(date, src.session)]))
      : e.t === 'water' ? (S.food.waterAdd > 0 || S.food.waterLegacyL !== null) : !C.foodFormEmpty({ meal: S.food.meal, items: S.food.items });
    if (!dateOk) {
      confirmDialog(
        'A data original (' + (srcDate ? C.shortDate(srcDate) : 'anterior') + ') saiu da lista. Preparar como um novo lançamento em Hoje' + (busy ? ' (substituindo o preenchimento atual)' : '') + '?',
        apply
      );
    } else if (busy) {
      confirmDialog('Substituir o que está preenchido agora pelo envio restaurado?', apply);
    } else {
      apply();
    }
  }

  function copyJson(json) {
    var done = function () {
      haptic('success');
      say('happy', 'JSON copiado. No Telegram ele iria para o bot, e só a resposta do bot confirma.');
      if (!inTelegram && S.screen === 'review' && !isVoiceActive() && els.dockPrimary) {
        clearCopyTimer();
        els.dockPrimary.textContent = 'JSON copiado';
        copyTimer = setTimeout(function () {
          copyTimer = null;
          if (!inTelegram && S.screen === 'review' && !isVoiceActive() && els.dockPrimary) {
            els.dockPrimary.textContent = 'Copiar JSON';
          }
        }, 1800);
      }
    };
    var fallback = function () {
      var pre = $('json-out');
      if (pre) { var range = document.createRange(); range.selectNodeContents(pre); var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range); }
      say('focused', 'Não deu para copiar automaticamente. O JSON está selecionado: copie à mão.');
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(json).then(done, fallback);
      else fallback();
    } catch (e) { fallback(); }
  }

  /* voice (C6b-4) --------------------------------------------------------------------------- */

  var voiceCtrl = null;
  var voiceSessionResult = null;
  var voicePlanBOpen = false;
  var voiceUiBlocked = null;
  var voicePreviewResult = null;
  var voiceTextMode = false;
  var voiceTextDraft = '';
  var voiceTextError = '';
  var voiceTextNotice = '';
  var voiceParsing = false;
  var voiceParseAbort = null;
  var voiceBanner = null;
  var voiceTimerId = null;
  var voiceStartedAt = 0;
  var lockedControls = [];
  var mmVoiceMeter = null; // MuscleMotion voice meter handle (progressive enhancement)

  /** Called by voice.js onStream: starts/stops MuscleMotion voice meter reactivity. */
  function mmOnStream(stream) {
    if (mmVoiceMeter && typeof mmVoiceMeter.stop === 'function') {
      try { mmVoiceMeter.stop(); } catch (e) { /* ignore */ }
      mmVoiceMeter = null;
    }
    if (stream && MM && typeof MM.createVoiceMeter === 'function') {
      try { mmVoiceMeter = MM.createVoiceMeter(stream, els.shape); } catch (e) { /* ignore */ }
    }
  }

  function isVoiceActive() {
    return voicePlanBOpen || !!voiceUiBlocked || !!voicePreviewResult || voiceTextMode || voiceParsing || !!(voiceCtrl && voiceCtrl.state().status !== 'idle');
  }

  function ensureVoiceEls() {
    if (!els.voicePanel && els.review && els.review.parentNode) {
      var panel = h('section', { id: 'voice-panel', class: 'voice-panel', hidden: true });
      panel.hidden = true;
      if (typeof els.review.parentNode.insertBefore === 'function') {
        els.review.parentNode.insertBefore(panel, els.review);
      } else {
        els.review.parentNode.appendChild(panel);
      }
      els.voicePanel = panel;
    }
    if (!els.dockMic && els.dock) {
      var btn = h('button', { type: 'button', class: 'dock-mic', id: 'dock-mic', 'aria-label': 'Gravar por voz', hidden: true });
      btn.hidden = true;
      els.dock.appendChild(btn);
      els.dockMic = btn;
    }
    if (els.dockMic && !els.dockMic._voiceBound) {
      els.dockMic._voiceBound = true;
      els.dockMic.replaceChildren(icon('mic'), h('span', { text: 'Voz' }));
      els.dockMic.addEventListener('click', onMicClick);
    }
  }

  function formatVoiceDuration(ms) {
    var totalSec = Math.max(0, Math.min(C.VOICE_LIMITS.MAX_SECONDS, Math.floor((ms || 0) / 1000)));
    var min = Math.floor(totalSec / 60);
    var sec = totalSec % 60;
    return min + ':' + (sec < 10 ? '0' : '') + sec;
  }

  function clearVoiceTimer() {
    if (voiceTimerId !== null) {
      clearTimeout(voiceTimerId);
      voiceTimerId = null;
    }
  }

  function startVoiceTimer() {
    clearVoiceTimer();
    voiceStartedAt = Date.now();
    (function tick() {
      if (!voiceCtrl || voiceCtrl.state().status !== 'listening') {
        voiceTimerId = null;
        return;
      }
      var timerEl = $('voice-timer');
      if (timerEl) {
        timerEl.textContent = formatVoiceDuration(Date.now() - voiceStartedAt) + ' / ' + formatVoiceDuration(C.VOICE_LIMITS.MAX_SECONDS * 1000);
      }
      voiceTimerId = setTimeout(tick, 250);
    })();
  }

  function hasRichState(state) {
    return !!(Avatar && Array.isArray(Avatar.STATES) && Avatar.STATES.indexOf(state) >= 0);
  }

  function clearVoiceMascot(resetState) {
    if (!els.shape) return;
    els.shape.classList.remove('voice-listening', 'voice-thinking', 'voice-alert', 'voice-understood', 'voice-oops');
    if (resetState) {
      if (Avatar && Avatar.setMood) Avatar.setMood('idle');
      else els.shape.setAttribute('data-state', 'idle');
    }
  }

  function setVoiceMascot(mascotState, line) {
    var fallbackMood = mascotState === 'listening' ? 'focused'
      : mascotState === 'understood' ? 'happy'
      : mascotState === 'oops' ? 'alert'
      : mascotState;
    var rich = hasRichState(mascotState);
    var avatarMood = rich ? mascotState : fallbackMood;
    say(avatarMood, line);
    clearVoiceMascot();
    if (!els.shape) return;
    if (mascotState) {
      if (!(Avatar && Avatar.setMood && rich)) {
        els.shape.setAttribute('data-state', mascotState);
      }
      if (mascotState === 'listening') els.shape.classList.add('voice-listening');
      else if (mascotState === 'thinking') els.shape.classList.add('voice-thinking');
      else if (mascotState === 'alert' || mascotState === 'oops') els.shape.classList.add('voice-alert');
      else if (mascotState === 'understood') els.shape.classList.add('voice-understood');
    }
  }

  function lockControl(ctrl) {
    if (!ctrl || ctrl._voiceLocked || ctrl.disabled || ctrl.hasAttribute('disabled')) return;
    ctrl.disabled = true;
    ctrl.setAttribute('disabled', '');
    ctrl._voiceLocked = true;
    lockedControls.push(ctrl);
  }

  function setFormLocked(locked) {
    [els.tabBar, els.dates, els.view].forEach(function (el) {
      if (!el) return;
      el.classList.toggle('is-voice-locked', !!locked);
      el.setAttribute('aria-disabled', locked ? 'true' : 'false');
    });
    if (locked) {
      [els.tabBar, els.dates, els.view].forEach(function (rootEl) {
        if (!rootEl) return;
        var controls = Array.prototype.slice.call(rootEl.querySelectorAll('input'))
          .concat(Array.prototype.slice.call(rootEl.querySelectorAll('textarea')))
          .concat(Array.prototype.slice.call(rootEl.querySelectorAll('button')))
          .concat(Array.prototype.slice.call(rootEl.querySelectorAll('select')));
        controls.forEach(lockControl);
      });
    } else if (lockedControls.length) {
      lockedControls.forEach(function (ctrl) {
        if (ctrl && ctrl._voiceLocked) {
          ctrl.disabled = false;
          ctrl.removeAttribute('disabled');
          ctrl._voiceLocked = false;
        }
      });
      lockedControls = [];
    }
  }

  function voiceTypeChecker() {
    if (typeof window.MediaRecorder !== 'function' || typeof window.MediaRecorder.isTypeSupported !== 'function') return null;
    return function (m) { return window.MediaRecorder.isTypeSupported(m); };
  }

  function hasRealVoiceMedia() {
    var hasGum = !!(navigator && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
    var checker = voiceTypeChecker();
    var mime = checker ? C.pickVoiceMime(checker) : null;
    return !!(hasGum && checker && mime);
  }

  function voiceContextAvailable() {
    if (!S.catalog || !V) {
      return { showButton: false, canRecord: false, disabled: false, planB: false, reason: 'no_voice', message: '', mime: null };
    }
    if (standalone) {
      if (!account || standaloneOffline || !hasFeature('voice')) {
        return { showButton: false, canRecord: false, disabled: false, planB: false, reason: 'no_voice', message: '', mime: null };
      }
      if (S.view !== 'workout' && !(S.view === 'food' && nutritionState === 'ready')) {
        return { showButton: false, canRecord: false, disabled: false, planB: false, reason: 'no_voice', message: '', mime: null };
      }
      var canRecord = hasRealVoiceMedia();
      var checkerSa = voiceTypeChecker();
      var mimeSa = checkerSa ? C.pickVoiceMime(checkerSa) : null;
      return {
        showButton: true,
        canRecord: canRecord,
        disabled: false,
        planB: !canRecord,
        reason: canRecord ? '' : 'unsupported_device',
        message: canRecord ? '' : 'Microfone indisponível neste navegador. Você pode descrever por texto.',
        mime: mimeSa,
      };
    }
    if (!inTelegram) {
      if (!VS) {
        return { showButton: false, canRecord: false, disabled: false, planB: false, reason: 'no_voice', message: '', mime: null };
      }
      return { showButton: true, canRecord: true, disabled: false, planB: false, reason: '', message: '', mime: 'audio/webm;codecs=opus' };
    }
    var hasSession = !!(voiceSessionResult && voiceSessionResult.ok && voiceSessionResult.session);
    var nowSec = Math.floor(Date.now() / 1000);
    var canExchange = !voiceSessionResult && !!(
      (tg && typeof tg.initData === 'string' && tg.initData.length > 0) ||
      (S.catalog.vc && S.catalog.vx && S.catalog.vx > nowSec)
    );
    var hasGum = !!(navigator && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
    var hasRec = typeof window.MediaRecorder === 'function';
    return C.voiceAvailable({
      vu: S.catalog.vu,
      preview: false,
      hasSession: hasSession,
      canExchange: canExchange,
      reason: voiceSessionResult ? voiceSessionResult.reason : '',
      message: voiceSessionResult ? voiceSessionResult.message : '',
      hasGetUserMedia: hasGum,
      hasMediaRecorder: hasRec,
      isTypeSupported: voiceTypeChecker(),
    });
  }

  function syncVoiceDock() {
    ensureVoiceEls();
    var avail = voiceContextAvailable();
    var voiceBusy = isVoiceActive();
    var showMic = !!(avail.showButton && S.catalog && S.screen === 'form' && !voiceBusy && !S.sheetOpen &&
      !(standalone && S.view === 'workout' && !S.workout.session));
    if (els.dockMic) {
      els.dockMic.hidden = !showMic;
      els.dockMic.classList.toggle('is-disabled', !!avail.disabled);
      els.dockMic.setAttribute('aria-disabled', avail.disabled ? 'true' : 'false');
    }
    if (!els.dock) return;
    var tabBarInDock = !!(els.tabBar && els.tabBar.parentNode === els.dock);
    var showTabBar = !!(tabBarInDock && !els.tabBar.hidden);
    var canShowActionRow = S.screen === 'form' || S.screen === 'review';
    if (inTelegram) {
      var showRowTg = canShowActionRow && showMic;
      if (els.dockRow) els.dockRow.hidden = !showRowTg;
      els.dock.hidden = !(showRowTg || showTabBar);
      els.dock.classList.toggle('dock-voice-only', showRowTg && !showTabBar);
      els.dock.classList.toggle('has-tabs', showTabBar);
      var dockHTg = showRowTg && showTabBar ? '128px' : showRowTg ? '72px' : showTabBar ? '60px' : '0px';
      document.documentElement.style.setProperty('--dock-h', dockHTg);
    } else {
      var showRow = canShowActionRow && (!els.dockPrimary.hidden || !els.dockSecondary.hidden || showMic);
      if (els.dockRow) els.dockRow.hidden = !showRow;
      els.dock.hidden = !(showRow || showTabBar);
      els.dock.classList.remove('dock-voice-only');
      els.dock.classList.toggle('has-tabs', showTabBar);
      var dockH = showRow && showTabBar ? '128px' : showRow ? '72px' : showTabBar ? '60px' : '0px';
      document.documentElement.style.setProperty('--dock-h', dockH);
    }
  }

  function closeMiniApp() {
    if (inTelegram && tg && typeof tg.close === 'function') {
      try { tg.close(); } catch (e) { /* ignore */ }
      return;
    }
    voicePlanBOpen = false;
    voiceUiBlocked = null;
    syncVoiceUi();
    if (!inTelegram) say('idle', 'No Telegram, este botão fecha o app para você gravar no chat.');
  }

  function openPlanB() {
    voiceUiBlocked = null;
    voicePreviewResult = null;
    voicePlanBOpen = true;
    syncVoiceUi();
  }

  function closePlanB() {
    voicePlanBOpen = false;
    voiceUiBlocked = null;
    voicePreviewResult = null;
    syncVoiceUi();
  }

  function sendVoicePayload(data) {
    if (!data || !data.json || !data.payload || data.payload.t !== 'text' || data.payload.src !== 'voice') return;
    if (inTelegram) {
      try {
        tg.sendData(data.json);
        say('happy', 'Envio solicitado');
      } catch (e) {
        haptic('error');
        say('alert', 'O Telegram não aceitou o envio. Abra pelo botão do teclado do bot (mande /app).');
      }
    } else {
      voicePreviewResult = { json: data.json, payload: data.payload };
      syncVoiceUi();
      say('happy', 'Texto confirmado na prévia.');
    }
  }

  function abortStandaloneVoiceParse() {
    if (voiceParseAbort && typeof voiceParseAbort.abort === 'function') {
      try { voiceParseAbort.abort(); } catch (e) { /* ignore */ }
    }
    voiceParseAbort = null;
    if (voiceParsing) {
      voiceParsing = false;
      notifyUpdateGuard();
      if (S.catalog) syncVoiceUi();
    }
  }

  function resetStandaloneVoiceState(destroyCtrl) {
    if (voiceParseAbort && typeof voiceParseAbort.abort === 'function') {
      try { voiceParseAbort.abort(); } catch (e) { /* ignore */ }
    }
    voiceParseAbort = null;
    if (voiceParsing) {
      voiceParsing = false;
      notifyUpdateGuard();
    }
    voiceTextMode = false;
    voiceTextDraft = '';
    voiceTextError = '';
    voiceTextNotice = '';
    voiceBanner = null;
    voicePlanBOpen = false;
    voiceUiBlocked = null;
    voicePreviewResult = null;
    clearVoiceTimer();
    if (voiceCtrl) {
      try { voiceCtrl.cancel(); } catch (e) { /* ignore */ }
      if (destroyCtrl) voiceCtrl = null;
    }
    if (destroyCtrl) voiceSessionResult = null;
    mmOnStream(null);
    setFormLocked(false);
    if (els.dockPrimary) els.dockPrimary.removeAttribute('aria-busy');
    if (els.voicePanel) {
      els.voicePanel.hidden = true;
      els.voicePanel.replaceChildren();
    }
    if (destroyCtrl && els.dockMic) {
      els.dockMic.hidden = true;
    }
  }

  function openVoiceTextMode(notice) {
    voicePlanBOpen = false;
    voiceUiBlocked = null;
    voicePreviewResult = null;
    voiceTextError = '';
    voiceTextNotice = typeof notice === 'string' ? notice : '';
    voiceTextMode = true;
    if (voiceCtrl && voiceCtrl.state().status !== 'idle') {
      voiceCtrl.cancel();
    }
    syncVoiceUi();
  }

  function cancelStandaloneVoice() {
    abortStandaloneVoiceParse();
    voiceTextMode = false;
    voiceTextDraft = '';
    voiceTextError = '';
    voiceTextNotice = '';
    voicePlanBOpen = false;
    voiceUiBlocked = null;
    voicePreviewResult = null;
    if (voiceCtrl && voiceCtrl.state().status !== 'idle') {
      voiceCtrl.cancel();
      return;
    }
    syncVoiceUi();
  }

  function voiceParseErrorMessage(status, body) {
    var inner = body && typeof body === 'object' && body.error && typeof body.error === 'object' ? body.error : body;
    var code = inner && typeof inner.code === 'string' ? inner.code : '';
    var msg = inner && typeof inner.message === 'string' ? inner.message.trim() : '';
    if (msg) return msg;
    if (code === 'timeout' || status === 504) return 'Demorou demais para entender o texto. Tente novamente.';
    if (code === 'rate_limited' || status === 429) return 'Muitas tentativas seguidas. Aguarde um momento e tente novamente.';
    if (code === 'budget_exhausted') return 'Limite diário de voz atingido.';
    if (code === 'parse_failed' || status === 502) return 'Não consegui interpretar o texto agora. Revise e tente novamente.';
    if (code === 'invalid_request' || status === 422 || status === 400) return 'Verifique o texto informado e tente novamente.';
    if (code === 'disabled' || status === 503) return 'Serviço de voz indisponível no momento.';
    return 'Não consegui entender agora. Verifique sua conexão e tente novamente.';
  }

  function fmtVoiceNum(v) {
    if (v === null || v === undefined || v === '') return '';
    var n = Number(v);
    if (!Number.isFinite(n)) return '';
    return C.formatBR(n);
  }

  function fmtVoiceReps(v) {
    if (v === null || v === undefined || v === '') return '';
    var n = Number(v);
    if (!Number.isFinite(n)) return '';
    return String(Math.round(n));
  }

  function isVoiceSetFilled(s) {
    if (!s || typeof s !== 'object') return false;
    return !!(String(s.kg || '').trim() || String(s.reps || '').trim() || String(s.rir || '').trim());
  }

  function isVoiceWarmupFilled(w) {
    if (!w || typeof w !== 'object') return false;
    return !!(String(w.kg || '').trim() || String(w.reps || '').trim());
  }

  function pushVoiceWarningUnique(warnings, message, mentionName) {
    if (mentionName) {
      var needle = C.fold(mentionName);
      if (needle && warnings.some(function (w) { return C.fold(w).indexOf(needle) >= 0; })) {
        return;
      }
    }
    if (warnings.indexOf(message) < 0) warnings.push(message);
  }

  function applyVoiceWorkoutResult(result) {
    var warnings = Array.isArray(result && result.warnings)
      ? result.warnings.filter(function (w) { return typeof w === 'string' && w.trim(); })
      : [];
    if (result && typeof result.date === 'string' && S.dates.some(function (d) { return d.key === result.date; })) {
      S.workout.date = result.date;
    }
    if (result && typeof result.session === 'string' && S.catalog && Array.isArray(S.catalog.sessions) &&
      S.catalog.sessions.indexOf(result.session) >= 0) {
      S.workout.session = result.session;
    }
    var f = S.workout.session ? form() : null;
    var list = result && Array.isArray(result.exercises) ? result.exercises : [];
    if (list.length && !f) {
      warnings.push('Escolha uma sessão na ficha para preencher os exercícios.');
    }
    var maxSets = C.maxWorkSets(S.catalog);
    list.forEach(function (ex) {
      if (!ex || typeof ex !== 'object') return;
      var rawName = typeof ex.name === 'string' ? ex.name.trim() : '';
      if (!ex.matched || !rawName) {
        if (rawName) {
          pushVoiceWarningUnique(
            warnings,
            'Exercício não encontrado na ficha/catálogo: "' + rawName + '". Adicione manualmente se desejar.',
            rawName
          );
        }
        return;
      }
      if (!f) return;
      var card = f.cards.filter(function (c) { return C.sameName(c.name, rawName); })[0];
      if (!card) {
        var catEx = (S.catalog.ex || []).filter(function (e) { return C.sameName(e.name, rawName); })[0];
        var libEx = catEx ? null : (knownExerciseLibrary() || []).filter(function (e) { return C.sameName(e.name, rawName); })[0];
        var exName = catEx ? catEx.name : rawName;
        var exGroup = catEx ? catEx.group : libEx ? libEx.group : '';
        var row = planRowFor(exName);
        card = C.newCard(exName, exGroup, row);
        card.fromPlan = false;
        // The server matched it against the full catalog, which the page's list does not carry.
        if (standalone && !catEx) card.library = true;
        f.cards.push(card);
      }
      if (Array.isArray(ex.work) && ex.work.length > 0) {
        var incomingSets = ex.work.map(function (s) {
          var item = s && typeof s === 'object' ? s : {};
          return {
            kg: fmtVoiceNum(item.kg),
            reps: fmtVoiceReps(item.reps),
            rir: fmtVoiceNum(item.rir),
          };
        });
        // A planned drop belongs to the preceding set, even before that set has values.
        var merged = [];
        var used = 0;
        card.sets.forEach(function (row, index, sets) {
          if (isVoiceSetFilled(row) || row.type) merged.push(row);
          else if (sets[index + 1] && sets[index + 1].type === 'dropset') {
            merged.push(used < incomingSets.length ? incomingSets[used++] : row);
          }
        });
        var kept = merged.length - used;
        while (used < incomingSets.length && merged.length < maxSets) merged.push(incomingSets[used++]);
        if (used) card.sets = merged;
        var dropped = incomingSets.length - used;
        if (dropped > 0) {
          if (kept > 0) {
            warnings.push(
              card.name + ': mantive ' + kept + ' série(s) da ficha; ' +
              dropped + ' série(s) da voz ficaram de fora (limite de ' + maxSets + ').'
            );
          } else {
            warnings.push(
              card.name + ': só cabem ' + maxSets + ' séries de trabalho; ' +
              dropped + ' série(s) ficaram de fora.'
            );
          }
        }
      }
      if (Array.isArray(ex.warmup) && ex.warmup.length > 0) {
        if (isVoiceWarmupFilled(card.warmup)) {
          warnings.push('Aquecimento de ' + card.name + ' já estava preenchido e foi mantido.');
        } else {
          var w0 = ex.warmup[0] && typeof ex.warmup[0] === 'object' ? ex.warmup[0] : {};
          card.warmup = {
            kg: fmtVoiceNum(w0.kg),
            reps: fmtVoiceReps(w0.reps),
          };
          if (ex.warmup.length > 1) {
            warnings.push('Aquecimento de ' + card.name + ': preenchida apenas a 1ª série (ajuste se precisar).');
          }
        }
      }
      card.open = true;
    });
    if (f) f.touchedAt = Date.now();
    saveDraft(f);
    voiceTextMode = false;
    voiceTextDraft = '';
    voiceTextError = '';
    voiceTextNotice = '';
    if (voiceCtrl && voiceCtrl.state().status !== 'idle') {
      voiceCtrl.cancel();
    }
    voiceBanner = {
      view: 'workout',
      date: S.workout.date,
      session: S.workout.session,
      title: 'Rascunho de treino preenchido por voz. Confira antes de salvar.',
      warnings: warnings,
      waterMl: null,
      waterApplied: false,
    };
    syncVoiceUi();
    render();
    say('happy', 'Preenchi seu treino! Confira os valores antes de salvar.');
  }

  /* meal photo (standalone PWA only; logic in photo-meal.js) ----------------------------------- */

  var photoCtrl = null;
  var photoBusy = false;
  var photoInput = null;
  var photoHint = '';
  var photoError = '';
  var photoWarnings = [];

  function photoStorageGet() {
    try { return !!(storage && storage.getItem(Photo.CONSENT_KEY)); } catch (e) { return false; }
  }

  /** The "Foto do prato" button, its offline state and the "looking at your plate" status. */
  function renderPhotoBlock() {
    if (!hasFeature('photoMeal')) return null;
    if (photoBusy) {
      return h('section', { class: 'photo-meal is-busy' },
        h('p', { class: 'photo-meal-status', role: 'status', text: 'Olhando seu prato…' }),
        h('button', { type: 'button', class: 'btn-text photo-meal-cancel', text: 'Cancelar', onclick: cancelPhoto }));
    }
    if (!photoInput) {
      photoInput = h('input', {
        id: 'photo-meal-input', class: 'photo-meal-input', type: 'file', accept: 'image/*', capture: 'environment',
        tabindex: '-1', 'aria-hidden': 'true',
        onchange: function () {
          var file = photoInput.files && photoInput.files[0];
          photoInput.value = ''; // the same photo may be picked again
          if (file) sendPhoto(file);
        },
      });
    }
    var offline = navigator.onLine === false;
    var button = h('button', { type: 'button', id: 'btn-photo-meal', class: 'btn-soft btn-block', text: 'Foto do prato', onclick: pickPhoto });
    button.disabled = offline;
    var hint = h('input', {
      id: 'photo-meal-hint', class: 'text-input', type: 'text', maxlength: String(Photo.HINT_MAX), autocomplete: 'off',
      placeholder: 'Dica opcional: arroz integral…', 'aria-label': 'Dica para a foto (opcional)', value: photoHint,
      oninput: function () { photoHint = hint.value; },
    });
    return h('section', { class: 'photo-meal' }, button, photoInput,
      offline ? h('p', { class: 'hint photo-meal-offline', text: 'Precisa de internet' }) : hint,
      fieldError('photo', photoError));
  }

  /** The seal over the plate while it still holds estimated items. */
  function renderPhotoSeal() {
    if (!S.food.items.some(function (it) { return it && it.photo; })) return null;
    return h('section', { class: 'photo-seal', role: 'status' },
      h('strong', { class: 'photo-seal-title', text: Photo ? Photo.SEAL_TEXT : 'Estimado pela foto' }),
      photoWarnings.length ? h('ul', { class: 'voice-review-warnings' }, photoWarnings.map(function (w) {
        return h('li', { text: w });
      })) : null);
  }

  /** Under a photo item: the low-confidence mark, portion chips, or a way to pick the food. */
  function photoItemExtras(it) {
    if (!it.photo) return null;
    var nodes = [];
    if (it.lowConfidence) nodes.push(h('span', { class: 'photo-low-mark', text: 'Pouca certeza: confira' }));
    if (it.kind === 'food' && hasFeature('foodPortions')) {
      var portions = C.foodPortions(it.food, S.catalog);
      if (portions.length) {
        nodes.push(h('span', { class: 'chip-wrap portion-chips', role: 'group', 'aria-label': 'Porções de ' + it.food }, portions.map(function (p) {
          return h('button', {
            type: 'button', class: 'chip', text: p.label + ' · ' + C.formatBR(p.g) + ' g',
            'aria-pressed': String(it.unit === 'g' && C.parseDecimal(it.qty) === p.g),
            onclick: function () { it.qty = C.formatBR(p.g); it.unit = 'g'; haptic('select'); renderFood(); changed(true); },
          });
        })));
      }
    }
    if (it.kind === 'description') {
      nodes.push(h('button', {
        type: 'button', class: 'btn-text photo-pick-food', text: 'Escolher no catálogo',
        onclick: function () {
          // The estimate stays on the plate until "Pôr no prato" swaps it.
          S.food.mode = 'food';
          S.food.compose = freshCompose();
          S.food.compose.replace = it;
          S.food.compose.query = it.description;
          S.food.compose.qty = it.qty || '';
          S.food.compose.unit = it.unit || 'g';
          S.food.compose.measure = 'Estimada';
          renderFood();
        },
      }));
    }
    return nodes.length ? h('span', { class: 'photo-item-extras' }, nodes) : null;
  }

  function pickPhoto() {
    if (photoBusy || navigator.onLine === false || !photoInput) return;
    if (photoStorageGet()) {
      photoInput.click();
      return;
    }
    // A sheet, not window.confirm: the camera only opens from a fresh tap.
    var agree = h('button', {
      type: 'button', class: 'btn-primary', id: 'photo-consent-agree', text: 'Concordo, escolher a foto',
      onclick: function () {
        try { if (storage) storage.setItem(Photo.CONSENT_KEY, '1'); } catch (e) { /* asks again next time */ }
        photoInput.click();
        closeSheet();
      },
    });
    openSheet('Foto do prato', h('div', { class: 'sheet-col' },
      h('p', { class: 'hint', text: Photo.CONSENT_TEXT }),
      agree,
      h('button', { type: 'button', class: 'btn-text', text: 'Agora não', onclick: closeSheet })), agree);
  }

  function refreshFoodScreen() {
    if (S.view === 'food' && S.screen === 'form' && S.catalog) renderFood();
  }

  function sendPhoto(file) {
    if (!account || photoBusy || !hasFeature('photoMeal')) return;
    if (!photoCtrl) photoCtrl = Photo.createController({ env: window });
    var myGen = sessionGen;
    var myOwner = account;
    // The plate this photo is for: saving, clearing or restoring a record swaps the items array.
    var myItems = S.food.items;
    var myDate = S.food.date;
    photoBusy = true;
    photoError = '';
    notifyUpdateGuard();
    refreshFoodScreen();
    setVoiceMascot('thinking', 'Olhando seu prato…');
    photoCtrl.run(file, { account: myOwner, hint: photoHint }).then(function (out) {
      if (out.status === 'cancelled' || !S.catalog || !currentCatalogOwner(myOwner, myGen)) return;
      photoBusy = false;
      notifyUpdateGuard();
      if (out.status === 'error') {
        if (out.httpStatus === 401 || (out.httpStatus === 409 && out.code === 'account_mismatch')) {
          handleSessionError({ status: out.httpStatus, code: 'account' });
          return;
        }
        forgetAnnouncement('app:field:photo');
        photoError = out.message;
        refreshFoodScreen();
        setVoiceMascot(hasRichState('oops') ? 'oops' : 'alert', photoError);
        return;
      }
      // A late estimate is dropped when its plate is gone or already on its way to be saved.
      if (S.food.items !== myItems || S.food.date !== myDate || S.screen === 'review' || nutritionSubmitting) {
        clearVoiceMascot();
        refreshFoodScreen();
        say('alert', 'O prato mudou: não somei a foto.');
        return;
      }
      applyPhotoFoodResult(out.body);
    });
  }

  /** Sibling of applyVoiceFoodResult: appends the estimate to the plate and never saves it. */
  function applyPhotoFoodResult(result) {
    var draft = Photo.planDraft(result, S.catalog, C.LIMITS.MAX_FOOD_ITEMS - S.food.items.length);
    Array.prototype.push.apply(S.food.items, draft.items);
    photoWarnings = draft.warnings;
    photoHint = '';
    if (!draft.items.length) photoError = draft.warnings.join(' ');
    saveDraft(S.food);
    clearVoiceMascot();
    if (S.screen === 'form') render();
    if (draft.items.length) say('happy', 'Estimei seu prato! Confira as quantidades antes de salvar.');
    else say('alert', photoError);
  }

  function cancelPhoto() {
    if (photoCtrl) photoCtrl.cancel();
    if (!photoBusy) return;
    photoBusy = false;
    notifyUpdateGuard();
    clearVoiceMascot(true);
    refreshFoodScreen();
  }

  /** Leaving the account: abort the upload and forget everything about the photo. */
  function resetPhotoState() {
    if (photoCtrl) photoCtrl.cancel();
    photoBusy = false;
    photoInput = null;
    photoHint = '';
    photoError = '';
    photoWarnings = [];
  }

  function applyVoiceFoodResult(result) {
    var warnings = Array.isArray(result && result.warnings)
      ? result.warnings.filter(function (w) { return typeof w === 'string' && w.trim(); })
      : [];
    if (result && typeof result.date === 'string' && S.dates.some(function (d) { return d.key === result.date; })) {
      S.food.date = result.date;
    }
    if (result && typeof result.meal === 'string' && result.meal.trim()) {
      var mealName = result.meal.trim();
      if (!S.catalog.meals || !S.catalog.meals.length || S.catalog.meals.indexOf(mealName) >= 0) {
        S.food.meal = mealName;
      }
    }
    var list = result && Array.isArray(result.items) ? result.items : [];
    var maxItems = (C.LIMITS && C.LIMITS.MAX_FOOD_ITEMS) || 20;
    var nutMap = (S.catalog && S.catalog.nutrition) || {};
    var knownFoods = (S.catalog && Array.isArray(S.catalog.foods)) ? S.catalog.foods : [];
    list.forEach(function (it) {
      if (!it || typeof it !== 'object') return;
      var rawName = typeof it.name === 'string' ? it.name.trim() : '';
      if (!it.matched || it.foodId === null || it.foodId === undefined || !rawName) {
        if (rawName) {
          pushVoiceWarningUnique(
            warnings,
            'Alimento não encontrado no catálogo: "' + rawName + '". Adicione manualmente.',
            rawName
          );
        }
        return;
      }
      var grams = it.grams === null || it.grams === undefined ? NaN : Number(it.grams);
      if (!Number.isFinite(grams) || grams <= 0) {
        pushVoiceWarningUnique(
          warnings,
          'Faltou a quantidade em gramas para "' + rawName + '". Adicione manualmente com o peso.',
          rawName
        );
        return;
      }
      if (S.food.items.length >= maxItems) {
        warnings.push('Limite de ' + maxItems + ' itens no prato atingido; alguns itens não entraram.');
        return;
      }
      var foodName = C.canonicalFood(rawName, S.catalog);
      var nut = nutMap[C.foodKey(foodName)];
      var hasNutMap = Object.keys(nutMap).length > 0;
      var inKnown = knownFoods.some(function (n) { return C.sameName(n, foodName); });
      if (!nut && !inKnown) {
        pushVoiceWarningUnique(
          warnings,
          'Alimento "' + rawName + '" não está carregado no seu catálogo local; adicione manualmente.',
          rawName
        );
        return;
      }
      var itemUnit = 'g';
      if (nut && nut.baseUnit) {
        var baseUnit = String(nut.baseUnit).trim().toLowerCase();
        if (baseUnit === 'g' || baseUnit === 'kg' || baseUnit === 'mg') {
          itemUnit = 'g';
        } else if (baseUnit === 'ml' || baseUnit === 'l') {
          itemUnit = 'ml';
        } else {
          warnings.push(
            'Alimento "' + foodName + '" é medido em "' + nut.baseUnit + '"; adicione manualmente na unidade correta.'
          );
          return;
        }
      } else if (!nut && hasNutMap) {
        warnings.push(
          'Alimento "' + foodName + '" não usa gramas ou ml na tabela; adicione manualmente na unidade correta.'
        );
        return;
      }
      S.food.items.push({
        kind: 'food',
        food: foodName,
        qty: C.formatBR(grams),
        unit: itemUnit,
        measure: '',
        foodId: it.foodId,
        source: it.source === 'taco' || it.source === 'custom' ? it.source : null,
      });
    });
    canonicalizeFoodItems();
    var validWaterMl = (result && typeof result.waterMl === 'number' && Number.isFinite(result.waterMl) &&
      result.waterMl >= 50 && result.waterMl <= 5000) ? Math.round(result.waterMl) : null;
    saveDraft(S.food);
    voiceTextMode = false;
    voiceTextDraft = '';
    voiceTextError = '';
    voiceTextNotice = '';
    if (voiceCtrl && voiceCtrl.state().status !== 'idle') {
      voiceCtrl.cancel();
    }
    voiceBanner = {
      view: 'food',
      date: S.food.date,
      session: '',
      title: 'Rascunho de refeição preenchido por voz. Confira antes de salvar.',
      warnings: warnings,
      waterMl: validWaterMl,
      waterApplied: false,
    };
    syncVoiceUi();
    render();
    say('happy', 'Preenchi sua refeição! Confira os itens antes de salvar.');
  }

  function renderVoiceBanner(view) {
    if (!standalone || !voiceBanner || voiceBanner.view !== view) return null;
    var b = voiceBanner;
    if (view === 'workout' && (b.date !== S.workout.date || b.session !== S.workout.session)) return null;
    if (view === 'food' && b.date !== S.food.date) return null;
    var nodes = [
      h('div', { class: 'voice-review-head' },
        h('strong', { class: 'voice-review-title', text: b.title }),
        h('button', {
          type: 'button',
          class: 'btn-text voice-review-close',
          'aria-label': 'Fechar aviso de preenchimento por voz',
          text: 'Fechar',
          onclick: function () {
            voiceBanner = null;
            if (S.view === 'workout') renderWorkout();
            else if (S.view === 'food') renderFood();
          },
        }))
    ];
    if (b.warnings && b.warnings.length) {
      nodes.push(h('ul', { class: 'voice-review-warnings' }, b.warnings.map(function (w) {
        return h('li', { text: String(w) });
      })));
    }
    if (b.waterMl && !b.waterApplied) {
      nodes.push(h('div', { class: 'voice-review-actions' },
        h('button', {
          type: 'button',
          class: 'btn-soft voice-water-apply',
          text: '+ ' + b.waterMl + ' ml de água',
          onclick: function () {
            if (S.food.date !== b.date) return;
            stepWater(b.waterMl / 1000);
            b.waterApplied = true;
            if (S.view === 'food') renderFood();
          },
        })));
    } else if (b.waterMl && b.waterApplied) {
      nodes.push(h('p', { class: 'voice-review-note', text: '+' + b.waterMl + ' ml adicionados ao rascunho de água (salve para registrar).' }));
    }
    return h('section', {
      id: 'voice-review-banner',
      class: 'voice-review-banner',
      role: 'status',
      'aria-live': 'polite',
    }, nodes);
  }

  function submitStandaloneVoiceParse() {
    if (!standalone || !account || !S.catalog) return;
    if (voiceParsing) return;
    if (isMutationInFlight()) {
      forgetAnnouncement('app:field:voice-text');
      voiceTextError = 'Aguarde o salvamento em andamento terminar para preencher.';
      syncVoiceUi();
      return;
    }
    var taEl = $('voice-textarea');
    var rawText = taEl ? taEl.value : (voiceTextMode ? voiceTextDraft : (voiceCtrl ? voiceCtrl.state().text : ''));
    if (voiceTextMode) voiceTextDraft = rawText;
    else if (voiceCtrl && voiceCtrl.state().status === 'transcribed') voiceCtrl.editText(rawText);

    var trimmed = String(rawText || '').trim();
    if (!trimmed) {
      forgetAnnouncement('app:field:voice-text');
      voiceTextError = 'Digite ou grave o que deseja preencher.';
      syncVoiceUi();
      return;
    }
    if (trimmed.length > 2000) {
      forgetAnnouncement('app:field:voice-text');
      voiceTextError = 'Texto muito longo (máximo de 2000 caracteres).';
      syncVoiceUi();
      return;
    }

    var myGen = sessionGen;
    var myOwner = account;
    var myView = S.view === 'food' ? 'food' : 'workout';
    var myDate = myView === 'workout' ? S.workout.date : S.food.date;
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    voiceParseAbort = controller;
    voiceParsing = true;
    voiceTextError = '';
    notifyUpdateGuard();
    syncVoiceUi();

    var headers = { 'Content-Type': 'application/json' };
    if (myOwner) headers['X-Shape-Account'] = myOwner;
    var payload = { text: trimmed, view: myView };
    if (myDate) payload.date = myDate;

    Promise.resolve().then(function () {
      if (!currentCatalogOwner(myOwner, myGen)) return null;
      return fetch('/api/voice/parse', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: headers,
        body: JSON.stringify(payload),
        signal: controller ? controller.signal : undefined,
      });
    }).then(function (res) {
      var readJson = (res && typeof res.json === 'function')
        ? Promise.resolve().then(function () { return res.json(); }).catch(function () { return null; })
        : Promise.resolve(null);
      return readJson.then(function (body) { return { res: res, body: body }; });
    }).then(function (out) {
      if (voiceParseAbort === controller) voiceParseAbort = null;
      if (!currentCatalogOwner(myOwner, myGen)) return;
      if (S.screen !== 'form') {
        if (voiceParsing) {
          voiceParsing = false;
          notifyUpdateGuard();
        }
        return;
      }
      if (controller && controller.signal && controller.signal.aborted) {
        if (voiceParsing) {
          voiceParsing = false;
          notifyUpdateGuard();
          syncVoiceUi();
        }
        return;
      }
      var res = out.res;
      var body = out.body;
      if (!res || !res.ok) {
        voiceParsing = false;
        notifyUpdateGuard();
        if (res && (res.status === 401 || (res.status === 409 && body && body.code === 'account_mismatch'))) {
          handleSessionError({ status: res.status, code: 'account' });
          return;
        }
        forgetAnnouncement('app:field:voice-text');
        voiceTextError = voiceParseErrorMessage(res ? res.status : 0, body);
        syncVoiceUi();
        setVoiceMascot(hasRichState('oops') ? 'oops' : 'alert', voiceTextError);
        return;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        voiceParsing = false;
        notifyUpdateGuard();
        forgetAnnouncement('app:field:voice-text');
        voiceTextError = 'Resposta inválida ao interpretar o texto. Tente novamente.';
        syncVoiceUi();
        setVoiceMascot(hasRichState('oops') ? 'oops' : 'alert', voiceTextError);
        return;
      }
      voiceParsing = false;
      notifyUpdateGuard();
      if (myView === 'food') applyVoiceFoodResult(body);
      else applyVoiceWorkoutResult(body);
    }, function (err) {
      if (voiceParseAbort === controller) voiceParseAbort = null;
      if (sessionGen !== myGen || account !== myOwner || S.screen !== 'form') {
        if (voiceParsing) {
          voiceParsing = false;
          notifyUpdateGuard();
        }
        return;
      }
      voiceParsing = false;
      notifyUpdateGuard();
      if ((err && err.name === 'AbortError') || (controller && controller.signal && controller.signal.aborted)) {
        syncVoiceUi();
        return;
      }
      forgetAnnouncement('app:field:voice-text');
      voiceTextError = 'Sem conexão para interpretar o texto. Tente novamente.';
      syncVoiceUi();
      setVoiceMascot(hasRichState('oops') ? 'oops' : 'alert', voiceTextError);
    });
  }

  function onMicClick() {
    wake();
    var avail = voiceContextAvailable();
    if (!avail.showButton) return;
    if (standalone && (avail.planB || !avail.canRecord)) {
      cancelReview();
      if (S.sheetOpen) closeSheet();
      openVoiceTextMode(avail.message || 'Microfone indisponível neste navegador. Descreva seu treino ou refeição por texto.');
      return;
    }
    if (avail.planB) {
      voicePreviewResult = null;
      voicePlanBOpen = false;
      voiceUiBlocked = {
        reason: avail.reason,
        message: avail.message || C.voiceError('no_supported_format').message,
      };
      cancelReview();
      if (S.sheetOpen) closeSheet();
      syncVoiceUi();
      return;
    }
    if (standalone && !voiceCtrl) initVoice();
    if (!voiceCtrl) return;
    voicePlanBOpen = false;
    voiceUiBlocked = null;
    voicePreviewResult = null;
    voiceTextMode = false;
    voiceTextError = '';
    voiceTextNotice = '';
    cancelReview();
    if (S.sheetOpen) closeSheet();
    voiceCtrl.start();
  }

  function renderVoicePanel() {
    ensureVoiceEls();
    var panel = els.voicePanel;
    if (!panel) return;

    if (standalone && voiceParsing) {
      panel.hidden = false;
      panel.replaceChildren(
        h('div', { class: 'voice-head' }, h('h2', { class: 'voice-title', text: 'Entendendo…' })),
        h('p', { class: 'voice-copy', role: 'status', text: 'Entendendo o que você disse...' }),
        h('div', { class: 'voice-actions' },
          h('button', { type: 'button', class: 'btn-text', text: 'Cancelar', onclick: abortStandaloneVoiceParse }))
      );
      return;
    }

    if (standalone && voiceTextMode) {
      panel.hidden = false;
      var taText = h('textarea', {
        id: 'voice-textarea',
        class: 'textarea' + (voiceTextError ? ' is-bad' : ''),
        rows: '3',
        maxlength: '2000',
        placeholder: S.view === 'food'
          ? 'Ex.: Almoço: 150g de arroz branco, 120g de frango grelhado e 500ml de água'
          : 'Ex.: Supino reto 2x10 com 60kg, aquecimento 1x12 com 30kg',
        'aria-label': 'Descreva seu treino ou refeição',
        value: voiceTextDraft,
        oninput: function () {
          voiceTextDraft = taText.value;
          if (voiceTextError) {
            voiceTextError = '';
            var errNode = $('voice-text-error');
            if (errNode) { errNode.textContent = ''; errNode.hidden = true; }
            taText.classList.remove('is-bad');
          }
        },
      });
      announce(voiceTextError, 'app:field:voice-text');
      var textErrEl = h('p', { id: 'voice-text-error', class: 'field-error', text: voiceTextError || '' });
      textErrEl.hidden = !voiceTextError;
      var textActions = [];
      if (hasRealVoiceMedia() && voiceCtrl) {
        textActions.push(h('button', {
          type: 'button',
          class: 'btn-soft',
          text: 'Gravar áudio',
          onclick: function () {
            voiceTextMode = false;
            voiceTextError = '';
            voiceTextNotice = '';
            voiceCtrl.start();
          },
        }));
      }
      textActions.push(h('button', { type: 'button', class: 'btn-text', text: 'Fechar', onclick: cancelStandaloneVoice }));
      var textNodes = [
        h('div', { class: 'voice-head' }, h('h2', { class: 'voice-title', text: 'Descreva seu treino ou refeição' })),
      ];
      if (voiceTextNotice) {
        textNodes.push(h('p', { class: 'voice-copy', text: voiceTextNotice }));
      }
      textNodes.push(taText, textErrEl, h('div', { class: 'voice-actions' }, textActions));
      panel.replaceChildren.apply(panel, textNodes);
      return;
    }

    if (voicePlanBOpen) {
      panel.hidden = false;
      panel.replaceChildren(
        h('div', { class: 'voice-head' }, h('h2', { class: 'voice-title', text: 'Gravar no chat' })),
        h('p', { class: 'voice-copy', text: 'Feche e segure o 🎤 na conversa: eu transcrevo e confirmo com você.' }),
        h('div', { class: 'voice-actions' },
          h('button', { type: 'button', class: 'btn-primary', text: 'Fechar app', onclick: closeMiniApp }),
          h('button', { type: 'button', class: 'btn-text', text: 'Voltar', onclick: closePlanB }))
      );
      return;
    }

    if (voiceUiBlocked) {
      panel.hidden = false;
      panel.replaceChildren(
        h('div', { class: 'voice-head' }, h('h2', { class: 'voice-title', text: 'Voz indisponível aqui' })),
        h('p', { class: 'voice-copy', text: voiceUiBlocked.message }),
        h('div', { class: 'voice-actions' },
          h('button', { type: 'button', class: 'btn-soft', text: 'Gravar no chat', onclick: openPlanB }),
          h('button', { type: 'button', class: 'btn-text', text: 'Fechar', onclick: closePlanB }))
      );
      return;
    }

    if (voicePreviewResult) {
      var pretty = JSON.stringify(voicePreviewResult.payload, null, 2);
      panel.hidden = false;
      panel.replaceChildren(
        h('div', { class: 'voice-head' }, h('h2', { class: 'voice-title', text: 'JSON que iria para o bot' })),
        h('p', { class: 'voice-copy', text: 'Modo prévia: texto confirmado localmente (nada foi enviado ao bot).' }),
        h('pre', { class: 'json', id: 'voice-json-out', text: pretty }),
        h('div', { class: 'voice-actions' },
          h('button', { type: 'button', class: 'btn-soft', text: 'Gravar outro', onclick: function () { voicePreviewResult = null; syncVoiceUi(); if (voiceCtrl) voiceCtrl.start(); } }),
          h('button', { type: 'button', class: 'btn-text', text: 'Fechar', onclick: closePlanB }))
      );
      return;
    }

    var st = voiceCtrl ? voiceCtrl.state() : C.initialVoiceState();
    if (st.status === 'idle') {
      panel.hidden = true;
      panel.replaceChildren();
      return;
    }

    panel.hidden = false;
    if (st.status === 'consent') {
      var consentActions = [
        h('button', { type: 'button', class: 'btn-primary', text: 'Entendi', onclick: function () { voiceCtrl.acceptConsent(); } }),
        h('button', { type: 'button', class: 'btn-text', text: 'Agora não', onclick: function () { voiceCtrl.declineConsent(); } }),
      ];
      if (standalone) {
        consentActions.push(h('button', {
          type: 'button',
          class: 'btn-text',
          text: 'Prefere digitar?',
          onclick: function () { openVoiceTextMode(); },
        }));
      }
      panel.replaceChildren(
        h('div', { class: 'voice-head' }, h('h2', { class: 'voice-title', text: 'Antes de gravar' })),
        h('p', { class: 'voice-copy', text: 'Seu áudio vai para transcrição automática (Google Gemini) e é apagado em seguida. Você confere o texto antes de eu registrar.' }),
        h('div', { class: 'voice-actions' }, consentActions)
      );
      return;
    }

    if (st.status === 'asking_permission') {
      panel.replaceChildren(
        h('div', { class: 'voice-head' }, h('h2', { class: 'voice-title', text: 'Permita o microfone…' })),
        h('p', { class: 'voice-copy', text: 'Autorize o acesso ao microfone para começar a gravar.' }),
        h('div', { class: 'voice-actions' },
          h('button', { type: 'button', class: 'btn-text', text: 'Cancelar', onclick: function () { voiceCtrl.cancel(); } }))
      );
      return;
    }

    if (st.status === 'listening') {
      var elapsed = voiceStartedAt ? (Date.now() - voiceStartedAt) : 0;
      panel.replaceChildren(
        h('div', { class: 'voice-head' },
          h('h2', { class: 'voice-title', text: 'Ouvindo…' }),
          h('span', { class: 'voice-timer', id: 'voice-timer', text: formatVoiceDuration(elapsed) + ' / ' + formatVoiceDuration(C.VOICE_LIMITS.MAX_SECONDS * 1000) })),
        h('p', { class: 'voice-copy', text: 'Fale seu treino ou refeição. Limite de 1min30.' }),
        h('div', { class: 'voice-actions' },
          h('button', { type: 'button', class: 'btn-primary', text: 'Parar', onclick: function () { voiceCtrl.stop(); } }),
          h('button', { type: 'button', class: 'btn-text', text: 'Cancelar', onclick: function () { voiceCtrl.cancel(); } }))
      );
      return;
    }

    if (st.status === 'sending') {
      panel.replaceChildren(
        h('div', { class: 'voice-head' }, h('h2', { class: 'voice-title', text: 'Entendendo…' })),
        h('p', { class: 'voice-copy', text: 'Transcrevendo seu áudio.' }),
        h('div', { class: 'voice-actions' },
          h('button', { type: 'button', class: 'btn-text', text: 'Cancelar', onclick: function () { voiceCtrl.cancel(); } }))
      );
      return;
    }

    if (st.status === 'transcribed') {
      var shownErr = standalone ? (voiceTextError || st.textError) : st.textError;
      var ta = h('textarea', {
        id: 'voice-textarea',
        class: 'textarea' + (shownErr ? ' is-bad' : ''),
        rows: '3',
        'aria-label': 'Texto transcrito',
        value: st.text || '',
        oninput: function () {
          voiceTextError = '';
          voiceCtrl.editText(ta.value);
        },
      });
      announce(shownErr, 'app:field:voice-text');
      var errEl = h('p', { id: 'voice-text-error', class: 'field-error', text: shownErr || '' });
      errEl.hidden = !shownErr;
      panel.replaceChildren(
        h('div', { class: 'voice-head' }, h('h2', { class: 'voice-title', text: 'Entendi:' })),
        ta,
        errEl,
        h('div', { class: 'voice-actions' },
          h('button', { type: 'button', class: 'btn-soft', text: 'Regravar', onclick: function () { voiceTextError = ''; voiceCtrl.rerecord(); } }),
          h('button', { type: 'button', class: 'btn-text', text: 'Cancelar', onclick: function () { voiceTextError = ''; voiceCtrl.cancel(); } }))
      );
      return;
    }

    if (st.status === 'error') {
      var err = st.error || C.voiceError('unknown');
      var hasPlanBBtn = false;
      var buttons = (err.buttons || []).map(function (btn) {
        if (btn.id === 'plan_b') hasPlanBBtn = true;
        var label = (standalone && btn.id === 'plan_b') ? 'Digitar texto' : btn.label;
        return h('button', {
          type: 'button',
          class: btn.id === 'plan_b' ? 'btn-soft' : 'btn-primary',
          text: label,
          onclick: function () {
            if (btn.id !== 'plan_b') forgetAnnouncement('app:voiceError'); // a repeat failure is read again
            if (btn.id === 'retry') voiceCtrl.retry();
            else if (btn.id === 'retry_permission') voiceCtrl.retryPermission();
            else if (btn.id === 'rerecord') voiceCtrl.rerecord();
            else if (btn.id === 'plan_b') {
              if (standalone) openVoiceTextMode();
              else voiceCtrl.planB();
            }
          },
        });
      });
      if (standalone && !hasPlanBBtn) {
        buttons.push(h('button', {
          type: 'button',
          class: 'btn-text',
          text: 'Prefere digitar?',
          onclick: function () { openVoiceTextMode(); },
        }));
      }
      buttons.push(h('button', { type: 'button', class: 'btn-text', text: 'Cancelar', onclick: function () { voiceCtrl.cancel(); } }));
      panel.replaceChildren(
        h('div', { class: 'voice-head' }, h('h2', { class: 'voice-title', text: 'Não deu para gravar' })),
        voiceErrorEl(err.message),
        h('div', { class: 'voice-actions' }, buttons)
      );
    }
  }

  function syncVoiceUi(prevState) {
    var st = voiceCtrl ? voiceCtrl.state() : C.initialVoiceState();
    if (st.status === 'listening') {
      if (!prevState || prevState.status !== 'listening') startVoiceTimer();
    } else {
      clearVoiceTimer();
    }

    var active = isVoiceActive();
    if (active) stopRest(true);
    else if (standalone && S.workout.rollover) setTimeout(refreshWorkoutDay, 0);
    setFormLocked(active);
    if (active) perch(null);
    if (els.dockPrimary && !(standalone && voiceParsing)) {
      els.dockPrimary.removeAttribute('aria-busy');
    }

    if (standalone && voiceParsing) {
      setVoiceMascot('thinking', 'Entendendo o que você disse...');
      setMain('Entendendo…', null);
      setMainActive(false, null);
      if (els.dockPrimary) els.dockPrimary.setAttribute('aria-busy', 'true');
      setSecondary('Cancelar', abortStandaloneVoiceParse);
    } else if (standalone && voiceTextMode) {
      if (voiceTextError) {
        setVoiceMascot(hasRichState('oops') ? 'oops' : 'alert', voiceTextError);
      } else {
        clearVoiceMascot();
        say('idle', 'Descreva seu treino ou refeição para preencher o formulário.');
      }
      setMain('Preencher', submitStandaloneVoiceParse);
      setSecondary('Cancelar', cancelStandaloneVoice);
    } else if (voicePlanBOpen) {
      clearVoiceMascot();
      say('idle', 'Você pode mandar áudio direto no chat.');
      setMain('Fechar app', closeMiniApp);
      setSecondary('Voltar', closePlanB);
    } else if (voiceUiBlocked) {
      setVoiceMascot(hasRichState('oops') ? 'oops' : 'alert', voiceUiBlocked.message);
      hideMain();
      setSecondary(null);
    } else if (voicePreviewResult) {
      clearVoiceMascot();
      hideMain();
      setSecondary(null);
    } else if (st.status === 'idle') {
      clearVoiceMascot(true);
      if (S.catalog && S.screen === 'form') {
        updateMainForForm();
        updateMood();
      }
    } else {
      if (st.mascot === 'listening') {
        setVoiceMascot('listening', st.status === 'asking_permission' ? 'Permita o microfone.' : 'Estou ouvindo. Fale perto do microfone.');
      } else if (st.mascot === 'thinking') {
        setVoiceMascot('thinking', 'Entendendo o áudio');
      } else if (st.mascot === 'alert') {
        setVoiceMascot(hasRichState('oops') ? 'oops' : 'alert', st.error ? st.error.message : 'Não consegui gravar.');
      } else if (st.status === 'consent') {
        clearVoiceMascot();
        say('idle', 'Antes de gravar, confira o aviso de privacidade.');
      } else if (st.status === 'transcribed' || st.status === 'confirming') {
        var shownTranscribedErr = standalone ? (voiceTextError || st.textError) : st.textError;
        var currentMascot = Avatar && Avatar.mood ? Avatar.mood() : (els.shape && els.shape.getAttribute('data-state'));
        var unchangedTranscribed = !!(prevState && prevState.status === st.status && !prevState.textError && !shownTranscribedErr);
        if (shownTranscribedErr) {
          clearVoiceMascot();
          say('alert', shownTranscribedErr);
        } else if (hasRichState('understood')) {
          if (!(unchangedTranscribed && currentMascot === 'understood')) {
            setVoiceMascot('understood', standalone ? 'Confira o texto antes de preencher.' : 'Confira o texto antes de enviar.');
          }
        } else if (!(unchangedTranscribed && currentMascot === 'happy')) {
          clearVoiceMascot();
          say('happy', standalone ? 'Confira o texto antes de preencher.' : 'Confira o texto antes de enviar.');
        }
      }

      if (st.status === 'transcribed' || st.status === 'confirming') {
        if (standalone) {
          setMain('Preencher', submitStandaloneVoiceParse);
          setSecondary('Cancelar', cancelStandaloneVoice);
        } else {
          setMain('Enviar', function () { voiceCtrl.send(); });
          setSecondary('Cancelar', function () { voiceCtrl.cancel(); });
        }
      } else {
        hideMain();
        setSecondary(null);
      }
    }

    if (prevState && prevState.status === 'transcribed' && st.status === 'transcribed' &&
        !voicePlanBOpen && !voiceUiBlocked && !voicePreviewResult && !(standalone && (voiceParsing || voiceTextMode))) {
      var ta = $('voice-textarea');
      var errEl = $('voice-text-error');
      var activeErr = standalone ? (voiceTextError || st.textError) : st.textError;
      if (ta && errEl) {
        ta.classList.toggle('is-bad', !!activeErr);
        errEl.textContent = activeErr || '';
        errEl.hidden = !activeErr;
        syncVoiceDock();
        return;
      }
    }

    renderVoicePanel();
    syncVoiceDock();
  }

  function initVoice() {
    ensureVoiceEls();
    if (!V || !S.catalog) return;

    if (standalone) {
      if (voiceCtrl) {
        try { voiceCtrl.cancel(); } catch (e) { /* ignore */ }
      }
      if (!account || !hasFeature('voice')) {
        voiceCtrl = null;
        voiceSessionResult = null;
        syncVoiceDock();
        return;
      }
      var saFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
      var voiceOwner = account, voiceGeneration = sessionGen;
      voiceSessionResult = { ok: true, status: 'ready', session: null, showButton: true, canRecord: hasRealVoiceMedia() };
      voiceCtrl = V.createVoiceController({
        standalone: true,
        uploadUrl: '/api/voice/transcribe',
        storage: storage,
        fetch: saFetch,
        getAccount: function () { return account; },
        onState: function (next, prev) { syncVoiceUi(prev); },
        onPlanB: function () { openVoiceTextMode(); },
        onStream: mmOnStream,
        onAuthExpired: function (info) {
          if (!currentCatalogOwner(voiceOwner, voiceGeneration)) return;
          handleSessionError({ status: info && info.code === 'account_mismatch' ? 409 : 401, code: 'account' });
        },
      });
      syncVoiceDock();
      return;
    }

    if (!inTelegram) {
      if (!VS) {
        voiceCtrl = null;
        voiceSessionResult = null;
        syncVoiceDock();
        return;
      }
      var previewFetch = VS.createFetch(function () { return S.view; });
      var useReal = hasRealVoiceMedia();
      var fallbackMedia = useReal ? null : VS.createMedia();
      var previewSession = {
        vu: VS.vu,
        ref: 'preview',
        session: 's1.preview-stub',
        expires_at: Math.floor(Date.now() / 1000) + 43200,
      };
      voiceSessionResult = { ok: true, status: 'ready', session: previewSession, showButton: true, canRecord: true };
      var ctrlOpts = {
        storage: storage,
        fetch: previewFetch,
        session: previewSession,
        onState: function (next, prev) { syncVoiceUi(prev); },
        onSendData: sendVoicePayload,
        onPlanB: openPlanB,
        onStream: mmOnStream,
      };
      if (!useReal) {
        ctrlOpts.getUserMedia = fallbackMedia.getUserMedia;
        ctrlOpts.MediaRecorder = fallbackMedia.MediaRecorder;
      }
      voiceCtrl = V.createVoiceController(ctrlOpts);
      syncVoiceDock();
      return;
    }

    if (!S.catalog.vu) {
      voiceCtrl = null;
      voiceSessionResult = null;
      syncVoiceDock();
      return;
    }

    var tgFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
    voiceCtrl = V.createVoiceController({
      storage: storage,
      fetch: tgFetch,
      getSession: function () { return voiceSessionResult && voiceSessionResult.ok ? voiceSessionResult.session : null; },
      onState: function (next, prev) { syncVoiceUi(prev); },
      onSendData: sendVoicePayload,
      onPlanB: openPlanB,
      onStream: mmOnStream,
      onDeleteSession: function () {
        voiceSessionResult = {
          ok: false,
          status: 'disabled',
          session: null,
          reason: 'auth_expired',
          message: C.voiceError('auth_expired').message,
          showButton: true,
          canRecord: false,
        };
        syncVoiceDock();
      },
    });
    syncVoiceDock();

    V.resolveSession({
      vu: S.catalog.vu,
      vc: S.catalog.vc,
      vx: S.catalog.vx,
      initData: tg && typeof tg.initData === 'string' ? tg.initData : '',
    }, {
      storage: storage,
      fetch: tgFetch,
    }).then(function (res) {
      voiceSessionResult = res;
      if (voiceCtrl && res && res.ok && res.session) voiceCtrl.setSession(res.session);
      syncVoiceDock();
    });
  }

  /* standalone pilot ------------------------------------------------------------------------ */

  var sessionKey = 'shape-standalone:session:v1';
  var startupSessionChange = 0;
  // Local generation only, never a credential. Legacy snapshots have no loginId.
  var activeLoginId;
  var missingInitialSnapshot = false;
  function sameSessionOwner(a, b) {
    return (a && a.account) === (b && b.account) && (a && a.loginId) === (b && b.loginId) &&
      !!(a && a.locked) === !!(b && b.locked);
  }
  function ownsSnapshot(snapshot) {
    return snapshot && !snapshot.locked && snapshot.account === account && snapshot.loginId === activeLoginId;
  }
  function ownsActiveStorage(shared) {
    return ownsSnapshot(shared) || (!shared && missingInitialSnapshot);
  }
  function persistRefreshedCatalog(snapshot) {
    if (activeLoginId) snapshot.loginId = activeLoginId;
    if (localWrite(sessionKey, snapshot)) missingInitialSnapshot = false;
  }
  var lastUserKey = 'shape.lastUser';
  var standaloneCapabilities = null;
  function usesAccountHistory() {
    return !!(standaloneCapabilities && standaloneCapabilities.authMode === 'multi');
  }
  var capabilitiesPromise = null;
  var DEFAULT_CAPABILITIES = {
    authMode: 'single',
    features: {
      plan: false,
      progress: false,
      checkins: false,
      customFoods: false,
      planTemplates: false,
      leagues: false,
      aiConnect: false,
      signup: false,
      changePassword: false,
      voice: false,
      photoMeal: false,
      progressPhotos: false,
      leagueFeed: false,
      leagueChallenges: false,
    },
  };
  var pendingInviteCode = '';
  var account = '';
  var sessionGen = 0;
  var pending = null;
  var lastSaved = null;
  // Keep the receipt keys for this tab, never a second copy of the workout.
  var savedWorkouts = new Map();
  var receiptKey = 'shape-standalone:receipts:v1';
  function rememberReceipts() {
    try {
      var rows = [];
      savedWorkouts.forEach(function (ids, key) {
        if (S.dates.some(function (d) { return key.indexOf(d.key + '|') === 0; })) {
          rows.push([key, Array.from(ids)]);
        }
      });
      if (rows.length) window.sessionStorage.setItem(receiptKey, JSON.stringify({ owner: account, rows: rows }));
      else window.sessionStorage.removeItem(receiptKey);
    } catch (e) { /* private mode: in-memory receipts still work */ }
  }
  function restoreReceipts(catalog) {
    var receipt;
    try { receipt = JSON.parse(window.sessionStorage.getItem(receiptKey)); } catch (e) { return; }
    if (!receipt || receipt.owner !== account || !Array.isArray(receipt.rows)) return;
    var allowed = new Set();
    C.dateOptions(catalog.tz).forEach(function (d) {
      catalog.sessions.forEach(function (s) { allowed.add(formKey(d.key, s)); });
    });
    receipt.rows.forEach(function (r) {
      if (!Array.isArray(r) || !allowed.has(r[0]) || !Array.isArray(r[1])) return;
      var ids = new Set(r[1].filter(C.isSubmissionId));
      if (ids.size) savedWorkouts.set(r[0], ids);
    });
  }
  function resendNote() {
    if (!standaloneCapabilities || standaloneCapabilities === DEFAULT_CAPABILITIES) {
      return 'Conforme o tipo de conta, o novo envio substitui os exercícios em comum ou cria outro registro.';
    }
    return usesAccountHistory() ? 'Salvar de novo cria outro registro no histórico.' :
      'O novo envio substitui os exercícios em comum na planilha e mantém os demais.';
  }
  var queueRetryTimer = null;
  var queueRetryDelay = 5000;
  var standaloneBusy = false;
  var standaloneOffline = false;
  var sessionControls;
  var nutritionCache = { owner: '', raw: null };
  var workoutRefresh = null;
  var nutritionLoad = null;
  var nutritionState = 'idle'; // 'idle' | 'loading' | 'ready' | 'error'
  var nutritionError = null;
  var nutritionReqSeq = 0;
  var nutritionGen = 0;
  var nutritionSubmitting = false;
  var nutritionStatusNotice = '';
  var EXERCISE_HISTORY_LIMIT = 5;

  /* standalone profile & onboarding (Ember) -------------------------------------------------- */

  var OBJECTIVE_PRESETS = [
    { value: 'deficit', label: 'Déficit', desc: 'Reduzir gordura preservando massa magra.' },
    { value: 'recomposicao', label: 'Recomposição', desc: 'Perder gordura e ganhar massa ao mesmo tempo.' },
    { value: 'manutencao', label: 'Manutenção', desc: 'Sustentar peso, força e rotina estável.' },
    { value: 'ganho_controlado', label: 'Ganho controlado', desc: 'Construir massa muscular com superávit leve.' },
    { value: 'performance', label: 'Performance', desc: 'Priorizar energia, cargas e rendimento nos treinos.' },
  ];
  var MEASURE_FIELDS = [
    ['waistCm', 'Cintura'],
    ['hipCm', 'Quadril'],
    ['chestCm', 'Peito'],
    ['armCm', 'Braço'],
    ['thighCm', 'Coxa'],
  ];
  var PROFILE_LIMITS = {
    WEIGHT_MIN: 25, WEIGHT_MAX: 300,
    HEIGHT_MIN: 100, HEIGHT_MAX: 250,
    MEASURE_MIN: 15, MEASURE_MAX: 250,
    ROUTINE_MIN: 0, ROUTINE_MAX: 14,
    KCAL_MIN: 500, KCAL_MAX: 10000,
    PROTEIN_MIN: 20, PROTEIN_MAX: 500,
    CARBS_MIN: 0, CARBS_MAX: 1500,
    FAT_MIN: 0, FAT_MAX: 500,
    WATER_MIN: 0.5, WATER_MAX: 15,
    NAME_MAX: 100,
  };

  var PROFILE_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
  var AUTO_ONBOARDING_WINDOW_MS = 15000;

  var profileReqSeq = 0;
  var profileState = 'idle'; // 'idle' | 'loading' | 'ready' | 'error'
  var profileSubmitting = false;
  var profileDraft = null;
  var profileDraftDirty = false;
  var profileSubmitId = '';
  var profileError = '';
  var profileErrors = {};
  var profileNotice = '';
  var PROFILE_LOAD_ERROR = 'Não foi possível carregar seu perfil agora. Tente novamente para evitar sobrescrever seus dados.';
  var onboardingStep = 1;
  var onboardingError = '';
  var onboardingErrors = {};
  var onboardingSuggested = false;
  var standaloneBootAt = 0;
  var userInteractedSinceBoot = false;

  function profileDraftKey(mode) {
    var suffix = mode === 'onboarding' ? 'onboarding' : 'profile';
    return 'shape-standalone:profile-draft:v1:' + encodeURIComponent(account) + ':' + suffix;
  }

  function profileDismissKey() {
    return 'shape-standalone:profile-dismiss:v1:' + encodeURIComponent(account);
  }

  function hasPendingDismissLocal() {
    if (!standalone || !account) return false;
    var saved = localRead(profileDismissKey());
    return !!(saved && saved.pending);
  }

  function setPendingDismissLocal() {
    if (!standalone || !account) return;
    localWrite(profileDismissKey(), { pending: true, at: nowMs() });
  }

  function clearPendingDismissLocal() {
    if (!standalone || !account) return;
    localWrite(profileDismissKey(), null);
  }

  function clearStandaloneProfile() {
    profileReqSeq++;
    profileState = 'idle';
    profileSubmitting = false;
    profileDraft = null;
    profileDraftDirty = false;
    profileSubmitId = '';
    profileError = '';
    profileErrors = {};
    profileNotice = '';
    onboardingStep = 1;
    onboardingError = '';
    onboardingErrors = {};
    onboardingSuggested = false;
    S.profile = null;
    notifyUpdateGuard();
  }

  function setProfileSubmitting(value) {
    profileSubmitting = !!value;
    notifyUpdateGuard();
  }

  function formatProfileNum(v) {
    if (v === null || v === undefined || v === '') return '';
    var n = Number(v);
    if (!Number.isFinite(n)) return '';
    return C.formatBR(Math.round(n * 100) / 100);
  }

  function emptyProfileDraft() {
    return {
      name: '',
      analysisType: '',
      objectiveName: '',
      weightKg: '',
      heightCm: '',
      waistCm: '',
      hipCm: '',
      chestCm: '',
      armCm: '',
      thighCm: '',
      strengthPerWeek: '',
      cardioPerWeek: '',
      kcal: '',
      protein: '',
      waterL: '',
      carbs: '',
      fat: '',
    };
  }

  function draftFromProfile(data) {
    var d = emptyProfileDraft();
    if (!data || typeof data !== 'object') return d;
    var p = data.profile || {};
    var m = p.measures || {};
    var o = data.objective || {};
    var r = data.routine || {};
    var g = data.goals || {};
    d.name = typeof p.name === 'string' ? p.name : '';
    d.analysisType = typeof o.analysisType === 'string' ? o.analysisType : '';
    d.objectiveName = typeof o.name === 'string' ? o.name : (typeof o.label === 'string' ? o.label : '');
    d.weightKg = formatProfileNum(p.weightKg !== null && p.weightKg !== undefined ? p.weightKg : p.startWeightKg);
    d.heightCm = formatProfileNum(p.heightCm);
    MEASURE_FIELDS.forEach(function (pair) {
      d[pair[0]] = formatProfileNum(m[pair[0]]);
    });
    d.strengthPerWeek = formatProfileNum(r.strengthPerWeek);
    d.cardioPerWeek = formatProfileNum(r.cardioPerWeek);
    d.kcal = formatProfileNum(g.kcal);
    d.protein = formatProfileNum(g.protein);
    d.waterL = formatProfileNum(g.waterL);
    d.carbs = formatProfileNum(g.carbs);
    d.fat = formatProfileNum(g.fat);
    return d;
  }

  function profileBaseSignature(data) {
    if (!data || typeof data !== 'object') return '';
    var base = draftFromProfile(data);
    return JSON.stringify([
      base.name, base.analysisType, base.objectiveName,
      base.weightKg, base.heightCm,
      base.waistCm, base.hipCm, base.chestCm, base.armCm, base.thighCm,
      base.strengthPerWeek, base.cardioPerWeek,
      base.kcal, base.protein, base.waterL, base.carbs, base.fat,
    ]);
  }

  function saveProfileDraftLocal(mode, step) {
    if (!standalone || !account || !profileDraft) return;
    localWrite(profileDraftKey(mode), {
      draft: profileDraft,
      submitId: profileSubmitId || '',
      step: step || onboardingStep,
      updatedAt: nowMs(),
      baseSignature: profileBaseSignature(S.profile),
    });
  }

  function readProfileDraftLocal(mode) {
    if (!standalone || !account) return null;
    var key = profileDraftKey(mode);
    var saved = localRead(key);
    if (!saved || typeof saved !== 'object' || !saved.draft || typeof saved.draft !== 'object') return null;
    if (typeof saved.updatedAt !== 'number' || !Number.isFinite(saved.updatedAt) || (nowMs() - saved.updatedAt) > PROFILE_DRAFT_TTL_MS) {
      localWrite(key, null);
      return null;
    }
    if (S.profile && typeof saved.baseSignature === 'string') {
      var curSig = profileBaseSignature(S.profile);
      if (saved.baseSignature !== curSig) {
        localWrite(key, null);
        return null;
      }
    }
    return saved;
  }

  function clearProfileDraftLocal(mode) {
    if (!standalone || !account) return;
    if (mode === 'onboarding' || mode === 'profile') {
      localWrite(profileDraftKey(mode), null);
    } else {
      localWrite(profileDraftKey('onboarding'), null);
      localWrite(profileDraftKey('profile'), null);
      localWrite('shape-standalone:profile-draft:v1:' + encodeURIComponent(account), null);
    }
  }

  function markProfileDraftDirty() {
    profileDraftDirty = true;
    profileSubmitId = '';
    profileNotice = '';
    if (profileError) profileError = '';
    if (onboardingError) onboardingError = '';
  }

  function syncCatalogGoalFromProfile() {
    if (!S.catalog || !S.profile || !S.profile.goals) return;
    var g = S.profile.goals;
    var prev = S.catalog.goal || {};
    var next = {
      kcal: typeof g.kcal === 'number' && isFinite(g.kcal) && g.kcal > 0 ? g.kcal : (prev.kcal !== undefined ? prev.kcal : null),
      protein: typeof g.protein === 'number' && isFinite(g.protein) && g.protein > 0 ? g.protein : (prev.protein !== undefined ? prev.protein : null),
      carbs: typeof g.carbs === 'number' && isFinite(g.carbs) && g.carbs >= 0 ? g.carbs : (g.carbs === null ? null : (prev.carbs !== undefined ? prev.carbs : null)),
      fat: typeof g.fat === 'number' && isFinite(g.fat) && g.fat >= 0 ? g.fat : (g.fat === null ? null : (prev.fat !== undefined ? prev.fat : null)),
      water: typeof g.waterL === 'number' && isFinite(g.waterL) && g.waterL > 0 ? g.waterL : (prev.water !== undefined ? prev.water : null),
      waterL: typeof g.waterL === 'number' && isFinite(g.waterL) && g.waterL > 0 ? g.waterL : (prev.waterL !== undefined ? prev.waterL : (prev.water !== undefined ? prev.water : null)),
    };
    if (next.kcal !== null || next.protein !== null || next.carbs !== null || next.fat !== null || next.water !== null || next.waterL !== null) {
      S.catalog.goal = next;
    }
  }

  function objectivePresetFor(analysisType) {
    for (var i = 0; i < OBJECTIVE_PRESETS.length; i++) {
      if (OBJECTIVE_PRESETS[i].value === analysisType) return OBJECTIVE_PRESETS[i];
    }
    return null;
  }

  function objectiveOptionsFor(draft) {
    var list = OBJECTIVE_PRESETS.slice();
    var current = draft && draft.analysisType ? String(draft.analysisType).trim() : '';
    if (current && !objectivePresetFor(current)) {
      var fromServer = S.profile && S.profile.objective && S.profile.objective.analysisType === current ? S.profile.objective : null;
      var customLabel = (fromServer && (fromServer.label || fromServer.name)) || (draft && draft.objectiveName) || capFirst(current.replace(/_/g, ' '));
      list.unshift({
        value: current,
        label: customLabel,
        desc: 'Objetivo atual do seu perfil.',
        custom: true,
      });
    }
    return list;
  }

  function suggestGoalsFromDraft(draft) {
    var weight = C.parseDecimal(draft && draft.weightKg);
    if (weight === null || !Number.isFinite(weight) || weight < PROFILE_LIMITS.WEIGHT_MIN || weight > PROFILE_LIMITS.WEIGHT_MAX) {
      weight = 70;
    }
    var type = draft && draft.analysisType ? draft.analysisType : '';
    var factors = {
      deficit: 25,
      recomposicao: 29,
      manutencao: 31,
      ganho_controlado: 35,
      performance: 36,
    };
    var factor = factors[type] || 30;
    var kcal = Math.max(PROFILE_LIMITS.KCAL_MIN, Math.min(PROFILE_LIMITS.KCAL_MAX, Math.round((weight * factor) / 50) * 50));
    var protein = Math.max(PROFILE_LIMITS.PROTEIN_MIN, Math.min(PROFILE_LIMITS.PROTEIN_MAX, Math.round(weight * 2)));
    var waterL = Math.round(Math.max(1.5, Math.min(6, weight * 0.035)) * 10) / 10;
    return { kcal: kcal, protein: protein, waterL: waterL };
  }

  function applyGoalSuggestionsIfEmpty(draft, force) {
    if (!draft) return false;
    var emptyAll = isBlank(draft.kcal) && isBlank(draft.protein) && isBlank(draft.waterL);
    if (!force && !emptyAll) return false;
    var sug = suggestGoalsFromDraft(draft);
    if (force || isBlank(draft.kcal)) draft.kcal = formatProfileNum(sug.kcal);
    if (force || isBlank(draft.protein)) draft.protein = formatProfileNum(sug.protein);
    if (force || isBlank(draft.waterL)) draft.waterL = formatProfileNum(sug.waterL);
    return true;
  }

  function checkProfileNum(errors, raw, key, label, opts) {
    if (isBlank(raw)) {
      if (opts.required) errors[key] = 'Informe ' + label + '.';
      return undefined;
    }
    var v = C.parseDecimal(raw);
    if (v === null || !Number.isFinite(v)) {
      errors[key] = 'Use um número válido para ' + label + '.';
      return undefined;
    }
    if (opts.integer && !Number.isInteger(v)) {
      errors[key] = 'Use um número inteiro para ' + label + '.';
      return undefined;
    }
    if (v < opts.min || v > opts.max) {
      errors[key] = capFirst(label) + ' deve ficar entre ' + C.formatBR(opts.min) + ' e ' + C.formatBR(opts.max) + (opts.unit ? ' ' + opts.unit : '') + '.';
      return undefined;
    }
    return Math.round(v * 100) / 100;
  }

  function validateOnboardingStep(draft, step) {
    var errors = {};
    if (step === 1) {
      if (isBlank(draft.analysisType)) {
        errors.analysisType = 'Escolha um objetivo para continuar.';
      }
      return { ok: Object.keys(errors).length === 0, errors: errors };
    }
    if (step === 2) {
      checkProfileNum(errors, draft.weightKg, 'weightKg', 'seu peso atual', { required: true, min: PROFILE_LIMITS.WEIGHT_MIN, max: PROFILE_LIMITS.WEIGHT_MAX, unit: 'kg' });
      checkProfileNum(errors, draft.heightCm, 'heightCm', 'sua altura', { required: true, min: PROFILE_LIMITS.HEIGHT_MIN, max: PROFILE_LIMITS.HEIGHT_MAX, unit: 'cm' });
      MEASURE_FIELDS.forEach(function (pair) {
        checkProfileNum(errors, draft[pair[0]], pair[0], pair[1].toLowerCase(), { required: false, min: PROFILE_LIMITS.MEASURE_MIN, max: PROFILE_LIMITS.MEASURE_MAX, unit: 'cm' });
      });
      return { ok: Object.keys(errors).length === 0, errors: errors };
    }
    if (step === 3) {
      checkProfileNum(errors, draft.strengthPerWeek, 'strengthPerWeek', 'musculação por semana', { required: true, integer: true, min: PROFILE_LIMITS.ROUTINE_MIN, max: PROFILE_LIMITS.ROUTINE_MAX });
      checkProfileNum(errors, draft.cardioPerWeek, 'cardioPerWeek', 'cardio por semana', { required: true, integer: true, min: PROFILE_LIMITS.ROUTINE_MIN, max: PROFILE_LIMITS.ROUTINE_MAX });
      return { ok: Object.keys(errors).length === 0, errors: errors };
    }
    checkProfileNum(errors, draft.kcal, 'kcal', 'calorias por dia', { required: true, min: PROFILE_LIMITS.KCAL_MIN, max: PROFILE_LIMITS.KCAL_MAX, unit: 'kcal' });
    checkProfileNum(errors, draft.protein, 'protein', 'proteína por dia', { required: true, min: PROFILE_LIMITS.PROTEIN_MIN, max: PROFILE_LIMITS.PROTEIN_MAX, unit: 'g' });
    checkProfileNum(errors, draft.waterL, 'waterL', 'água por dia', { required: true, min: PROFILE_LIMITS.WATER_MIN, max: PROFILE_LIMITS.WATER_MAX, unit: 'L' });
    checkProfileNum(errors, draft.carbs, 'carbs', 'carboidratos', { required: false, min: PROFILE_LIMITS.CARBS_MIN, max: PROFILE_LIMITS.CARBS_MAX, unit: 'g' });
    checkProfileNum(errors, draft.fat, 'fat', 'gorduras', { required: false, min: PROFILE_LIMITS.FAT_MIN, max: PROFILE_LIMITS.FAT_MAX, unit: 'g' });
    return { ok: Object.keys(errors).length === 0, errors: errors };
  }

  function buildProfilePayload(draft, isOnboarding) {
    var errors = {};
    var name = typeof draft.name === 'string' ? draft.name.trim() : '';
    if (name.length > PROFILE_LIMITS.NAME_MAX) {
      errors.name = 'Nome muito longo (máximo ' + PROFILE_LIMITS.NAME_MAX + ' caracteres).';
    } else if (name && C.formulaProblem(name)) {
      errors.name = 'O nome ' + C.formulaProblem(name) + '.';
    }
    if (isBlank(draft.analysisType)) {
      errors.analysisType = 'Escolha um objetivo.';
    }
    var weightKg = checkProfileNum(errors, draft.weightKg, 'weightKg', 'seu peso atual', { required: true, min: PROFILE_LIMITS.WEIGHT_MIN, max: PROFILE_LIMITS.WEIGHT_MAX, unit: 'kg' });
    var heightCm = checkProfileNum(errors, draft.heightCm, 'heightCm', 'sua altura', { required: true, min: PROFILE_LIMITS.HEIGHT_MIN, max: PROFILE_LIMITS.HEIGHT_MAX, unit: 'cm' });
    var measures = {};
    var hasMeasure = false;
    MEASURE_FIELDS.forEach(function (pair) {
      var val = checkProfileNum(errors, draft[pair[0]], pair[0], pair[1].toLowerCase(), { required: false, min: PROFILE_LIMITS.MEASURE_MIN, max: PROFILE_LIMITS.MEASURE_MAX, unit: 'cm' });
      if (val !== undefined) {
        measures[pair[0]] = val;
        hasMeasure = true;
      }
    });
    var strengthPerWeek = checkProfileNum(errors, draft.strengthPerWeek, 'strengthPerWeek', 'musculação por semana', { required: true, integer: true, min: PROFILE_LIMITS.ROUTINE_MIN, max: PROFILE_LIMITS.ROUTINE_MAX });
    var cardioPerWeek = checkProfileNum(errors, draft.cardioPerWeek, 'cardioPerWeek', 'cardio por semana', { required: true, integer: true, min: PROFILE_LIMITS.ROUTINE_MIN, max: PROFILE_LIMITS.ROUTINE_MAX });
    var kcal = checkProfileNum(errors, draft.kcal, 'kcal', 'calorias por dia', { required: true, min: PROFILE_LIMITS.KCAL_MIN, max: PROFILE_LIMITS.KCAL_MAX, unit: 'kcal' });
    var protein = checkProfileNum(errors, draft.protein, 'protein', 'proteína por dia', { required: true, min: PROFILE_LIMITS.PROTEIN_MIN, max: PROFILE_LIMITS.PROTEIN_MAX, unit: 'g' });
    var waterL = checkProfileNum(errors, draft.waterL, 'waterL', 'água por dia', { required: true, min: PROFILE_LIMITS.WATER_MIN, max: PROFILE_LIMITS.WATER_MAX, unit: 'L' });
    var carbs = checkProfileNum(errors, draft.carbs, 'carbs', 'carboidratos', { required: false, min: PROFILE_LIMITS.CARBS_MIN, max: PROFILE_LIMITS.CARBS_MAX, unit: 'g' });
    var fat = checkProfileNum(errors, draft.fat, 'fat', 'gorduras', { required: false, min: PROFILE_LIMITS.FAT_MIN, max: PROFILE_LIMITS.FAT_MAX, unit: 'g' });

    if (Object.keys(errors).length) {
      return { ok: false, errors: errors, payload: null };
    }

    var analysisType = String(draft.analysisType).trim();
    var preset = objectivePresetFor(analysisType);
    var prevObj = S.profile && S.profile.objective ? S.profile.objective : null;
    var objName = preset ? preset.label
      : (prevObj && prevObj.analysisType === analysisType && prevObj.name) ? prevObj.name
      : (draft.objectiveName ? String(draft.objectiveName).trim() : '');

    var profileObj = { heightCm: heightCm, weightKg: weightKg };
    if (name) profileObj.name = name;
    if (hasMeasure) profileObj.measures = measures;

    var objectiveObj = { analysisType: analysisType };
    if (objName) objectiveObj.name = objName;

    var goalsObj = { kcal: kcal, protein: protein, waterL: waterL };
    var prevGoals = S.profile && S.profile.goals ? S.profile.goals : null;
    if (carbs !== undefined) {
      goalsObj.carbs = carbs;
    } else if (!isOnboarding && prevGoals && prevGoals.carbs !== null && prevGoals.carbs !== undefined) {
      goalsObj.carbs = null;
    }
    if (fat !== undefined) {
      goalsObj.fat = fat;
    } else if (!isOnboarding && prevGoals && prevGoals.fat !== null && prevGoals.fat !== undefined) {
      goalsObj.fat = null;
    }

    return {
      ok: true,
      errors: {},
      payload: {
        completeOnboarding: !!isOnboarding,
        profile: profileObj,
        objective: objectiveObj,
        routine: { strengthPerWeek: strengthPerWeek, cardioPerWeek: cardioPerWeek },
        goals: goalsObj,
      },
    };
  }

  function ensureProfileDraftFor(mode) {
    if (!S.profile) {
      profileDraft = emptyProfileDraft();
      profileDraftDirty = false;
      profileSubmitId = '';
      return;
    }
    var saved = readProfileDraftLocal(mode);
    if (saved && saved.draft) {
      profileDraft = Object.assign(emptyProfileDraft(), saved.draft);
      profileDraftDirty = true;
      if (C.isSubmissionId(saved.submitId)) profileSubmitId = saved.submitId;
      if (mode === 'onboarding' && saved.step >= 1 && saved.step <= 4) onboardingStep = saved.step;
      return;
    }
    profileDraft = draftFromProfile(S.profile);
    profileDraftDirty = false;
    profileSubmitId = '';
  }

  function isStrollActive() {
    return !!(strollPending || (Stroll && (
      (typeof Stroll.active === 'function' && Stroll.active()) ||
      (typeof Stroll.finaleOpen === 'function' && Stroll.finaleOpen())
    )));
  }

  function canAutoOpenOnboarding(data) {
    if (!data || !data.onboarding || data.onboarding.needsOnboarding !== true) return false;
    if (data.supportsProfileWrite === false) return false;
    if (hasPendingDismissLocal()) return false;
    if (S.screen !== 'form' || S.sheetOpen || pending || standaloneBusy || nutritionSubmitting || profileSubmitting) return false;
    if (rest.active || rest.alertActive) return false;
    if (isStrollActive()) return false;
    if (isVoiceActive()) return false;
    if (userInteractedSinceBoot) return false;
    if (standaloneBootAt && (nowMs() - standaloneBootAt) > AUTO_ONBOARDING_WINDOW_MS) return false;
    return true;
  }

  function flushPendingOnboardingDismiss(owner) {
    if (!standalone || !owner || navigator.onLine === false) return;
    var saved = localRead(profileDismissKey());
    if (!saved || !saved.pending) return;
    var generation = sessionGen;
    var token = saved.at;
    standaloneRequest('profile/onboarding-dismiss', 'POST', '{}', owner).then(function (res) {
      if (!currentCatalogOwner(owner, generation)) return;
      var cur = localRead(profileDismissKey());
      if (cur && cur.at === token) clearPendingDismissLocal();
      if (res && res.onboarding && S.profile) S.profile.onboarding = res.onboarding;
    }).catch(function (err) {
      if (!currentCatalogOwner(owner, generation)) return;
      handleSessionError(err);
    });
  }

  function fetchStandaloneProfile(owner, autoOpenOnboarding) {
    if (!standalone || !owner || !S.catalog || S.catalog.view) return;
    if (navigator.onLine === false) return;
    var generation = sessionGen;
    var reqId = ++profileReqSeq;
    profileState = 'loading';
    if (S.screen === 'profile') renderProfile();
    standaloneRequest('profile', 'GET', undefined, owner).then(function (data) {
      if (reqId !== profileReqSeq || !currentCatalogOwner(owner, generation)) return;
      if (!data || typeof data !== 'object') {
        profileState = 'error';
        if (S.screen === 'profile') renderProfile();
        return;
      }
      S.profile = data;
      profileState = 'ready';
      syncCatalogGoalFromProfile();
      if (S.view === 'food' && S.screen === 'form') syncDailyBalance();
      renderSessionControls();
      if (S.screen === 'profile') {
        if (!profileDraftDirty) ensureProfileDraftFor('profile');
        renderProfile();
        return;
      }
      if (autoOpenOnboarding && canAutoOpenOnboarding(data)) {
        openOnboardingScreen(false, { auto: true });
        return;
      }
      maybeOpenPlanShare();
    }).catch(function (err) {
      if (reqId !== profileReqSeq || !currentCatalogOwner(owner, generation) || handleSessionError(err)) return;
      profileState = 'error';
      if (S.screen === 'profile') renderProfile();
      else maybeOpenPlanShare();
    });
  }

  var accountMenuOpen = false;
  var accountMenuDocClick = null;
  var accountMenuKeyDown = null;
  var accountMenuFocusOut = null;

  function nodeInside(root, target) {
    if (!root || !target) return false;
    if (typeof root.contains === 'function') return root.contains(target);
    var cur = target;
    while (cur) {
      if (cur === root) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  function detachAccountMenuListeners() {
    if (accountMenuDocClick && document && typeof document.removeEventListener === 'function') {
      document.removeEventListener('click', accountMenuDocClick, true);
      document.removeEventListener('focusin', accountMenuDocClick, true);
    }
    if (accountMenuKeyDown && document && typeof document.removeEventListener === 'function') {
      document.removeEventListener('keydown', accountMenuKeyDown);
    }
    if (accountMenuFocusOut && sessionControls && typeof sessionControls.removeEventListener === 'function') {
      sessionControls.removeEventListener('focusout', accountMenuFocusOut);
    }
    accountMenuDocClick = null;
    accountMenuKeyDown = null;
    accountMenuFocusOut = null;
  }

  function closeAccountMenu(restoreFocus) {
    var wasOpen = accountMenuOpen;
    accountMenuOpen = false;
    detachAccountMenuListeners();
    if (sessionControls) {
      var btn = sessionControls.querySelector('#btn-account-menu');
      var menu = sessionControls.querySelector('#account-menu');
      if (btn) btn.setAttribute('aria-expanded', 'false');
      if (menu) menu.hidden = true;
      if (wasOpen && restoreFocus && btn && typeof btn.focus === 'function') {
        try { btn.focus(); } catch (e) { /* ignore */ }
      }
    }
  }

  function openAccountMenu() {
    if (!sessionControls) return;
    accountMenuOpen = true;
    var btn = sessionControls.querySelector('#btn-account-menu');
    var menu = sessionControls.querySelector('#account-menu');
    if (btn) btn.setAttribute('aria-expanded', 'true');
    if (menu) menu.hidden = false;
    detachAccountMenuListeners();
    if (document && typeof document.addEventListener === 'function') {
      accountMenuDocClick = function (ev) {
        if (!accountMenuOpen) return;
        if (nodeInside(sessionControls, ev && ev.target)) return;
        closeAccountMenu(false);
      };
      accountMenuKeyDown = function (ev) {
        if (!accountMenuOpen) return;
        if (ev && ev.key === 'Escape') {
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          closeAccountMenu(true);
        }
      };
      document.addEventListener('click', accountMenuDocClick, true);
      document.addEventListener('focusin', accountMenuDocClick, true);
      document.addEventListener('keydown', accountMenuKeyDown);
    }
    if (sessionControls && typeof sessionControls.addEventListener === 'function') {
      accountMenuFocusOut = function (ev) {
        if (!accountMenuOpen) return;
        var next = ev && ev.relatedTarget;
        // WebKit blurs the focused item before a tap, with no related target.
        // Wait for a real outside focus or click before hiding the tapped button.
        if (!next || nodeInside(sessionControls, next)) return;
        closeAccountMenu(false);
      };
      sessionControls.addEventListener('focusout', accountMenuFocusOut);
    }
    if (menu) {
      var firstItem = menu.querySelector('#btn-profile') || menu.querySelector('#btn-logout');
      if (firstItem && typeof firstItem.focus === 'function') {
        try { firstItem.focus(); } catch (e) { /* ignore */ }
      }
    }
  }

  function accountInitial() {
    var profile = S.profile && S.profile.profile;
    var raw = (profile && typeof profile.name === 'string' && profile.name.trim()) ||
      (S.profile && typeof S.profile.name === 'string' && S.profile.name.trim()) ||
      (S.profile && typeof S.profile.displayName === 'string' && S.profile.displayName.trim()) ||
      (typeof account === 'string' && !/^[0-9a-f-]{32,36}$/i.test(account) && account.trim()) || 'S';
    var m = raw.match(/[A-Za-zÀ-ÿ0-9]/);
    return (m ? m[0] : raw.charAt(0) || 'S').toUpperCase();
  }

  function navTabIcon(kind) {
    var paths = kind === 'progress'
      ? '<path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/>'
      : '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>';
    var span = document.createElement('span');
    span.innerHTML = '<svg class="tab-icon" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + '</svg>';
    return span.firstChild || null;
  }

  function syncStandaloneNavTabs() {
    if (!els.tabBar) return;
    var existingProg = $('btn-progress');
    var existingLeagues = $('btn-leagues');
    var showExtras = !!(standalone && account && (!S.catalog || !S.catalog.view));
    var wantProg = showExtras && hasFeature('progress');
    var wantLeagues = showExtras && hasFeature('leagues');

    if (wantProg) {
      if (!existingProg) {
        existingProg = h('button', {
          type: 'button',
          role: 'tab',
          class: 'tab tab-nav',
          id: 'btn-progress',
          'data-nav': 'progress',
          onclick: function () {
            if (isVoiceActive() || profileSubmitting || standaloneBusy || nutritionSubmitting) return;
            closeAccountMenu(false);
            if (S.screen === 'progress') showForm();
            else if (phase5) phase5.openProgressScreen();
          },
        }, navTabIcon('progress'), h('span', { text: 'Progresso' }));
        els.tabBar.appendChild(existingProg);
      }
      var progActive = S.screen === 'progress';
      existingProg.classList.toggle('is-active', progActive);
      existingProg.setAttribute('aria-selected', String(progActive));
    } else if (existingProg && existingProg.parentNode) {
      existingProg.parentNode.removeChild(existingProg);
    }

    if (wantLeagues) {
      if (!existingLeagues) {
        existingLeagues = h('button', {
          type: 'button',
          role: 'tab',
          class: 'tab tab-nav',
          id: 'btn-leagues',
          'data-nav': 'leagues',
          onclick: function () {
            if (isVoiceActive() || profileSubmitting || standaloneBusy || nutritionSubmitting) return;
            closeAccountMenu(false);
            if (S.screen === 'leagues') showForm();
            else if (phase6) phase6.openLeaguesScreen();
          },
        }, navTabIcon('leagues'), h('span', { text: 'Ligas' }));
        els.tabBar.appendChild(existingLeagues);
      }
      var leaguesActive = S.screen === 'leagues';
      existingLeagues.classList.toggle('is-active', leaguesActive);
      existingLeagues.setAttribute('aria-selected', String(leaguesActive));
    } else if (existingLeagues && existingLeagues.parentNode) {
      existingLeagues.parentNode.removeChild(existingLeagues);
    }

    Array.prototype.forEach.call(els.tabs, function (t) {
      var viewName = t.getAttribute('data-view');
      var selected = S.screen === 'form' && viewName === S.view;
      t.setAttribute('aria-selected', String(selected));
    });

    var cols = 2 + (wantProg ? 1 : 0) + (wantLeagues ? 1 : 0);
    els.tabBar.setAttribute('data-cols', String(cols));
    var activeKey = S.screen === 'progress' ? 'progress'
      : S.screen === 'leagues' ? 'leagues'
        : S.screen === 'form' ? S.view : '';
    els.tabBar.setAttribute('data-active-tab', activeKey);
  }

  function renderSessionControls() {
    if (!sessionControls) return;
    if (!account) {
      closeAccountMenu(false);
      sessionControls.replaceChildren();
      syncStandaloneNavTabs();
      return;
    }
    var connText = standaloneOffline ? 'Ficha offline · rascunho neste dispositivo' : (S.view === 'food' ? 'Refeição' : 'Treino');
    var liveStatus = h('span', {
      class: 'sr-only standalone-connection-live',
      role: 'status',
      'aria-live': 'polite',
      text: connText,
    });
    var menuItems = [
      h('span', {
        class: 'standalone-connection',
        text: connText,
      }),
    ];
    if (!S.catalog || !S.catalog.view) {
      menuItems.push(h('button', {
        type: 'button',
        class: 'account-menu-item' + (S.screen === 'profile' ? ' is-active' : ''),
        id: 'btn-profile',
        'aria-pressed': String(S.screen === 'profile'),
        text: 'Meu perfil',
        onclick: function () {
          closeAccountMenu(false);
          if (profileSubmitting || standaloneBusy || nutritionSubmitting) return;
          if (S.screen === 'profile') showForm();
          else openProfileScreen();
        },
      }));
      if (window.ShapePilot && hasFeature('pilotManagement') && (hasFeature('coaching') || hasFeature('offerSurvey'))) {
        menuItems.push(h('button', {
          type: 'button', class: 'account-menu-item', id: 'btn-pilot',
          text: hasFeature('coaching') ? 'Acompanhamento' : 'Pesquisa do Shape',
          onclick: function () { closeAccountMenu(true); openPilot(); },
        }));
      }
    }
    if (guides) {
      menuItems.push(h('button', {
        type: 'button',
        class: 'account-menu-item',
        id: 'btn-guides',
        text: 'Guias rápidos',
        onclick: function () {
          // Focus goes back to the avatar first, so closing the sheet returns it there.
          closeAccountMenu(true);
          guides.openIndex();
        },
      }));
    }
    var logoutBlocked = isPhase6Busy();
    menuItems.push(h('button', {
      type: 'button',
      class: 'account-menu-item is-danger',
      id: 'btn-logout',
      text: 'Sair',
      disabled: logoutBlocked,
      'aria-disabled': logoutBlocked ? 'true' : null,
      onclick: function () {
        closeAccountMenu(false);
        logoutStandalone();
      },
    }));

    var offlinePill = standaloneOffline
      ? h('span', {
        class: 'standalone-offline-pill',
        title: 'Ficha offline · rascunho neste dispositivo',
        text: 'Offline',
      })
      : null;

    var avatarBtn = h('button', {
      type: 'button',
      class: 'account-avatar' + (standaloneOffline ? ' is-offline' : '') + (S.screen === 'profile' ? ' is-active' : ''),
      id: 'btn-account-menu',
      'aria-expanded': String(accountMenuOpen),
      'aria-controls': 'account-menu',
      'aria-label': 'Conta e opções',
      onclick: function () {
        if (accountMenuOpen) closeAccountMenu(false);
        else openAccountMenu();
      },
    }, h('span', { class: 'account-avatar-circle', 'aria-hidden': 'true', text: accountInitial() }));

    var popover = h('div', {
      class: 'account-menu',
      id: 'account-menu',
      'aria-label': 'Opções da conta',
      hidden: !accountMenuOpen,
    }, menuItems);

    sessionControls.replaceChildren.apply(sessionControls, [liveStatus, offlinePill, avatarBtn, popover].filter(function (n) { return !!n; }));
    syncStandaloneNavTabs();
  }

  function dismissOnboarding() {
    if (profileSubmitting) return;
    var owner = account;
    onboardingError = '';
    onboardingErrors = {};
    if (!owner || navigator.onLine === false) {
      setPendingDismissLocal();
      if (S.profile && S.profile.onboarding) {
        S.profile.onboarding = Object.assign({}, S.profile.onboarding, {
          needsOnboarding: false,
          dismissed: true,
        });
      }
      showForm();
      say('idle', 'Você pode completar o perfil depois.');
      return;
    }
    setProfileSubmitting(true);
    renderOnboarding();
    var generation = sessionGen;
    standaloneRequest('profile/onboarding-dismiss', 'POST', '{}', owner).then(function (res) {
      if (!currentCatalogOwner(owner, generation)) return;
      setProfileSubmitting(false);
      clearProfileDraftLocal('onboarding');
      clearPendingDismissLocal();
      profileSubmitId = '';
      if (S.profile) {
        S.profile.onboarding = (res && res.onboarding) ? res.onboarding : Object.assign({}, S.profile.onboarding || {}, {
          needsOnboarding: false,
          dismissed: true,
        });
      }
      showForm();
      say('idle', 'Você pode completar o perfil depois.');
    }).catch(function (err) {
      if (!currentCatalogOwner(owner, generation)) return;
      setProfileSubmitting(false);
      if (handleSessionError(err)) return;
      // Network/5xx failure: record pending dismiss locally so we never trap the user offline.
      setPendingDismissLocal();
      if (S.profile && S.profile.onboarding) {
        S.profile.onboarding = Object.assign({}, S.profile.onboarding, {
          needsOnboarding: false,
          dismissed: true,
        });
      }
      showForm();
      say('idle', 'Você pode completar o perfil depois.');
    });
  }

  function openOnboardingScreen(prefillFromCurrent, opts) {
    if (!standalone || !account || !S.catalog || S.catalog.view) return;
    var isAuto = !!(opts && opts.auto);
    if (!isAuto) stopRest(true);
    strollStop(true);
    cancelReview();
    if (S.sheetOpen) closeSheet();
    onboardingError = '';
    onboardingErrors = {};
    onboardingSuggested = false;
    if (prefillFromCurrent) {
      clearProfileDraftLocal('onboarding');
      profileDraft = draftFromProfile(S.profile);
      profileDraftDirty = false;
      profileSubmitId = '';
      onboardingStep = 1;
    } else {
      ensureProfileDraftFor('onboarding');
      if (onboardingStep < 1 || onboardingStep > 4) onboardingStep = 1;
    }
    if (S.screen === 'profile' && phase6 && typeof phase6.clearAiConnectSecret === 'function') {
      phase6.clearAiConnectSecret();
    }
    leaveProgressPhotos();
    S.screen = 'onboarding';
    resetAnnouncer();
    closeAccountMenu(false);
    S.sessionPickerOpen = false;
    detachSessionPickerKey();
    els.tabBar.hidden = true;
    els.dates.hidden = true;
    els.review.hidden = true;
    els.dockPrimary.hidden = true;
    els.dockSecondary.hidden = true;
    els.dock.hidden = true;
    els.view.hidden = false;
    renderSessionControls();
    syncVoiceDock();
    renderOnboarding();
    if (Avatar && Avatar.pulse) Avatar.pulse('nod');
    window.scrollTo(0, 0);
  }

  function openProfileScreen() {
    if (!standalone || !account || !S.catalog || S.catalog.view) return;
    userInteractedSinceBoot = true;
    stopRest(true);
    strollStop(true);
    cancelReview();
    if (S.sheetOpen) closeSheet();
    profileError = '';
    profileErrors = {};
    profileNotice = '';
    ensureProfileDraftFor('profile');
    leaveProgressPhotos();
    S.screen = 'profile';
    resetAnnouncer();
    closeAccountMenu(false);
    S.sessionPickerOpen = false;
    detachSessionPickerKey();
    if (phase6 && typeof phase6.onEnterProfile === 'function') {
      phase6.onEnterProfile();
    }
    els.tabBar.hidden = true;
    els.dates.hidden = true;
    els.review.hidden = true;
    els.dockPrimary.hidden = true;
    els.dockSecondary.hidden = true;
    els.dock.hidden = true;
    els.view.hidden = false;
    renderSessionControls();
    syncVoiceDock();
    if (!S.profile && profileState !== 'loading' && navigator.onLine !== false) {
      fetchStandaloneProfile(account, false);
    }
    renderProfile();
    window.scrollTo(0, 0);
  }

  function profileField(opts) {
    var errText = opts.error || '';
    var input = h('input', {
      id: opts.id,
      class: 'text-input' + (errText ? ' is-bad' : ''),
      type: opts.type || 'text',
      inputmode: opts.inputmode || 'decimal',
      autocomplete: 'off',
      enterkeyhint: 'done',
      placeholder: opts.placeholder || '',
      value: opts.value || '',
      disabled: !!opts.disabled,
      'aria-invalid': errText ? 'true' : null,
      'aria-describedby': errText ? opts.id + '-err' : null,
      oninput: function () {
        opts.onChange(input.value);
      },
    });
    return h('div', { class: 'profile-field' },
      h('label', { class: 'field-label', for: opts.id },
        h('span', { text: opts.label }),
        opts.optional ? h('span', { class: 'profile-opt', text: 'opcional' }) : null),
      h('div', { class: 'profile-input-wrap' },
        input,
        opts.unit ? h('span', { class: 'profile-unit', text: opts.unit }) : null),
      fieldError(opts.id, errText, opts.id + '-err'));
  }

  function routineStepper(opts) {
    var errText = opts.error || '';
    var input = h('input', {
      id: opts.id,
      class: 'step-input',
      type: 'text',
      inputmode: 'numeric',
      autocomplete: 'off',
      enterkeyhint: 'done',
      value: opts.value || '',
      placeholder: String(opts.start),
      disabled: !!opts.disabled,
      'aria-label': opts.label,
      'aria-invalid': errText ? 'true' : null,
      oninput: function () { opts.onChange(input.value); },
    });
    function step(sign) {
      if (opts.disabled) return;
      input.value = C.stepValue(input.value, sign, PROFILE_LIMITS.ROUTINE_MIN, PROFILE_LIMITS.ROUTINE_MAX, opts.start);
      haptic('select');
      opts.onChange(input.value);
    }
    return h('div', { class: 'profile-field' },
      h('label', { class: 'field-label', for: opts.id }, h('span', { text: opts.label })),
      h('div', { class: 'stepper routine-stepper' + (errText ? ' is-bad' : '') },
        h('button', { type: 'button', class: 'step-btn', disabled: !!opts.disabled, 'aria-label': 'Diminuir ' + opts.label.toLowerCase(), text: '−', onclick: function () { step(-1); } }),
        h('span', { class: 'step-field' }, input, h('span', { class: 'step-unit', text: '×/sem' })),
        h('button', { type: 'button', class: 'step-btn', disabled: !!opts.disabled, 'aria-label': 'Aumentar ' + opts.label.toLowerCase(), text: '+', onclick: function () { step(1); } })),
      fieldError(opts.id, errText));
  }

  var GUIDE_TOPICS = ['Objetivo', 'Medidas', 'Rotina', 'Metas'];
  var GUIDE_ANSWERS = {
    deficit: 'Quero perder gordura',
    recomposicao: 'Perder gordura e ganhar músculo',
    manutencao: 'Manter meu peso',
    ganho_controlado: 'Ganhar massa muscular',
    performance: 'Melhorar meu desempenho',
  };

  function guideLine(step) {
    if (step === 1) return { mood: 'idle', text: 'Conversa com o Shaping' };
    if (step === 2) return { mood: 'focused', text: 'Toque na sua resposta para editar.' };
    if (step === 3) return { mood: 'idle', text: 'Uma semana típica é suficiente.' };
    return { mood: 'focused', text: 'Confira antes de salvar.' };
  }

  function guideEdit(step) {
    if (profileSubmitting) return;
    onboardingStep = step;
    onboardingErrors = {};
    onboardingError = '';
    saveProfileDraftLocal('onboarding', step);
    haptic('select');
    renderOnboarding();
    window.scrollTo(0, 0);
  }

  function guideHistory(step, d) {
    var history = h('div', { class: 'guide-history' });
    var replies = [
      GUIDE_ANSWERS[d.analysisType] || d.objectiveName,
      d.weightKg + ' kg · ' + d.heightCm + ' cm',
      'Musculação ' + d.strengthPerWeek + '× · Cardio ' + d.cardioPerWeek + '×',
    ];
    replies.slice(0, step - 1).forEach(function (reply, idx) {
      history.appendChild(h('button', {
        type: 'button', class: 'guide-reply', disabled: profileSubmitting,
        'aria-label': 'Editar ' + GUIDE_TOPICS[idx].toLowerCase() + ': ' + reply,
        onclick: function () { guideEdit(idx + 1); },
      }, h('span', { text: reply }), h('span', { class: 'guide-pencil', 'aria-hidden': 'true' })));
    });
    return history;
  }

  function guideMessage(step, d) {
    var hints = [
      'Pense no que gostaria de acompanhar primeiro. Dá para mudar o objetivo depois em Meu perfil.',
      'Use quilos e centímetros. Para 1,75 m, digite 175. As outras medidas podem ficar para depois.',
      'Conte as sessões de uma semana típica. Se não fizer uma modalidade, coloque zero.',
      'As metas são editáveis. Você pode usar os valores que já acompanha e revê-los em Meu perfil.',
    ];
    var intros = [
      'Você pode pular o perfil e ir direto ao treino.',
      'Pra começar, me conta um pouco sobre você.',
      'Agora pense numa semana normal.',
      onboardingSuggested ? 'Usei seu peso e seu objetivo pra sugerir estas metas.' : 'Você pode ajustar os valores antes de salvar.',
    ];
    var questions = ['O que você quer alcançar?', 'Quanto você pesa e qual é a sua altura?', 'Quantas vezes você quer treinar por semana?', 'Essas metas fazem sentido pra você?'];
    var hasError = onboardingError || Object.keys(onboardingErrors).length > 0;
    var state = profileSubmitting ? 'thinking' : hasError ? 'alert' : guideLine(step).mood;
    var orb = Avatar ? Avatar.create(state, (step - 1) / 4) : h('span', { class: 'shape' });
    if (step === 1 && Avatar && Avatar.studio && !hasError && !profileSubmitting) {
      Avatar.studio(orb, 'hello', !!document.querySelector('.pl-intro'));
    }
    var note = h('p', { id: 'guide-note', class: 'guide-note', hidden: true, text: hints[step - 1] });
    function explain() {
      note.hidden = !note.hidden;
      help.setAttribute('aria-expanded', String(!note.hidden));
      face.setAttribute('aria-expanded', String(!note.hidden));
      guideReact(orb, help);
    }
    var face = h('button', {
      type: 'button', class: 'guide-face', 'aria-label': 'Pedir ajuda ao Shaping',
      'aria-expanded': 'false', 'aria-controls': 'guide-note', onclick: explain,
    }, orb);
    var help = h('button', {
      id: 'guide-help', type: 'button', class: 'guide-help', 'aria-expanded': 'false',
      'aria-controls': 'guide-note', onclick: explain,
      text: ['Como escolher?', 'Como preencher?', 'Como contar?', 'Posso mudar depois?'][step - 1],
    });
    return h('div', { class: 'guide-turn' }, face, h('div', { class: 'guide-dialogue' },
      h('p', { class: 'guide-intro', text: intros[step - 1] }),
      h('h1', { class: 'guide-question', tabindex: '-1', text: questions[step - 1] }), help, note));
  }

  function guideReact(orb, target, typing) {
    if (!orb || profileSubmitting) return;
    // Expression and motion are independent, including with reduced motion.
    orb.setAttribute('data-state', 'focused');
    clearTimeout(orb._lookTimer);
    var still = authV4ReducedMotion();
    if (!still && MM && MM.anticipateLook && (!typing || orb._lookingAt !== target)) {
      MM.anticipateLook(orb, target, { maxShift: 6 });
      orb._lookingAt = target;
    }
    orb._lookTimer = setTimeout(function () {
      if (!orb.isConnected) return;
      if (!still && MM && MM.anticipateLook) MM.anticipateLook(orb, null);
      orb._lookingAt = null;
      orb.setAttribute('data-state', 'idle');
    }, 1050);
    if (still || typing) return;
    if (!orb.animate || !target || !target.getBoundingClientRect) return;
    var start = orb.getBoundingClientRect(), end = target.getBoundingClientRect();
    var dx = end.left + end.width / 2 - start.left - start.width / 2;
    var dy = end.top + end.height / 2 - start.top - start.height / 2;
    var distance = Math.max(1, Math.hypot(dx, dy));
    var reach = target.classList.contains('objective-card') ? 19 : 9;
    var x = reach * dx / distance, y = reach * dy / distance;
    var current = window.getComputedStyle(orb).transform;
    if (orb._nod) orb._nod.cancel();
    orb._nod = orb.animate([
      { transform: current, easing: 'ease-in-out' },
      { transform: 'translateY(-3px)', offset: .16, easing: 'cubic-bezier(.24,.55,.32,1)' },
      { transform: 'translate(' + x + 'px,' + y + 'px) scale(1.035)', offset: .47, easing: 'ease-in-out' },
      { transform: 'translateY(-1px)', offset: .88, easing: 'ease-out' },
      { transform: 'none' },
    ], { duration: 540 });
  }

  function guidePosition(panel) {
    var orb = panel && panel.querySelector('.guide-face .shape');
    if (!orb) return null;
    clearTimeout(orb._lookTimer);
    return orb.getBoundingClientRect && !authV4ReducedMotion() ? orb.getBoundingClientRect() : null;
  }

  // Measure the on-screen orb even when a tap interrupts its last movement.
  function moveGuide(node, origin) {
    if (!origin || !origin.width || !node || !node.animate || !Avatar || !Avatar.flip || authV4ReducedMotion()) return;
    // The caller captured the visible position before changing the layout.
    // Measure the new destination without any in-flight translation.
    if (node.getAnimations) node.getAnimations().forEach(function (animation) {
      if (animation.id === 'guide-travel') animation.cancel();
    });
    var rect = node.getBoundingClientRect();
    if (!rect.width || origin.bottom < 0 || origin.top > window.innerHeight) return;
    var delta = Avatar.flip(rect, origin);
    var distance = Math.hypot(delta.x, delta.y);
    if (distance < 1 && Math.abs(delta.s - 1) < .01) return;
    var duration = Math.min(650, 210 + distance * 1.35);
    node.animate([
      { transform: 'translate3d(' + delta.x + 'px,' + delta.y + 'px,0) scale(' + delta.s + ')' },
      { transform: 'translate3d(0,0,0) scale(1)' },
    ], { id: 'guide-travel', duration: duration, easing: 'cubic-bezier(.35,0,.22,1)' });
    return duration;
  }

  function guideArrive(step, previous, origin) {
    if (authV4ReducedMotion()) return;
    var face = els.view.querySelector('.guide-face');
    if (!face || !face.animate) return;
    if (!previous && Avatar && Avatar.redirectIntro) Avatar.redirectIntro(face);
    moveGuide(face, origin);
    var msg = els.view.querySelector('.guide-dialogue');
    msg.animate([{ opacity: 0, transform: 'translateY(8px) scale(.96)' }, { opacity: 1, transform: 'none' }],
      { delay: 120, duration: 260, fill: 'backwards', easing: 'ease-out' });
    if (previous && step > previous) {
      var replies = els.view.querySelectorAll('.guide-reply');
      var latest = replies[replies.length - 1];
      if (latest) latest.animate([{ transform: 'translateY(20px) scale(.92)', opacity: .3 }, { transform: 'none', opacity: 1 }],
        { duration: 260, easing: 'ease-out' });
    }
  }

  function renderOnboarding() {
    if (S.screen !== 'onboarding') return;
    if (!profileDraft) ensureProfileDraftFor('onboarding');
    var d = profileDraft;
    var step = onboardingStep;
    var old = els.view.querySelector('.onboarding-panel');
    var previous = old && Number(old.getAttribute('data-step'));
    var origin = guidePosition(old);
    var line = guideLine(step);
    syncForm();
    if (!onboardingError && Object.keys(onboardingErrors).length === 0) {
      say(line.mood, line.text);
    }

    var progressBars = [1, 2, 3, 4].map(function (n) {
      return h('span', { class: 'onboarding-seg' + (n <= step ? ' is-filled' : '') });
    });
    var progress = h('div', {
      class: 'onboarding-progress',
    },
      h('div', { class: 'onboarding-progress-head' },
        h('span', { class: 'onboarding-step-label', text: 'Passo ' + step + ' de 4 · ' + GUIDE_TOPICS[step - 1] }),
        h('button', {
          type: 'button',
          class: 'btn-text onboarding-skip',
          disabled: profileSubmitting,
          text: 'Pular por agora',
          onclick: dismissOnboarding,
        })),
      h('div', { class: 'onboarding-bars', role: 'progressbar', 'aria-label': 'Configuração',
        'aria-valuemin': '1', 'aria-valuemax': '4', 'aria-valuenow': String(step) }, progressBars));

    var body = null;
    if (step === 1) {
      var opts = objectiveOptionsFor(d);
      body = h('div', { class: 'onboarding-step-body' },
        h('div', { class: 'objective-grid', role: 'group', 'aria-label': 'Objetivo principal' }, opts.map(function (opt) {
          var selected = d.analysisType === opt.value;
          return h('button', {
            type: 'button',
            class: 'objective-card' + (selected ? ' is-selected' : ''),
            'aria-pressed': String(selected),
            'data-objective': opt.value,
            disabled: profileSubmitting,
            onclick: function (event) {
              d.analysisType = opt.value;
              d.objectiveName = opt.label;
              delete onboardingErrors.analysisType;
              markProfileDraftDirty();
              saveProfileDraftLocal('onboarding', 1);
              haptic('select');
              els.view.querySelectorAll('.objective-card').forEach(function (button) {
                var on = button === event.currentTarget;
                button.classList.toggle('is-selected', on);
                button.setAttribute('aria-pressed', String(on));
              });
              var error = $('onboarding-analysisType-err');
              if (error) error.hidden = true;
              var reply = $('guide-ack');
              reply.hidden = false;
              reply.textContent = 'Combinado. Vou usar esse objetivo pra sugerir suas metas.';
              say('focused', 'Você pode mudar essa escolha depois.');
              guideReact(els.view.querySelector('.guide-face .shape'), event.currentTarget);
            },
          },
            h('strong', { class: 'objective-card-title', text: GUIDE_ANSWERS[opt.value] || opt.label }));
        })),
        h('p', { class: 'guide-ack', id: 'guide-ack', hidden: true, role: 'status' }),
        fieldError('onboarding-analysisType', onboardingErrors.analysisType, 'onboarding-analysisType-err'));
    } else if (step === 2) {
      body = h('div', { class: 'onboarding-step-body' },
        h('div', { class: 'profile-grid-2' },
          profileField({
            id: 'ob-weight', label: 'Peso atual', unit: 'kg', placeholder: 'Ex.: 78,5',
            value: d.weightKg, error: onboardingErrors.weightKg, disabled: profileSubmitting,
            onChange: function (v) { d.weightKg = v; delete onboardingErrors.weightKg; markProfileDraftDirty(); },
          }),
          profileField({
            id: 'ob-height', label: 'Altura', unit: 'cm', placeholder: 'Ex.: 175',
            value: d.heightCm, error: onboardingErrors.heightCm, disabled: profileSubmitting,
            onChange: function (v) { d.heightCm = v; delete onboardingErrors.heightCm; markProfileDraftDirty(); },
          })),
        h('details', { class: 'guide-optional', open: MEASURE_FIELDS.some(function (pair) {
          return !isBlank(d[pair[0]]) || onboardingErrors[pair[0]];
        }) },
          h('summary', { text: 'Incluir outras medidas (opcional)' }),
        h('div', { class: 'onboarding-measures-head' },
          h('button', {
            type: 'button',
            class: 'btn-text onboarding-skip-measures',
            disabled: profileSubmitting,
            text: 'Pular medidas',
            onclick: function () {
              MEASURE_FIELDS.forEach(function (pair) { d[pair[0]] = ''; delete onboardingErrors[pair[0]]; });
              advanceOnboarding();
            },
          })),
        h('div', { class: 'profile-grid-2' }, MEASURE_FIELDS.map(function (pair) {
          return profileField({
            id: 'ob-' + pair[0], label: pair[1], unit: 'cm', optional: true, placeholder: '–',
            value: d[pair[0]], error: onboardingErrors[pair[0]], disabled: profileSubmitting,
            onChange: function (v) { d[pair[0]] = v; delete onboardingErrors[pair[0]]; markProfileDraftDirty(); },
          });
        }))));
    } else if (step === 3) {
      body = h('div', { class: 'onboarding-step-body' },
        routineStepper({
          id: 'ob-strength', label: 'Musculação por semana', start: 4,
          value: d.strengthPerWeek, error: onboardingErrors.strengthPerWeek, disabled: profileSubmitting,
          onChange: function (v) { d.strengthPerWeek = v; delete onboardingErrors.strengthPerWeek; markProfileDraftDirty(); },
        }),
        routineStepper({
          id: 'ob-cardio', label: 'Cardio por semana', start: 2,
          value: d.cardioPerWeek, error: onboardingErrors.cardioPerWeek, disabled: profileSubmitting,
          onChange: function (v) { d.cardioPerWeek = v; delete onboardingErrors.cardioPerWeek; markProfileDraftDirty(); },
        }));
    } else {
      body = h('div', { class: 'onboarding-step-body' },
        h('div', { class: 'profile-grid-2' },
          profileField({
            id: 'ob-kcal', label: 'Calorias / dia', unit: 'kcal', placeholder: 'Ex.: 2200',
            value: d.kcal, error: onboardingErrors.kcal, disabled: profileSubmitting,
            onChange: function (v) { d.kcal = v; delete onboardingErrors.kcal; markProfileDraftDirty(); },
          }),
          profileField({
            id: 'ob-protein', label: 'Proteína / dia', unit: 'g', placeholder: 'Ex.: 150',
            value: d.protein, error: onboardingErrors.protein, disabled: profileSubmitting,
            onChange: function (v) { d.protein = v; delete onboardingErrors.protein; markProfileDraftDirty(); },
          })),
        profileField({
          id: 'ob-water', label: 'Água / dia', unit: 'L', placeholder: 'Ex.: 2,8',
          value: d.waterL, error: onboardingErrors.waterL, disabled: profileSubmitting,
          onChange: function (v) { d.waterL = v; delete onboardingErrors.waterL; markProfileDraftDirty(); },
        }),
        h('details', { class: 'guide-optional', open: !isBlank(d.carbs) || !isBlank(d.fat) || !!(onboardingErrors.carbs || onboardingErrors.fat) },
        h('summary', { text: 'Carboidratos e gorduras (opcional)' }),
        h('div', { class: 'profile-grid-2' },
          profileField({
            id: 'ob-carbs', label: 'Carboidratos', unit: 'g', optional: true, placeholder: 'Opcional',
            value: d.carbs, error: onboardingErrors.carbs, disabled: profileSubmitting,
            onChange: function (v) { d.carbs = v; delete onboardingErrors.carbs; markProfileDraftDirty(); },
          }),
          profileField({
            id: 'ob-fat', label: 'Gorduras', unit: 'g', optional: true, placeholder: 'Opcional',
            value: d.fat, error: onboardingErrors.fat, disabled: profileSubmitting,
            onChange: function (v) { d.fat = v; delete onboardingErrors.fat; markProfileDraftDirty(); },
          }))));
    }

    announce(onboardingError, 'app:onboardingError');
    var errBanner = onboardingError
      ? h('p', { class: 'standalone-profile-error', text: onboardingError })
      : null;

    var actions = [];
    if (step > 1) {
      actions.push(h('button', {
        type: 'button',
        class: 'btn-soft onboarding-back',
        disabled: profileSubmitting,
        text: 'Voltar',
        onclick: function () {
          onboardingError = '';
          onboardingErrors = {};
          onboardingStep = Math.max(1, onboardingStep - 1);
          saveProfileDraftLocal('onboarding', onboardingStep);
          haptic('select');
          renderOnboarding();
          window.scrollTo(0, 0);
        },
      }));
    }
    if (step < 4) {
      actions.push(h('button', {
        type: 'button',
        class: 'btn-primary onboarding-next',
        disabled: profileSubmitting,
        text: 'Continuar',
        onclick: advanceOnboarding,
      }));
    } else {
      actions.push(h('button', {
        type: 'button',
        class: 'btn-primary onboarding-submit',
        disabled: profileSubmitting,
        'aria-busy': profileSubmitting ? 'true' : null,
        text: profileSubmitting ? 'Salvando…' : (onboardingError ? 'Tentar novamente' : 'Concluir e salvar'),
        onclick: function () { submitProfile(true); },
      }));
    }

    els.view.replaceChildren(
      h('section', { class: 'onboarding-panel', 'data-step': step, 'aria-label': 'Configuração inicial com o Shaping' },
        progress,
        guideHistory(step, d),
        guideMessage(step, d),
        body,
        errBanner,
        h('div', { class: 'onboarding-actions' }, actions)));
    body.addEventListener('focusin', function (ev) {
      if (ev.target.tagName === 'INPUT') guideReact(els.view.querySelector('.guide-face .shape'), ev.target);
    });
    body.addEventListener('input', function (ev) {
      if (ev.target.tagName === 'INPUT') guideReact(els.view.querySelector('.guide-face .shape'), ev.target, true);
    });
    body.addEventListener('click', function (ev) {
      var button = ev.target.closest && ev.target.closest('button');
      if (button && !button.classList.contains('objective-card')) guideReact(els.view.querySelector('.guide-face .shape'), button);
    });
    if (previous === step) {
      moveGuide(els.view.querySelector('.guide-face'), origin);
    } else {
      guideArrive(step, previous, origin);
      var question = els.view.querySelector('.guide-question');
      if (previous && question && question.focus) question.focus({ preventScroll: true });
    }
  }

  function advanceOnboarding() {
    if (profileSubmitting || !profileDraft) return;
    var check = validateOnboardingStep(profileDraft, onboardingStep);
    if (!check.ok) {
      forgetAnnouncement('app:field:*');
      onboardingErrors = check.errors;
      var firstKey = Object.keys(check.errors)[0];
      haptic('error');
      say('alert', check.errors[firstKey]);
      renderOnboarding();
      nudge(els.view.querySelector('.onboarding-panel'));
      return;
    }
    onboardingErrors = {};
    onboardingError = '';
    onboardingStep = Math.min(4, onboardingStep + 1);
    if (onboardingStep === 4) {
      if (applyGoalSuggestionsIfEmpty(profileDraft, false)) {
        onboardingSuggested = true;
      }
    }
    saveProfileDraftLocal('onboarding', onboardingStep);
    haptic('light');
    if (Avatar && Avatar.pulse) Avatar.pulse('nod');
    renderOnboarding();
    window.scrollTo(0, 0);
  }

  function renderProfile() {
    if (S.screen !== 'profile') return;
    if (!profileDraft) ensureProfileDraftFor('profile');
    var d = profileDraft;
    var isLoadingInitial = !S.profile && profileState === 'loading';
    var isLoadErrorInitial = !S.profile && profileState === 'error';
    var readOnly = !!(S.profile && S.profile.supportsProfileWrite === false);
    var fieldsDisabled = readOnly || profileSubmitting || isLoadingInitial;
    syncForm();
    if (!profileError && Object.keys(profileErrors).length === 0) {
      say('idle', isLoadingInitial
        ? 'Carregando perfil…'
        : isLoadErrorInitial
          ? 'Não foi possível carregar seu perfil agora.'
          : readOnly
            ? 'Seu perfil está em modo somente leitura por enquanto.'
            : (profileNotice || 'Aqui você pode revisar e atualizar seu perfil e suas metas.'));
    }

    var head = h('div', { class: 'profile-head' },
      h('div', {},
        h('h1', { class: 'view-title', text: 'Meu perfil' }),
        h('p', { class: 'view-sub', text: isLoadingInitial
          ? 'Carregando perfil…'
          : readOnly ? 'Perfil em modo de leitura.' : 'Objetivo, medidas, rotina semanal e metas diárias.' })),
      h('button', {
        type: 'button',
        class: 'btn-soft profile-back-btn',
        disabled: profileSubmitting,
        text: 'Voltar',
        onclick: showForm,
      }));

    announce(isLoadErrorInitial ? PROFILE_LOAD_ERROR : '', 'app:profileLoadError');
    if (isLoadErrorInitial) {
      els.view.replaceChildren(
        h('section', { class: 'standalone-panel profile-panel', 'aria-label': 'Meu perfil' },
          head,
          h('div', { class: 'standalone-nutrition-state is-error' },
            h('p', { class: 'standalone-nutrition-state-text', text: PROFILE_LOAD_ERROR }),
            h('button', {
              type: 'button',
              class: 'btn-soft standalone-nutrition-retry',
              text: 'Tentar novamente',
              onclick: function () { fetchStandaloneProfile(account, false); },
            }))));
      return;
    }

    var loadingBanner = isLoadingInitial
      ? h('p', { class: 'hint', role: 'status', 'aria-busy': 'true', text: 'Carregando perfil…' })
      : null;

    var readOnlyBanner = readOnly
      ? h('p', { class: 'profile-readonly-notice', role: 'status', text: usesAccountHistory()
        ? 'A edição do seu perfil está indisponível no momento.'
        : 'Edição indisponível nesta versão da planilha (@12). Assim que atualizar para @13, você poderá salvar alterações por aqui.' })
      : null;

    // Redrawn on every change: no live role, spoken once through the fixed live region instead.
    announce(profileNotice, 'app:profileNotice');
    announce(profileError, 'app:profileError');
    var noticeBanner = profileNotice
      ? h('p', { class: 'standalone-nutrition-status', text: profileNotice })
      : null;

    var errBanner = profileError
      ? h('p', { class: 'standalone-profile-error', text: profileError })
      : null;

    var opts = objectiveOptionsFor(d);
    var objectiveSection = h('div', { class: 'profile-section' },
      h('h2', { class: 'section-title m-0', text: 'Objetivo' }),
      h('div', { class: 'objective-grid compact', role: 'group', 'aria-label': 'Objetivo' }, opts.map(function (opt) {
        var selected = d.analysisType === opt.value;
        return h('button', {
          type: 'button',
          class: 'objective-card' + (selected ? ' is-selected' : ''),
          'aria-pressed': String(selected),
          'data-objective': opt.value,
          disabled: fieldsDisabled,
          onclick: function () {
            d.analysisType = opt.value;
            d.objectiveName = opt.label;
            delete profileErrors.analysisType;
            markProfileDraftDirty();
            haptic('select');
            renderProfile();
          },
        }, h('strong', { class: 'objective-card-title', text: opt.label }));
      })),
      fieldError('profile-analysisType', profileErrors.analysisType));

    var bodySection = h('div', { class: 'profile-section' },
      h('h2', { class: 'section-title m-0', text: 'Dados e medidas' }),
      profileField({
        id: 'pf-name', label: 'Nome', type: 'text', inputmode: 'text', optional: true, placeholder: 'Seu nome',
        value: d.name, error: profileErrors.name, disabled: fieldsDisabled,
        onChange: function (v) { d.name = v; delete profileErrors.name; markProfileDraftDirty(); },
      }),
      h('div', { class: 'profile-grid-2' },
        profileField({
          id: 'pf-weight', label: 'Peso atual', unit: 'kg', placeholder: 'Ex.: 80,5',
          value: d.weightKg, error: profileErrors.weightKg, disabled: fieldsDisabled,
          onChange: function (v) { d.weightKg = v; delete profileErrors.weightKg; markProfileDraftDirty(); },
        }),
        profileField({
          id: 'pf-height', label: 'Altura', unit: 'cm', placeholder: 'Ex.: 178',
          value: d.heightCm, error: profileErrors.heightCm, disabled: fieldsDisabled,
          onChange: function (v) { d.heightCm = v; delete profileErrors.heightCm; markProfileDraftDirty(); },
        })),
      h('div', { class: 'profile-grid-2' }, MEASURE_FIELDS.map(function (pair) {
        return profileField({
          id: 'pf-' + pair[0], label: pair[1], unit: 'cm', optional: true, placeholder: '–',
          value: d[pair[0]], error: profileErrors[pair[0]], disabled: fieldsDisabled,
          onChange: function (v) { d[pair[0]] = v; delete profileErrors[pair[0]]; markProfileDraftDirty(); },
        });
      })));

    var routineSection = h('div', { class: 'profile-section' },
      h('h2', { class: 'section-title m-0', text: 'Rotina semanal' }),
      routineStepper({
        id: 'pf-strength', label: 'Musculação por semana', start: 4,
        value: d.strengthPerWeek, error: profileErrors.strengthPerWeek, disabled: fieldsDisabled,
        onChange: function (v) { d.strengthPerWeek = v; delete profileErrors.strengthPerWeek; markProfileDraftDirty(); },
      }),
      routineStepper({
        id: 'pf-cardio', label: 'Cardio por semana', start: 2,
        value: d.cardioPerWeek, error: profileErrors.cardioPerWeek, disabled: fieldsDisabled,
        onChange: function (v) { d.cardioPerWeek = v; delete profileErrors.cardioPerWeek; markProfileDraftDirty(); },
      }));

    var goalsSection = h('div', { class: 'profile-section' },
      h('h2', { class: 'section-title m-0', text: 'Metas diárias' }),
      h('div', { class: 'profile-grid-2' },
        profileField({
          id: 'pf-kcal', label: 'Calorias / dia', unit: 'kcal', placeholder: 'Ex.: 2400',
          value: d.kcal, error: profileErrors.kcal, disabled: fieldsDisabled,
          onChange: function (v) { d.kcal = v; delete profileErrors.kcal; markProfileDraftDirty(); },
        }),
        profileField({
          id: 'pf-protein', label: 'Proteína / dia', unit: 'g', placeholder: 'Ex.: 150',
          value: d.protein, error: profileErrors.protein, disabled: fieldsDisabled,
          onChange: function (v) { d.protein = v; delete profileErrors.protein; markProfileDraftDirty(); },
        })),
      profileField({
        id: 'pf-water', label: 'Água / dia', unit: 'L', placeholder: 'Ex.: 3,0',
        value: d.waterL, error: profileErrors.waterL, disabled: fieldsDisabled,
        onChange: function (v) { d.waterL = v; delete profileErrors.waterL; markProfileDraftDirty(); },
      }),
      h('div', { class: 'profile-grid-2' },
        profileField({
          id: 'pf-carbs', label: 'Carboidratos', unit: 'g', optional: true, placeholder: 'Opcional',
          value: d.carbs, error: profileErrors.carbs, disabled: fieldsDisabled,
          onChange: function (v) { d.carbs = v; delete profileErrors.carbs; markProfileDraftDirty(); },
        }),
        profileField({
          id: 'pf-fat', label: 'Gorduras', unit: 'g', optional: true, placeholder: 'Opcional',
          value: d.fat, error: profileErrors.fat, disabled: fieldsDisabled,
          onChange: function (v) { d.fat = v; delete profileErrors.fat; markProfileDraftDirty(); },
        })));

    var footerActions = [];
    if (!readOnly) {
      footerActions.push(h('button', {
        type: 'button',
        class: 'btn-primary profile-save-btn',
        disabled: fieldsDisabled,
        'aria-busy': profileSubmitting ? 'true' : null,
        text: profileSubmitting ? 'Salvando perfil…' : (profileError ? 'Tentar novamente' : 'Salvar perfil'),
        onclick: function () { submitProfile(false); },
      }));
      footerActions.push(h('button', {
        type: 'button',
        class: 'btn-soft btn-block profile-redo-guide',
        disabled: fieldsDisabled,
        text: 'Refazer guia com o Shaping',
        onclick: function () { openOnboardingScreen(true); },
      }));
    }
    if (window.ShapePilot && hasFeature('pilotManagement')) {
      // Keep withdrawal accessible even when enrollment or the survey has closed.
      footerActions.push(h('button', {
        type: 'button', class: 'btn-soft btn-block', text: 'Permissões e pesquisa',
        onclick: openPilot,
      }));
    }

    var securitySection = (phase6 && hasFeature('changePassword') && typeof phase6.renderSecuritySection === 'function')
      ? phase6.renderSecuritySection()
      : null;

    var aiConnectSection = (phase6 && hasFeature('aiConnect') && typeof phase6.renderAiConnectSection === 'function')
      ? phase6.renderAiConnectSection()
      : null;

    var importSection = importUI ? importUI.renderEntry() : null;

    els.view.replaceChildren(
      h('section', { class: 'standalone-panel profile-panel', 'aria-label': 'Meu perfil' },
        head,
        loadingBanner,
        readOnlyBanner,
        noticeBanner,
        errBanner,
        objectiveSection,
        bodySection,
        routineSection,
        goalsSection,
        footerActions.length ? h('div', { class: 'standalone-actions' }, footerActions) : null,
        importSection,
        securitySection,
        aiConnectSection));
  }

  function submitProfile(isOnboarding) {
    if (profileSubmitting || !account || !profileDraft) return;
    if (S.profile && S.profile.supportsProfileWrite === false) return;
    var built = buildProfilePayload(profileDraft, isOnboarding);
    if (!built.ok) {
      if (isOnboarding) {
        forgetAnnouncement('app:field:*');
        onboardingErrors = built.errors;
        onboardingError = '';
      } else {
        forgetAnnouncement('app:field:*');
        profileErrors = built.errors;
        profileError = '';
      }
      var firstKey = Object.keys(built.errors)[0];
      haptic('error');
      say('alert', built.errors[firstKey]);
      if (isOnboarding) renderOnboarding(); else renderProfile();
      nudge(els.view.querySelector('.standalone-panel'));
      return;
    }

    if (!C.isSubmissionId(profileSubmitId)) {
      profileSubmitId = C.newSubmissionId();
    }
    var draftMode = isOnboarding ? 'onboarding' : 'profile';
    var bodyObj = Object.assign({ id: profileSubmitId }, built.payload);
    saveProfileDraftLocal(draftMode, isOnboarding ? onboardingStep : 1);

    if (navigator.onLine === false) {
      var offMsg = 'Sem conexão para salvar o perfil. Seu rascunho foi guardado neste dispositivo; tente novamente quando a internet voltar.';
      if (isOnboarding) { forgetAnnouncement('app:onboardingError'); onboardingError = offMsg; renderOnboarding(); }
      else { forgetAnnouncement('app:profileError'); profileError = offMsg; renderProfile(); }
      haptic('error');
      say('alert', offMsg);
      return;
    }

    var owner = account;
    setProfileSubmitting(true);
    if (isOnboarding) {
      onboardingError = '';
      onboardingErrors = {};
      renderOnboarding();
    } else {
      profileError = '';
      profileErrors = {};
      profileNotice = '';
      renderProfile();
    }
    say('thinking', 'Salvando seu perfil…');

    var generation = sessionGen;
    standaloneRequest('profile', 'PUT', JSON.stringify(bodyObj), owner).then(function (res) {
      if (!currentCatalogOwner(owner, generation)) return;
      setProfileSubmitting(false);
      if (!res || res.ok !== true) {
        var uncMsg = 'Não foi possível confirmar o salvamento do perfil. Tente novamente sem alterar os dados.';
        if (isOnboarding) { forgetAnnouncement('app:onboardingError'); onboardingError = uncMsg; renderOnboarding(); }
        else { forgetAnnouncement('app:profileError'); profileError = uncMsg; renderProfile(); }
        haptic('error');
        say('alert', uncMsg);
        return;
      }
      S.profile = res;
      profileState = 'ready';
      profileSubmitId = '';
      profileDraft = draftFromProfile(res);
      profileDraftDirty = false;
      clearProfileDraftLocal(draftMode);
      if (isOnboarding) clearPendingDismissLocal();
      nutritionCache = { owner: '', raw: null };
      syncCatalogGoalFromProfile();
      haptic('success');
      if (isOnboarding) {
        onboardingStep = 1;
        onboardingError = '';
        onboardingErrors = {};
        showForm();
        say('happy', 'Tudo pronto! Seu perfil e suas metas estão salvos.');
        if (Avatar && Avatar.pulse) Avatar.pulse('celebrate');
        choreograph('proud');
      } else {
        profileError = '';
        profileErrors = {};
        forgetAnnouncement('app:profileNotice');
        profileNotice = usesAccountHistory() ? 'Perfil salvo.' : 'Perfil salvo na planilha.';
        renderSessionControls();
        renderProfile();
        say('happy', usesAccountHistory() ? 'Perfil atualizado!' : 'Perfil atualizado na planilha!');
        if (Avatar && Avatar.pulse) Avatar.pulse('celebrate');
      }
    }).catch(function (err) {
      if (!currentCatalogOwner(owner, generation)) return;
      setProfileSubmitting(false);
      if (handleSessionError(err)) return;
      var msg;
      if (err && err.status === 503 && err.code === 'profile_write_unsupported') {
        if (S.profile) S.profile.supportsProfileWrite = false;
        else S.profile = { supportsProfileWrite: false };
        msg = 'A planilha ainda não suporta edição de perfil (@12). Tente novamente após atualizar para @13.';
      } else if (err && err.status === 400 && err.code === 'invalid_profile') {
        profileSubmitId = '';
        saveProfileDraftLocal(draftMode, isOnboarding ? onboardingStep : 1);
        msg = (Array.isArray(err.errors) && err.errors.length)
          ? 'Confira os dados informados: ' + err.errors.map(function (e) { return e.message || e; }).join(' · ')
          : 'Algum campo do perfil está fora do limite permitido. Confira e tente novamente.';
      } else if (err && err.status === 409) {
        profileSubmitId = '';
        saveProfileDraftLocal(draftMode, isOnboarding ? onboardingStep : 1);
        msg = 'Houve um conflito ao salvar o perfil. Tente novamente para gerar uma nova tentativa.';
      } else if (err && err.status === 422) {
        profileSubmitId = '';
        saveProfileDraftLocal(draftMode, isOnboarding ? onboardingStep : 1);
        msg = 'Os dados do perfil foram recusados. Confira os valores e tente novamente.';
      } else if (navigator.onLine === false) {
        msg = 'Sem conexão para salvar o perfil. Seu rascunho foi guardado neste dispositivo; tente novamente quando a internet voltar.';
      } else if (err && err.status === 503) {
        msg = 'Não foi possível confirmar o salvamento. Seu rascunho está salvo. Toque em "Tentar novamente" sem alterar os dados.';
      } else {
        msg = 'Não foi possível salvar o perfil agora. Seu rascunho está guardado — tente novamente.';
      }
      if (isOnboarding) { forgetAnnouncement('app:onboardingError'); onboardingError = msg; renderOnboarding(); }
      else { forgetAnnouncement('app:profileError'); profileError = msg; renderProfile(); }
      haptic('error');
      say('alert', msg);
    });
  }

  function clearStandaloneNutrition() {
    nutritionCache = { owner: '', raw: null };
    nutritionLoad = null;
    nutritionState = 'idle';
    nutritionError = null;
    nutritionReqSeq++;
    nutritionGen++;
    nutritionSubmitting = false;
    nutritionStatusNotice = '';
    notifyUpdateGuard();
  }

  function clearNutritionStatusNotice() {
    if (!nutritionStatusNotice) return;
    nutritionStatusNotice = '';
    var noticeEl = els.view && els.view.querySelector ? els.view.querySelector('.standalone-nutrition-status') : null;
    if (noticeEl && noticeEl.parentNode) noticeEl.parentNode.removeChild(noticeEl);
  }

  function syncStandaloneConnection() {
    if (!sessionControls) return;
    var text = standaloneOffline
      ? 'Ficha offline · rascunho neste dispositivo'
      : (S.view === 'food' ? 'Refeição' : 'Treino');
    var statusEl = sessionControls.querySelector('.standalone-connection');
    if (statusEl) statusEl.textContent = text;
    var liveEl = sessionControls.querySelector('.standalone-connection-live');
    if (liveEl) liveEl.textContent = text;
  }

  function applyNutritionCatalog(raw) {
    var merged = Object.assign({}, raw);
    delete merged.view;
    var normalized = C.normalizeCatalog(merged, true);
    normalized.view = '';
    S.catalog = normalized;
    syncCatalogGoalFromProfile();
    canonicalizeFoodItems();
  }

  function ensureStandaloneNutrition(force, silent) {
    if (!standalone || !account) return Promise.resolve({ ok: false, stale: true });
    var owner = account;
    var sGen = sessionGen;
    var day = C.todayIn(S.catalog.tz);
    if (!force && !silent && nutritionLoad && nutritionLoad.owner === owner &&
        nutritionLoad.session === sGen && nutritionLoad.gen === nutritionGen &&
        nutritionLoad.seq === nutritionReqSeq && nutritionLoad.day === day &&
        nutritionLoad.date === S.food.date) return nutritionLoad.request;
    if (!force && nutritionCache.owner === owner && nutritionCache.raw) {
      applyNutritionCatalog(nutritionCache.raw);
      nutritionState = 'ready';
      nutritionError = null;
      return Promise.resolve({ ok: true, stale: false });
    }
    if (navigator.onLine === false) {
      if (silent) return Promise.resolve({ ok: false, stale: false, status: 0, code: 'offline', message: 'offline' });
      nutritionState = 'error';
      nutritionError = {
        message: 'Sem conexão para carregar os alimentos e o saldo do dia. Verifique sua internet e tente novamente.',
        retryable: true,
      };
      if (S.view === 'food' && S.screen === 'form') {
        renderFood();
        updateMainForForm();
        updateMood();
      }
      return Promise.resolve({ ok: false, stale: false, status: 0, code: 'offline', message: 'offline' });
    }
    var reqId = ++nutritionReqSeq;
    var gen = nutritionGen;
    if (!silent) {
      nutritionState = 'loading';
      nutritionError = null;
      if (S.view === 'food' && S.screen === 'form') {
        renderFood();
        updateMainForForm();
        updateMood();
      }
    }
    var load = { owner: owner, session: sGen, gen: gen, seq: reqId, day: day, date: S.food.date };
    if (!silent) nutritionLoad = load;
    load.request = standaloneRequest('catalog?include=nutrition', 'GET', undefined, owner).then(function (response) {
      if (reqId !== nutritionReqSeq || !currentCatalogOwner(owner, sGen)) return { ok: false, stale: true };
      if (response && typeof response.account === 'string' && response.account && response.account !== owner) {
        handleSessionError({ status: 409, code: 'account' });
        return { ok: false, stale: false, handledAuth: true, status: 409, code: 'account', message: 'account mismatch' };
      }
      if (!response || !response.catalog) {
        if (silent) {
          if (nutritionState === 'ready') nutritionState = 'idle';
          return { ok: false, stale: false, status: 0, code: 'invalid_catalog', message: 'invalid catalog response' };
        }
        nutritionState = 'error';
        nutritionError = {
          message: 'Não foi possível carregar os alimentos agora. Tente novamente.',
          retryable: true,
        };
        if (S.view === 'food' && S.screen === 'form') {
          renderFood();
          updateMainForForm();
          updateMood();
        }
        return { ok: false, stale: false, status: 0, code: 'invalid_catalog', message: 'invalid catalog response' };
      }
      if (gen !== nutritionGen) {
        // A write or newer workout catalog overtook this response.
        // Never replace it with the workout embedded in a previous food read.
        return ensureStandaloneNutrition(true, silent);
      }
      nutritionCache = { owner: owner, raw: response.catalog, loadedAt: nowMs(), asOf: response.catalog.today };
      nutritionState = 'ready';
      nutritionError = null;
      applyNutritionCatalog(response.catalog);
      if (S.view === 'food' && S.screen === 'form') {
        if (silent) {
          syncNutrition();
          updateMainForForm();
        } else {
          renderFood();
          updateMainForForm();
          updateMood();
        }
      }
      return { ok: true, stale: false };
    }).catch(function (err) {
      if (reqId !== nutritionReqSeq || !currentCatalogOwner(owner, sGen)) return { ok: false, stale: true };
      if (handleSessionError(err)) {
        return { ok: false, stale: false, handledAuth: true, status: err.status, code: err.code || '', message: err.message || 'auth' };
      }
      if (silent) {
        if (nutritionState === 'ready') nutritionState = 'idle';
        return {
          ok: false,
          stale: false,
          status: (err && typeof err.status === 'number') ? err.status : 0,
          code: (err && typeof err.code === 'string') ? err.code : '',
          message: (err && err.message) ? String(err.message) : 'nutrition_reload_failed',
        };
      }
      nutritionState = 'error';
      if (navigator.onLine === false) {
        nutritionError = {
          message: 'Sem conexão para carregar os alimentos e o saldo do dia. Verifique sua internet e tente novamente.',
          retryable: true,
        };
      } else if (err && err.status >= 500) {
        nutritionError = {
          message: 'Não foi possível carregar os alimentos agora. O servidor está temporariamente indisponível.',
          retryable: true,
        };
      } else {
        nutritionError = {
          message: 'Não foi possível carregar os alimentos agora. A resposta demorou ou falhou — tente novamente.',
          retryable: true,
        };
      }
      if (S.view === 'food' && S.screen === 'form') {
        renderFood();
        updateMainForForm();
        updateMood();
      }
      return {
        ok: false,
        stale: false,
        status: (err && typeof err.status === 'number') ? err.status : 0,
        code: (err && typeof err.code === 'string') ? err.code : '',
        message: (err && err.message) ? String(err.message) : 'nutrition_reload_failed',
      };
    }).finally(function () {
      if (nutritionLoad === load) nutritionLoad = null;
    });
    return load.request;
  }

  function showNutritionReviewError(message) {
    if (!els.review) return;
    var existing = els.review.querySelector('.standalone-nutrition-error');
    if (existing) {
      existing.textContent = message;
    } else {
      var alertEl = h('p', { class: 'standalone-nutrition-error', role: 'alert', text: message });
      var facts = els.review.querySelector('.facts');
      if (facts && facts.parentNode === els.review) els.review.insertBefore(alertEl, facts);
      else els.review.appendChild(alertEl);
    }
    haptic('error');
    say('alert', message);
  }

  function clearNutritionReviewError() {
    if (!els.review) return;
    var existing = els.review.querySelector('.standalone-nutrition-error');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  }

  function unconfirmedNutrition(kind) {
    var subject = kind === 'water' ? 'a água' : 'a refeição';
    return 'Não foi possível confirmar ' + subject + '. O envio pode já ter sido gravado. ' +
      'Confira o saldo antes de tentar novamente sem alterar os dados, para evitar duplicidade.';
  }

  function submitStandaloneNutrition(kind, json) {
    if (nutritionSubmitting || !currentCatalogOwner(account, sessionGen)) return;
    if (standaloneBusy) {
      showNutritionReviewError('Aguarde a sincronização de treinos terminar antes de salvar.');
      return;
    }
    var r = kind === 'water' ? buildWaterState() : build();
    var id = kind === 'water' ? currentWaterId() : currentId();
    var p = r.args ? serializePayload(kind, r.args, id) : null;
    if (!p || !p.ok || p.json !== json) {
      showForm();
      if (kind === 'water') goWaterReview();
      else goReview();
      return;
    }
    if (kind === 'food') saveDraft();
    if (navigator.onLine === false) {
      showNutritionReviewError(kind === 'water'
        ? 'Sem conexão para registrar a água. Verifique sua internet e tente novamente.'
        : 'Sem conexão para salvar a refeição. Seu rascunho continua salvo neste dispositivo; tente novamente quando a internet voltar.');
      return;
    }

    var owner = account;
    var endpoint = kind === 'water' ? 'water' : 'meals';
    var submittedSession = sessionGen;
    var retryLabel = kind === 'water' ? 'Salvar água' : 'Salvar refeição';
    nutritionSubmitting = true;
    setStandaloneBusy(true);
    nutritionGen++;
    clearNutritionReviewError();
    setMainActive(false);
    if (els.dockPrimary) {
      els.dockPrimary.textContent = kind === 'water' ? 'Salvando água…' : 'Salvando refeição…';
      els.dockPrimary.setAttribute('aria-busy', 'true');
    }
    if (els.dockSecondary) els.dockSecondary.disabled = true;
    say('thinking', kind === 'water' ? 'Salvando água…' : 'Salvando refeição…');

    standaloneRequest(endpoint, 'POST', p.json, owner).then(function (result) {
      if (!currentCatalogOwner(owner, submittedSession)) return;
      nutritionSubmitting = false;
      setStandaloneBusy(false);
      if (els.dockSecondary) els.dockSecondary.disabled = false;
      if (els.dockPrimary) els.dockPrimary.removeAttribute('aria-busy');

      if (!result || result.status !== 'saved') {
        setMain('Tentar novamente', function () { submitStandaloneNutrition(kind, p.json); });
        showNutritionReviewError(unconfirmedNutrition(kind));
        return;
      }

      nutritionCache = { owner: '', raw: null };
      nutritionGen++;
      invalidateProgress();
      if (kind === 'water') {
        if (r.args.date === S.today && S.catalog) {
          if (!S.catalog.day) S.catalog.day = { kcal: null, protein: null, carbs: null, fat: null, water: null };
          if (r.args.waterDeltaL !== undefined && S.catalog.day.water !== null) {
            S.catalog.day.water = Math.round((S.catalog.day.water + r.args.waterDeltaL) * 100) / 100;
          } else if (r.args.waterL !== undefined) {
            S.catalog.day.water = Math.round(r.args.waterL * 100) / 100;
          }
        }
        S.food.waterAdd = 0;
        S.food.waterId = '';
        S.food.waterLegacyL = null;
        S.food.waterRestored = false;
      } else {
        if (store) store.saveLastMeal(r.args);
        S.food.items = [];
        S.food.id = C.newSubmissionId();
        if (store && ownsDraftVersion(S.food, true)) store.clearFood();
        rememberDraft(S.food, true);
        if (voiceBanner && voiceBanner.view === 'food') voiceBanner = null;
      }
      var savedLabel = (kind === 'water' ? 'Água' : 'Refeição') + ' salva';
      nutritionStatusNotice = savedLabel + (usesAccountHistory() ? '' : ' na planilha') + ' em ' + C.shortDate(r.args.date) + '.';
      showForm();
      haptic('success');
      say('happy', nutritionStatusNotice);
      ensureStandaloneNutrition(true, true);
    }).catch(function (err) {
      if (!currentCatalogOwner(owner, submittedSession)) return;
      nutritionSubmitting = false;
      setStandaloneBusy(false);
      if (els.dockSecondary) els.dockSecondary.disabled = false;
      if (els.dockPrimary) els.dockPrimary.removeAttribute('aria-busy');

      if (handleSessionError(err)) return;

      var nextJson = p.json;
      var msg;
      if (err && err.status === 409) {
        // Divergent body for the same submission ID: rotate ID so a subsequent attempt is clean.
        if (kind === 'water') S.food.waterId = C.newSubmissionId();
        else { S.food.id = C.newSubmissionId(); saveDraft(); }
        var rotated = serializePayload(kind, r.args, kind === 'water' ? S.food.waterId : S.food.id);
        if (rotated && rotated.ok) nextJson = rotated.json;
        msg = 'Este código de envio já foi usado com outros dados. Confira o saldo antes de reenviar para evitar duplicidade.';
      } else if (err && standRejectStatus(err.status)) {
        if (err.code === 'sheet_rejected') {
          if (kind === 'water') S.food.waterId = C.newSubmissionId();
          else { S.food.id = C.newSubmissionId(); saveDraft(); }
          var fresh = serializePayload(kind, r.args, kind === 'water' ? S.food.waterId : S.food.id);
          if (fresh && fresh.ok) nextJson = fresh.json;
        }
        if (err.status === 413) {
          msg = 'O envio passou do limite de tamanho permitido. Divida a refeição em duas partes e tente novamente.';
        } else if (err.code === 'sheet_rejected') {
          msg = (usesAccountHistory() ? 'O servidor' : 'A planilha') + ' recusou este registro. Volte para conferir os itens e tente novamente.';
        } else {
          msg = 'Os dados deste envio foram recusados pelo servidor. Volte para revisar e tente novamente.';
        }
      } else if (navigator.onLine === false) {
        msg = kind === 'water'
          ? 'Sem conexão para registrar a água. Verifique sua internet e tente novamente.'
          : 'Sem conexão. Seu rascunho foi preservado; tente novamente quando a internet voltar.';
      } else {
        msg = unconfirmedNutrition(kind);
      }

      var btnLabel = (err && (err.status === 409 || standRejectStatus(err.status))) ? retryLabel : 'Tentar novamente';
      setMain(btnLabel, function () { submitStandaloneNutrition(kind, nextJson); });
      showNutritionReviewError(msg);
    });
  }
  var exerciseHistoryCache = Object.create(null);
  var historyReqSeq = 0;
  // Bumped on every cache clear (save/undo/account change). A request that
  // started under an older generation must not repopulate the cache.
  var historyCacheGen = 0;
  var historySheetOpen = false;
  var historyActiveName = '';

  function historyCacheKey(owner, name) {
    return owner + '\0' + C.fold(name);
  }

  /** The import screens disable their actions while offline. */
  function refreshImportScreens() {
    if (!importUI || !hasFeature('workoutImport')) return;
    if (S.screen === 'import') importUI.render();
    else if (S.screen === 'profile') renderProfile();
  }

  function clearExerciseHistoryCache() {
    exerciseHistoryCache = Object.create(null);
    historyCacheGen++;
  }

  function resetExerciseHistoryState() {
    historySheetOpen = false;
    historyActiveName = '';
    historyReqSeq++;
  }

  function historyExerciseOptions(currentName) {
    var out = [];
    var seen = Object.create(null);
    function add(name) {
      var trimmed = String(name || '').trim();
      if (!trimmed) return;
      var k = C.fold(trimmed);
      if (seen[k]) return;
      seen[k] = true;
      out.push(trimmed);
    }
    if (S.catalog && S.workout.session) {
      cards().forEach(function (card) { add(card.name); });
    }
    if (S.catalog && Array.isArray(S.catalog.ex)) {
      S.catalog.ex.forEach(function (ex) { add(ex && ex.name); });
    }
    if (currentName) add(currentName);
    return out;
  }

  function formatHistoryDate(iso) {
    if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return String(iso || '');
    var label = C.weekday(iso) + ', ' + C.shortDate(iso);
    if (S.today && iso.slice(0, 4) !== S.today.slice(0, 4)) label += '/' + iso.slice(0, 4);
    return label;
  }

  function formatHistoryWorkSet(row) {
    var hasKg = typeof row.kg === 'number' && Number.isFinite(row.kg);
    var hasReps = typeof row.reps === 'number' && Number.isFinite(row.reps);
    if (hasKg && hasReps) return C.formatBR(row.kg) + ' kg × ' + row.reps;
    if (hasKg) return C.formatBR(row.kg) + ' kg';
    if (hasReps) return plural(row.reps, 'rep', 'reps');
    return '—';
  }

  function topSetSummary(work) {
    var best = null;
    work.forEach(function (row) {
      if (!row || row.type === 'dropset' || typeof row.kg !== 'number' || !Number.isFinite(row.kg)) return;
      var reps = typeof row.reps === 'number' && Number.isFinite(row.reps) ? row.reps : -1;
      if (!best || row.kg > best.kg || (row.kg === best.kg && reps > best.reps)) {
        best = { kg: row.kg, reps: reps };
      }
    });
    if (!best) return '';
    return best.reps >= 0
      ? 'topo ' + C.formatBR(best.kg) + ' kg × ' + best.reps
      : 'topo ' + C.formatBR(best.kg) + ' kg';
  }

  function historySummaryText(sessions) {
    var countText = sessions.length === 1
      ? '1 sessão registrada'
      : 'Últimas ' + sessions.length + ' sessões';
    var maxKg = null;
    sessions.forEach(function (session) {
      var work = Array.isArray(session.work) ? session.work : [];
      work.forEach(function (row) {
        if (row && row.type !== 'dropset' && typeof row.kg === 'number' && Number.isFinite(row.kg)) {
          if (maxKg === null || row.kg > maxKg) maxKg = row.kg;
        }
      });
    });
    return maxKg !== null ? countText + ' · maior carga: ' + C.formatBR(maxKg) + ' kg' : countText;
  }

  /** The quiet "Hevy"/"Strong" seal of an imported record. */
  function importBadge(source) {
    var label = window.ShapeImportUI ? window.ShapeImportUI.sourceLabel(source) : '';
    return label ? h('span', { class: 'import-tag', text: label }) : null;
  }

  function renderHistoryBody(bodyEl, state, onRetry) {
    if (state.kind === 'loading') {
      bodyEl.setAttribute('aria-busy', 'true');
      bodyEl.replaceChildren(
        h('div', { class: 'history-state history-loading', role: 'status' },
          h('p', { class: 'history-state-text', text: 'Carregando histórico…' })));
      return;
    }
    bodyEl.removeAttribute('aria-busy');
    if (state.kind === 'empty') {
      bodyEl.replaceChildren(
        h('div', { class: 'history-state history-empty', role: 'status' },
          h('p', { class: 'history-state-title', text: 'Sem histórico anterior' }),
          h('p', { class: 'history-state-text', text: 'Nenhuma sessão registrada para este exercício até agora.' })));
      return;
    }
    if (state.kind === 'error') {
      var retryBtn = state.retryable
        ? h('button', {
          type: 'button',
          class: 'btn-soft history-retry',
          text: 'Tentar novamente',
          onclick: onRetry,
        })
        : null;
      bodyEl.replaceChildren(
        h('div', { class: 'history-state history-error', role: 'alert' },
          h('p', { class: 'history-state-text', text: state.message }),
          retryBtn));
      return;
    }
    var sessions = state.sessions;
    var list = h('ol', { class: 'history-list', role: 'list' }, sessions.map(function (session) {
      var work = Array.isArray(session.work) ? session.work : [];
      var top = topSetSummary(work);
      var meta = plural(work.length, 'série', 'séries') + (top ? ' · ' + top : '');
      var setsEl = work.length
        ? h('ul', { class: 'history-sets', role: 'list' }, work.map(function (row, idx) {
          var hasRir = typeof row.rir === 'number' && Number.isFinite(row.rir);
          return h('li', { class: 'history-set' },
            h('span', { class: 'history-set-index', text: 'S' + (idx + 1) }),
            h('span', { class: 'history-set-value', text: formatHistoryWorkSet(row) + (C.techniqueLabel(row) ? ' · ' + C.techniqueLabel(row) : '') }),
            hasRir ? h('span', { class: 'history-set-rir', text: 'RIR ' + C.formatBR(row.rir) }) : null);
        }))
        : h('p', { class: 'history-empty-sets', text: 'Sem séries registradas' });
      return h('li', { class: 'history-session' },
        h('div', { class: 'history-session-head' },
          h('strong', { class: 'history-date', text: formatHistoryDate(session.date) }),
          importBadge(session.source),
          h('span', { class: 'history-session-meta', text: meta })),
        session.supersetWith ? h('small', { text: 'Supersérie com ' + session.supersetWith }) : null,
        setsEl);
    }));
    bodyEl.replaceChildren(
      h('p', { class: 'history-summary', text: historySummaryText(sessions) }),
      list);
  }

  function openExerciseHistory(exerciseName) {
    if (!standalone || !account) return;
    var initial = String(exerciseName || '').trim();
    if (!initial) return;
    var options = historyExerciseOptions(initial);
    var selectEl = h('select', {
      id: 'history-exercise-select',
      class: 'history-select',
      'aria-label': 'Escolher exercício',
      onchange: function () { load(selectEl.value, false); },
    }, options.map(function (name) {
      return h('option', { value: name, text: name });
    }));
    selectEl.value = initial;
    var closeBtn = h('button', {
      type: 'button',
      class: 'btn-text history-close',
      text: 'Fechar',
      onclick: closeSheet,
    });
    var bodyEl = h('div', { class: 'history-body', 'aria-live': 'polite' });
    var wrapper = h('div', { class: 'sheet-col history-sheet' },
      h('div', { class: 'history-toolbar' }, selectEl, closeBtn),
      bodyEl);

    openSheet('Histórico', wrapper, selectEl);
    historySheetOpen = true;

    function onRetry() {
      var titleEl = $('sheet-title');
      if (titleEl && typeof titleEl.focus === 'function') titleEl.focus();
      load(historyActiveName, true);
    }

    function load(name, force) {
      var target = String(name || '').trim();
      if (!target || !account) return;
      var owner = account, generation = sessionGen;
      var reqId = ++historyReqSeq;
      var gen = historyCacheGen;
      historyActiveName = target;
      selectEl.value = target;
      var cacheKey = historyCacheKey(owner, target);
      if (!force && Object.prototype.hasOwnProperty.call(exerciseHistoryCache, cacheKey)) {
        var cachedSessions = exerciseHistoryCache[cacheKey];
        renderHistoryBody(bodyEl, cachedSessions.length
          ? { kind: 'ready', sessions: cachedSessions }
          : { kind: 'empty' }, onRetry);
        return;
      }
      if (navigator.onLine === false) {
        renderHistoryBody(bodyEl, {
          kind: 'error',
          message: 'Sem conexão para consultar o histórico. Verifique sua internet e tente novamente.',
          retryable: true,
        }, onRetry);
        return;
      }
      renderHistoryBody(bodyEl, { kind: 'loading' }, onRetry);
      var path = 'exercises/history?name=' + encodeURIComponent(target) + '&limit=' + EXERCISE_HISTORY_LIMIT;
      standaloneRequest(path, 'GET', undefined, owner).then(function (data) {
        if (reqId !== historyReqSeq || !historySheetOpen || !S.sheetOpen || !currentCatalogOwner(owner, generation)) return;
        if (!data || !Array.isArray(data.sessions)) {
          renderHistoryBody(bodyEl, {
            kind: 'error',
            message: 'Não foi possível carregar o histórico agora. Tente novamente.',
            retryable: true,
          }, onRetry);
          return;
        }
        if (gen !== historyCacheGen) {
          // A save/undo settled while this request was in flight: the
          // response may predate it. Discard and refetch fresh data.
          load(target, true);
          return;
        }
        exerciseHistoryCache[cacheKey] = data.sessions;
        renderHistoryBody(bodyEl, data.sessions.length
          ? { kind: 'ready', sessions: data.sessions }
          : { kind: 'empty' }, onRetry);
      }).catch(function (err) {
        if (reqId !== historyReqSeq || !historySheetOpen || !S.sheetOpen || !currentCatalogOwner(owner, generation)) return;
        if (handleSessionError(err)) return;
        if (err && err.status === 404) {
          renderHistoryBody(bodyEl, {
            kind: 'error',
            message: 'Este exercício não foi encontrado no seu histórico.',
            retryable: false,
          }, onRetry);
          return;
        }
        if (err && err.status === 400) {
          renderHistoryBody(bodyEl, {
            kind: 'error',
            message: 'Não foi possível consultar este exercício.',
            retryable: false,
          }, onRetry);
          return;
        }
        if (err && err.status >= 500) {
          renderHistoryBody(bodyEl, {
            kind: 'error',
            message: 'Não foi possível carregar o histórico agora. O servidor está temporariamente indisponível.',
            retryable: true,
          }, onRetry);
          return;
        }
        if (navigator.onLine === false) {
          renderHistoryBody(bodyEl, {
            kind: 'error',
            message: 'Sem conexão para consultar o histórico. Verifique sua internet e tente novamente.',
            retryable: true,
          }, onRetry);
          return;
        }
        renderHistoryBody(bodyEl, {
          kind: 'error',
          message: 'Não foi possível carregar o histórico agora. A resposta demorou ou falhou — tente novamente.',
          retryable: true,
        }, onRetry);
      });
    }

    load(initial, false);
  }

  function localRead(key) {
    try { return storage ? JSON.parse(storage.getItem(key)) : null; }
    catch (e) { return null; }
  }

  function localWrite(key, value) {
    try {
      if (!storage) return false;
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) { return false; }
  }

  function pendingKey() { return 'shape-standalone:pending:v1:' + encodeURIComponent(account); }

  function queuePrefix() { return 'shape-standalone:queue:v1:' + encodeURIComponent(account) + ':'; }

  function pendingStorageKey(entry) { return entry.queued ? queuePrefix() + entry.id : pendingKey(); }

  function readEntry(key) {
    var saved = localRead(key);
    if (!saved || !C.isSubmissionId(saved.id) || typeof saved.json !== 'string') return null;
    saved.queued = key !== pendingKey();
    if (saved.queued && key !== pendingStorageKey(saved)) return null;
    try {
      var payload = JSON.parse(saved.json);
      return payload && payload.id === saved.id && payload.args &&
        typeof payload.args.date === 'string' && typeof payload.args.session === 'string' ? saved : null;
    } catch (e) { return null; }
  }

  function readPending() {
    var legacy = readEntry(pendingKey());
    if (legacy) return legacy;
    var entries = [];
    try {
      for (var i = 0; storage && i < storage.length; i++) {
        var key = storage.key(i);
        if (key && key.indexOf(queuePrefix()) === 0) {
          var entry = readEntry(key);
          if (entry) entries.push(entry);
        }
      }
    } catch (e) { /* Storage unavailable. */ }
    // Items waiting for a decision (conflict, two versions) never hold back items ready to send.
    return entries.sort(function (a, b) {
      return Number(needsDecision(a)) - Number(needsDecision(b)) || a.created - b.created;
    })[0] || null;
  }

  function needsDecision(entry) { return !!(entry.conflict || entry.held); }

  /** Whether a workout draft still holds exactly what a queued entry sends (same id and payload). */
  function draftSends(d, entry) {
    if (!d || !entry || d.id !== entry.id || !Array.isArray(d.cards)) return false;
    try {
      var built = C.buildWorkout({ date: d.date, session: d.session, complete: !!d.complete, cards: d.cards }, S.catalog, { today: S.today });
      var payload = built && built.args ? serializePayload('workout', built.args, d.id) : null;
      return !!payload && payload.json === entry.json;
    } catch (e) { return false; }
  }

  function resumeQueue(offline) {
    if (standaloneBusy || !currentCatalogOwner(account, sessionGen)) return;
    pending = readPending();
    if (!pending) return;
    if (pending.conflict) showPending('conflict');
    else if (pending.held) showPending('divergent');
    else if (!pending.queued) {
      showPending('uncertain');
      if (!offline) checkPending();
    } else if (offline || navigator.onLine === false) showPending('waiting');
    else savePending();
  }

  function standaloneRequest(path, method, body, owner, cacheMode) {
    var headers = {};
    var requestGeneration = sessionGen;
    var signingOut = path === 'session' && method === 'DELETE';
    var signoutSnapshot = signingOut && localRead(sessionKey);
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (owner) headers['X-Shape-Account'] = owner;
    var abort = typeof AbortController === 'function' ? new AbortController() : null;
    var timer;
    var timeout = new Promise(function (_, reject) {
      timer = setTimeout(function () {
        if (abort) abort.abort();
        reject(new Error('timeout'));
      }, 35000);
    });
    var request = Promise.resolve().then(function () {
      // A login can change between the gesture / online event and this microtask.
      if (signingOut && (requestGeneration !== sessionGen ||
          !sameSessionOwner(signoutSnapshot, localRead(sessionKey)))) throw new Error('stale session');
      if (owner && (method !== 'GET' || path.indexOf('workouts/') === 0) &&
          !currentCatalogOwner(owner, requestGeneration)) throw new Error('stale session');
      return fetch('/api/' + path, {
        method: method, credentials: 'same-origin', cache: cacheMode || 'no-store',
        headers: headers, body: body, signal: abort ? abort.signal : undefined,
      });
    }).then(function (res) {
      if (!res.ok) {
        var parseErr = typeof res.json === 'function'
          ? Promise.resolve().then(function () { return res.json(); }).catch(function () { return null; })
          : Promise.resolve(null);
        return parseErr.then(function (data) {
          var error = new Error('HTTP ' + res.status);
          error.status = res.status;
          if (data && typeof data.code === 'string') error.code = data.code;
          else if (data && typeof data.error === 'string') error.code = data.error;
          if (data && Array.isArray(data.errors)) error.errors = data.errors;
          throw error;
        });
      }
      return method === 'DELETE' ? null : res.json();
    });
    return Promise.race([request, timeout]).then(function (result) {
      clearTimeout(timer);
      return result;
    }, function (error) {
      clearTimeout(timer);
      throw error;
    });
  }

  /* screen reader announcements ------------------------------------------------------------- */

  var announcerKeys = Object.create(null);
  var announcerTimer = null;
  var announcerPending = ''; // text waiting for the repeat timer
  var announcerBatch = null; // messages spoken in the current tick
  var announcerScreen = '';

  /** The fixed live region of index.html (created empty if an older page lacks it). */
  function announcerEl() {
    var el = document.getElementById('sr-announcer');
    if (!el && document.body && typeof document.body.appendChild === 'function') {
      el = h('div', { id: 'sr-announcer', class: 'sr-only', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' });
      document.body.appendChild(el);
    }
    return el;
  }

  /**
   * Empties the region and forgets every slot: on a screen change and when the session locks, so
   * nothing (an invite code, a member's name) stays in the page for the next screen or account.
   */
  function resetAnnouncer() {
    announcerKeys = Object.create(null);
    if (announcerTimer) { clearTimeout(announcerTimer); announcerTimer = null; }
    announcerPending = '';
    announcerBatch = null;
    announcerScreen = S.screen;
    var el = document.getElementById('sr-announcer');
    if (el) el.textContent = '';
  }

  /**
   * Forgets one slot, so its next text is spoken even when it is the same as before. Called when
   * a submit or an action starts: a second identical failure (or a second "Link copiado.") must
   * be read again, and local validations set the same error without a render in between.
   */
  function forgetAnnouncement(key) {
    if (!key) return;
    var k = String(key);
    if (k.charAt(k.length - 1) !== '*') { delete announcerKeys[k]; return; }
    var prefix = k.slice(0, -1); // 'app:field:*' forgets every field slot
    Object.keys(announcerKeys).forEach(function (slot) {
      if (slot.indexOf(prefix) === 0) delete announcerKeys[slot];
    });
  }

  /** A field error under its input: no live role (the form is redrawn), spoken once instead. */
  function voiceErrorEl(text) {
    announce(text, 'app:voiceError');
    return h('p', { class: 'voice-error', text: text });
  }

  function fieldError(slot, text, id) {
    announce(text, 'app:field:' + slot);
    return text ? h('p', { id: id || undefined, class: 'field-error', text: text }) : null;
  }

  function joinAnnouncements(list) {
    return list.map(function (m, i) {
      return i < list.length - 1 && !/[.!?…:]$/.test(m) ? m + '.' : m;
    }).join(' ');
  }

  /** Writes the messages of this tick together; the same text as the region is cleared first. */
  function speakAnnouncement(msg, repeat) {
    var el = announcerEl();
    if (!el) return;
    if (!announcerBatch) {
      // One batch per tick (one render): its messages are read together. `before` is what the
      // region held (or was about to hold) when the tick began, so a batch that rebuilds the same
      // text is a repeat even when its first message alone differed.
      var batch = {
        msgs: announcerPending ? [announcerPending] : [],
        before: announcerPending || el.textContent,
        folding: !!announcerTimer,
        repeat: false,
      };
      announcerBatch = batch;
      Promise.resolve().then(function () { if (announcerBatch === batch) announcerBatch = null; });
    }
    var b = announcerBatch;
    b.repeat = b.repeat || repeat;
    if (b.msgs.indexOf(msg) < 0) b.msgs.push(msg);
    var text = joinAnnouncements(b.msgs);
    if (announcerTimer) { clearTimeout(announcerTimer); announcerTimer = null; announcerPending = ''; }
    // A repeat in flight (region cleared, write pending) takes this message along instead of
    // losing it or writing early over the clear; the same text again on purpose is cleared now
    // and written on the next tick so it is read again.
    if (b.folding || (b.repeat && text === b.before)) {
      el.textContent = '';
      scheduleAnnouncement(el, text);
      return;
    }
    if (el.textContent !== text) el.textContent = text;
  }

  function scheduleAnnouncement(el, text) {
    announcerPending = text;
    announcerTimer = setTimeout(function () {
      announcerTimer = null;
      announcerPending = '';
      el.textContent = text;
    }, 60);
  }

  /**
   * Speaks `text` through the one live region. The screens redraw their messages on every render,
   * so the visible paragraphs carry no role and call this instead.
   * - Without `key`: written only when it differs from what the region holds.
   * - With `key` (one per message slot, e.g. 'p6:createError'): called on every render with the
   *   slot's current text (or ''); only a change of that slot is spoken. A slot that went back to
   *   '' or was forgotten (forgetAnnouncement, at the start of a submit) speaks its text again even
   *   when it is the same as the region's: cleared, then written on the next tick.
   * - Several messages in the same tick are read together.
   */
  function announce(text, key) {
    if (announcerScreen !== S.screen) resetAnnouncer();
    var msg = text ? String(text) : '';
    if (key) {
      var slot = String(key);
      if ((announcerKeys[slot] || '') === msg) return;
      announcerKeys[slot] = msg;
    }
    if (!msg) return;
    speakAnnouncement(msg, !!key);
  }

  function standAuthFailure(error) { return error && (error.status === 401 || error.status === 403); }

  /**
   * The one session check of the PWA screens (phase 5/6, import, plan share, league challenges):
   * 401/403 (standAuthFailure) lock the app as an expired session, except a 403 `forbidden`, which
   * is a refused action on someone else's resource and stays with the screen; 409 `account` means
   * another account signed in on this device. Returns true when the session was handled here.
   */
  function handleSessionError(error) {
    if (!error) return false;
    if (error.status === 403 && error.code === 'forbidden') return false;
    if (account && !currentCatalogOwner(account, sessionGen)) return true;
    if (standAuthFailure(error)) {
      saveDraft();
      lockStandalone('A sessão expirou. Entre novamente para continuar.', true);
      return true;
    }
    if (error.status === 409 && error.code === 'account') {
      saveDraft();
      lockStandalone('A sessão mudou para outra conta. Entre novamente para abrir sua ficha.', true);
      return true;
    }
    return false;
  }
  function standRejectStatus(status) { return status === 400 || status === 413 || status === 415 || status === 422; }

  var authV4Timers = [];
  var authV4BlinkTimer = null;
  var authV4KeyHandler = null;

  function authV4ReducedMotion() {
    if (window.ShapeMotion && typeof window.ShapeMotion.enabled === 'function') {
      return !window.ShapeMotion.enabled();
    }
    try {
      if (typeof window.matchMedia === 'function') {
        return !!window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function cleanupAuthV4() {
    while (authV4Timers.length) clearTimeout(authV4Timers.pop());
    if (authV4BlinkTimer) {
      clearTimeout(authV4BlinkTimer);
      authV4BlinkTimer = null;
    }
    if (authV4KeyHandler && document && typeof document.removeEventListener === 'function') {
      document.removeEventListener('keydown', authV4KeyHandler);
      authV4KeyHandler = null;
    }
    if (document.body && document.body.classList) {
      document.body.classList.remove('is-auth-v4');
    }
  }

  function standalonePanel(title, message, control, coach) {
    // An online event can replace the view while the user is editing a new
    // draft. Never leave a stale modal above the sync/result screen.
    leaveTrainingFocus(false);
    if (S.sheetOpen && els.sheet.querySelector('.today-panel')) closeSheet();
    strollStop(true);
    cleanupAuthV4();
    leaveProgressPhotos();
    els.tabBar.hidden = true;
    els.dates.hidden = true;
    els.dock.hidden = true;
    els.review.hidden = true;
    els.review.replaceChildren();
    els.view.hidden = false;
    els.view.replaceChildren(h('section', { class: 'standalone-panel', 'aria-labelledby': 'standalone-title' },
      h('h1', { id: 'standalone-title', class: 'view-title', text: title }),
      h('p', { class: 'view-sub', role: 'status', text: message }), control));
    say('idle', coach || message);
  }

  function readLastUser() {
    try {
      var raw = localStorage.getItem(lastUserKey);
      return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    } catch (e) { return ''; }
  }

  function writeLastUser(slug) {
    if (!slug) return;
    try { localStorage.setItem(lastUserKey, slug); } catch (e) { /* storage unavailable */ }
  }

  function hasFeature(name) {
    if (!standalone || !standaloneCapabilities || !standaloneCapabilities.features ||
      standaloneCapabilities.features[name] !== true) {
      return false;
    }
    if (name === 'signup' || name === 'foodPortions' || name === 'rememberLogin' || name === 'rememberSignup') return true;
    if (name === 'voice') return !!V;
    if (name === 'photoMeal') return !!Photo;
    if (name === 'workoutImport') return !!importUI;
    if (name === 'planShare') return !!planShareUI;
    if (name === 'leagues' || name === 'leagueFeed' || name === 'planTemplates' || name === 'aiConnect' || name === 'changePassword') return !!phase6;
    return !!phase5;
  }

  function prepareSubScreen(screenName) {
    if (!standalone || !account || !S.catalog || S.catalog.view) return;
    if (S.screen === 'profile' && screenName !== 'profile' && phase6 && typeof phase6.clearAiConnectSecret === 'function') {
      phase6.clearAiConnectSecret();
    }
    userInteractedSinceBoot = true;
    stopRest(true);
    strollStop(true);
    cancelReview();
    if (standalone) resetStandaloneVoiceState(false);
    if (S.sheetOpen) closeSheet();
    if (screenName !== 'progress') leaveProgressPhotos();
    S.screen = screenName;
    resetAnnouncer();
    closeAccountMenu(false);
    S.sessionPickerOpen = false;
    detachSessionPickerKey();
    var keepBottomTabs = (screenName === 'progress' || screenName === 'leagues') && !(S.catalog && S.catalog.view);
    els.tabBar.hidden = !keepBottomTabs;
    els.dates.hidden = true;
    els.review.hidden = true;
    els.dockPrimary.hidden = true;
    els.dockSecondary.hidden = true;
    if (els.dockMic) els.dockMic.hidden = true;
    if (!keepBottomTabs) {
      els.dock.hidden = true;
    }
    els.view.hidden = false;
    renderSessionControls();
    syncVoiceDock();
    syncForm();
    if (screenName === 'progress') {
      say('idle', 'Seu histórico, constância e recordes.');
    } else if (screenName === 'plan_editor') {
      say('idle', 'Toque no exercício para ajustar séries e descanso.');
    } else if (screenName === 'leagues') {
      say('idle', 'Suas ligas mensais por disciplina e PRs.');
    }
    window.scrollTo(0, 0);
  }

  // A response can arrive before the storage event from another tab. Check the
  // shared owner before using the response, including on an authentication error.
  function currentCatalogOwner(owner, gen) {
    if (!owner || owner !== account || gen !== sessionGen) return false;
    var shared = localRead(sessionKey);
    if (ownsActiveStorage(shared)) return true;
    lockStandalone(shared && shared.account && shared.account !== owner
      ? 'A sessão mudou para outra conta. Entre novamente para abrir sua ficha.'
      : 'A sessão mudou. Entre para abrir sua ficha.', false);
    return false;
  }

  function reloadCatalogAfterPlanSave(owner, gen) {
    var expectedGen = typeof gen === 'number' ? gen : sessionGen;
    if (!owner || owner !== account || expectedGen !== sessionGen) {
      return Promise.resolve({ ok: false, stale: true });
    }
    var includeNut = nutritionState === 'ready' || (nutritionCache.owner === owner && !!nutritionCache.raw);
    var path = includeNut ? 'catalog?include=nutrition' : 'catalog';
    return standaloneRequest(path, 'GET', undefined, owner).then(function (response) {
      if (!currentCatalogOwner(owner, expectedGen)) {
        return { ok: false, stale: true };
      }
      if (response && typeof response.account === 'string' && response.account && response.account !== owner) {
        return { ok: false, stale: false, status: 409, code: 'account', message: 'account mismatch' };
      }
      if (!response || !response.catalog) {
        return { ok: false, stale: false, status: 0, code: 'invalid_catalog', message: 'invalid catalog response' };
      }
      var snapshot = { account: response.account || owner, catalog: standCatalog(response.catalog) };
      var normalized = C.normalizeCatalog(snapshot.catalog, true);
      workoutRefresh = null;
      invalidateWorkoutReads();
      persistRefreshedCatalog(snapshot);
      if (includeNut) {
        nutritionCache.owner = owner;
        nutritionCache.raw = response.catalog;
        applyNutritionCatalog(response.catalog);
        nutritionState = 'ready';
      } else {
        normalized.view = '';
        S.catalog = normalized;
        syncCatalogGoalFromProfile();
      }
      S.workout.forms = {};
      if (S.catalog.sessions.indexOf(S.workout.session) < 0) {
        S.workout.session = S.catalog.next || S.catalog.sessions[0] || '';
      }
      S.view = 'workout';
      return { ok: true, stale: false };
    }).catch(function (err) {
      if (!currentCatalogOwner(owner, expectedGen)) {
        return { ok: false, stale: true };
      }
      return {
        ok: false,
        stale: false,
        status: (err && typeof err.status === 'number') ? err.status : 0,
        code: (err && typeof err.code === 'string') ? err.code : '',
        message: (err && err.message) ? String(err.message) : 'catalog_reload_failed',
        err: err,
      };
    });
  }

  function invalidateNutritionCatalog(owner, gen) {
    if (owner && (owner !== account || (typeof gen === 'number' && gen !== sessionGen))) {
      return Promise.resolve({ ok: false, stale: true });
    }
    nutritionGen++;
    nutritionReqSeq++;
    nutritionLoad = null;
    nutritionCache = { owner: '', raw: null };
    if (standalone && account && navigator.onLine !== false) {
      return ensureStandaloneNutrition(true, true);
    }
    if (nutritionState === 'ready') {
      nutritionState = 'idle';
    }
    if (standalone && account && navigator.onLine === false) {
      return Promise.resolve({ ok: false, stale: false, status: 0, code: 'offline', message: 'offline' });
    }
    return Promise.resolve({ ok: true, stale: false });
  }

  function getDisplayName() {
    if (S.profile && typeof S.profile.displayName === 'string' && S.profile.displayName.trim()) {
      return S.profile.displayName.trim();
    }
    if (S.catalog && typeof S.catalog.client === 'string' && S.catalog.client.trim()) {
      return S.catalog.client.trim();
    }
    return '';
  }

  function setShareMascot(mood, text) {
    if (!text) return;
    if (rest.active || rest.alertActive) return;
    if (isStrollActive() || isVoiceActive()) return;
    var alias = { celebrate: 'happy', proud: 'happy', focus: 'focused', acknowledge: 'idle' };
    var mapped = alias[mood] || mood || 'happy';
    var validStates = (Avatar && Array.isArray(Avatar.STATES))
      ? Avatar.STATES
      : ['idle', 'focused', 'happy', 'alert', 'thinking'];
    var safeMood = validStates.indexOf(mapped) >= 0 ? mapped : 'happy';
    say(safeMood, text);
    if (mood === 'celebrate' && Avatar && typeof Avatar.pulse === 'function') {
      try { Avatar.pulse('celebrate'); } catch (e) { /* ignore */ }
    }
  }

  function openShareCard(model, triggerEl) {
    if (!ShareCard || typeof ShareCard.openShareModal !== 'function') return null;
    return ShareCard.openShareModal(model, {
      triggerEl: triggerEl || null,
      setMascot: setShareMascot,
    });
  }

  function extractWorkoutCardInput(args) {
    var a = args && typeof args === 'object' ? args : {};
    var exList = Array.isArray(a.exercises) ? a.exercises : [];
    var validSets = 0;
    var itemsForGroups = [];
    exList.forEach(function (ex) {
      if (!ex || typeof ex !== 'object') return;
      var cnt = Array.isArray(ex.work) ? ex.work.length : 0;
      validSets += cnt;
      if (cnt > 0 && ex.name) itemsForGroups.push({ name: ex.name, sets: cnt, group: cardGroup(ex.name) });
    });
    var groups = [];
    if (S.catalog && C && typeof C.muscleEntries === 'function') {
      var entries = C.muscleEntries(S.catalog, itemsForGroups, false);
      entries.forEach(function (entry) {
        if (entry && entry.group) groups.push(entry.group);
      });
    }
    return {
      session: a.session || '',
      date: a.date || (S.catalog && S.catalog.today) || '',
      complete: a.complete !== false,
      muscleGroups: groups,
      validSets: validSets,
      exercisesCount: exList.length,
      handle: account || '',
      displayName: getDisplayName(),
    };
  }

  var phase6 = null;
  var importUI = null;
  var planShareUI = null;
  var leagueChallengesUI = null;
  var phase5 = (standalone && window.ShapePhase5UI && typeof window.ShapePhase5UI.create === 'function')
    ? window.ShapePhase5UI.create({
      h: h,
      C: C,
      els: els,
      S: S,
      hasFeature: hasFeature,
      getAccount: function () { return account; },
      getDisplayName: getDisplayName,
      currentCatalogOwner: currentCatalogOwner,
      getSessionGen: function () { return sessionGen; },
      getPhase6: function () { return phase6; },
      standaloneRequest: standaloneRequest,
      handleSessionError: handleSessionError,
      announce: announce,
      forgetAnnouncement: forgetAnnouncement,
      saveDraft: saveDraft,
      lockStandalone: lockStandalone,
      prepareSubScreen: prepareSubScreen,
      showForm: showForm,
      say: say,
      openSheet: openSheet,
      closeSheet: closeSheet,
      openShareCard: openShareCard,
      loadExerciseLibrary: loadExerciseLibrary,
      getExerciseLibrary: knownExerciseLibrary,
      exerciseGuideButton: exerciseGuideButton,
      reloadCatalogAfterPlanSave: reloadCatalogAfterPlanSave,
      invalidateNutritionCatalog: invalidateNutritionCatalog,
      selectLabeledFood: selectLabeledFood,
    })
    : null;

  leagueChallengesUI = (standalone && window.ShapeLeagueChallenges && typeof window.ShapeLeagueChallenges.create === 'function')
    ? window.ShapeLeagueChallenges.create({
      h: h,
      C: C,
      env: window,
      hasFeature: hasFeature,
      getAccount: function () { return account; },
      getSessionGen: function () { return sessionGen; },
      standaloneRequest: standaloneRequest,
      handleSessionError: handleSessionError,
      announce: announce,
      forgetAnnouncement: forgetAnnouncement,
      saveDraft: saveDraft,
      lockStandalone: lockStandalone,
      onBusyChange: notifyUpdateGuard,
      rerender: function () { if (phase6 && S.screen === 'leagues') phase6.renderLeagues(); },
    })
    : null;

  phase6 = (standalone && window.ShapePhase6UI && typeof window.ShapePhase6UI.create === 'function')
    ? window.ShapePhase6UI.create({
      h: h,
      C: C,
      els: els,
      S: S,
      hasFeature: hasFeature,
      getAccount: function () { return account; },
      challengesUI: leagueChallengesUI,
      getDisplayName: getDisplayName,
      getSessionGen: function () { return sessionGen; },
      standaloneRequest: standaloneRequest,
      handleSessionError: handleSessionError,
      announce: announce,
      forgetAnnouncement: forgetAnnouncement,
      saveDraft: saveDraft,
      lockStandalone: lockStandalone,
      prepareSubScreen: prepareSubScreen,
      showForm: showForm,
      renderProfile: renderProfile,
      say: say,
      toast: function (msg) { motion('toast', msg); },
      openShareCard: openShareCard,
      setMascot: function (mood, text, opts) {
        if (!text) return;
        if (rest.active || rest.alertActive) return;
        if (isStrollActive() || isVoiceActive()) return;
        var expectedScreen = opts && opts.screen ? String(opts.screen) : '';
        if (expectedScreen && S.screen !== expectedScreen) return;
        if (S.screen !== 'leagues' && S.screen !== 'plan_editor' && S.screen !== 'profile') return;
        var alias = { proud: 'happy', focus: 'focused', acknowledge: 'idle' };
        var mapped = alias[mood] || mood || 'idle';
        var validStates = (Avatar && Array.isArray(Avatar.STATES))
          ? Avatar.STATES
          : ['idle', 'focused', 'happy', 'alert', 'thinking'];
        var safeMood = validStates.indexOf(mapped) >= 0 ? mapped : 'idle';
        say(safeMood, text);
      },
      applyTemplateToPlan: function (tpl) { return phase5 ? phase5.applyTemplate(tpl) : false; },
      hasPlanDraftSessions: function () { return phase5 ? phase5.hasPlanSessions() : false; },
      isPlanBusy: function () { return phase5 ? phase5.isPlanBusy() : false; },
      renderPlanEditor: function () { if (phase5) phase5.renderPlanEditor(); },
      onBusyChange: function () {
        notifyUpdateGuard();
        if (account) renderSessionControls();
      },
    })
    : null;

  importUI = (standalone && window.ShapeImportUI && typeof window.ShapeImportUI.create === 'function')
    ? window.ShapeImportUI.create({
      h: h,
      C: C,
      els: els,
      S: S,
      env: window,
      hasFeature: hasFeature,
      getAccount: function () { return account; },
      getSessionGen: function () { return sessionGen; },
      standaloneRequest: standaloneRequest,
      handleSessionError: handleSessionError,
      announce: announce,
      forgetAnnouncement: forgetAnnouncement,
      saveDraft: saveDraft,
      lockStandalone: lockStandalone,
      prepareSubScreen: prepareSubScreen,
      openProfile: openProfileScreen,
      say: say,
      onBusyChange: notifyUpdateGuard,
      // Imported (or undone) workouts change "Última", the muscle map and the history sheet.
      onHistoryChanged: function (owner) {
        invalidateWorkoutReads();
        refreshStandaloneCatalog(owner);
      },
    })
    : null;

  planShareUI = (standalone && window.ShapePlanShare && typeof window.ShapePlanShare.create === 'function')
    ? window.ShapePlanShare.create({
      h: h,
      C: C,
      els: els,
      S: S,
      env: window,
      hasFeature: hasFeature,
      getAccount: function () { return account; },
      getSessionGen: function () { return sessionGen; },
      standaloneRequest: standaloneRequest,
      handleSessionError: handleSessionError,
      announce: announce,
      forgetAnnouncement: forgetAnnouncement,
      saveDraft: saveDraft,
      lockStandalone: lockStandalone,
      prepareSubScreen: prepareSubScreen,
      showForm: showForm,
      say: say,
      onBusyChange: notifyUpdateGuard,
      // A new active plan (or the old one back) changes the sessions, "next" and the plan screen.
      onPlanChanged: function (owner, gen) { return reloadCatalogAfterPlanSave(owner, gen); },
      rerender: function () { if (S.screen === 'form' && S.view === 'workout') renderWorkout(); },
    })
    : null;

  /** `#ficha=CODE`: read once and taken off the address bar; the code waits for a signed-in person. */
  function consumePlanShareFromUrl() {
    if (standalone && window.ShapePlanShare) window.ShapePlanShare.consumeFromUrl(window);
  }

  /** The confirmation of a received link, once the person is in and nothing else holds the screen. */
  function maybeOpenPlanShare() {
    if (!planShareUI || !account || !S.catalog || S.catalog.view || S.screen !== 'form') return;
    if (!planShareUI.hasPending() || !hasFeature('planShare')) return;
    if (profileState === 'loading') return; // onboarding goes first
    if (pending || sending || standaloneBusy || S.sheetOpen || nutritionSubmitting || profileSubmitting) return;
    if (rest.active || rest.alertActive || isStrollActive() || isVoiceActive()) return;
    planShareUI.openPending();
  }

  /** The league screen (challenges, feed, member actions) enables or disables its buttons. */
  function refreshLeagueScreens() {
    if (phase6 && typeof phase6.refreshLeaguesForNetwork === 'function') phase6.refreshLeaguesForNetwork();
  }

  function refreshPlanShareScreens() {
    if (!planShareUI || !hasFeature('planShare')) return;
    if (S.screen === 'plan_share') planShareUI.render();
    else if (S.screen === 'form' && S.view === 'workout') renderWorkout();
  }

  function fetchStandaloneCapabilities() {
    if (capabilitiesPromise) return capabilitiesPromise;
    capabilitiesPromise = standaloneRequest('capabilities', 'GET').then(function (res) {
      capabilitiesPromise = null;
      if (res && (res.authMode === 'multi' || res.authMode === 'single')) {
        standaloneCapabilities = {
          authMode: res.authMode,
          restPushPublicKey: typeof res.restPushPublicKey === 'string' ? res.restPushPublicKey : '',
          features: (res.features && typeof res.features === 'object') ? res.features : {},
        };
        S.capabilities = standaloneCapabilities;
        return standaloneCapabilities;
      }
      standaloneCapabilities = DEFAULT_CAPABILITIES;
      S.capabilities = standaloneCapabilities;
      return standaloneCapabilities;
    }).catch(function (err) {
      capabilitiesPromise = null;
      if (err && (err.status === 404 || err.status === 405)) {
        standaloneCapabilities = DEFAULT_CAPABILITIES;
      }
      S.capabilities = standaloneCapabilities || DEFAULT_CAPABILITIES;
      return standaloneCapabilities || DEFAULT_CAPABILITIES;
    });
    return capabilitiesPromise;
  }

  var DEFAULT_AUTH_PROMPT = 'Use seu código individual para abrir a ficha.';
  var SIGNED_OUT_NOTICE = 'Sessão encerrada neste dispositivo.';

  function maskInviteCode(code) {
    var s = String(code || '').trim().toUpperCase();
    if (!s) return '';
    if (s.indexOf('SHAPE-') === 0) {
      if (s.length > 8) return s.slice(0, 8) + '••••';
      return 'SHAPE-••••';
    }
    if (s.length <= 3) return '••••';
    if (s.length <= 5) return s.slice(0, 2) + '••••';
    return s.slice(0, 3) + '••••';
  }

  function focusNoScroll(el) {
    if (!el || typeof el.focus !== 'function') return;
    try { el.focus({ preventScroll: true }); }
    catch (e) { el.focus(); }
  }

  function setAuthInert(el, value) {
    if (!el) return;
    var on = !!value;
    el.inert = on;
    if (on) {
      if (typeof el.setAttribute === 'function') {
        el.setAttribute('inert', '');
        el.setAttribute('aria-hidden', 'true');
      }
    } else if (typeof el.removeAttribute === 'function') {
      el.removeAttribute('inert');
      el.removeAttribute('aria-hidden');
    }
  }

  function setAuthElClass(el, cls) {
    if (!el) return;
    if (typeof el.setAttribute === 'function') el.setAttribute('class', cls);
    else el.className = cls;
  }

  function buildUserField() {
    var userLabel = h('label', { for: 'standalone-user', text: 'Usuário' });
    var userInput = h('input', {
      id: 'standalone-user',
      name: 'username',
      type: 'text',
      autocomplete: 'username',
      autocapitalize: 'none',
      spellcheck: 'false',
      required: true,
      maxlength: '64',
      placeholder: 'ex.: luan',
      class: 'standalone-user',
      'aria-label': 'Usuário',
    });
    userInput.value = readLastUser();
    var wrap = h('div', { class: 'auth-v4-field', 'data-auth-user-field': '1' },
      userLabel,
      h('div', { class: 'auth-v4-input-box' }, userInput));
    return { wrap: wrap, label: userLabel, input: userInput };
  }

  function syncLoginUserField(login, codeFieldWrap, authMode, onBindUser) {
    var existingInput = login.querySelector('#standalone-user');
    var existingWrap = login.querySelector('[data-auth-user-field="1"]');
    var existingLabel = login.querySelector('label[for="standalone-user"]');
    if (authMode === 'multi') {
      if (!existingInput) {
        var uf = buildUserField();
        login.insertBefore(uf.wrap, codeFieldWrap);
        if (typeof onBindUser === 'function') onBindUser(uf.input);
        return uf.input;
      }
      return existingInput;
    }
    if (existingWrap && existingWrap.parentNode) existingWrap.parentNode.removeChild(existingWrap);
    else {
      if (existingLabel && existingLabel.parentNode) existingLabel.parentNode.removeChild(existingLabel);
      if (existingInput && existingInput.parentNode) existingInput.parentNode.removeChild(existingInput);
    }
    return null;
  }

  // Extracts `invite` from a `?a=b&...` query or `#a=b&...` fragment string.
  // Returns null when absent, else { value, rest } where rest keeps the other params (with its marker).
  function extractInviteParam(raw, marker) {
    var body = String(raw || '');
    if (body.charAt(0) === marker) body = body.slice(1);
    if (!body) return null;
    var pairs = body.split('&');
    var value = null;
    var kept = [];
    pairs.forEach(function (pair) {
      if (!pair) return;
      var i = pair.indexOf('=');
      var key = i < 0 ? pair : pair.slice(0, i);
      var decodedKey = key;
      try { decodedKey = decodeURIComponent(key.replace(/\+/g, ' ')); } catch (e) { /* keep raw */ }
      if (decodedKey === 'invite') {
        if (value === null) {
          var rawVal = i < 0 ? '' : pair.slice(i + 1);
          try { value = decodeURIComponent(rawVal.replace(/\+/g, ' ')); }
          catch (e) { value = rawVal; }
        }
        return;
      }
      kept.push(pair);
    });
    if (value === null) return null;
    return {
      value: String(value).trim().toUpperCase().slice(0, 64),
      rest: kept.length ? marker + kept.join('&') : '',
    };
  }

  function consumeInviteFromUrl() {
    if (typeof window === 'undefined' || !window.location) return;
    var search = String(window.location.search || '');
    var hash = String(window.location.hash || '');
    // Preferred link format is the fragment (#invite=), which never reaches server/proxy logs;
    // ?invite= is still accepted for older links.
    var fromHash = extractInviteParam(hash, '#');
    var fromSearch = extractInviteParam(search, '?');
    if (!fromHash && !fromSearch) return;
    var inviteVal = (fromHash && fromHash.value) || (fromSearch && fromSearch.value) || '';
    if (window.history && typeof window.history.replaceState === 'function') {
      try {
        var cleanUrl = (window.location.pathname || '/') +
          (fromSearch ? fromSearch.rest : search) +
          (fromHash ? fromHash.rest : hash);
        window.history.replaceState(null, '', cleanUrl);
      } catch (e) { /* ignore restricted history */ }
    }
    return inviteVal;
  }

  function buildSignupControl(initialInvite, fromInviteLink, ui) {
    var errEl = h('p', { class: 'standalone-profile-error', role: 'alert', hidden: true, text: '' });
    var vipPass = h('div', {
      id: 'auth-v4-vip-pass',
      class: 'auth-v4-vip-pass',
      hidden: !(fromInviteLink && initialInvite),
    },
      h('span', { text: 'Convite beta aplicado' }),
      h('code', { text: maskInviteCode(initialInvite) }));

    function setErr(msg, focusEl) {
      if (msg && focusEl && typeof focusEl.focus === 'function') focusEl.focus();
      errEl.textContent = msg || '';
      errEl.hidden = !msg;
      if (msg) {
        if (ui && ui.announce) ui.announce('alert', msg);
        else say('alert', msg);
        if (ui && ui.setEyes) ui.setEyes('err');
        if (focusEl && focusEl.classList) {
          focusEl.classList.remove('is-bad');
          if (focusEl.offsetWidth !== undefined) void focusEl.offsetWidth;
          focusEl.classList.add('is-bad');
        }
      }
    }

    var inviteInput = h('input', {
      id: 'standalone-invite',
      name: 'inviteCode',
      type: 'text',
      autocomplete: 'off',
      autocapitalize: 'characters',
      spellcheck: 'false',
      required: true,
      maxlength: '64',
      class: 'standalone-auth-input',
      placeholder: 'Ex.: SHAPE-ABCD1234',
      'aria-label': 'Código de convite',
    });
    if (initialInvite) inviteInput.value = initialInvite;

    var inviteFieldWrap = h('div', {
      id: 'auth-v4-invite-wrap',
      class: 'auth-v4-field',
      hidden: !!(fromInviteLink && initialInvite),
    },
      h('label', { for: 'standalone-invite', text: 'Código de convite' }),
      h('div', { class: 'auth-v4-input-box' }, inviteInput));

    var userInput = h('input', {
      id: 'standalone-signup-user',
      name: 'username',
      type: 'text',
      autocomplete: 'username',
      autocapitalize: 'none',
      spellcheck: 'false',
      required: true,
      maxlength: '32',
      class: 'standalone-auth-input',
      placeholder: 'Ex.: joao',
      'aria-label': 'Usuário',
      'aria-describedby': 'standalone-signup-user-hint',
    });

    var nameInput = h('input', {
      id: 'standalone-display-name',
      name: 'displayName',
      type: 'text',
      autocomplete: 'name',
      required: true,
      maxlength: '48',
      class: 'standalone-auth-input',
      placeholder: 'Ex.: João Silva',
      'aria-label': 'Como quer ser chamado',
    });

    var passInput = h('input', {
      id: 'standalone-password',
      name: 'password',
      type: 'password',
      autocomplete: 'new-password',
      required: true,
      minlength: '8',
      maxlength: '128',
      class: 'standalone-auth-input auth-v4-has-eye',
      placeholder: '••••••••',
      'aria-label': 'Senha',
    });

    var passEyeBtn = h('button', {
      id: 'auth-v4-eye-signup',
      type: 'button',
      class: 'auth-v4-eye-btn',
      text: 'Mostrar',
      onclick: function () {
        var show = passInput.type === 'password';
        passInput.type = show ? 'text' : 'password';
        passEyeBtn.textContent = show ? 'Ocultar' : 'Mostrar';
        if (ui && ui.setEyes) ui.setEyes(show ? 'peek' : 'shy');
        if (typeof passInput.focus === 'function') passInput.focus();
      },
    });

    var rLen = h('span', { id: 'auth-v4-r-len', class: 'auth-v4-rule' },
      h('span', { class: 'auth-v4-rdot', 'aria-hidden': 'true' }),
      '8+ caracteres');
    var rWs = h('span', { id: 'auth-v4-r-ws', class: 'auth-v4-rule' },
      h('span', { class: 'auth-v4-rdot', 'aria-hidden': 'true' }),
      'sem espaços nas pontas');
    var pwdRules = h('div', { id: 'auth-v4-pwd-rules', class: 'auth-v4-pwd-rules' }, rLen, rWs);

    function syncPasswordRules() {
      var v = String(passInput.value || '');
      var lenOk = v.length >= 8 && v.length <= 128;
      var hasEdgeWs = v.length > 0 && (/^\s|\s$/.test(v));
      rLen.className = 'auth-v4-rule' + (lenOk ? ' is-ok' : '');
      rWs.className = 'auth-v4-rule' + (hasEdgeWs ? ' is-bad' : (v.length > 0 ? ' is-ok' : ''));
    }

    var confirmInput = h('input', {
      id: 'standalone-password-confirm',
      name: 'passwordConfirm',
      type: 'password',
      autocomplete: 'new-password',
      required: true,
      minlength: '8',
      maxlength: '128',
      class: 'standalone-auth-input',
      placeholder: '••••••••',
      'aria-label': 'Confirmar senha',
    });

    if (ui) {
      userInput.addEventListener('input', function () {
        if (ui.onTouch) ui.onTouch();
        if (ui.updateGaze) ui.updateGaze(userInput.value);
      });
      passInput.addEventListener('input', function () {
        if (ui.onTouch) ui.onTouch();
        syncPasswordRules();
      });
      [inviteInput, userInput, nameInput, passInput, confirmInput].forEach(function (inp) {
        inp.addEventListener('focus', function () {
          if (ui.onTouch) ui.onTouch();
          inp.classList.remove('is-bad');
          errEl.hidden = true;
          if (inp === passInput || inp === confirmInput) {
            if (ui.setEyes) ui.setEyes(inp.type === 'password' ? 'shy' : 'peek');
          } else if (inp === userInput) {
            if (ui.updateGaze) ui.updateGaze(userInput.value);
          } else {
            if (ui.setEyes) ui.setEyes('look');
          }
        });
        inp.addEventListener('blur', function () {
          if (ui.clearEyes) ui.clearEyes();
        });
      });
    }

    var remember = hasFeature('rememberSignup') ?
      h('input', { type: 'checkbox', id: 'standalone-remember-signup', autocomplete: 'off' }) : null;
    var submitBtn = h('button', { type: 'submit', class: 'btn-primary auth-v4-btn-primary', text: 'Criar minha conta' });

    function setSubmitIdle() {
      submitBtn.classList.remove('is-ok');
      submitBtn.textContent = 'Criar minha conta';
    }

    function setSubmitLoading() {
      submitBtn.classList.remove('is-ok');
      submitBtn.replaceChildren(
        h('span', { class: 'auth-v4-spinner', 'aria-hidden': 'true' }),
        'Criando conta…');
    }

    var form = h('form', {
      class: 'standalone-login standalone-signup',
      novalidate: true,
      onsubmit: function (e) {
        e.preventDefault();
        if (standaloneBusy) return;
        var inviteCode = String(inviteInput.value || '').trim().toUpperCase();
        var userSlug = String(userInput.value || '').trim().toLowerCase();
        var displayName = String(nameInput.value || '').trim();
        var password = String(passInput.value || '');
        var confirmPassword = String(confirmInput.value || '');

        if (!inviteCode) {
          vipPass.hidden = true;
          inviteFieldWrap.hidden = false;
          setErr('Informe seu código de convite.', inviteInput);
          return;
        }
        if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(userSlug)) {
          setErr('Usuário inválido. Use 2 a 32 letras minúsculas, números, _ ou -.', userInput);
          return;
        }
        if (!displayName || displayName.length > 48) {
          setErr('Informe como quer ser chamado (até 48 caracteres).', nameInput);
          return;
        }
        if (password.length < 8 || password.length > 128 || !password.trim()) {
          setErr('A senha deve ter pelo menos 8 caracteres.', passInput);
          return;
        }
        if (password !== password.trim()) {
          setErr(PASSWORD_WHITESPACE_MSG, passInput);
          return;
        }
        if (password !== confirmPassword) {
          setErr('As senhas não conferem.', confirmInput);
          return;
        }

        setErr('');
        setStandaloneBusy(true);
        submitBtn.disabled = true;
        passEyeBtn.disabled = true;
        if (ui && ui.setSheetControlsDisabled) ui.setSheetControlsDisabled(true);
        setSubmitLoading();
        if (ui && ui.announce) ui.announce('thinking', 'Criando sua conta…');
        else say('thinking', 'Criando sua conta…');

        var signup = {
          inviteCode: inviteCode,
          user: userSlug,
          displayName: displayName,
          password: password,
        };
        if (remember && remember.checked && hasFeature('rememberSignup')) signup.remember = true;
        var payload = JSON.stringify(signup);
        passInput.value = '';
        confirmInput.value = '';
        syncPasswordRules();

        var staleSignup = startupGuard(localRead(sessionKey));
        standaloneRequest('signup', 'POST', payload).then(function () {
          if (staleSignup()) return;
          writeLastUser(userSlug);
          pendingInviteCode = '';
          submitBtn.classList.add('is-ok');
          submitBtn.textContent = '✓ Conta criada';
          if (ui && ui.celebrate) ui.celebrate();
          return loadStandalone(true).catch(function () {
            // The account exists (201); only loading the ficha failed. Never report a failed
            // signup here: send the person to "Entrar" with the user pre-filled.
            if (account) return;
            lockStandalone('Conta criada! Entre com seu usuário e senha.', false);
            var loginUser = els.view.querySelector('#standalone-user');
            if (loginUser) loginUser.value = userSlug;
          });
        }, function (err) {
          if (account || !form.parentNode) return;
          setStandaloneBusy(false);
          submitBtn.disabled = false;
          passEyeBtn.disabled = false;
          if (ui && ui.setSheetControlsDisabled) ui.setSheetControlsDisabled(false);
          setSubmitIdle();
          var msg = 'Não foi possível criar a conta agora. Tente novamente.';
          var target = null;
          if (err && err.status === 403 && err.code === 'invalid_invite') {
            vipPass.hidden = true;
            inviteFieldWrap.hidden = false;
            msg = 'Código de convite inválido, expirado ou esgotado.';
            target = inviteInput;
          } else if (err && err.status === 409 && err.code === 'slug_taken') {
            msg = 'Este nome de usuário já está em uso. Escolha outro.';
            target = userInput;
          } else if (err && err.status === 429) {
            msg = 'Muitas tentativas. Aguarde alguns minutos e tente novamente.';
          } else if (err && err.status === 422 && err.code === 'password_whitespace') {
            msg = PASSWORD_WHITESPACE_MSG;
            target = passInput;
          } else if (err && (err.status === 400 || err.status === 422)) {
            msg = 'Revise os dados preenchidos (usuário e senha de pelo menos 8 caracteres).';
          }
          setErr(msg, target);
        });
      },
    },
      vipPass,
      inviteFieldWrap,
      h('div', { class: 'auth-v4-field' },
        h('label', { for: 'standalone-signup-user', text: 'Escolha seu usuário' }),
        h('div', { class: 'auth-v4-input-box' }, userInput),
        h('p', { id: 'standalone-signup-user-hint', class: 'standalone-field-hint', text: 'Letras minúsculas e números, ex.: joao' })),
      h('div', { class: 'auth-v4-field' },
        h('label', { for: 'standalone-display-name', text: 'Como quer ser chamado' }),
        h('div', { class: 'auth-v4-input-box' }, nameInput)),
      h('div', { class: 'auth-v4-field' },
        h('label', { for: 'standalone-password', text: 'Crie uma senha' }),
        h('div', { class: 'auth-v4-input-box' }, passInput, passEyeBtn),
        pwdRules),
      h('div', { class: 'auth-v4-field' },
        h('label', { for: 'standalone-password-confirm', text: 'Confirmar senha' }),
        h('div', { class: 'auth-v4-input-box' }, confirmInput)),
      remember ? h('label', { class: 'remember-login' }, remember, 'Manter conectado por 7 dias neste aparelho') : null,
      errEl,
      submitBtn);

    return {
      form: form,
      clearSecrets: function () {
        passInput.value = '';
        confirmInput.value = '';
        passInput.type = 'password';
        passEyeBtn.textContent = 'Mostrar';
        syncPasswordRules();
      },
      focusInitial: function () {
        var target = (!inviteFieldWrap.hidden) ? inviteInput : userInput;
        focusNoScroll(target);
      },
    };
  }

  function persistSessionLock() {
    var shared = localRead(sessionKey);
    if (shared && shared.locked) return true;
    if (account && shared && !ownsSnapshot(shared)) return false;
    if (localWrite(sessionKey, { locked: true })) return true;
    // Quota can prevent even a smaller replacement. Evict only our own cached
    // catalog and retry the lock. Drafts and pending submissions use other keys.
    if (!shared || !sameSessionOwner(shared, localRead(sessionKey))) return false;
    if (!localWrite(sessionKey, null) || localRead(sessionKey)) return false;
    return localWrite(sessionKey, { locked: true });
  }

  function lockStandalone(message, writeLock) {
    closeExerciseGuide();
    leaveTrainingFocus(false);
    resetAnnouncer();
    cleanupAuthV4();
    var arrivingInvite = consumeInviteFromUrl();
    // A second link cannot displace the invitation whose sign-out is already in progress.
    if (!pendingInviteCode && arrivingInvite) pendingInviteCode = arrivingInvite;
    consumePlanShareFromUrl();
    sessionGen++;
    resetStandaloneVoiceState(true);
    resetPhotoState();
    clearTimeout(queueRetryTimer);
    queueRetryDelay = 5000;
    var shared = localRead(sessionKey);
    if (store && (!shared || shared.account !== account || ownsSnapshot(shared))) store.clearLastMeal();
    var locked = writeLock && persistSessionLock();
    if (writeLock && !locked) {
      message = 'Não foi possível confirmar a saída neste dispositivo. Feche as abas do Shape e confira o acesso com conexão.';
    }
    cancelReview();
    stopRest(true);
    resetExerciseHistoryState();
    clearExerciseHistoryCache();
    clearStandaloneNutrition();
    clearStandaloneProfile();
    if (phase5) phase5.resetState();
    if (phase6) phase6.resetState();
    if (leagueChallengesUI) leagueChallengesUI.resetState();
    if (importUI) importUI.resetState();
    if (planShareUI) planShareUI.resetState();
    if (ShareCard && typeof ShareCard.reset === 'function') ShareCard.reset();
    if (ProgressPhotos) ProgressPhotos.reset();
    exerciseLib = { owner: '', list: null, pending: null };
    detachSheetDrag();
    motion('clearToasts');
    // Discard all DOM and in-memory UI belonging to the old account.
    discardPilot();
    closeLabelReader();
    els.sheet.replaceChildren();
    els.sheet.hidden = true;
    els.backdrop.hidden = true;
    S.sheetOpen = false;
    S.catalog = null;
    S.view = 'workout';
    S.workout = { date: '', session: '', forms: {} };
    S.food = { date: '', meal: '', items: [], mode: 'food', compose: null, waterAdd: 0, waterId: '', waterLegacyL: null, waterRestored: false };
    S.bodyOpen = false;
    S.sessionPickerOpen = false;
    detachSessionPickerKey();
    S.screen = 'form';
    S.reviewView = '';
    S.showErrors = false;
    store = null;
    account = '';
    savedWorkouts.clear();
    rememberReceipts();
    pending = null;
    lastSaved = null;
    setStandaloneBusy(false);
    standaloneOffline = false;
    closeAccountMenu(false);
    sessionControls.replaceChildren();
    syncStandaloneNavTabs();

    els.tabBar.hidden = true;
    els.dates.hidden = true;
    els.dock.hidden = true;
    els.review.hidden = true;
    els.review.replaceChildren();
    els.view.hidden = false;
    if (document.body && document.body.classList) {
      document.body.classList.add('is-auth-v4');
    }

    var lockGen = sessionGen;
    var hasStatusNotice = !!(message && message !== DEFAULT_AUTH_PROMPT);
    var authMode = 'login';
    var hasLinkInvite = false;
    var canSignup = !!(standaloneCapabilities && standaloneCapabilities.features && standaloneCapabilities.features.signup === true);
    var userTouchedAuth = false;
    var activeSignupCtrl = null;
    var activeLoginForm = null;
    var activeCodeFieldWrap = null;
    var activeCodeLabel = null;

    var mascotAnim = h('div', { id: 'auth-v4-mascot', class: 'auth-v4-mascot-anim' });
    var eyesEl = null;
    if (Avatar && typeof Avatar.create === 'function') {
      try {
        var orb = Avatar.create('idle', 0.72, 'base');
        if (orb) {
          mascotAnim.appendChild(orb);
          var gaze = orb.querySelector ? orb.querySelector('.dt-gaze') : null;
          if (gaze) {
            setAuthElClass(gaze, 'dt-gaze auth-v4-mascot-eyes');
            eyesEl = gaze;
          }
        }
      } catch (e) { /* fallback below */ }
    }
    if (!eyesEl) {
      eyesEl = h('div', { class: 'auth-v4-mascot-eyes', 'aria-hidden': 'true' });
      mascotAnim.appendChild(eyesEl);
    }

    var eyesBaseClass = eyesEl.getAttribute && eyesEl.getAttribute('class') && eyesEl.getAttribute('class').indexOf('dt-gaze') >= 0
      ? 'dt-gaze auth-v4-mascot-eyes'
      : 'auth-v4-mascot-eyes';

    function setMascotEyes(state) {
      if (!eyesEl) return;
      if (eyesEl.style) eyesEl.style.transform = '';
      if (state === 'look') {
        setAuthElClass(eyesEl, eyesBaseClass);
        if (eyesEl.style) eyesEl.style.transform = 'translate(0px, 5px)';
      } else if (state) {
        setAuthElClass(eyesEl, eyesBaseClass + ' is-' + state);
      } else {
        setAuthElClass(eyesEl, eyesBaseClass);
      }
    }

    function updateUserGaze(val) {
      if (!eyesEl) return;
      var len = Math.min(String(val || '').length, 18);
      var x = -4.5 + (len / 18) * 9.0;
      setAuthElClass(eyesEl, eyesBaseClass);
      if (eyesEl.style) eyesEl.style.transform = 'translate(' + x.toFixed(1) + 'px, 5px)';
    }

    function clearMascotEyes() {
      if (!eyesEl) return;
      var cls = (eyesEl.getAttribute && eyesEl.getAttribute('class')) || eyesEl.className || '';
      if (cls.indexOf('is-err') >= 0 || cls.indexOf('is-happy') >= 0) return;
      setAuthElClass(eyesEl, eyesBaseClass);
      if (eyesEl.style) eyesEl.style.transform = '';
    }

    function hopMascot() {
      if (authV4ReducedMotion()) return;
      mascotAnim.classList.remove('is-landing', 'is-hop');
      if (mascotAnim.offsetWidth !== undefined) void mascotAnim.offsetWidth;
      mascotAnim.classList.add('is-hop');
    }

    var mascotStage = h('div', { id: 'auth-v4-mascot-stage', class: 'auth-v4-mascot-stage' }, mascotAnim);
    var word1 = h('span', { class: 'auth-v4-word is-in', text: 'Treine.' });
    var word2 = h('span', { class: 'auth-v4-word is-in', text: 'Fale.' });
    var word3 = h('span', { class: 'auth-v4-word is-em is-in', text: 'Evolua.' });
    var words = [word1, word2, word3];
    var headlineEl = h('h1', { id: 'auth-v4-headline', class: 'auth-v4-headline' }, word1, word2, word3);
    var sublineEl = h('p', {
      id: 'auth-v4-subline',
      class: 'auth-v4-subline is-in',
      text: 'Seu diário de treino e dieta sem planilhas — pronto em segundos.',
    });
    var loadingHint = h('p', {
      id: 'auth-v4-loading-hint',
      class: 'auth-v4-loading-hint',
      hidden: true,
      text: 'Verificando acesso…',
    });
    var stageHero = h('div', { id: 'auth-v4-stage-hero', class: 'auth-v4-stage-hero' },
      h('span', { class: 'auth-v4-brand', text: 'SHAPE' }),
      mascotStage,
      headlineEl,
      sublineEl,
      loadingHint);

    var liveEl = h('p', {
      id: 'auth-v4-live',
      class: 'sr-only',
      role: 'status',
      'aria-live': 'polite',
      'aria-atomic': 'true',
      text: '',
    });

    function announceAuth(mood, text) {
      say(mood, text);
      liveEl.textContent = text || '';
    }

    var lastAuthTrigger = null;
    var clearLoginSecrets = null;

    var goSignupBtn = h('button', {
      id: 'auth-v4-go-signup',
      type: 'button',
      class: 'auth-v4-btn-primary',
      'data-auth-action': 'go-signup',
      text: 'Começar com convite',
      onclick: function () {
        if (standaloneBusy) return;
        userTouchedAuth = true;
        openSheet('signup', !!pendingInviteCode, goSignupBtn);
      },
    });
    var goLoginBtn = h('button', {
      id: 'auth-v4-go-login',
      type: 'button',
      class: 'auth-v4-btn-ghost',
      'data-auth-action': 'go-login',
      text: 'Já tenho conta',
      onclick: function () {
        if (standaloneBusy) return;
        userTouchedAuth = true;
        openSheet('login', false, goLoginBtn);
      },
    });
    var w1 = h('div', { class: 'auth-v4-w-item is-in' }, goSignupBtn);
    var w2 = h('div', { class: 'auth-v4-w-item is-in' }, goLoginBtn);
    var welcomeDock = h('div', { id: 'auth-v4-welcome-dock', class: 'auth-v4-welcome-dock' }, w1, w2);

    var backBtn = h('button', {
      id: 'auth-v4-back',
      type: 'button',
      class: 'auth-v4-back-btn',
      hidden: !canSignup,
      text: '← Voltar',
      onclick: function () {
        if (standaloneBusy || !canSignup) return;
        closeAuthSheet();
      },
    });
    var switchBtn = h('button', {
      id: 'auth-v4-switch',
      type: 'button',
      class: 'auth-v4-switch',
      'data-auth-switch': 'signup',
      hidden: !canSignup,
      text: 'Usar convite',
      onclick: function () {
        if (standaloneBusy) return;
        userTouchedAuth = true;
        if (authMode === 'signup') {
          if (activeSignupCtrl) activeSignupCtrl.clearSecrets();
          pendingInviteCode = '';
          openSheet('login', false);
        } else {
          openSheet('signup', !!pendingInviteCode);
        }
      },
    });
    var dragZone = h('div', { id: 'auth-v4-drag-zone', class: 'auth-v4-drag-zone' },
      h('span', { class: 'auth-v4-grabber', 'aria-hidden': 'true' }),
      h('div', { class: 'auth-v4-sheet-top' }, backBtn, switchBtn));

    var titleEl = h('h2', { id: 'standalone-title', class: 'sr-only', text: 'Entrar no Shape' });
    var subEl = h('p', { class: 'view-sub', role: 'status', text: message || DEFAULT_AUTH_PROMPT });
    var formHost = h('div', { id: 'auth-v4-form-host' });
    var authSheet = h('div', { id: 'auth-v4-sheet', class: 'auth-v4-sheet' },
      dragZone,
      titleEl,
      subEl,
      formHost);

    var welcomeScroll = h('div', { class: 'auth-v4-welcome-scroll' }, stageHero, welcomeDock);

    var authRoot = h('section', {
      class: 'standalone-panel auth-v4',
      'data-step': 'auth',
      'aria-labelledby': 'standalone-title',
    },
      h('div', { class: 'auth-v4-atmo', 'aria-hidden': 'true' }),
      h('div', { class: 'auth-v4-grain', 'aria-hidden': 'true' }),
      liveEl,
      h('div', { class: 'auth-v4-shell' }, welcomeScroll, authSheet));

    function setAuthStep(step) {
      authRoot.setAttribute('data-step', step);
      loadingHint.hidden = step !== 'loading';
      if (step === 'welcome') {
        setAuthInert(welcomeDock, false);
        setAuthInert(authSheet, true);
      } else if (step === 'auth') {
        setAuthInert(welcomeDock, true);
        setAuthInert(authSheet, false);
      } else {
        setAuthInert(welcomeDock, true);
        setAuthInert(authSheet, true);
      }
    }

    function setSheetControlsDisabled(dis) {
      backBtn.disabled = !!dis;
      switchBtn.disabled = !!dis;
    }

    function resetDragStyles() {
      authSheet.classList.remove('is-dragging');
      stageHero.classList.remove('is-dragging');
      mascotStage.classList.remove('is-dragging');
      if (authSheet.style) authSheet.style.transform = '';
      if (mascotStage.style) mascotStage.style.transform = '';
    }

    function playWelcomeEntrance() {
      while (authV4Timers.length) clearTimeout(authV4Timers.pop());
      resetDragStyles();
      setAuthStep('welcome');
      setMascotEyes('');
      if (authV4ReducedMotion()) {
        words.forEach(function (w) { w.classList.add('is-in'); });
        sublineEl.classList.add('is-in');
        w1.classList.add('is-in');
        w2.classList.add('is-in');
        return;
      }
      words.forEach(function (w) { w.classList.remove('is-in'); });
      sublineEl.classList.remove('is-in');
      w1.classList.remove('is-in');
      w2.classList.remove('is-in');
      mascotAnim.classList.remove('is-landing', 'is-hop');
      if (mascotAnim.offsetWidth !== undefined) void mascotAnim.offsetWidth;
      mascotAnim.classList.add('is-landing');

      authV4Timers.push(setTimeout(function () {
        if (lockGen !== sessionGen || account) return;
        setMascotEyes('blink');
        authV4Timers.push(setTimeout(function () {
          if (lockGen !== sessionGen || account) return;
          setMascotEyes('');
        }, 120));
      }, 320));

      words.forEach(function (w, i) {
        authV4Timers.push(setTimeout(function () {
          if (lockGen !== sessionGen || account) return;
          w.classList.add('is-in');
        }, 140 + i * 150));
      });
      authV4Timers.push(setTimeout(function () {
        if (lockGen !== sessionGen || account) return;
        sublineEl.classList.add('is-in');
      }, 540));
      authV4Timers.push(setTimeout(function () {
        if (lockGen !== sessionGen || account) return;
        w1.classList.add('is-in');
      }, 620));
      authV4Timers.push(setTimeout(function () {
        if (lockGen !== sessionGen || account) return;
        w2.classList.add('is-in');
      }, 690));
      authV4Timers.push(setTimeout(function () {
        if (lockGen !== sessionGen || account) return;
        mascotAnim.classList.remove('is-landing');
      }, 700));
    }

    function closeAuthSheet() {
      if (standaloneBusy || !canSignup) return;
      if (activeSignupCtrl) activeSignupCtrl.clearSecrets();
      if (typeof clearLoginSecrets === 'function') clearLoginSecrets();
      resetDragStyles();
      setAuthStep('welcome');
      setMascotEyes('');
      words.forEach(function (w) { w.classList.add('is-in'); });
      sublineEl.classList.add('is-in');
      w1.classList.add('is-in');
      w2.classList.add('is-in');
      var restoreEl = (lastAuthTrigger && lastAuthTrigger.parentNode && (lastAuthTrigger === goSignupBtn || lastAuthTrigger === goLoginBtn))
        ? lastAuthTrigger
        : goSignupBtn;
      focusNoScroll(restoreEl);
    }

    authV4KeyHandler = function (e) {
      if (!e || lockGen !== sessionGen || account || !authRoot.parentNode) return;
      if ((e.key === 'Escape' || e.key === 'Esc') && authRoot.getAttribute('data-step') === 'auth') {
        if (standaloneBusy || !canSignup) return;
        if (typeof e.preventDefault === 'function') e.preventDefault();
        closeAuthSheet();
      }
    };
    if (document && typeof document.addEventListener === 'function') {
      document.addEventListener('keydown', authV4KeyHandler);
    }

    /* Elastic Vaul-style drag-to-dismiss on sheet handle */
    var dragStartY = 0;
    var dragLastY = 0;
    var dragStartT = 0;
    var dragging = false;
    var perfNow = (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? function () { return performance.now(); }
      : nowMs;

    dragZone.addEventListener('pointerdown', function (e) {
      if (standaloneBusy || !canSignup) return;
      if (e.target && typeof e.target.closest === 'function' && e.target.closest('button')) return;
      if (authRoot.getAttribute('data-step') !== 'auth') return;
      dragging = true;
      dragStartY = dragLastY = typeof e.clientY === 'number' ? e.clientY : 0;
      dragStartT = perfNow();
      if (typeof dragZone.setPointerCapture === 'function' && e.pointerId !== undefined) {
        try { dragZone.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      }
      authSheet.classList.add('is-dragging');
      stageHero.classList.add('is-dragging');
      mascotStage.classList.add('is-dragging');
    });

    dragZone.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      dragLastY = typeof e.clientY === 'number' ? e.clientY : dragLastY;
      var rawDy = dragLastY - dragStartY;
      var dy = rawDy < 0 ? rawDy * 0.16 : rawDy;
      if (authSheet.style) authSheet.style.transform = 'translateY(' + dy + 'px)';
      var progress = Math.max(0, Math.min(1, dy / 220));
      var scale = 0.70 + progress * 0.30;
      if (mascotStage.style) mascotStage.style.transform = 'scale(' + scale.toFixed(3) + ')';
    });

    function endDrag() {
      if (!dragging) return;
      dragging = false;
      if (standaloneBusy) {
        resetDragStyles();
        return;
      }
      var dy = dragLastY - dragStartY;
      var dt = Math.max(16, perfNow() - dragStartT);
      var velocity = dy / dt;
      if (dy > 76 || velocity > 0.45) {
        closeAuthSheet();
      } else {
        resetDragStyles();
      }
    }
    dragZone.addEventListener('pointerup', endDrag);
    dragZone.addEventListener('pointercancel', endDrag);

    var uiHooks = {
      setEyes: setMascotEyes,
      clearEyes: clearMascotEyes,
      updateGaze: updateUserGaze,
      announce: announceAuth,
      onTouch: function () { userTouchedAuth = true; },
      setSheetControlsDisabled: setSheetControlsDisabled,
      celebrate: function () {
        setMascotEyes('happy');
        hopMascot();
      },
    };

    function bindLoginUserInput(uInp) {
      if (!uInp) return;
      uInp.addEventListener('input', function () {
        userTouchedAuth = true;
        updateUserGaze(uInp.value);
      });
      uInp.addEventListener('focus', function () {
        userTouchedAuth = true;
        uInp.classList.remove('is-bad');
        updateUserGaze(uInp.value);
      });
      uInp.addEventListener('blur', clearMascotEyes);
    }

    function renderLoginForm(loginMsg) {
      activeSignupCtrl = null;
      authMode = 'login';
      titleEl.textContent = 'Entrar no Shape';
      backBtn.hidden = !canSignup;
      switchBtn.setAttribute('data-auth-switch', 'signup');
      switchBtn.textContent = 'Usar convite';
      switchBtn.hidden = !canSignup;

      var msgText = loginMsg || DEFAULT_AUTH_PROMPT;
      var isNotice = !!(loginMsg && loginMsg !== DEFAULT_AUTH_PROMPT);
      subEl.textContent = msgText;
      subEl.hidden = !isNotice && canSignup;
      var showError = isNotice && loginMsg !== SIGNED_OUT_NOTICE;
      subEl.classList.toggle('is-notice', showError);

      var isMultiInitial = !!(standaloneCapabilities && standaloneCapabilities.authMode === 'multi');
      var codeLabel = h('label', { for: 'standalone-code', text: isMultiInitial ? 'Senha' : 'Código de acesso' });
      var input = h('input', {
        id: 'standalone-code',
        type: 'password',
        autocomplete: isMultiInitial ? 'current-password' : 'off',
        required: true,
        maxlength: '256',
        placeholder: '••••••••',
        class: 'standalone-code auth-v4-has-eye',
      });
      var eyeBtn = h('button', {
        id: 'auth-v4-eye-login',
        type: 'button',
        class: 'auth-v4-eye-btn',
        text: 'Mostrar',
        onclick: function () {
          var show = input.type === 'password';
          input.type = show ? 'text' : 'password';
          eyeBtn.textContent = show ? 'Ocultar' : 'Mostrar';
          setMascotEyes(show ? 'peek' : 'shy');
          if (typeof input.focus === 'function') input.focus();
        },
      });
      clearLoginSecrets = function () {
        input.value = '';
        input.type = 'password';
        eyeBtn.textContent = 'Mostrar';
      };
      input.addEventListener('input', function () { userTouchedAuth = true; });
      input.addEventListener('focus', function () {
        userTouchedAuth = true;
        input.classList.remove('is-bad');
        setMascotEyes(input.type === 'password' ? 'shy' : 'peek');
      });
      input.addEventListener('blur', clearMascotEyes);

      var codeFieldWrap = h('div', { class: 'auth-v4-field' },
        codeLabel,
        h('div', { class: 'auth-v4-input-box' }, input, eyeBtn));

      var button = h('button', { type: 'submit', class: 'btn-primary auth-v4-btn-primary', text: 'Entrar no Shape' });

      var formChildren = [];
      if (isMultiInitial) {
        var uf = buildUserField();
        bindLoginUserInput(uf.input);
        formChildren.push(uf.wrap);
      }
      var remember = h('input', { type: 'checkbox', autocomplete: 'off' });
      var rememberField = h('label', { class: 'remember-login',
        hidden: !isMultiInitial || !hasFeature('rememberLogin') },
        remember, 'Manter conectado por 7 dias neste aparelho');
      formChildren.push(codeFieldWrap, rememberField, button);

      var login = h('form', {
        class: 'standalone-login',
        novalidate: true,
        onsubmit: function (e) {
          e.preventDefault();
          userTouchedAuth = true;
          var code = input.value.trim();
          if (!code || standaloneBusy) {
            if (!code && !standaloneBusy) {
              if (typeof input.focus === 'function') input.focus();
              input.classList.remove('is-bad');
              if (input.offsetWidth !== undefined) void input.offsetWidth;
              input.classList.add('is-bad');
              setMascotEyes('err');
            }
            return;
          }
          function submitWithCaps(caps) {
            if (account || !login.parentNode) {
              setStandaloneBusy(false);
              button.disabled = false;
              eyeBtn.disabled = false;
              setSheetControlsDisabled(false);
              return;
            }
            var isMulti = !!(caps && caps.authMode === 'multi');
            codeLabel.textContent = isMulti ? 'Senha' : 'Código de acesso';
            var activeUserInput = syncLoginUserField(login, codeFieldWrap, isMulti ? 'multi' : 'single', bindLoginUserInput);
            var userSlug = activeUserInput ? activeUserInput.value.trim().toLowerCase() : '';
            if (isMulti && !userSlug) {
              setStandaloneBusy(false);
              button.disabled = false;
              eyeBtn.disabled = false;
              setSheetControlsDisabled(false);
              button.textContent = 'Entrar no Shape';
              var promptMsg = 'Informe seu usuário para entrar.';
              subEl.textContent = promptMsg;
              subEl.hidden = false;
              subEl.classList.add('is-notice');
              if (activeUserInput && typeof activeUserInput.focus === 'function') activeUserInput.focus();
              if (activeUserInput && activeUserInput.classList) {
                activeUserInput.classList.remove('is-bad');
                if (activeUserInput.offsetWidth !== undefined) void activeUserInput.offsetWidth;
                activeUserInput.classList.add('is-bad');
              }
              setMascotEyes('err');
              announceAuth('idle', promptMsg);
              return;
            }
            input.value = '';
            button.replaceChildren(
              h('span', { class: 'auth-v4-spinner', 'aria-hidden': 'true' }),
              'Entrando…');
            announceAuth('thinking', 'Conectando à sua ficha…');
            var credentials = isMulti ? { user: userSlug, code: code } : { code: code };
            if (isMulti && caps.features && caps.features.rememberLogin === true && remember.checked) {
              credentials.remember = true;
            }
            var body = JSON.stringify(credentials);
            var staleLogin = startupGuard(localRead(sessionKey));
            standaloneRequest('session', 'POST', body).then(function () {
              if (staleLogin()) return;
              if (userSlug) writeLastUser(userSlug);
              button.classList.add('is-ok');
              button.textContent = '✓ Bem-vindo';
              setMascotEyes('happy');
              hopMascot();
              return loadStandalone(true);
            }).catch(function (err) {
              if (staleLogin()) return;
              var isAuth = standAuthFailure(err);
              var msg = isAuth
                ? (isMulti
                  ? 'Usuário ou código inválido, ou sessão expirada. Se o problema continuar, fale com quem enviou o convite.'
                  : 'Código inválido ou sessão expirada. Confira seu código.')
                : (err && err.status === 429)
                  ? 'Muitas tentativas. Aguarde um momento antes de tentar novamente.'
                  : 'O acesso está indisponível agora. Tente novamente quando houver conexão.';
              lockStandalone(msg, isAuth);
            });
          }
          if (capabilitiesPromise) {
            setStandaloneBusy(true);
            button.disabled = true;
            eyeBtn.disabled = true;
            setSheetControlsDisabled(true);
            announceAuth('thinking', 'Verificando modo de acesso…');
            capabilitiesPromise.then(submitWithCaps);
            return;
          }
          var currentMulti = !!(standaloneCapabilities && standaloneCapabilities.authMode === 'multi');
          var currentUserInput = login.querySelector('#standalone-user');
          var currentUserSlug = currentUserInput ? currentUserInput.value.trim().toLowerCase() : '';
          if (currentMulti && !currentUserSlug) {
            var promptNow = 'Informe seu usuário para entrar.';
            subEl.textContent = promptNow;
            subEl.hidden = false;
            subEl.classList.add('is-notice');
            if (currentUserInput && typeof currentUserInput.focus === 'function') currentUserInput.focus();
            if (currentUserInput && currentUserInput.classList) {
              currentUserInput.classList.remove('is-bad');
              if (currentUserInput.offsetWidth !== undefined) void currentUserInput.offsetWidth;
              currentUserInput.classList.add('is-bad');
            }
            setMascotEyes('err');
            announceAuth('idle', promptNow);
            return;
          }
          setStandaloneBusy(true);
          button.disabled = true;
          eyeBtn.disabled = true;
          setSheetControlsDisabled(true);
          submitWithCaps(standaloneCapabilities || DEFAULT_CAPABILITIES);
        },
      }, formChildren);

      activeLoginForm = login;
      activeCodeFieldWrap = codeFieldWrap;
      activeCodeLabel = codeLabel;
      formHost.replaceChildren(login);
      announceAuth(showError ? 'alert' : 'idle', msgText);
      if (isNotice && /inválido|expirada|tentativas/i.test(msgText)) {
        setMascotEyes('err');
      }
    }

    function renderSignupForm(initialInvite, fromLink) {
      activeLoginForm = null;
      activeCodeFieldWrap = null;
      activeCodeLabel = null;
      clearLoginSecrets = null;
      authMode = 'signup';
      hasLinkInvite = !!fromLink;
      titleEl.textContent = 'Criar conta no Shape';
      backBtn.hidden = !canSignup;
      switchBtn.setAttribute('data-auth-switch', 'login');
      switchBtn.textContent = 'Já tenho conta';
      switchBtn.hidden = false;
      subEl.hidden = true;
      subEl.classList.remove('is-notice');
      activeSignupCtrl = buildSignupControl(initialInvite, hasLinkInvite, uiHooks);
      formHost.replaceChildren(activeSignupCtrl.form);
      announceAuth('idle', 'Use seu código de convite para começar.');
    }

    function focusLoginInitial() {
      if (!activeLoginForm) return;
      var uInp = activeLoginForm.querySelector('#standalone-user');
      var cInp = activeLoginForm.querySelector('#standalone-code');
      var target = (uInp && !uInp.value) ? uInp : cInp;
      focusNoScroll(target);
    }

    function openSheet(mode, fromLink, triggerEl) {
      if (account || lockGen !== sessionGen) return;
      if (mode === 'signup' && !canSignup) return;
      if (triggerEl) lastAuthTrigger = triggerEl;
      resetDragStyles();
      if (mode === 'signup') {
        renderSignupForm(pendingInviteCode || '', !!fromLink);
      } else {
        renderLoginForm(message);
      }
      setAuthStep('auth');
      if (mode === 'signup' && activeSignupCtrl) {
        activeSignupCtrl.focusInitial();
      } else if (triggerEl) {
        focusLoginInitial();
      }
    }

    els.view.replaceChildren(authRoot);

    if (canSignup && pendingInviteCode) {
      openSheet('signup', true);
    } else if (canSignup && !hasStatusNotice) {
      renderLoginForm(message);
      playWelcomeEntrance();
    } else if (!standaloneCapabilities && !hasStatusNotice) {
      renderLoginForm(message);
      setAuthStep('loading');
      announceAuth('thinking', 'Verificando acesso…');
    } else {
      openSheet('login', false);
    }

    if (!authV4ReducedMotion()) {
      function scheduleBlink() {
        authV4BlinkTimer = setTimeout(function () {
          if (lockGen !== sessionGen || account || !authRoot.parentNode) return;
          if (authRoot.getAttribute('data-step') === 'welcome') {
            setMascotEyes('blink');
            authV4Timers.push(setTimeout(function () {
              if (lockGen !== sessionGen || account) return;
              if (authRoot.getAttribute('data-step') === 'welcome') setMascotEyes('');
            }, 120));
          }
          scheduleBlink();
        }, 4500);
      }
      scheduleBlink();
    }

    fetchStandaloneCapabilities().then(function (caps) {
      if (account || lockGen !== sessionGen || !authRoot.parentNode) return;
      var nextMode = caps && caps.authMode === 'multi' ? 'multi' : 'single';
      var nextCanSignup = !!(caps && caps.features && caps.features.signup === true);
      canSignup = nextCanSignup;
      backBtn.hidden = !canSignup;

      if (activeLoginForm && activeCodeFieldWrap && activeCodeLabel) {
        activeCodeLabel.textContent = nextMode === 'multi' ? 'Senha' : 'Código de acesso';
        syncLoginUserField(activeLoginForm, activeCodeFieldWrap, nextMode, bindLoginUserInput);
        var rememberField = activeLoginForm.querySelector('.remember-login');
        if (rememberField) rememberField.hidden = nextMode !== 'multi' || !hasFeature('rememberLogin');
        switchBtn.hidden = !canSignup;
        if (!hasStatusNotice && canSignup) subEl.hidden = true;
      }

      if (canSignup && pendingInviteCode && authMode !== 'signup') {
        openSheet('signup', true);
      } else if (canSignup && !hasStatusNotice && !pendingInviteCode && !userTouchedAuth && authRoot.getAttribute('data-step') !== 'welcome') {
        playWelcomeEntrance();
      } else if (authRoot.getAttribute('data-step') === 'loading') {
        setAuthStep('auth');
        announceAuth('idle', message || DEFAULT_AUTH_PROMPT);
      }
    });
    return locked;
  }

  function logoutStandalone(inviteCode) {
    // A password change in flight must finish first (it rotates the session cookie).
    if (standaloneBusy || profileSubmitting || isPhase6Busy()) return;
    if (account && !currentCatalogOwner(account, sessionGen)) return;
    // A dismissed or blocked switch must never reopen signup on a later session expiry.
    if (inviteCode) pendingInviteCode = inviteCode;
    localWrite(lastUserKey, null);
    if (nativeRest() && account) {
      writeRestPref('shape:rest-notice:' + account, false);
      restDelivery.command('disable').catch(function () {});
    }
    saveDraft();
    clearProfileDraftLocal();
    clearPendingDismissLocal();
    // A received plan link belongs to the visit that opened it, not to whoever signs in next.
    if (window.ShapePlanShare) window.ShapePlanShare.clearPending(window);
    var locked = lockStandalone(SIGNED_OUT_NOTICE, true);
    setStandaloneBusy(true);
    var loginBtns = els.view.querySelectorAll('.standalone-login button');
    for (var bi = 0; bi < loginBtns.length; bi++) loginBtns[bi].disabled = true;
    standaloneRequest('session', 'DELETE').catch(function () {
      if (!account) {
        var offlineLogoutMsg = locked
          ? 'Sessão bloqueada neste dispositivo. O servidor está indisponível para concluir a saída.'
          : 'Não foi possível confirmar a saída. Feche as abas do Shape e confira o acesso com conexão.';
        say('idle', offlineLogoutMsg);
        var live = els.view.querySelector('#auth-v4-live');
        if (live) live.textContent = offlineLogoutMsg;
      }
    }).then(function () {
      setStandaloneBusy(false);
      for (var bj = 0; bj < loginBtns.length; bj++) loginBtns[bj].disabled = false;
    });
  }

  function standCatalog(raw) {
    // Only retain workout fields in localStorage; nutrition catalog stays in memory per session.
    var compact = {};
    ['v', 'today', 'tz', 'next', 'sessions', 'plan', 'ex', 'wk', 'ws', 'workoutLimits'].forEach(function (key) { compact[key] = raw[key]; });
    return compact;
  }

  function invalidateProgress() {
    if (phase5 && phase5.invalidateProgress) phase5.invalidateProgress();
  }

  function invalidateWorkoutReads() {
    // Don't wait for the post-save catalog GET. It can be slow or fail.
    clearExerciseHistoryCache();
    invalidateProgress();
    nutritionGen++;
  }

  function reconnectStandalone() {
    if (!standalone || !account || navigator.onLine === false || document.hidden) return;
    if (!standaloneOffline) {
      if (!standaloneCapabilities && !capabilitiesPromise && currentCatalogOwner(account, sessionGen)) {
        loadOnlineCapabilities();
      }
      return;
    }
    if (workoutRefresh && workoutRefresh.gen === sessionGen) return;
    // A replay refreshes the catalog after it is saved. A read before that POST
    // could otherwise overwrite the new history or delay a queued workout.
    if (pending && standaloneBusy) return;
    if (currentCatalogOwner(account, sessionGen)) refreshStandaloneCatalog(account);
  }

  function reconcileOfflinePlan(rendering) {
    var w = S.workout;
    w.planRetry = false;
    var oldSession = w.session;
    var selected = formKey(w.date, oldSession);
    var removed = S.catalog.sessions.indexOf(oldSession) < 0;
    var refresh = removed;
    var editing = S.view === 'workout' &&
      (w.planPointer != null || trainingFocus || exerciseGuideDialog || S.sheetOpen || isVoiceActive() || contains(els.view, focusedField()));
    // stopRest reads the selected form. Calling it after removing that form
    // would recreate an empty one and the next save would erase its draft.
    if (removed && rest.active) stopRest(true);
    Object.keys(w.forms).forEach(function (key) {
      var draft = w.forms[key];
      if (S.catalog.sessions.indexOf(draft.session) < 0) {
        if (!C.workoutFormEmpty(draft)) w.previous.push(draft);
        delete w.forms[key];
        return;
      }
      if (draft.touchedAt || !C.workoutFormEmpty(draft)) return;
      // A meal read or a prior reconnect may already have updated S.catalog.
      // Compare the actual untouched form with the incoming plan.
      var latest = C.planCards(S.catalog, draft.session);
      if (latest.length === draft.cards.length && latest.every(function (row, i) {
        var old = draft.cards[i];
        return row.name === old.name && row.group === old.group && row.p === old.p && row.l === old.l;
      })) return;
      if (key === selected && editing) {
        // Focus alone does not make a draft. Recheck on blur or re-entry, and
        // leave the old form alone if the user types before then.
        w.planRetry = true;
        return;
      }
      if (key === selected) reconcileRestLabel(latest);
      delete w.forms[key];
      if (key === selected) refresh = true;
    });
    if (!refresh) return;
    if (removed) {
      if (S.view === 'workout') {
        if (S.sheetOpen) closeSheet();
        closeExerciseGuide();
        leaveTrainingFocus(false);
        cancelReview();
      }
      w.session = S.catalog.sessions.indexOf(S.catalog.next) >= 0 ? S.catalog.next : S.catalog.sessions[0] || '';
      S.sessionPickerOpen = false;
      focusedCard = null;
      S.focus = null;
    }
    var list = cards();
    if (list.length && !list.some(function (card) { return card.open; })) list[0].open = true;
    if (!rendering && S.view === 'workout' && (S.screen === 'form' || S.screen === 'review')) showForm();
  }

  function refreshStandaloneCatalog(owner) {
    if (!owner) return;
    var read = { gen: sessionGen, result: lastSaved };
    workoutRefresh = read;
    standaloneRequest('catalog', 'GET', undefined, owner).then(function (response) {
      if (workoutRefresh !== read || !currentCatalogOwner(owner, read.gen)) return;
      if (!response || response.account !== owner || !response.catalog) {
        if (response && response.account && response.account !== owner) {
          handleSessionError({ status: 409, code: 'account' });
        }
        return;
      }
      var snapshot = { account: response.account, catalog: standCatalog(response.catalog) };
      var normalized = C.normalizeCatalog(snapshot.catalog, true);
      normalized.view = '';
      nutritionGen++;
      persistRefreshedCatalog(snapshot);
      if (nutritionCache.owner === owner && nutritionCache.raw) {
        var combined = Object.assign({}, nutritionCache.raw, snapshot.catalog);
        nutritionCache.raw = combined;
        applyNutritionCatalog(combined);
      } else {
        if (S.catalog && Array.isArray(S.catalog.foods)) {
          ['foods', 'nutrition', 'fav', 'meals', 'units', 'fh', 'ft', 'goal', 'day', 'freeFoods', 'tableStatus'].forEach(function (k) {
            normalized[k] = S.catalog[k];
          });
        } else if (nutritionState === 'ready') {
          nutritionState = 'idle';
        }
        S.catalog = normalized;
        if (S.view !== 'food' && nutritionState === 'ready') {
          nutritionState = 'idle';
        }
      }
      // Only the catalog read started for this receipt can suggest its next session.
      var receipt = read.result;
      if (receipt && receipt === lastSaved && receipt.status === 'saved' && receipt.cardInput &&
          receipt.cardInput.complete && !receipt.hasChanges && receipt.removed && S.screen === 'result' &&
          normalized.sessions.indexOf(normalized.next) >= 0 && normalized.next !== receipt.cardInput.session) {
        receipt.next = normalized.next;
      }
      if (standaloneOffline && navigator.onLine !== false) {
        standaloneOffline = false;
        reconcileOfflinePlan();
        syncCatalogGoalFromProfile();
        renderSessionControls();
        startOnlineFeatures(false);
        if (S.view === 'food' && S.screen === 'form' && nutritionState === 'error') {
          ensureStandaloneNutrition(false, false);
        }
      }
    }).catch(function (error) {
      if (workoutRefresh === read && currentCatalogOwner(owner, read.gen)) {
        handleSessionError(error);
      }
    }).finally(function () { if (workoutRefresh === read) workoutRefresh = null; });
  }

  function openStandalone(snapshot, offline) {
    leaveTrainingFocus(false);
    var wasAuthV4 = !!(document.body && document.body.classList && document.body.classList.contains('is-auth-v4'));
    cleanupAuthV4();
    sessionGen++;
    // Already authenticated: a pending invite must not resurface after a later logout/expiry
    // (it would open "Criar conta" and hide the "session ended" notice).
    pendingInviteCode = '';
    if (!document.hidden) restPageSuspended = false;
    var catalog = C.normalizeCatalog(snapshot.catalog, true);
    catalog.view = '';
    if (snapshot.account !== account) {
      savedWorkouts.clear();
      resetStandaloneVoiceState(true);
      resetExerciseHistoryState();
      clearExerciseHistoryCache();
      clearStandaloneNutrition();
      clearStandaloneProfile();
      if (phase5) phase5.resetState();
      if (phase6) phase6.resetState();
      if (leagueChallengesUI) leagueChallengesUI.resetState();
      if (importUI) importUI.resetState();
      if (planShareUI) planShareUI.resetState();
      if (ShareCard && typeof ShareCard.reset === 'function') ShareCard.reset();
      if (ProgressPhotos) ProgressPhotos.reset();
      motion('clearToasts');
      S.workout = { date: '', session: '', forms: {} };
      S.food = { date: '', meal: '', items: [], mode: 'food', compose: null, waterAdd: 0, waterId: '', waterLegacyL: null, waterRestored: false };
      lastSaved = null;
    }
    account = snapshot.account;
    activeLoginId = snapshot.loginId;
    if (offline) missingInitialSnapshot = false;
    restoreReceipts(catalog);
    pending = readPending();
    standaloneBootAt = nowMs();
    userInteractedSinceBoot = false;
    setStandaloneBusy(false);
    standaloneOffline = !!offline;
    renderSessionControls();
    els.dates.hidden = false;
    els.view.hidden = false;
    els.dock.hidden = false;
    if (wasAuthV4 && !authV4ReducedMotion() && els.view.classList) {
      els.view.classList.remove('auth-v4-app-enter');
      if (els.view.offsetWidth !== undefined) void els.view.offsetWidth;
      els.view.classList.add('auth-v4-app-enter');
    }
    activateCatalog(catalog);
    syncCatalogGoalFromProfile();
    if (pending) {
      resumeQueue(offline);
    } else restoreRest();
    if (!offline && navigator.onLine !== false && !catalog.view) startOnlineFeatures(true);
  }

  function startOnlineFeatures(initial) {
    flushPendingOnboardingDismiss(account);
    fetchStandaloneProfile(account, initial);
    if (!standaloneCapabilities) loadOnlineCapabilities();
  }

  function loadOnlineCapabilities() {
    var bootOwner = account;
    var bootGeneration = sessionGen;
    fetchStandaloneCapabilities().then(function (caps) {
      if (!currentCatalogOwner(bootOwner, bootGeneration) || !S.catalog || S.catalog.view) return;
      S.capabilities = caps;
      if (rest.active) {
        if (rest.delivery && deliveryRevoked()) {
          cancelRestDelivery();
          persistRest();
        }
        syncRestToggleButtons();
      }
      renderSessionControls();
      if (hasFeature('voice') && !voiceCtrl) initVoice();
      else syncVoiceDock();
      var picker = S.sheetOpen && els.sheet.querySelector('.ex-picker');
      if (picker && picker._capabilitiesReady) picker._capabilitiesReady();
      if (S.screen === 'form') {
        if (S.view === 'workout' && trainingFocus) trainingFocus.refreshCapabilities = true;
        // Keep the opener and the field under edit in place. The next normal
        // render picks up any extra capabilities in those cases.
        else if (!S.sheetOpen && !exerciseGuideDialog && !contains(els.view, focusedField())) {
          if (S.view === 'workout') { renderWorkout(); updateMainForForm(); }
          else if (S.view === 'food') renderFood();
        }
      }
      maybeOpenPlanShare();
    });
  }

  function startupGuard(cached) {
    var gen = sessionGen;
    var change = startupSessionChange;
    return function () {
      if (gen !== sessionGen) return true;
      // An HTTP result can beat the storage event. Check the shared owner as well.
      var latest = localRead(sessionKey);
      if (change === startupSessionChange && sameSessionOwner(cached, latest)) return false;
      lockStandalone('A sessão mudou. Entre para abrir sua ficha.', false);
      return true;
    };
  }

  // Resolve an incoming invitation before opening someone else's cached plan
  // or resuming their queue. Keep the code only in memory until a decision.
  function chooseInviteSession(cached) {
    var gen = sessionGen;
    var version = startupSessionChange;
    var message = h('p', { class: 'view-sub', role: 'alert', hidden: true });
    function current() {
      if (gen !== sessionGen || account || !actions.parentNode || !contains(els.view, actions)) return false;
      if (version === startupSessionChange && sameSessionOwner(cached, localRead(sessionKey))) return true;
      // A different login took over. Ask again against the new session.
      loadStandalone(false);
      return false;
    }
    function fail(text) {
      if (!current()) return;
      message.hidden = false;
      message.textContent = text;
      change.disabled = keep.disabled = false;
    }
    var change = h('button', { type: 'button', class: 'btn-primary', text: 'Sair e usar convite',
      onclick: function () {
        if (standaloneBusy || !current()) return;
        if (navigator.onLine === false) return fail('Conecte-se à internet e tente novamente.');
        message.hidden = true;
        change.disabled = keep.disabled = true;
        setStandaloneBusy(true);
        fetchStandaloneCapabilities().then(function () {
          if (!current()) return;
          if (!hasFeature('signup')) return fail('O cadastro está indisponível agora. Tente novamente.');
          return standaloneRequest('session', 'DELETE').then(function () {
            if (!current()) return;
            if (!persistSessionLock()) return fail('Não foi possível encerrar a sessão neste aparelho. Tente novamente.');
            localWrite(lastUserKey, null);
            if (window.ShapePlanShare) window.ShapePlanShare.clearPending(window);
            if (cached && cached.account) C.draftStore(storage, 'standalone:' + cached.account).clearLastMeal();
            lockStandalone(DEFAULT_AUTH_PROMPT, false);
          });
        }).catch(function () {
          fail('Não foi possível confirmar a saída. Confira a conexão e tente novamente.');
        }).finally(function () { setStandaloneBusy(false); });
      } });
    var keep = h('button', { type: 'button', class: 'btn-soft', text: 'Continuar na conta atual',
      onclick: function () {
        if (standaloneBusy || !current()) return;
        pendingInviteCode = '';
        keep.disabled = change.disabled = true;
        loadStandalone(false);
      } });
    var actions = h('div', { class: 'invite-actions' }, message, change, keep);
    standalonePanel('Usar o convite?', 'Já existe uma sessão neste aparelho. Para criar outra conta, saia da atual. ' +
      'Os rascunhos e envios pendentes ficam guardados para quem os criou.', actions, 'Você recebeu um convite para o Shape.');
  }

  function loadStandalone(signingIn) {
    var cached = localRead(sessionKey);
    var staleStartup = startupGuard(cached);
    // Before openStandalone there may be no active store. Scope cleanup to the
    // previous snapshot, never to the incoming account or its drafts.
    function clearCachedMeal() {
      if (cached && typeof cached.account === 'string' && cached.account) {
        C.draftStore(storage, 'standalone:' + cached.account).clearLastMeal();
      }
    }
    if (!signingIn && cached && cached.locked) {
      lockStandalone('Use seu código individual para abrir a ficha.', false);
      return Promise.resolve();
    }
    if (!signingIn && navigator.onLine === false && cached && typeof cached.account === 'string' &&
        cached.account && cached.catalog) {
      if (staleStartup()) return Promise.resolve();
      if (pendingInviteCode) { chooseInviteSession(cached); return Promise.resolve(); }
      try {
        openStandalone(cached, true);
        return Promise.resolve();
      } catch (e) {
        clearCachedMeal();
        lockStandalone('A ficha está indisponível. Conecte-se à internet para acessar.', true);
        return Promise.resolve();
      }
    }
    return standaloneRequest('catalog', 'GET').then(function (response) {
      if (staleStartup()) return;
      if (!response || typeof response.account !== 'string' || !response.account || !response.catalog) {
        throw new Error('invalid catalog response');
      }
      var snapshot = { account: response.account, catalog: standCatalog(response.catalog) };
      C.normalizeCatalog(snapshot.catalog, true);
      if (!signingIn && pendingInviteCode) return chooseInviteSession(cached);
      if (cached && cached.account !== snapshot.account) clearCachedMeal();
      if (signingIn) snapshot.loginId = C.newSubmissionId();
      else if (cached && cached.account === snapshot.account && cached.loginId) snapshot.loginId = cached.loginId;
      missingInitialSnapshot = !localWrite(sessionKey, snapshot) && !cached;
      // Activation itself advances sessionGen. Its failures are not stale requests.
      try { openStandalone(snapshot, false); }
      catch (e) { lockStandalone('Não foi possível abrir a ficha. Entre novamente para tentar de novo.', false); }
    }).catch(function (err) {
      if (staleStartup()) return;
      if (signingIn) throw err;
      if (standAuthFailure(err)) {
        if (!store) clearCachedMeal();
        lockStandalone(cached && cached.account ? 'A sessão expirou. Entre para recuperar seus rascunhos.' :
          'Use seu código individual para abrir a ficha.', true);
        return;
      }
      var latest = localRead(sessionKey);
      if (cached && cached.account && cached.catalog && latest && latest.account === cached.account) {
        if (pendingInviteCode) return chooseInviteSession(cached);
        try { openStandalone(cached, true); return; }
        catch (e) {
          clearCachedMeal();
          lockStandalone('A ficha está indisponível. Conecte-se à internet para acessar.', true);
          return;
        }
      }
      lockStandalone('A ficha está indisponível. Conecte-se à internet para acessar.', false);
    });
  }

  function initStandalone() {
    // Only check the calendar while visible. The focus/visibility handlers
    // also catch a suspended browser without relying on timer delivery.
    if (window.setInterval) window.setInterval(function () {
      if (!document.hidden) refreshWorkoutDay();
    }, 60000);
    els.shape.setAttribute('aria-label', 'Shaping: ajuda e atalhos');
    els.shape.setAttribute('title', 'Ajuda e atalhos do Shaping');
    pendingInviteCode = consumeInviteFromUrl() || '';
    consumePlanShareFromUrl();
    sessionControls = h('div', { class: 'standalone-controls' });
    var coachHost = els.coach || (els.shape && els.shape.parentNode);
    if (coachHost && coachHost.appendChild) {
      coachHost.appendChild(sessionControls);
    } else if (els.view && els.view.parentNode) {
      els.view.parentNode.insertBefore(sessionControls, els.view);
    }
    standalonePanel('Shape', 'Abrindo a ficha…');
    if (window.addEventListener) {
      window.addEventListener('online', function () {
        resumeQueue(false);
        reconnectStandalone();
        refreshFoodScreen();
        refreshImportScreens();
        refreshPlanShareScreens();
        refreshLeagueScreens();
        maybeOpenPlanShare();
      });
      window.addEventListener('offline', function () { refreshFoodScreen(); refreshImportScreens(); refreshPlanShareScreens(); refreshLeagueScreens(); });
      window.addEventListener('hashchange', function () {
        // Remove the fragment immediately, but accept this invitation only once a switch is possible.
        var code = consumeInviteFromUrl();
        if (code) {
          if (isMutationInFlight() || (phase5 && phase5.isPlanBusy())) {
            say('alert', 'Aguarde o envio terminar e abra o convite de novo.');
            return;
          }
          if (!account) {
            pendingInviteCode = code;
            loadStandalone(false);
            return;
          }
          var owner = account, gen = sessionGen;
          confirmDialog('Há uma conta aberta neste aparelho. Sair para usar o convite? Rascunhos de treino e envios pendentes ficam guardados. Alterações ainda não salvas no editor serão perdidas.', function () {
            if (!currentCatalogOwner(owner, gen)) return;
            if (isMutationInFlight() || (phase5 && phase5.isPlanBusy())) {
              say('alert', 'Aguarde o envio terminar e abra o convite de novo.');
              return;
            }
            logoutStandalone(code);
          });
          return;
        }
        consumePlanShareFromUrl();
        maybeOpenPlanShare();
      });
      window.addEventListener('storage', function (event) {
        if (!account) {
          // Remember logout/reentry even if the final account id is unchanged.
          if (event.key === null) startupSessionChange++;
          if (event.key === sessionKey) {
            try {
              if (!sameSessionOwner(JSON.parse(event.oldValue), JSON.parse(event.newValue))) startupSessionChange++;
            } catch (e) { startupSessionChange++; }
          }
          return;
        }
        if (event.key === sessionKey || event.key === null) {
          var snapshot = localRead(sessionKey);
          if (!ownsSnapshot(snapshot)) lockStandalone('A sessão mudou. Entre para abrir sua ficha.', false);
        } else if (event.key === 'shape:rest-notice:' + account || event.key === 'shape:rest-push:' + account) {
          if (deliveryRevoked()) withdrawRestDelivery();
          syncRestToggleButtons();
        } else if ((event.key === pendingKey() || event.key.indexOf(queuePrefix()) === 0) && !standaloneBusy) {
          if (lastSaved && lastSaved.status === 'confirming') lastSaved.status = 'saved';
          if (!event.newValue && pending && event.key === pendingStorageKey(pending)) {
            els.dock.hidden = false;
            S.screen = 'form';
            activateCatalog(S.catalog);
          }
          resumeQueue(false);
        }
      });
    }
    return loadStandalone(false);
  }

  function clearPendingAndReturn(rotateId) {
    if (!pending || standaloneBusy || !currentCatalogOwner(account, sessionGen)) return;
    if (rotateId) {
      try { settleDraft(pending, false); } catch (e) { /* ignore */ }
    }
    if (!localWrite(pendingStorageKey(pending), null)) {
      say('alert', 'Não consegui atualizar a fila neste dispositivo. Verifique o armazenamento do navegador.');
      return;
    }
    pending = null;
    els.dock.hidden = false;
    showForm();
    resumeQueue(false);
  }

  function showPending(status) {
    if (lastSaved && lastSaved.status === 'confirming') lastSaved.status = 'saved';
    stopRest(true);
    if (standalone) resetStandaloneVoiceState(false);
    S.screen = 'pending';
    var title = status === 'conflict' ? 'Conflito no envio' : 'Confirmação pendente';
    var message = status === 'missing'
      ? 'O servidor ainda não encontrou o treino. Você pode tentar salvar o mesmo registro novamente.'
      : status === 'conflict'
        ? 'Este código de envio já foi usado com outro treino. Volte ao rascunho para revisar e enviar novamente.'
        : 'Seu treino ficou neste dispositivo. Verifique o registro quando houver conexão.';
    var controls;
    if (status === 'waiting') {
      clearTimeout(queueRetryTimer);
      if (navigator.onLine !== false) {
        queueRetryTimer = setTimeout(function () { resumeQueue(false); }, queueRetryDelay);
        queueRetryDelay = Math.min(queueRetryDelay * 2, 60000);
      }
      title = 'Aguardando conexão';
      message = 'Treino guardado neste dispositivo. O envio será retomado quando a conexão voltar.';
      controls = h('div', { class: 'standalone-actions' },
        h('button', { type: 'button', class: 'btn-primary', text: 'Tentar sincronizar', onclick: function () { resumeQueue(false); } }),
        h('button', { type: 'button', class: 'btn-soft', text: 'Voltar à ficha', onclick: function () {
          els.dock.hidden = false;
          showForm();
        } }));
    } else if (status === 'missing') {
      controls = h('div', { class: 'standalone-actions' },
        h('button', { type: 'button', class: 'btn-primary', text: 'Tentar salvar novamente', onclick: savePending }),
        h('button', { type: 'button', class: 'btn-soft', text: 'Voltar ao rascunho', onclick: function () { clearPendingAndReturn(false); } }));
    } else if (status === 'divergent') {
      title = 'Duas versões deste treino';
      message = 'Outra aba já colocou na fila uma versão diferente deste treino para a mesma data. ' +
        resendNote() + ' Se mantiver só a versão da fila, esta fica como rascunho neste dispositivo.';
      controls = h('div', { class: 'standalone-actions' },
        h('button', { type: 'button', class: 'btn-primary', text: 'Enviar esta versão também', onclick: releaseHeld }),
        h('button', { type: 'button', class: 'btn-soft', text: 'Manter só a versão da fila', onclick: function () { clearPendingAndReturn(false); } }));
    } else if (status === 'conflict') {
      controls = h('div', { class: 'standalone-actions' },
        h('button', { type: 'button', class: 'btn-primary', text: 'Voltar ao rascunho', onclick: function () { clearPendingAndReturn(true); } }));
    } else {
      controls = h('div', { class: 'standalone-actions' },
        h('button', { type: 'button', class: 'btn-primary', text: 'Verificar registro', onclick: checkPending }),
        h('button', { type: 'button', class: 'btn-soft', text: usesAccountHistory() ? 'Já conferi · voltar à ficha' : 'Já conferi na planilha — voltar à ficha', onclick: function () { clearPendingAndReturn(true); } }));
    }
    standalonePanel(title, message, controls, status === 'waiting' ? 'Você pode voltar à ficha sem reenviar.' : null);
  }

  /**
   * After a queued entry is resolved, its draft stops reusing the entry's id. The draft slot
   * (one per date+session, shared by every tab) holds the newest edit, so it wins over this
   * tab's in-memory copy, which may be stale: the slot is only re-keyed, never overwritten.
   * The in-memory form is written back only when the slot holds nothing unsent.
   * @param {boolean} saved the entry's payload is on the server (a draft equal to it is done)
   */
  function settleDraft(entry, saved) {
    var args = JSON.parse(entry.json).args;
    var key = formKey(args.date, args.session);
    var draftKey = store.workoutKey(args.date, args.session);
    var draft = S.workout.forms[key];
    var editable = !!draft && draft.id === entry.id;
    var persisted = localRead(draftKey);
    if (persisted && (persisted.date !== args.date || persisted.session !== args.session ||
        !C.validWorkoutCards(persisted.cards))) persisted = null;
    if (persisted && saved && draftSends(persisted, entry)) {
      store.clearWorkout(args.date, args.session);
      persisted = null;
    }
    if (persisted) {
      if (persisted.id === entry.id) {
        persisted.id = C.newSubmissionId();
        if (!localWrite(draftKey, persisted)) return;
      }
      // An idle tab may have been opened before the other tab even had a
      // draft. Adopt the shared slot unless we have a separate edit in hand.
      if (editable || !draft || C.workoutFormEmpty(draft)) {
        persisted.cards.forEach(function (card) {
          var row = planRowFor(card.name, args.session);
          if (row) { card.p = row.p; card.l = row.l; }
        });
        S.workout.forms[key] = { id: persisted.id, date: persisted.date, session: persisted.session,
          complete: !!persisted.complete, cards: persisted.cards, touchedAt: persisted.savedAt };
        rememberDraft(S.workout.forms[key], false);
      }
      return;
    }
    if (!editable) return;
    if (saved && draftSends(draft, entry)) { delete S.workout.forms[key]; return; }
    draft.id = C.newSubmissionId();
    saveFormDraft(draft, false, draft);
  }

  function queuedWorkout(id) {
    if (!id) return null;
    if (pending && pending.id === id) return pending;
    var legacy = readEntry(pendingKey());
    if (legacy && legacy.id === id) return legacy;
    return readEntry(queuePrefix() + id);
  }

  function executeUndoWorkout() {
    if (!lastSaved || lastSaved.owner !== account || lastSaved.status !== 'confirming' || standaloneBusy) return;
    var id = lastSaved.id;
    var owner = account;
    var undoGeneration = sessionGen;
    if (!currentCatalogOwner(owner, undoGeneration)) return;
    if (!C.isSubmissionId(id) || !lastSaved.removed || queuedWorkout(id)) {
      lastSaved.status = 'unavailable';
      forgetAnnouncement('app:undoError');
      lastSaved.error = 'Este treino ainda não foi sincronizado e não pode ser desfeito no servidor.';
      renderStandaloneSavedResult();
      return;
    }
    if (navigator.onLine === false) {
      lastSaved.status = 'saved';
      forgetAnnouncement('app:undoError');
      lastSaved.error = 'Sem conexão para desfazer o treino. Verifique sua internet e tente novamente.';
      renderStandaloneSavedResult();
      return;
    }
    lastSaved.status = 'undoing';
    setStandaloneBusy(true);
    lastSaved.error = '';
    renderStandaloneSavedResult();
    standaloneRequest('workouts/' + encodeURIComponent(id) + '/undo', 'POST', '{}', owner).then(function (result) {
      if (!currentCatalogOwner(owner, undoGeneration) || !lastSaved || lastSaved.id !== id) return;
      if (result && result.status === 'undone') {
        invalidateWorkoutReads();
        lastSaved.status = 'undone';
        savedWorkouts.forEach(function (ids, key) {
          ids.delete(id);
          if (!ids.size) savedWorkouts.delete(key);
        });
        rememberReceipts();
        lastSaved.error = '';
        setStandaloneBusy(false);
        renderStandaloneSavedResult();
        refreshStandaloneCatalog(owner);
        return;
      }
      lastSaved.status = 'saved';
      forgetAnnouncement('app:undoError');
      lastSaved.error = 'Não foi possível confirmar o desfazimento agora. Confira seu histórico ou tente novamente.';
      setStandaloneBusy(false);
      renderStandaloneSavedResult();
    }).catch(function (err) {
      if (!currentCatalogOwner(owner, undoGeneration) || !lastSaved || lastSaved.id !== id) return;
      lastSaved.status = 'saved';
      setStandaloneBusy(false);
      if (handleSessionError(err)) return;
      if (err && (err.status === 404 || err.status === 409)) {
        lastSaved.status = 'unavailable';
        if (err.code === 'not_latest') {
          forgetAnnouncement('app:undoError');
          lastSaved.error = 'Não é possível desfazer. Já existe um registro mais recente.';
        } else if (err.status === 404 || err.code === 'unavailable') {
          forgetAnnouncement('app:undoError');
          lastSaved.error = 'Este treino não está mais disponível para desfazer.';
        } else {
          forgetAnnouncement('app:undoError');
          lastSaved.error = usesAccountHistory() ? 'Não foi possível desfazer este treino.' : 'Não foi possível desfazer este treino na planilha.';
        }
        renderStandaloneSavedResult();
        return;
      }
      lastSaved.status = 'saved';
      if (err && err.status === 503) {
        forgetAnnouncement('app:undoError');
        lastSaved.error = 'Não foi possível confirmar o desfazimento agora. Confira seu histórico ou tente novamente.';
      } else if (err && err.status >= 500) {
        forgetAnnouncement('app:undoError');
        lastSaved.error = 'Erro no servidor ao desfazer o treino. Tente novamente em instantes.';
      } else if (navigator.onLine === false) {
        forgetAnnouncement('app:undoError');
        lastSaved.error = 'Sem conexão para desfazer o treino. Verifique sua internet e tente novamente.';
      } else {
        forgetAnnouncement('app:undoError');
        lastSaved.error = usesAccountHistory()
          ? 'Não foi possível confirmar o desfazimento. Confira seu histórico ou tente novamente.'
          : 'Não foi possível confirmar o desfazimento. Confira a planilha ou tente novamente.';
      }
      renderStandaloneSavedResult();
    });
  }

  function renderStandaloneSavedResult(focusTarget) {
    if (!lastSaved || lastSaved.owner !== account) return;
    var isUndone = lastSaved.status === 'undone';
    var isConfirming = lastSaved.status === 'confirming';
    var isUndoing = lastSaved.status === 'undoing';
    var canUndo = lastSaved.status === 'saved' && C.isSubmissionId(lastSaved.id) &&
      lastSaved.removed && !queuedWorkout(lastSaved.id);

    var receipt = lastSaved;
    var backBtn = h('button', { type: 'button', class: 'btn-primary', text: 'Voltar à ficha', onclick: function () {
      if (standaloneBusy || receipt !== lastSaved || !currentCatalogOwner(receipt.owner, receipt.generation)) return;
      var shouldResume = receipt.removed;
      var saved = receipt.cardInput;
      var w = S.workout;
      if (receipt.status === 'saved' && receipt.next && saved && w.date === S.today && saved.date === w.date &&
          w.session === saved.session && S.view === 'workout' && S.catalog.next === receipt.next &&
          !rest.active && C.workoutFormEmpty(form())) {
        w.session = receipt.next;
        S.sessionPickerOpen = false;
        var list = cards();
        if (list.length && !list.some(function (card) { return card.open; })) list[0].open = true;
      }
      lastSaved = null;
      els.dock.hidden = false;
      showForm();
      if (shouldResume) resumeQueue(false);
    } });
    if (isUndoing) backBtn.disabled = true;

    var confirmBtn = null;
    var undoBtn = null;
    var controls = h('div', { class: 'standalone-actions' });
    // Redrawn with every status change of the saved card: spoken once through the live region.
    announce(lastSaved.error, 'app:undoError');
    if (lastSaved.error) {
      controls.appendChild(h('p', { class: 'standalone-undo-error', text: lastSaved.error }));
    }
    if (isConfirming || isUndoing) {
      confirmBtn = h('button', {
        type: 'button',
        class: 'btn-danger standalone-undo-confirm-btn',
        'aria-busy': isUndoing ? 'true' : null,
        text: isUndoing ? 'Desfazendo treino…' : 'Confirmar desfazimento',
        onclick: executeUndoWorkout,
      });
      var cancelBtn = h('button', {
        type: 'button',
        class: 'btn-soft',
        text: 'Cancelar',
        onclick: function () {
          if (standaloneBusy || !lastSaved) return;
          lastSaved.status = 'saved';
          lastSaved.error = '';
          renderStandaloneSavedResult('undo');
        },
      });
      if (isUndoing) {
        confirmBtn.disabled = true;
        cancelBtn.disabled = true;
      }
      controls.appendChild(h('div', {
        class: 'standalone-undo-confirm',
        role: 'region',
        'aria-label': 'Confirmar desfazimento',
      },
        h('p', {
          class: 'standalone-undo-confirm-text',
          text: usesAccountHistory() ? 'Remover este treino do seu histórico?' : 'Remover este treino da planilha? Essa ação desfaz o último registro enviado.',
        }),
        h('div', { class: 'standalone-undo-confirm-actions' }, confirmBtn, cancelBtn)));
    }
    controls.appendChild(backBtn);
    if (lastSaved.status === 'saved' && ShareCard && typeof ShareCard.openShareModal === 'function' && lastSaved.cardInput) {
      var savedCardInput = lastSaved.cardInput;
      controls.appendChild(h('button', {
        type: 'button',
        id: 'btn-share-workout-card',
        class: 'btn-soft sc-entry-btn',
        text: 'Compartilhar card',
        onclick: function (ev) {
          var model = ShareCard.buildWorkoutCardModel(savedCardInput);
          openShareCard(model, ev && ev.currentTarget);
        },
      }));
    }
    if (canUndo) {
      undoBtn = h('button', {
        type: 'button',
        class: 'btn-soft standalone-undo-btn',
        text: 'Desfazer treino',
        onclick: function () {
          if (standaloneBusy || !lastSaved) return;
          lastSaved.status = 'confirming';
          lastSaved.error = '';
          renderStandaloneSavedResult('confirm');
        },
      });
      controls.appendChild(undoBtn);
    }

    if (isUndone) {
      standalonePanel('Treino desfeito', usesAccountHistory() ? 'O treino saiu do seu histórico.' : 'O registro foi removido da planilha.',
        controls, 'Você pode voltar à ficha.');
    } else {
      var saved = lastSaved.cardInput;
      var recap = saved && saved.session ? saved.session + ' · ' + dateLabel(saved.date) +
        (saved.complete ? ' · Concluída' : ' · Parcial') : 'Registro confirmado pelo servidor.';
      var total = saved && saved.validSets;
      var coach = total ? total + (total === 1 ? ' série registrada.' : ' séries registradas.') : 'Registro confirmado.';
      if (lastSaved.hasChanges) {
        standalonePanel('Versão anterior salva', recap + '. As alterações mais recentes continuam como rascunho neste aparelho.',
          controls, 'Volte à ficha para conferir as alterações.');
      } else standalonePanel('Treino salvo', 'Sincronizado. ' + recap, controls, coach);
      if (isUndoing) say('thinking', 'Desfazendo treino…');
      else if (lastSaved.error) say('alert', lastSaved.error);
    }
    if (isConfirming && confirmBtn && typeof confirmBtn.focus === 'function') {
      confirmBtn.focus();
    } else if (focusTarget === 'undo' && undoBtn && typeof undoBtn.focus === 'function') {
      undoBtn.focus();
    }
  }

  function finishPending(status) {
    queueRetryDelay = 5000;
    var owner = account;
    var entry = pending;
    settleDraft(entry, status === 'saved');
    var removed = localWrite(pendingStorageKey(entry), null);
    pending = null;
    if (standalone) resetStandaloneVoiceState(false);
    S.screen = 'result';
    if (status === 'saved' || status === 'undone') {
      invalidateWorkoutReads();
      var savedCardInput = null;
      var hasChanges = false;
      if (status === 'saved' && entry && typeof entry.json === 'string') {
        try {
          var parsedEntry = JSON.parse(entry.json);
          if (parsedEntry && parsedEntry.args) {
            var savedKey = formKey(parsedEntry.args.date, parsedEntry.args.session);
            if (!savedWorkouts.has(savedKey)) savedWorkouts.set(savedKey, new Set());
            savedWorkouts.get(savedKey).add(entry.id);
            rememberReceipts();
            var current = S.workout.forms[savedKey];
            hasChanges = !!(current && current.id !== entry.id && !C.workoutFormEmpty(current));
            savedCardInput = extractWorkoutCardInput(parsedEntry.args);
          }
        } catch (e) { /* ignore malformed entry */ }
      }
      lastSaved = { id: entry.id, owner: owner, generation: sessionGen, status: status, error: '', removed: removed,
        cardInput: savedCardInput, hasChanges: hasChanges };
      renderStandaloneSavedResult();
      refreshStandaloneCatalog(owner);
      if (removed) resumeQueue(false);
      return;
    }
    lastSaved = null;
    standalonePanel('Treino recusado',
      'O servidor recusou este registro. Revise o rascunho antes de tentar novamente.',
      h('button', { type: 'button', class: 'btn-primary', text: 'Voltar ao rascunho', onclick: function () {
        els.dock.hidden = false;
        showForm();
        if (removed) resumeQueue(false);
      } }));
  }

  function submitStandalone(json) {
    if (standaloneBusy || !currentCatalogOwner(account, sessionGen)) return;
    lastSaved = null;
    var result = build();
    var payload = result.args ? serializePayload('workout', result.args, currentId()) : null;
    if (!payload || !payload.ok || payload.json !== json) { showForm(); goReview(); return; }
    var entry = { id: currentId(), json: json, queued: true, created: Date.now() };
    var existing = readEntry(pendingKey()) || readEntry(pendingStorageKey(entry));
    if (existing && existing.queued && existing.json !== json) {
      // Another tab queued a different version of this draft under the same id before its
      // storage event reached us. Keep both: this version goes under a new id, held until the
      // user chooses what to send.
      var twinId = C.newSubmissionId();
      var twin = serializePayload('workout', result.args, twinId);
      entry = { id: twinId, json: twin.json, queued: true, created: Date.now(), held: true };
      existing = null;
    }
    if (existing) {
      pending = existing;
      if (existing.conflict) showPending('conflict');
      else if (existing.held) showPending('divergent');
      else if (existing.queued && navigator.onLine !== false) savePending();
      else showPending(existing.queued ? 'waiting' : 'uncertain');
      return;
    }
    if (!entry.held) saveDraft();
    if (!localWrite(pendingStorageKey(entry), entry)) {
      say('alert', 'Não consegui guardar o rascunho neste dispositivo. Libere o armazenamento do navegador antes de enviar.');
      return;
    }
    // Until the decision is durable, retrying must still find the original
    // entry. Never give an unqueued edit an independent submission id.
    if (entry.held) {
      form().id = entry.id;
      saveDraft();
    }
    pending = entry;
    if (entry.held) showPending('divergent');
    else if (navigator.onLine === false) showPending('waiting');
    else savePending();
  }

  /** The user chose to send both versions of a draft: release the held one into the queue. */
  function releaseHeld() {
    if (!pending || !pending.held || standaloneBusy || !currentCatalogOwner(account, sessionGen)) return;
    var released = { id: pending.id, json: pending.json, queued: true, created: pending.created };
    if (!localWrite(pendingStorageKey(released), released)) {
      say('alert', 'Não consegui atualizar a fila neste dispositivo. Verifique o armazenamento do navegador.');
      return;
    }
    pending = released;
    resumeQueue(false);
  }

  function checkPending() { resolvePending(false); }
  function savePending() { resolvePending(true); }

  function resolvePending(write) {
    if (!pending || standaloneBusy || !currentCatalogOwner(account, sessionGen)) return;
    var submitGeneration = sessionGen;
    if (lastSaved && lastSaved.status === 'confirming') lastSaved.status = 'saved';
    clearTimeout(queueRetryTimer);
    stopRest(true);
    var owner = account;
    var id = pending.id;
    setStandaloneBusy(true);
    function ownsRequest() {
      if (!currentCatalogOwner(owner, submitGeneration) || !pending || pending.id !== id) return false;
      setStandaloneBusy(false);
      if (readEntry(pendingStorageKey(pending))) return true;
      // A sibling already resolved this item while our request was in flight.
      pending = null;
      S.screen = 'form';
      els.dock.hidden = false;
      activateCatalog(S.catalog);
      resumeQueue(false);
      return false;
    }
    if (standalone) resetStandaloneVoiceState(false);
    S.screen = 'pending';
    standalonePanel(write ? 'Salvando treino' : 'Verificando treino', 'Aguarde a resposta do servidor…');
    standaloneRequest(write ? 'workouts' : 'workouts/' + encodeURIComponent(id), write ? 'POST' : 'GET',
      write ? pending.json : undefined, owner).then(function (result) {
      if (!ownsRequest()) return;
      var status = result && result.status;
      if (status === 'saved' || status === 'undone' || (!write && status === 'rejected')) finishPending(status);
      else if (write) checkPending();
      else if (status === 'missing') showPending(pending.queued ? 'waiting' : 'missing');
      else showPending('uncertain');
    }).catch(function (err) {
      if (!ownsRequest()) return;
      if (standAuthFailure(err)) {
        // A different tab may already have put its new account in the shared cache.
        var snapshot = localRead(sessionKey);
        lockStandalone('Entre novamente para verificar seu treino.', !snapshot || snapshot.account === owner);
      } else if (err && err.status === 409 && err.code === 'account') {
        lockStandalone('A sessão mudou para outra conta. Entre novamente para abrir sua ficha.', true);
      } else if (write && err && err.status === 409 && err.code === 'submission_conflict') {
        pending.conflict = true;
        // Marked in storage, the conflict waits for the user while the next ready item is sent.
        if (pending.queued && localWrite(pendingStorageKey(pending), pending)) resumeQueue(false);
        else showPending('conflict');
      } else if (write && err && standRejectStatus(err.status)) {
        finishPending('rejected');
      } else if (write && err && err.status === 503) checkPending();
      else if (pending.queued) showPending('waiting');
      else if (write) checkPending();
      else showPending('uncertain');
    });
  }

  /* render / init ---------------------------------------------------------------------------- */

  function leaveProgressPhotos() {
    if (ProgressPhotos) ProgressPhotos.leave();
  }

  function render() {
    leaveProgressPhotos();
    clearRestAlert();
    strollStop(true);
    cancelReview(); // navigation (tab, date, restore) drops a review being prepared
    S.reviewView = '';
    focusedCard = null;
    S.focus = null;
    glance(null);
    perch(null);
    renderChrome();
    if (S.view === 'workout') renderWorkout(); else renderFood();
    updateMainForForm();
    updateMood();
  }

  function applyScheme() {
    var dark = inTelegram ? tg.colorScheme === 'dark'
      : !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-scheme', dark ? 'dark' : 'light');
    if (inTelegram && versionAtLeast('6.1')) {
      try { tg.setHeaderColor('secondary_bg_color'); tg.setBackgroundColor('secondary_bg_color'); } catch (e) { /* ignore */ }
    }
    if (S.catalog) { if (S.screen === 'form') updateMainForForm(); }
  }

  function fatal(line, text) {
    els.tabBar.hidden = true;
    els.dates.hidden = true;
    els.dock.hidden = true;
    if (els.voicePanel) els.voicePanel.hidden = true;
    if (els.dockMic) els.dockMic.hidden = true;
    syncForm({ intro: true });
    els.view.replaceChildren(h('div', { class: 'empty-plan mt-16' }, mascot('alert', line, text, 'base')));
    say('alert', line);
    if (tg && tg.MainButton) { try { tg.MainButton.hide(); } catch (e) { /* ignore */ } }
  }

  /** Plain-language reason for a catalog that could not be read. */
  function catalogProblem(err) {
    var m = String(err && err.message || err);
    var detail = inTelegram ? '' : ' (' + m + ')';
    if (err && err.code === 'no_catalog') {
      return ['Abra de novo pelo /app.', 'Este botão não trouxe a sua ficha. Mande /app no chat do bot: ele envia botões novos de Treino e Refeição.'];
    }
    if (/TextDecoder|DecompressionStream|is not defined|not a function|not supported/i.test(m)) {
      return ['Este Telegram está desatualizado.', 'O aplicativo não consegue abrir a ficha neste aparelho' + detail + '. Atualize o Telegram, ou registre pelo chat do bot como antes.'];
    }
    if (/inflate|base64|JSON|Unexpected|versão|inválid/i.test(m)) {
      return ['A ficha deste link veio quebrada.', 'Não consegui ler a ficha' + detail + '. Mande /app no chat do bot para receber botões novos.'];
    }
    return ['Não consegui abrir a ficha.', 'Algo deu errado ao abrir a ficha' + detail + '. Mande /app no chat do bot e tente de novo.'];
  }

  function loadCatalog(hash) {
    if (hash.blob) {
      // A stalled decompressor must not leave Shape saying "Carregando" forever.
      var timeout = new Promise(function (_, reject) {
        setTimeout(function () { reject(new Error('DecompressionStream not supported (tempo esgotado)')); }, 8000);
      });
      return Promise.race([C.decodeCatalog(hash.blob), timeout]);
    }
    if (inTelegram) { var e = new Error('link sem catálogo'); e.code = 'no_catalog'; return Promise.reject(e); }
    return fetch('dev/sample-catalog.json', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (raw) {
        var sample = C.normalizeCatalog(raw);
        sample.today = ''; // the sample's fixed date is not a stale link
        return sample;
      });
  }

  /** Shows and sends the catalog's spelling of each food (a chat draft may differ in case). */
  function canonicalizeFoodItems() {
    S.food.items.forEach(function (it) {
      if (it.kind === 'food') it.food = C.canonicalFood(it.food, S.catalog);
    });
  }

  function init() {
    applyScheme();
    ensureRestBar();
    ensureVoiceEls();
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) refreshWorkoutDay();
      if (!document.hidden) reconnectStandalone();
      if (document.hidden) {
        if (pilotCleanup) closeSheet();
        if (trainingFocus) trainingFocus.arrival = null;
        releaseRestWakeLock();
        if (voiceCtrl) voiceCtrl.hide();
      } else if (rest.active && !restPageSuspended) {
        syncRestClock();
        acquireRestWakeLock();
      }
    });
    if (window.addEventListener) {
      window.addEventListener('focus', function () {
        if (!document.hidden) refreshWorkoutDay();
        reconnectStandalone();
        if (!document.hidden && rest.active && !restPageSuspended) {
          syncRestClock();
          acquireRestWakeLock();
        }
      });
      window.addEventListener('pagehide', function () {
        mmOnStream(null); // Release the voice meter even if another cleanup fails.
        if (pilotCleanup) closeSheet();
        if (standalone) suspendRest();
        else stopRest(true);
        releaseRestWakeLock();
        if (standalone) {
          resetStandaloneVoiceState(false);
        } else if (voiceCtrl) {
          voiceCtrl.hide();
        }
      });
      if (standalone) window.addEventListener('pageshow', function () {
        if (!restPageSuspended) return;
        restPageSuspended = false;
        if (!account) return;
        var cached = localRead(sessionKey);
        if (cached ? !ownsSnapshot(cached) : restCachedAccount) {
          lockStandalone('A sessão mudou. Entre para abrir sua ficha.', false);
          return;
        }
        var savedPending = !standaloneBusy && readPending();
        if (savedPending) {
          pending = savedPending;
          if (savedPending.queued) resumeQueue(false);
          else showPending('uncertain');
          return;
        }
        if (rest.active) restoreRest();
        refreshWorkoutDay();
        reconnectStandalone();
      });
    }
    if (tg) {
      try { tg.ready(); tg.expand(); } catch (e) { /* ignore */ }
      if (inTelegram) {
        tg.onEvent('themeChanged', applyScheme);
        tg.onEvent('viewportChanged', function (ev) {
          if (((ev && ev.isExpanded === false) || (tg && tg.isExpanded === false)) && voiceCtrl) voiceCtrl.collapse();
        });
        if (tg.MainButton) tg.MainButton.onClick(onMain);
        if (tg.BackButton) tg.BackButton.onClick(onBack);
      }
    }
    if (!inTelegram) {
      els.banner.hidden = standalone;
      els.dock.hidden = false;
      document.documentElement.style.setProperty('--dock-h', '72px');
      els.dockPrimary.addEventListener('click', onMain);
      if (window.matchMedia) {
        var mq = window.matchMedia('(prefers-color-scheme: dark)');
        if (mq && mq.addEventListener) mq.addEventListener('change', applyScheme);
        else if (mq && mq.addListener) mq.addListener(applyScheme);
      }
    }

    if (standalone) { initStandalone(); return; }
    var hash = launch;
    S.view = hash.view;
    loadCatalog(hash).then(activateCatalog).catch(function (err) {
      if (!inTelegram && !hash.blob) {
        fatal('O catálogo de exemplo não carregou.', 'Não consegui carregar dev/sample-catalog.json (' + err.message + '). Sirva a pasta apps/miniapp por HTTP.');
        return;
      }
      var why = catalogProblem(err);
      fatal(why[0], why[1]);
    });
  }

  function activateCatalog(catalog) {
      S.catalog = catalog;
      if (catalog.view) S.view = catalog.view;
      S.dates = C.dateOptions(catalog.tz);
      S.today = S.dates[0].key;
      S.workout = { date: S.today, session: catalog.next, forms: {}, previous: [] };
      S.food = { date: S.today, meal: '', items: [], mode: 'food', compose: null, waterAdd: 0, waterId: '', waterLegacyL: null, waterRestored: false };

      store = C.draftStore(storage, standalone ? 'standalone:' + account : catalog.client);
      if (!standalone) {
        try { if (storage) storage.removeItem(LEGACY_DRAFT_KEY); } catch (e) { /* ignore */ }
      }
      var invalidDraft = false;
      var drafts = store.loadWorkouts(S.today).filter(function (d) {
        if (catalog.sessions.indexOf(d.session) < 0) {
          if (standalone && typeof d.session === 'string' && d.session && C.validWorkoutCards(d.cards) &&
              !C.workoutFormEmpty(d)) S.workout.previous.push(d);
          return false;
        }
        if (C.validWorkoutCards(d.cards)) return true;
        invalidDraft = true;
        return false;
      });
      drafts.forEach(function (d) {
        d.cards.forEach(function (card) {
          var row = planRowFor(card.name, d.session);
          if (row) { card.p = row.p; card.l = row.l; }
        });
        S.workout.forms[formKey(d.date, d.session)] = { id: d.id, date: d.date, session: d.session, complete: !!d.complete, cards: d.cards, touchedAt: d.savedAt };
        rememberDraft(S.workout.forms[formKey(d.date, d.session)], false);
      });
      // Reopen where the user was: the most recently edited workout draft.
      var latest = drafts.slice().sort(function (a, b) { return (b.savedAt || 0) - (a.savedAt || 0); })[0];
      if (latest) { S.workout.date = latest.date; S.workout.session = latest.session; }
      var foodDraft = !catalog.prefillFood ? store.loadFood(S.today) : null;
      if (catalog.prefillFood) {
        var pre = catalog.prefillFood;
        var validDate = S.dates.some(function (d) { return d.key === pre.date; });
        S.view = 'food';
        S.food = {
          id: C.isSubmissionId(pre.id) ? pre.id : C.newSubmissionId(),
          date: validDate ? pre.date : S.today,
          meal: pre.meal || '',
          items: pre.items.slice(),
          mode: 'food',
          compose: null,
          waterAdd: 0,
          waterId: '',
          waterLegacyL: null,
          waterRestored: false,
        };
      } else if (foodDraft) {
        S.food.id = foodDraft.id;
        S.food.date = foodDraft.date;
        S.food.meal = foodDraft.meal || '';
        S.food.items = foodDraft.items;
      }
      canonicalizeFoodItems();
      if (foodDraft) rememberDraft(S.food, true);
      var draft = !!(latest || foodDraft);
      var first = cards()[0];
      if (first && !cards().some(function (c) { return c.open; })) first.open = true;
      render();
      if (catalog.prefillFood) {
        say('idle', 'Rascunho carregado! Ajuste as gramas ou troque itens antes de enviar.');
        choreograph('notice');
      } else if (invalidDraft) say('alert', 'Um rascunho inválido não pôde ser aberto. Confira a ficha antes de registrar.');
      else if (draft) say('idle', 'Rascunho recuperado. Continue de onde parou.');
      if (!standalone || hasFeature('voice')) initVoice();
      if (catalog.ft) {
        var timeout = new Promise(function (resolve) {
          setTimeout(function () { resolve(Object.assign({}, catalog, { tableStatus: 'unavailable', freeFoods: true })); }, 8000);
        });
        Promise.race([C.loadFoodTable(catalog), timeout]).then(function (loaded) {
          S.catalog = loaded;
          canonicalizeFoodItems();
          if (S.view !== 'food' || S.screen !== 'form' || isVoiceActive()) return;
          var active = document.activeElement;
          var label = active && active.getAttribute('aria-label');
          var start = active && active.selectionStart, end = active && active.selectionEnd;
          renderFood();
          if (label) {
            var inputs = Array.prototype.slice.call(els.view.querySelectorAll('input'))
              .concat(Array.prototype.slice.call(els.view.querySelectorAll('textarea')));
            Array.prototype.some.call(inputs, function (input) {
              if (input.getAttribute('aria-label') !== label) return false;
              input.focus();
              if (input.setSelectionRange && typeof start === 'number') input.setSelectionRange(start, end);
              return true;
            });
          }
        });
      }
  }

  try {
    init();
  } catch (err) {
    var why = catalogProblem(err);
    fatal(why[0], why[1]);
  }
  window.__shapeStarted = true;
})();
