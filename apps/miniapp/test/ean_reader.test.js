'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const readerSource = fs.readFileSync(
  path.join(__dirname, '..', 'standalone', 'ean-reader.js'),
  'utf8'
);

// Bit patterns for synthetic barcode rendering (independent test encoder).
const L_BITS = [
  '0001101', '0011001', '0010011', '0111101', '0100011',
  '0110001', '0101111', '0111011', '0110111', '0001011',
];
const G_BITS = [
  '0100111', '0110011', '0011011', '0100001', '0011101',
  '0111001', '0000101', '0010001', '0001001', '0010111',
];
const R_BITS = [
  '1110010', '1100110', '1101100', '1000010', '1011100',
  '1001110', '1010000', '1000100', '1001000', '1110100',
];
const PARITY = [
  'LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG',
  'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL',
];

function computeCheckDigit(prefix) {
  let sum = 0;
  let weight = 3;
  for (let i = prefix.length - 1; i >= 0; i--) {
    sum += (prefix.charCodeAt(i) - 48) * weight;
    weight = weight === 3 ? 1 : 3;
  }
  return String((10 - (sum % 10)) % 10);
}

function makeEan13(prefix12) {
  return prefix12 + computeCheckDigit(prefix12);
}

function makeEan8(prefix7) {
  return prefix7 + computeCheckDigit(prefix7);
}

function encodeEan13Bits(code13) {
  const first = code13.charCodeAt(0) - 48;
  const par = PARITY[first];
  let bits = '101';
  for (let i = 0; i < 6; i++) {
    const d = code13.charCodeAt(i + 1) - 48;
    bits += par[i] === 'L' ? L_BITS[d] : G_BITS[d];
  }
  bits += '01010';
  for (let i = 0; i < 6; i++) {
    const d = code13.charCodeAt(i + 7) - 48;
    bits += R_BITS[d];
  }
  bits += '101';
  return bits;
}

function encodeEan8Bits(code8) {
  let bits = '101';
  for (let i = 0; i < 4; i++) {
    bits += L_BITS[code8.charCodeAt(i) - 48];
  }
  bits += '01010';
  for (let i = 0; i < 4; i++) {
    bits += R_BITS[code8.charCodeAt(i + 4) - 48];
  }
  bits += '101';
  return bits;
}

// Deterministic PRNG (Mulberry32) so tests are 100% reproducible.
function makeRng(seed) {
  let s = seed >>> 0;
  return function next() {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Renders a barcode bitstring into an RGBA buffer with realistic subpixel
 * sampling (non-integer module widths), optional rotation, noise, low contrast,
 * lighting gradient, upside-down flip, and custom quiet zone margins.
 */
function renderBarcodeImage(bits, opts = {}) {
  const width = opts.width || 420;
  const height = opts.height || 120;
  const moduleWidth = opts.moduleWidth || 3.0;
  const dark = opts.dark !== undefined ? opts.dark : 18;
  const light = opts.light !== undefined ? opts.light : 238;
  const angleDeg = opts.angleDeg || 0;
  const noiseAmp = opts.noiseAmp || 0;
  const gradient = opts.gradient || 0;
  const inverted = Boolean(opts.inverted);
  const quietLeft = opts.quietLeft !== undefined ? opts.quietLeft : 11;
  const quietRight = opts.quietRight !== undefined ? opts.quietRight : 11;
  const barHeightFrac = opts.barHeightFrac !== undefined ? opts.barHeightFrac : 0.72;
  const seed = opts.seed !== undefined ? opts.seed : 12345;
  const noQuietFill = opts.noQuietFill || null; // optional 'bars' outside quiet zone

  const bitStr = inverted ? bits.split('').reverse().join('') : bits;
  const totalModules = bitStr.length;
  const barcodePxWidth = totalModules * moduleWidth;
  const barHalfH = (height * barHeightFrac) / 2;
  const cx = opts.cx !== undefined ? opts.cx : width / 2;
  const cy = opts.cy !== undefined ? opts.cy : height / 2;
  const rad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  const rgba = new Uint8ClampedArray(width * height * 4);
  const rng = makeRng(seed);

  // 4x horizontal supersampling for realistic anti-aliasing at fractional scales.
  const subSamples = [-0.375, -0.125, 0.125, 0.375];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let accum = 0;
      for (let s = 0; s < subSamples.length; s++) {
        const dx = (x + subSamples[s]) - cx;
        const dy = y - cy;
        const rx = dx * cosA + dy * sinA;
        const ry = -dx * sinA + dy * cosA;

        let isBar = false;
        if (Math.abs(ry) <= barHalfH) {
          const modPos = (rx + barcodePxWidth / 2) / moduleWidth;
          if (modPos >= 0 && modPos < totalModules) {
            isBar = bitStr[Math.floor(modPos)] === '1';
          } else if (noQuietFill === 'dark') {
            if (modPos < -quietLeft || modPos >= totalModules + quietRight) {
              isBar = true;
            }
          }
        }
        accum += isBar ? dark : light;
      }

      let val = accum / subSamples.length;
      if (gradient !== 0) {
        val += gradient * ((x / (width - 1)) - 0.5);
      }
      if (noiseAmp > 0) {
        val += (rng() * 2 - 1) * noiseAmp;
      }
      if (val < 0) val = 0;
      if (val > 255) val = 255;

      const idx = (y * width + x) * 4;
      rgba[idx] = val;
      rgba[idx + 1] = val;
      rgba[idx + 2] = val;
      rgba[idx + 3] = 255;
    }
  }

  return { data: rgba, width, height };
}

