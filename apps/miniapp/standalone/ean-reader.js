// Standalone offline EAN-13 (including UPC-A as 0-prefixed EAN-13) and EAN-8 barcode reader.
// Vanilla JS, no third-party libraries, no network, no timers, no global listeners.
// Exposes window.ShapeEanReader with create() -> { detect(video), reset() } and pure analysis helpers.
(function (root) {
  'use strict';

  var FORMATS = Object.freeze(['ean_13', 'ean_8']);

  // L-code (odd parity, left side) module widths: [space, bar, space, bar], sum = 7.
  // R-code (right side) uses the exact same module widths: [bar, space, bar, space].
  var L_PATTERNS = Object.freeze([
    Object.freeze([3, 2, 1, 1]), // 0
    Object.freeze([2, 2, 2, 1]), // 1
    Object.freeze([2, 1, 2, 2]), // 2
    Object.freeze([1, 4, 1, 1]), // 3
    Object.freeze([1, 1, 3, 2]), // 4
    Object.freeze([1, 2, 3, 1]), // 5
    Object.freeze([1, 1, 1, 4]), // 6
    Object.freeze([1, 3, 1, 2]), // 7
    Object.freeze([1, 2, 1, 3]), // 8
    Object.freeze([3, 1, 1, 2]), // 9
  ]);

  // G-code (even parity, left side) module widths: reversed L-code widths.
  var G_PATTERNS = Object.freeze([
    Object.freeze([1, 1, 2, 3]), // 0
    Object.freeze([1, 2, 2, 2]), // 1
    Object.freeze([2, 2, 1, 2]), // 2
    Object.freeze([1, 1, 4, 1]), // 3
    Object.freeze([2, 3, 1, 1]), // 4
    Object.freeze([1, 3, 2, 1]), // 5
    Object.freeze([4, 1, 1, 1]), // 6
    Object.freeze([2, 1, 3, 1]), // 7
    Object.freeze([3, 1, 2, 1]), // 8
    Object.freeze([2, 1, 1, 3]), // 9
  ]);

  // EAN-13 first-digit parity table (6 left digits, L = odd, G = even).
  // Parity 'LLLLLL' corresponds to first digit '0', which also covers UPC-A as 0-prefixed EAN-13.
  var FIRST_DIGIT_BY_PARITY = Object.freeze({
    LLLLLL: '0',
    LLGLGG: '1',
    LLGGLG: '2',
    LLGGGL: '3',
    LGLLGG: '4',
    LGGLLG: '5',
    LGGGLL: '6',
    LGLGLG: '7',
    LGLGGL: '8',
    LGGLGL: '9',
  });

  // Tuning constants (conservative to favor fail-safe [] over false positives).
  var MAX_CAPTURE_WIDTH = 640;
  var MAX_CAPTURE_HEIGHT = 160;
  var ROI_HEIGHT_RATIO = 0.36;
  var MIN_CAPTURE_WIDTH = 96;
  var MIN_CAPTURE_HEIGHT = 16;

  var MIN_LOCAL_CONTRAST = 14;
  var MIN_MODULE_PX = 1.05;
  var QUIET_ZONE_MIN_MODULES = 3.0;
  var MAX_SINGLE_BAR_ERR = 0.56;
  var MAX_DIGIT_ERR = 1.25;
  var MIN_DIGIT_AMBIGUITY_MARGIN = 0.14;
  var MAX_AVG_DIGIT_ERR = 0.72;

  var DEFAULT_MIN_LINE_AGREEMENT = 3;
  var DEFAULT_MIN_STABLE_FRAMES = 2;
  var DEFAULT_MAX_GAP_MS = 2500;

  function hasValidCheckDigit(digits) {
    if (typeof digits !== 'string') return false;
    var len = digits.length;
    if (len !== 8 && len !== 13) return false;
    var allZero = true;
    var sum = 0;
    var weight = 3;
    for (var i = len - 2; i >= 0; i--) {
      var code = digits.charCodeAt(i) - 48;
      if (code < 0 || code > 9) return false;
      if (code !== 0) allZero = false;
      sum += code * weight;
      weight = weight === 3 ? 1 : 3;
    }
    var last = digits.charCodeAt(len - 1) - 48;
    if (last < 0 || last > 9) return false;
    if (last !== 0) allZero = false;
    if (allZero) return false;
    var expected = (10 - (sum % 10)) % 10;
    return expected === last;
  }

  function computeLocalMinMax(lum, radius) {
    var n = lum.length;
    var minArr = new Float32Array(n);
    var maxArr = new Float32Array(n);
    var minQ = new Int32Array(n);
    var maxQ = new Int32Array(n);
    var minHead = 0;
    var minTail = 0;
    var maxHead = 0;
    var maxTail = 0;

    // Seed initial right side of window [0 .. min(radius, n-1)].
    var initEnd = radius < n ? radius : n - 1;
    var i;
    for (i = 0; i <= initEnd; i++) {
      var v0 = lum[i];
      while (minTail > minHead && lum[minQ[minTail - 1]] >= v0) minTail--;
      minQ[minTail++] = i;
      while (maxTail > maxHead && lum[maxQ[maxTail - 1]] <= v0) maxTail--;
      maxQ[maxTail++] = i;
    }

    for (i = 0; i < n; i++) {
      var right = i + radius;
      if (right > initEnd && right < n) {
        var vr = lum[right];
        while (minTail > minHead && lum[minQ[minTail - 1]] >= vr) minTail--;
        minQ[minTail++] = right;
        while (maxTail > maxHead && lum[maxQ[maxTail - 1]] <= vr) maxTail--;
        maxQ[maxTail++] = right;
      }
      var left = i - radius;
      while (minHead < minTail && minQ[minHead] < left) minHead++;
      while (maxHead < maxTail && maxQ[maxHead] < left) maxHead++;
      minArr[i] = lum[minQ[minHead]];
      maxArr[i] = lum[maxQ[maxHead]];
    }

    return { min: minArr, max: maxArr };
  }

  function findSubpixelCrossing(lum, fromIdx, toIdx, thresh, goingDark) {
    var k = toIdx;
    while (k > fromIdx) {
      var vPrev = lum[k - 1];
      var vCurr = lum[k];
      if (goingDark) {
        if (vPrev >= thresh && vCurr <= thresh) {
          var denomD = vPrev - vCurr;
          if (denomD > 0.0001) {
            return (k - 1) + (vPrev - thresh) / denomD;
          }
          return k - 0.5;
        }
      } else {
        if (vPrev <= thresh && vCurr >= thresh) {
          var denomL = vCurr - vPrev;
          if (denomL > 0.0001) {
            return (k - 1) + (thresh - vPrev) / denomL;
          }
          return k - 0.5;
        }
      }
      k--;
    }
    return toIdx;
  }

  function extractRuns(lum, minContrast) {
    var n = lum.length;
    if (n < 60) return null;

    var radius = Math.round(n / 14);
    if (radius < 14) radius = 14;
    if (radius > 48) radius = 48;

    var mm = computeLocalMinMax(lum, radius);
    var minArr = mm.min;
    var maxArr = mm.max;

    var c0 = maxArr[0] - minArr[0];
    var t0 = 0.5 * (minArr[0] + maxArr[0]);
    var isDark = c0 >= minContrast ? (lum[0] < t0) : false;
    var firstIsDark = isDark;

    var runs = [];
    var prevEdge = 0;
    var lastTransitionIdx = 0;

    for (var x = 1; x < n; x++) {
      var contrast = maxArr[x] - minArr[x];
      if (contrast < minContrast) continue;

      var thresh = 0.5 * (minArr[x] + maxArr[x]);
      var hyst = 0.10 * contrast;
      if (hyst < 2.2) hyst = 2.2;

      var v = lum[x];
      if (!isDark && v < thresh - hyst) {
        var edgeD = findSubpixelCrossing(lum, lastTransitionIdx, x, thresh, true);
        if (edgeD > prevEdge) {
          runs.push(edgeD - prevEdge);
          prevEdge = edgeD;
          lastTransitionIdx = x;
          isDark = true;
        }
      } else if (isDark && v > thresh + hyst) {
        var edgeL = findSubpixelCrossing(lum, lastTransitionIdx, x, thresh, false);
        if (edgeL > prevEdge) {
          runs.push(edgeL - prevEdge);
          prevEdge = edgeL;
          lastTransitionIdx = x;
          isDark = false;
        }
      }
    }

    if (n > prevEdge) {
      runs.push(n - prevEdge);
    }

    if (runs.length < 45) return null;
    return { runs: runs, firstIsDark: firstIsDark };
  }

  function scorePattern(w0, w1, w2, w3, pattern) {
    var e0 = Math.abs(w0 - pattern[0]);
    if (e0 > MAX_SINGLE_BAR_ERR) return 999;
    var e1 = Math.abs(w1 - pattern[1]);
    if (e1 > MAX_SINGLE_BAR_ERR) return 999;
    var e2 = Math.abs(w2 - pattern[2]);
    if (e2 > MAX_SINGLE_BAR_ERR) return 999;
    var e3 = Math.abs(w3 - pattern[3]);
    if (e3 > MAX_SINGLE_BAR_ERR) return 999;

    // Similar-edge distances T1 = w0+w1 and T2 = w1+w2 cancel uniform ink-spread/blur.
    var t1Err = Math.abs((w0 + w1) - (pattern[0] + pattern[1]));
    var t2Err = Math.abs((w1 + w2) - (pattern[1] + pattern[2]));
    return 0.65 * (e0 + e1 + e2 + e3) + 0.35 * (t1Err + t2Err);
  }

  function decodeDigit(runs, offset, allowG, expectedModuleW) {
    var r0 = runs[offset];
    var r1 = runs[offset + 1];
    var r2 = runs[offset + 2];
    var r3 = runs[offset + 3];
    var sum = r0 + r1 + r2 + r3;
    if (sum <= 0) return null;

    // Digit total width must be consistent with 7 modules.
    var expected7 = 7 * expectedModuleW;
    if (sum < expected7 * 0.72 || sum > expected7 * 1.28) return null;

    var scale = 7 / sum;
    var w0 = r0 * scale;
    var w1 = r1 * scale;
    var w2 = r2 * scale;
    var w3 = r3 * scale;

    var bestDigit = -1;
    var bestParity = '';
    var bestErr = 999;
    var secondErr = 999;

    var d;
    var err;
    for (d = 0; d < 10; d++) {
      err = scorePattern(w0, w1, w2, w3, L_PATTERNS[d]);
      if (err < bestErr) {
        secondErr = bestErr;
        bestErr = err;
        bestDigit = d;
        bestParity = 'L';
      } else if (err < secondErr) {
        secondErr = err;
      }
    }

    if (allowG) {
      for (d = 0; d < 10; d++) {
        err = scorePattern(w0, w1, w2, w3, G_PATTERNS[d]);
        if (err < bestErr) {
          secondErr = bestErr;
          bestErr = err;
          bestDigit = d;
          bestParity = 'G';
        } else if (err < secondErr) {
          secondErr = err;
        }
      }
    }

    if (bestDigit < 0 || bestErr > MAX_DIGIT_ERR) return null;
    if (secondErr - bestErr < MIN_DIGIT_AMBIGUITY_MARGIN) return null;

    return {
      digit: bestDigit,
      parity: bestParity,
      err: bestErr,
    };
  }

  function isGuardValid(runs, offset, count, modW) {
    var total = 0;
    var minBar = modW * 0.42;
    var maxBar = modW * 1.78;
    for (var i = 0; i < count; i++) {
      var w = runs[offset + i];
      if (w < minBar || w > maxBar) return false;
      total += w;
    }
    var expected = count * modW;
    return total >= expected * 0.68 && total <= expected * 1.35;
  }

  function tryDecodeEan13At(runs, startIdx) {
    // Requires quiet zones at startIdx - 1 and startIdx + 59.
    if (startIdx < 1 || startIdx + 59 >= runs.length) return null;

    var totalW = 0;
    for (var i = 0; i < 59; i++) {
      totalW += runs[startIdx + i];
    }
    var modW = totalW / 95;
    if (modW < MIN_MODULE_PX) return null;

    // Quiet zones before left guard and after right guard.
    var minQuiet = QUIET_ZONE_MIN_MODULES * modW;
    if (runs[startIdx - 1] < minQuiet || runs[startIdx + 59] < minQuiet) return null;

    // Left (3), center (5), right (3) guards.
    if (!isGuardValid(runs, startIdx, 3, modW)) return null;
    if (!isGuardValid(runs, startIdx + 27, 5, modW)) return null;
    if (!isGuardValid(runs, startIdx + 56, 3, modW)) return null;

    // Check left half (42 modules) and right half (42 modules) balance.
    var leftHalfW = 0;
    var rightHalfW = 0;
    for (i = 0; i < 24; i++) {
      leftHalfW += runs[startIdx + 3 + i];
      rightHalfW += runs[startIdx + 32 + i];
    }
    var expectedHalf = 42 * modW;
    if (leftHalfW < expectedHalf * 0.85 || leftHalfW > expectedHalf * 1.15) return null;
    if (rightHalfW < expectedHalf * 0.85 || rightHalfW > expectedHalf * 1.15) return null;

    var leftModW = leftHalfW / 42;
    var rightModW = rightHalfW / 42;

    var parityStr = '';
    var digits = '';
    var totalErr = 0;
    var d;
    var decoded;

    for (d = 0; d < 6; d++) {
      decoded = decodeDigit(runs, startIdx + 3 + d * 4, d > 0, leftModW);
      if (!decoded) return null;
      parityStr += decoded.parity;
      digits += String(decoded.digit);
      totalErr += decoded.err;
    }

    var firstDigit = FIRST_DIGIT_BY_PARITY[parityStr];
    if (!firstDigit) return null;

    for (d = 0; d < 6; d++) {
      decoded = decodeDigit(runs, startIdx + 32 + d * 4, false, rightModW);
      if (!decoded) return null;
      digits += String(decoded.digit);
      totalErr += decoded.err;
    }

    var fullCode = firstDigit + digits;
    var avgErr = totalErr / 12;
    if (avgErr > MAX_AVG_DIGIT_ERR) return null;
    if (!hasValidCheckDigit(fullCode)) return null;

    return {
      rawValue: fullCode,
      format: 'ean_13',
      err: avgErr,
    };
  }

  function tryDecodeEan8At(runs, startIdx) {
    // Requires quiet zones at startIdx - 1 and startIdx + 43.
    if (startIdx < 1 || startIdx + 43 >= runs.length) return null;

    var totalW = 0;
    for (var i = 0; i < 43; i++) {
      totalW += runs[startIdx + i];
    }
    var modW = totalW / 67;
    if (modW < MIN_MODULE_PX) return null;

    var minQuiet = QUIET_ZONE_MIN_MODULES * modW;
    if (runs[startIdx - 1] < minQuiet || runs[startIdx + 43] < minQuiet) return null;

    if (!isGuardValid(runs, startIdx, 3, modW)) return null;
    if (!isGuardValid(runs, startIdx + 19, 5, modW)) return null;
    if (!isGuardValid(runs, startIdx + 40, 3, modW)) return null;

    var leftHalfW = 0;
    var rightHalfW = 0;
    for (i = 0; i < 16; i++) {
      leftHalfW += runs[startIdx + 3 + i];
      rightHalfW += runs[startIdx + 24 + i];
    }
    var expectedHalf = 28 * modW;
    if (leftHalfW < expectedHalf * 0.85 || leftHalfW > expectedHalf * 1.15) return null;
    if (rightHalfW < expectedHalf * 0.85 || rightHalfW > expectedHalf * 1.15) return null;

    var leftModW = leftHalfW / 28;
    var rightModW = rightHalfW / 28;

    var digits = '';
    var totalErr = 0;
    var d;
    var decoded;

    for (d = 0; d < 4; d++) {
      decoded = decodeDigit(runs, startIdx + 3 + d * 4, false, leftModW);
      if (!decoded) return null;
      digits += String(decoded.digit);
      totalErr += decoded.err;
    }

    for (d = 0; d < 4; d++) {
      decoded = decodeDigit(runs, startIdx + 24 + d * 4, false, rightModW);
      if (!decoded) return null;
      digits += String(decoded.digit);
      totalErr += decoded.err;
    }

    var avgErr = totalErr / 8;
    if (avgErr > MAX_AVG_DIGIT_ERR) return null;
    if (!hasValidCheckDigit(digits)) return null;

    return {
      rawValue: digits,
      format: 'ean_8',
      err: avgErr,
    };
  }

  function searchRunsDirection(runs, firstIsDark) {
    var best = null;
    var conflict = false;
    var len = runs.length;

    // Start at the first dark run with index >= 1 (so index - 1 is a light quiet zone).
    var start = firstIsDark ? 2 : 1;
    for (var i = start; i <= len - 44; i += 2) {
      // Quick pre-check on left guard ratios before full decode.
      var g0 = runs[i];
      var g1 = runs[i + 1];
      var g2 = runs[i + 2];
      var gAvg = (g0 + g1 + g2) / 3;
      if (gAvg < MIN_MODULE_PX * 0.75) continue;
      if (runs[i - 1] < gAvg * (QUIET_ZONE_MIN_MODULES * 0.7)) continue;
      if (g0 > gAvg * 1.85 || g1 > gAvg * 1.85 || g2 > gAvg * 1.85) continue;
      if (g0 < gAvg * 0.40 || g1 < gAvg * 0.40 || g2 < gAvg * 0.40) continue;

      var cand = null;
      if (i + 59 < len) {
        cand = tryDecodeEan13At(runs, i);
      }
      if (!cand && i + 43 < len) {
        cand = tryDecodeEan8At(runs, i);
      }

      if (cand) {
        if (!best) {
          best = cand;
        } else if (best.rawValue !== cand.rawValue || best.format !== cand.format) {
          conflict = true;
          break;
        } else if (cand.err < best.err) {
          best = cand;
        }
      }
    }

    if (conflict) return { ambiguous: true };
    return best;
  }

  function smoothHorizontal1D(src) {
    var n = src.length;
    var out = new Float32Array(n);
    if (n === 0) return out;
    out[0] = src[0];
    out[n - 1] = src[n - 1];
    for (var i = 1; i < n - 1; i++) {
      out[i] = 0.25 * src[i - 1] + 0.5 * src[i] + 0.25 * src[i + 1];
    }
    return out;
  }

  function decodeRunsBothDirections(extracted) {
    if (!extracted) return null;
    var forward = searchRunsDirection(extracted.runs, extracted.firstIsDark);
    if (forward && forward.ambiguous) return null;
    if (forward) return forward;

    // Try reversed scanline for upside-down (180-degree rotated) barcodes.
    var revRuns = extracted.runs.slice().reverse();
    var lastIsDark = ((extracted.runs.length - 1) & 1) === 0
      ? extracted.firstIsDark
      : !extracted.firstIsDark;
    var backward = searchRunsDirection(revRuns, lastIsDark);
    if (backward && backward.ambiguous) return null;
    return backward;
  }

  function decodeScanline(lum, options) {
    if (!lum || typeof lum.length !== 'number' || lum.length < 60) return null;
    var opts = (options && typeof options === 'object' && !Array.isArray(options)) ? options : {};
    var minContrast = (typeof opts.minContrast === 'number' && isFinite(opts.minContrast) && opts.minContrast > 0)
      ? opts.minContrast
      : MIN_LOCAL_CONTRAST;

    var res = decodeRunsBothDirections(extractRuns(lum, minContrast));
    if (res) return res;

    // Fallback pass with light horizontal smoothing to recover noisy scanlines.
    if (lum.length >= 220) {
      var smoothed = smoothHorizontal1D(lum);
      res = decodeRunsBothDirections(extractRuns(smoothed, minContrast));
      if (res) return res;
    }

    return null;
  }

  function sampleHorizontalLine(rgba, width, height, y, out) {
    var y0 = y > 0 ? y - 1 : y;
    var y2 = y < height - 1 ? y + 1 : y;
    var row0 = y0 * width * 4;
    var row1 = y * width * 4;
    var row2 = y2 * width * 4;

    for (var x = 0; x < width; x++) {
      var off = x * 4;
      var i0 = row0 + off;
      var i1 = row1 + off;
      var i2 = row2 + off;
      var l0 = (77 * rgba[i0] + 150 * rgba[i0 + 1] + 29 * rgba[i0 + 2]) >> 8;
      var l1 = (77 * rgba[i1] + 150 * rgba[i1 + 1] + 29 * rgba[i1 + 2]) >> 8;
      var l2 = (77 * rgba[i2] + 150 * rgba[i2 + 1] + 29 * rgba[i2 + 2]) >> 8;
      out[x] = 0.25 * l0 + 0.5 * l1 + 0.25 * l2;
    }
  }

  function sampleTiltedLine(rgba, width, height, yStart, yEnd, out) {
    var denom = width > 1 ? width - 1 : 1;
    var dy = yEnd - yStart;
    var maxY = height - 1;

    for (var x = 0; x < width; x++) {
      var yf = yStart + (dy * x) / denom;
      if (yf < 0) yf = 0;
      if (yf > maxY) yf = maxY;
      var y0 = Math.floor(yf);
      var y1 = y0 < maxY ? y0 + 1 : maxY;
      var frac = yf - y0;

      var i0 = (y0 * width + x) * 4;
      var i1 = (y1 * width + x) * 4;
      var l0 = (77 * rgba[i0] + 150 * rgba[i0 + 1] + 29 * rgba[i0 + 2]) >> 8;
      var l1 = (77 * rgba[i1] + 150 * rgba[i1 + 1] + 29 * rgba[i1 + 2]) >> 8;
      out[x] = l0 + (l1 - l0) * frac;
    }
  }

  function decodeFrame(rgba, width, height, options) {
    if (!rgba || typeof rgba.length !== 'number') return null;
    if (typeof width !== 'number' || typeof height !== 'number') return null;
    if (!isFinite(width) || !isFinite(height)) return null;
    var w = Math.floor(width);
    var h = Math.floor(height);
    if (w < 60 || h < 3) return null;
    if (rgba.length < w * h * 4) return null;

    var opts = (options && typeof options === 'object' && !Array.isArray(options)) ? options : {};
    var minLineAgreement = (typeof opts.minLineAgreement === 'number' && isFinite(opts.minLineAgreement) && opts.minLineAgreement >= 1)
      ? Math.floor(opts.minLineAgreement)
      : DEFAULT_MIN_LINE_AGREEMENT;

    var lineBuf = new Float32Array(w);
    var votes = Object.create(null);
    var seenRows = Object.create(null);

    function recordVote(decoded) {
      if (!decoded) return;
      var key = decoded.format + ':' + decoded.rawValue;
      var entry = votes[key];
      if (!entry) {
        votes[key] = {
          rawValue: decoded.rawValue,
          format: decoded.format,
          votes: 1,
          errSum: decoded.err,
        };
      } else {
        entry.votes += 1;
        entry.errSum += decoded.err;
      }
    }

    // 13 horizontal scanlines concentrated around the center guide line.
    var ratios = [0.50, 0.44, 0.56, 0.38, 0.62, 0.32, 0.68, 0.26, 0.74, 0.20, 0.80, 0.14, 0.86];
    var i;
    for (i = 0; i < ratios.length; i++) {
      var y = Math.floor(ratios[i] * (h - 1));
      if (y < 0) y = 0;
      if (y >= h) y = h - 1;
      if (seenRows[y]) continue;
      seenRows[y] = true;
      sampleHorizontalLine(rgba, w, h, y, lineBuf);
      recordVote(decodeScanline(lineBuf, opts));
    }

    // Add slightly tilted scanlines around center to handle modest camera roll (up to ~10-12 deg).
    if (h >= 24) {
      var slopes = [0.06, -0.06, 0.12, -0.12, 0.18, -0.18];
      var centerOffsets = [0, -0.12, 0.12];
      var maxSpan = (h - 4) * 0.48;
      for (var s = 0; s < slopes.length; s++) {
        var halfDelta = slopes[s] * w * 0.5;
        if (Math.abs(halfDelta) > maxSpan) {
          halfDelta = halfDelta > 0 ? maxSpan : -maxSpan;
        }
        if (Math.abs(halfDelta) < 2) continue;
        for (var c = 0; c < centerOffsets.length; c++) {
          var cy = (h - 1) * (0.5 + centerOffsets[c]);
          var yStart = cy - halfDelta;
          var yEnd = cy + halfDelta;
          if (yStart < 1 || yStart > h - 2 || yEnd < 1 || yEnd > h - 2) continue;
          sampleTiltedLine(rgba, w, h, yStart, yEnd, lineBuf);
          recordVote(decodeScanline(lineBuf, opts));
        }
      }
    }

    var best = null;
    var second = null;
    var keys = Object.keys(votes);
    for (i = 0; i < keys.length; i++) {
      var item = votes[keys[i]];
      if (!best || item.votes > best.votes || (item.votes === best.votes && item.errSum < best.errSum)) {
        second = best;
        best = item;
      } else if (!second || item.votes > second.votes) {
        second = item;
      }
    }

    if (!best || best.votes < minLineAgreement) return null;

    // Fail-safe on ambiguity: reject if a different code also received meaningful support.
    if (second && (second.votes >= 2 || second.votes * 2 >= best.votes)) {
      return null;
    }

    return {
      rawValue: best.rawValue,
      format: best.format,
      votes: best.votes,
    };
  }

  function getDocument() {
    try {
      if (root && root.document) return root.document;
      if (typeof document !== 'undefined') return document;
    } catch (e) { /* ignore */ }
    return null;
  }

  function create(options) {
    var opts = (options && typeof options === 'object' && !Array.isArray(options)) ? options : {};
    var minStableFrames = (typeof opts.minStableFrames === 'number' && isFinite(opts.minStableFrames) && opts.minStableFrames >= 1)
      ? Math.floor(opts.minStableFrames)
      : DEFAULT_MIN_STABLE_FRAMES;
    var maxGapMs = (typeof opts.maxGapMs === 'number' && isFinite(opts.maxGapMs) && opts.maxGapMs > 0)
      ? opts.maxGapMs
      : DEFAULT_MAX_GAP_MS;
    var nowFn = typeof opts.now === 'function' ? opts.now : Date.now;
    var createCanvasFn = typeof opts.createCanvas === 'function' ? opts.createCanvas : null;

    var canvas = null;
    var ctx = null;
    var lastCandidateKey = null;
    var stableCount = 0;
    var lastDetectAt = -1;

    function reset() {
      lastCandidateKey = null;
      stableCount = 0;
      lastDetectAt = -1;
    }

    function ensureCanvas(w, h) {
      if (!canvas) {
        if (createCanvasFn) {
          canvas = createCanvasFn(w, h);
        } else {
          var doc = getDocument();
          if (!doc || typeof doc.createElement !== 'function') return null;
          canvas = doc.createElement('canvas');
        }
        if (!canvas || typeof canvas.getContext !== 'function') {
          canvas = null;
          return null;
        }
        try {
          ctx = canvas.getContext('2d', { willReadFrequently: true });
        } catch (e) {
          try {
            ctx = canvas.getContext('2d');
          } catch (e2) {
            ctx = null;
          }
        }
        if (!ctx || typeof ctx.drawImage !== 'function' || typeof ctx.getImageData !== 'function') {
          canvas = null;
          ctx = null;
          return null;
        }
      }
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      return ctx;
    }

    function detectSync(video) {
      var now = 0;
      try {
        now = Number(nowFn());
        if (!isFinite(now)) now = 0;
      } catch (e) {
        now = 0;
      }

      if (lastDetectAt >= 0 && (now - lastDetectAt > maxGapMs || now < lastDetectAt)) {
        lastCandidateKey = null;
        stableCount = 0;
      }
      lastDetectAt = now;

      if (!video || typeof video !== 'object') {
        lastCandidateKey = null;
        stableCount = 0;
        return [];
      }

      if (typeof video.readyState === 'number' && video.readyState < 2) {
        lastCandidateKey = null;
        stableCount = 0;
        return [];
      }

      var vw = Number(video.videoWidth);
      var vh = Number(video.videoHeight);
      if (!isFinite(vw) || !isFinite(vh) || vw < MIN_CAPTURE_WIDTH || vh < MIN_CAPTURE_HEIGHT) {
        lastCandidateKey = null;
        stableCount = 0;
        return [];
      }
      vw = Math.floor(vw);
      vh = Math.floor(vh);

      // Capture only a central horizontal band around the guide line at low resolution.
      var roiH = Math.max(MIN_CAPTURE_HEIGHT, Math.round(vh * ROI_HEIGHT_RATIO));
      if (roiH > vh) roiH = vh;
      var srcY = Math.floor((vh - roiH) / 2);

      var scale = vw > MAX_CAPTURE_WIDTH ? (MAX_CAPTURE_WIDTH / vw) : 1;
      var targetW = Math.max(MIN_CAPTURE_WIDTH, Math.round(vw * scale));
      var targetH = Math.max(MIN_CAPTURE_HEIGHT, Math.round(roiH * scale));
      if (targetH > MAX_CAPTURE_HEIGHT) {
        targetH = MAX_CAPTURE_HEIGHT;
      }

      var context = ensureCanvas(targetW, targetH);
      if (!context) {
        lastCandidateKey = null;
        stableCount = 0;
        return [];
      }

      var imageData;
      try {
        context.drawImage(video, 0, srcY, vw, roiH, 0, 0, targetW, targetH);
        imageData = context.getImageData(0, 0, targetW, targetH);
      } catch (e) {
        lastCandidateKey = null;
        stableCount = 0;
        return [];
      }

      if (!imageData || !imageData.data || imageData.width !== targetW || imageData.height !== targetH) {
        lastCandidateKey = null;
        stableCount = 0;
        return [];
      }

      var decoded = decodeFrame(imageData.data, targetW, targetH, opts);
      if (!decoded) {
        lastCandidateKey = null;
        stableCount = 0;
        return [];
      }

      var candKey = decoded.format + ':' + decoded.rawValue;
      if (candKey === lastCandidateKey) {
        stableCount += 1;
      } else {
        lastCandidateKey = candKey;
        stableCount = 1;
      }

      if (stableCount < minStableFrames) {
        return [];
      }

      return [{
        rawValue: decoded.rawValue,
        format: decoded.format,
      }];
    }

    function detect(video) {
      return Promise.resolve().then(function () {
        return detectSync(video);
      });
    }

    return {
      detect: detect,
      reset: reset,
    };
  }

  var api = Object.freeze({
    FORMATS: FORMATS,
    hasValidCheckDigit: hasValidCheckDigit,
    decodeScanline: decodeScanline,
    decodeFrame: decodeFrame,
    create: create,
  });

  if (root && typeof root === 'object') {
    root.ShapeEanReader = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
