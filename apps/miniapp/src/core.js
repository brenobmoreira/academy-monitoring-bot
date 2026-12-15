/**
 * Shape mini app: pure logic, no DOM. Classic script (no import/export) so `node --check` and the
 * browser both load it as is: in the browser it becomes the global `ShapeCore`; in Node it is a
 * CommonJS module (see the last line).
 *
 * Contract: docs/specs/2026-11-09-miniapp-design.md (catalog_v1 in the URL fragment, payload v1
 * through Telegram.WebApp.sendData). Limits mirror apps/sheet4/src/api_validator.js; the page is
 * a convenience gate only, the bot and the sheet validate again.
 */
(function (root) {
  'use strict';

  var LIMITS = {
    PAYLOAD_BYTES: 4096,
    MAX_EXERCISES: 15,
    MAX_WORK_SETS: 2,
    FLEX_WORK_SETS: 20,
    MAX_FOOD_ITEMS: 20,
    KG_MIN: 0, KG_MAX: 1000,
    REPS_MIN: 1, REPS_MAX: 100,
    RIR_MIN: 0, RIR_MAX: 10,
    PAIN_MIN: 0, PAIN_MAX: 10,
    NOTE_MAX: 200,
    MEAL_MAX: 60,
    UNIT_MAX: 20,
    DESCRIPTION_MAX: 200,
    QTY_MIN: 0.001, QTY_MAX: 100000,
    PORTIONS_MIN: 0.01, PORTIONS_MAX: 50,
  };

  // Extra words for search only. Never use them to link saved histories.
  var EQUIPMENT_SEARCH = {
    barra: 'barras barbell', halter: 'halteres halters dumbbell dumbbells', maquina: 'maquinas machine',
    polia: 'polias cabo cabos cable cables', smith: 'smith machine', peso_corporal: 'sem peso sem carga bodyweight',
    kettlebell: 'kettlebells kb', elastico: 'elasticos band bands', anilha: 'anilhas plate',
  };

  // Only compare explicit spellings. A bare "supino inclinado" must never
  // stand in for a particular implement, even if it is a known nickname.
  function exerciseSpelling(text) {
    return fold(text).replace(/\s+com\s+/g, ' ').replace(/\bhalter(es|s)\b/g, 'halter');
  }
  var MEASURES = ['Pesada', 'Rótulo', 'Estimada'];
  /** FoodLog.MEALS of the sheet; used only when the catalog has no `meals`. */
  var DEFAULT_MEALS = ['Café da manhã', 'Lanche da manhã', 'Almoço', 'Lanche', 'Pré-treino', 'Pós-treino', 'Jantar', 'Ceia', 'Outro'];
  /** Units the sheet converts (Units in food_units.js); used only when the catalog has no `units`. */
  var DEFAULT_UNITS = ['g', 'mg', 'kg', 'ml', 'l', 'un', 'fatia', 'colher', 'porção'];
  var DEFAULT_TZ = 'America/Sao_Paulo';

  /* text --------------------------------------------------------------------------------------- */

  /** Lowercase, no accents, single spaces: the key used for search and name comparison. */
  function fold(text) {
    return String(text === null || text === undefined ? '' : text)
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function sameName(a, b) {
    return fold(a) === fold(b);
  }

  /** 0 exact, 1 prefix, 2 word start, 3 anywhere; null when a query word is missing. */
  function matchScore(f, q, words) {
    if (!words.every(function (w) { return f.indexOf(w) >= 0; })) return null;
    return f === q ? 0 : f.indexOf(q) === 0 ? 1 : (' ' + f).indexOf(' ' + words[0]) >= 0 ? 2 : 3;
  }

  /** Damerau-Levenshtein (adjacent swap) distance of `a` and `b` is at most 1. */
  function withinOneEdit(a, b) {
    var la = a.length, lb = b.length;
    if (Math.abs(la - lb) > 1) return false;
    var i = 0;
    while (i < la && i < lb && a[i] === b[i]) i++;
    if (i === la || i === lb) return true; // equal, or one extra letter at the end
    if (la === lb) {
      if (a.slice(i + 1) === b.slice(i + 1)) return true; // one substitution
      return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2); // swap
    }
    return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1); // one insertion
  }

  var TYPO_MIN_LETTERS = 5;

  /** Every query word appears as is, or (words of >= 5 letters) one edit away from a word of `f`
   *  or from the start of one (the user may still be typing). */
  function typoMatch(f, words) {
    var tokens = f.split(/[^a-z0-9]+/).filter(Boolean);
    return words.every(function (w) {
      if (f.indexOf(w) >= 0) return true;
      if (w.length < TYPO_MIN_LETTERS) return false;
      return tokens.some(function (t) {
        if (withinOneEdit(w, t)) return true;
        for (var n = w.length - 1; n <= w.length + 1; n++) {
          if (t.length > n && withinOneEdit(w, t.slice(0, n))) return true;
        }
        return false;
      });
    });
  }

  /**
   * Accent- and case-insensitive search. Every word of the query must appear; exact match first,
   * then prefix, then word start, then anywhere; ties keep the list order.
   * `key` extracts the text of an item (default: the item itself).
   * `opts.aliases(item)` gives other names of the item: a hit on an alias ranks right after the
   * same kind of hit on the name. `opts.typos` also accepts one typo (Damerau-Levenshtein <= 1) in
   * query words of 5+ letters, ranked below every exact hit.
   */
  function search(query, list, limit, key, opts) {
    var get = key || function (x) { return x; };
    var aliasesOf = opts && typeof opts.aliases === 'function' ? opts.aliases : null;
    var typos = !!(opts && opts.typos);
    var max = limit === undefined ? Infinity : limit;
    var q = fold(query);
    if (!q) return list.slice(0, max);
    var words = q.split(' ');
    var hits = [];
    list.forEach(function (item, i) {
      var texts = [fold(get(item))];
      if (aliasesOf) {
        var extra = aliasesOf(item);
        (Array.isArray(extra) ? extra : []).forEach(function (a) {
          var fa = fold(a);
          if (fa) texts.push(fa);
        });
      }
      var best = Infinity;
      texts.forEach(function (f, t) {
        var score = matchScore(f, q, words);
        if (score !== null) best = Math.min(best, score + (t ? 0.5 : 0));
      });
      if (best === Infinity && typos) {
        texts.forEach(function (f, t) {
          if (typoMatch(f, words)) best = Math.min(best, 4 + (t ? 0.5 : 0));
        });
      }
      if (best !== Infinity) hits.push({ item: item, score: best, i: i });
    });
    hits.sort(function (a, b) { return a.score - b.score || a.i - b.i; });
    return hits.slice(0, max).map(function (h) { return h.item; });
  }

  /** UTF-8 byte length (Telegram's sendData limit is in bytes). */
  function utf8Bytes(str) {
    var s = String(str);
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }

  /* numbers ------------------------------------------------------------------------------------ */

  /**
   * Brazilian or plain decimal input → number. "82,5" → 82.5, "80" → 80, " 7.5 " → 7.5.
   * Empty → null; anything else (letters, "1,2,3", "82,", "1 5") → NaN. Only the ends are trimmed:
   * a space inside ("8 0") is refused instead of silently becoming 80. Never guesses thousands.
   */
  function parseDecimal(input) {
    if (typeof input === 'number') return Number.isFinite(input) ? input : NaN;
    if (input === null || input === undefined) return null;
    var s = String(input).trim();
    if (!s) return null;
    if (/\s/.test(s)) return NaN;
    if (!/^\+?(\d+([.,]\d+)?|[.,]\d+)$/.test(s)) return NaN;
    return Number(s.replace(',', '.'));
  }

  function round(n, places) {
    var f = Math.pow(10, places === undefined ? 3 : places);
    return Math.round(n * f) / f;
  }

  /** 82.5 → "82,5"; integers stay plain; at most 3 decimals. */
  function formatBR(n) {
    if (n === null || n === undefined || n === '' || !Number.isFinite(Number(n))) return '';
    return String(round(Number(n), 3)).replace('.', ',');
  }

  function clamp(n, min, max) {
    return Math.min(max, Math.max(min, n));
  }

  /**
   * One stepper tap. `value` is the field text; `start` is the suggested value (e.g. last work)
   * used when the field is empty: the first tap fills it in instead of stepping past it.
   * Returns the new field text (Brazilian format).
   */
  function stepValue(value, delta, min, max, start) {
    var v = parseDecimal(value);
    var hasStart = start !== null && start !== undefined && Number.isFinite(Number(start));
    var next;
    if (v === null || Number.isNaN(v)) next = hasStart ? Number(start) : (delta > 0 ? Math.max(min, delta) : min);
    else next = v + delta;
    return formatBR(round(clamp(next, min, max), 2));
  }

  /* dates -------------------------------------------------------------------------------------- */

  function isDateKey(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    var p = s.split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    return d.getUTCFullYear() === p[0] && d.getUTCMonth() === p[1] - 1 && d.getUTCDate() === p[2] && p[0] >= 2000;
  }

  function validTimeZone(tz) {
    if (typeof tz !== 'string' || !tz) return false;
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
  }

  /** Today's yyyy-MM-dd in `tz` (falls back to America/Sao_Paulo). */
  function todayIn(tz, now) {
    var zone = validTimeZone(tz) ? tz : DEFAULT_TZ;
    var parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(now || new Date());
    var get = function (t) { return parts.filter(function (p) { return p.type === t; })[0].value; };
    return get('year') + '-' + get('month') + '-' + get('day');
  }

  function addDays(key, n) {
    var p = key.split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
    var mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    var dd = String(d.getUTCDate()).padStart(2, '0');
    return d.getUTCFullYear() + '-' + mm + '-' + dd;
  }

  /** "2026-11-09" → "09/11". */
  function shortDate(key) {
    return key.slice(8, 10) + '/' + key.slice(5, 7);
  }

  var WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  function weekday(key) {
    var p = key.split('-').map(Number);
    return WEEKDAYS[new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay()];
  }

  /** The dates the page offers: today and yesterday in the client's time zone. */
  function dateOptions(tz, now) {
    var today = todayIn(tz, now);
    return [{ key: today, label: 'Hoje' }, { key: addDays(today, -1), label: 'Ontem' }];
  }

  /* catalog decode ----------------------------------------------------------------------------- */

  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

  /** base64url without padding (as Python's urlsafe_b64encode(...).rstrip(b"=")) → bytes. */
  function base64UrlToBytes(text) {
    var s = String(text).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    if (s.length % 4 === 1) throw new Error('base64url: tamanho inválido');
    var out = new Uint8Array(Math.floor(s.length * 3 / 4));
    var buf = 0, bits = 0, o = 0;
    for (var i = 0; i < s.length; i++) {
      var v = B64.indexOf(s.charAt(i));
      if (v < 0) throw new Error('base64url: caractere inválido');
      buf = (buf << 6) | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out[o++] = (buf >> bits) & 0xff;
      }
    }
    return out.subarray(0, o);
  }

  /* Raw DEFLATE (RFC 1951) decoder, used when the browser has no DecompressionStream("deflate-raw")
     (older iOS/Android webviews). Small, canonical-Huffman decoder in the style of zlib's puff.c. */
  var LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  var LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  var DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  var DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  var CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  function huffman(lengths) {
    var count = new Uint16Array(16);
    var symbol = new Uint16Array(lengths.length);
    var offs = new Uint16Array(16);
    var i;
    for (i = 0; i < lengths.length; i++) count[lengths[i]]++;
    count[0] = 0;
    for (i = 1; i < 16; i++) offs[i] = offs[i - 1] + count[i - 1];
    for (i = 0; i < lengths.length; i++) if (lengths[i]) symbol[offs[lengths[i]]++] = i;
    return { count: count, symbol: symbol };
  }

  function inflateRaw(src, maxOut) {
    var limit = maxOut || 1 << 20;
    var out = [];
    var pos = 0, bitbuf = 0, bitcnt = 0;

    function bits(n) {
      while (bitcnt < n) {
        if (pos >= src.length) throw new Error('inflate: dados truncados');
        bitbuf |= src[pos++] << bitcnt;
        bitcnt += 8;
      }
      var v = bitbuf & ((1 << n) - 1);
      bitbuf >>>= n;
      bitcnt -= n;
      return v;
    }

    function decode(h) {
      var code = 0, first = 0, index = 0;
      for (var len = 1; len < 16; len++) {
        code |= bits(1);
        var c = h.count[len];
        if (code - c < first) return h.symbol[index + (code - first)];
        index += c;
        first = (first + c) << 1;
        code <<= 1;
      }
      throw new Error('inflate: código inválido');
    }

    function codes(lit, dist) {
      for (;;) {
        var sym = decode(lit);
        if (sym < 256) out.push(sym);
        else if (sym === 256) return;
        else {
          sym -= 257;
          if (sym >= 29) throw new Error('inflate: comprimento inválido');
          var len = LBASE[sym] + bits(LEXT[sym]);
          var ds = decode(dist);
          if (ds >= 30) throw new Error('inflate: distância inválida');
          var d = DBASE[ds] + bits(DEXT[ds]);
          if (d > out.length) throw new Error('inflate: distância antes do início');
          for (var k = 0; k < len; k++) out.push(out[out.length - d]);
        }
        if (out.length > limit) throw new Error('inflate: saída grande demais');
      }
    }

    var fixedLit = null, fixedDist = null;
    var last;
    do {
      last = bits(1);
      var type = bits(2);
      if (type === 0) {
        bitbuf = 0; bitcnt = 0;
        if (pos + 4 > src.length) throw new Error('inflate: dados truncados');
        var len = src[pos] | (src[pos + 1] << 8);
        var nlen = src[pos + 2] | (src[pos + 3] << 8);
        pos += 4;
        if (len !== (~nlen & 0xffff)) throw new Error('inflate: bloco armazenado corrompido');
        if (pos + len > src.length) throw new Error('inflate: dados truncados');
        for (var j = 0; j < len; j++) out.push(src[pos++]);
      } else if (type === 1) {
        if (!fixedLit) {
          var l = new Uint8Array(288);
          for (var a = 0; a < 288; a++) l[a] = a < 144 ? 8 : a < 256 ? 9 : a < 280 ? 7 : 8;
          var dl = new Uint8Array(30).fill(5);
          fixedLit = huffman(l);
          fixedDist = huffman(dl);
        }
        codes(fixedLit, fixedDist);
      } else if (type === 2) {
        var nlit = bits(5) + 257, ndist = bits(5) + 1, ncode = bits(4) + 4;
        var cl = new Uint8Array(19);
        for (var b = 0; b < ncode; b++) cl[CLEN_ORDER[b]] = bits(3);
        var clh = huffman(cl);
        var lengths = new Uint8Array(nlit + ndist);
        var idx = 0;
        while (idx < nlit + ndist) {
          var sym = decode(clh);
          if (sym < 16) { lengths[idx++] = sym; continue; }
          var rep, val = 0;
          if (sym === 16) {
            if (idx === 0) throw new Error('inflate: repetição sem anterior');
            val = lengths[idx - 1];
            rep = 3 + bits(2);
          } else if (sym === 17) rep = 3 + bits(3);
          else rep = 11 + bits(7);
          if (idx + rep > nlit + ndist) throw new Error('inflate: comprimentos demais');
          while (rep--) lengths[idx++] = val;
        }
        codes(huffman(lengths.subarray(0, nlit)), huffman(lengths.subarray(nlit)));
      } else {
        throw new Error('inflate: tipo de bloco inválido');
      }
    } while (!last);
    return Uint8Array.from(out);
  }

  function utf8Decode(bytes) {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }

  /** Browser inflate: DecompressionStream("deflate-raw") when present, the JS decoder otherwise. */
  function inflateRawBrowser(bytes) {
    if (typeof DecompressionStream === 'undefined' || typeof Response === 'undefined') {
      return Promise.resolve(inflateRaw(bytes));
    }
    var ds;
    try { ds = new DecompressionStream('deflate-raw'); } catch (e) { return Promise.resolve(inflateRaw(bytes)); }
    var stream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Response(stream).arrayBuffer().then(function (buf) { return new Uint8Array(buf); });
  }

  /**
   * blob = base64url_nopad(raw_deflate(utf8(json))) → normalized catalog.
   * `inflate(bytes)` may return bytes or a Promise of bytes (default: inflateRawBrowser).
   */
  function decodeCatalog(blob, inflate) {
    var fn = inflate || inflateRawBrowser;
    return Promise.resolve().then(function () {
      return fn(base64UrlToBytes(blob));
    }).then(function (bytes) {
      return normalizeCatalog(JSON.parse(utf8Decode(bytes)));
    });
  }

  function strList(a) {
    if (!Array.isArray(a)) return [];
    var out = [];
    a.forEach(function (x) {
      if (typeof x !== 'string' || !x.trim()) return;
      var t = x.trim();
      if (!out.some(function (y) { return y === t; })) out.push(t);
    });
    return out;
  }

  function str(x) {
    return typeof x === 'string' ? x.trim() : '';
  }

  /* exercise picker ---------------------------------------------------------------------------- */

  var EQUIPMENT_LABELS = {
    barra: 'Barra', halter: 'Halter', maquina: 'Máquina', polia: 'Polia', smith: 'Smith',
    peso_corporal: 'Peso corporal', kettlebell: 'Kettlebell', elastico: 'Elástico', anilha: 'Anilha', outro: 'Outro',
  };

  /** GET /api/exercises/catalog → [{name, group, equipment, aliases}]; malformed rows are dropped. */
  function exerciseLibrary(raw) {
    return (raw && Array.isArray(raw.exercises) ? raw.exercises : []).filter(function (r) {
      return r && typeof r === 'object' && str(r.name);
    }).map(function (r) {
      return { name: str(r.name), group: str(r.group), equipment: str(r.equipment), aliases: strList(r.aliases) };
    });
  }

  /**
   * Options of "Adicionar exercício": the exercises already at hand (`base`, whose spelling and
   * group win) enriched by the full `library`, then the rest of the library. Without a library
   * (offline, Telegram) it is just `base`.
   */
  function pickerOptions(base, library, resolveGuide) {
    var full = Object.create(null);
    (library || []).forEach(function (e) { full[fold(e.name)] = e; });
    var represented = new Set();
    var seen = Object.create(null);
    var out = [];
    var add = function (e, saved) {
      var key = fold(e.name);
      if (!key || seen[key] || (!saved && represented.has(key))) return;
      seen[key] = true;
      var match = !full[key] && resolveGuide && resolveGuide({
        name: e.name, group: e.group || e.muscleGroup, equipment: e.equipment,
      });
      // Each saved spelling has an independent history. Suppress only an extra public
      // row for a connector or plural, never infer equipment from a short alias.
      if (match && exerciseSpelling(key) === exerciseSpelling(match.name)) {
        represented.add(fold(match.name));
      } else {
        match = null;
      }
      var known = full[key] || match || {};
      out.push({
        name: e.name,
        group: e.group || e.muscleGroup || known.group || '',
        equipment: known.equipment || '',
        aliases: match ? [match.name].concat(known.aliases || []) : known.aliases || [],
      });
    };
    (base || []).forEach(function (row) { add(row, true); });
    (library || []).forEach(function (row) { add(row, false); });
    return out;
  }

  /** Label of a catalogue equipment key ("peso_corporal" → "Peso corporal"); '' when unknown. */
  function equipmentLabel(key) {
    return typeof key === 'string' && Object.prototype.hasOwnProperty.call(EQUIPMENT_LABELS, key) ? EQUIPMENT_LABELS[key] : '';
  }

  /**
   * Folded texts of a picker option, kept per object (WeakMap) and rebuilt when one of its fields
   * changes, so typing over the full catalogue folds each exercise once: `head` is "name group"
   * (what the ranking reads), `aliases` the other names, `all` every searchable word (name, group,
   * equipment label, aliases) and `group` the folded group (the filter key).
   */
  var exerciseTextCache = typeof WeakMap === 'function' ? new WeakMap() : null;

  function sameExerciseSource(cached, e, aliases) {
    if (cached.name !== e.name || cached.groupSrc !== e.group || cached.equipment !== e.equipment) return false;
    if (cached.aliasSrc.length !== aliases.length) return false;
    for (var i = 0; i < aliases.length; i++) {
      if (cached.aliasSrc[i] !== aliases[i]) return false;
    }
    return true;
  }

  function exerciseText(e) {
    var aliases = Array.isArray(e.aliases) ? e.aliases : [];
    var cached = exerciseTextCache ? exerciseTextCache.get(e) : null;
    if (cached && sameExerciseSource(cached, e, aliases)) return cached;
    var folded = [];
    aliases.forEach(function (a) {
      var fa = fold(a);
      if (fa) folded.push(fa);
    });
    var nameKey = fold(e.name);
    var head = (nameKey + ' ' + fold(e.group)).trim();
    var gear = equipmentLabel(e.equipment);
    var entry = {
      name: e.name,
      nameKey: nameKey,
      spelling: exerciseSpelling(nameKey),
      groupSrc: e.group,
      equipment: e.equipment,
      aliasSrc: aliases.slice(),
      head: head,
      aliases: folded,
      aliasSpellings: folded.map(exerciseSpelling),
      all: [head, fold(gear), gear && EQUIPMENT_SEARCH[e.equipment]].concat(folded).join(' '),
      group: fold(e.group),
    };
    if (exerciseTextCache) exerciseTextCache.set(e, entry);
    return entry;
  }

  /**
   * Search names, muscles, equipment and aliases in any word order. Prefer the exact saved
   * name, then an exact alias, then minor spelling variants, before partial matches. At the
   * last tier allow connectors to be omitted ("rosca Scott com halteres"). Ties keep list
   * order. The original objects are returned so using an alias never renames a saved entry.
   */
  function searchExercises(query, list, limit) {
    var items = Array.isArray(list) ? list : [];
    var max = limit === undefined ? Infinity : limit;
    var q = fold(query);
    if (!q) return items.slice(0, max);
    var words = q.split(' ');
    var spelling = exerciseSpelling(q);
    var terms = words.filter(function (word) { return !/^(com|de|d[ao]s?|n[ao]s?)$/.test(word); });
    if (!terms.length) terms = words;
    var hits = [];
    items.forEach(function (e, i) {
      if (!e || typeof e !== 'object') return;
      var t = exerciseText(e);
      var score = matchScore(t.head, q, words);
      var best = t.nameKey === q ? -1 : score === null ? Infinity : score;
      if (t.spelling === spelling) best = Math.min(best, 0.75);
      if (t.aliasSpellings.indexOf(spelling) >= 0) best = Math.min(best, 0.875);
      t.aliases.forEach(function (fa) {
        var s = matchScore(fa, q, words);
        if (s !== null) best = Math.min(best, s + 0.5);
      });
      if (best === Infinity && terms.every(function (w) { return t.all.indexOf(w) >= 0; })) best = 4;
      if (best !== Infinity) hits.push({ item: e, score: best, i: i });
    });
    hits.sort(function (a, b) { return a.score - b.score || a.i - b.i; });
    return hits.slice(0, max).map(function (x) { return x.item; });
  }

  /**
   * Values of the picker filters found in `list`: {groups: [{key, label}], equipment: [{key, label}]}.
   * A group key is the folded group (one chip for "Costas" and "costas", labelled as first seen),
   * sorted by key; equipment keeps the catalogue keys EQUIPMENT_LABELS knows, in its order.
   */
  function exerciseFacets(list) {
    var seenGroup = Object.create(null);
    var seenEquipment = Object.create(null);
    var groups = [];
    (Array.isArray(list) ? list : []).forEach(function (e) {
      if (!e || typeof e !== 'object') return;
      var g = exerciseText(e).group;
      if (g && !seenGroup[g]) {
        seenGroup[g] = true;
        groups.push({ key: g, label: str(e.group) });
      }
      if (equipmentLabel(e.equipment)) seenEquipment[e.equipment] = true;
    });
    groups.sort(function (a, b) { return a.key < b.key ? -1 : a.key > b.key ? 1 : 0; });
    return {
      groups: groups,
      equipment: Object.keys(EQUIPMENT_LABELS).filter(function (k) { return seenEquipment[k]; })
        .map(function (k) { return { key: k, label: EQUIPMENT_LABELS[k] }; }),
    };
  }

  /** Array of keys → lookup (no prototype), or null when nothing is chosen. */
  function keySet(keys) {
    if (!Array.isArray(keys) || !keys.length) return null;
    var set = Object.create(null);
    keys.forEach(function (k) { if (typeof k === 'string') set[k] = true; });
    return set;
  }

  function inSet(set, key) {
    return !set || (typeof key === 'string' && set[key] === true);
  }

  /**
   * The items of `list` (same objects, same order) that pass `filters` = {groups, equipment}:
   * one of the chosen group keys AND one of the chosen equipment keys. An empty or missing side
   * lets everything through.
   */
  function filterExercises(list, filters) {
    var groups = keySet(filters && filters.groups);
    var equipment = keySet(filters && filters.equipment);
    return (Array.isArray(list) ? list : []).filter(function (e) {
      if (!e || typeof e !== 'object') return false;
      return inSet(groups, exerciseText(e).group) && inSet(equipment, e.equipment);
    });
  }

  /**
   * How many items of `list` each chip would show: {groups: {key: n}, equipment: {key: n}}, each
   * side counted under the other side's filter (choosing a group updates the equipment counts).
   */
  function facetCounts(list, filters) {
    var groups = keySet(filters && filters.groups);
    var equipment = keySet(filters && filters.equipment);
    var out = { groups: Object.create(null), equipment: Object.create(null) };
    (Array.isArray(list) ? list : []).forEach(function (e) {
      if (!e || typeof e !== 'object') return;
      var g = exerciseText(e).group;
      if (g && inSet(equipment, e.equipment)) out.groups[g] = (out.groups[g] || 0) + 1;
      if (equipmentLabel(e.equipment) && inSet(groups, g)) {
        out.equipment[e.equipment] = (out.equipment[e.equipment] || 0) + 1;
      }
    });
    return out;
  }

  /** "Peito · Barra": the muscle group and the equipment, when known. */
  function exerciseMeta(e) {
    var equipment = Object.prototype.hasOwnProperty.call(EQUIPMENT_LABELS, e.equipment) ? EQUIPMENT_LABELS[e.equipment] : '';
    return [e.group, equipment].filter(Boolean).join(' · ');
  }

  /**
   * Entries for the body map ([{group, sets}]): `items` ([{name, sets}]) resolved to the group the
   * catalogue gives each exercise, after the last 7 days' sets when `withWeek`. An exercise
   * without a group, or with no sets, adds nothing.
   */
  function muscleEntries(catalog, items, withWeek) {
    var out = withWeek ? catalog.week.slice() : [];
    (items || []).forEach(function (it) {
      if (!it || !(it.sets > 0)) return;
      var hit = catalog.ex.filter(function (e) { return sameName(e.name, it.name); })[0];
      var group = (hit && hit.group) || it.group;
      if (group) out.push({ group: group, sets: it.sets });
    });
    return out;
  }

  /** `wk` ([[group, work sets]], the last 7 days) → [{group, sets}]; malformed rows are dropped. */
  function weekList(raw) {
    return (Array.isArray(raw) ? raw : []).filter(function (x) {
      return Array.isArray(x) && str(x[0]) && typeof x[1] === 'number' && isFinite(x[1]) && x[1] > 0;
    }).map(function (x) { return { group: str(x[0]), sets: x[1] }; });
  }

  /** `ws`: four completed-workout counts, oldest to current (partial) week. */
  function weeklyWorkouts(raw) {
    if (!Array.isArray(raw) || raw.length !== 4) return null;
    for (var i = 0; i < raw.length; i++) {
      if (!Number.isSafeInteger(raw[i]) || raw[i] < 0) return null;
    }
    return raw.slice();
  }

  // exercise_history only supplies source for imports, whose work can omit the heaviest set.
  // Keep the comparison to ordinary sets, with narrower bounds than the logging form.
  function trendReference(session) {
    var work = session.work;
    if (session.source != null || session.supersetWith != null || session.assisted ||
        !Array.isArray(work) || !work.length || work.length > LIMITS.FLEX_WORK_SETS) return null;
    var top = null;
    var ambiguous = false;
    for (var i = 0; i < work.length; i++) {
      var set = work[i];
      if (!set || set.assisted || (set.type !== undefined && set.type !== 'normal') ||
          !Number.isFinite(set.kg) || set.kg < 0 || set.kg > 500 || round(set.kg, 3) !== set.kg ||
          !Number.isInteger(set.reps) || set.reps < 1 || set.reps > 30 ||
          (set.rir != null && (!Number.isFinite(set.rir) || set.rir <= 0 || set.rir > 5))) return null;
      var rir = set.rir == null ? null : set.rir;
      if (!top || set.kg > top.kg || (set.kg === top.kg && set.reps > top.reps)) {
        top = { kg: set.kg, reps: set.reps, rir: rir };
        ambiguous = false;
      } else if (set.kg === top.kg && set.reps === top.reps && rir !== top.rir) {
        ambiguous = true;
      }
    }
    return ambiguous ? null : top;
  }

  /**
   * Compare the latest three sessions of one exercise, never skipping an inconvenient day.
   * first/last follow metric, kg/reps describe the latest reference. No prescription involved.
   */
  function exerciseTrend(sessions, today) {
    if (!isDateKey(today) || !Array.isArray(sessions) || sessions.length < 3) return null;
    for (var i = 0; i < sessions.length; i++) {
      if (!sessions[i] || !isDateKey(sessions[i].date) || sessions[i].date > today) return null;
    }
    var recent = sessions.slice().sort(function (a, b) {
      return a.date === b.date ? 0 : a.date > b.date ? -1 : 1;
    });
    // Same history and freshness windows as agent.progression. A fourth row can tie the third.
    if (recent[0].date < addDays(today, -21) || recent[2].date < addDays(today, -35) ||
        recent[0].date === recent[1].date || recent[1].date === recent[2].date ||
        (recent[3] && recent[2].date === recent[3].date)) return null;

    var a = trendReference(recent[2]);
    var b = trendReference(recent[1]);
    var c = trendReference(recent[0]);
    if (!a || !b || !c || a.rir !== b.rir || b.rir !== c.rir) return null;
    var sameLoad = a.kg === b.kg && b.kg === c.kg;
    if (!sameLoad && (a.reps !== b.reps || b.reps !== c.reps)) return null;
    var key = sameLoad ? 'reps' : 'kg';
    var first = a[key], middle = b[key], last = c[key];
    var low = Math.min(first, last), high = Math.max(first, last);
    // Reject reversals, large jumps and transitions between unloaded and loaded work.
    if (middle < low || middle > high || high > 2 * low) return null;
    return {
      kind: first === last ? 'stable' : first < last ? 'up' : 'down',
      metric: sameLoad ? 'reps' : 'load', first: first, last: last,
      from: recent[2].date, to: recent[0].date, count: 3, kg: c.kg, reps: c.reps,
    };
  }

  /**
   * `plan[].lastWork` ({date, next}, standalone only) → the load suggestion, or null.
   * `kind` is 'load' (more weight), 'reps' (same weight, more reps) or '' when a cached
   * catalog predates it or sends something else: the page then makes no claim about it.
   */
  function loadSuggestion(last) {
    var next = last && last.next;
    if (!next || !isDateKey(last.date)) return null;
    if (typeof next.kg !== 'number' || !(next.kg >= LIMITS.KG_MIN && next.kg <= LIMITS.KG_MAX)) return null;
    if (!Number.isInteger(next.reps) || next.reps < LIMITS.REPS_MIN || next.reps > LIMITS.REPS_MAX) return null;
    var kind = next.kind === 'load' || next.kind === 'reps' ? next.kind : '';
    if (kind === 'load' && next.kg === 0) return null; // "more weight" to 0 kg contradicts itself
    return { date: last.date, kg: next.kg, reps: next.reps, kind: kind, why: str(next.why) };
  }

  /**
   * Short texts for a load suggestion. A bodyweight target (0 kg) names the reps only.
   * `basis` is the session it comes from and, when the server sent one, its reason.
   */
  function suggestionText(next) {
    var bodyweight = next.kg === 0;
    var reps = next.reps === 1 ? '1 rep' : next.reps + ' reps';
    // Short enough for one line on a 320px card.
    var action = next.kind === 'load' ? 'Subir carga'
      : next.kind === 'reps' ? (bodyweight ? 'Mais repetições' : 'Mesma carga, +reps')
        : 'Sugestão';
    return {
      action: action,
      target: bodyweight ? reps : formatBR(next.kg) + ' kg × ' + next.reps,
      date: 'Treino de ' + shortDate(next.date),
      why: next.why || '',
    };
  }

  /**
   * Where a suggestion stands against series 1 of the card (the set the server measured):
   * 'ready' (no kg nor reps yet), 'applied' (it holds exactly the suggestion, unconfirmed),
   * or why it is off: 'pain' (pain above 0 on the card), 'confirmed', 'filled' (other values).
   */
  function suggestionState(card, next, confirmed) {
    if (!card || !next) return 'filled';
    if (!blank(card.pain) && parseDecimal(card.pain) !== 0) return 'pain';
    var set = card.sets && card.sets[0];
    if (set && set.type === 'dropset') return 'filled';
    if (confirmed) return 'confirmed';
    if (!set || (blank(set.kg) && blank(set.reps))) return 'ready';
    if (parseDecimal(set.kg) === next.kg && parseDecimal(set.reps) === next.reps) return 'applied';
    return 'filled';
  }

  // Only the standalone API can opt into larger workouts. Old snapshots and Telegram
  // catalogs keep the sheet limits, including when a field is missing or invalid.
  function workoutLimits(raw) {
    if (!raw || !Number.isInteger(raw.sets) || raw.sets < LIMITS.MAX_WORK_SETS || raw.sets > LIMITS.FLEX_WORK_SETS ||
        !Number.isInteger(raw.exercises) || raw.exercises < LIMITS.MAX_EXERCISES || raw.exercises > 30 ||
        !Number.isInteger(raw.bytes) || raw.bytes < LIMITS.PAYLOAD_BYTES || raw.bytes > 65536) return null;
    return { sets: raw.sets, exercises: raw.exercises, bytes: raw.bytes, techniques: raw.techniques === true };
  }

  /**
   * catalog_v1 (short keys) → the shape the page uses. Unknown keys are ignored; missing lists
   * become []. `foods` stays null when absent: the bot dropped it to fit the URL, so the page
   * accepts free food names (the sheet still validates them).
   */
  function normalizeCatalog(raw, standalone) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('catálogo inválido');
    if (raw.v !== 1) throw new Error('catálogo de versão desconhecida (v=' + raw.v + ')');
    var plan = Array.isArray(raw.plan) ? raw.plan.filter(function (r) {
      return r && typeof r === 'object' && str(r.s) && str(r.e);
    }).map(function (r) {
      var row = { s: str(r.s), e: str(r.e), g: str(r.g), p: str(r.p), l: str(r.l) };
      var next = assistedMovement(row.e) ? null : loadSuggestion(r.lastWork);
      if (next) row.next = next;
      return row;
    }) : [];

    var sessions = strList(raw.sessions);
    plan.forEach(function (r) { if (sessions.indexOf(r.s) < 0) sessions.push(r.s); });
    var next = str(raw.next);
    if (next && sessions.indexOf(next) < 0) sessions.unshift(next);
    if (!next) next = sessions[0] || '';

    var ex = [];
    var addEx = function (name, group) {
      if (!name) return;
      var have = ex.filter(function (e) { return sameName(e.name, name); })[0];
      // The catalogue's group wins; a plan row only fills one the catalogue left empty.
      if (have) { if (!have.group && group) have.group = group; return; }
      ex.push({ name: name, group: group || '' });
    };
    (Array.isArray(raw.ex) ? raw.ex : []).forEach(function (x) {
      if (Array.isArray(x)) addEx(str(x[0]), str(x[1]));
      else if (typeof x === 'string') addEx(str(x), '');
    });
    plan.forEach(function (r) { addEx(r.e, r.g); });

    var meals = strList(raw.meals);
    var units = strList(raw.units);
    var hasVoice = isValidVoiceOrigin(raw.vu) && isValidVoiceCode(raw.vc) && isValidVoiceExp(raw.vx);
    return {
      v: 1,
      view: raw.view === 'food' || raw.view === 'workout' ? raw.view : '',
      ft: raw.ft === 'taco4' ? raw.ft : '',
      fh: typeof raw.fh === 'string' && /^[a-f0-9]{64}$/.test(raw.fh) ? raw.fh : '',
      vu: hasVoice ? raw.vu : '',
      vc: hasVoice ? raw.vc : '',
      vx: hasVoice ? raw.vx : null,
      nutrition: ownNutrition(raw.foods, raw.fv, raw.fu),
      foodBarcodes: labelCodes(standalone && raw.foodBarcodes, raw.foods),
      recipeMacros: recipeMacros(standalone && raw.recipeMacros, raw.fav),
      extras: foodExtras(raw.foods, raw.fx),
      freeFoods: !Array.isArray(raw.foods),
      tableStatus: raw.ft === 'taco4' ? 'loading' : '',
      today: isDateKey(raw.today) ? raw.today : '',
      tz: validTimeZone(raw.tz) ? raw.tz : DEFAULT_TZ,
      client: str(raw.client),
      next: next,
      sessions: sessions,
      plan: plan,
      workoutLimits: standalone === true ? workoutLimits(raw.workoutLimits) : null,
      ex: ex,
      week: weekList(raw.wk),
      weeklyWorkouts: weeklyWorkouts(raw.ws),
      foods: Array.isArray(raw.foods) ? strList(raw.foods) : null,
      fav: strList(raw.fav),
      meals: meals.length ? meals : DEFAULT_MEALS.slice(),
      units: units.length ? units : DEFAULT_UNITS.slice(),
      goal: parseGoal(raw.goal),
      day: parseDay(raw.day),
      prefillFood: parsePrefillFood(raw.df),
    };
  }

  var WATER_LIMITS = { MIN: 0.05, MAX: 20, DEFAULT_GOAL: 2.5, STEP_SM: 0.25, STEP_LG: 0.5 };

  function parseDailyMap(raw, positiveOnly) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var map = [['k', 'kcal'], ['p', 'protein'], ['c', 'carbs'], ['g', 'fat'], ['w', 'water']];
    var out = { kcal: null, protein: null, carbs: null, fat: null, water: null };
    var any = false;
    map.forEach(function (pair) {
      var v = raw[pair[0]];
      if (typeof v === 'number' && isFinite(v) && (positiveOnly ? v > 0 : v >= 0)) {
        out[pair[1]] = round(v, 2);
        any = true;
      }
    });
    return any ? out : null;
  }
  function parseGoal(raw) { return parseDailyMap(raw, true); }
  function parseDay(raw) { return parseDailyMap(raw, false); }

  function numInput(val) {
    if (typeof val === 'number' && isFinite(val)) return val;
    if (typeof val === 'string') return parseDecimal(val);
    return null;
  }

  /** Compact `df` ({d, m, i}) prefill from agent `propose_food` -> Mini App food draft, or null. */
  function parsePrefillFood(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (!Array.isArray(raw.i)) return null;
    var items = [];
    raw.i.slice(0, LIMITS.MAX_FOOD_ITEMS).forEach(function (it) {
      if (!it || typeof it !== 'object' || Array.isArray(it)) return;
      var foodName = str(it.f);
      var favName = str(it.fav);
      var desc = str(it.ds);
      if (foodName) {
        var q = numInput(it.q);
        if (q === null || !Number.isFinite(q) || q < LIMITS.QTY_MIN || q > LIMITS.QTY_MAX) return;
        items.push({
          kind: 'food',
          food: foodName,
          qty: formatBR(q),
          unit: str(it.u),
          measure: MEASURES.indexOf(str(it.ms)) >= 0 ? str(it.ms) : '',
        });
      } else if (favName) {
        var p = numInput(it.p);
        var portions = p !== null && Number.isFinite(p) && p >= LIMITS.PORTIONS_MIN && p <= LIMITS.PORTIONS_MAX ? formatBR(p) : '1';
        items.push({ kind: 'favorite', favorite: favName, portions: portions });
      } else if (desc) {
        var dq = numInput(it.q);
        var qtyText = dq !== null && Number.isFinite(dq) && dq >= LIMITS.QTY_MIN && dq <= LIMITS.QTY_MAX ? formatBR(dq) : '';
        items.push({ kind: 'description', description: desc, qty: qtyText, unit: str(it.u) });
      }
    });
    if (!items.length) return null;
    var out = {
      date: isDateKey(raw.d) ? raw.d : '',
      meal: str(raw.m).slice(0, LIMITS.MEAL_MAX),
      items: items,
    };
    // The chat draft's id: sent as this form's submission id, so both write under one request id.
    if (isSubmissionId(raw.id)) out.id = raw.id;
    return out;
  }

  /* meal arithmetic: Foods.key_, Units.convert and Foods.macros ------------------------------- */

  function labelCodes(codes, names) {
    var result = Object.create(null);
    if (!codes || typeof codes !== 'object' || !Array.isArray(names)) return result;
    var known = new Set(names);
    Object.keys(codes).forEach(function (code) {
      if (/^[0-9]{14}$/.test(code) && typeof codes[code] === 'string' && known.has(codes[code])) result[code] = codes[code];
    });
    return result;
  }

  function recipeMacros(data, names) {
    var result = Object.create(null);
    if (!data || typeof data !== 'object' || !Array.isArray(names)) return result;
    names.forEach(function (name) {
      if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(data, name)) return;
      var row = data[name];
      if (row && ['kcal', 'protein', 'carbs', 'fat'].every(function (k) {
        return Number.isFinite(row[k]) && row[k] >= 0;
      })) result[name] = row;
    });
    return result;
  }

  function foodKey(name) {
    return String(name === null || name === undefined ? '' : name).normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  /** The catalog's spelling of `name` (the sheet ignores case and extra spaces), else `name`. */
  function canonicalFood(name, catalog) {
    var foods = catalog && catalog.foods;
    if (!foods || foods.indexOf(name) >= 0) return name;
    var key = foodKey(name);
    var hit = foods.filter(function (n) { return foodKey(n) === key; })[0];
    return hit === undefined ? name : hit;
  }

  var UNIT_ALIASES = {
    grama: 'g', gramas: 'g', gr: 'g', miligrama: 'mg', miligramas: 'mg', quilo: 'kg', quilos: 'kg',
    kilo: 'kg', kilos: 'kg', mililitro: 'ml', mililitros: 'ml', litro: 'l', litros: 'l',
    unidade: 'un', unidades: 'un', und: 'un', 'un.': 'un', fatias: 'fatia', colheres: 'colher',
    porcao: 'porção', porcoes: 'porção', 'porções': 'porção',
  };
  function normalizeUnit(unit) {
    var u = String(unit === null || unit === undefined ? '' : unit).normalize('NFC').trim().toLowerCase();
    return UNIT_ALIASES[u] || u;
  }
  var MASS = { mg: 0.001, g: 1, kg: 1000 }, VOLUME = { ml: 1, l: 1000 };
  function unitFamily(u) {
    return Object.prototype.hasOwnProperty.call(MASS, u) ? MASS : Object.prototype.hasOwnProperty.call(VOLUME, u) ? VOLUME : null;
  }
  function nutritionRow(row) {
    if (!Array.isArray(row) || row.length !== 8 || (row[0] !== 'g' && row[0] !== 'ml')) return null;
    if (!row.slice(1, 6).every(function (v) { return typeof v === 'number' && isFinite(v) && v >= 0; }) || !(row[1] > 0)) return null;
    var hh = normalizeUnit(row[6]);
    if (hh ? unitFamily(hh) || typeof row[7] !== 'number' || !isFinite(row[7]) || !(row[7] > 0) : row[7] !== null) return null;
    return { baseUnit: row[0], baseQty: row[1], kcal: row[2], protein: row[3], carbs: row[4], fat: row[5], householdUnit: hh, perHousehold: row[7] };
  }
  function ownNutrition(names, rows, units) {
    var out = Object.create(null), seen = Object.create(null);
    (Array.isArray(rows) && Array.isArray(names) ? rows : []).forEach(function (r) {
      if (!Array.isArray(r) || r.length !== 9 || !Number.isInteger(r[0]) || typeof names[r[0]] !== 'string') return;
      var data = r.slice(1);
      if (Array.isArray(units)) {
        data[0] = Number.isInteger(data[0]) ? units[data[0]] : undefined;
        data[6] = data[6] === null ? null : Number.isInteger(data[6]) ? units[data[6]] : undefined;
      }
      var k = foodKey(names[r[0]]), value = nutritionRow(data);
      if (seen[k]) { delete out[k]; return; }
      seen[k] = true;
      if (value) out[k] = value;
    });
    return out;
  }

  var FOOD_ALIASES_MAX = 12, FOOD_PORTIONS_MAX = 6, PORTION_LABEL_MAX = 40, PORTION_GRAMS_MAX = 2000;

  /** `fx` ([[index in foods, "alias|alias", [[label, grams]]]]) → {foodKey: {aliases, portions}}. */
  function foodExtras(names, rows) {
    var out = Object.create(null);
    if (!Array.isArray(names) || !Array.isArray(rows)) return out;
    rows.forEach(function (r) {
      if (!Array.isArray(r) || r.length !== 3 || !Number.isInteger(r[0]) || typeof names[r[0]] !== 'string') return;
      var aliases = typeof r[1] === 'string'
        ? r[1].split('|').map(function (a) { return a.trim(); }).filter(Boolean).slice(0, FOOD_ALIASES_MAX)
        : [];
      var portions = (Array.isArray(r[2]) ? r[2] : []).filter(function (p) {
        return Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' && p[0].trim() &&
          p[0].length <= PORTION_LABEL_MAX && typeof p[1] === 'number' && isFinite(p[1]) &&
          p[1] > 0 && p[1] <= PORTION_GRAMS_MAX;
      }).slice(0, FOOD_PORTIONS_MAX).map(function (p) { return { label: p[0].trim(), g: p[1] }; });
      if (aliases.length || portions.length) out[foodKey(names[r[0]])] = { aliases: aliases, portions: portions };
    });
    return out;
  }
  function foodAliases(name, catalog) {
    var x = catalog && catalog.extras && catalog.extras[foodKey(name)];
    return x ? x.aliases.slice() : [];
  }
  function foodPortions(name, catalog) {
    var x = catalog && catalog.extras && catalog.extras[foodKey(name)];
    return x ? x.portions.map(function (p) { return { label: p.label, g: p.g }; }) : [];
  }

  /** Returns null whenever the sheet's calculation cannot be reproduced. Never uses search fold. */
  function foodNutrition(item, catalog) {
    if (item && item.kind === 'favorite' && catalog.recipeMacros) {
      var per = catalog.recipeMacros[item.favorite];
      var count = blank(item.portions) ? 1 : parseDecimal(item.portions);
      if (!per || !Number.isFinite(count) || count < LIMITS.PORTIONS_MIN || count > LIMITS.PORTIONS_MAX) return null;
      var serving = {};
      ['kcal', 'protein', 'carbs', 'fat'].forEach(function (k) { serving[k] = round(per[k] * count, 2); });
      return Object.keys(serving).every(function (k) { return Number.isFinite(serving[k]); }) ? serving : null;
    }
    if (!item || item.kind !== 'food') return null;
    var food = catalog.nutrition && catalog.nutrition[foodKey(item.food)];
    if (!food) return null;
    var n = parseDecimal(item.qty);
    if (!Number.isFinite(n) || n < LIMITS.QTY_MIN || n > LIMITS.QTY_MAX) return null;
    var unit = normalizeUnit(item.unit) || food.baseUnit, family = unitFamily(unit), baseFamily = unitFamily(food.baseUnit);
    var qty;
    if (family) {
      if (family !== baseFamily) return null;
      qty = round(n * family[unit] / family[food.baseUnit], 4);
    } else {
      if (!food.householdUnit || unit !== food.householdUnit || !(food.perHousehold > 0)) return null;
      qty = round(n * food.perHousehold, 4);
    }
    var result = {};
    ['kcal', 'protein', 'carbs', 'fat'].forEach(function (key) { result[key] = round(food[key] * (qty / food.baseQty), 2); });
    return Object.keys(result).every(function (key) { return Number.isFinite(result[key]); }) ? result : null;
  }
  function mealNutrition(items, catalog) {
    var total = { kcal: 0, protein: 0, carbs: 0, fat: 0, included: 0, excluded: 0 };
    (items || []).forEach(function (item) {
      var value = foodNutrition(item, catalog);
      if (!value) { total.excluded++; return; }
      total.included++;
      ['kcal', 'protein', 'carbs', 'fat'].forEach(function (key) { total[key] += value[key]; });
    });
    ['kcal', 'protein', 'carbs', 'fat'].forEach(function (key) { total[key] = round(total[key], 2); });
    return total;
  }
  function nutritionText(total) {
    var text = total.included ? Math.round(total.kcal) + ' kcal · P ' + String(round(total.protein, 1)).replace('.', ',') +
      ' g · C ' + String(round(total.carbs, 1)).replace('.', ',') + ' g · G ' + String(round(total.fat, 1)).replace('.', ',') + ' g'
      : 'Sem itens com valores disponíveis';
    return text + (total.excluded ? ' · ' + total.excluded + (total.excluded === 1 ? ' item fora da soma' : ' itens fora da soma') : '');
  }

  function tacoRows(table) {
    if (!table || table.table !== 'taco4' || table.per !== '100 g' ||
        JSON.stringify(table.columns) !== JSON.stringify(['name', 'kcal', 'protein', 'carbs', 'fat', 'fiber']) ||
        !Array.isArray(table.foods) || table.foods.length !== 575) throw new Error('tabela inválida');
    var seen = Object.create(null);
    return table.foods.map(function (row) {
      if (!Array.isArray(row) || row.length !== 6 || !str(row[0]) || seen[foodKey(row[0])] ||
          !row.slice(1).every(function (v) { return typeof v === 'number' && isFinite(v) && v >= 0; })) throw new Error('alimento inválido');
      seen[foodKey(row[0])] = true;
      return ['g', 100, row[1], row[2], row[3], row[4], null, null];
    });
  }
  function sha256(text) {
    if (typeof crypto === 'undefined' || !crypto.subtle) return Promise.reject(new Error('SHA-256 indisponível'));
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(function (buffer) {
      return Array.prototype.map.call(new Uint8Array(buffer), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    });
  }
  /** Fixed same-origin URL. A failure (including unavailable WebCrypto) never blocks the form. */
  function loadFoodTable(catalog, fetcher, digest) {
    if (catalog.ft !== 'taco4') return Promise.resolve(catalog);
    return Promise.resolve().then(function () { return (fetcher || fetch)('data/foods.taco.json'); }).then(function (r) {
      if (!r.ok) throw new Error('tabela indisponível');
      return r.json();
    }).then(function (table) {
      var rows = tacoRows(table);
      var out = Object.assign({}, catalog, { foods: (catalog.foods || []).slice(), nutrition: Object.assign(Object.create(null), catalog.nutrition) });
      var names = Object.create(null);
      out.foods.forEach(function (n) { names[foodKey(n)] = true; });
      table.foods.forEach(function (row) { if (!names[foodKey(row[0])]) out.foods.push(row[0]); });
      return Promise.resolve().then(function () { return (digest || sha256)(JSON.stringify(rows.map(function (r, i) { return [foodKey(table.foods[i][0])].concat(r); }))); }).then(function (hash) {
        var verified = catalog.fh && hash === catalog.fh;
        out.tableStatus = verified ? 'ready' : 'values_unavailable';
        if (verified) table.foods.forEach(function (r, i) { out.nutrition[foodKey(r[0])] = nutritionRow(rows[i]); });
        return out;
      }, function () { out.tableStatus = 'values_unavailable'; return out; });
    }).catch(function () { return Object.assign({}, catalog, { tableStatus: 'unavailable', freeFoods: true }); });
  }

  /**
   * Launch params → {view, blob, telegram}. Telegram appends its own params to the fragment, with
   * "&" or "?" ("#v=food&c=XYZ&tgWebAppVersion=8.0" or "#v=food&c=XYZ?tgWebAppVersion=8.0"), so
   * both are separators; the first `v=` and `c=` win (the base64url blob has no ? & =).
   * `search` (location.search) is a fallback for v/c. `telegram` = a tgWebApp* param was seen.
   */
  function parseHash(hash, search) {
    var found = {};
    var telegram = false;
    [hash, search].forEach(function (src) {
      String(src || '').replace(/^[#?]/, '').split(/[?&]/).forEach(function (pair) {
        if (!pair) return;
        var i = pair.indexOf('=');
        var k = i < 0 ? pair : pair.slice(0, i);
        var v = i < 0 ? '' : pair.slice(i + 1);
        if (k.indexOf('tgWebApp') === 0) telegram = true;
        if ((k === 'v' || k === 'c') && !(k in found)) found[k] = v;
      });
    });
    var view = found.v === 'food' ? 'food' : 'workout';
    var blob = /^[A-Za-z0-9_-]+$/.test(found.c || '') ? found.c : '';
    return { view: view, blob: blob, telegram: telegram };
  }

  /* last work ---------------------------------------------------------------------------------- */

  var SET_RE = /^(\d+(?:[.,]\d+)?)\s*(?:kg)?\s*[x×X*]\s*(\d+)\s*(?:\(?\s*(?:RIR|@)\s*(\d+(?:[.,]\d+)?)\s*\)?)?$/i;

  function maxWorkSets(catalog) {
    return catalog && catalog.workoutLimits ? catalog.workoutLimits.sets : LIMITS.MAX_WORK_SETS;
  }

  /**
   * Last-work text → work sets in order, or null when any part is not understood (never guesses).
   * Accepts "80×8, 80×7", "82,5x8; 80x7" and the sheet's "80 kg × 8 (RIR 1) · 80 kg × 7".
   */
  function parseLastWork(text) {
    if (typeof text !== 'string' || !text.trim()) return null;
    var parts = text.trim().split(/\s*[·;|]\s*|,\s+|\s+\/\s+/).filter(function (p) { return p; });
    if (!parts.length) return null;
    var sets = [];
    for (var i = 0; i < parts.length; i++) {
      var label = / \((falha|drop set)\)$/.exec(parts[i]);
      var m = SET_RE.exec(label ? parts[i].slice(0, label.index) : parts[i]);
      if (!m) return null;
      var kg = parseDecimal(m[1]);
      var reps = Number(m[2]);
      var set = { kg: kg, reps: reps };
      if (label) set.type = label[1] === 'falha' ? 'failure' : 'dropset';
      if (m[3] !== undefined) {
        var rir = parseDecimal(m[3]);
        if (rir >= LIMITS.RIR_MIN && rir <= LIMITS.RIR_MAX) set.rir = rir;
      }
      if (!(kg >= LIMITS.KG_MIN && kg <= LIMITS.KG_MAX) || !(reps >= LIMITS.REPS_MIN && reps <= LIMITS.REPS_MAX)) return null;
      sets.push(set);
    }
    return sets.length <= LIMITS.FLEX_WORK_SETS ? sets : null;
  }

  function techniqueLabel(set) {
    return set && set.type === 'dropset' ? 'Drop set' : set && set.type === 'failure' ? 'Até a falha' : '';
  }

  function techniquesEnabled(catalog) {
    return !!(catalog && catalog.workoutLimits && catalog.workoutLimits.techniques);
  }

  /** {kg, reps, rir?} → "80 kg × 8, RIR 1". */
  function describeSet(set) {
    var s = formatBR(set.kg) + ' kg × ' + set.reps;
    if (techniqueLabel(set)) s += ' · ' + techniqueLabel(set);
    if (set.rir !== undefined && set.rir !== null) s += ', RIR ' + formatBR(set.rir);
    return s;
  }

  /* workout model ------------------------------------------------------------------------------ */

  function blank(v) {
    return v === null || v === undefined || String(v).trim() === '';
  }

  function newSet() {
    return { kg: '', reps: '', rir: '' };
  }

  function newCard(name, group, planRow) {
    return {
      name: name,
      group: group || '',
      fromPlan: !!planRow,
      p: planRow ? planRow.p : '',
      l: planRow ? planRow.l : '',
      sets: [newSet()],
      warmup: null,
      feeder: null,
      pain: '',
      note: '',
    };
  }

  /** Cards of a session from the plan, in plan order. */
  function planCards(catalog, session) {
    return catalog.plan.filter(function (r) { return r.s === session; })
      .map(function (r) { return newCard(r.e, r.g, r); });
  }

  /** Last-work sets as field texts, ready to fill a card's sets ("repetir última"). */
  function repeatSets(lastText, catalog) {
    var sets = parseLastWork(lastText);
    if (!sets || sets.length > maxWorkSets(catalog)) return null;
    if (sets.some(techniqueLabel) && !techniquesEnabled(catalog)) return null;
    return sets.map(function (s) {
      var row = { kg: formatBR(s.kg), reps: String(s.reps), rir: s.rir === undefined ? '' : formatBR(s.rir) };
      if (s.type) row.type = s.type;
      return row;
    });
  }

  function setBlank(s) {
    return !s || (blank(s.kg) && blank(s.reps) && blank(s.rir));
  }

  function cardIsEmpty(card) {
    return card.sets.every(setBlank) && setBlank(card.warmup) && setBlank(card.feeder) &&
      blank(card.pain) && blank(card.note);
  }

  /** Work sets that have something typed. */
  function filledSets(card) {
    return card.sets.filter(function (s) { return !setBlank(s); });
  }

  /**
   * Adjust the consecutive drop-set chain right after `baseIndex` to hold `count` drops.
   * Returns a new sets array preserving object identity for every kept set, or null when the
   * operation is invalid (techniques disabled, non-base index, non-integer/negative count,
   * catalog set limit exceeded, or a removed trailing drop is not blank).
   */
  function planDrops(sets, baseIndex, count, catalog) {
    if (!techniquesEnabled(catalog) || !Array.isArray(sets)) return null;
    if (!Number.isInteger(baseIndex) || baseIndex < 0 || baseIndex >= sets.length) return null;
    if (!Number.isInteger(count) || count < 0) return null;
    var limit = maxWorkSets(catalog);
    if (!Number.isInteger(limit) || limit < 1) return null;
    var base = sets[baseIndex];
    if (!base || typeof base !== 'object' || Array.isArray(base) || base.type === 'dropset') return null;

    var end = baseIndex + 1;
    while (end < sets.length && sets[end] && typeof sets[end] === 'object' && !Array.isArray(sets[end]) && sets[end].type === 'dropset') {
      end++;
    }
    var current = end - baseIndex - 1;
    var nextLength = sets.length + (count - current);
    if (nextLength > limit) return null;

    if (count === current) return sets.slice();

    if (count > current) {
      var added = [];
      for (var i = 0; i < count - current; i++) {
        added.push({ kg: '', reps: '', rir: '', type: 'dropset' });
      }
      return sets.slice(0, end).concat(added, sets.slice(end));
    }

    var keepEnd = baseIndex + 1 + count;
    for (var j = keepEnd; j < end; j++) {
      if (!setBlank(sets[j])) return null;
    }
    return sets.slice(0, keepEnd).concat(sets.slice(end));
  }

  function exerciseNames(catalog) {
    return catalog.ex.map(function (e) { return e.name; });
  }

  function numberField(errors, raw, path, label, opts) {
    var v = parseDecimal(raw);
    if (v === null) {
      if (opts.required) errors.push({ path: path, message: label + ': obrigatório' });
      return undefined;
    }
    if (Number.isNaN(v) && /\s/.test(String(raw).trim())) {
      errors.push({ path: path, message: label + ': tire o espaço de dentro do número ("' + String(raw).trim().replace(/\s+/g, ' ') + '")' });
      return undefined;
    }
    if (Number.isNaN(v)) {
      errors.push({ path: path, message: label + ': "' + String(raw).trim() + '" não é um número' });
      return undefined;
    }
    if (opts.integer && !Number.isInteger(v)) {
      errors.push({ path: path, message: label + ': use um número inteiro' });
      return undefined;
    }
    if (v < opts.min || v > opts.max) {
      errors.push({ path: path, message: label + ': entre ' + formatBR(opts.min) + ' e ' + formatBR(opts.max) });
      return undefined;
    }
    return v;
  }

  /**
   * Free text the bot refuses: starting with = + - or @ (after trimming) could be read as a
   * spreadsheet formula. Returns the PT-BR message, or '' when the text is fine.
   */
  function formulaProblem(text) {
    var t = typeof text === 'string' ? text.trim() : '';
    return /^[=+\-@]/.test(t) ? 'não pode começar com = + - ou @' : '';
  }

  function textField(errors, raw, path, label, max, required, freeText) {
    var t = typeof raw === 'string' ? raw.trim() : '';
    if (!t) {
      if (required) errors.push({ path: path, message: label + ': obrigatório' });
      return undefined;
    }
    if (freeText && formulaProblem(t)) {
      errors.push({ path: path, message: label + ': ' + formulaProblem(t) });
      return undefined;
    }
    if (t.length > max) {
      errors.push({ path: path, message: label + ': máximo ' + max + ' caracteres (tem ' + t.length + ')' });
      return undefined;
    }
    return t;
  }

  function checkDate(errors, date, today) {
    if (!isDateKey(date)) errors.push({ path: 'date', message: 'Data inválida' });
    else if (today && date > today) errors.push({ path: 'date', message: 'Data no futuro' });
  }

  function buildSet(errors, s, path, work) {
    var out = {};
    var kg = numberField(errors, s.kg, path + '.kg', 'kg', { required: true, min: LIMITS.KG_MIN, max: LIMITS.KG_MAX });
    var reps = numberField(errors, s.reps, path + '.reps', 'reps', { required: true, integer: true, min: LIMITS.REPS_MIN, max: LIMITS.REPS_MAX });
    if (kg !== undefined) out.kg = kg;
    if (reps !== undefined) out.reps = reps;
    if (work) {
      // The sheet takes RIR as a number 0..10 (decimals allowed), optional.
      var rir = numberField(errors, s.rir, path + '.rir', 'RIR', { min: LIMITS.RIR_MIN, max: LIMITS.RIR_MAX });
      if (rir !== undefined) out.rir = rir;
    }
    return out;
  }

  /**
   * Workout state → workout.upsert args. State: {date, session, complete, cards}.
   * Empty cards are skipped. Errors carry `card` (index in state.cards) and a short PT-BR message.
   * opts.today: the client's today (dates after it are refused).
   */
  function buildWorkout(state, catalog, opts) {
    var errors = [];
    var today = opts && opts.today;
    checkDate(errors, state.date, today);
    if (!state.session || catalog.sessions.indexOf(state.session) < 0) {
      errors.push({ path: 'session', message: 'Escolha uma sessão da ficha' });
    }
    var names = exerciseNames(catalog);
    var exercises = [];
    var seen = [];
    (state.cards || []).forEach(function (card, i) {
      if (cardIsEmpty(card)) return;
      var e = [];
      var label = card.name || 'Exercício';
      // `library`: picked from the full exercise catalog, which the page's list does not carry.
      if (names.indexOf(card.name) < 0 && card.library !== true) e.push({ path: 'name', message: 'não está no catálogo de exercícios' });
      if (seen.some(function (s) { return sameName(s, card.name); })) e.push({ path: 'name', message: 'repetido; junte as séries num só card' });
      seen.push(card.name);
      var ex = { name: card.name, work: [] };
      if (card.supersetWith) {
        var partner = state.cards.find(function (other) { return other.name === card.supersetWith; });
        if (!techniquesEnabled(catalog) || !partner || card === partner || partner.supersetWith !== card.name) {
          e.push({ path: 'supersetWith', message: 'confira a dupla da supersérie' });
        } else if (cardIsEmpty(partner)) {
          e.push({ path: 'supersetWith', message: 'registre uma série de ' + partner.name + ' ou desfaça a supersérie' });
        } else ex.supersetWith = partner.name;
      }
      var sets = filledSets(card);
      if (!sets.length) e.push({ path: 'work', message: 'registre ao menos uma série de trabalho' });
      if (sets.length > maxWorkSets(catalog)) e.push({ path: 'work', message: 'no máximo ' + maxWorkSets(catalog) + ' séries de trabalho' });
      card.sets.forEach(function (s, j) {
        if (setBlank(s)) return;
        var se = [];
        var built = buildSet(se, s, 'work[' + j + ']', true);
        if (s.type) {
          var issue = !techniquesEnabled(catalog) || !techniqueLabel(s) ? 'tipo de série indisponível' :
            s.type === 'dropset' && !ex.work.length ? 'o drop set precisa de uma série anterior' :
            s.type === 'failure' && built.rir !== 0 ? 'até a falha exige RIR 0' : '';
          if (issue) se.push({ path: 'work[' + j + '].type', message: issue });
          else built.type = s.type;
        }
        se.forEach(function (x) { x.message = 'série ' + (j + 1) + ', ' + x.message; e.push(x); });
        ex.work.push(built);
      });
      ['warmup', 'feeder'].forEach(function (k) {
        if (setBlank(card[k])) return;
        var se = [];
        var built = buildSet(se, card[k], k, false);
        var name = k === 'warmup' ? 'aquecimento' : 'feeder';
        se.forEach(function (x) { x.message = name + ', ' + x.message; e.push(x); });
        ex[k] = built;
      });
      var pain = numberField(e, card.pain, 'pain', 'dor', { integer: true, min: LIMITS.PAIN_MIN, max: LIMITS.PAIN_MAX });
      if (pain !== undefined) ex.pain = pain;
      var note = textField(e, card.note, 'note', 'nota', LIMITS.NOTE_MAX, false, true);
      if (note !== undefined) ex.note = note;
      e.forEach(function (x) {
        errors.push({ card: i, path: 'exercises[' + exercises.length + '].' + x.path, message: label + ': ' + x.message });
      });
      exercises.push(ex);
    });
    var complete = state.complete === true;
    if (!exercises.length && !complete) {
      errors.push({ path: 'exercises', message: 'Preencha ao menos um exercício (ou marque a sessão como concluída)' });
    }
    var maxExercises = catalog.workoutLimits ? catalog.workoutLimits.exercises : LIMITS.MAX_EXERCISES;
    if (exercises.length > maxExercises) {
      errors.push({ path: 'exercises', message: 'No máximo ' + maxExercises + ' exercícios por envio' });
    }
    var args = { date: state.date, session: state.session, complete: complete, exercises: exercises };
    return { args: errors.length ? null : args, errors: errors };
  }

  /* food model --------------------------------------------------------------------------------- */

  /**
   * One food item draft (field texts) → Sheet API item. Drafts:
   *   {kind:'food', food, qty, unit?, measure?}  {kind:'favorite', favorite, portions?}
   *   {kind:'description', description, qty?, unit?}
   */
  function buildFoodItem(item, catalog) {
    var e = [];
    var out = {};
    if (!item || ['food', 'favorite', 'description'].indexOf(item.kind) < 0) {
      return { value: null, errors: [{ path: '', message: 'item sem tipo' }] };
    }
    if (item.kind === 'food') {
      var name = typeof item.food === 'string' ? canonicalFood(item.food.trim(), catalog) : '';
      if (!name) e.push({ path: 'food', message: 'alimento: obrigatório' });
      else if (!catalog.freeFoods && catalog.foods && catalog.foods.indexOf(name) < 0) e.push({ path: 'food', message: 'alimento fora do catálogo; use "sem cálculo"' });
      else if (name.length > LIMITS.DESCRIPTION_MAX) e.push({ path: 'food', message: 'alimento: nome longo demais' });
      out.food = name;
      var qty = numberField(e, item.qty, 'qty', 'quantidade', { required: true, min: LIMITS.QTY_MIN, max: LIMITS.QTY_MAX });
      if (qty !== undefined) out.qty = qty;
      var unit = textField(e, item.unit, 'unit', 'unidade', LIMITS.UNIT_MAX, false);
      if (unit !== undefined) out.unit = unit;
      if (!blank(item.measure)) {
        if (MEASURES.indexOf(item.measure) < 0) e.push({ path: 'measure', message: 'medição: use ' + MEASURES.join(', ') });
        else out.measure = item.measure;
      }
    } else if (item.kind === 'favorite') {
      if (catalog.fav.indexOf(item.favorite) < 0) e.push({ path: 'favorite', message: 'favorita fora do catálogo' });
      out.favorite = item.favorite;
      var portions = numberField(e, item.portions, 'portions', 'porções', { min: LIMITS.PORTIONS_MIN, max: LIMITS.PORTIONS_MAX });
      if (portions !== undefined) out.portions = portions;
    } else {
      var d = textField(e, item.description, 'description', 'descrição', LIMITS.DESCRIPTION_MAX, true, true);
      if (d !== undefined) out.description = d;
      var q = numberField(e, item.qty, 'qty', 'quantidade', { min: LIMITS.QTY_MIN, max: LIMITS.QTY_MAX });
      if (q !== undefined) out.qty = q;
      var u = textField(e, item.unit, 'unit', 'unidade', LIMITS.UNIT_MAX, false);
      if (u !== undefined) out.unit = u;
    }
    return { value: e.length ? null : out, errors: e };
  }

  var MEAL_SOURCES = ['manual', 'voice', 'photo', 'barcode'];

  /** Food state {date, meal, items, source?} → food.add args. Errors carry `item` (index). */
  function buildFood(state, catalog, opts) {
    var errors = [];
    checkDate(errors, state.date, opts && opts.today);
    var meal;
    if (blank(state.meal)) errors.push({ path: 'meal', message: 'Escolha a refeição' });
    else meal = textField(errors, state.meal, 'meal', 'Refeição', LIMITS.MEAL_MAX, true, true);
    var items = [];
    var list = state.items || [];
    if (!list.length) errors.push({ path: 'items', message: 'Adicione ao menos um item' });
    if (list.length > LIMITS.MAX_FOOD_ITEMS) errors.push({ path: 'items', message: 'No máximo ' + LIMITS.MAX_FOOD_ITEMS + ' itens por refeição' });
    list.forEach(function (it, i) {
      var r = buildFoodItem(it, catalog);
      r.errors.forEach(function (x) {
        errors.push({ item: i, path: 'items[' + i + ']' + (x.path ? '.' + x.path : ''), message: 'Item ' + (i + 1) + ': ' + x.message });
      });
      if (r.value) items.push(r.value);
    });
    var args = { date: state.date, meal: meal, items: items };
    // How the plate was filled (voice/photo/barcode); typed by hand is the server default.
    if (MEAL_SOURCES.indexOf(state.source) > 0) args.source = state.source;
    return { args: errors.length ? null : args, errors: errors };
  }

  /* Pulso: decisions only, no DOM or clocks ------------------------------------------------------- */

  var PULSO_IDLE_MS = 45000;

  /** A completed work set, using the same kg/reps bounds as the form. */
  function workSetDone(s) {
    if (!s) return false;
    var kg = parseDecimal(s.kg), reps = parseDecimal(s.reps);
    return kg !== null && kg >= LIMITS.KG_MIN && kg <= LIMITS.KG_MAX &&
      Number.isInteger(reps) && reps >= LIMITS.REPS_MIN && reps <= LIMITS.REPS_MAX;
  }

  /** Only an explicit NxReps prescription supplies a set count; prose is not guessed. Accepts the
   *  sheet's Sessions.prescriptionText: "2×6–10 · RIR 0–1 · 150 s · alt.: X". */
  function plannedSets(text) {
    var m = /^\s*(\d+)\s*[x×X*]\s*\d+(?:\s*[–-]\s*\d+)?(?:\s+RIR\s+\d+(?:[.,]\d+)?)?(?:\s*·\s*RIR\s+\d+(?:[.,]\d+)?(?:\s*[–-]\s*\d+(?:[.,]\d+)?)?)?(?:\s*·\s*\d+(?:[.,]\d+)?\s*s)?(?:\s*·\s*alt\.:\s*\S[\s\S]*)?\s*$/i.exec(text || '');
    return m && Number(m[1]) > 0 ? Number(m[1]) : null;
  }

  // A drop contributes to volume but does not replace a prescribed straight set.
  function plannedRows(card) {
    var planned = plannedSets(card.p);
    return planned === null ? null : planned + card.sets.filter(function (s) { return s.type === 'dropset'; }).length;
  }

  function prescribedDone(s) { return s.type !== 'dropset' && workSetDone(s); }

  function pulsoPlan(list, rows) {
    var plan = Array.isArray(rows) ? rows.map(function (row) {
      var card = (list || []).filter(function (c) { return sameName(c.name, row.e); })[0];
      return { p: row.p, sets: card ? card.sets : [] };
    }) : (list || []).filter(function (c) { return c.fromPlan; });
    var total = 0, done = 0, known = plan.length > 0;
    plan.forEach(function (card) {
      var n = plannedSets(card.p);
      if (n === null) { known = false; return; }
      total += n;
      done += Math.min(n, card.sets.filter(prescribedDone).length);
    });
    return { known: known, total: total, done: done, remaining: total - done, complete: known && done === total };
  }

  // Drops can occur at different positions in two sessions. Match by straight-set number.
  function workReference(card, index, last, allowFallback) {
    if (!last || (card.sets[index] && card.sets[index].type === 'dropset')) return null;
    var straight = last.filter(function (s) { return s.type !== 'dropset'; });
    var position = card.sets.slice(0, index).filter(function (s) { return s.type !== 'dropset'; }).length;
    return straight[position] || (allowFallback && straight[straight.length - 1]) || null;
  }

  // Counterweight is not external load. Keep in sync with the standalone API.
  function assistedMovement(name) {
    var key = fold(name).replace(/[^a-z0-9]+/g, ' ');
    return /\b(?:assistid[ao]s?|assistencia|assisted|assistance|gravitr?on|contra ?pesos?|com ajuda)\b/.test(key);
  }

  /** Compare the same numbered work set only (no invented reference for extra sets). */
  function pulsoGain(card, index) {
    if (!card || assistedMovement(card.name) || !workSetDone(card.sets[index])) return null;
    var errors = [];
    buildSet(errors, card.sets[index], '', true);
    if (errors.length) return null;
    var ref = workReference(card, index, parseLastWork(card.l), false);
    if (!ref) return null;
    var kg = parseDecimal(card.sets[index].kg), reps = parseDecimal(card.sets[index].reps);
    var delta = kg > ref.kg ? kg - ref.kg : kg === ref.kg && reps > ref.reps ? reps - ref.reps : 0;
    if (!delta) return null;
    // Avoid binary decimal noise in subtraction (e.g. 17.6 - 17.5).
    delta = round(delta, 3); // same precision as all other displayed form numbers
    if (!delta) return null;
    var unit = kg > ref.kg ? 'kg' : 'reps';
    return { value: delta, unit: unit, line: '+' + formatBR(delta) + ' ' + unit + ' em relação à última vez' };
  }

  function pulsoTips(context) {
    var tips = [], list = context.cards || [];
    if (context.view === 'food') {
      var items = context.items || [];
      if (items.length) tips.push('Seu prato tem ' + items.length + (items.length === 1 ? ' item.' : ' itens.'));
      var described = items.concat(context.compose ? [context.compose] : []).some(function (it) {
        return it.kind === 'description' && !blank(it.description) && blank(it.qty);
      });
      if (described) tips.push('A descrição sem quantidade entra no diário sem cálculo.');
    } else {
      var index = context.cardIndex;
      if (!(Number.isInteger(index) && index >= 0 && index < list.length)) {
        index = -1;
        list.forEach(function (c, i) {
          var n = plannedSets(c.p);
          if (index < 0 && (n === null || c.sets.filter(prescribedDone).length < n)) index = i;
        });
        if (index < 0) index = 0;
      }
      var card = list[index], last = card && parseLastWork(card.l);
      if (last) tips.push(card.name + ', última vez: ' + last.map(describeSet).join(' · ') + '.');
      var plan = pulsoPlan(list, context.plan);
      if (plan.known) tips.push(plan.remaining ? 'Faltam ' + plan.remaining + (plan.remaining === 1 ? ' série planejada.' : ' séries planejadas.') : 'Todas as séries planejadas estão preenchidas.');
      if (card && card.supersetWith) tips.push('Supersérie: ' + card.name + ' e ' + card.supersetWith + '.');
      else if (card && list[index + 1]) tips.push('Depois de ' + card.name + ': ' + list[index + 1].name + '.');
    }
    return tips.length ? tips : ['Tô por aqui. Um registro de cada vez.'];
  }

  function pulsoTip(context, tap) {
    var tips = pulsoTips(context);
    var index = Number.isInteger(tap) && tap >= 0 ? tap : 0;
    return { mood: 'focused', pulse: 'nod', line: tips[index % tips.length] };
  }

  /** One reaction per action. Completion takes precedence and can include the gain. */
  function pulsoReaction(before, after, cardIndex, setIndex, options) {
    var opts = options || {};
    var full = !pulsoPlan(before, opts.plan).complete && pulsoPlan(after, opts.plan).complete;
    var gain = pulsoGain(after[cardIndex], setIndex);
    var old = before[cardIndex] && before[cardIndex].sets[setIndex];
    var now = after[cardIndex] && after[cardIndex].sets[setIndex];
    if (gain && old && workSetDone(old) &&
        !(parseDecimal(now.kg) > parseDecimal(old.kg) ||
          (parseDecimal(now.kg) === parseDecimal(old.kg) && parseDecimal(now.reps) > parseDecimal(old.reps)))) gain = null;
    if (full) return { mood: 'happy', pulse: 'full', line: 'Todas as séries planejadas preenchidas!' + (gain ? ' ' + gain.line + '.' : '') };
    if (gain) return { mood: 'happy', pulse: 'celebrate', line: gain.line + '.' };
    return opts.action === 'repeat' ? { mood: 'idle', pulse: 'nod', line: 'Última carga copiada. Ajuste o que mudou hoje.' } : null;
  }

  function pulsoSummary(context) {
    if (context.view === 'water') {
      if (context.waterDeltaL !== undefined && context.waterDeltaL !== null) {
        var dText = '+' + formatBR(round(context.waterDeltaL, 3)) + ' L';
        if (context.waterTotal !== undefined && context.waterTotal !== null) {
          return 'Água pronta para conferir: ' + dText + ' (total estimado: ' + formatLiters(context.waterTotal) + ').';
        }
        return 'Água pronta para conferir: ' + dText + ' para somar na planilha.';
      }
      return 'Água pronta para conferir: ' + formatLiters(context.waterTotal) + '.';
    }
    if (context.view === 'food') {
      var n = (context.items || []).length;
      return n ? n + (n === 1 ? ' item nesta refeição.' : ' itens nesta refeição.') : 'Refeição pronta para conferir.';
    }
    var count = 0, best = null, name = '';
    (context.cards || []).forEach(function (card) {
      card.sets.forEach(function (s, i) {
        if (workSetDone(s)) count++;
        var gain = pulsoGain(card, i);
        if (gain && (!best || (gain.unit === 'kg' && best.unit !== 'kg') || (gain.unit === best.unit && gain.value > best.value))) {
          best = gain; name = card.name;
        }
      });
    });
    var line = count ? count + (count === 1 ? ' série neste treino.' : ' séries neste treino.') : 'Sessão pronta para conferir.';
    return line + (best ? ' ' + name + ': ' + best.line + '.' : '');
  }

  function pulsoError(errors) {
    if (!errors || !errors.length) return null;
    var e = errors[0];
    return { mood: 'alert', pulse: 'no', line: e.message + (errors.length > 1 ? ' (e mais ' + (errors.length - 1) + (errors.length === 2 ? ' ajuste)' : ' ajustes)') : ''),
      card: e.card, item: e.item, path: e.path };
  }

  function pulsoDozing(elapsed, busy) { return !busy && elapsed >= PULSO_IDLE_MS; }

  /* payload ------------------------------------------------------------------------------------ */

  var SUBMISSION_ID_RE = /^[0-9a-f]{32}$/;

  /**
   * A draft's submission id: 128 random bits as 32 lowercase hex characters. It stays with the
   * draft and with its "last sent" entry, so a restored resend reaches the sheet under the same
   * request id (the bot builds it from chat + this id + the args) and cannot be written twice.
   */
  function newSubmissionId(randomBytes) {
    var bytes = new Uint8Array(16);
    var c = typeof crypto !== 'undefined' ? crypto : null;
    if (randomBytes) randomBytes(bytes);
    else if (c && c.getRandomValues) c.getRandomValues(bytes);
    else for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    var out = '';
    for (var j = 0; j < 16; j++) out += (bytes[j] < 16 ? '0' : '') + bytes[j].toString(16);
    return out;
  }
  function isSubmissionId(id) { return typeof id === 'string' && SUBMISSION_ID_RE.test(id); }

  function payloadLimit(t, catalog) {
    return t === 'workout' && catalog && catalog.workoutLimits ? catalog.workoutLimits.bytes : LIMITS.PAYLOAD_BYTES;
  }

  function serializePayload(t, args, id, catalog) {
    var json = JSON.stringify({ v: 1, t: t, id: id, args: args });
    var bytes = utf8Bytes(json);
    return { json: json, bytes: bytes, ok: bytes <= payloadLimit(t, catalog) };
  }

  /* drafts and the "last sent" history ---------------------------------------------------- */

  var DRAFT_PREFIX = 'shape-miniapp:v2:';
  var SENT_MAX = 5;

  function validWorkoutCards(cards) {
    return Array.isArray(cards) && cards.every(function (card) {
      return card && typeof card.name === 'string' && Array.isArray(card.sets) &&
        card.sets.every(function (set) { return set && typeof set === 'object' && !Array.isArray(set); });
    });
  }

  function workoutFormEmpty(form) {
    return !form || (!form.complete && (form.cards || []).every(function (card) {
      return cardIsEmpty(card) && !card.supersetWith && !card.sets.some(techniqueLabel);
    }));
  }
  function foodFormEmpty(form) {
    return !form || (!(form.items && form.items.length) && !form.meal);
  }

  /** Newest first, at most `max` entries. */
  function pushSent(list, entry, max) {
    return [entry].concat(Array.isArray(list) ? list : []).slice(0, max || SENT_MAX);
  }

  // Persist only buildFood fields. Recheck the entire plate against the current catalog on read.
  function lastMealRecord(args, catalog) {
    if (!args || !isDateKey(args.date) || !str(args.meal) || args.meal.length > LIMITS.MEAL_MAX ||
        formulaProblem(args.meal) || !Array.isArray(args.items) || !args.items.length ||
        args.items.length > LIMITS.MAX_FOOD_ITEMS) return null;
    if (catalog && (!Array.isArray(catalog.meals) || catalog.meals.indexOf(args.meal) < 0)) return null;
    var items = [];
    for (var i = 0; i < args.items.length; i++) {
      var it = args.items[i];
      if (!it || typeof it !== 'object' || Array.isArray(it)) return null;
      var kinds = ['food', 'favorite', 'description'].filter(function (k) { return it[k] !== undefined; });
      var kind = kinds[0];
      if (kinds.length !== 1 || !str(it[kind])) return null;
      if (it.qty !== undefined && (kind === 'favorite' || !Number.isFinite(it.qty))) return null;
      if (it.portions !== undefined && (kind !== 'favorite' || !Number.isFinite(it.portions))) return null;
      if (it.unit !== undefined && (kind === 'favorite' || !str(it.unit))) return null;
      if (it.measure !== undefined && (kind !== 'food' || MEASURES.indexOf(it.measure) < 0)) return null;
      if (catalog && kind === 'favorite' && !Array.isArray(catalog.fav)) return null;
      if (catalog && it.unit && (!Array.isArray(catalog.units) || catalog.units.indexOf(it.unit) < 0)) return null;
      if (catalog && kind === 'food') {
        if (catalog.freeFoods !== undefined && typeof catalog.freeFoods !== 'boolean') return null;
        if (!Array.isArray(catalog.foods) && !(catalog.foods == null && catalog.freeFoods === true)) return null;
      }
      // At save time the caller already checked membership. Reuse the form's limits and whitelist.
      var item = buildFoodItem(Object.assign(Object.create(null), it, { kind: kind }), catalog || { fav: [it.favorite] }).value;
      if (!item) return null;
      if (catalog) {
        item.kind = kind;
        if (item.qty !== undefined) item.qty = formatBR(item.qty);
        if (kind === 'favorite') item.portions = formatBR(item.portions === undefined ? 1 : item.portions);
      }
      items.push(item);
    }
    return { date: args.date, meal: args.meal, items: items };
  }

  /**
   * Drafts kept per form, so sending one never wipes another:
   *   workout: one key per (date, session); food: one key; sent: the last 5 payloads sent.
   * `storage` is localStorage-like (getItem/setItem/removeItem/key/length) or null; every access
   * is guarded because private windows and some WebViews throw on storage.
   */
  function draftStore(storage, client) {
    var c = encodeURIComponent(client || '');
    var wPrefix = DRAFT_PREFIX + 'w:' + c + ':';
    var fKey = DRAFT_PREFIX + 'f:' + c;
    var lastMealKey = DRAFT_PREFIX + 'last-meal:' + c;
    var sKey = DRAFT_PREFIX + 'sent:' + c;
    var wKey = function (date, session) { return wPrefix + date + ':' + encodeURIComponent(session); };
    function get(k) { try { return storage ? JSON.parse(storage.getItem(k) || 'null') : null; } catch (e) { return null; } }
    function set(k, v) { try { if (storage) storage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
    function del(k) { try { if (storage) storage.removeItem(k); return true; } catch (e) { return false; } }
    function keys() {
      var out = [];
      try { for (var i = 0; storage && i < storage.length; i++) out.push(storage.key(i)); } catch (e) { /* ignore */ }
      return out;
    }
    function fresh(date, today) { return date === today || date === addDays(today, -1); }

    return {
      workoutKey: wKey,
      foodKey: fKey,
      sentKey: sKey,
      /** form = {date, session, complete, cards}; an empty form removes its key. */
      saveWorkout: function (form) {
        if (workoutFormEmpty(form)) {
          var key = wKey(form.date, form.session);
          var saved = get(key);
          // An untouched empty form must not erase a draft skipped during recovery.
          return !saved || (validWorkoutCards(saved.cards) && del(key));
        }
        return set(wKey(form.date, form.session), { v: 1, savedAt: form.savedAt || Date.now(), id: form.id, date: form.date, session: form.session, complete: !!form.complete, cards: form.cards });
      },
      /** Drafts still on an offered date (today or yesterday); stale ones are deleted. */
      loadWorkouts: function (today) {
        var out = [];
        keys().filter(function (k) { return k && k.indexOf(wPrefix) === 0; }).forEach(function (k) {
          var d = get(k);
          if (d && d.v === 1 && isDateKey(d.date) && fresh(d.date, today) && Array.isArray(d.cards)) out.push(d);
          else del(k);
        });
        return out;
      },
      clearWorkout: function (date, session) { del(wKey(date, session)); },
      saveFood: function (form) {
        if (foodFormEmpty(form)) return del(fKey);
        return set(fKey, { v: 1, savedAt: Date.now(), id: form.id, date: form.date, meal: form.meal || '', items: form.items || [] });
      },
      loadFood: function (today) {
        var d = get(fKey);
        if (d && d.v === 1 && isDateKey(d.date) && fresh(d.date, today) && Array.isArray(d.items)) return d;
        if (d) del(fKey);
        return null;
      },
      clearFood: function () { del(fKey); },
      saveLastMeal: function (args) {
        if (!storage || !str(client)) return false;
        var record = lastMealRecord(args);
        if (!record) return false;
        if (set(lastMealKey, record)) return true;
        // A failed replacement must not offer an older plate as the latest one.
        del(lastMealKey);
        return false;
      },
      clearLastMeal: function () { del(lastMealKey); },
      loadLastMeal: function (today, catalog) {
        if (!str(client) || !isDateKey(today) || !catalog) return null;
        var record = get(lastMealKey);
        if (!record) return null;
        if (!fresh(record.date, today)) { del(lastMealKey); return null; }
        return lastMealRecord(record, catalog);
      },
      /** entry = {t, label, json, form}; stamped with `at`. Returns the new list (newest first). */
      recordSent: function (entry, now) {
        var list = pushSent(get(sKey), Object.assign({ at: now || Date.now() }, entry), SENT_MAX);
        set(sKey, list);
        return list;
      },
      /** t: one type, a list of types, or nothing for all. */
      sent: function (t) {
        var list = get(sKey);
        var want = t ? [].concat(t) : null;
        return (Array.isArray(list) ? list : []).filter(function (e) { return e && (!want || want.indexOf(e.t) >= 0); });
      },
    };
  }

  /** A saved draft is reused only while its date is still offered (today or yesterday). */
  function draftUsable(draft, today) {
    if (!draft || draft.v !== 1) return false;
    var allowed = [today, addDays(today, -1)];
    var dates = [];
    if (draft.workout && draft.workout.date) dates.push(draft.workout.date);
    if (draft.food && draft.food.date) dates.push(draft.food.date);
    return dates.length > 0 && dates.every(function (d) { return allowed.indexOf(d) >= 0; });
  }

  /* voice core (pure, C6a: docs/specs/2026-11-14-voice-input-design.md §7, §4.2, §9.2) -------- */

  var VOICE_SESSION_KEY = 'shape-miniapp:voice-session:v1';
  var VOICE_CONSENT_KEY = 'shape-miniapp:voice-consent:v1';
  var VOICE_MIMES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'];
  var VOICE_LIMITS = {
    MAX_SECONDS: 90,
    MIN_MS: 700,
    UPLOAD_TIMEOUT_MS: 45000,
    RETRY_WINDOW_MS: 120000,
    SESSION_REFRESH_MARGIN_S: 300,
    TEXT_MAX: 2000,
    AUDIO_BPS: 32000,
  };
  var VOICE_ORIGIN_RE = /^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/;
  var VOICE_CODE_RE = /^c1\.[A-Za-z0-9_-]{20,200}\.[A-Za-z0-9_-]{43}$/;
  // Every ASCII control char except \n (0x0A), plus DEL (0x7F).
  var VOICE_CONTROL_RE = /[\u0000-\u0009\u000b-\u001f\u007f]/;

  function isValidVoiceOrigin(vu) {
    return typeof vu === 'string' && VOICE_ORIGIN_RE.test(vu);
  }

  function isValidVoiceCode(vc) {
    return typeof vc === 'string' && VOICE_CODE_RE.test(vc);
  }

  function isValidVoiceExp(vx) {
    return typeof vx === 'number' && Number.isInteger(vx) && vx > 0;
  }

  /** Read the opaque `r` field from a `c1.<payload>.<sig>` link code without verifying the MAC. */
  function codeRef(vc) {
    if (typeof vc !== 'string') return null;
    var parts = vc.split('.');
    if (parts.length !== 3 || parts[0] !== 'c1') return null;
    if (!/^[A-Za-z0-9_-]+$/.test(parts[1]) || !/^[A-Za-z0-9_-]+$/.test(parts[2])) return null;
    try {
      var payload = JSON.parse(utf8Decode(base64UrlToBytes(parts[1])));
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
      return typeof payload.r === 'string' && payload.r.length > 0 ? payload.r : null;
    } catch (e) {
      return null;
    }
  }

  function isValidStoredSession(stored) {
    return !!(stored && typeof stored === 'object' && !Array.isArray(stored) &&
      isValidVoiceOrigin(stored.vu) &&
      typeof stored.ref === 'string' && stored.ref.length > 0 &&
      typeof stored.session === 'string' && stored.session.length > 0 &&
      typeof stored.expires_at === 'number' && Number.isFinite(stored.expires_at));
  }

  /**
   * §7.2 start-up session decision. Returns one of:
   *   { action: 'use', session, deleteStored: false, currentRef }
   *   { action: 'exchange', kind: 'tg_link'|'tg_init_data', credential, deleteStored, currentRef }
   *   { action: 'disabled', reason, message, deleteStored, currentRef }
   */
  function pickSession(stored, launch, now) {
    var hasStored = stored !== null && stored !== undefined;
    var vu = launch && isValidVoiceOrigin(launch.vu) ? launch.vu : '';
    if (!vu) {
      return { action: 'disabled', reason: 'unavailable', message: '', deleteStored: false, currentRef: null };
    }
    var nowSec = launch && launch.now !== undefined ? launch.now : (now !== undefined ? now : Math.floor(Date.now() / 1000));
    var initData = launch && typeof launch.initData === 'string' ? launch.initData : '';
    var hasInitData = initData.length > 0;
    var currentRef = hasInitData ? null : codeRef(launch && launch.vc);

    if (hasStored && !hasInitData && isValidStoredSession(stored) &&
        stored.vu === vu && stored.ref === currentRef &&
        (stored.expires_at - nowSec) > VOICE_LIMITS.SESSION_REFRESH_MARGIN_S) {
      return { action: 'use', session: stored, deleteStored: false, currentRef: currentRef };
    }

    if (hasInitData) {
      return { action: 'exchange', kind: 'tg_init_data', credential: initData, deleteStored: hasStored, currentRef: null };
    }

    if (currentRef && isValidVoiceCode(launch && launch.vc) && isValidVoiceExp(launch && launch.vx) && launch.vx > nowSec) {
      return { action: 'exchange', kind: 'tg_link', credential: launch.vc, deleteStored: hasStored, currentRef: currentRef };
    }

    var reason = currentRef ? 'auth_expired' : 'unauthenticated';
    return { action: 'disabled', reason: reason, message: voiceError(reason).message, deleteStored: hasStored, currentRef: currentRef };
  }

  /** §7.2 item 5: validate exchange JSON and enforce `ref === currentRef` on keyboard launches. */
  function acceptExchange(response, currentRef, vu) {
    var renewMsg = 'Envie /app para renovar a voz.';
    if (!response || typeof response !== 'object' || Array.isArray(response)) {
      return { ok: false, reason: 'invalid_response', message: renewMsg };
    }
    if (response.v !== undefined && response.v !== 1) {
      return { ok: false, reason: 'invalid_response', message: renewMsg };
    }
    if (typeof response.session !== 'string' || !response.session ||
        typeof response.ref !== 'string' || !response.ref ||
        typeof response.expires_at !== 'number' || !Number.isInteger(response.expires_at) || response.expires_at <= 0) {
      return { ok: false, reason: 'invalid_response', message: renewMsg };
    }
    if (response.scopes !== undefined && (!Array.isArray(response.scopes) || response.scopes.indexOf('voice') < 0)) {
      return { ok: false, reason: 'invalid_response', message: renewMsg };
    }
    if (currentRef !== null && currentRef !== undefined && response.ref !== currentRef) {
      return { ok: false, reason: 'ref_mismatch', message: renewMsg };
    }
    return {
      ok: true,
      session: {
        vu: typeof vu === 'string' ? vu : '',
        ref: response.ref,
        session: response.session,
        expires_at: response.expires_at,
      },
    };
  }

  /** §7.3 item 2: first supported MIME in VOICE_MIMES order, or null. */
  function pickVoiceMime(isTypeSupported) {
    var fn = typeof isTypeSupported === 'function' ? isTypeSupported
      : (isTypeSupported && typeof isTypeSupported.isTypeSupported === 'function'
        ? function (m) { return isTypeSupported.isTypeSupported(m); }
        : null);
    if (!fn) return null;
    for (var i = 0; i < VOICE_MIMES.length; i++) {
      try {
        if (fn(VOICE_MIMES[i])) return VOICE_MIMES[i];
      } catch (e) {
        /* ignore broken WebView */
      }
    }
    return null;
  }

  /** §7.3 mic button visibility and Plan B fallback decision. */
  function voiceAvailable(opts) {
    var o = opts || {};
    var hasVu = isValidVoiceOrigin(o.vu);
    var preview = !!o.preview;
    if (!hasVu && !preview) {
      return { showButton: false, canRecord: false, disabled: false, planB: false, reason: 'no_voice', message: '', mime: null };
    }
    var mime = o.mime !== undefined ? o.mime : pickVoiceMime(o.isTypeSupported);
    if (!o.hasGetUserMedia || !o.hasMediaRecorder || !mime) {
      return {
        showButton: true,
        canRecord: false,
        disabled: false,
        planB: true,
        reason: 'unsupported_device',
        message: voiceError('no_supported_format').message,
        mime: null,
      };
    }
    if (!preview && !o.hasSession && !o.canExchange) {
      return {
        showButton: true,
        canRecord: false,
        disabled: true,
        planB: true,
        reason: o.reason || 'auth_expired',
        message: o.message || voiceError('auth_expired').message,
        mime: mime,
      };
    }
    return { showButton: true, canRecord: true, disabled: false, planB: false, reason: '', message: '', mime: mime };
  }

  var VOICE_ACTION_LABELS = {
    retry: 'Tentar de novo',
    retry_permission: 'Tentar de novo',
    plan_b: 'Gravar no chat',
    rerecord: 'Regravar',
  };

  function makeVoiceError(code, message, actions, canRetry, clearSession) {
    return {
      code: code,
      message: message,
      actions: actions,
      buttons: actions.map(function (id) { return { id: id, label: VOICE_ACTION_LABELS[id] || id }; }),
      canRetry: !!canRetry,
      clearSession: !!clearSession,
    };
  }

  /** §7.5 (and §7.4 too_short) error mapping. */
  function voiceError(err) {
    var inner = err && typeof err === 'object' && err.error && typeof err.error === 'object' ? err.error : err;
    var code = '';
    var serverMsg = '';
    if (typeof inner === 'string') {
      code = inner;
    } else if (inner && typeof inner === 'object') {
      code = typeof inner.code === 'string' ? inner.code
        : typeof inner.name === 'string' ? inner.name : '';
      if (typeof inner.message === 'string') serverMsg = inner.message.trim();
    }

    if (code === 'NotAllowedError' || code === 'SecurityError' || code === 'permission_denied') {
      return makeVoiceError(code, 'Sem permissão para o microfone.', ['retry_permission', 'plan_b'], false, false);
    }
    if (code === 'NotFoundError' || code === 'no_supported_format' || code === 'api_missing' || code === 'unsupported_device') {
      return makeVoiceError(code, 'Este aparelho não grava aqui.', ['plan_b'], false, false);
    }
    if (code === 'network_error' || code === 'network' || code === 'TypeError' ||
        code === 'timeout' || code === 'transcription_failed' || code === 'rate_limited') {
      return makeVoiceError(code, 'Não consegui entender agora.', ['retry', 'plan_b'], true, false);
    }
    if (code === 'auth_expired' || code === 'unauthenticated' || code === 'credential_used') {
      return makeVoiceError(code, 'Envie /app para renovar a voz.', ['plan_b'], false, code !== 'credential_used');
    }
    if (code === 'no_speech') {
      return makeVoiceError(code, 'Não ouvi nada. Fale mais perto do microfone.', ['rerecord'], false, false);
    }
    if (code === 'too_long' || code === 'too_large') {
      return makeVoiceError(code, 'Passou de 1min30. Grave um trecho mais curto.', ['rerecord'], false, false);
    }
    if (code === 'too_short') {
      return makeVoiceError(code, 'Muito curto. Segure e fale.', ['rerecord'], false, false);
    }
    if (code === 'unsupported_format') {
      return makeVoiceError(code, 'Este formato não funciona aqui.', ['plan_b'], false, false);
    }
    if (code === 'budget_exhausted' || code === 'forbidden' || code === 'disabled' || code === 'internal') {
      var defaults = {
        budget_exhausted: 'Limite diário de voz atingido.',
        forbidden: 'Acesso à voz não permitido.',
        disabled: 'Serviço de voz indisponível.',
        internal: 'Erro interno no serviço de voz.',
      };
      return makeVoiceError(code, serverMsg || defaults[code], ['plan_b'], false, false);
    }
    if (code === 'NotReadableError' || code === 'AbortError' || code === 'recorder_error') {
      return makeVoiceError(code, 'Não consegui usar o microfone agora.', ['rerecord', 'plan_b'], false, false);
    }
    return makeVoiceError(code || 'unknown', 'Não consegui entender agora.', ['rerecord', 'plan_b'], false, false);
  }

  function initialVoiceState() {
    return {
      status: 'idle',
      generation: 0,
      mascot: null,
      text: '',
      textError: '',
      error: null,
      idempotencyKey: null,
      failedAt: null,
      effects: [],
      changed: false,
    };
  }

  function nextVoiceState(state, patch, effects) {
    return Object.assign({}, state, patch, { effects: effects || [], changed: true });
  }

  function keepVoiceState(state, effects) {
    return Object.assign({}, state, { effects: effects || [], changed: false });
  }

  function isValidVoiceClock(now) {
    return typeof now === 'number' && Number.isFinite(now);
  }

  function disableVoiceRetry(err) {
    if (!err || !err.canRetry) return err;
    return Object.assign({}, err, {
      canRetry: false,
      actions: err.actions.filter(function (a) { return a !== 'retry'; }),
      buttons: err.buttons.filter(function (b) { return b.id !== 'retry'; }),
    });
  }

  function expireVoiceRetry(state) {
    return nextVoiceState(state, {
      error: disableVoiceRetry(state.error),
      idempotencyKey: null,
      failedAt: null,
    }, [{ type: 'drop_blob' }]);
  }

  /** §7.4 state machine with generation guard for async permission & upload results. */
  function voiceReducer(state, event) {
    var s = state || initialVoiceState();
    var ev = event || {};
    var type = typeof ev.type === 'string' ? ev.type : '';
    var st = s.status;

    if (type === 'PERMISSION_GRANTED' && !(st === 'asking_permission' && ev.generation === s.generation)) {
      return keepVoiceState(s, [{ type: 'stop_tracks' }]);
    }

    if (st === 'idle') {
      if (type === 'START') {
        if (!ev.consented) {
          return nextVoiceState(s, { status: 'consent', mascot: null, text: '', textError: '', error: null }, []);
        }
        var gen0 = s.generation + 1;
        return nextVoiceState(s, {
          status: 'asking_permission', generation: gen0, mascot: 'listening',
          text: '', textError: '', error: null, idempotencyKey: null, failedAt: null,
        }, [{ type: 'request_mic', generation: gen0 }]);
      }
      return keepVoiceState(s, []);
    }

    if (st === 'consent') {
      if (type === 'CONSENT_ACCEPT') {
        var gen1 = s.generation + 1;
        return nextVoiceState(s, {
          status: 'asking_permission', generation: gen1, mascot: 'listening',
          text: '', textError: '', error: null, idempotencyKey: null, failedAt: null,
        }, [{ type: 'save_consent' }, { type: 'request_mic', generation: gen1 }]);
      }
      if (type === 'CONSENT_DECLINE' || type === 'CANCEL' || type === 'HIDE' || type === 'COLLAPSE') {
        return nextVoiceState(s, { status: 'idle', mascot: null }, []);
      }
      return keepVoiceState(s, []);
    }

    if (st === 'asking_permission') {
      if (type === 'PERMISSION_GRANTED') {
        return nextVoiceState(s, { status: 'listening', mascot: 'listening' }, [{ type: 'start_recorder', generation: s.generation }]);
      }
      if (type === 'PERMISSION_DENIED') {
        if (ev.generation !== undefined && ev.generation !== s.generation) {
          return keepVoiceState(s, []);
        }
        return nextVoiceState(s, {
          status: 'error', mascot: 'alert', error: voiceError(ev.error), idempotencyKey: null, failedAt: null,
        }, [{ type: 'stop_tracks' }]);
      }
      if (type === 'CANCEL' || type === 'HIDE' || type === 'COLLAPSE') {
        return nextVoiceState(s, {
          status: 'idle', generation: s.generation + 1, mascot: null, idempotencyKey: null, failedAt: null,
        }, [{ type: 'stop_tracks' }, { type: 'drop_blob' }]);
      }
      return keepVoiceState(s, []);
    }

    if (st === 'listening') {
      if (type === 'STOP' || type === 'AUTO_STOP') {
        if (!(typeof ev.durationMs === 'number' && ev.durationMs >= VOICE_LIMITS.MIN_MS)) {
          return nextVoiceState(s, {
            status: 'error', mascot: 'alert', error: voiceError('too_short'), idempotencyKey: null, failedAt: null,
          }, [{ type: 'stop_recorder' }, { type: 'stop_tracks' }, { type: 'drop_blob' }]);
        }
        var key = ev.idempotencyKey || s.idempotencyKey || newSubmissionId();
        return nextVoiceState(s, {
          status: 'sending', mascot: 'thinking', idempotencyKey: key, failedAt: null, error: null,
        }, [{ type: 'stop_recorder' }, { type: 'stop_tracks' }, { type: 'upload', generation: s.generation, idempotencyKey: key }]);
      }
      if (type === 'RECORDER_ERROR') {
        return nextVoiceState(s, {
          status: 'error', mascot: 'alert', error: voiceError(ev.error || 'recorder_error'), idempotencyKey: null, failedAt: null,
        }, [{ type: 'stop_recorder' }, { type: 'stop_tracks' }, { type: 'drop_blob' }]);
      }
      if (type === 'CANCEL' || type === 'HIDE' || type === 'COLLAPSE') {
        return nextVoiceState(s, {
          status: 'idle', generation: s.generation + 1, mascot: null, idempotencyKey: null, failedAt: null,
        }, [{ type: 'stop_recorder' }, { type: 'stop_tracks' }, { type: 'drop_blob' }]);
      }
      return keepVoiceState(s, []);
    }

    if (st === 'sending') {
      if (type === 'TRANSCRIBE_OK') {
        if (ev.generation !== undefined && ev.generation !== s.generation) {
          return keepVoiceState(s, []);
        }
        return nextVoiceState(s, {
          status: 'transcribed', mascot: null, text: typeof ev.text === 'string' ? ev.text : '',
          textError: '', error: null, idempotencyKey: null, failedAt: null,
        }, [{ type: 'drop_blob' }]);
      }
      if (type === 'TRANSCRIBE_ERROR') {
        if (ev.generation !== undefined && ev.generation !== s.generation) {
          return keepVoiceState(s, []);
        }
        var mapped = voiceError(ev.error);
        var hasNow = isValidVoiceClock(ev.now);
        var windowExpired = !hasNow || (s.failedAt !== null && (ev.now < s.failedAt || (ev.now - s.failedAt) > VOICE_LIMITS.RETRY_WINDOW_MS));
        var canRetryNow = mapped.canRetry && !windowExpired;
        if (mapped.canRetry && windowExpired) {
          mapped = disableVoiceRetry(mapped);
        }
        var failedAt = canRetryNow ? (s.failedAt !== null ? s.failedAt : ev.now) : null;
        var effects = [];
        if (mapped.clearSession) effects.push({ type: 'delete_session' });
        if (!canRetryNow) effects.push({ type: 'drop_blob' });
        return nextVoiceState(s, {
          status: 'error',
          mascot: 'alert',
          error: mapped,
          idempotencyKey: canRetryNow ? s.idempotencyKey : null,
          failedAt: failedAt,
        }, effects);
      }
      if (type === 'CANCEL' || type === 'HIDE' || type === 'COLLAPSE') {
        return nextVoiceState(s, {
          status: 'idle', generation: s.generation + 1, mascot: null, idempotencyKey: null, failedAt: null,
        }, [{ type: 'abort_fetch' }, { type: 'drop_blob' }]);
      }
      return keepVoiceState(s, []);
    }

    if (st === 'transcribed') {
      if (type === 'EDIT_TEXT') {
        return nextVoiceState(s, { text: typeof ev.text === 'string' ? ev.text : '', textError: '' }, []);
      }
      if (type === 'SEND') {
        var textToSend = ev.text !== undefined ? ev.text : s.text;
        var built = textPayload(textToSend, ev.submissionId);
        if (!built.ok) {
          return nextVoiceState(s, { textError: built.error }, []);
        }
        return nextVoiceState(s, {
          status: 'idle', mascot: null, text: '', textError: '',
        }, [{ type: 'send_data', json: built.json, payload: built.payload }]);
      }
      if (type === 'RERECORD') {
        var gen2 = s.generation + 1;
        return nextVoiceState(s, {
          status: 'asking_permission', generation: gen2, mascot: 'listening',
          text: '', textError: '', error: null, idempotencyKey: null, failedAt: null,
        }, [{ type: 'drop_blob' }, { type: 'request_mic', generation: gen2 }]);
      }
      if (type === 'CANCEL') {
        return nextVoiceState(s, { status: 'idle', mascot: null, text: '', textError: '' }, []);
      }
      return keepVoiceState(s, []);
    }

    if (st === 'error') {
      if (type === 'RETRY') {
        if (!s.error || !s.error.canRetry || !isValidVoiceClock(s.failedAt)) {
          return keepVoiceState(s, []);
        }
        if (!isValidVoiceClock(ev.now) || ev.now < s.failedAt || (ev.now - s.failedAt) > VOICE_LIMITS.RETRY_WINDOW_MS) {
          return expireVoiceRetry(s);
        }
        return nextVoiceState(s, {
          status: 'sending', mascot: 'thinking',
        }, [{ type: 'upload', generation: s.generation, idempotencyKey: s.idempotencyKey }]);
      }
      if (type === 'RETRY_EXPIRED') {
        if (s.error && s.error.canRetry) {
          return expireVoiceRetry(s);
        }
        return keepVoiceState(s, []);
      }
      if (type === 'RERECORD' || type === 'RETRY_PERMISSION') {
        var gen3 = s.generation + 1;
        return nextVoiceState(s, {
          status: 'asking_permission', generation: gen3, mascot: 'listening',
          error: null, idempotencyKey: null, failedAt: null,
        }, [{ type: 'drop_blob' }, { type: 'request_mic', generation: gen3 }]);
      }
      if (type === 'PLAN_B') {
        return nextVoiceState(s, {
          status: 'idle', mascot: null, error: null, idempotencyKey: null, failedAt: null,
        }, [{ type: 'drop_blob' }, { type: 'open_plan_b' }]);
      }
      if (type === 'CANCEL' || type === 'CLOSE' || type === 'HIDE' || type === 'COLLAPSE') {
        return nextVoiceState(s, {
          status: 'idle', generation: s.generation + 1, mascot: null, error: null, idempotencyKey: null, failedAt: null,
        }, [{ type: 'drop_blob' }]);
      }
      return keepVoiceState(s, []);
    }

    return keepVoiceState(s, []);
  }

  /**
   * §7.4 Blob retention rule: returns true ONLY while the Blob can still be sent or retried.
   * Drops on: 200, Cancelar, Regravar, leaving error by any path other than retry,
   * past 120 s after failure, and page hide / collapse.
   */
  function keepBlob(event, state, now) {
    var type = typeof event === 'string' ? event.toUpperCase()
      : (event && typeof event.type === 'string' ? event.type.toUpperCase() : 'TICK');
    var st = typeof state === 'string' ? state : (state && state.status ? state.status : 'idle');

    if (type === 'TRANSCRIBE_OK' || type === '200' ||
        type === 'CANCEL' || type === 'RERECORD' || type === 'RETRY_PERMISSION' ||
        type === 'PLAN_B' || type === 'CLOSE' || type === 'SEND' ||
        type === 'HIDE' || type === 'PAGE_HIDE' || type === 'PAGEHIDE' ||
        type === 'COLLAPSE' || type === 'RESET' || type === 'LEAVE_ERROR' ||
        type === 'RETRY_EXPIRED') {
      return false;
    }

    if (type === 'STOP' || type === 'AUTO_STOP') {
      return !!(event && typeof event.durationMs === 'number' && event.durationMs >= VOICE_LIMITS.MIN_MS);
    }

    if (type === 'TRANSCRIBE_ERROR') {
      var mapped = voiceError(event && event.error);
      if (!mapped.canRetry) return false;
      if (!isValidVoiceClock(now)) return false;
      if (state && state.failedAt !== null && state.failedAt !== undefined) {
        return isValidVoiceClock(state.failedAt) &&
          now >= state.failedAt && (now - state.failedAt) <= VOICE_LIMITS.RETRY_WINDOW_MS;
      }
      return true;
    }

    if (type === 'RETRY') {
      return !!(st === 'error' && state && state.error && state.error.canRetry &&
        state.failedAt !== null && state.failedAt !== undefined &&
        typeof now === 'number' && Number.isFinite(now) &&
        now >= state.failedAt && (now - state.failedAt) <= VOICE_LIMITS.RETRY_WINDOW_MS);
    }

    if (type === 'TICK' || type === 'CHECK') {
      if (st === 'sending') return true;
      if (st === 'error') {
        return !!(state && state.error && state.error.canRetry &&
          state.failedAt !== null && state.failedAt !== undefined &&
          typeof now === 'number' && Number.isFinite(now) &&
          now >= state.failedAt && (now - state.failedAt) <= VOICE_LIMITS.RETRY_WINDOW_MS);
      }
      return false;
    }

    return false;
  }

  /** §4.2 confirmed text payload (`t: "text"`, `src: "voice"`), with trim, char and 4096-byte checks. */
  function textPayload(text, id, src) {
    var source = src === undefined ? 'voice' : src;
    if (source !== 'voice') {
      return { ok: false, payload: null, json: '', bytes: 0, error: 'Origem de texto inválida.' };
    }
    var subId = id === undefined ? newSubmissionId() : id;
    if (!isSubmissionId(subId)) {
      return { ok: false, payload: null, json: '', bytes: 0, error: 'Identificador de envio inválido.' };
    }
    var raw = typeof text === 'string' ? text : '';
    if (VOICE_CONTROL_RE.test(raw)) {
      return { ok: false, payload: null, json: '', bytes: 0, error: 'O texto contém caracteres de controle inválidos.' };
    }
    var trimmed = raw.trim();
    if (!trimmed) {
      return { ok: false, payload: null, json: '', bytes: 0, error: 'Digite ou grave o texto antes de enviar.' };
    }
    if (Array.from(trimmed).length > VOICE_LIMITS.TEXT_MAX) {
      return { ok: false, payload: null, json: '', bytes: 0, error: 'Texto longo demais; encurte para no máximo ' + VOICE_LIMITS.TEXT_MAX + ' caracteres.' };
    }
    var payload = { v: 1, t: 'text', id: subId, src: source, text: trimmed };
    var json = JSON.stringify(payload);
    var bytes = utf8Bytes(json);
    if (bytes > LIMITS.PAYLOAD_BYTES) {
      return { ok: false, payload: payload, json: json, bytes: bytes, error: 'Texto longo demais para o Telegram; encurte um pouco.' };
    }
    return { ok: true, payload: payload, json: json, bytes: bytes, error: null };
  }

  /* rest timer --------------------------------------------------------------------------------- */

  var REST_PRESETS = [60, 90, 120];
  var REST_LIMITS = { MIN: 15, MAX: 600, DEFAULT: 90, STEP: 15 };
  var REST_RX = /(?:^|[\s·,;(/])(\d+(?:[.,]\d+)?)(?:\s*(?:[–-]|a\s)\s*\d+(?:[.,]\d+)?)?\s*(segundos?|seg\.?|s|minutos?|min\.?)(?=$|[\s·,;)/!?.])/i;

  /** Extract rest interval in seconds from a sheet prescription string, or null. */
  function parseRestSeconds(prescription) {
    if (typeof prescription !== 'string' || !prescription.trim()) return null;
    var m = REST_RX.exec(prescription);
    if (!m) return null;
    var num = Number(m[1].replace(',', '.'));
    if (!Number.isFinite(num) || num <= 0) return null;
    var sec = m[2].charAt(0).toLowerCase() === 'm' ? Math.round(num * 60) : Math.round(num);
    return sec >= REST_LIMITS.MIN && sec <= REST_LIMITS.MAX ? sec : null;
  }

  /** Ordered rest presets for an exercise card plus the prescribed/default suggestion. */
  function restPresetsFor(prescription) {
    var prescribed = parseRestSeconds(prescription);
    var presets = REST_PRESETS.slice();
    if (prescribed !== null && presets.indexOf(prescribed) < 0) {
      presets.push(prescribed);
      presets.sort(function (a, b) { return a - b; });
    }
    return {
      prescribed: prescribed,
      suggested: prescribed !== null ? prescribed : REST_LIMITS.DEFAULT,
      presets: presets,
    };
  }

  /** Format remaining seconds as "m:ss". */
  function formatRestClock(seconds) {
    var total = Math.max(0, Math.ceil(Number(seconds) || 0));
    var m = Math.floor(total / 60);
    var s = total % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  /** Format preset button label in seconds ("90s"). */
  function formatRestChip(seconds) {
    var total = Math.max(0, Math.round(Number(seconds) || 0));
    return total + 's';
  }

  /** Remaining fraction 0..1 for the Shaping ring countdown. */
  function restProgress(remainingMs, totalMs) {
    if (!Number.isFinite(totalMs) || totalMs <= 0 || !Number.isFinite(remainingMs)) return 0;
    return clamp(remainingMs / totalMs, 0, 1);
  }

  /* daily balance & hydration ------------------------------------------------------------------ */

  /** Format water volume in litres ("1,25 L", "0 L"). */
  function formatLiters(liters) {
    return formatBR(round(Math.max(0, Number(liters) || 0), 2)) + ' L';
  }

  /** Format positive water delta ("+250 ml", "+1,5 L"). */
  function formatWaterDelta(liters) {
    var d = round(Math.max(0, Number(liters) || 0), 2);
    if (!d) return '0 ml';
    if (d < 1) return '+' + Math.round(d * 1000) + ' ml';
    return '+' + formatBR(d) + ' L';
  }

  /** Combine today's logged totals/water (when isToday) with live plate items and water delta. */
  function dailyBalance(catalog, items, opts) {
    var o = opts || {};
    var isToday = o.isToday !== false;
    var waterAdd = Math.max(0, Number(o.waterAddL) || 0);
    var plate = mealNutrition(items, catalog);
    var day = isToday && catalog && catalog.day ? catalog.day : null;
    var goal = catalog && catalog.goal ? catalog.goal : null;
    var logged = {
      kcal: day && day.kcal !== null ? day.kcal : 0,
      protein: day && day.protein !== null ? day.protein : 0,
      carbs: day && day.carbs !== null ? day.carbs : 0,
      fat: day && day.fat !== null ? day.fat : 0,
      water: day && day.water !== null ? day.water : 0,
    };
    var hasLoggedFood = !!(day && (day.kcal !== null || day.protein !== null || day.carbs !== null || day.fat !== null));
    var targets = {
      kcal: goal ? goal.kcal : null,
      protein: goal ? goal.protein : null,
      carbs: goal ? goal.carbs : null,
      fat: goal ? goal.fat : null,
      water: (goal && (goal.waterL || goal.water)) || WATER_LIMITS.DEFAULT_GOAL,
    };
    var total = {
      kcal: round(logged.kcal + plate.kcal, 1),
      protein: round(logged.protein + plate.protein, 1),
      carbs: round(logged.carbs + plate.carbs, 1),
      fat: round(logged.fat + plate.fat, 1),
      water: round(clamp(logged.water + waterAdd, 0, WATER_LIMITS.MAX), 2),
    };
    var pct = function (v, t) { return t > 0 ? clamp(v / t, 0, 1) : 0; };
    return {
      isToday: isToday,
      hasLoggedFood: hasLoggedFood,
      logged: logged,
      plate: plate,
      total: total,
      targets: targets,
      waterAdd: round(waterAdd, 2),
      ratio: {
        kcal: pct(total.kcal, targets.kcal),
        protein: pct(total.protein, targets.protein),
        carbs: pct(total.carbs, targets.carbs),
        fat: pct(total.fat, targets.fat),
        water: pct(total.water, targets.water),
      },
      over: {
        kcal: !!(targets.kcal && total.kcal > targets.kcal),
        protein: !!(targets.protein && total.protein > targets.protein),
        carbs: !!(targets.carbs && total.carbs > targets.carbs),
        fat: !!(targets.fat && total.fat > targets.fat),
        water: total.water >= targets.water,
      },
    };
  }

  /** Water state {date, addWaterL, baseWaterL?, restored?} → payload args {date, waterDeltaL} for t: "water". */
  function buildWater(state, opts) {
    var errors = [];
    var s = state || {};
    var isRestored = !!((opts && opts.restored) || s.restored);
    checkDate(errors, s.date, opts && opts.today);
    var add = parseDecimal(s.addWaterL);
    var validNum = add !== null && Number.isFinite(add);
    var delta = validNum ? round(add, 3) : null;
    if (!validNum || add <= 0) {
      errors.push({ path: 'waterDeltaL', message: 'Adicione alguma quantidade de água' });
    } else if (add < WATER_LIMITS.MIN || add > WATER_LIMITS.MAX) {
      errors.push({ path: 'waterDeltaL', message: 'Água deve ficar entre ' + formatBR(WATER_LIMITS.MIN) + ' e ' + formatBR(WATER_LIMITS.MAX) + ' L' });
    } else if (!isRestored && s.baseWaterL !== null && s.baseWaterL !== undefined && s.baseWaterL !== '') {
      var rawBase = parseDecimal(s.baseWaterL);
      if (rawBase !== null && Number.isFinite(rawBase) && rawBase >= 0 && round(rawBase + delta, 3) > WATER_LIMITS.MAX) {
        errors.push({ path: 'waterDeltaL', message: 'Água deve ficar entre ' + formatBR(WATER_LIMITS.MIN) + ' e ' + formatBR(WATER_LIMITS.MAX) + ' L' });
      }
    }
    return {
      args: errors.length ? null : { date: s.date, waterDeltaL: delta },
      errors: errors,
    };
  }

  /* swap & adjust (Onda 1 #3: equivalent substitution on TACO + own catalog foods) -------- */

  var SWAP_CRITERIA = ['kcal', 'protein', 'carbs', 'fat'];
  var SWAP_CRITERION_LABELS = {
    kcal: 'Calorias',
    protein: 'Proteína',
    carbs: 'Carbo',
    fat: 'Gordura',
  };

  /** Picks the dominant macro kcal share (>= 50%), otherwise falls back to calories. */
  function defaultSwapCriterion(nutrition) {
    if (!nutrition) return 'kcal';
    var p4 = (nutrition.protein || 0) * 4;
    var c4 = (nutrition.carbs || 0) * 4;
    var f9 = (nutrition.fat || 0) * 9;
    var sum = p4 + c4 + f9;
    if (sum > 0) {
      if (p4 >= 0.5 * sum) return 'protein';
      if (c4 >= 0.5 * sum) return 'carbs';
      if (f9 >= 0.5 * sum) return 'fat';
    }
    return 'kcal';
  }

  /**
   * Computes the equivalent quantity of `targetName` matching `item` by `criterion`, mirroring
   * `Equivalences.swap` in apps/sheet4/src/food_plan.js (baseQty / perUnit, rounded to 1 decimal).
   */
  function computeSwap(item, targetName, criterion, catalog) {
    if (!item || item.kind !== 'food') {
      return { ok: false, error: 'Apenas alimentos do catálogo podem ser trocados.' };
    }
    var base = foodNutrition(item, catalog);
    var map = catalog && catalog.nutrition;
    var baseRow = map && map[foodKey(item.food)];
    if (!base || !baseRow) {
      return { ok: false, error: 'Alimento atual sem valores nutricionais disponíveis.' };
    }
    if (SWAP_CRITERIA.indexOf(criterion) < 0) {
      return { ok: false, error: 'Critério de equivalência inválido.' };
    }
    var altKey = foodKey(targetName);
    if (!altKey || altKey === foodKey(item.food)) {
      return { ok: false, error: 'Escolha outro alimento para substituir.' };
    }
    var alt = map[altKey];
    if (!alt) {
      return { ok: false, error: 'Substituto sem valores nutricionais disponíveis.' };
    }
    var label = SWAP_CRITERION_LABELS[criterion].toLowerCase();
    if (!(base[criterion] > 0)) {
      return { ok: false, reason: 'no_base_value', error: 'O alimento atual não tem ' + label + ' para comparar.' };
    }
    var perUnit = alt[criterion] / alt.baseQty;
    if (!(perUnit > 0)) {
      return { ok: false, reason: 'no_target_value', error: targetName + ' não tem ' + label + ': troca impossível por esse critério.' };
    }
    var qty = round(base[criterion] / perUnit, 1);
    if (!Number.isFinite(qty) || qty < LIMITS.QTY_MIN || qty > LIMITS.QTY_MAX) {
      return { ok: false, reason: 'out_of_range', error: 'Quantidade equivalente fora do limite permitido.' };
    }
    var qtyText = formatBR(qty);
    var altNutrition = foodNutrition({ kind: 'food', food: targetName, qty: qtyText, unit: alt.baseUnit }, catalog);
    if (!altNutrition) {
      return { ok: false, error: 'Não foi possível calcular o alimento substituto.' };
    }
    var diff = {};
    ['kcal', 'protein', 'carbs', 'fat'].forEach(function (k) {
      diff[k] = round(altNutrition[k] - base[k], 1);
    });
    return {
      ok: true,
      criterion: criterion,
      base: {
        food: item.food,
        qty: item.qty,
        unit: item.unit || baseRow.baseUnit,
        nutrition: base,
      },
      target: {
        food: targetName,
        qty: qty,
        qtyText: qtyText,
        unit: alt.baseUnit,
        nutrition: altNutrition,
      },
      diff: diff,
    };
  }

  /** Ranks closest nutritional substitutes from `catalog.foods` under `criterion`. */
  function swapSuggestions(item, criterion, catalog, limit) {
    var list = (catalog && Array.isArray(catalog.foods)) ? catalog.foods : [];
    var seen = Object.create(null);
    var ranked = [];
    list.forEach(function (name) {
      var key = foodKey(name);
      if (!key || seen[key]) return;
      seen[key] = true;
      var res = computeSwap(item, name, criterion, catalog);
      if (!res.ok || res.target.qty > 1000) return;
      var baseKcal = Math.max(res.base.nutrition.kcal, 1);
      var score = Math.abs(res.diff.kcal) / baseKcal +
        (Math.abs(res.diff.protein) * 4 + Math.abs(res.diff.carbs) * 4 + Math.abs(res.diff.fat) * 9) / baseKcal;
      ranked.push({ res: res, score: score, key: key });
    });
    ranked.sort(function (a, b) {
      if (a.score !== b.score) return a.score - b.score;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });
    return ranked.slice(0, limit || 6).map(function (entry) { return entry.res; });
  }

  /* API error text shared by every PWA screen -------------------------------------------------- */

  var RATE_LIMITED_TEXT = 'Muitas tentativas seguidas. Aguarde um pouco e tente de novo.';
  var API_ERROR_TEXT = {
    rate_limited: RATE_LIMITED_TEXT,
    attempt_limit: RATE_LIMITED_TEXT,
    limit_reached: 'Você chegou ao limite de itens. Apague alguns antes de criar novos.',
    invalid_text: 'Há caracteres inválidos no texto. Revise e tente de novo.',
    json: 'Não consegui ler o envio. Atualize a página e tente de novo.',
  };

  /**
   * Text for the API error codes every screen can get (429 `rate_limited` / `attempt_limit`,
   * 409 `limit_reached`, 422 `invalid_text`, 400 `json`, a timeout); '' for anything else, so the
   * caller keeps its own message. Screen-specific codes are checked by the caller first.
   */
  function apiErrorText(err) {
    if (!err) return '';
    var code = typeof err.code === 'string' ? err.code : '';
    if (code && Object.prototype.hasOwnProperty.call(API_ERROR_TEXT, code)) return API_ERROR_TEXT[code];
    if (err.status === 429) return RATE_LIMITED_TEXT;
    if (err.message === 'timeout') return 'O servidor demorou para responder. Tente novamente.';
    return '';
  }

  var api = {
    apiErrorText: apiErrorText,
    LIMITS: LIMITS,
    maxWorkSets: maxWorkSets,
    techniquesEnabled: techniquesEnabled,
    techniqueLabel: techniqueLabel,
    payloadLimit: payloadLimit,
    MEASURES: MEASURES,
    DEFAULT_MEALS: DEFAULT_MEALS,
    DEFAULT_UNITS: DEFAULT_UNITS,
    fold: fold,
    assistedMovement: assistedMovement,
    sameName: sameName,
    search: search,
    utf8Bytes: utf8Bytes,
    parseDecimal: parseDecimal,
    formatBR: formatBR,
    stepValue: stepValue,
    isDateKey: isDateKey,
    todayIn: todayIn,
    addDays: addDays,
    shortDate: shortDate,
    weekday: weekday,
    dateOptions: dateOptions,
    base64UrlToBytes: base64UrlToBytes,
    inflateRaw: inflateRaw,
    inflateRawBrowser: inflateRawBrowser,
    decodeCatalog: decodeCatalog,
    normalizeCatalog: normalizeCatalog,
    exerciseTrend: exerciseTrend,
    loadSuggestion: loadSuggestion,
    suggestionText: suggestionText,
    suggestionState: suggestionState,
    foodKey: foodKey,
    canonicalFood: canonicalFood,
    normalizeUnit: normalizeUnit,
    foodNutrition: foodNutrition,
    mealNutrition: mealNutrition,
    nutritionText: nutritionText,
    loadFoodTable: loadFoodTable,
    muscleEntries: muscleEntries,
    exerciseLibrary: exerciseLibrary,
    exerciseSpelling: exerciseSpelling,
    pickerOptions: pickerOptions,
    searchExercises: searchExercises,
    exerciseFacets: exerciseFacets,
    filterExercises: filterExercises,
    facetCounts: facetCounts,
    exerciseMeta: exerciseMeta,
    parseHash: parseHash,
    parseLastWork: parseLastWork,
    describeSet: describeSet,
    newSet: newSet,
    newCard: newCard,
    planCards: planCards,
    repeatSets: repeatSets,
    setBlank: setBlank,
    cardIsEmpty: cardIsEmpty,
    filledSets: filledSets,
    planDrops: planDrops,
    buildWorkout: buildWorkout,
    buildFoodItem: buildFoodItem,
    buildFood: buildFood,
    serializePayload: serializePayload,
    newSubmissionId: newSubmissionId,
    isSubmissionId: isSubmissionId,
    draftUsable: draftUsable,
    formulaProblem: formulaProblem,
    workoutFormEmpty: workoutFormEmpty,
    validWorkoutCards: validWorkoutCards,
    foodFormEmpty: foodFormEmpty,
    pushSent: pushSent,
    draftStore: draftStore,
    SENT_MAX: SENT_MAX,
    PULSO_IDLE_MS: PULSO_IDLE_MS,
    workSetDone: workSetDone,
    workReference: workReference,
    plannedRows: plannedRows,
    plannedSets: plannedSets,
    pulsoPlan: pulsoPlan,
    pulsoGain: pulsoGain,
    pulsoTips: pulsoTips,
    pulsoTip: pulsoTip,
    pulsoReaction: pulsoReaction,
    pulsoSummary: pulsoSummary,
    pulsoError: pulsoError,
    pulsoDozing: pulsoDozing,
    VOICE_SESSION_KEY: VOICE_SESSION_KEY,
    VOICE_CONSENT_KEY: VOICE_CONSENT_KEY,
    VOICE_MIMES: VOICE_MIMES,
    VOICE_LIMITS: VOICE_LIMITS,
    codeRef: codeRef,
    pickSession: pickSession,
    acceptExchange: acceptExchange,
    pickVoiceMime: pickVoiceMime,
    voiceAvailable: voiceAvailable,
    voiceError: voiceError,
    initialVoiceState: initialVoiceState,
    voiceReducer: voiceReducer,
    keepBlob: keepBlob,
    textPayload: textPayload,
    REST_PRESETS: REST_PRESETS,
    REST_LIMITS: REST_LIMITS,
    parseRestSeconds: parseRestSeconds,
    restPresetsFor: restPresetsFor,
    formatRestClock: formatRestClock,
    formatRestChip: formatRestChip,
    restProgress: restProgress,
    WATER_LIMITS: WATER_LIMITS,
    formatLiters: formatLiters,
    formatWaterDelta: formatWaterDelta,
    dailyBalance: dailyBalance,
    buildWater: buildWater,
    SWAP_CRITERIA: SWAP_CRITERIA,
    SWAP_CRITERION_LABELS: SWAP_CRITERION_LABELS,
    defaultSwapCriterion: defaultSwapCriterion,
    computeSwap: computeSwap,
    swapSuggestions: swapSuggestions,
    parsePrefillFood: parsePrefillFood,
    withinOneEdit: withinOneEdit,
    foodExtras: foodExtras,
    foodAliases: foodAliases,
    foodPortions: foodPortions,
    MEAL_SOURCES: MEAL_SOURCES,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ShapeCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