function loadReader(envOverrides = {}) {
  const forbiddenCalls = [];
  const sandbox = {
    Math,
    Number,
    String,
    Array,
    Object,
    Promise,
    Error,
    Float32Array,
    Int32Array,
    Uint8ClampedArray,
    Date,
    isFinite,
    setTimeout: () => { forbiddenCalls.push('setTimeout'); return 0; },
    setInterval: () => { forbiddenCalls.push('setInterval'); return 0; },
    requestAnimationFrame: () => { forbiddenCalls.push('requestAnimationFrame'); return 0; },
    addEventListener: () => { forbiddenCalls.push('addEventListener'); },
    fetch: () => { forbiddenCalls.push('fetch'); throw new Error('no network'); },
    ...envOverrides,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readerSource, sandbox, { filename: 'ean-reader.js' });
  return {
    ShapeEanReader: sandbox.ShapeEanReader,
    forbiddenCalls,
  };
}

function makeMockCanvasFactory(frameProvider) {
  return function createCanvas() {
    const canvas = {
      width: 0,
      height: 0,
      getContext(type) {
        if (type !== '2d') return null;
        return {
          drawImage(video, sx, sy, sw, sh, dx, dy, dw, dh) {
            if (video && video._throwOnDraw) {
              throw new Error('SecurityError: tainted canvas');
            }
            canvas._lastDraw = { sx, sy, sw, sh, dx, dy, dw, dh };
          },
          getImageData(x, y, w, h) {
            const frame = typeof frameProvider === 'function'
              ? frameProvider(w, h)
              : frameProvider;
            if (!frame) return null;
            return { data: frame.data, width: frame.width, height: frame.height };
          },
        };
      },
    };
    return canvas;
  };
}

// Fictional test codes (not real user or product data).
const FICTIONAL_EAN13 = makeEan13('590123412345'); // 5901234123457
const FICTIONAL_EAN13_ALT = makeEan13('789456123012'); // different valid EAN-13
const FICTIONAL_UPCA_12 = '036000291452'; // valid 12-digit UPC-A -> EAN-13 '0036000291452'
const FICTIONAL_UPCA_AS_EAN13 = '0' + FICTIONAL_UPCA_12;
const FICTIONAL_EAN8 = makeEan8('9638507'); // 96385074

function toPlain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('exposes ShapeEanReader IIFE without timers, network, or global listeners', () => {
  const { ShapeEanReader, forbiddenCalls } = loadReader();
  assert.equal(typeof ShapeEanReader, 'object');
  assert.equal(typeof ShapeEanReader.create, 'function');
  assert.equal(typeof ShapeEanReader.decodeFrame, 'function');
  assert.equal(typeof ShapeEanReader.decodeScanline, 'function');
  assert.equal(typeof ShapeEanReader.hasValidCheckDigit, 'function');
  assert.deepEqual(toPlain(ShapeEanReader.FORMATS), ['ean_13', 'ean_8']);
  assert.deepEqual(forbiddenCalls, []);
});

