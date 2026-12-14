'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const scannerSource = fs.readFileSync(
  path.join(__dirname, '..', 'standalone', 'food-scanner.js'),
  'utf8'
);

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

function createFakeTimers() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();

  function setTimeoutFake(fn, delay = 0) {
    const id = nextId++;
    const ms = Math.max(0, Number(delay) || 0);
    timers.set(id, { id, fn, runAt: now + ms });
    return id;
  }

  function clearTimeoutFake(id) {
    timers.delete(id);
  }

  async function advance(ms) {
    await flushMicrotasks();
    const target = now + ms;
    while (true) {
      let next = null;
      for (const entry of timers.values()) {
        if (entry.runAt <= target && (!next || entry.runAt < next.runAt || (entry.runAt === next.runAt && entry.id < next.id))) {
          next = entry;
        }
      }
      if (!next) break;
      timers.delete(next.id);
      now = next.runAt;
      next.fn();
      await flushMicrotasks();
    }
    now = target;
    await flushMicrotasks();
  }

  return {
    setTimeout: setTimeoutFake,
    clearTimeout: clearTimeoutFake,
    advance,
    activeCount() { return timers.size; },
  };
}

function makeFakeTrack() {
  return {
    kind: 'video',
    stopped: 0,
    stop() { this.stopped += 1; },
  };
}

function makeFakeStream(trackCount = 1) {
  const tracks = Array.from({ length: trackCount }, () => makeFakeTrack());
  return {
    tracks,
    getTracks() { return tracks.slice(); },
  };
}

function makeFakeVideo(overrides = {}) {
  const attrs = Object.create(null);
  return {
    isConnected: true,
    readyState: 4,
    muted: false,
    playsInline: false,
    autoplay: false,
    srcObject: null,
    playCalls: 0,
    pauseCalls: 0,
    attrs,
    setAttribute(name, value) { attrs[name] = String(value); },
    getAttribute(name) { return name in attrs ? attrs[name] : null; },
    play() {
      this.playCalls += 1;
      return Promise.resolve();
    },
    pause() {
      this.pauseCalls += 1;
    },
    ...overrides,
  };
}

function createSandbox(opts = {}) {
  const timers = createFakeTimers();
  const winListeners = new Map();
  const docListeners = new Map();
  const observers = [];

  function addListener(map, type, fn) {
    if (!map.has(type)) map.set(type, new Set());
    map.get(type).add(fn);
  }
  function removeListener(map, type, fn) {
    const set = map.get(type);
    if (set) set.delete(fn);
  }
  function dispatch(map, type) {
    const set = map.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) fn();
  }

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.connected = false;
      observers.push(this);
    }
    observe() { this.connected = true; }
    disconnect() { this.connected = false; }
    trigger() { if (this.connected) this.cb([]); }
  }

  const getUserMediaCalls = [];
  const defaultStream = makeFakeStream();
  const getUserMediaImpl = 'getUserMedia' in opts
    ? opts.getUserMedia
    : (constraints) => Promise.resolve(defaultStream);

  const mediaDevices = opts.noMediaDevices
    ? undefined
    : {
        getUserMedia(constraints) {
          assert.equal(this, mediaDevices, 'getUserMedia must preserve mediaDevices receiver');
          getUserMediaCalls.push(JSON.parse(JSON.stringify(constraints)));
          return getUserMediaImpl(constraints);
        },
      };

  const detectorConstructCalls = [];
  const detectCalls = [];
  let BarcodeDetectorCtor;
  if ('BarcodeDetector' in opts) {
    BarcodeDetectorCtor = opts.BarcodeDetector;
  } else {
    const detectImpl = opts.detect || (() => Promise.resolve([]));
    BarcodeDetectorCtor = class FakeBarcodeDetector {
      constructor(config) {
        detectorConstructCalls.push(JSON.parse(JSON.stringify(config)));
      }
      detect(source) {
        detectCalls.push(source);
        return detectImpl(source, detectCalls.length);
      }
    };
    if (opts.supportedFormats !== undefined) {
      BarcodeDetectorCtor.getSupportedFormats = () => Promise.resolve(opts.supportedFormats);
    }
  }

  const doc = {
    hidden: false,
    visibilityState: 'visible',
    body: {},
    addEventListener(type, fn) { addListener(docListeners, type, fn); },
    removeEventListener(type, fn) { removeListener(docListeners, type, fn); },
    dispatch(type) { dispatch(docListeners, type); },
    listenerCount(type) { return docListeners.has(type) ? docListeners.get(type).size : 0; },
  };

  const nav = opts.noNavigator ? undefined : { mediaDevices };

  const win = {
    isSecureContext: opts.isSecureContext !== undefined ? opts.isSecureContext : true,
    navigator: nav,
    document: doc,
    BarcodeDetector: BarcodeDetectorCtor,
    MutationObserver: opts.noMutationObserver ? undefined : FakeMutationObserver,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    addEventListener(type, fn) { addListener(winListeners, type, fn); },
    removeEventListener(type, fn) { removeListener(winListeners, type, fn); },
    dispatch(type) { dispatch(winListeners, type); },
    listenerCount(type) { return winListeners.has(type) ? winListeners.get(type).size : 0; },
  };

  const context = {
    window: win,
    document: doc,
    navigator: nav,
    BarcodeDetector: BarcodeDetectorCtor,
    MutationObserver: win.MutationObserver,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    Promise,
    Error,
    Object,
    Array,
    String,
    Number,
    Boolean,
    isFinite,
  };

  vm.runInNewContext(scannerSource, context);

  return {
    scanner: win.ShapeFoodScanner,
    window: win,
    document: doc,
    timers,
    defaultStream,
    getUserMediaCalls,
    detectorConstructCalls,
    detectCalls,
    observers,
  };
}

