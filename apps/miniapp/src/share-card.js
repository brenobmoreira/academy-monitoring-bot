/**
 * Shape Phase 6 · PR 3: Shareable Ember Cards (100% client-side Canvas 1080px, PNG or JPEG).
 * Bloco 3 · PR 3B: optional photo background that never leaves the device (no upload, no storage).
 * Classic browser script exposing global `ShapeShareCard` (and `module.exports` under Node).
 * Zero external deps, strict privacy (no body weight, measurements, calories, macros, or absolute kg),
 * and strict DOM/XSS safety (exclusively createElement + textContent; Canvas fillText only).
 */
(function (root) {
  'use strict';

  var FORMATS = {
    story: { id: 'story', label: 'Stories 9:16', width: 1080, height: 1920 },
    feed: { id: 'feed', label: 'Feed 4:5', width: 1080, height: 1350 },
  };

  var THEMES = {
    dark: {
      id: 'dark',
      label: 'Ember Escuro',
      bg: '#0B0A09',
      glow: '#EA580C',
      glowRgbaStart: 'rgba(234, 88, 12, 0.22)',
      glowRgbaMid: 'rgba(234, 88, 12, 0.08)',
      glowRgbaEnd: 'rgba(234, 88, 12, 0)',
      text: '#FAF7F5',
      secondary: '#A39A93',
      border: 'rgba(255,255,255,0.09)',
      accent: '#F97316',
      highlightBg: 'rgba(249, 115, 22, 0.08)',
      orbCore: '#FF8A4C',
      orbMid: '#EA580C',
      orbEdge: '#7C2D12',
      orbTrack: 'rgba(255, 255, 255, 0.14)',
      orbShine: 'rgba(255, 255, 255, 0.28)',
      faceInk: '#1A0A02',
    },
    light: {
      id: 'light',
      label: 'Stone Claro',
      bg: '#F6F3EE',
      glow: '#EA580C',
      glowRgbaStart: 'rgba(234, 88, 12, 0.14)',
      glowRgbaMid: 'rgba(234, 88, 12, 0.05)',
      glowRgbaEnd: 'rgba(234, 88, 12, 0)',
      text: '#181412',
      secondary: '#5F5751',
      border: 'rgba(24,20,18,0.10)',
      accent: '#C2410C',
      highlightBg: 'rgba(194, 65, 12, 0.07)',
      orbCore: '#FB923C',
      orbMid: '#EA580C',
      orbEdge: '#9A3412',
      orbTrack: 'rgba(24, 20, 18, 0.12)',
      orbShine: 'rgba(255, 255, 255, 0.35)',
      faceInk: '#1A0A02',
    },
  };

  // Colours for text drawn over a photo, checked against the worst case: a white photo under
  // the scrim at scrimTextAlpha. The theme's #F97316 and #A39A93 fail there and are not used.
  var PHOTO_PALETTE = {
    scrim: '#0B0A09',
    scrimRgb: '11, 10, 9',
    scrimTextAlpha: 0.72,
    scrimOpenAlpha: 0.25,
    text: '#FAF7F5',
    secondary: '#E7E0DA',
    accent: '#FDBA74',
  };
  var PHOTO_THEME = Object.assign({}, THEMES.dark, {
    text: PHOTO_PALETTE.text,
    secondary: PHOTO_PALETTE.secondary,
    accent: PHOTO_PALETTE.accent,
    border: 'rgba(255,255,255,0.18)',
    highlightBg: 'rgba(11, 10, 9, 0.32)',
  });
  var PHOTO_MAX_SIDE = 2160;
  var JPEG_QUALITY = 0.9;

  var MONTH_SHORT = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
  var MONTH_FULL = [
    'JANEIRO', 'FEVEREIRO', 'MARÇO', 'ABRIL', 'MAIO', 'JUNHO',
    'JULHO', 'AGOSTO', 'SETEMBRO', 'OUTUBRO', 'NOVEMBRO', 'DEZEMBRO',
  ];
  var MONTH_TITLE = [
    'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
    'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
  ];

  var SANS_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
  var MONO_FONT = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace';

  // Fold fullwidth/compatibility Unicode (NFKC: "８０ｋｇ" -> "80kg", "㎏" -> "kg")
  // and strip accents (NFD: "proteína" -> "proteina") for reliable privacy matching
  function foldAscii(str) {
    var s = String(str || '');
    if (typeof s.normalize === 'function') {
      s = s.normalize('NFKC').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    }
    return s;
  }

  // Patterns blocking body weight, measurements, body fat %, calories, macros, or absolute loads
  var PRIVATE_UNIT_RE = /\d+(?:[.,]\d+)?\s*(?:%|kg|kgs|quilos?|kilos?|lb|lbs|libras?|cm|mm|kcal|cal|calorias?|gr?|gramas?|mg|ml)(?=$|[^a-z])|\d+(?:[.,]\d+)?\s*%/i;
  var PRIVATE_KEYWORD_RE = /(?:^|[^a-z])(?:bf|body\s*fat|gordura|imc|bmi|peso|massa\s*(?:magra|gorda|corporal|muscular)|cintura|quadril|abdom(?:en|inal)?|torax|kcal|calorias?|proteinas?|carbos?|carboidratos?|macros?|fibras?|kgs?|quilos?|kilos?|lbs?|libras?|gramas?)(?=$|[^a-z])/i;
  var LARGE_NUMBER_RE = /(?:^|[^a-z0-9])\d{2,}(?:[.,]\d+)?(?=$|[^a-z0-9])/i;
  // "80x5", "80k", "5x80": sets/load shorthands glued to letters, missed by the pattern above
  var LOAD_SHORTHAND_RE = /\d{2,}(?:[.,]\d+)?\s*[xk](?![a-z])|\d\s*x\s*\d{2,}/i;
  var PR_TITLE_PREFIX = 'Novo recorde · ';

  function cleanStr(raw, maxLen) {
    var s = String(raw === null || raw === undefined ? '' : raw).replace(/\s+/g, ' ').trim();
    if (!s) return '';
    if (maxLen && s.length > maxLen) {
      return s.slice(0, Math.max(1, maxLen - 1)).trim() + '…';
    }
    return s;
  }

  function hasPrivateMetricText(raw, opts) {
    var folded = foldAscii(raw);
    if (!folded) return false;
    if (PRIVATE_UNIT_RE.test(folded)) return true;
    if (PRIVATE_KEYWORD_RE.test(folded)) return true;
    if (opts && opts.blockLargeNumbers && (LARGE_NUMBER_RE.test(folded) || LOAD_SHORTHAND_RE.test(folded))) return true;
    return false;
  }

  // Exercise names: "45°" is an angle, and "Peso Morto" is a lift ("peso" only leaks next to a number)
  function isSafeExerciseName(name) {
    var s = foldAscii(name).replace(/(^|\D)(30|45|90)\s*°/g, '$1');
    if (!/\d/.test(s)) s = s.replace(/(^|[^a-z])peso(?=$|[^a-z])/gi, '$1');
    return !hasPrivateMetricText(s, { blockLargeNumbers: true });
  }

  function sanitizeSafeText(raw, fallback, maxLen, opts) {
    var s = cleanStr(raw, maxLen || 90);
    if (!s || hasPrivateMetricText(s, opts)) return fallback || '';
    return s;
  }

  function safeInt(raw, fallback) {
    var n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return fallback === undefined ? 0 : fallback;
    return Math.floor(n);
  }

  function formatCardDate(isoDate) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
    if (!m) return '';
    var monIdx = Number(m[2]) - 1;
    var mon = MONTH_SHORT[monIdx];
    if (!mon) return '';
    return m[3] + ' ' + mon + ' ' + m[1];
  }

  function formatSeasonMonth(monthStr, titleCase) {
    var m = /^(\d{4})-(\d{2})$/.exec(String(monthStr || '').trim());
    if (!m) return '';
    var idx = Number(m[2]) - 1;
    var table = titleCase ? MONTH_TITLE : MONTH_FULL;
    var name = table[idx];
    if (!name) return '';
    return name + ' ' + m[1];
  }

  function formatHandle(handle, displayName) {
    var rawHandle = sanitizeSafeText(handle, '', 32, { blockLargeNumbers: true });
    if (rawHandle) {
      if (rawHandle.charAt(0) === '@') return rawHandle;
      if (!/\s/.test(rawHandle)) return '@' + rawHandle;
      return rawHandle;
    }
    var rawName = sanitizeSafeText(displayName, '', 32, { blockLargeNumbers: true });
    if (rawName) return rawName;
    return '@shape';
  }

  function safeIsoDateToken(raw) {
    var m = /^(\d{4}-\d{2}-\d{2})$/.exec(String(raw || '').trim());
    return m ? m[1] : '';
  }

  function safeMonthToken(raw) {
    var m = /^(\d{4}-\d{2})$/.exec(String(raw || '').trim());
    return m ? m[1] : '';
  }

  function safeFilenameSlug(raw) {
    var s = String(raw || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
    return s || 'card';
  }

  function clamp01(v) {
    var n = Number(v);
    if (!Number.isFinite(n)) return 0.75;
    if (n < 0) return 0;
    if (n > 1) return 1;
    return n;
  }

  // ---------------------------------------------------------------------------
  // Pure model builders (strict privacy: whitelist-only fields)
  // ---------------------------------------------------------------------------

  function buildWorkoutCardModel(input) {
    var src = (input && typeof input === 'object') ? input : {};
    var sessionRaw = sanitizeSafeText(src.session, '', 28, { blockLargeNumbers: true });
    var title = sessionRaw ? (sessionRaw + ' feito.') : 'Treino feito.';
    var dateToken = safeIsoDateToken(src.date);
    var dateStr = formatCardDate(dateToken);

    // Unique muscle groups preserving order
    var rawGroups = [];
    if (Array.isArray(src.muscleGroups)) {
      src.muscleGroups.forEach(function (g) { rawGroups.push(g); });
    }
    if (Array.isArray(src.exercises)) {
      src.exercises.forEach(function (ex) {
        if (ex && typeof ex === 'object') {
          if (ex.muscleGroup) rawGroups.push(ex.muscleGroup);
          else if (ex.group) rawGroups.push(ex.group);
        }
      });
    }
    var seen = {};
    var groups = [];
    rawGroups.forEach(function (g) {
      var clean = sanitizeSafeText(g, '', 24, { blockLargeNumbers: true });
      var key = clean.toLowerCase();
      if (clean && !seen[key]) {
        seen[key] = true;
        groups.push(clean);
      }
    });
    var subtitle = groups.length
      ? groups.slice(0, 4).join(' · ') + (groups.length > 4 ? ' +' + (groups.length - 4) : '')
      : 'Treino registrado';

    // Valid sets & exercise count (never reading kg / load)
    var validSets = 0;
    if (src.validSets !== undefined && src.validSets !== null) {
      validSets = safeInt(src.validSets, 0);
    } else if (Array.isArray(src.exercises)) {
      src.exercises.forEach(function (ex) {
        if (!ex || typeof ex !== 'object') return;
        if (Array.isArray(ex.work)) validSets += ex.work.length;
        else if (Number.isFinite(Number(ex.sets))) validSets += safeInt(ex.sets, 0);
      });
    }

    var exercisesCount = (src.exercisesCount !== undefined && src.exercisesCount !== null)
      ? safeInt(src.exercisesCount, 0)
      : (Array.isArray(src.exercises) ? src.exercises.length : 0);

    // "PR batido" variant: exercise name only, never the load
    var prExercise = cleanStr(src.prExercise, 44);
    var prCount = safeInt(src.prCount, 0);
    if (prExercise) {
      title = isSafeExerciseName(prExercise) ? PR_TITLE_PREFIX + prExercise : 'Novo recorde.';
      prCount = Math.max(1, prCount);
    }
    var streakDays = safeInt(src.streakDays, 0);
    var hasWorkoutData = validSets > 0 || exercisesCount > 0;
    var complete = hasWorkoutData && src.complete !== false;

    var metric1 = { label: 'SÉRIES VÁLIDAS', value: String(validSets), accent: true };
    var metric2 = prCount > 0
      ? { label: 'NOVOS RECORDES', value: prCount + (prCount === 1 ? ' PR' : ' PRs'), accent: false }
      : { label: 'EXERCÍCIOS', value: String(exercisesCount), accent: false };
    var metric3 = !hasWorkoutData
      ? { label: 'STATUS', value: '—', accent: false }
      : (streakDays > 0
        ? { label: 'SEQUÊNCIA', value: streakDays + 'd', accent: false }
        : (complete
          ? { label: 'CONCLUÍDO', value: '100%', accent: false }
          : { label: 'BLOCOS', value: String(Math.max(1, groups.length || exercisesCount || 1)), accent: false }));

    var defaultHighlight = prCount > 0
      ? (prCount === 1
        ? '1 novo recorde pessoal hoje — evolução real.'
        : prCount + ' novos recordes pessoais hoje — evolução real.')
      : 'Mais um tijolo na constância.';
    var highlight = sanitizeSafeText(src.highlight || src.prHighlight, defaultHighlight, 96);

    var footerLeft = formatHandle(src.handle || src.account, src.displayName);
    var progress = !hasWorkoutData
      ? 0
      : (src.progress !== undefined
        ? clamp01(src.progress)
        : (complete ? 1 : (validSets > 0 ? 0.78 : 0.5)));

    return {
      kind: 'workout',
      exportable: hasWorkoutData,
      eyebrowLeft: 'SHAPE · SHAPING',
      eyebrowRight: dateStr,
      title: title,
      subtitle: subtitle,
      metrics: [metric1, metric2, metric3],
      highlight: highlight,
      footerLeft: footerLeft,
      footerRight: 'Shape',
      progress: progress,
      filename: 'shape-treino-' + safeFilenameSlug(dateToken || 'card') + '.png',
      shareTitle: 'Shape · Card de treino',
      shareText: 'Treino registrado no Shape.',
    };
  }

  function buildStreakCardModel(input) {
    var src = (input && typeof input === 'object') ? input : {};
    var isLeague = src.source === 'league';
    var footerLeft = formatHandle(src.handle || src.account, src.displayName);

    if (isLeague) {
      var leagueName = sanitizeSafeText(src.leagueName, 'Liga mensal', 32, { blockLargeNumbers: true });
      var monthToken = safeMonthToken(src.month);
      var dateToken = safeIsoDateToken(src.date);
      var monthUpper = formatSeasonMonth(monthToken, false);
      var monthTitle = formatSeasonMonth(monthToken, true);
      var eyebrowRight = monthUpper || formatCardDate(dateToken);
      var rank = safeInt(src.rank, 0);
      var points = safeInt(src.points, 0);
      var hasWorkouts = src.workoutsCount !== undefined && src.workoutsCount !== null;
      var workoutsCount = safeInt(src.workoutsCount, 0);
      var activeDays = safeInt(src.activeDays, 0);
      var pointsToNext = safeInt(src.pointsToNext, 0);
      var leaderPoints = safeInt(src.leaderPoints, 0);

      var leagueTitle = (rank === 1 && points > 0)
        ? 'Líder da liga.'
        : (rank > 0 ? ('#' + rank + ' na Liga.') : 'Na temporada.');
      var leagueSubtitle = monthTitle ? (leagueName + ' · ' + monthTitle) : leagueName;

      var lm1 = { label: 'POSIÇÃO', value: rank > 0 ? ('#' + rank) : '—', accent: true };
      var lm2 = { label: 'PONTOS', value: String(points), accent: false };
      var lm3 = hasWorkouts
        ? { label: 'TREINOS', value: String(workoutsCount), accent: false }
        : { label: 'DIAS ATIVOS', value: activeDays + 'd', accent: false };

      var defaultLeagueHighlight;
      if (rank === 1 && points > 0) {
        defaultLeagueHighlight = 'Liderando a temporada · mantém o ritmo.';
      } else if (pointsToNext > 0) {
        defaultLeagueHighlight = 'Faltam ' + pointsToNext + ' pts pra subir no pódio.';
      } else if (points > 0) {
        defaultLeagueHighlight = 'Cada treino conta na temporada.';
      } else {
        defaultLeagueHighlight = 'Temporada aberta · bora pontuar.';
      }
      var leagueHighlight = sanitizeSafeText(src.highlight, defaultLeagueHighlight, 96);

      var leagueProgress = src.progress !== undefined
        ? clamp01(src.progress)
        : (rank === 1 && points > 0
          ? 1
          : (points > 0
            ? clamp01(0.35 + (points / Math.max(points, leaderPoints || 100)) * 0.55)
            : 0.25));

      return {
        kind: 'streak',
        source: 'league',
        exportable: true,
        eyebrowLeft: 'SHAPE · SHAPING',
        eyebrowRight: eyebrowRight,
        title: leagueTitle,
        subtitle: leagueSubtitle,
        metrics: [lm1, lm2, lm3],
        highlight: leagueHighlight,
        footerLeft: footerLeft,
        footerRight: 'Shape',
        progress: leagueProgress,
        filename: 'shape-liga-' + safeFilenameSlug(monthToken || 'mensal') + '.png',
        shareTitle: 'Shape · Card da liga',
        shareText: monthTitle ? ('Temporada de ' + monthTitle + ' no Shape.') : 'Temporada da liga no Shape.',
      };
    }

    // Progress mode (strictly ignoring weightSeries, measuresSeries, weightKg, waistCm, kcal, macros)
    var weeks = safeInt(src.weeks, 0) || (Array.isArray(src.weeklyConsistency) ? src.weeklyConsistency.length : 12);
    var streakObj = (src.streak && typeof src.streak === 'object') ? src.streak : {};
    var streakDays = src.streakDays !== undefined ? safeInt(src.streakDays, 0) : safeInt(streakObj.currentDays, 0);
    var bestStreakDays = src.bestStreakDays !== undefined ? safeInt(src.bestStreakDays, 0) : safeInt(streakObj.bestDays, 0);

    var pWorkouts = 0;
    if (src.workoutsCount !== undefined && src.workoutsCount !== null) {
      pWorkouts = safeInt(src.workoutsCount, 0);
    } else if (Array.isArray(src.weeklyConsistency)) {
      src.weeklyConsistency.forEach(function (wk) {
        if (wk && typeof wk === 'object') pWorkouts += safeInt(wk.workouts, 0);
      });
    }

    var pActiveDays = 0;
    if (src.activeDays !== undefined && src.activeDays !== null) {
      pActiveDays = safeInt(src.activeDays, 0);
    } else if (Array.isArray(src.heatmap)) {
      src.heatmap.forEach(function (cell) {
        if (cell && safeInt(cell.level, 0) > 0) pActiveDays += 1;
      });
    }

    var pPrCount = 0;
    if (src.prCount !== undefined && src.prCount !== null) {
      pPrCount = safeInt(src.prCount, 0);
    } else if (Array.isArray(src.prs)) {
      pPrCount = src.prs.length;
    }

    var pSetsCount = safeInt(src.validSets, 0);
    var pDateToken = safeIsoDateToken(src.date);
    var pDate = formatCardDate(pDateToken);
    var pEyebrowRight = pDate || (weeks + ' SEMANAS');

    var pTitle = pWorkouts > 0
      ? (pWorkouts + (pWorkouts === 1 ? ' treino no ciclo.' : ' treinos no ciclo.'))
      : (streakDays > 0
        ? (streakDays + (streakDays === 1 ? ' dia seguido.' : ' dias seguidos.'))
        : 'Constância em alta.');

    var pSubtitle = streakDays > 0
      ? ('Sequência de ' + streakDays + (streakDays === 1 ? ' dia' : ' dias') + ' · Ciclo de ' + weeks + ' semanas')
      : ('Ciclo de ' + weeks + ' semanas · Disciplina em dia');

    var pm1 = { label: 'TREINOS', value: String(pWorkouts), accent: true };
    var pm2 = pSetsCount > 0
      ? { label: 'SÉRIES', value: String(pSetsCount), accent: false }
      : (pActiveDays > 0
        ? { label: 'ATIVOS', value: pActiveDays + 'd', accent: false }
        : { label: 'SEQUÊNCIA', value: streakDays + 'd', accent: false });
    var pm3 = pPrCount > 0
      ? { label: 'PRs', value: String(pPrCount), accent: false }
      : { label: 'SEMANAS', value: String(weeks), accent: false };

    var defaultProgressHighlight;
    if (bestStreakDays > 1 && streakDays >= bestStreakDays) {
      defaultProgressHighlight = 'Melhor sequência ativa: ' + bestStreakDays + ' dias seguidos.';
    } else if (pPrCount > 0) {
      defaultProgressHighlight = pPrCount + (pPrCount === 1
        ? ' recorde pessoal registrado no ciclo.'
        : ' recordes pessoais registrados no ciclo.');
    } else {
      defaultProgressHighlight = 'Constância silenciosa constrói resultado.';
    }
    var pHighlight = sanitizeSafeText(src.highlight, defaultProgressHighlight, 96);

    var pProgress = src.progress !== undefined
      ? clamp01(src.progress)
      : clamp01(Math.max(0.22, (pWorkouts || streakDays || 1) / Math.max(1, weeks * 3)));

    return {
      kind: 'streak',
      source: 'progress',
      exportable: true,
      eyebrowLeft: 'SHAPE · SHAPING',
      eyebrowRight: pEyebrowRight,
      title: pTitle,
      subtitle: pSubtitle,
      metrics: [pm1, pm2, pm3],
      highlight: pHighlight,
      footerLeft: footerLeft,
      footerRight: 'Shape',
      progress: pProgress,
      filename: 'shape-progresso-' + safeFilenameSlug(pDateToken || (weeks + 's')) + '.png',
      shareTitle: 'Shape · Card de consistência',
      shareText: 'Consistência registrada no Shape.',
    };
  }

  function validateAndNormalizeModel(raw) {
    if (!raw || typeof raw !== 'object') {
      return { ok: false, reason: 'invalid_model' };
    }
    if (raw.exportable === false) {
      return { ok: false, reason: 'incomplete_model' };
    }
    var rawTitle = cleanStr(raw.title, 64);
    var title = rawTitle.indexOf(PR_TITLE_PREFIX) === 0
      ? (isSafeExerciseName(rawTitle.slice(PR_TITLE_PREFIX.length)) ? rawTitle : '')
      : sanitizeSafeText(rawTitle, '', 64);
    if (!title) {
      return { ok: false, reason: 'missing_title' };
    }
    if (!Array.isArray(raw.metrics)) {
      return { ok: false, reason: 'missing_metrics' };
    }
    var safeMetrics = [];
    for (var i = 0; i < raw.metrics.length && safeMetrics.length < 3; i++) {
      var item = raw.metrics[i];
      if (!item || typeof item !== 'object') continue;
      var label = sanitizeSafeText(item.label, '', 24);
      var rawVal = cleanStr(item.value, 24);
      var value = rawVal === '100%' ? '100%' : sanitizeSafeText(rawVal, '', 24);
      if (!label || !value) continue;
      safeMetrics.push({ label: label, value: value, accent: !!item.accent });
    }
    if (!safeMetrics.length) {
      return { ok: false, reason: 'missing_metrics' };
    }
    var safeFile = 'shape-card.png';
    if (typeof raw.filename === 'string' && !hasPrivateMetricText(raw.filename)) {
      var stripped = raw.filename.replace(/\.png$/i, '');
      var slug = safeFilenameSlug(stripped);
      if (slug) safeFile = slug + '.png';
    }
    return {
      ok: true,
      model: {
        kind: raw.kind === 'streak' ? 'streak' : 'workout',
        source: raw.source || '',
        exportable: true,
        eyebrowLeft: sanitizeSafeText(raw.eyebrowLeft, 'SHAPE · SHAPING', 32) || 'SHAPE · SHAPING',
        eyebrowRight: sanitizeSafeText(raw.eyebrowRight, '', 32),
        title: title,
        subtitle: sanitizeSafeText(raw.subtitle, '', 64),
        metrics: safeMetrics,
        highlight: sanitizeSafeText(raw.highlight, 'Mais um tijolo na constância.', 96) || 'Mais um tijolo na constância.',
        footerLeft: sanitizeSafeText(raw.footerLeft, '@shape', 32, { blockLargeNumbers: true }) || '@shape',
        footerRight: 'Shape',
        progress: clamp01(raw.progress),
        filename: safeFile,
        shareTitle: sanitizeSafeText(raw.shareTitle, 'Shape', 60) || 'Shape',
        shareText: sanitizeSafeText(raw.shareText, '', 120),
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Canvas 2D rendering (100% native, zero external images / zero CORS taint)
  // ---------------------------------------------------------------------------

  function measureTextWidth(ctx, text) {
    if (ctx && typeof ctx.measureText === 'function') {
      var m = ctx.measureText(text);
      if (m && Number.isFinite(m.width)) return m.width;
    }
    return String(text || '').length * 16;
  }

  function truncateToWidth(ctx, text, maxWidth) {
    var str = String(text || '');
    if (!str || measureTextWidth(ctx, str) <= maxWidth) return str;
    var ellipsis = '…';
    var lo = 0;
    var hi = str.length;
    while (lo < hi) {
      var mid = Math.ceil((lo + hi) / 2);
      if (measureTextWidth(ctx, str.slice(0, mid) + ellipsis) <= maxWidth) lo = mid;
      else hi = mid - 1;
    }
    return str.slice(0, Math.max(1, lo)).trim() + ellipsis;
  }

  function wrapLines(ctx, text, maxWidth, maxLines) {
    var clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    var words = clean.split(' ');
    var lines = [];
    var current = '';
    for (var i = 0; i < words.length; i++) {
      var word = words[i];
      var candidate = current ? (current + ' ' + word) : word;
      if (measureTextWidth(ctx, candidate) <= maxWidth || !current) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
        if (lines.length === maxLines - 1) {
          var rest = [current].concat(words.slice(i + 1)).join(' ');
          lines.push(truncateToWidth(ctx, rest, maxWidth));
          return lines;
        }
      }
    }
    if (current) lines.push(truncateToWidth(ctx, current, maxWidth));
    return lines.slice(0, maxLines);
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    var rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function drawShapingMascot(ctx, cx, cy, radius, progress, theme) {
    var prog = clamp01(progress);
    var ringR = radius * 1.24;
    var ringW = Math.max(6, Math.round(radius * 0.14));

    ctx.save();

    // Outer progress ring track
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = theme.orbTrack;
    ctx.lineWidth = ringW;
    ctx.stroke();

    // Proportional Ember progress arc
    if (prog > 0) {
      var startAngle = -Math.PI / 2;
      var endAngle = startAngle + (Math.PI * 2 * Math.max(0.08, prog));
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, startAngle, endAngle);
      ctx.strokeStyle = theme.accent;
      ctx.lineWidth = ringW;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // Main Ember Orb with radial gradient
    var grad = ctx.createRadialGradient(
      cx - radius * 0.32, cy - radius * 0.34, radius * 0.12,
      cx, cy, radius
    );
    grad.addColorStop(0, theme.orbCore);
    grad.addColorStop(0.62, theme.orbMid);
    grad.addColorStop(1, theme.orbEdge);

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();

    // Soft specular highlight
    ctx.beginPath();
    ctx.arc(cx - radius * 0.28, cy - radius * 0.30, radius * 0.24, 0, Math.PI * 2);
    ctx.fillStyle = theme.orbShine;
    ctx.fill();

    // Expressive eyes
    var eyeOffsetX = radius * 0.28;
    var eyeOffsetY = -radius * 0.06;
    var eyeR = Math.max(3, radius * 0.12);
    ctx.fillStyle = theme.faceInk;

    ctx.beginPath();
    ctx.arc(cx - eyeOffsetX, cy + eyeOffsetY, eyeR, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx + eyeOffsetX, cy + eyeOffsetY, eyeR, 0, Math.PI * 2);
    ctx.fill();

    // Micro eye glints
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    var glintR = Math.max(1.5, eyeR * 0.36);
    ctx.beginPath();
    ctx.arc(cx - eyeOffsetX - eyeR * 0.25, cy + eyeOffsetY - eyeR * 0.28, glintR, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx + eyeOffsetX - eyeR * 0.25, cy + eyeOffsetY - eyeR * 0.28, glintR, 0, Math.PI * 2);
    ctx.fill();

    // Warm smile
    ctx.beginPath();
    ctx.arc(cx, cy + radius * 0.08, radius * 0.26, 0.2 * Math.PI, 0.8 * Math.PI);
    ctx.strokeStyle = theme.faceInk;
    ctx.lineWidth = Math.max(3, radius * 0.085);
    ctx.lineCap = 'round';
    ctx.stroke();

    ctx.restore();
  }

  // opts.photo = { background, focusX, focusY }. Kept as an object so a later cut-out layer
  // ({ background, subject }) can slot in with the texts drawn between the two.
  function normalizePhoto(photo) {
    var bg = photo && photo.background;
    if (!bg) return null;
    var width = Number(bg.naturalWidth || bg.width);
    var height = Number(bg.naturalHeight || bg.height);
    if (!(width > 0) || !(height > 0)) return null;
    return {
      background: bg,
      width: width,
      height: height,
      focusX: photo.focusX === undefined ? 0.5 : clamp01(photo.focusX),
      focusY: photo.focusY === undefined ? 0.5 : clamp01(photo.focusY),
    };
  }

  // "cover" framing without zoom: only the axis that overflows can be repositioned
  function coverRect(iw, ih, W, H, focusX, focusY) {
    var scale = Math.max(W / iw, H / ih);
    var w = iw * scale;
    var h = ih * scale;
    var overflowX = w - W > 0.5 ? w - W : 0;
    var overflowY = h - H > 0.5 ? h - H : 0;
    return {
      x: overflowX ? 0 - overflowX * focusX : 0,
      y: overflowY ? 0 - overflowY * focusY : 0,
      w: w,
      h: h,
      overflowX: overflowX,
      overflowY: overflowY,
    };
  }

  // Photo layout anchors texts to the top and bottom so the middle of the picture stays visible.
  // Positions assume the tallest copy (2 title, 2 subtitle and 2 highlight lines).
  function photoLayout(isStory, H) {
    var footerLineY = H - (isStory ? 210 : 148);
    var calloutY = footerLineY - (isStory ? 192 : 178);
    var div1Y = calloutY - (isStory ? 240 : 198);
    return {
      topEnd: isStory ? 800 : 600,
      fade: isStory ? 120 : 70,
      div1Y: div1Y,
      bottomStart: div1Y - 12,
      calloutY: calloutY,
    };
  }

  function drawPhotoBackdrop(ctx, photo, W, H, layout) {
    var r = coverRect(photo.width, photo.height, W, H, photo.focusX, photo.focusY);
    ctx.drawImage(photo.background, r.x, r.y, r.w, r.h);

    function ink(alpha) { return 'rgba(' + PHOTO_PALETTE.scrimRgb + ', ' + alpha + ')'; }
    var solid = PHOTO_PALETTE.scrimTextAlpha;
    var open = PHOTO_PALETTE.scrimOpenAlpha;
    var scrim = ctx.createLinearGradient(0, 0, 0, H);
    scrim.addColorStop(0, ink(solid));
    scrim.addColorStop(layout.topEnd / H, ink(solid));
    scrim.addColorStop((layout.topEnd + layout.fade) / H, ink(open));
    scrim.addColorStop((layout.bottomStart - layout.fade) / H, ink(open));
    scrim.addColorStop(layout.bottomStart / H, ink(solid));
    scrim.addColorStop(1, ink(solid));
    ctx.fillStyle = scrim;
    ctx.fillRect(0, 0, W, H);
  }

  function renderCardToCanvas(canvas, model, opts) {
    if (!canvas || typeof canvas.getContext !== 'function') {
      return { ok: false, reason: 'no_canvas' };
    }
    var ctx = null;
    try { ctx = canvas.getContext('2d'); } catch (e) { ctx = null; }
    if (!ctx) {
      return { ok: false, reason: 'no_2d_context' };
    }

    var checked = validateAndNormalizeModel(model);
    if (!checked.ok) {
      return { ok: false, reason: checked.reason };
    }

    var o = opts || {};
    var fmt = FORMATS[o.format] || FORMATS.story;
    var photo = normalizePhoto(o.photo);
    var theme = photo ? PHOTO_THEME : (THEMES[o.theme] || THEMES.dark);
    var m = checked.model;
    var isStory = fmt.id === 'story';

    var W = fmt.width;
    var H = fmt.height;
    canvas.width = W;
    canvas.height = H;

    // 1. Background
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, W, H);

    var layout = photo ? photoLayout(isStory, H) : null;
    if (photo) {
      // 2. Photo + editorial scrim
      try {
        drawPhotoBackdrop(ctx, photo, W, H, layout);
      } catch (e) {
        return { ok: false, reason: 'photo_draw_failed' };
      }
    } else {
      // 2. Subtle radial Ember glow top-right
      var glowGrad = ctx.createRadialGradient(
        W * 0.88, H * 0.11, 20,
        W * 0.88, H * 0.11, W * 0.72
      );
      glowGrad.addColorStop(0, theme.glowRgbaStart);
      glowGrad.addColorStop(0.45, theme.glowRgbaMid);
      glowGrad.addColorStop(1, theme.glowRgbaEnd);
      ctx.fillStyle = glowGrad;
      ctx.fillRect(0, 0, W, H);
    }

    var padX = isStory ? 92 : 84;
    var contentW = W - padX * 2;
    var topY = isStory ? 180 : 108;

    // 3. Header row: Eyebrow left + Shaping Mascot right
    var mascotRadius = isStory ? 56 : 50;
    var mascotCx = W - padX - mascotRadius * 1.24;
    var mascotCy = topY + mascotRadius * 0.6;
    // Over a photo Shaping is painted after the texts (layer order), otherwise right away
    if (!photo) drawShapingMascot(ctx, mascotCx, mascotCy, mascotRadius, m.progress, theme);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    ctx.font = '700 24px ' + MONO_FONT;
    ctx.fillStyle = theme.accent;
    ctx.fillText(String(m.eyebrowLeft || 'SHAPE · SHAPING'), padX, topY + 12);

    if (m.eyebrowRight) {
      ctx.font = '600 24px ' + MONO_FONT;
      ctx.fillStyle = theme.secondary;
      ctx.fillText(String(m.eyebrowRight), padX, topY + 52);
    }

    // 4. Editorial title & subtitle
    var titleY = isStory ? 480 : 320;
    var titleSize = isStory ? 92 : 80;
    var titleLineH = isStory ? 108 : 94;
    ctx.font = '800 ' + titleSize + 'px ' + SANS_FONT;
    ctx.fillStyle = theme.text;
    var titleLines = wrapLines(ctx, m.title || 'Treino feito.', contentW, 2);
    titleLines.forEach(function (line, idx) {
      ctx.fillText(line, padX, titleY + idx * titleLineH);
    });

    var subY = titleY + titleLines.length * titleLineH + (isStory ? 28 : 20);
    var subSize = isStory ? 36 : 33;
    var subLineH = isStory ? 50 : 45;
    ctx.font = '500 ' + subSize + 'px ' + SANS_FONT;
    ctx.fillStyle = theme.secondary;
    var subLines = wrapLines(ctx, m.subtitle || '', contentW, 2);
    subLines.forEach(function (line, idx) {
      ctx.fillText(line, padX, subY + idx * subLineH);
    });

    // 5. Hairline divider above metrics
    var div1Y = layout ? layout.div1Y : (isStory ? 840 : 610);
    ctx.fillStyle = theme.border;
    ctx.fillRect(padX, div1Y, contentW, 2);

    // 6. Three tabular metrics
    var metrics = Array.isArray(m.metrics) ? m.metrics.slice(0, 3) : [];
    var colW = contentW / 3;
    var metricLabelY = div1Y + (isStory ? 84 : 68);
    var metricValY = metricLabelY + (isStory ? 104 : 90);

    metrics.forEach(function (item, idx) {
      var colX = padX + idx * colW;
      ctx.font = '600 22px ' + MONO_FONT;
      ctx.fillStyle = photo ? theme.accent : theme.secondary;
      ctx.fillText(truncateToWidth(ctx, String(item.label || ''), colW - 20), colX, metricLabelY);

      ctx.font = '800 ' + (isStory ? 76 : 68) + 'px ' + MONO_FONT;
      ctx.fillStyle = item.accent && !photo ? theme.accent : theme.text;
      ctx.fillText(truncateToWidth(ctx, String(item.value || '—'), colW - 20), colX, metricValY);
    });

    // 7. Highlight callout with vertical Ember bar
    var calloutY = layout ? layout.calloutY : (isStory ? 1190 : 860);
    ctx.font = '600 ' + (isStory ? 34 : 31) + 'px ' + SANS_FONT;
    var hlTextMaxW = contentW - 64;
    var hlLines = wrapLines(ctx, m.highlight || 'Mais um tijolo na constância.', hlTextMaxW, 2);
    var hlLineH = isStory ? 48 : 44;
    var calloutH = Math.max(isStory ? 132 : 116, hlLines.length * hlLineH + 56);

    drawRoundedRect(ctx, padX, calloutY, contentW, calloutH, 16);
    ctx.fillStyle = theme.highlightBg;
    ctx.fill();

    // 4px (scaled cleanly on 1080px canvas -> 8px crisp bar) vertical Ember accent bar
    ctx.fillStyle = theme.accent;
    ctx.fillRect(padX, calloutY + 18, 8, calloutH - 36);

    ctx.fillStyle = theme.text;
    var hlStartY = calloutY + Math.round((calloutH - (hlLines.length * hlLineH)) / 2) + (isStory ? 34 : 30);
    hlLines.forEach(function (line, idx) {
      ctx.fillText(line, padX + 36, hlStartY + idx * hlLineH);
    });

    if (photo) drawShapingMascot(ctx, mascotCx, mascotCy, mascotRadius, m.progress, theme);

    // 8. Footer hairline + handle + brand
    var footerLineY = H - (isStory ? 210 : 148);
    ctx.fillStyle = theme.border;
    ctx.fillRect(padX, footerLineY, contentW, 2);

    var footerTextY = footerLineY + (isStory ? 72 : 60);
    ctx.font = '600 30px ' + SANS_FONT;
    ctx.fillStyle = theme.text;
    ctx.textAlign = 'left';
    ctx.fillText(truncateToWidth(ctx, String(m.footerLeft || '@shape'), contentW * 0.65), padX, footerTextY);

    ctx.font = '600 28px ' + MONO_FONT;
    ctx.fillStyle = theme.secondary;
    ctx.textAlign = 'right';
    ctx.fillText(String(m.footerRight || 'Shape'), W - padX, footerTextY);

    ctx.textAlign = 'left';
    return { ok: true, width: W, height: H, format: fmt.id, theme: theme.id };
  }

  // ---------------------------------------------------------------------------
  // Local photo decoding (the file is only read by this page; nothing is sent anywhere)
  // ---------------------------------------------------------------------------

  function loadImageElement(file) {
    return new Promise(function (resolve, reject) {
      var ImageCtor = root.Image;
      var urlApi = root.URL;
      if (typeof ImageCtor !== 'function' || !urlApi || typeof urlApi.createObjectURL !== 'function') {
        reject(new Error('Foto indisponível neste navegador.'));
        return;
      }
      var url = urlApi.createObjectURL(file);
      var img = new ImageCtor();
      function done() {
        img.onload = null;
        img.onerror = null;
        try { urlApi.revokeObjectURL(url); } catch (e) { /* ignore */ }
      }
      img.onload = function () { done(); resolve(img); };
      img.onerror = function () { done(); reject(new Error('Foto ilegível.')); };
      img.src = url;
    });
  }

  function decodeSource(file) {
    var make = root.createImageBitmap;
    if (typeof make !== 'function') return loadImageElement(file);
    return new Promise(function (resolve) { resolve(make.call(root, file, { imageOrientation: 'from-image' })); })
      .catch(function () { return loadImageElement(file); });
  }

  // Returns { background, release() } with the long side capped (iOS canvas memory)
  function decodePhoto(file, doc) {
    if (!file || (file.type && (!/^image\//i.test(file.type) || /svg/i.test(file.type)))) {
      return Promise.reject(new Error('Arquivo não é uma foto.'));
    }
    return decodeSource(file).then(function (source) {
      function closeSource() {
        if (source && typeof source.close === 'function') source.close();
      }
      var width = Number(source && (source.naturalWidth || source.width));
      var height = Number(source && (source.naturalHeight || source.height));
      if (!(width > 0) || !(height > 0)) {
        closeSource();
        throw new Error('Foto ilegível.');
      }
      var scale = PHOTO_MAX_SIDE / Math.max(width, height);
      if (scale >= 1) return { background: source, release: closeSource };

      var small = doc.createElement('canvas');
      small.width = Math.max(1, Math.round(width * scale));
      small.height = Math.max(1, Math.round(height * scale));
      function dropSmall() { small.width = 0; small.height = 0; }
      try {
        small.getContext('2d').drawImage(source, 0, 0, small.width, small.height);
      } catch (e) {
        dropSmall();
        throw e;
      } finally {
        closeSource();
      }
      return { background: small, release: dropSmall };
    });
  }

  // ---------------------------------------------------------------------------
  // Image Blob & native Web Share / download export
  // ---------------------------------------------------------------------------

  function dataUrlToBlob(dataUrl) {
    if (typeof dataUrl !== 'string' || dataUrl.indexOf('base64,') < 0) return null;
    var b64 = dataUrl.split('base64,')[1];
    var bin = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var mime = /^data:(image\/[a-z]+)/.exec(dataUrl);
    return new Blob([bytes], { type: mime ? mime[1] : 'image/png' });
  }

  function canvasToBlob(canvas, type, quality) {
    var mime = type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    return new Promise(function (resolve, reject) {
      if (!canvas) {
        reject(new Error('Canvas indisponível.'));
        return;
      }
      function fallbackDataUrl() {
        try {
          if (typeof canvas.toDataURL === 'function') {
            var blob = dataUrlToBlob(canvas.toDataURL(mime, quality));
            if (blob) { resolve(blob); return; }
          }
        } catch (e) { /* fall through */ }
        reject(new Error('Não foi possível gerar a imagem.'));
      }
      if (typeof canvas.toBlob === 'function') {
        try {
          canvas.toBlob(function (blob) {
            if (blob) resolve(blob);
            else fallbackDataUrl();
          }, mime, quality);
        } catch (e) {
          fallbackDataUrl();
        }
      } else {
        fallbackDataUrl();
      }
    });
  }

  function canvasToPngBlob(canvas) {
    return canvasToBlob(canvas, 'image/png');
  }

  function canNativeShareFile(nav, type) {
    var n = nav || (typeof root.navigator !== 'undefined' ? root.navigator : null);
    if (!n || typeof n.share !== 'function' || typeof n.canShare !== 'function') return false;
    if (typeof File !== 'function') return false;
    var jpeg = type === 'image/jpeg';
    try {
      var probe = new File([new Uint8Array(jpeg ? [255, 216, 255, 224] : [137, 80, 78, 71])],
        jpeg ? 'shape-probe.jpg' : 'shape-probe.png', { type: jpeg ? 'image/jpeg' : 'image/png' });
      return !!n.canShare({ files: [probe] });
    } catch (e) {
      return false;
    }
  }

  function downloadBlob(blob, filename) {
    var urlApi = root.URL || (typeof URL !== 'undefined' ? URL : null);
    if (!urlApi || typeof urlApi.createObjectURL !== 'function') {
      return Promise.reject(new Error('Download indisponível neste navegador.'));
    }
    var objectUrl = urlApi.createObjectURL(blob);
    try {
      var doc = root.document;
      var a = doc.createElement('a');
      a.setAttribute('download', filename);
      a.setAttribute('href', objectUrl);
      a.style.display = 'none';
      if (doc.body && typeof doc.body.appendChild === 'function') {
        doc.body.appendChild(a);
      }
      if (typeof a.click === 'function') a.click();
      if (a.parentNode && typeof a.parentNode.removeChild === 'function') {
        a.parentNode.removeChild(a);
      }
    } finally {
      if (typeof urlApi.revokeObjectURL === 'function') {
        Promise.resolve().then(function () {
          try { urlApi.revokeObjectURL(objectUrl); } catch (e) { /* ignore */ }
        });
      }
    }
    return Promise.resolve({ status: 'downloaded', filename: filename });
  }

  // Extension and MIME follow the blob (JPEG with a photo, PNG otherwise)
  function shareOrDownloadBlob(blob, filename, meta) {
    var type = blob && blob.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    var rawName = typeof filename === 'string' && !hasPrivateMetricText(filename) ? filename : '';
    var safeBase = safeFilenameSlug(rawName.replace(/\.(png|jpe?g)$/i, ''));
    var safeName = (safeBase && safeBase !== 'card' ? safeBase : 'shape-card')
      + (type === 'image/jpeg' ? '.jpg' : '.png');
    var m = meta || {};
    var forceDownload = !!m.forceDownload;
    var isStale = typeof m.isStale === 'function' ? m.isStale : null;
    var nav = m.navigator || (typeof root.navigator !== 'undefined' ? root.navigator : null);

    if (isStale && isStale()) {
      return Promise.resolve({ status: 'stale', filename: safeName });
    }

    if (!forceDownload && nav && typeof nav.share === 'function' && typeof nav.canShare === 'function' && typeof File === 'function') {
      try {
        var file = new File([blob], safeName, { type: type });
        if (nav.canShare({ files: [file] })) {
          var shareData = {
            files: [file],
            title: sanitizeSafeText(m.title, 'Shape', 80) || 'Shape',
          };
          var safeText = sanitizeSafeText(m.text, '', 140);
          if (safeText) shareData.text = safeText;
          return Promise.resolve(nav.share(shareData)).then(function () {
            if (isStale && isStale()) {
              return { status: 'stale', filename: safeName };
            }
            return { status: 'shared', filename: safeName };
          }, function (err) {
            if (err && err.name === 'AbortError') {
              return { status: 'cancelled', filename: safeName };
            }
            if (isStale && isStale()) {
              return { status: 'stale', filename: safeName };
            }
            return downloadBlob(blob, safeName);
          });
        }
      } catch (e) {
        if (e && e.name === 'AbortError') {
          return Promise.resolve({ status: 'cancelled', filename: safeName });
        }
        // Fallback to download
      }
    }
    if (isStale && isStale()) {
      return Promise.resolve({ status: 'stale', filename: safeName });
    }
    return downloadBlob(blob, safeName);
  }

  // ---------------------------------------------------------------------------
  // Accessible Modal / Sheet Controller
  // ---------------------------------------------------------------------------

  var modalState = {
    open: false,
    gen: 0,
    backdrop: null,
    dialog: null,
    canvas: null,
    model: null,
    format: 'story',
    theme: 'dark',
    busy: false,
    canRender: true,
    previousFocus: null,
    keydownHandler: null,
    detachDrag: null,
    exitingNodes: [],
    opts: null,
    photo: null,
    photoSeq: 0,
    loadingPhoto: false,
    blob: null,
    blobPromise: null,
    blobSeq: 0,
    encodeFailed: false,
  };

  function dropPreparedBlob() {
    modalState.blobSeq++;
    modalState.blob = null;
    modalState.blobPromise = null;
    modalState.encodeFailed = false;
  }

  function releasePhoto() {
    var photo = modalState.photo;
    modalState.photo = null;
    if (!photo) return;
    try { photo.release(); } catch (e) { /* ignore */ }
  }

  function el(doc, tag, attrs) {
    var node = doc.createElement(tag);
    var a = attrs || {};
    Object.keys(a).forEach(function (k) {
      var v = a[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : String(v));
    });
    for (var i = 3; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) {
        child.forEach(function (c) {
          if (c) node.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
        });
      } else {
        node.appendChild(typeof child === 'string' ? doc.createTextNode(child) : child);
      }
    }
    return node;
  }

  function detectAppTheme(doc) {
    try {
      var scheme = doc && doc.documentElement && doc.documentElement.getAttribute('data-scheme');
      if (scheme === 'light' || scheme === 'dark') return scheme;
    } catch (e) { /* ignore */ }
    return 'dark';
  }

  function getFocusable(container) {
    if (!container || typeof container.querySelectorAll !== 'function') return [];
    var nodes = Array.prototype.slice.call(container.querySelectorAll('button, [href], input, select, textarea, [tabindex]'));
    return nodes.filter(function (n) {
      if (n.disabled) return false;
      if (n.getAttribute && n.getAttribute('tabindex') === '-1') return false;
      return true;
    });
  }

  function flushExitingNodes() {
    var M = root.ShapeMotion;
    while (modalState.exitingNodes.length) {
      var n = modalState.exitingNodes.pop();
      if (M && typeof M.keep === 'function') M.keep(n);
      if (n && n.parentNode) n.parentNode.removeChild(n);
    }
  }

  function teardownModal(restoreFocus, animateOut) {
    modalState.gen++;
    releasePhoto();
    dropPreparedBlob();
    modalState.photoSeq++;
    modalState.loadingPhoto = false;
    flushExitingNodes();
    var doc = root.document;
    if (modalState.keydownHandler && doc && typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('keydown', modalState.keydownHandler);
    }
    if (typeof modalState.detachDrag === 'function') {
      try { modalState.detachDrag(); } catch (e) { /* ignore */ }
    }
    var bd = modalState.backdrop;
    var dlg = modalState.dialog;
    var prev = modalState.previousFocus;
    modalState.open = false;
    modalState.backdrop = null;
    modalState.dialog = null;
    modalState.canvas = null;
    modalState.model = null;
    modalState.busy = false;
    modalState.keydownHandler = null;
    modalState.detachDrag = null;
    modalState.previousFocus = null;
    modalState.opts = null;

    var M = root.ShapeMotion;
    var removeNode = function (node) {
      if (!node) return;
      var idx = modalState.exitingNodes.indexOf(node);
      if (idx >= 0) modalState.exitingNodes.splice(idx, 1);
      if (node.parentNode) node.parentNode.removeChild(node);
    };
    if (animateOut && M && typeof M.out === 'function') {
      if (dlg) {
        if (typeof dlg.setAttribute === 'function') dlg.setAttribute('inert', '');
        try { dlg.inert = true; } catch (e) { /* ignore */ }
      }
      if (bd && typeof bd.setAttribute === 'function') {
        bd.setAttribute('aria-hidden', 'true');
      }
      [dlg, bd].forEach(function (node) {
        if (!node) return;
        modalState.exitingNodes.push(node);
        if (!M.out(node, function () { removeNode(node); })) {
          removeNode(node);
        }
      });
    } else {
      removeNode(bd);
      removeNode(dlg);
    }

    if (restoreFocus && prev && typeof prev.focus === 'function') {
      try { prev.focus({ preventScroll: true }); } catch (e) { try { prev.focus(); } catch (_) { /* ignore */ } }
    }
  }

  function closeShareModal() {
    if (!modalState.open) return;
    teardownModal(true, true);
  }

  function reset() {
    teardownModal(false, false);
  }

  function openShareModal(model, opts) {
    var doc = root.document;
    if (!doc || !doc.body) return null;

    var checked = validateAndNormalizeModel(model);
    if (!checked.ok) return null;

    // Close any previous instance cleanly without stealing focus
    if (modalState.open) teardownModal(false);

    var o = opts || {};
    var gen = ++modalState.gen;
    var activeModel = checked.model;
    var fmtId = FORMATS[o.format] ? o.format : 'story';
    var themeId = THEMES[o.theme] ? o.theme : detectAppTheme(doc);
    var supportsShare = canNativeShareFile(o.navigator);

    modalState.open = true;
    modalState.model = activeModel;
    modalState.format = fmtId;
    modalState.theme = themeId;
    modalState.busy = false;
    modalState.opts = o;
    modalState.previousFocus = o.triggerEl || doc.activeElement || null;

    var statusEl = el(doc, 'p', {
      id: 'sc-status',
      class: 'sc-status',
      role: 'status',
      'aria-live': 'polite',
      text: '',
    });

    var canvas = el(doc, 'canvas', {
      id: 'sc-canvas',
      class: 'sc-canvas',
      role: 'img',
      'aria-label': 'Prévia do card compartilhável: ' + String(activeModel.title || 'Shape'),
    });
    modalState.canvas = canvas;

    var fallbackMsg = el(doc, 'p', {
      id: 'sc-fallback-msg',
      class: 'sc-fallback-msg',
      text: 'Prévia de imagem indisponível neste navegador.',
    });
    fallbackMsg.hidden = true;

    var previewWrap = el(doc, 'div', { class: 'sc-preview-wrap is-' + fmtId }, canvas, fallbackMsg);

    var btnStory = el(doc, 'button', {
      type: 'button',
      id: 'sc-fmt-story',
      class: 'sc-pill',
      'aria-pressed': String(fmtId === 'story'),
      text: 'Stories 9:16',
      onclick: function () { setFormat('story'); },
    });
    var btnFeed = el(doc, 'button', {
      type: 'button',
      id: 'sc-fmt-feed',
      class: 'sc-pill',
      'aria-pressed': String(fmtId === 'feed'),
      text: 'Feed 4:5',
      onclick: function () { setFormat('feed'); },
    });
    var btnDark = el(doc, 'button', {
      type: 'button',
      id: 'sc-theme-dark',
      class: 'sc-pill',
      'aria-pressed': String(themeId === 'dark'),
      text: 'Ember Escuro',
      onclick: function () { setTheme('dark'); },
    });
    var btnLight = el(doc, 'button', {
      type: 'button',
      id: 'sc-theme-light',
      class: 'sc-pill',
      'aria-pressed': String(themeId === 'light'),
      text: 'Stone Claro',
      onclick: function () { setTheme('light'); },
    });

    var primaryBtn = el(doc, 'button', {
      type: 'button',
      id: 'sc-share-primary',
      class: 'btn-primary sc-action-btn',
      text: supportsShare ? 'Compartilhar PNG' : 'Baixar PNG',
      onclick: function () { runExport(!supportsShare); },
    });

    var downloadBtn = supportsShare
      ? el(doc, 'button', {
        type: 'button',
        id: 'sc-download-btn',
        class: 'btn-soft sc-action-btn',
        text: 'Baixar PNG',
        onclick: function () { runExport(true); },
      })
      : null;

    var closeTopBtn = el(doc, 'button', {
      type: 'button',
      id: 'sc-close-btn',
      class: 'btn-text sc-close-btn',
      'aria-label': 'Fechar janela de card',
      text: 'Fechar',
      onclick: closeShareModal,
    });

    var photoInput = el(doc, 'input', {
      type: 'file',
      accept: 'image/*',
      id: 'sc-photo-input',
      class: 'sc-photo-input',
      tabindex: '-1',
      'aria-hidden': 'true',
      onchange: function () { pickPhoto(); },
    });
    photoInput.hidden = true;
    var addPhotoBtn = el(doc, 'button', {
      type: 'button',
      id: 'sc-photo-add',
      class: 'btn-soft sc-photo-btn',
      text: 'Adicionar foto',
      onclick: function () { if (typeof photoInput.click === 'function') photoInput.click(); },
    });
    var removePhotoBtn = el(doc, 'button', {
      type: 'button',
      id: 'sc-photo-remove',
      class: 'btn-text sc-photo-btn',
      'aria-label': 'Remover foto',
      text: 'Remover',
      onclick: function () { removePhoto(); },
    });
    removePhotoBtn.hidden = true;
    var slider = el(doc, 'input', {
      type: 'range',
      id: 'sc-photo-slider',
      class: 'sc-photo-slider',
      min: '0',
      max: '100',
      step: '2',
      value: '50',
      oninput: function () { onSlider(); },
      onchange: function () { prepareExport(); },
      onpointerup: function () { prepareIfStale(); },
      onpointercancel: function () { prepareIfStale(); },
      onblur: function () { prepareIfStale(); },
    });
    var frameRow = el(doc, 'label', { id: 'sc-photo-frame', class: 'sc-photo-frame' },
      el(doc, 'span', { 'aria-hidden': 'true', text: 'Enquadrar' }), slider);
    frameRow.hidden = true;
    var themeNote = el(doc, 'p', {
      id: 'sc-theme-note',
      class: 'sc-note',
      text: 'Com foto, o card usa o visual escuro. Arraste a foto para enquadrar.',
    });
    themeNote.hidden = true;

    function exportKind() {
      return modalState.photo
        ? { type: 'image/jpeg', quality: JPEG_QUALITY, label: 'JPG' }
        : { type: 'image/png', quality: undefined, label: 'PNG' };
    }

    function syncButtons() {
      // Not tappable until the blob exists, so the share sheet opens inside the tap
      var off = !modalState.canRender || modalState.busy || modalState.loadingPhoto
        || (!modalState.blob && !modalState.encodeFailed);
      primaryBtn.disabled = off;
      if (downloadBtn) downloadBtn.disabled = off;
    }

    // Encode ahead of the tap: iOS Safari only opens the share sheet inside the user gesture
    function prepareExport() {
      dropPreparedBlob();
      syncButtons();
      if (!modalState.canRender) return null;
      var seq = modalState.blobSeq;
      var kind = exportKind();
      var job = canvasToBlob(canvas, kind.type, kind.quality);
      modalState.blobPromise = job;
      job.then(function (blob) {
        if (modalState.blobSeq !== seq) return;
        modalState.blob = blob;
        syncButtons();
        if (focusWhenReady && doc.activeElement === closeTopBtn) primaryBtn.focus();
        focusWhenReady = false;
      }, function () {
        if (modalState.blobSeq !== seq) return;
        modalState.blobPromise = null;
        modalState.encodeFailed = true;
        syncButtons();
      });
      return job;
    }

    // A slider can end without "change" (value dragged back to where it started)
    function prepareIfStale() {
      if (modalState.photo && !modalState.blob && !modalState.blobPromise) prepareExport();
    }

    function photoRect() {
      var p = modalState.photo;
      var bg = p.background;
      return coverRect(bg.naturalWidth || bg.width, bg.naturalHeight || bg.height,
        canvas.width, canvas.height, p.focusX, p.focusY);
    }

    function syncPhotoControls() {
      var has = !!modalState.photo;
      addPhotoBtn.textContent = has ? 'Trocar' : 'Adicionar foto';
      if (has) addPhotoBtn.setAttribute('aria-label', 'Trocar foto');
      else addPhotoBtn.removeAttribute('aria-label');
      addPhotoBtn.disabled = !modalState.canRender;
      removePhotoBtn.hidden = !has;
      themeNote.hidden = !has;

      var shownTheme = has ? 'dark' : modalState.theme;
      btnDark.setAttribute('aria-pressed', String(shownTheme === 'dark'));
      btnLight.setAttribute('aria-pressed', String(shownTheme === 'light'));
      themeGroup.setAttribute('data-active-idx', shownTheme === 'light' ? '1' : '0');
      btnLight.disabled = has;
      if (has) btnLight.setAttribute('aria-describedby', 'sc-theme-note');
      else btnLight.removeAttribute('aria-describedby');

      var rect = has && modalState.canRender ? photoRect() : null;
      var horizontal = !!(rect && rect.overflowX);
      frameRow.hidden = !(rect && (rect.overflowX || rect.overflowY));
      if (!frameRow.hidden) {
        slider.setAttribute('aria-label', horizontal ? 'Posição horizontal da foto' : 'Posição vertical da foto');
        slider.value = String(Math.round((horizontal ? modalState.photo.focusX : modalState.photo.focusY) * 100));
      }

      var label = exportKind().label;
      primaryBtn.textContent = (supportsShare ? 'Compartilhar ' : 'Baixar ') + label;
      if (downloadBtn) downloadBtn.textContent = 'Baixar ' + label;
    }

    function paint() {
      var res = renderCardToCanvas(canvas, modalState.model, {
        format: modalState.format,
        theme: modalState.theme,
        photo: modalState.photo,
      });
      modalState.canRender = !!(res && res.ok);
    }

    // keepBlobStale: skip encoding while the user is still dragging / sliding
    function redraw(keepBlobStale) {
      paint();
      previewWrap.className = 'sc-preview-wrap is-' + modalState.format + (modalState.photo ? ' has-photo' : '');
      canvas.hidden = !modalState.canRender;
      fallbackMsg.hidden = modalState.canRender;
      syncPhotoControls();
      if (keepBlobStale) {
        dropPreparedBlob();
        syncButtons();
      } else {
        prepareExport();
      }
    }

    function pickPhoto() {
      var file = photoInput.files && photoInput.files[0];
      photoInput.value = '';
      if (!file) return;
      var seq = ++modalState.photoSeq;
      function stale() { return !modalState.open || modalState.gen !== gen || modalState.photoSeq !== seq; }
      modalState.loadingPhoto = true;
      statusEl.textContent = 'Abrindo foto…';
      syncButtons();
      decodePhoto(file, doc).then(function (photo) {
        if (stale()) {
          photo.release();
          return;
        }
        releasePhoto();
        photo.focusX = 0.5;
        photo.focusY = 0.5;
        modalState.photo = photo;
        modalState.loadingPhoto = false;
        statusEl.textContent = 'Foto adicionada. Ela fica só neste aparelho.';
        redraw();
      }).catch(function () {
        if (stale()) return;
        modalState.loadingPhoto = false;
        statusEl.textContent = 'Não consegui abrir essa foto.';
        syncButtons();
      });
    }

    function removePhoto() {
      modalState.photoSeq++;
      modalState.loadingPhoto = false;
      drag = null;
      releasePhoto();
      statusEl.textContent = 'Foto removida.';
      redraw();
      if (typeof addPhotoBtn.focus === 'function') addPhotoBtn.focus();
    }

    function onSlider() {
      if (!modalState.photo) return;
      var value = clamp01(Number(slider.value) / 100);
      if (photoRect().overflowX) modalState.photo.focusX = value;
      else modalState.photo.focusY = value;
      redraw(true);
    }

    var drag = null;
    var focusWhenReady = false;
    canvas.addEventListener('pointerdown', function (ev) {
      if (!modalState.photo || (ev.button !== undefined && ev.button > 0)) return;
      drag = {
        id: ev.pointerId,
        x: ev.clientX,
        y: ev.clientY,
        focusX: modalState.photo.focusX,
        focusY: modalState.photo.focusY,
      };
      if (typeof canvas.setPointerCapture === 'function') {
        try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      }
    });
    canvas.addEventListener('pointermove', function (ev) {
      if (!drag || !modalState.photo || ev.pointerId !== drag.id) return;
      var rect = photoRect();
      var ratio = canvas.width / (canvas.clientWidth || canvas.width); // CSS px -> canvas px
      if (rect.overflowX) modalState.photo.focusX = clamp01(drag.focusX - ((ev.clientX - drag.x) * ratio) / rect.overflowX);
      if (rect.overflowY) modalState.photo.focusY = clamp01(drag.focusY - ((ev.clientY - drag.y) * ratio) / rect.overflowY);
      redraw(true);
    });
    function endDrag(ev) {
      if (!drag || ev.pointerId !== drag.id) return;
      drag = null;
      prepareExport();
    }
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    function setFormat(next) {
      if (!FORMATS[next] || modalState.format === next) return;
      modalState.format = next;
      btnStory.setAttribute('aria-pressed', String(next === 'story'));
      btnFeed.setAttribute('aria-pressed', String(next === 'feed'));
      fmtGroup.setAttribute('data-active-idx', next === 'feed' ? '1' : '0');
      statusEl.textContent = '';
      redraw();
    }

    function setTheme(next) {
      if (modalState.photo || !THEMES[next] || modalState.theme === next) return;
      modalState.theme = next;
      statusEl.textContent = '';
      redraw();
    }

    function runExport(forceDownload) {
      if (modalState.busy || modalState.loadingPhoto || !modalState.canRender) return;
      modalState.busy = true;
      syncButtons();
      var label = exportKind().label;
      var isStale = function () { return !modalState.open || modalState.gen !== gen; };
      function send(blob) {
        if (isStale()) return null;
        return shareOrDownloadBlob(blob, modalState.model.filename, {
          forceDownload: forceDownload,
          title: modalState.model.shareTitle || 'Shape',
          text: modalState.model.shareText || '',
          navigator: o.navigator,
          isStale: isStale,
        });
      }

      var job;
      if (modalState.blob) {
        // Synchronous on purpose: navigator.share must run inside this tap
        job = new Promise(function (resolve) { resolve(send(modalState.blob)); });
      } else {
        statusEl.textContent = 'Gerando ' + label + '…';
        job = (modalState.blobPromise || prepareExport()).then(send);
      }

      job.then(function (res) {
        if (!res || res.status === 'stale' || isStale()) return;
        modalState.busy = false;
        syncButtons();
        if (res.status === 'cancelled') {
          statusEl.textContent = '';
          return;
        }
        var doneMsg = res.status === 'shared'
          ? 'Card compartilhado!'
          : label + ' salvo no dispositivo.';
        statusEl.textContent = doneMsg;
        if (root.ShapeMotion && typeof root.ShapeMotion.toast === 'function') {
          root.ShapeMotion.toast(doneMsg);
        }
        if (typeof o.onSuccess === 'function') {
          try { o.onSuccess(res); } catch (e) { /* ignore */ }
        }
        if (typeof o.setMascot === 'function') {
          try {
            o.setMascot('celebrate', 'Card pronto! Manda nos Stories e mostra a constância.', { ttl: 4000 });
          } catch (e) { /* ignore */ }
        }
      }).catch(function () {
        if (isStale()) return;
        modalState.busy = false;
        syncButtons();
        statusEl.textContent = 'Não foi possível exportar o card agora.';
      });
    }

    var backdrop = el(doc, 'div', {
      id: 'sc-backdrop',
      class: 'sc-backdrop',
      onclick: closeShareModal,
    });

    var gripEl = el(doc, 'div', {
      class: 'sc-grip',
      'aria-hidden': 'true',
    });

    var fmtGroup = el(doc, 'div', {
      class: 'sc-toggle-group',
      role: 'group',
      'aria-label': 'Formato do card',
      'data-active-idx': fmtId === 'feed' ? '1' : '0',
    }, btnStory, btnFeed);

    var themeGroup = el(doc, 'div', {
      class: 'sc-toggle-group',
      role: 'group',
      'aria-label': 'Tema do card',
      'data-active-idx': themeId === 'light' ? '1' : '0',
    }, btnDark, btnLight);

    var dialog = el(doc, 'div', {
      id: 'share-card-modal',
      class: 'sc-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'sc-modal-title',
    },
    gripEl,
    el(doc, 'div', { class: 'sc-head' },
      el(doc, 'h2', { id: 'sc-modal-title', class: 'sc-title', text: 'Compartilhar card' }),
      closeTopBtn),
    el(doc, 'div', { class: 'sc-controls' }, fmtGroup, themeGroup),
    previewWrap,
    el(doc, 'div', { class: 'sc-photo', role: 'group', 'aria-label': 'Foto de fundo do card' },
      addPhotoBtn, removePhotoBtn, frameRow, photoInput),
    themeNote,
    statusEl,
    el(doc, 'div', { class: 'sc-actions' }, primaryBtn, downloadBtn));

    modalState.backdrop = backdrop;
    modalState.dialog = dialog;
    if (root.ShapeMotion && typeof root.ShapeMotion.attachSheetDrag === 'function') {
      modalState.detachDrag = root.ShapeMotion.attachSheetDrag(dialog, gripEl, closeShareModal);
    }

    var host = o.container || doc.body;
    host.appendChild(backdrop);
    host.appendChild(dialog);

    redraw();

    modalState.keydownHandler = function (ev) {
      if (!modalState.open || modalState.gen !== gen) return;
      if (ev.key === 'Escape') {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        closeShareModal();
        return;
      }
      if (ev.key === 'Tab') {
        var focusables = getFocusable(dialog);
        if (!focusables.length) return;
        var first = focusables[0];
        var last = focusables[focusables.length - 1];
        if (ev.shiftKey) {
          if (doc.activeElement === first || focusables.indexOf(doc.activeElement) < 0) {
            if (typeof ev.preventDefault === 'function') ev.preventDefault();
            if (typeof last.focus === 'function') last.focus();
          }
        } else if (doc.activeElement === last || focusables.indexOf(doc.activeElement) < 0) {
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          if (typeof first.focus === 'function') first.focus();
        }
      }
    };
    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('keydown', modalState.keydownHandler);
    }

    var initialFocus = !primaryBtn.disabled ? primaryBtn : closeTopBtn;
    focusWhenReady = primaryBtn.disabled && !!modalState.blobPromise;
    if (initialFocus && typeof initialFocus.focus === 'function') {
      try { initialFocus.focus({ preventScroll: true }); } catch (e) { try { initialFocus.focus(); } catch (_) { /* ignore */ } }
    }

    return {
      dialog: dialog,
      canvas: canvas,
      close: closeShareModal,
    };
  }

  function isOpen() {
    return !!modalState.open;
  }

  var api = {
    FORMATS: FORMATS,
    THEMES: THEMES,
    PHOTO_PALETTE: PHOTO_PALETTE,
    formatCardDate: formatCardDate,
    formatSeasonMonth: formatSeasonMonth,
    buildWorkoutCardModel: buildWorkoutCardModel,
    buildStreakCardModel: buildStreakCardModel,
    renderCardToCanvas: renderCardToCanvas,
    canvasToBlob: canvasToBlob,
    canvasToPngBlob: canvasToPngBlob,
    canNativeShareFile: canNativeShareFile,
    shareOrDownloadBlob: shareOrDownloadBlob,
    shareOrDownloadPng: shareOrDownloadBlob,
    openShareModal: openShareModal,
    closeShareModal: closeShareModal,
    close: closeShareModal,
    reset: reset,
    isOpen: isOpen,
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  root.ShapeShareCard = api;
})(typeof window !== 'undefined' ? window : globalThis);