test('decodes valid EAN-13, UPC-A (as 0-prefixed EAN-13), and EAN-8 frames', () => {
  const { ShapeEanReader } = loadReader();

  const img13 = renderBarcodeImage(encodeEan13Bits(FICTIONAL_EAN13), {
    width: 420,
    height: 120,
    moduleWidth: 3.0,
  });
  const res13 = ShapeEanReader.decodeFrame(img13.data, img13.width, img13.height);
  assert.ok(res13);
  assert.equal(res13.rawValue, FICTIONAL_EAN13);
  assert.equal(res13.format, 'ean_13');
  assert.ok(res13.votes >= 3);

  const imgUpc = renderBarcodeImage(encodeEan13Bits(FICTIONAL_UPCA_AS_EAN13), {
    width: 420,
    height: 120,
    moduleWidth: 3.0,
  });
  const resUpc = ShapeEanReader.decodeFrame(imgUpc.data, imgUpc.width, imgUpc.height);
  assert.ok(resUpc);
  assert.equal(resUpc.rawValue, FICTIONAL_UPCA_AS_EAN13);
  assert.equal(resUpc.format, 'ean_13');

  const img8 = renderBarcodeImage(encodeEan8Bits(FICTIONAL_EAN8), {
    width: 340,
    height: 110,
    moduleWidth: 3.0,
  });
  const res8 = ShapeEanReader.decodeFrame(img8.data, img8.width, img8.height);
  assert.ok(res8);
  assert.equal(res8.rawValue, FICTIONAL_EAN8);
  assert.equal(res8.format, 'ean_8');
});

test('handles non-integer (fractional) module scales accurately', () => {
  const { ShapeEanReader } = loadReader();
  const scales = [1.73, 2.37, 3.65, 4.19];
  for (const modW of scales) {
    const w = Math.max(320, Math.ceil(modW * 125));
    const img = renderBarcodeImage(encodeEan13Bits(FICTIONAL_EAN13), {
      width: w,
      height: 110,
      moduleWidth: modW,
    });
    const res = ShapeEanReader.decodeFrame(img.data, img.width, img.height);
    assert.ok(res, `expected decode at fractional scale ${modW}`);
    assert.equal(res.rawValue, FICTIONAL_EAN13);
    assert.equal(res.format, 'ean_13');
  }
});

test('decodes upside-down (180-degree inverted) EAN-13 and EAN-8 barcodes', () => {
  const { ShapeEanReader } = loadReader();

  const img13Inv = renderBarcodeImage(encodeEan13Bits(FICTIONAL_EAN13), {
    width: 440,
    height: 120,
    moduleWidth: 3.15,
    inverted: true,
  });
  const res13 = ShapeEanReader.decodeFrame(img13Inv.data, img13Inv.width, img13Inv.height);
  assert.ok(res13);
  assert.equal(res13.rawValue, FICTIONAL_EAN13);
  assert.equal(res13.format, 'ean_13');

  const img8Inv = renderBarcodeImage(encodeEan8Bits(FICTIONAL_EAN8), {
    width: 340,
    height: 110,
    moduleWidth: 2.85,
    inverted: true,
  });
  const res8 = ShapeEanReader.decodeFrame(img8Inv.data, img8Inv.width, img8Inv.height);
  assert.ok(res8);
  assert.equal(res8.rawValue, FICTIONAL_EAN8);
  assert.equal(res8.format, 'ean_8');
});

test('handles noise and uneven lighting gradient, and rejects pure noise', () => {
  const { ShapeEanReader } = loadReader();

  const noisyValid = renderBarcodeImage(encodeEan13Bits(FICTIONAL_EAN13), {
    width: 460,
    height: 120,
    moduleWidth: 3.3,
    dark: 40,
    light: 215,
    noiseAmp: 26,
    gradient: 55,
    seed: 98765,
  });
  const resValid = ShapeEanReader.decodeFrame(noisyValid.data, noisyValid.width, noisyValid.height);
  assert.ok(resValid);
  assert.equal(resValid.rawValue, FICTIONAL_EAN13);
  assert.equal(resValid.format, 'ean_13');

  // Pure random noise must fail-safe to null.
  const w = 400;
  const h = 100;
  const pureNoise = new Uint8ClampedArray(w * h * 4);
  const rng = makeRng(424242);
  for (let i = 0; i < pureNoise.length; i += 4) {
    const v = Math.floor(rng() * 256);
    pureNoise[i] = v;
    pureNoise[i + 1] = v;
    pureNoise[i + 2] = v;
    pureNoise[i + 3] = 255;
  }
  assert.equal(ShapeEanReader.decodeFrame(pureNoise, w, h), null);
});