/* 1. GTIN normalize() & key() --------------------------------------------------------------- */

test('normalize: aceita GTIN 8, 12, 13 e 14 válidos, remove espaços/hífens e preserva zeros iniciais', () => {
  const { scanner } = createSandbox();
  assert.equal(scanner.normalize('96385074'), '96385074');
  assert.equal(scanner.normalize('0123-4565'), '01234565');
  assert.equal(scanner.normalize('036000 291452'), '036000291452');
  assert.equal(scanner.normalize(' 789-1000 10010-3 '), '7891000100103');
  assert.equal(scanner.normalize('0012345678905'), '0012345678905');
  assert.equal(scanner.normalize('10012345678902'), '10012345678902');
  assert.equal(scanner.normalize('0000000000130'), '0000000000130'); // dígito verificador 0
});

test('normalize: rejeita números JS, dígitos alheios, todos zeros, tamanhos e verificadores inválidos', () => {
  const { scanner } = createSandbox();
  const invalid = [
    7891000100103,
    96385074,
    0,
    NaN,
    null,
    undefined,
    true,
    {},
    ['7891000100103'],
    new String('7891000100103'),
    '',
    '   ---  ',
    '00000000',
    '0000-0000',
    '000000000000',
    '0000000000000',
    '00000000000000',
    '7891000100104', // DV errado EAN-13
    '96385075',      // DV errado EAN-8
    '036000291453',  // DV errado UPC-A
    '10012345678903', // DV errado GTIN-14
    '0123456',       // 7 dígitos (UPC-E / inválido)
    '012345',        // 6 dígitos (UPC-E / inválido)
    '123456789',     // 9 dígitos
    '1234567890',    // 10 dígitos
    '12345678901',   // 11 dígitos
    '010012345678902', // 15 dígitos
    '789100010010a',
    '+7891000100103',
    '789.1000.100103',
    '７８９１０００１００１０３', // dígitos fullwidth
    '٧٨٩١٠٠٠١٠٠١٠٣', // dígitos árabe-índicos
  ];
  for (const input of invalid) {
    assert.equal(scanner.normalize(input), null, `esperava null para ${String(input)}`);
  }
});

test('key: retorna GTIN-14 canônico preenchido com zeros à esquerda ou null', () => {
  const { scanner } = createSandbox();
  assert.equal(scanner.key('96385074'), '00000096385074');
  assert.equal(scanner.key('036000-291452'), '00036000291452');
  assert.equal(scanner.key(' 789 1000 10010 3 '), '07891000100103');
  assert.equal(scanner.key('10012345678902'), '10012345678902');
  assert.equal(scanner.key('00000000'), null);
  assert.equal(scanner.key(7891000100103), null);
  assert.equal(scanner.key('7891000100104'), null);
});

