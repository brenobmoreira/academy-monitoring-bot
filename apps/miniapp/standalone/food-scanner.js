// Standalone food barcode scanner (vanilla JS, no dependencies, no network).
// Exposes window.ShapeFoodScanner with GTIN validation and browser camera scanning.
(function (root) {
  'use strict';

  var FORMATS = Object.freeze(['ean_13', 'ean_8', 'upc_a']);
  var ALLOWED_FORMATS = Object.freeze({
    ean_13: true,
    ean_8: true,
    upc_a: true,
  });
  var DEFAULT_TIMEOUT_MS = 45000;
  var DEFAULT_INTERVAL_MS = 200;

  var MSG = Object.freeze({
    DENIED: 'Permissão da câmera negada. Digite o código manualmente.',
    INCOMPATIBLE: 'Câmera incompatível ou indisponível. Digite o código manualmente.',
    UNSUPPORTED: 'Leitor de câmera indisponível neste navegador. Digite o código manualmente.',
    TIMEOUT: 'Tempo esgotado para ler o código. Digite o código manualmente.',
    FAILED: 'Não foi possível ler pela câmera. Digite o código manualmente.',
  });

  function hasValidCheckDigit(digits) {
    var sum = 0;
    var weight = 3;
    for (var i = digits.length - 2; i >= 0; i--) {
      sum += (digits.charCodeAt(i) - 48) * weight;
      weight = weight === 3 ? 1 : 3;
    }
    var expected = (10 - (sum % 10)) % 10;
    return expected === (digits.charCodeAt(digits.length - 1) - 48);
  }

  function normalize(value) {
    if (typeof value !== 'string') return null;
    var digits = value.replace(/[\s-]+/g, '');
    var len = digits.length;
    if (len !== 8 && len !== 12 && len !== 13 && len !== 14) return null;
    if (!/^[0-9]+$/.test(digits)) return null;
    if (/^0+$/.test(digits)) return null;
    if (!hasValidCheckDigit(digits)) return null;
    return digits;
  }

  function key(value) {
    var norm = normalize(value);
    if (!norm) return null;
    return norm.length === 14 ? norm : ('00000000000000' + norm).slice(-14);
  }

  function getNavigator() {
    try {
      if (root && root.navigator) return root.navigator;
      if (typeof navigator !== 'undefined') return navigator;
    } catch (e) { /* ignore */ }
    return null;
  }

  function getDocument() {
    try {
      if (root && root.document) return root.document;
      if (typeof document !== 'undefined') return document;
    } catch (e) { /* ignore */ }
    return null;
  }

  function getBarcodeDetector() {
    try {
      if (root && typeof root.BarcodeDetector === 'function') return root.BarcodeDetector;
      if (typeof BarcodeDetector === 'function') return BarcodeDetector;
    } catch (e) { /* ignore */ }
    return null;
  }

  function getMediaDevices() {
    try {
      var nav = getNavigator();
      if (nav && nav.mediaDevices && typeof nav.mediaDevices.getUserMedia === 'function') {
        return nav.mediaDevices;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function isSecureContextActive() {
    try {
      return !!(root && root.isSecureContext === true);
    } catch (e) {
      return false;
    }
  }

  function supported() {
    return Boolean(isSecureContextActive() && getBarcodeDetector() && getMediaDevices());
  }

  function getMutationObserver() {
    try {
      if (root && typeof root.MutationObserver === 'function') return root.MutationObserver;
      if (typeof MutationObserver === 'function') return MutationObserver;
    } catch (e) { /* ignore */ }
    return null;
  }

  function scheduleTimer(fn, ms) {
    var setFn = (root && typeof root.setTimeout === 'function') ? root.setTimeout : setTimeout;
    return setFn(fn, ms);
  }

  function cancelTimer(id) {
    if (id === null || id === undefined) return;
    var clearFn = (root && typeof root.clearTimeout === 'function') ? root.clearTimeout : clearTimeout;
    try { clearFn(id); } catch (e) { /* ignore */ }
  }

  function isPageHidden(doc) {
    if (!doc) return false;
    try {
      return doc.hidden === true || doc.visibilityState === 'hidden';
    } catch (e) {
      return false;
    }
  }

  function isVideoDetached(video, doc) {
    if (!video || typeof video !== 'object') return true;
    try {
      if (typeof video.isConnected === 'boolean') return !video.isConnected;
      if (doc && typeof doc.contains === 'function' && typeof video.nodeType === 'number') {
        return !doc.contains(video);
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function stopStream(stream) {
    if (!stream || typeof stream.getTracks !== 'function') return;
    try {
      var tracks = stream.getTracks();
      if (Array.isArray(tracks) || (tracks && typeof tracks.length === 'number')) {
        for (var i = 0; i < tracks.length; i++) {
          try {
            if (tracks[i] && typeof tracks[i].stop === 'function') tracks[i].stop();
          } catch (e) { /* ignore */ }
        }
      }
    } catch (e) { /* ignore */ }
  }

  function extractValidGtin(barcodes) {
    if (!Array.isArray(barcodes)) return null;
    for (var i = 0; i < barcodes.length; i++) {
      var item = barcodes[i];
      if (!item || typeof item !== 'object') continue;
      if (typeof item.format === 'string' && item.format !== '') {
        if (!ALLOWED_FORMATS[item.format.toLowerCase()]) continue;
      }
      var code = normalize(item.rawValue);
      if (code) return code;
    }
    return null;
  }

  function mapErrorMessage(err) {
    if (err && err.__scannerCode) {
      if (err.__scannerCode === 'UNSUPPORTED') return MSG.UNSUPPORTED;
      if (err.__scannerCode === 'INCOMPATIBLE') return MSG.INCOMPATIBLE;
      if (err.__scannerCode === 'TIMEOUT') return MSG.TIMEOUT;
    }
    var name = (err && typeof err.name === 'string') ? err.name : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      return MSG.DENIED;
    }
    if (
      name === 'NotFoundError' ||
      name === 'DevicesNotFoundError' ||
      name === 'OverconstrainedError' ||
      name === 'ConstraintNotSatisfiedError' ||
      name === 'NotReadableError' ||
      name === 'TrackStartError' ||
      name === 'NotSupportedError' ||
      name === 'AbortError' ||
      name === 'TypeError'
    ) {
      return MSG.INCOMPATIBLE;
    }
    return MSG.FAILED;
  }

  function makeTaggedError(code) {
    var err = new Error(code);
    err.__scannerCode = code;
    return err;
  }

  function createNativeDetector() {
    var DetectorCtor = getBarcodeDetector();
    if (!DetectorCtor) {
      return { syncError: makeTaggedError('UNSUPPORTED') };
    }
    if (typeof DetectorCtor.getSupportedFormats === 'function') {
      var promise;
      try {
        promise = Promise.resolve(DetectorCtor.getSupportedFormats()).then(function (available) {
          var list = Array.isArray(available) ? available : [];
          var compatible = FORMATS.filter(function (fmt) { return list.indexOf(fmt) !== -1; });
          if (!compatible.length) throw makeTaggedError('INCOMPATIBLE');
          return new DetectorCtor({ formats: compatible });
        });
      } catch (e) {
        return { syncError: makeTaggedError('INCOMPATIBLE') };
      }
      return { promise: promise };
    }
    try {
      return { detector: new DetectorCtor({ formats: FORMATS.slice() }) };
    } catch (e) {
      return { syncError: makeTaggedError('INCOMPATIBLE') };
    }
  }

  function configureVideoElement(video, stream) {
    try { video.muted = true; } catch (e) { /* ignore */ }
    try { video.playsInline = true; } catch (e) { /* ignore */ }
    try { video.autoplay = true; } catch (e) { /* ignore */ }
    if (typeof video.setAttribute === 'function') {
      try { video.setAttribute('playsinline', ''); } catch (e) { /* ignore */ }
      try { video.setAttribute('webkit-playsinline', ''); } catch (e) { /* ignore */ }
      try { video.setAttribute('muted', ''); } catch (e) { /* ignore */ }
    }
    video.srcObject = stream;
  }

  function start(video, onResult, onError, options) {
    var opts = (options && typeof options === 'object') ? options : {};
    var customCreateDetector = typeof opts.createDetector === 'function' ? opts.createDetector : null;
    var fallbackReady = !customCreateDetector && typeof opts.fallbackDetector === 'function';
    var timeoutMs = (typeof opts.timeoutMs === 'number' && isFinite(opts.timeoutMs) && opts.timeoutMs > 0)
      ? opts.timeoutMs
      : DEFAULT_TIMEOUT_MS;
    var intervalMs = (typeof opts.intervalMs === 'number' && isFinite(opts.intervalMs) && opts.intervalMs > 0)
      ? opts.intervalMs
      : DEFAULT_INTERVAL_MS;

    var doc = getDocument();
    var stopped = false;
    var activeStream = null;
    var timeoutId = null;
    var loopTimerId = null;
    var inFlight = false;
    var observer = null;
    var listeningVisibility = false;
    var listeningPageHide = false;

    function onVisibilityChange() {
      if (isPageHidden(doc)) cleanup();
    }

    function onPageHide() {
      cleanup();
    }

    function cleanup() {
      if (stopped) return;
      stopped = true;

      if (timeoutId !== null) {
        cancelTimer(timeoutId);
        timeoutId = null;
      }
      if (loopTimerId !== null) {
        cancelTimer(loopTimerId);
        loopTimerId = null;
      }
      if (listeningVisibility && doc && typeof doc.removeEventListener === 'function') {
        try { doc.removeEventListener('visibilitychange', onVisibilityChange); } catch (e) { /* ignore */ }
        listeningVisibility = false;
      }
      if (listeningPageHide && root && typeof root.removeEventListener === 'function') {
        try { root.removeEventListener('pagehide', onPageHide); } catch (e) { /* ignore */ }
        listeningPageHide = false;
      }
      if (observer) {
        try { observer.disconnect(); } catch (e) { /* ignore */ }
        observer = null;
      }
      if (activeStream) {
        var s = activeStream;
        activeStream = null;
        stopStream(s);
      }
      if (video && typeof video === 'object') {
        try {
          if (typeof video.pause === 'function') video.pause();
        } catch (e) { /* ignore */ }
        try {
          if (video.srcObject) video.srcObject = null;
        } catch (e) { /* ignore */ }
      }
    }

    function fail(message) {
      if (stopped) return;
      cleanup();
      if (typeof onError === 'function') {
        try { onError(message); } catch (e) { /* ignore */ }
      }
    }

    function succeed(code) {
      if (stopped) return;
      cleanup();
      if (typeof onResult === 'function') {
        try { onResult(code); } catch (e) { /* ignore */ }
      }
    }

    function failAsync(message) {
      Promise.resolve().then(function () {
        fail(message);
      });
    }

    if (!video || typeof video !== 'object' || isVideoDetached(video, doc)) {
      failAsync(MSG.INCOMPATIBLE);
      return cleanup;
    }

    var mediaDevices = getMediaDevices();
    var canStart = customCreateDetector
      ? Boolean(isSecureContextActive() && mediaDevices)
      : supported();

    if (!canStart) {
      failAsync(MSG.UNSUPPORTED);
      return cleanup;
    }

    if (isPageHidden(doc)) {
      cleanup();
      return cleanup;
    }

    // Bind lifecycle guards and hard 45s timeout immediately.
    if (doc && typeof doc.addEventListener === 'function') {
      try {
        doc.addEventListener('visibilitychange', onVisibilityChange);
        listeningVisibility = true;
      } catch (e) { /* ignore */ }
    }
    if (root && typeof root.addEventListener === 'function') {
      try {
        root.addEventListener('pagehide', onPageHide);
        listeningPageHide = true;
      } catch (e) { /* ignore */ }
    }
    var MO = getMutationObserver();
    if (MO && doc) {
      var observeRoot = doc.body || doc.documentElement || null;
      if (observeRoot) {
        try {
          observer = new MO(function () {
            if (isVideoDetached(video, doc)) cleanup();
          });
          observer.observe(observeRoot, { childList: true, subtree: true });
        } catch (e) {
          observer = null;
        }
      }
    }

    timeoutId = scheduleTimer(function () {
      timeoutId = null;
      fail(MSG.TIMEOUT);
    }, timeoutMs);

    function requestStream() {
      var preferred = { audio: false, video: { facingMode: { ideal: 'environment' } } };
      var p;
      try {
        p = mediaDevices.getUserMedia(preferred);
      } catch (err) {
        return Promise.reject(err);
      }
      return Promise.resolve(p).catch(function (err) {
        if (stopped) throw err;
        var name = err && err.name;
        if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
          try {
            return Promise.resolve(mediaDevices.getUserMedia({ audio: false, video: true }));
          } catch (fallbackErr) {
            return Promise.reject(fallbackErr);
          }
        }
        throw err;
      });
    }

    function startScanLoop(detector) {
      // Some browsers advertise EAN but reject the first actual frame.
      // Reuse this stream and the original timeout. Switch at most once.
      function detectorFailed() {
        inFlight = false;
        if (stopped) return;
        if (isPageHidden(doc) || isVideoDetached(video, doc)) { cleanup(); return; }
        if (fallbackReady) {
          fallbackReady = false;
          try {
            detector = opts.fallbackDetector(FORMATS.slice());
            if (detector && typeof detector.detect === 'function') { scheduleNext(0); return; }
          } catch (err) { /* fall through to manual entry */ }
        }
        fail(MSG.FAILED);
      }

      function scheduleNext(delay) {
        if (stopped) return;
        loopTimerId = scheduleTimer(tick, delay);
      }

      function tick() {
        loopTimerId = null;
        if (stopped || inFlight) return;
        if (isPageHidden(doc) || isVideoDetached(video, doc)) {
          cleanup();
          return;
        }
        if (typeof video.readyState === 'number' && video.readyState < 2) {
          scheduleNext(intervalMs);
          return;
        }

        inFlight = true;
        var detectPromise;
        try {
          detectPromise = detector.detect(video);
        } catch (err) {
          detectorFailed();
          return;
        }

        Promise.resolve(detectPromise).then(function (barcodes) {
          inFlight = false;
          if (stopped) return;
          if (isPageHidden(doc) || isVideoDetached(video, doc)) {
            cleanup();
            return;
          }
          var code = extractValidGtin(barcodes);
          if (code) {
            succeed(code);
            return;
          }
          scheduleNext(intervalMs);
        }, detectorFailed);
      }

      scheduleNext(0);
    }

    function attachAndScan(detector, stream) {
      if (stopped || isPageHidden(doc) || isVideoDetached(video, doc)) {
        stopStream(stream);
        cleanup();
        return;
      }

      activeStream = stream;
      try {
        configureVideoElement(video, stream);
      } catch (err) {
        fail(mapErrorMessage(err));
        return;
      }

      var playResult;
      try {
        playResult = typeof video.play === 'function' ? video.play() : null;
      } catch (err) {
        fail(mapErrorMessage(err));
        return;
      }

      Promise.resolve(playResult).then(function () {
        if (stopped || isPageHidden(doc) || isVideoDetached(video, doc)) {
          cleanup();
          return;
        }
        startScanLoop(detector);
      }, function (err) {
        if (stopped) return;
        fail(mapErrorMessage(err));
      });
    }

    function launchWithDetector(detector) {
      if (stopped) return;
      if (!detector || typeof detector.detect !== 'function') {
        fail(MSG.INCOMPATIBLE);
        return;
      }
      requestStream().then(function (stream) {
        attachAndScan(detector, stream);
      }, function (err) {
        if (stopped) return;
        fail(mapErrorMessage(err));
      });
    }

    if (customCreateDetector) {
      var customResult;
      try {
        customResult = customCreateDetector(FORMATS.slice());
      } catch (err) {
        failAsync(mapErrorMessage(err));
        return cleanup;
      }
      if (customResult && typeof customResult.then === 'function') {
        customResult.then(launchWithDetector, function (err) {
          if (stopped) return;
          fail(mapErrorMessage(err));
        });
      } else {
        launchWithDetector(customResult);
      }
      return cleanup;
    }

    function fallback(err) {
      if (stopped) return;
      if (!fallbackReady) { failAsync(mapErrorMessage(err)); return; }
      fallbackReady = false;
      // Detector present but missing EAN formats. Borrow the same camera lifecycle.
      try {
        launchWithDetector(opts.fallbackDetector(FORMATS.slice()));
      } catch (error) { failAsync(mapErrorMessage(error)); }
    }
    var nativeInit = createNativeDetector();
    if (nativeInit.syncError) {
      fallback(nativeInit.syncError);
      return cleanup;
    }
    if (nativeInit.promise) {
      nativeInit.promise.then(launchWithDetector, fallback);
    } else {
      launchWithDetector(nativeInit.detector);
    }

    return cleanup;
  }

  var api = {
    FORMATS: FORMATS,
    normalize: normalize,
    key: key,
    supported: supported,
    start: start,
  };

  if (root && typeof root === 'object') {
    root.ShapeFoodScanner = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