test('handles low contrast barcodes and rejects near-zero contrast', () => {
  const { ShapeEanReader } = loadReader();

  // Low contrast: only 32 luminance levels difference (98 vs 130).
  const lowContrast = renderBarcodeImage(encodeEan13Bits(FICTIONAL_EAN13), {
    width: 420,
    height: 120,
    moduleWidth: 3.1,
    dark: 98,
    light: 130,
  });
  const resLow = ShapeEanReader.decodeFrame(lowContrast.data, lowContrast.width, lowContrast.height);
  assert.ok(resLow);
  assert.equal(resLow.rawValue, FICTIONAL_EAN13);
  assert.equal(resLow.format, 'ean_13');

  // Near-zero contrast (difference of 4 levels) must be rejected.
  const flatContrast = renderBarcodeImage(encodeEan13Bits(FICTIONAL_EAN13), {
    width: 420,
    height: 120,
    moduleWidth: 3.1,
    dark: 124,
    light: 128,
  });
  assert.equal(ShapeEanReader.decodeFrame(flatContrast.data, flatContrast.width, flatContrast.height), null);
});

test('handles slight camera tilt (rotation)', () => {
  const { ShapeEanReader } = loadReader();

  for (const angle of [5, -7, 9]) {
    const tilted = renderBarcodeImage(encodeEan13Bits(FICTIONAL_EAN13), {
      width: 460,
      height: 140,
      moduleWidth: 3.1,
      angleDeg: angle,
      barHeightFrac: 0.72,
    });
    const res = ShapeEanReader.decodeFrame(tilted.data, tilted.width, tilted.height);
    assert.ok(res, `expected decode at tilt ${angle} deg`);
    assert.equal(res.rawValue, FICTIONAL_EAN13);
    assert.equal(res.format, 'ean_13');
  }
});

test('rejects invalid check digits, all-zero codes, broken guards, and missing quiet zones', () => {
  const { ShapeEanReader } = loadReader();

  // Wrong check digit (last digit incremented by 1 mod 10).
  const wrongLast = String(((FICTIONAL_EAN13.charCodeAt(12) - 48) + 1) % 10);
  const badCheck13 = FICTIONAL_EAN13.slice(0, 12) + wrongLast;
  const imgBadCheck = renderBarcodeImage(encodeEan13Bits(badCheck13), {
    width: 420,
    height: 120,
    moduleWidth: 3.0,
  });
  assert.equal(ShapeEanReader.decodeFrame(imgBadCheck.data, imgBadCheck.width, imgBadCheck.height), null);

  // All-zero EAN-13 has check digit 0 mathematically, but must be rejected.
  const imgAllZero = renderBarcodeImage(encodeEan13Bits('0000000000000'), {
    width: 420,
    height: 120,
    moduleWidth: 3.0,
  });
  assert.equal(ShapeEanReader.decodeFrame(imgAllZero.data, imgAllZero.width, imgAllZero.height), null);

  // Corrupted center guard (01010 -> 01110).
  const validBits = encodeEan13Bits(FICTIONAL_EAN13);
  const brokenGuardBits = validBits.slice(0, 45) + '01110' + validBits.slice(50);
  const imgBrokenGuard = renderBarcodeImage(brokenGuardBits, {
    width: 420,
    height: 120,
    moduleWidth: 3.0,
  });
  assert.equal(ShapeEanReader.decodeFrame(imgBrokenGuard.data, imgBrokenGuard.width, imgBrokenGuard.height), null);

  // Corrupted digit pattern (invalid bar run inside a digit: 7 consecutive dark modules).
  const corruptedDigitBits = validBits.slice(0, 10) + '1111111' + validBits.slice(17);
  const imgCorruptDigit = renderBarcodeImage(corruptedDigitBits, {
    width: 420,
    height: 120,
    moduleWidth: 3.0,
  });
  assert.equal(ShapeEanReader.decodeFrame(imgCorruptDigit.data, imgCorruptDigit.width, imgCorruptDigit.height), null);

  // Missing quiet zones (dark fill touching outer guards directly).
  const imgNoQuiet = renderBarcodeImage(validBits, {
    width: 420,
    height: 120,
    moduleWidth: 3.0,
    quietLeft: 0.5,
    quietRight: 0.5,
    noQuietFill: 'dark',
  });
  assert.equal(ShapeEanReader.decodeFrame(imgNoQuiet.data, imgNoQuiet.width, imgNoQuiet.height), null);
});