/* 2. supported() & lazy initialization ------------------------------------------------------ */

test('supported: exige contexto seguro, BarcodeDetector e getUserMedia, sem iniciar câmera ao carregar', () => {
  const ok = createSandbox();
  assert.equal(ok.scanner.supported(), true);
  assert.equal(ok.getUserMediaCalls.length, 0);
  assert.equal(ok.detectorConstructCalls.length, 0);

  assert.equal(createSandbox({ isSecureContext: false }).scanner.supported(), false);
  assert.equal(createSandbox({ BarcodeDetector: undefined }).scanner.supported(), false);
  assert.equal(createSandbox({ noMediaDevices: true }).scanner.supported(), false);
  assert.equal(createSandbox({ noNavigator: true }).scanner.supported(), false);
});

/* 3. Camera lifecycle, formats, rate limiting, no duplicates -------------------------------- */

test('start: configura vídeo playsinline, prefere câmera traseira, ignora UPC-E/inválidos e chama onResult uma vez', async () => {
  let call = 0;
  const env = createSandbox({
    detect: () => {
      call += 1;
      if (call === 1) {
        return Promise.resolve([
          { format: 'upc_e', rawValue: '01234565' }, // deve ignorar formato upc_e mesmo com 8 dígitos
          { format: 'ean_13', rawValue: '7891000100104' }, // DV inválido
        ]);
      }
      return Promise.resolve([
        { format: 'ean_13', rawValue: ' 789-1000-10010-3 ' },
        { format: 'ean_8', rawValue: '96385074' }, // segundo resultado na mesma leitura não duplica
      ]);
    },
  });

  const video = makeFakeVideo();
  const results = [];
  const errors = [];

  const stop = env.scanner.start(video, (code) => results.push(code), (msg) => errors.push(msg));
  assert.equal(typeof stop, 'function');

  await env.timers.advance(0);
  assert.equal(env.getUserMediaCalls.length, 1);
  assert.deepEqual(env.getUserMediaCalls[0], {
    audio: false,
    video: { facingMode: { ideal: 'environment' } },
  });
  assert.deepEqual(env.detectorConstructCalls[0], {
    formats: ['ean_13', 'ean_8', 'upc_a'],
  });
  assert.equal(video.playsInline, true);
  assert.equal(video.getAttribute('playsinline'), '');
  assert.equal(video.muted, true);
  assert.equal(video.playCalls, 1);
  assert.equal(results.length, 0);

  await env.timers.advance(200);
  assert.deepEqual(results, ['7891000100103']);
  assert.deepEqual(errors, []);
  assert.equal(env.defaultStream.tracks[0].stopped, 1);
  assert.equal(video.srcObject, null);
  assert.equal(video.pauseCalls, 1);
  assert.equal(env.timers.activeCount(), 0);
  assert.equal(env.document.listenerCount('visibilitychange'), 0);
  assert.equal(env.window.listenerCount('pagehide'), 0);

  // stop extra após conclusão é idempotente e não gera eventos
  stop();
  stop();
  await env.timers.advance(50000);
  assert.deepEqual(results, ['7891000100103']);
  assert.deepEqual(errors, []);
});

test('start: não sobrepõe chamadas detect() enquanto leitura anterior está pendente', async () => {
  const d1 = createDeferred();
  const d2 = createDeferred();
  let n = 0;
  const env = createSandbox({
    detect: () => {
      n += 1;
      return n === 1 ? d1.promise : d2.promise;
    },
  });

  const video = makeFakeVideo();
  const results = [];
  const stop = env.scanner.start(video, (c) => results.push(c), () => {});

  await env.timers.advance(0);
  assert.equal(env.detectCalls.length, 1);

  // Avança vários intervalos enquanto d1 ainda não resolveu: não pode disparar detect() sobreposto
  await env.timers.advance(1000);
  assert.equal(env.detectCalls.length, 1);

  d1.resolve([]);
  await flushMicrotasks();
  assert.equal(env.detectCalls.length, 1);

  // Só agenda nova leitura após o intervalo
  await env.timers.advance(200);
  assert.equal(env.detectCalls.length, 2);

  d2.resolve([{ format: 'upc_a', rawValue: '036000291452' }]);
  await flushMicrotasks();
  assert.deepEqual(results, ['036000291452']);
  assert.equal(env.timers.activeCount(), 0);
  stop();
});

