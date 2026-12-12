/**
 * Shape private progress photos: upload, gallery with discretion mode and before/after comparator.
 * Classic browser script exposing global ShapeProgressPhotos. PWA (web session) only.
 *
 * Privacy rules: images live only in memory (blob: URLs), never in localStorage/IndexedDB/Cache
 * API; there is no share action; photos never enter the offline queue. All DOM is built with
 * createElement/textContent (no markup strings).
 */
(function (root) {
  'use strict';
  // Shared slide-to-confirm (src/slide-confirm.js, loaded first by index.html).
  var SlideConfirm = root.ShapeSlideConfirm || (typeof require === 'function' ? require('./slide-confirm.js') : null);

  var CONSENT_TEXT = 'Suas fotos ficam no servidor do Shape, visíveis só na sua conta. Quem administra o servidor tem acesso técnico aos arquivos. Ao apagar, a cópia some do backup em até 7 dias.';
  var DECODE_MSG = 'Não consegui abrir essa imagem. Tente salvar como JPEG.';
  var TOO_BIG_MSG = 'A foto ficou grande demais mesmo reduzida. Escolha outra imagem.';
  var CONSENT_KEY = 'shape.progressPhotos.consent:v1:';
  var HIDDEN_KEY = 'shape.progressPhotos.startHidden:v1:';
  var ANGLES = [['frente', 'Frente'], ['lado', 'Lado'], ['costas', 'Costas']];
  var MONTHS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
  var MAX_BYTES = 700000;
  var SIDES = [1280, 1024];
  var QUALITIES = [0.82, 0.74, 0.66, 0.6];
  var HOLD_MS = 250;
  var TIMEOUT_MS = 45000;

  var ctx = null;
  var LIST_ERROR = 'Não foi possível carregar suas fotos agora.';
  var epoch = 0; // bumps on every leave/reset: late responses are dropped
  var concealed = null; // null = take the stored preference on the next mount
  var memoryConsent = {};
  var rootEl = null;
  var fileInput = null;
  var sheetBody = null;
  var observer = null;
  var holdTimer = null;
  var heldEl = null;
  var listening = null;
  var state = freshState();

  function freshState() {
    return {
      owner: '',
      status: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
      listSeq: 0,
      photos: [],
      quota: null,
      filter: 'todas',
      consentOpen: false,
      preparing: false,
      sending: false,
      draft: null,
      error: '',
      notice: '',
      blobs: Object.create(null),
    };
  }

  /* environment ------------------------------------------------------------------------------ */

  function env() { return (ctx && ctx.env) || root; }
  function doc() { return env().document; }
  function h() { return ctx.h.apply(null, arguments); }
  /**
   * Messages are plain paragraphs (every render recreates them); their text is spoken once through
   * the app's fixed live region (ctx.announce, one slot per key; see src/app.js).
   */
  function announce(key, text) {
    if (ctx && typeof ctx.announce === 'function') ctx.announce(text, 'pp:' + key);
  }
  /** Forgets a slot right before its message is set, so the same text twice is read twice. */
  function forget(key) {
    if (ctx && typeof ctx.forgetAnnouncement === 'function') ctx.forgetAnnouncement('pp:' + key);
  }

  function isOffline() { return !!(env().navigator && env().navigator.onLine === false); }
  /** Deleting a photo ends on the shared slide-to-confirm (src/slide-confirm.js). */
  function slideConfirm(opts) {
    return SlideConfirm.render(h, opts);
  }

  function readStored(key) {
    try { return env().localStorage.getItem(key); } catch (e) { return null; }
  }
  function writeStored(key, value) {
    try { env().localStorage.setItem(key, value); } catch (e) { /* storage unavailable */ }
  }
  function startsHidden() { return readStored(HIDDEN_KEY + state.owner) !== '0'; }
  function hasConsent() { return memoryConsent[state.owner] === true || readStored(CONSENT_KEY + state.owner) === '1'; }
  function giveConsent() {
    memoryConsent[state.owner] = true;
    writeStored(CONSENT_KEY + state.owner, '1');
  }

  function createUrl(blob) { return env().URL.createObjectURL(blob); }
  function revokeUrl(url) {
    if (!url) return;
    try { env().URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
  }

  /* formatting ------------------------------------------------------------------------------- */

  function angleLabel(key) {
    var found = ANGLES.filter(function (a) { return a[0] === key; })[0];
    return found ? found[1] : '';
  }
  function fullDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    return m ? m[3] + '/' + m[2] + '/' + m[1] : '';
  }
  function monthLabel(iso) { return MONTHS[Number(iso.slice(5, 7)) - 1] + ' de ' + iso.slice(0, 4); }
  function kg(n) { return n.toFixed(1).replace('.', ',') + ' kg'; }
  function hasWeight(photo) { return !!(photo.weight && Number.isFinite(photo.weight.kg)); }

  function todayIso() {
    var fromApp = ctx && typeof ctx.getToday === 'function' ? ctx.getToday() : '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(fromApp)) return fromApp;
    var d = new Date();
    function two(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
  }
  function oldestDate() {
    var t = todayIso();
    var tail = t.slice(4);
    if (tail === '-02-29') tail = '-02-28'; // five years back is never a leap day
    return (Number(t.slice(0, 4)) - 5) + tail;
  }

  function randomId() {
    var bytes = new Uint8Array(16);
    env().crypto.getRandomValues(bytes);
    return Array.prototype.map.call(bytes, function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
  }

  /* image preparation ------------------------------------------------------------------------ */

  function userError(message) {
    var err = new Error(message);
    err.userMessage = message;
    return err;
  }

  /** <img> decoding for browsers without createImageBitmap options (img honours EXIF rotation). */
  function decodeWithImage(file, win) {
    return new Promise(function (resolve, reject) {
      if (typeof win.Image !== 'function') { reject(userError(DECODE_MSG)); return; }
      var url = win.URL.createObjectURL(file);
      var img = new win.Image();
      img.onload = function () {
        resolve({
          source: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          close: function () { win.URL.revokeObjectURL(url); },
        });
      };
      img.onerror = function () {
        win.URL.revokeObjectURL(url);
        reject(userError(DECODE_MSG));
      };
      img.src = url;
    });
  }

  function decode(file, win) {
    if (typeof win.createImageBitmap !== 'function') return decodeWithImage(file, win);
    return Promise.resolve()
      .then(function () { return win.createImageBitmap(file, { imageOrientation: 'from-image' }); })
      .then(function (bitmap) {
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          close: function () { if (typeof bitmap.close === 'function') bitmap.close(); },
        };
      }, function () { return decodeWithImage(file, win); });
  }

  function draw(decoded, maxSide, document_) {
    var scale = Math.min(1, maxSide / Math.max(decoded.width, decoded.height));
    var canvas = document_.createElement('canvas');
    canvas.width = Math.max(1, Math.round(decoded.width * scale));
    canvas.height = Math.max(1, Math.round(decoded.height * scale));
    var g = canvas.getContext('2d');
    if (!g) throw userError(DECODE_MSG);
    g.fillStyle = '#ffffff'; // transparent PNGs would turn black in JPEG
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(decoded.source, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function encode(canvas, type, quality) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        if (blob) resolve(blob); else reject(userError(DECODE_MSG));
      }, type, quality);
    });
  }

  /**
   * Redraws the file on a canvas (which drops EXIF/GPS) at 1280 px, lowering the quality down to
   * 0.6 and then the size to 1024 px until it fits the upload limit.
   * Resolves {blob, mime, width, height}.
   */
  function prepareImage(file, win) {
    var w = win || env();
    return decode(file, w).then(function (decoded) {
      var type = 'image/webp';
      function attempt(sideIdx, qIdx, canvas) {
        var c = canvas || draw(decoded, SIDES[sideIdx], w.document);
        return encode(c, type, QUALITIES[qIdx]).then(function (blob) {
          // A browser that cannot export WebP silently hands back another type.
          if (type === 'image/webp' && blob.type !== 'image/webp') {
            type = 'image/jpeg';
            return attempt(sideIdx, qIdx, c);
          }
          if (blob.size <= MAX_BYTES) return { blob: blob, mime: type, width: c.width, height: c.height };
          if (qIdx + 1 < QUALITIES.length) return attempt(sideIdx, qIdx + 1, c);
          if (sideIdx + 1 < SIDES.length) return attempt(sideIdx + 1, 0, null);
          throw userError(TOO_BIG_MSG);
        });
      }
      return Promise.resolve()
        .then(function () {
          if (!decoded.width || !decoded.height) throw userError(DECODE_MSG);
          return attempt(0, 0, null);
        })
        .then(function (result) { decoded.close(); return result; },
          function (err) { decoded.close(); throw err; });
    });
  }

  /* server ----------------------------------------------------------------------------------- */

  function session() {
    var s = {
      owner: state.owner,
      gen: ctx.getSessionGen(),
      epoch: epoch,
    };
    s.live = function () {
      return s.epoch === epoch && !!ctx && s.gen === ctx.getSessionGen() && s.owner === ctx.getAccount();
    };
    return s;
  }

  function authFailed(err) {
    if (err && err.status === 409 && err.code === 'account_mismatch') err.code = 'account';
    return !!ctx.handleAuthError(err);
  }

  /** fetch for the two binary routes; rejects with {status, code} like standaloneRequest. */
  function binaryFetch(url, init, asBlob) {
    var win = env();
    var abort = typeof win.AbortController === 'function' ? new win.AbortController() : null;
    var timer = null;
    var timeout = new Promise(function (_, reject) {
      timer = win.setTimeout(function () {
        if (abort) abort.abort();
        reject(new Error('timeout'));
      }, TIMEOUT_MS);
    });
    if (abort) init.signal = abort.signal;
    init.credentials = 'same-origin';
    init.cache = 'no-store';
    var request = Promise.resolve().then(function () { return win.fetch(url, init); }).then(function (res) {
      if (res.ok) return res;
      return Promise.resolve().then(function () { return res.json(); }).catch(function () { return null; })
        .then(function (data) {
          var error = new Error('HTTP ' + res.status);
          error.status = res.status;
          if (data && typeof data.code === 'string') error.code = data.code;
          else if (data && typeof data.error === 'string') error.code = data.error;
          throw error;
        });
    });
    // The timer also covers the body: a stalled download must not hang forever.
    var whole = asBlob ? request.then(function (res) { return res.blob(); }) : request;
    return Promise.race([whole, timeout]).then(function (res) {
      win.clearTimeout(timer);
      return res;
    }, function (err) {
      win.clearTimeout(timer);
      throw err;
    });
  }

  function cleanPhoto(p) {
    if (!p || typeof p.id !== 'string' || !/^[0-9a-f]{32}$/.test(p.id)) return null;
    if (!angleLabel(p.angle) || !fullDate(p.date)) return null;
    var weight = p.weight && Number.isFinite(Number(p.weight.kg))
      ? { kg: Number(p.weight.kg), date: String(p.weight.date || '') } : null;
    return { id: p.id, angle: p.angle, date: p.date, weight: weight };
  }

  function loadList() {
    var s = session();
    var seq = ++state.listSeq;
    if (state.status !== 'ready') state.status = 'loading';
    render();
    ctx.request('progress/photos', 'GET', s.owner).then(function (data) {
      if (!s.live() || seq !== state.listSeq) return;
      var list = data && Array.isArray(data.photos) ? data.photos : [];
      state.photos = list.map(cleanPhoto).filter(Boolean).sort(function (a, b) {
        return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
      });
      state.quota = data && data.quota ? data.quota : null;
      state.status = 'ready';
      render();
    }, function (err) {
      if (!s.live() || seq !== state.listSeq || authFailed(err)) return;
      state.status = 'error';
      render();
    });
  }

  /** Resolves {url} | {missing: true} | {failed: true}; failures are retried on the next call. */
  function loadBlob(id) {
    var cache = state.blobs;
    if (cache[id]) return cache[id].promise;
    var s = session();
    var entry = cache[id] = { url: '', missing: false, promise: null };
    entry.promise = binaryFetch('/api/progress/photos/' + id, { method: 'GET', headers: { 'X-Shape-Account': s.owner } }, true)
      .then(function (blob) {
        if (!s.live() || cache[id] !== entry) return { failed: true };
        entry.url = createUrl(blob);
        entry.type = blob.type;
        return entry;
      })
      .catch(function (err) {
        if (!s.live() || cache[id] !== entry) return { failed: true };
        if (err && err.status === 404) { entry.missing = true; return entry; }
        delete cache[id];
        authFailed(err);
        return { failed: true };
      });
    return entry.promise;
  }

  /** Fills an <img> (and its status line) once the bytes arrive. */
  function fillImage(photo, img, status, onResult) {
    loadBlob(photo.id).then(function (entry) {
      if (entry.url) {
        img.setAttribute('src', entry.url);
        img.hidden = false;
        status.hidden = true;
      } else {
        img.hidden = true;
        status.hidden = false;
        status.textContent = entry.missing ? 'Arquivo ausente' : 'Não carregou';
      }
      if (onResult) onResult(entry);
    });
  }

  function frame(photo, cls, lazy) {
    var img = h('img', { class: 'pp-img pp-sensitive', alt: 'Foto de ' + angleLabel(photo.angle).toLowerCase() + ', ' + fullDate(photo.date), draggable: 'false' });
    img.hidden = true;
    var status = h('span', { class: 'pp-frame-state', text: 'Carregando…' });
    var box = h('span', { class: cls }, img, status);
    function load() { fillImage(photo, img, status); }
    if (lazy && observer && !state.blobs[photo.id]) {
      box.ppLoad = load;
      observer.observe(box);
    } else load();
    return box;
  }

  /* discretion ------------------------------------------------------------------------------- */

  function veilText() { return concealed ? 'Mostrar' : 'Ocultar'; }

  function applyVeil() {
    [rootEl, sheetBody].forEach(function (host) {
      if (!host) return;
      host.classList.toggle('is-concealed', concealed !== false);
      Array.prototype.forEach.call(host.querySelectorAll('.pp-veil-btn'), function (btn) {
        btn.textContent = veilText();
      });
    });
  }

  function veilButton() {
    return h('button', {
      type: 'button', class: 'pp-btn pp-veil-btn', text: veilText(),
      onclick: function () {
        concealed = !concealed;
        endHold();
        applyVeil();
      },
    });
  }

  function endHold() {
    if (holdTimer !== null) env().clearTimeout(holdTimer);
    holdTimer = null;
    var held = heldEl;
    heldEl = null;
    if (held) held.classList.remove('is-revealed');
    return !!held;
  }

  /** Press and hold reveals one photo until release; a short tap still clicks. */
  function attachHold(el, onTap) {
    var swallow = false;
    el.addEventListener('pointerdown', function (ev) {
      if (ev && ev.button > 0) return;
      swallow = false;
      endHold();
      if (!concealed) return;
      holdTimer = env().setTimeout(function () {
        holdTimer = null;
        heldEl = el;
        swallow = true;
        el.classList.add('is-revealed');
      }, HOLD_MS);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (type) {
      el.addEventListener(type, endHold);
    });
    el.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
    el.addEventListener('click', function (ev) {
      // detail === 0 is a keyboard activation, never the tail of a hold.
      if (swallow && !(ev && ev.detail === 0)) { swallow = false; return; }
      if (onTap) onTap();
    });
  }

  function conceal() {
    concealed = true;
    if (state.draft) {
      state.draft.revealed = false;
      if (state.draft.img) state.draft.img.classList.remove('is-revealed');
    }
    endHold();
    applyVeil();
  }

  function onVisibility() {
    if (rootEl && doc().hidden) conceal();
  }
  function onConnection() {
    if (rootEl) render();
  }

  function listen() {
    var win = env();
    if (listening === win) return;
    listening = win;
    win.document.addEventListener('visibilitychange', onVisibility);
    if (typeof win.addEventListener === 'function') {
      win.addEventListener('online', onConnection);
      win.addEventListener('offline', onConnection);
    }
  }

  /* upload ----------------------------------------------------------------------------------- */

  function dropDraft() {
    if (state.draft) revokeUrl(state.draft.url);
    state.draft = null;
  }

  function pickFile() {
    fileInput.value = '';
    fileInput.click();
  }

  function onFile() {
    var file = fileInput.files && fileInput.files[0];
    if (!file) return;
    var s = session();
    dropDraft();
    state.preparing = true;
    state.error = '';
    state.notice = '';
    render();
    prepareImage(file, env()).then(function (image) {
      if (!s.live()) return;
      state.preparing = false;
      state.draft = {
        id: randomId(),
        blob: image.blob,
        mime: image.mime,
        url: createUrl(image.blob),
        angle: state.filter === 'todas' ? 'frente' : state.filter,
        date: todayIso(),
        revealed: true, // the person just picked it; leaving the app hides it again
        img: null,
      };
      render();
    }).catch(function (err) {
      if (!s.live()) return;
      state.preparing = false;
      forget('error');
      state.error = (err && err.userMessage) || DECODE_MSG;
      render();
    });
  }

  function uploadMessage(err) {
    var status = err && err.status;
    if (err && err.message === 'timeout') return 'O envio demorou demais e foi interrompido. Tente de novo.';
    if (status === 422) return 'A data da foto é inválida ou está fora do intervalo permitido. Confira a data e tente de novo.';
    if (status === 408) return 'O servidor demorou para receber a foto (tempo esgotado). Tente de novo.';
    if (status === 503) return 'O armazenamento de fotos está indisponível agora. Tente mais tarde.';
    if (status === 409 && err.code === 'quota') return 'Você atingiu o limite de fotos. Apague alguma para enviar outra.';
    if (status === 409) return 'Este envio entrou em conflito. Toque em Enviar foto de novo.';
    if (status === 413) return 'A foto ficou grande demais para o servidor.';
    if (status === 400 || status === 415) return 'O servidor não aceitou essa imagem. Tente salvar como JPEG.';
    if (status === 429) return 'Limite de envios de hoje atingido. Tente amanhã.';
    if (status === 507) return 'O servidor está sem espaço agora. Tente mais tarde.';
    return 'Não consegui enviar. Verifique a conexão e tente de novo.';
  }

  function send() {
    var draft = state.draft;
    if (!draft || state.sending || isOffline()) return;
    if (!fullDate(draft.date) || draft.date > todayIso() || draft.date < oldestDate()) {
      forget('error');
      state.error = 'Escolha uma data entre ' + fullDate(oldestDate()) + ' e hoje.';
      render();
      return;
    }
    var s = session();
    state.sending = true;
    state.error = '';
    render();
    var url = '/api/progress/photos?id=' + draft.id + '&angle=' + draft.angle + '&date=' + draft.date;
    binaryFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': draft.mime, 'X-Shape-Account': s.owner },
      body: draft.blob,
    }).then(function () {
      if (!s.live()) return;
      state.sending = false;
      dropDraft();
      forget('notice');
      state.notice = 'Foto enviada.';
      loadList();
    }, function (err) {
      if (!s.live()) return;
      state.sending = false;
      if (authFailed(err)) return;
      if (err && err.status === 409 && err.code !== 'quota') draft.id = randomId();
      forget('error');
      state.error = uploadMessage(err);
      render();
    });
  }

  function renderDraft(offline) {
    var draft = state.draft;
    var img = h('img', { class: 'pp-img pp-sensitive' + (draft.revealed ? ' is-revealed' : ''), src: draft.url, alt: 'Prévia da foto escolhida' });
    draft.img = img;
    var preview = h('div', { class: 'pp-preview' }, img);
    attachHold(preview);
    // A new angle or date is a new upload: the server treats a repeated id as the same photo.
    function changeDraft(key, value) {
      if (draft[key] === value) return;
      draft[key] = value;
      draft.id = randomId();
      state.error = '';
    }
    var dateIn = h('input', {
      type: 'date', class: 'text-input pp-date', value: draft.date, min: oldestDate(), max: todayIso(),
      disabled: state.sending,
      onchange: function () { changeDraft('date', dateIn.value); },
    });
    return h('div', { class: 'pp-draft' },
      preview,
      h('div', { class: 'chip-wrap', role: 'group', 'aria-label': 'Ângulo da foto' }, ANGLES.map(function (a) {
        return h('button', {
          type: 'button', class: 'chip pp-angle', 'aria-pressed': String(draft.angle === a[0]), text: a[1],
          disabled: state.sending,
          onclick: function () { changeDraft('angle', a[0]); render(); },
        });
      })),
      h('label', { class: 'pp-field' }, h('span', { text: 'Data da foto' }), dateIn),
      h('button', {
        type: 'button', class: 'btn-primary pp-send', disabled: state.sending || offline,
        text: state.sending ? 'Enviando…' : 'Enviar foto', onclick: send,
      }),
      h('button', {
        type: 'button', class: 'btn-text', disabled: state.sending, text: 'Cancelar',
        onclick: function () { dropDraft(); state.error = ''; render(); },
      }));
  }

  function quotaFull() {
    var q = state.quota;
    return !!q && ((q.maxCount > 0 && q.count >= q.maxCount) || (q.maxBytes > 0 && q.bytes >= q.maxBytes));
  }

  function renderAdd() {
    var offline = isOffline();
    var parts = [];
    if (state.consentOpen) {
      parts.push(h('div', { class: 'pp-consent' },
        h('p', { class: 'pp-consent-text', text: CONSENT_TEXT }),
        h('button', {
          type: 'button', class: 'btn-primary pp-consent-ok', text: 'Entendi, continuar',
          onclick: function () {
            giveConsent();
            state.consentOpen = false;
            render();
            pickFile(); // still inside the tap, so the picker may open
          },
        }),
        h('button', {
          type: 'button', class: 'btn-text', text: 'Agora não',
          onclick: function () { state.consentOpen = false; render(); },
        })));
    } else if (state.draft) {
      parts.push(renderDraft(offline));
    } else if (state.preparing) {
      parts.push(h('p', { class: 'p5-muted', role: 'status', text: 'Preparando a imagem…' }));
    } else {
      parts.push(h('button', {
        type: 'button', class: 'btn-primary pp-add', text: 'Adicionar foto',
        disabled: offline || quotaFull(),
        onclick: function () {
          state.error = '';
          state.notice = '';
          if (hasConsent()) { pickFile(); return; }
          state.consentOpen = true;
          render();
        },
      }));
      if (quotaFull()) parts.push(h('p', { class: 'p5-muted', text: 'Limite de fotos atingido. Apague alguma para enviar outra.' }));
    }
    var offlineText = offline ? 'Sem conexão. Fotos não ficam na fila offline: envie quando a internet voltar.' : '';
    announce('offline', offlineText);
    announce('error', state.error);
    announce('notice', state.notice);
    if (offlineText) parts.push(h('p', { class: 'p5-muted pp-offline', text: offlineText }));
    if (state.error) parts.push(h('p', { class: 'p5-error', text: state.error }));
    if (state.notice) parts.push(h('p', { class: 'p5-muted', text: state.notice }));
    return h('div', { class: 'pp-add-area' }, parts);
  }

  /* gallery ---------------------------------------------------------------------------------- */

  function renderTile(photo) {
    var tile = h('button', {
      type: 'button', class: 'pp-tile', 'data-photo': photo.id,
      'aria-label': 'Foto de ' + angleLabel(photo.angle).toLowerCase() + ', ' + fullDate(photo.date) + '. Toque para abrir, segure para revelar.',
    },
    frame(photo, 'pp-thumb', true),
    h('span', { class: 'pp-tile-label', text: fullDate(photo.date).slice(0, 5) + ' · ' + angleLabel(photo.angle) }),
    hasWeight(photo) ? h('span', { class: 'pp-tile-weight pp-sensitive', text: kg(photo.weight.kg) }) : null);
    attachHold(tile, function () { openDetail(photo); });
    return h('li', {}, tile);
  }

  function comparableAngles() {
    return ANGLES.map(function (a) { return a[0]; }).filter(function (angle) {
      return state.photos.filter(function (p) { return p.angle === angle; }).length >= 2;
    });
  }

  function renderGallery() {
    announce('listError', state.status === 'error' ? LIST_ERROR : '');
    if (state.status === 'loading' || state.status === 'idle') {
      return h('p', { class: 'p5-muted', role: 'status', text: 'Carregando fotos…' });
    }
    if (state.status === 'error') {
      return h('div', { class: 'pp-gallery' },
        h('p', { class: 'p5-error', text: LIST_ERROR }),
        h('button', { type: 'button', class: 'pp-btn', text: 'Tentar novamente', onclick: loadList }));
    }
    if (!state.photos.length) {
      return h('p', { class: 'p5-muted', text: 'Nenhuma foto ainda.' });
    }
    var shown = state.photos.filter(function (p) { return state.filter === 'todas' || p.angle === state.filter; });
    var months = [];
    shown.forEach(function (photo) {
      var key = photo.date.slice(0, 7);
      var last = months[months.length - 1];
      if (!last || last.key !== key) months.push(last = { key: key, label: monthLabel(photo.date), photos: [] });
      last.photos.push(photo);
    });
    return h('div', { class: 'pp-gallery' },
      h('div', { class: 'chip-wrap', role: 'group', 'aria-label': 'Filtrar por ângulo' },
        [['todas', 'Todas']].concat(ANGLES).map(function (a) {
          return h('button', {
            type: 'button', class: 'chip pp-filter', 'aria-pressed': String(state.filter === a[0]), text: a[1],
            onclick: function () { state.filter = a[0]; render(); },
          });
        })),
      months.length ? months.map(function (m) {
        return h('div', { class: 'pp-month' },
          h('h3', { class: 'pp-month-title', text: m.label }),
          h('ul', { class: 'pp-grid' }, m.photos.map(renderTile)));
      }) : h('p', { class: 'p5-muted', text: 'Nenhuma foto neste ângulo.' }),
      h('button', {
        type: 'button', class: 'pp-btn pp-compare-open', text: 'Comparar',
        disabled: !comparableAngles().length, onclick: openCompare,
      }),
      comparableAngles().length ? null : h('p', { class: 'p5-muted', text: 'Para comparar, envie duas fotos do mesmo ângulo.' }));
  }

  function render() {
    if (!rootEl || !ctx) return;
    endHold();
    if (observer) observer.disconnect();
    observer = null;
    var Observer = env().IntersectionObserver;
    if (typeof Observer === 'function') {
      observer = new Observer(function (entries, self) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting || !entry.target.ppLoad) return;
          self.unobserve(entry.target);
          entry.target.ppLoad();
        });
      }, { rootMargin: '200px' });
    }
    var startToggle = h('input', {
      type: 'checkbox', class: 'pp-start-hidden',
      onchange: function () { writeStored(HIDDEN_KEY + state.owner, startToggle.checked ? '1' : '0'); },
    });
    startToggle.checked = startsHidden();
    rootEl.replaceChildren(
      h('div', { class: 'p5-card-head' },
        h('h2', { class: 'p5-section-title', text: 'Fotos de progresso' }),
        veilButton()),
      renderAdd(),
      renderGallery(),
      h('label', { class: 'pp-pref' }, startToggle, h('span', { text: 'Começar com as fotos ocultas' })),
      fileInput);
    applyVeil();
  }

  /* detail sheet ----------------------------------------------------------------------------- */

  function openOwnSheet(title, body) {
    sheetBody = body;
    ctx.openSheet(title, body);
    applyVeil();
  }

  function closeOwnSheet() {
    var body = sheetBody;
    sheetBody = null;
    if (body && body.parentNode && !body.parentNode.hidden) ctx.closeSheet();
  }

  function saveToDevice(photo, entry) {
    var d = doc();
    var link = d.createElement('a');
    link.setAttribute('href', entry.url);
    link.setAttribute('download', 'shape-' + photo.angle + '-' + photo.date + (entry.type === 'image/webp' ? '.webp' : '.jpg'));
    d.body.appendChild(link);
    link.click();
    d.body.removeChild(link);
  }

  function deletePhoto(photo, onError) {
    var s = session();
    function gone() {
      var cached = state.blobs[photo.id];
      if (cached) revokeUrl(cached.url);
      delete state.blobs[photo.id];
      state.photos = state.photos.filter(function (p) { return p.id !== photo.id; });
      forget('notice');
      state.notice = 'Foto apagada.';
      closeOwnSheet();
      loadList(); // refreshes the quota
    }
    ctx.request('progress/photos/' + photo.id, 'DELETE', s.owner).then(function () {
      if (s.live()) gone();
    }, function (err) {
      if (!s.live()) return;
      if (err && err.status === 404) { gone(); return; }
      if (authFailed(err)) return;
      onError('Não consegui apagar agora. A foto continua guardada; tente de novo.');
    });
  }

  function openDetail(photo) {
    var entryReady = null;
    var img = h('img', { class: 'pp-img pp-sensitive', alt: 'Foto de ' + angleLabel(photo.angle).toLowerCase() + ', ' + fullDate(photo.date), draggable: 'false' });
    img.hidden = true;
    var status = h('span', { class: 'pp-frame-state', text: 'Carregando…' });
    var box = h('div', { class: 'pp-detail-frame' }, img, status);
    attachHold(box);

    var saveBtn = h('button', {
      type: 'button', class: 'pp-btn pp-save', text: 'Salvar no aparelho', disabled: true,
      onclick: function () { if (entryReady) saveToDevice(photo, entryReady); },
    });
    // role=alert kept: inserted empty with the photo sheet and filled in place (no redraw), which
    // is exactly when an alert is announced.
    var problem = h('p', { class: 'p5-error', role: 'alert' });
    problem.hidden = true;
    var actions = h('div', { class: 'pp-actions' });
    var deleteLabel = 'Apagar';

    function showActions(focusDelete) {
      var del = h('button', { type: 'button', class: 'btn-text danger pp-delete', text: deleteLabel, onclick: function () { showConfirm(); } });
      actions.replaceChildren(saveBtn, del);
      if (focusDelete === true && typeof del.focus === 'function') del.focus();
    }
    function showConfirm(busy) {
      // Deleting a photo cannot be undone: it ends on the shared slide-to-confirm.
      var yes = slideConfirm({
        id: 'pp-delete-yes',
        className: 'pp-delete-yes',
        label: 'Deslize para apagar',
        ariaLabel: deleteLabel === 'Apagar' ? 'Apagar esta foto' : 'Apagar este registro',
        busyLabel: 'Apagando…',
        doneLabel: 'Apagando…',
        busy: !!busy,
        offline: isOffline(),
        onConfirm: function () {
          problem.hidden = true;
          showConfirm(true);
          deletePhoto(photo, function (message) {
            problem.textContent = message;
            problem.hidden = false;
            showConfirm(false);
            var thumb = actions.querySelector('.slide-confirm-thumb');
            if (thumb && typeof thumb.focus === 'function') thumb.focus();
          });
        },
      });
      actions.replaceChildren(
        h('p', { class: 'p5-muted', text: 'Apagar esta foto? Não dá para desfazer.' }),
        yes,
        h('button', { type: 'button', class: 'pp-btn', text: 'Cancelar', disabled: !!busy, onclick: function () { showActions(true); } }));
      if (busy === undefined) {
        var t = actions.querySelector('.slide-confirm-thumb');
        if (t && typeof t.focus === 'function') t.focus();
      }
    }
    showActions();

    var missingNote = h('p', { class: 'p5-muted pp-missing', text: 'Esse arquivo não está mais no servidor. Você pode apagar o registro.' });
    missingNote.hidden = true;

    openOwnSheet('Foto de ' + angleLabel(photo.angle).toLowerCase(), h('div', { class: 'sheet-col pp-sheet' },
      veilButton(),
      box,
      missingNote,
      h('p', { class: 'p5-muted', text: fullDate(photo.date) + ' · ' + angleLabel(photo.angle) }),
      hasWeight(photo)
        ? h('p', { class: 'p5-muted pp-sensitive', text: 'Peso: ' + kg(photo.weight.kg) + (fullDate(photo.weight.date) ? ' (check-in de ' + fullDate(photo.weight.date) + ')' : '') })
        : null,
      problem,
      actions));

    fillImage(photo, img, status, function (entry) {
      if (entry.url) {
        entryReady = entry;
        saveBtn.disabled = false;
      } else if (entry.missing) {
        missingNote.hidden = false;
        saveBtn.hidden = true;
        deleteLabel = 'Apagar registro';
        showActions();
      }
    });
  }

  /* comparator ------------------------------------------------------------------------------- */

  function legend(a, b) {
    var days = Math.round((Date.parse(b.date) - Date.parse(a.date)) / 86400000);
    var lines = [h('p', { class: 'pp-legend-dates', text: fullDate(a.date) + ' → ' + fullDate(b.date) + ' · ' + days + (days === 1 ? ' dia' : ' dias') })];
    if (hasWeight(a) && hasWeight(b)) {
      var diff = Math.round((b.weight.kg - a.weight.kg) * 10) / 10;
      var sign = diff > 0 ? '+' : diff < 0 ? '−' : '';
      lines.push(h('p', { class: 'pp-legend-weight pp-sensitive', text: 'Peso: ' + kg(a.weight.kg) + ' → ' + kg(b.weight.kg) + ' (' + sign + kg(Math.abs(diff)) + ')' }));
    }
    return h('div', { class: 'pp-legend' }, lines);
  }

  function sideBySide(a, b) {
    return h('div', { class: 'pp-side' }, [[a, 'Antes'], [b, 'Depois']].map(function (pair) {
      return h('figure', { class: 'pp-figure' },
        frame(pair[0], 'pp-compare-frame'),
        h('figcaption', { class: 'p5-muted', text: pair[1] + ' · ' + fullDate(pair[0].date) }));
    }));
  }

  function slider(a, b, view) {
    var after = frame(b, 'pp-layer');
    var before = frame(a, 'pp-layer pp-layer-top');
    var line = h('span', { class: 'pp-divider', 'aria-hidden': 'true' });
    var box = h('div', { class: 'pp-slide' }, after, before, line);
    var range = h('input', {
      type: 'range', class: 'pp-range', min: '0', max: '100', step: '1', value: String(view.position),
      'aria-label': 'Divisor entre antes (à esquerda) e depois (à direita)',
      oninput: function () { setPosition(Number(range.value)); },
    });
    function setPosition(value) {
      var v = Math.max(0, Math.min(100, Math.round(value)));
      view.position = v;
      range.value = String(v);
      range.setAttribute('aria-valuetext', v + '% antes, ' + (100 - v) + '% depois');
      before.style.clipPath = 'inset(0 ' + (100 - v) + '% 0 0)';
      line.style.left = v + '%';
    }
    var dragging = false;
    function drag(ev) {
      var rect = box.getBoundingClientRect();
      if (rect.width > 0) setPosition((ev.clientX - rect.left) / rect.width * 100);
    }
    box.addEventListener('pointerdown', function (ev) {
      dragging = true;
      if (box.setPointerCapture && ev.pointerId !== undefined) {
        try { box.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      }
      drag(ev);
    });
    box.addEventListener('pointermove', function (ev) { if (dragging) drag(ev); });
    box.addEventListener('pointerup', function () { dragging = false; });
    box.addEventListener('pointercancel', function () { dragging = false; });
    box.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
    setPosition(view.position);
    return h('div', { class: 'pp-slide-wrap' }, box, range);
  }

  function openCompare() {
    var angles = comparableAngles();
    if (!angles.length) return;
    var view = { angle: '', first: '', second: '', mode: 'side', position: 50 };
    var body = h('div', { class: 'sheet-col pp-sheet' });

    function ofAngle() {
      // state.photos is newest first; the comparator reads oldest first.
      return state.photos.filter(function (p) { return p.angle === view.angle; }).slice().reverse();
    }
    function pickAngle(angle) {
      view.angle = angle;
      var list = ofAngle();
      view.first = list[0].id;
      view.second = list[list.length - 1].id;
    }

    function picker(label, key, list) {
      var seen = {};
      var select = h('select', {
        class: 'text-input pp-select pp-select-' + key,
        onchange: function () { view[key] = select.value; redraw(); },
      }, list.map(function (p) {
        seen[p.date] = (seen[p.date] || 0) + 1;
        return h('option', { value: p.id, text: fullDate(p.date) + (seen[p.date] > 1 ? ' (' + seen[p.date] + ')' : '') });
      }));
      select.value = view[key];
      return h('label', { class: 'pp-field' }, h('span', { text: label }), select);
    }

    function redraw() {
      var list = ofAngle();
      function byId(id) { return list.filter(function (p) { return p.id === id; })[0] || list[0]; }
      var a = byId(view.first);
      var b = byId(view.second);
      if (a.date > b.date) { var swap = a; a = b; b = swap; }
      body.replaceChildren.apply(body, [
        veilButton(),
        angles.length > 1 ? h('div', { class: 'chip-wrap', role: 'group', 'aria-label': 'Ângulo da comparação' }, angles.map(function (angle) {
          return h('button', {
            type: 'button', class: 'chip pp-compare-angle', 'aria-pressed': String(angle === view.angle), text: angleLabel(angle),
            onclick: function () { pickAngle(angle); redraw(); },
          });
        })) : null,
        h('div', { class: 'pp-pickers' }, picker('Primeira foto', 'first', list), picker('Segunda foto', 'second', list)),
        h('div', { class: 'chip-wrap', role: 'group', 'aria-label': 'Modo de comparação' }, [['side', 'Lado a lado'], ['slide', 'Deslizar']].map(function (m) {
          return h('button', {
            type: 'button', class: 'chip pp-mode', 'aria-pressed': String(view.mode === m[0]), text: m[1],
            onclick: function () { view.mode = m[0]; redraw(); },
          });
        })),
        view.mode === 'side' ? sideBySide(a, b) : slider(a, b, view),
        legend(a, b),
      ].filter(Boolean));
      applyVeil();
    }

    pickAngle(angles.indexOf(state.filter) >= 0 ? state.filter : angles[0]);
    redraw();
    openOwnSheet('Comparar fotos', body);
  }

  /* lifecycle -------------------------------------------------------------------------------- */

  /** Revokes every blob: URL and forgets the photos. Keeps nothing from the screen. */
  function clear() {
    epoch++;
    if (!ctx) return;
    endHold();
    if (observer) observer.disconnect();
    observer = null;
    Object.keys(state.blobs).forEach(function (id) { revokeUrl(state.blobs[id].url); });
    dropDraft();
    var body = sheetBody;
    closeOwnSheet();
    if (body) body.replaceChildren();
    if (rootEl) rootEl.replaceChildren();
    rootEl = null;
    fileInput = null;
    state = freshState();
  }

  var api = {
    /**
     * The card for the Progresso screen. The same node comes back on every call, so it survives
     * the screen's replaceChildren without re-downloading anything.
     * ctx: {env, h, getAccount, getSessionGen, getToday, request(path, method, owner),
     *       handleAuthError(err), openSheet, closeSheet}
     */
    card: function (next) {
      var owner = next.getAccount();
      if (!owner) return null;
      if (ctx && state.owner && state.owner !== owner) api.reset();
      ctx = next;
      state.owner = owner;
      listen();
      if (concealed === null) concealed = startsHidden();
      if (!rootEl) {
        rootEl = h('section', { class: 'p5-card p5-flat-section pp-card', 'aria-label': 'Fotos de progresso' });
        fileInput = h('input', { type: 'file', accept: 'image/*', class: 'pp-file', onchange: onFile });
        fileInput.hidden = true;
      }
      if (state.status === 'idle') loadList(); else render();
      return rootEl;
    },
    /** Leaving the Progresso tab: drop the images and come back hidden. */
    leave: function () {
      if (!rootEl) return;
      clear();
      concealed = true;
    },
    /** Logout or account switch. */
    reset: function () {
      clear();
      ctx = null;
      concealed = null;
      memoryConsent = {};
      state = freshState();
    },
    /** A new check-in changes the weight shown next to each photo. */
    invalidate: function () {
      if (rootEl && state.status === 'ready') loadList();
    },
    prepareImage: prepareImage,
    MAX_BYTES: MAX_BYTES,
    CONSENT_TEXT: CONSENT_TEXT,
  };

  root.ShapeProgressPhotos = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