test('rejects blank frames, invalid buffers, and ambiguous multi-code frames', () => {
  const { ShapeEanReader } = loadReader();

  // Blank white, blank black, blank gray.
  for (const fill of [0, 128, 255]) {
    const blank = new Uint8ClampedArray(320 * 80 * 4);
    blank.fill(fill);
    assert.equal(ShapeEanReader.decodeFrame(blank, 320, 80), null);
  }

  // Invalid inputs to decodeFrame.
  assert.equal(ShapeEanReader.decodeFrame(null, 320, 80), null);
  assert.equal(ShapeEanReader.decodeFrame(new Uint8ClampedArray(10), 320, 80), null);
  assert.equal(ShapeEanReader.decodeFrame(new Uint8ClampedArray(320 * 80 * 4), 0, 80), null);
  assert.equal(ShapeEanReader.decodeFrame(new Uint8ClampedArray(320 * 80 * 4), NaN, 80), null);

  // Ambiguous frame: top half has code A, bottom half has code B -> fail-safe null.
  const imgA = renderBarcodeImage(encodeEan13Bits(FICTIONAL_EAN13), {
    width: 420,
    height: 120,
    moduleWidth: 3.0,
    barHeightFrac: 0.95,
  });
  const imgB = renderBarcodeImage(encodeEan13Bits(FICTIONAL_EAN13_ALT), {
    width: 420,
    height: 120,
    moduleWidth: 3.0,
    barHeightFrac: 0.95,
  });
  const mixed = new Uint8ClampedArray(420 * 120 * 4);
  const halfBytes = 420 * 60 * 4;
  mixed.set(imgA.data.subarray(0, halfBytes), 0);
  mixed.set(imgB.data.subarray(halfBytes), halfBytes);
  assert.equal(ShapeEanReader.decodeFrame(mixed, 420, 120), null);

  // Insufficient line agreement: only 1 row has barcode, rest is blank -> null.
  const singleRow = new Uint8ClampedArray(420 * 120 * 4);
  singleRow.fill(240);
  const midRow = 60;
  singleRow.set(
    imgA.data.subarray(midRow * 420 * 4, (midRow + 1) * 420 * 4),
    midRow * 420 * 4
  );
  assert.equal(ShapeEanReader.decodeFrame(singleRow, 420, 120), null);
});