/* 4. Cancellation before permission & during detection -------------------------------------- */

test('stop antes da permissão da câmera: idempotente e encerra stream tardio sem emitir eventos', async () => {
  const perm = createDeferred();
  const lateStream = makeFakeStream(2);
  const env = createSandbox({
    getUserMedia: () => perm.promise,
  });

  const video = makeFakeVideo();
  const results = [];
  const errors = [];

  const stop = env.scanner.start(video, (c) => results.push(c), (e) => errors.push(e));
  assert.equal(env.getUserMediaCalls.length, 1);

  // Cancela imediatamente enquanto permissão ainda está pendente
  stop();
  stop();
  assert.equal(env.timers.activeCount(), 0);

  // Permissão resolve tarde com stream ativo
  perm.resolve(lateStream);
  await flushMicrotasks();

  assert.equal(lateStream.tracks[0].stopped, 1);
  assert.equal(lateStream.tracks[1].stopped, 1);
  assert.equal(video.srcObject, null);
  assert.equal(video.playCalls, 0);
  assert.deepEqual(results, []);
  assert.deepEqual(errors, []);
});

test('stop antes da permissão com rejeição tardia: não dispara onError', async () => {
  const perm = createDeferred();
  const env = createSandbox({
    getUserMedia: () => perm.promise,
  });

  const video = makeFakeVideo();
  const errors = [];
  const stop = env.scanner.start(video, () => {}, (e) => errors.push(e));
  stop();

  const denied = new Error('raw internal secret');
  denied.name = 'NotAllowedError';
  perm.reject(denied);
  await flushMicrotasks();

  assert.deepEqual(errors, []);
});

test('stop durante detecção em andamento: encerra tracks/timers e ignora resultado tardio', async () => {
  const pendingDetect = createDeferred();
  const env = createSandbox({
    detect: () => pendingDetect.promise,
  });

  const video = makeFakeVideo();
  const results = [];
  const errors = [];

  const stop = env.scanner.start(video, (c) => results.push(c), (e) => errors.push(e));
  await env.timers.advance(0);
  assert.equal(env.detectCalls.length, 1);

  stop();
  assert.equal(env.defaultStream.tracks[0].stopped, 1);
  assert.equal(video.srcObject, null);
  assert.equal(env.timers.activeCount(), 0);

  // Resultado válido chega tarde após stop()
  pendingDetect.resolve([{ format: 'ean_13', rawValue: '7891000100103' }]);
  await flushMicrotasks();
  await env.timers.advance(1000);

  assert.deepEqual(results, []);
  assert.deepEqual(errors, []);
});

/* 5. Visibility change, video removal, and 45s timeout -------------------------------------- */

test('encerramento automático ao ocultar página (visibilitychange)', async () => {
  const env = createSandbox();
  const video = makeFakeVideo();
  const results = [];
  const errors = [];

  env.scanner.start(video, (c) => results.push(c), (e) => errors.push(e));
  await env.timers.advance(0);
  assert.equal(env.defaultStream.tracks[0].stopped, 0);

  env.document.hidden = true;
  env.document.visibilityState = 'hidden';
  env.document.dispatch('visibilitychange');

  assert.equal(env.defaultStream.tracks[0].stopped, 1);
  assert.equal(video.srcObject, null);
  assert.equal(env.timers.activeCount(), 0);
  assert.deepEqual(results, []);
  assert.deepEqual(errors, []);
});

