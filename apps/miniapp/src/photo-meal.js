/**
 * "Foto do prato" (standalone PWA only): shrink the photo on a canvas (which drops EXIF, location
 * included), send it to POST /api/meals/photo-draft, cancel, and turn the answer into plate items.
 * The photo is never stored, never queued offline and never saved by itself.
 * Classic script (ES5 syntax) like voice.js, so `node --check` and Node tests run it directly.
 *
 * Contract: docs/specs/2026-12-08-bloco1-dieta-base-e-foto-do-prato.md §3.
 */
(function (root) {
  'use strict';

  var C = (typeof module !== 'undefined' && module.exports && typeof require === 'function')
    ? require('./core.js')
    : root.ShapeCore;

  var MAX_SIDE = 1024;
  var TARGET_BYTES = 300 * 1024;
  var MAX_BYTES = 600 * 1024; // same ceiling as the server
  var HINT_MAX = 200;
  var CONSENT_KEY = 'shape-miniapp:photo-consent:v1';
  var CONSENT_TEXT = 'Para estimar o prato, a foto é enviada a um provedor externo de IA (Google Gemini) para análise.' +
    'O Shape não salva a foto: só os itens que você revisar e salvar.';
  var SEAL_TEXT = 'Estimado pela foto — confira as quantidades';
  // Tried in order until the JPEG reaches the target size.
  var PASSES = [
    { side: MAX_SIDE, quality: 0.7 },
    { side: MAX_SIDE, quality: 0.55 },
    { side: 800, quality: 0.55 },
  ];
  var ERRORS = {
    unreadable: 'Não consegui abrir essa imagem. Tente outra foto.',
    too_large: 'A foto ficou grande demais. Tente outra.',
    network: 'Sem conexão para analisar a foto. Tente novamente.',
    invalid: 'Resposta inválida ao analisar a foto. Tente novamente.',
    failed: 'Não consegui analisar a foto agora. Tente de novo ou preencha à mão.',
  };

  function photoError(code) {
    var err = new Error(ERRORS[code] || ERRORS.failed);
    err.code = code;
    return err;
  }

  function fit(width, height, side) {
    var scale = Math.min(1, side / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
  }

  /** File -> drawable image with its EXIF orientation already applied. */
  function loadImage(file, env) {
    var viaElement = function () {
      return new Promise(function (resolve, reject) {
        if (!env.Image || !env.URL) { reject(photoError('unreadable')); return; }
        var url = env.URL.createObjectURL(file);
        var img = new env.Image();
        img.onload = function () { env.URL.revokeObjectURL(url); resolve(img); };
        img.onerror = function () { env.URL.revokeObjectURL(url); reject(photoError('unreadable')); };
        img.src = url;
      });
    };
    if (typeof env.createImageBitmap !== 'function') return viaElement();
    return env.createImageBitmap(file, { imageOrientation: 'from-image' }).catch(viaElement);
  }

  function encode(image, pass, env) {
    var size = fit(image.width || image.naturalWidth, image.height || image.naturalHeight, pass.side);
    var canvas = env.document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    var ctx = canvas.getContext('2d');
    if (!ctx) return Promise.reject(photoError('unreadable'));
    ctx.fillStyle = '#ffffff'; // transparent areas would turn black in JPEG
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.drawImage(image, 0, 0, size.width, size.height);
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        if (blob) resolve(blob);
        else reject(photoError('unreadable'));
      }, 'image/jpeg', pass.quality);
    });
  }

  /** Redrawn JPEG, longest side <= 1024 px; rejects what cannot get under 600 KB. */
  function compress(file, env) {
    env = env || root;
    return loadImage(file, env).then(function (image) {
      var next = function (index) {
        return encode(image, PASSES[index], env).then(function (blob) {
          if (blob.size > TARGET_BYTES && index + 1 < PASSES.length) return next(index + 1);
          if (blob.size > MAX_BYTES) throw photoError('too_large');
          return blob;
        });
      };
      var done = function () { if (image.close) image.close(); };
      return next(0).then(function (blob) { done(); return blob; }, function (err) { done(); throw err; });
    });
  }

  /**
   * One photo at a time. `run` resolves {status:'ok', body} | {status:'error', code, message,
   * httpStatus} | {status:'cancelled'}; `cancel` aborts the upload and discards any late answer.
   */
  function createController(opts) {
    var env = (opts && opts.env) || root;
    var current = null;

    function run(file, request) {
      cancel();
      var job = { abort: typeof env.AbortController === 'function' ? new env.AbortController() : null };
      current = job;
      var finish = function (out) {
        if (current !== job) return { status: 'cancelled' };
        current = null;
        return out;
      };
      return compress(file, env).then(function (blob) {
        if (current !== job) return { status: 'cancelled' };
        var hint = String((request && request.hint) || '').trim().slice(0, HINT_MAX);
        var headers = { 'Content-Type': 'image/jpeg' };
        if (request && request.account) headers['X-Shape-Account'] = request.account;
        return env.fetch('/api/meals/photo-draft' + (hint ? '?hint=' + encodeURIComponent(hint) : ''), {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: headers,
          body: blob,
          signal: job.abort ? job.abort.signal : undefined,
        }).then(function (res) {
          return res.json().catch(function () { return null; }).then(function (body) {
            if (!res.ok) {
              return finish({
                status: 'error',
                code: (body && body.code) || 'failed',
                httpStatus: res.status,
                message: (body && body.error && body.error.message) || ERRORS.failed,
              });
            }
            if (!body || !Array.isArray(body.items)) {
              return finish({ status: 'error', code: 'invalid', httpStatus: res.status, message: ERRORS.invalid });
            }
            return finish({ status: 'ok', body: body });
          });
        }, function () {
          return finish({ status: 'error', code: 'network', httpStatus: 0, message: ERRORS.network });
        });
      }).catch(function (err) {
        var code = err && ERRORS[err.code] ? err.code : 'failed';
        return finish({ status: 'error', code: code, httpStatus: 0, message: ERRORS[code] });
      });
    }

    function cancel() {
      var job = current;
      current = null;
      if (job && job.abort) job.abort.abort();
    }

    return { run: run, cancel: cancel, isBusy: function () { return !!current; } };
  }

  function descriptionText(name) {
    // A leading = + - @ would be refused by the plate as a spreadsheet formula.
    return String(name).replace(/^[\s=+\-@]+/, '').slice(0, C.LIMITS.DESCRIPTION_MAX);
  }

  /**
   * Server draft -> {items, warnings} to append to the plate (`room` = free slots). A food the
   * local catalog knows by weight becomes a catalog item; anything else a "sem cálculo" item for
   * the user to choose. Every item is marked `photo`.
   */
  function planDraft(body, catalog, room) {
    var items = [];
    var warnings = [];
    var nutrition = (catalog && catalog.nutrition) || {};
    var foods = (catalog && catalog.foods) || [];
    var list = body && Array.isArray(body.items) ? body.items : [];
    list.forEach(function (it) {
      if (!it || typeof it !== 'object') return;
      var name = typeof it.name === 'string' ? it.name.trim() : '';
      var grams = Number(it.grams);
      if (!name || !Number.isFinite(grams) || grams <= 0) return;
      if (items.length >= room) {
        var full = 'Limite de itens no prato atingido; alguns itens da foto não entraram.';
        if (warnings.indexOf(full) < 0) warnings.push(full);
        return;
      }
      var food = C.canonicalFood(name, catalog);
      var known = !!it.foodId && foods.some(function (n) { return C.sameName(n, food); });
      var nut = nutrition[C.foodKey(food)];
      var base = nut && nut.baseUnit ? String(nut.baseUnit).trim().toLowerCase() : '';
      var unit = base === 'ml' || base === 'l' ? 'ml' : 'g';
      if (known && (!base || ['g', 'kg', 'mg', 'ml', 'l'].indexOf(base) >= 0)) {
        items.push({
          kind: 'food', food: food, qty: C.formatBR(grams), unit: unit, measure: 'Estimada',
          photo: true, lowConfidence: it.confidence === 'low',
        });
        return;
      }
      var description = descriptionText(name);
      if (!description) return;
      items.push({
        kind: 'description', description: description, qty: C.formatBR(grams), unit: 'g',
        photo: true, lowConfidence: true,
      });
    });
    var note = body && typeof body.note === 'string' ? body.note.trim() : '';
    if (note) warnings.unshift(note);
    if (!list.length) warnings.push('Não identifiquei comida na foto. Tente outra ou preencha à mão.');
    return { items: items, warnings: warnings };
  }

  var api = {
    MAX_SIDE: MAX_SIDE,
    TARGET_BYTES: TARGET_BYTES,
    MAX_BYTES: MAX_BYTES,
    HINT_MAX: HINT_MAX,
    CONSENT_KEY: CONSENT_KEY,
    CONSENT_TEXT: CONSENT_TEXT,
    SEAL_TEXT: SEAL_TEXT,
    fit: fit,
    compress: compress,
    createController: createController,
    planDraft: planDraft,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ShapePhoto = api;
})(typeof window !== 'undefined' ? window : this);