test('create().detect(video) enforces multi-frame stability, respects pauses, and handles invalid video safely', async () => {
  let fakeNow = 1000;
  let currentFrame = null;

  const { ShapeEanReader, forbiddenCalls } = loadReader();
  const detector = ShapeEanReader.create({
    now: () => fakeNow,
    createCanvas: makeMockCanvasFactory(() => currentFrame),
  });

  const fakeVideo = { readyState: 4, videoWidth: 420, videoHeight: 330 };

  // Invalid video states must return [] safely without throwing.
  assert.deepEqual(toPlain(await detector.detect(null)), []);
  assert.deepEqual(toPlain(await detector.detect({})), []);
  assert.deepEqual(toPlain(await detector.detect({ readyState: 1, videoWidth: 420, videoHeight: 330 })), []);
  assert.deepEqual(toPlain(await detector.detect({ readyState: 4, videoWidth: 0, videoHeight: 330 })), []);
  assert.deepEqual(toPlain(await detector.detect({ readyState: 4, videoWidth: 420, videoHeight: 330, _throwOnDraw: true })), []);

  // Build valid frame matching the ROI target dimensions computed for 420x330 -> targetW=420, roiH=119, targetH=119.
  const frameA = renderBarcodeImage(encodeEan13Bits(FICTIONAL_EAN13), {
    width: 420,
    height: 119,
    moduleWidth: 3.0,
  });
  const frameB = renderBarcodeImage(encodeEan13Bits(FICTIONAL_EAN13_ALT), {
    width: 420,
    height: 119,
    moduleWidth: 3.0,
  });

  // First detection of A: not stable yet -> [].
  currentFrame = frameA;
  fakeNow = 2000;
  assert.deepEqual(toPlain(await detector.detect(fakeVideo)), []);

  // Second consecutive detection of A within gap -> stable result!
  fakeNow = 2200;
  const hitA = await detector.detect(fakeVideo);
  assert.deepEqual(toPlain(hitA), [{ rawValue: FICTIONAL_EAN13, format: 'ean_13' }]);

  // Long pause (> 2500ms) resets stability -> first frame after pause returns [].
  fakeNow = 6000;
  assert.deepEqual(toPlain(await detector.detect(fakeVideo)), []);

  // Next frame shortly after pause stabilizes again.
  fakeNow = 6200;
  assert.deepEqual(toPlain(await detector.detect(fakeVideo)), [{ rawValue: FICTIONAL_EAN13, format: 'ean_13' }]);

  // Switching to code B resets stability (does not mix A and B).
  currentFrame = frameB;
  fakeNow = 6400;
  assert.deepEqual(toPlain(await detector.detect(fakeVideo)), []);
  fakeNow = 6600;
  assert.deepEqual(toPlain(await detector.detect(fakeVideo)), [{ rawValue: FICTIONAL_EAN13_ALT, format: 'ean_13' }]);

  // Blank frame resets stability.
  currentFrame = { data: new Uint8ClampedArray(420 * 119 * 4).fill(255), width: 420, height: 119 };
  fakeNow = 6800;
  assert.deepEqual(toPlain(await detector.detect(fakeVideo)), []);

  // First frame of B again after blank must not immediately fire.
  currentFrame = frameB;
  fakeNow = 7000;
  assert.deepEqual(toPlain(await detector.detect(fakeVideo)), []);

  // No timers, network, or global listeners were ever used.
  assert.deepEqual(forbiddenCalls, []);
});

test('create() uses document.createElement(canvas) at bounded low resolution and accepts formats array', async () => {
  let createdCanvas = null;
  let fakeNow = 500;
  const { ShapeEanReader, forbiddenCalls } = loadReader({
    document: {
      createElement(tag) {
        assert.equal(tag, 'canvas');
        createdCanvas = {
          width: 0,
          height: 0,
          getContext(type) {
            assert.equal(type, '2d');
            return {
              drawImage(video, sx, sy, sw, sh, dx, dy, dw, dh) {
                createdCanvas._draw = { sx, sy, sw, sh, dx, dy, dw, dh };
              },
              getImageData(x, y, w, h) {
                return renderBarcodeImage(encodeEan8Bits(FICTIONAL_EAN8), {
                  width: w,
                  height: h,
                  moduleWidth: 4.1,
                });
              },
            };
          },
        };
        return createdCanvas;
      },
    },
  });

  // Accepts food-scanner.js formats array argument gracefully.
  const detector = ShapeEanReader.create(['ean_13', 'ean_8', 'upc_a']);
  assert.equal(typeof detector.detect, 'function');
  assert.deepEqual(toPlain(await detector.detect(null)), []);

  // High-resolution 1920x1080 video is downscaled to a compact central ROI (<= 640x160).
  const hdVideo = { readyState: 4, videoWidth: 1920, videoHeight: 1080 };
  const detector2 = ShapeEanReader.create({ now: () => fakeNow });
  assert.deepEqual(toPlain(await detector2.detect(hdVideo)), []);
  assert.ok(createdCanvas);
  assert.ok(createdCanvas.width <= 640 && createdCanvas.width >= 96);
  assert.ok(createdCanvas.height <= 160 && createdCanvas.height >= 16);
  assert.ok(createdCanvas._draw.sy > 0 && createdCanvas._draw.sh < 1080);

  fakeNow += 200;
  assert.deepEqual(
    toPlain(await detector2.detect(hdVideo)),
    [{ rawValue: FICTIONAL_EAN8, format: 'ean_8' }]
  );
  assert.deepEqual(forbiddenCalls, []);
});