test('encerramento automático ao remover elemento video do DOM', async () => {
  const env = createSandbox();
  const video = makeFakeVideo();
  const results = [];
  const errors = [];

  env.scanner.start(video, (c) => results.push(c), (e) => errors.push(e));
  await env.timers.advance(0);
  assert.equal(env.observers.length, 1);

  video.isConnected = false;
  env.observers[0].trigger();

  assert.equal(env.defaultStream.tracks[0].stopped, 1);
  assert.equal(video.srcObject, null);
  assert.equal(env.timers.activeCount(), 0);
  assert.equal(env.observers[0].connected, false);
  assert.deepEqual(results, []);
  assert.deepEqual(errors, []);
});

test('timeout de 45s encerra captura, limpa timers e orienta digitar código manualmente', async () => {
  const env = createSandbox();
  const video = makeFakeVideo();
  const results = [];
  const errors = [];

  env.scanner.start(video, (c) => results.push(c), (e) => errors.push(e));
  await env.timers.advance(44999);
  assert.deepEqual(errors, []);
  assert.equal(env.defaultStream.tracks[0].stopped, 0);

  await env.timers.advance(1);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Tempo esgotado/i);
  assert.match(errors[0], /manualmente/i);
  assert.equal(env.defaultStream.tracks[0].stopped, 1);
  assert.equal(video.srcObject, null);
  assert.equal(env.timers.activeCount(), 0);
  assert.deepEqual(results, []);
});

/* 6. Errors, no camera, incompatible formats, fallback hook --------------------------------- */

test('erro de permissão negada chama onError curto em pt-BR sem vazar dados internos', async () => {
  const env = createSandbox({
    getUserMedia: () => {
      const err = new Error('SENSITIVE_DEVICE_ID_12345');
      err.name = 'NotAllowedError';
      return Promise.reject(err);
    },
  });

  const video = makeFakeVideo();
  const errors = [];
  env.scanner.start(video, () => {}, (msg) => errors.push(msg));
  await flushMicrotasks();

  assert.equal(errors.length, 1);
  assert.match(errors[0], /Permissão/i);
  assert.match(errors[0], /manualmente/i);
  assert.equal(errors[0].includes('SENSITIVE_DEVICE_ID_12345'), false);
  assert.equal(env.timers.activeCount(), 0);
});

test('sem câmera (NotFoundError) e navegador sem suporte chamam onError orientando entrada manual', async () => {
  const noCam = createSandbox({
    getUserMedia: () => {
      const err = new Error('device missing');
      err.name = 'NotFoundError';
      return Promise.reject(err);
    },
  });
  const errorsNoCam = [];
  noCam.scanner.start(makeFakeVideo(), () => {}, (msg) => errorsNoCam.push(msg));
  await flushMicrotasks();
  assert.equal(errorsNoCam.length, 1);
  assert.match(errorsNoCam[0], /Câmera/i);
  assert.match(errorsNoCam[0], /manualmente/i);
  assert.equal(noCam.timers.activeCount(), 0);

  const unsupported = createSandbox({ BarcodeDetector: undefined });
  const errorsUnsupported = [];
  const stop = unsupported.scanner.start(makeFakeVideo(), () => {}, (msg) => errorsUnsupported.push(msg));
  assert.equal(typeof stop, 'function');
  await flushMicrotasks();
  assert.equal(unsupported.getUserMediaCalls.length, 0);
  assert.equal(errorsUnsupported.length, 1);
  assert.match(errorsUnsupported[0], /manualmente/i);
});

test('formatos incompatíveis em getSupportedFormats falham sem pedir câmera', async () => {
  const env = createSandbox({
    supportedFormats: ['qr_code', 'upc_e'],
  });
  const errors = [];
  env.scanner.start(makeFakeVideo(), () => {}, (msg) => errors.push(msg));
  await flushMicrotasks();

  assert.equal(env.getUserMediaCalls.length, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /manualmente/i);
  assert.equal(env.timers.activeCount(), 0);
});

test('OverconstrainedError tenta fallback { audio: false, video: true } antes de falhar', async () => {
  let attempt = 0;
  const fallbackStream = makeFakeStream();
  const env = createSandbox({
    getUserMedia: () => {
      attempt += 1;
      if (attempt === 1) {
        const err = new Error('rear camera unavailable');
        err.name = 'OverconstrainedError';
        return Promise.reject(err);
      }
      return Promise.resolve(fallbackStream);
    },
    detect: () => Promise.resolve([{ format: 'ean_8', rawValue: '96385074' }]),
  });

  const results = [];
  env.scanner.start(makeFakeVideo(), (c) => results.push(c), () => {});
  await env.timers.advance(0);

  assert.equal(env.getUserMediaCalls.length, 2);
  assert.deepEqual(env.getUserMediaCalls[1], { audio: false, video: true });
  assert.deepEqual(results, ['96385074']);
  assert.equal(fallbackStream.tracks[0].stopped, 1);
});

test('detector apenas de QR usa o leitor EAN local uma única vez antes de pedir a câmera', async () => {
  const env = createSandbox({ supportedFormats: ['qr_code'] });
  const results = [], errors = [];
  let calls = 0;
  env.scanner.start(makeFakeVideo(), code => results.push(code), message => errors.push(message), {
    fallbackDetector() {
      assert.equal(env.getUserMediaCalls.length, 0);
      calls++;
      return { detect: async () => [{ format: 'ean_13', rawValue: '7891000100103' }] };
    },
  });
  await env.timers.advance(0);
  assert.equal(calls, 1);
  assert.equal(env.getUserMediaCalls.length, 1);
  assert.deepEqual(results, ['7891000100103']);
  assert.deepEqual(errors, []);
  assert.equal(env.defaultStream.tracks[0].stopped, 1);
});

test('camada aberta a detector externo de fallback via options.createDetector sem BarcodeDetector nativo', async () => {
  const env = createSandbox({ BarcodeDetector: undefined });
  assert.equal(env.scanner.supported(), false);

  const results = [];
  const errors = [];
  let requestedFormats = null;
  env.scanner.start(
    makeFakeVideo(),
    (code) => results.push(code),
    (msg) => errors.push(msg),
    {
      createDetector(formats) {
        requestedFormats = formats;
        return {
          detect: () => Promise.resolve([{ format: 'ean_13', rawValue: '7891000100103' }]),
        };
      },
    }
  );

  await env.timers.advance(0);
  assert.deepEqual(Array.from(requestedFormats), ['ean_13', 'ean_8', 'upc_a']);
  assert.deepEqual(results, ['7891000100103']);
  assert.deepEqual(errors, []);
  assert.equal(env.defaultStream.tracks[0].stopped, 1);
});

test('falha do detector em execução usa a mesma câmera e tenta o leitor local uma única vez', async () => {
  for (const asyncFailure of [true, false]) {
    const env = createSandbox({
      detect() {
        if (asyncFailure) return Promise.reject(new Error('unavailable'));
        throw new Error('unavailable');
      },
    });
    const results = [], errors = [];
    let calls = 0;
    const video = makeFakeVideo();
    env.scanner.start(video, code => results.push(code), message => errors.push(message), {
      fallbackDetector() {
        calls++;
        return { detect: async frame => {
          if (frame !== video || !asyncFailure) throw new Error('cannot read');
          return [{ format: 'ean_13', rawValue: '7891000100103' }];
        } };
      },
    });
    await env.timers.advance(50);
    assert.equal(calls, 1);
    assert.equal(env.getUserMediaCalls.length, 1);
    assert.deepEqual(results, asyncFailure ? ['7891000100103'] : []);
    assert.equal(errors.length, asyncFailure ? 0 : 1);
    assert.equal(env.defaultStream.tracks[0].stopped, 1);
    assert.equal(env.timers.activeCount(), 0);
  }
});

test('erro durante detect() encerra tracks, timers e chama onError uma vez', async () => {
  const env = createSandbox({
    detect: () => Promise.reject(new Error('decoder internal crash')),
  });

  const video = makeFakeVideo();
  const errors = [];
  env.scanner.start(video, () => {}, (msg) => errors.push(msg));
  await env.timers.advance(0);

  assert.equal(errors.length, 1);
  assert.match(errors[0], /manualmente/i);
  assert.equal(errors[0].includes('decoder internal crash'), false);
  assert.equal(env.defaultStream.tracks[0].stopped, 1);
  assert.equal(video.srcObject, null);
  assert.equal(env.timers.activeCount(), 0);
});
