/**
 * ShapeMuscleView: a rotatable 3D muscle figure for the Shape Mini App.
 * Classic script, no dependencies, no network. Loading under Node never needs a DOM.
 *
 * API
 *   create(levels)       -> HTMLElement ready to insert, or null without Canvas 2D support.
 *                          levels is the ShapeBody.levels map: key -> 1..3 (3 = principal).
 *   update(el, levels)   repaint an element made by create with new levels.
 *   describe(levels)     pure: Portuguese summary (principal / secundário).
 *   MUSCLES / LABELS     the 14 canonical keys (same order as ShapeBody).
 *   model() / frame(yaw, w, h) / project(yaw, w, h, p) / pick(frame, x, y) /
 *   palette(view, el, ctx) / levelColors(pal, levels) / CSS
 *                        pure helpers exposed for tests.
 *
 * Sections and raised muscle surfaces form a single rotatable mesh. A small
 * depth buffer resolves intersections and interpolates vertex lighting. Plain
 * Canvas paths remain available on contexts without pixel access. Repaints
 * only on demand, with a finite, reduced-motion-aware turn for the buttons.
 */
(function (root) {
  'use strict';

  var MUSCLES = ['peito', 'costas', 'ombros', 'biceps', 'triceps', 'antebracos', 'abdomen', 'trapezio', 'lombar', 'quadriceps', 'posteriores', 'gluteos', 'adutores', 'panturrilhas'];
  var LABELS = {
    peito: 'Peito', costas: 'Costas', ombros: 'Ombros', biceps: 'Bíceps', triceps: 'Tríceps',
    antebracos: 'Antebraços', abdomen: 'Abdômen', trapezio: 'Trapézio', lombar: 'Lombar',
    quadriceps: 'Quadríceps', posteriores: 'Posteriores', gluteos: 'Glúteos',
    adutores: 'Adutores', panturrilhas: 'Panturrilhas'
  };
  var BACK_KEYS = ['costas', 'triceps', 'trapezio', 'lombar', 'posteriores', 'gluteos', 'panturrilhas'];
  var D2R = Math.PI / 180;
  var PITCH = 5;      // degrees, camera slightly above
  var CAM = 430;      // cm, perspective distance
  var PIVOT_Y = 88.3;// cm, rotation centre height
  var LEVEL_MIX = [0, 0.28, 0.54, 1];

  /* ---------- small math ---------- */
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function unit(a) { var l = Math.sqrt(dot(a, a)); return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]; }
  function wrapDeg(a) {
    a = ((a + 180) % 360 + 360) % 360 - 180;
    return a === -180 ? 180 : a;
  }
  function catmull(p0, p1, p2, p3, f) {
    var f2 = f * f, f3 = f2 * f;
    return 0.5 * (2 * p1 + (p2 - p0) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f2 + (3 * p1 - p0 - 3 * p2 + p3) * f3);
  }

  /* ---------- anatomy in centimetres ---------- */
  // Horizontal sections: height, lateral and sagittal centre, half width,
  // anterior and (optionally) posterior depth. Continuous through elbows/knees.
  var TRUNK = [
    [159, 0, -1, 5.1, 5, 5], [153, 0, -.8, 5.1, 6, 5.6], [150, 0, -.8, 5.6, 6, 5.9], [148, 0, -.6, 7, 6, 6.3], [145, 0, -1, 13, 6.5, 7],
    [143, 0, -.6, 19, 7.5, 8], [140, 0, 0, 20, 9, 9], [136, 0, 0, 19.5, 10, 10],
    [131, 0, 0, 18.4, 11, 10], [126, 0, 0, 17.4, 11, 10], [121, 0, 0, 15.8, 10.6, 9.7],
    [114, 0, 0, 13.6, 9.7, 8.9], [109, 0, .4, 13, 9.5, 8.4], [104, 0, .4, 13.9, 9.5, 8.5],
    [99, 0, 0, 15.6, 9.4, 9.5], [94, 0, -.4, 16.5, 9, 10], [90, 0, -.6, 16.6, 8.6, 10],
    [86, 0, -.6, 15, 8, 9], [83, 0, 0, 10, 6, 6], [81, 0, .4, 3, 3, 3], [80, 0, 0, 0, 0]
  ];
  var ARM = [
    [144.3, 19.2, -.4, 0, 0], [143.7, 19.7, -.4, 3, 3.4], [142, 20, -.3, 4.4, 5],
    [139, 20.5, 0, 5.4, 6], [136, 21.1, 0, 5.4, 6.1], [132, 22, -.3, 5, 5.4],
    [128, 22.8, -.6, 4.7, 5], [124, 23.7, -1, 4.6, 4.9], [119, 24.6, -1.4, 4.2, 4.6],
    [115, 25.1, -1.8, 3.7, 3.9], [112, 25.7, -1.9, 3.8, 3.8, 4.3],
    [110, 26.1, -1.8, 3.9, 4.1], [106, 26.8, -1.2, 4.1, 4.2],
    [102, 27.6, -.5, 3.8, 3.8], [97, 28.5, .6, 3.2, 3.2], [91, 29.6, 1.9, 2.6, 2.5],
    [87, 30.4, 2.8, 2.5, 2.1], [85, 30.8, 3.2, 2.6, 2.1]
  ];
  var LEG = [
    [98, 8, -1, 0, 0], [95, 8.4, -1, 6, 6], [92, 8.5, -.8, 7.6, 8],
    [88, 8.7, -.5, 8.3, 8.6], [84, 8.8, 0, 8.4, 8.6, 9], [80, 9, .2, 8, 8.5],
    [75, 9.5, .5, 7.5, 8.2], [70, 10, .8, 7, 7.6], [64, 10.5, 1.1, 6.3, 6.9],
    [58, 10.8, 1.4, 5.4, 6.1], [54, 11, 1.6, 4.7, 5.5], [51, 11.1, 1.7, 4.8, 5.6],
    [49, 11.3, 1.7, 4.6, 5.4], [46, 11.6, 1.2, 4.4, 5],
    [42, 11.9, .3, 4.8, 5, 5.7], [38, 12, -.5, 5.1, 5, 6.1], [34, 12.2, -1.1, 5, 4.8, 6],
    [29, 12.4, -1.5, 4.5, 4.4, 5.2], [24, 12.6, -1.7, 3.7, 3.9, 4.4],
    [18, 12.8, -1.7, 2.9, 3.4], [12, 13, -1.7, 2.5, 3.3],
    [9, 13.1, -1.6, 2.9, 3.5], [6, 13.2, -1.5, 2.6, 3.1], [3, 13.3, -1.6, 2, 2]
  ];
  var HEAD = [
    [176, 0, 0, 0, 0], [175.4, 0, 0, 3.7, 4.4], [174, 0, 0, 5.9, 7],
    [172, 0, 0, 7.1, 8.5], [169, 0, 0, 7.8, 9.4], [166, 0, 0, 7.9, 9.8, 10],
    [164, 0, 0, 7.6, 9.6, 10], [162.5, 0, 0, 7.5, 9, 9.6], [161, 0, .2, 7.4, 9, 9.2],
    [159.5, 0, .7, 7.1, 8.7, 8.3], [158.4, 0, 1.2, 6.8, 8, 7.8], [157, 0, 2, 6.5, 7.6, 7],
    [155, 0, 3.2, 5.9, 6, 5.8], [153, 0, 5.7, 4.2, 3.8, 4.4],
    [151.8, 0, 6, 2.2, 2.3], [151.5, 0, 6, 0, 0]
  ];

  function section(rows, y) {
    var i = 0;
    while (i < rows.length - 2 && rows[i + 1][0] > y) i++;
    var a = rows[i], b = rows[i + 1], t = clamp((a[0] - y) / (a[0] - b[0]), 0, 1);
    return [y, lerp(a[1], b[1], t), lerp(a[2], b[2], t), lerp(a[3], b[3], t),
      lerp(a[4], b[4], t), lerp(a[5] || a[4], b[5] || b[4], t)];
  }

  // Zero degrees faces forward. Relief follows the underlying section around
  // the limb, so the belly and insertion stay attached through a full turn.
  function surface(rows, r, angle, rise) {
    var a = Math.sin(angle * D2R), b = Math.cos(angle * D2R);
    var x = r[1] + a * (r[3] + (rows === TRUNK ? 0 : rise));
    var depth = b < 0 && r[5] != null ? r[5] : r[4];
    if (rows === TRUNK) depth *= 1 + .26 * a * a;
    if (rows === HEAD && b > 0) {
      var nose = Math.max(0, 1 - Math.abs(r[0] - 159.5) / (r[0] > 159.5 ? 5 : 1.1));
      depth += 2 * nose * Math.max(0, 1 - Math.abs(angle) / 13);
    }
    return [x, r[0], r[2] + b * (depth + rise)];
  }

  function buildModel() {
    var V = [], F = [], normals = [], shade = [];

    // Rings share the seam. Open strips have separate edge normals and a
    // little occlusion where the muscle turns into the surrounding fascia.
    function grid(part, tag, rows, cols, closed, mirrored, sample) {
      var stride = closed ? cols : cols + 1;
      for (var side = 1; side >= (mirrored ? -1 : 1); side -= 2) {
        var base = V.length / 3;
        for (var i = 0; i <= rows; i++) {
          for (var j = 0; j < stride; j++) {
            var pt = sample(i, j / cols);
            V.push(side * pt[0], pt[1], pt[2]);
            normals.push([0, 0, 0]);
            shade.push(pt[3] == null ? 1 : pt[3]);
          }
        }
        for (i = 0; i < rows; i++) {
          for (j = 0; j < cols; j++) {
            var a = base + i * stride + j, b = base + i * stride + (j + 1) % stride;
            var idx = [a, b, b + stride, a + stride];
            var p = idx.map(function (v) { return [V[3 * v], V[3 * v + 1], V[3 * v + 2]]; });
            var n = unit(cross(sub(p[3], p[1]), sub(p[2], p[0])));
            if (!dot(n, n)) continue;
            var centre = [0, 0, 0];
            for (var k = 0; k < 3; k++) {
              n[k] *= side;
              for (var q = 0; q < 4; q++) {
                normals[idx[q]][k] += n[k];
                centre[k] += p[q][k] / 4;
              }
            }
            F.push({ v: idx, key: tag ? tag.split('.')[0] : null, tag: tag, n: n, c: centre, part: part });
          }
        }
      }
    }

    function core(name, rows, cols, mirrored, twist) {
      grid(name, null, rows.length - 1, cols, true, mirrored, function (i, u) {
        var r = rows[i], p = surface(rows, r, 360 * u - 180, 0);
        if (twist) {
          var x = p[0] - r[1], z = p[2] - r[2];
          p[0] = r[1] + x * Math.cos(twist) - z * Math.sin(twist);
          p[2] = r[2] + x * Math.sin(twist) + z * Math.cos(twist);
        }
        return p;
      });
    }
    core('torso', TRUNK, 28, false);
    core('head', HEAD, 24, false);
    core('ear', [[164, 7.5, -.5, 0, 0], [163.2, 7.7, -.5, 1.1, 1.7],
      [161, 7.7, -.3, 1, 1.6], [159, 7.4, 0, .7, 1], [158, 7, 0, 0, 0]], 8, true);
    core('arm', ARM, 16, true);
    core('leg', LEG, 18, true);
    core('foot', [[11, 13, -1.4, 2.3, 3], [8, 13.3, -.3, 2.9, 5.2],
      [6.4, 13.8, 1.8, 3.2, 8], [5, 14.5, 4.5, 3.8, 10.7],
      [3.7, 15.1, 6, 4.5, 12.6], [2.2, 15.2, 6.6, 4.8, 13.3],
      [.7, 15.2, 6.6, 4.6, 13.1], [.2, 15.2, 6.6, 3.8, 12], [.1, 15.2, 6.6, 0, 0]], 16, true, -.23);

    // The palms face slightly inwards. Fingers flex toward the palm at
    // different heights, across the same tilted row of knuckles.
    core('hand', [[88, 30.2, 2.6, 2.3, 2], [85, 30.9, 3.4, 2.9, 2.1],
      [82, 31.6, 4, 3.9, 1.9], [79, 32, 4.6, 4, 1.7], [77, 32.2, 5, 3.6, 1.4],
      [76, 32.2, 5, 2.8, .6]], 12, true, -.67);
    core('thumb', [[84, 29.5, 5.3, 0, 0], [82, 29.1, 6.2, 1.7, 1.4],
      [79, 28.4, 7.8, 1.35, 1.25], [76.5, 28, 8.7, 1.05, 1], [75.5, 28, 8.9, 0, 0]], 8, true);
    [70.1, 69.2, 70.2, 72].forEach(function (end, i) {
      var x = 32.2 + (i - 1.5) * 1.54, z = 5 - (i - 1.5) * 1.19;
      core('finger', [[78.6, x - .3, z - .5, 1.07, 1.06], [76.2, x, z, 1.02, 1],
        [end + 3, x + .5, z + 1, .91, .92], [end + .8, x + .3, z + 2.1, .77, .79],
        [end, x, z + 2.5, 0, 0]], 7, true);
    });

    // Each profile describes the actual outline of a paired muscle:
    // [height, start angle, end angle, maximum relief, optional lateral lift].
    // Interpolate the margins separately to shape each origin and tendon.
    function belly(rows, part, tag, cols, profile) {
      var last = profile.length - 1;
      grid(part, tag, last * 2, cols, false, true, function (i, u) {
        var t = i / 2, j = Math.min(last - 1, Math.floor(t));
        function curve(k) {
          return catmull(profile[Math.max(j - 1, 0)][k] || 0, profile[j][k] || 0,
            profile[j + 1][k] || 0, profile[Math.min(j + 2, last)][k] || 0, t - j);
        }
        var y = curve(0) + curve(4) * u * u;
        var arch = Math.pow(Math.max(0, Math.sin(Math.PI * u)), .72);
        var strength = Math.min(1, t, last - t) * arch;
        var p = surface(rows, section(rows, y), lerp(curve(1), curve(2), u), curve(3) * arch - .12 + .15 * strength);
        p.push(.78 + .22 * Math.sqrt(strength));
        return p;
      });
    }
    function torso(tag, cols, profile) { belly(TRUNK, 'torso', tag, cols, profile); }
    function arm(tag, cols, profile) { belly(ARM, 'arm', tag, cols, profile); }
    function leg(tag, cols, profile) { belly(LEG, 'leg', tag, cols, profile); }

    torso(null, 8, [[145, 29, 46, .03], [143, 14, 55, .62, 1],
      [141, 5, 47, .65, 1.4], [140, 2, 13, .06, 1]]);
    torso('peito', 12, [
      [141, 11, 30, .15, .6], [140, 4, 50, 1, 1], [137, 1.8, 64, 2, 1.7],
      [132, 1.4, 73, 2.7, 4], [127, 1.7, 64, 2.3, 6],
      [124.8, 5, 48, 1.3, 2.7], [124, 13, 32, .1, .5]
    ]);
    for (var row = 0; row < 4; row++) {
      var y = 123.5 - row * 5.8, low = row === 3 ? 94.5 : y - 5.7;
      torso('abdomen.' + row, 6, [[y, 5, 18, .08, -.5], [y - 1, 2, 24, .88, -.7],
        [lerp(y, low, .53), 1.5, 25 - row, 1.1, -.8], [low + 1, 2.5, row === 3 ? 14 : 21, .67, -.6],
        [low, 5, row === 3 ? 8 : 14, .05, -.25]]);
    }
    torso('abdomen.o', 7, [[126, 52, 67, .1], [122, 32, 78, .8, 2], [115, 29, 86, 1.3, 3],
      [107, 28, 78, 1.4, 3], [101, 23, 61, .8, 3], [96, 17, 26, .1, 1]]);
    for (var rib = 0; rib < 3; rib++) {
      var top = 127 - rib * 3;
      torso('abdomen.s', 6, [[top, 60, 69, .06, .8], [top - 2, 46, 75, 1.3, 1.6],
        [top - 4, 36, 62, 1.4, 2.3], [top - 6, 32, 40, .12, 1.2]]);
    }
    torso('trapezio', 9, [[149, 158, 177, .1], [145, 126, 178, 1.2], [142, 112, 179, 1.8],
      [137, 130, 179, 2], [130, 151, 179, 1.9], [121, 168, 179, 1], [116, 176, 179, .05]]);
    torso('costas', 9, [[140, 103, 116, .1], [136, 93, 133, 1.4], [130, 88, 150, 2],
      [124, 87, 159, 2.6], [117, 94, 160, 2.2], [111, 106, 155, 1.5], [105, 138, 150, .08]]);
    torso('lombar', 7, [[124, 164, 168, .1], [118, 161, 178, 1.1], [110, 156, 178, 1.6],
      [103, 145, 178, 1.6], [99, 149, 178, 1.1], [96, 167, 178, .08]]);
    torso('gluteos', 11, [[100, 124, 139, .12], [98, 110, 158, 1.4], [94, 98, 177, 3.2],
      [89, 97, 179, 4.4], [85, 105, 178, 3.8], [83.5, 119, 170, 2.7], [82.3, 135, 155, .15]]);

    arm('ombros', 16, [[144.25, -72, 158, .1], [142, -78, 208, 1], [138, -70, 219, 1.6],
      [134, -34, 198, 1.65], [131, 10, 160, 1.3], [128, 59, 116, .7], [126, 82, 94, .03]]);
    arm('biceps', 9, [[135, -55, -29, .1], [131, -72, 12, 1], [126, -76, 55, 1.7],
      [121, -72, 58, 1.95], [117, -60, 39, 1.3], [113, -24, 10, .25], [111, -18, -11, .05]]);
    arm('triceps', 10, [[135, 200, 226, .05], [130, 150, 246, .9], [126, 103, 249, 1.7],
      [121, 92, 242, 1.65], [116, 112, 214, .9], [113, 151, 183, .05]]);
    arm('antebracos.r', 9, [[118, 61, 82, .1], [113, 28, 104, .9], [108, -10, 107, 1.3],
      [104, -28, 93, 1.4], [96, -45, 49, .75], [89, -38, -22, .05]]);
    arm('antebracos.f', 7, [[111, -69, -39, .1], [108, -101, -13, .9],
      [103, -115, -31, 1.1], [97, -112, -48, .68], [90, -77, -61, .08]]);
    arm('antebracos.e', 9, [[113, 121, 136, .12], [109, 111, 213, .93],
      [105, 100, 236, 1.16], [99, 80, 222, .95], [94, 63, 171, .62], [89, 58, 90, .04]]);

    leg('quadriceps.r', 8, [[94, 23, 32, .04], [89, 6, 42, .8], [83, -8, 40, 1.6],
      [75, -19, 31, 2.1], [68, -23, 20, 2], [61, -17, 10, .95], [55, -7, 1, .06]]);
    leg('quadriceps.l', 8, [[90, 55, 73, .12], [84, 43, 95, 1.2], [76, 33, 106, 1.9],
      [69, 22, 109, 2.1], [63, 14, 96, 1.6], [58, 10, 69, 1.1], [54, 18, 30, .09]]);
    leg('quadriceps.m', 7, [[78, -31, -25, .04], [71, -47, -24, .9], [64, -63, -22, 1.6],
      [59, -71, -13, 1.9], [55, -62, -8, 1.35], [52, -38, -23, .12]]);
    leg('adutores', 9, [[86, -64, -39, .08], [83, -99, -13, .92], [78, -113, -19, 1.2],
      [73, -111, -45, 1.4], [67, -100, -63, .86], [61, -84, -78, .1]]);
    leg('posteriores.l', 8, [[87, 124, 153, .12], [82, 109, 173, 1.2], [74, 109, 177, 1.9],
      [66, 114, 170, 1.8], [59, 116, 153, 1.2], [52, 121, 133, .1]]);
    leg('posteriores.m', 8, [[86, 182, 208, .12], [81, 176, 235, 1.26], [73, 180, 245, 1.9],
      [66, 178, 254, 1.7], [59, 198, 248, 1.1], [52, 226, 238, .1]]);
    leg('panturrilhas.l', 8, [[48, 138, 156, .1], [44, 100, 173, 1.1], [39, 85, 174, 1.85],
      [33, 86, 170, 1.52], [27, 110, 164, 1], [20, 155, 166, .08]]);
    leg('panturrilhas.m', 8, [[48, 201, 218, .1], [43, 180, 251, 1.6], [37, 176, 264, 2.2],
      [32, 175, 258, 1.93], [26, 175, 235, 1.2], [19, 179, 190, .08]]);
    leg(null, 6, [[53, -24, 21, .1], [50, -31, 29, .7], [47, -10, 13, .07]]);
    leg(null, 6, [[46, 22, 50, .05], [41, 14, 74, .75], [34, 10, 66, .84],
      [22, 3, 41, .49], [11, 0, 10, .04]]);

    return { pos: new Float64Array(V), faces: F, count: V.length / 3,
      normals: normals.map(unit), shade: new Float32Array(shade) };
  }

  var MODEL = null;
  function model() { return MODEL || (MODEL = buildModel()); }

  /* ---------- view ---------- */
  function xform(yaw, w, h) {
    var y = yaw * D2R, p = PITCH * D2R;
    return {
      cy: Math.cos(y), sy: Math.sin(y), cp: Math.cos(p), sp: Math.sin(p),
      scale: Math.min((h - 16) / 185, (w - 8) / 78), ox: w / 2, oy: h / 2
    };
  }
  function toView(X, x, y, z, out) {
    var yy = y - PIVOT_Y;
    var x1 = x * X.cy + z * X.sy, z1 = -x * X.sy + z * X.cy;
    var y2 = yy * X.cp - z1 * X.sp, z2 = yy * X.sp + z1 * X.cp;
    var k = X.scale * CAM / (CAM - z2);
    out[0] = X.ox + x1 * k; out[1] = X.oy - y2 * k; out[2] = x1; out[3] = y2; out[4] = z2;
    return out;
  }
  function project(yaw, w, h, p) {
    var o = toView(xform(yaw, w, h), p[0], p[1], p[2], [0, 0, 0, 0, 0]);
    return [o[0], o[1]];
  }

  var LIGHT = unit([-0.42, 0.62, 0.66]);
  var HALF = unit([LIGHT[0], LIGHT[1], LIGHT[2] + 1]);

  function frame(yaw, w, h, mdl) {
    var M = mdl || model(), X = xform(yaw, w, h), n = M.count;
    var S = new Float64Array(n * 2), Z = new Float32Array(n), light = new Float32Array(n * 2);
    var tmp = [0, 0, 0, 0, 0], i;
    for (i = 0; i < n; i++) {
      toView(X, M.pos[i * 3], M.pos[i * 3 + 1], M.pos[i * 3 + 2], tmp);
      S[i * 2] = tmp[0]; S[i * 2 + 1] = tmp[1]; Z[i] = tmp[4];
      var normal = M.normals[i];
      var x = normal[0] * X.cy + normal[2] * X.sy;
      var depth = -normal[0] * X.sy + normal[2] * X.cy;
      var y = normal[1] * X.cp - depth * X.sp, z = normal[1] * X.sp + depth * X.cp;
      var diffuse = clamp((x * LIGHT[0] + y * LIGHT[1] + z * LIGHT[2] + .35) / 1.35, 0, 1);
      var half = Math.max(0, x * HALF[0] + y * HALF[1] + z * HALF[2]);
      var h2 = half * half, h4 = h2 * h2, rim = 1 - clamp(z, 0, 1);
      light[2 * i] = (diffuse + .55) * M.shade[i] - .55;
      light[2 * i + 1] = (h4 * h4 * h4 * h2 + .65 * rim * rim) * M.shade[i];
    }
    // Inverse camera in model coordinates for back-face culling.
    var ex = -X.sy * X.cp * CAM, ey = PIVOT_Y + X.sp * CAM, ez = X.cy * X.cp * CAM;
    var polys = [];
    for (i = 0; i < M.faces.length; i++) {
      var f = M.faces[i], v = f.v, nn = f.n, c = f.c;
      if (nn[0] * (ex - c[0]) + nn[1] * (ey - c[1]) + nn[2] * (ez - c[2]) <= 0) continue;
      polys.push({ f: f, z: (Z[v[0]] + Z[v[1]] + Z[v[2]] + Z[v[3]]) * .25 });
    }
    polys.sort(function (a, b) { return a.z - b.z; });
    var floor = toView(X, 0, 1, 2, [0, 0, 0, 0, 0]);
    return { polys: polys, S: S, Z: Z, light: light, w: w, h: h, yaw: yaw, scale: X.scale, floor: [floor[0], floor[1]] };
  }

  // Test both projected triangles with the same depth interpolation used
  // in the colour pass. Adjacent muscle bellies can overlap mid-quad.
  function pick(fr, x, y) {
    var S = fr.S, Z = fr.Z, hit = null, nearest = -Infinity;
    for (var i = 0; i < fr.polys.length; i++) {
      var f = fr.polys[i].f, v = f.v;
      var a = v[0], ax = S[2 * a], ay = S[2 * a + 1];
      for (var j = 1; j <= 2; j++) {
        var b = v[j], c = v[j + 1];
        var bx = S[2 * b] - ax, by = S[2 * b + 1] - ay;
        var cx = S[2 * c] - ax, cy = S[2 * c + 1] - ay;
        var area = bx * cy - by * cx;
        if (Math.abs(area) < .00001) continue;
        var u = ((x - ax) * cy - (y - ay) * cx) / area;
        var t = ((y - ay) * bx - (x - ax) * by) / area;
        if (u < -.00001 || t < -.00001 || u + t > 1.00001) continue;
        var z = (1 - u - t) * Z[a] + u * Z[b] + t * Z[c];
        if (z > nearest) { hit = f; nearest = z; }
      }
    }
    return hit && { key: hit.key, tag: hit.tag, part: hit.part };
  }

  /* ---------- colour ---------- */
  function parseColor(s, ctx) {
    if (typeof s !== 'string') return null;
    s = s.trim();
    if (!s) return null;
    var m = /^#([0-9a-f]{3,8})$/i.exec(s);
    if (m) {
      var h = m[1];
      if (h.length === 3 || h.length === 4) h = h.replace(/./g, function (c) { return c + c; });
      if (h.length !== 6 && h.length !== 8) return null;
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
    }
    m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(s);
    if (m) {
      var al = m[4] == null ? 1 : /%$/.test(m[4]) ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
      return [clamp(+m[1], 0, 255), clamp(+m[2], 0, 255), clamp(+m[3], 0, 255), clamp(al, 0, 1)];
    }
    if (ctx) {   // let the canvas normalise named colours and other syntaxes
      try {
        ctx.fillStyle = '#010203';
        ctx.fillStyle = s;
        var n = ctx.fillStyle;
        if (typeof n === 'string' && n !== '#010203' && n !== s) return parseColor(n, null);
      } catch (e) { /* ignore */ }
    }
    return null;
  }
  function mix(a, b, t) { return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; }
  function over(c, bg) { return mix(bg, c, c[3] == null ? 1 : c[3]); }
  function luma(c) { return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255; }

  function palette(view, el, ctx) {
    var cs = null;
    try { cs = view && typeof view.getComputedStyle === 'function' && el ? view.getComputedStyle(el) : null; } catch (e) { cs = null; }
    function raw(name) { try { return cs && cs.getPropertyValue ? String(cs.getPropertyValue(name) || '').trim() : ''; } catch (e) { return ''; } }
    var prefersDark = false;
    try { prefersDark = !!(view && view.matchMedia && view.matchMedia('(prefers-color-scheme: dark)').matches); } catch (e) { prefersDark = false; }
    var surf = parseColor(raw('--surface'), ctx);
    var surface = surf ? over(surf, prefersDark ? [22, 21, 20] : [255, 255, 255]) : (prefersDark ? [22, 21, 20] : [255, 255, 255]);
    var dark = luma(surface) < 0.45;
    var accent = parseColor(raw('--accent'), ctx) || (dark ? [255, 106, 43, 1] : [224, 78, 20, 1]);
    var fill = parseColor(raw('--fill-strong'), ctx) || (dark ? [255, 255, 255, 0.12] : [28, 25, 23, 0.1]);
    var weight = clamp((fill[3] == null ? 1 : fill[3]) * 2.2, 0.18, 0.9);
    var muscle = mix(mix(surface, fill, weight), dark ? [116, 128, 145] : [145, 155, 166], .4);
    return {
      dark: dark,
      surface: surface,
      accent: over(accent, surface),
      muscle: muscle,
      skin: mix(muscle, surface, 0.055),
      amb: dark ? .63 : .42,
      diff: dark ? .78 : .66,
      spec: dark ? .21 : .12,
      shadow: dark ? 'rgba(0,0,0,0.35)' : 'rgba(28,25,23,0.1)'
    };
  }

  function levelOf(map, key) {
    if (!map || typeof map !== 'object' || !Object.prototype.hasOwnProperty.call(map, key)) return 0;
    var n = map[key];
    return n === 1 || n === 2 || n === 3 ? n : 0;
  }
  function cleanLevels(map) {
    var out = {};
    for (var i = 0; i < MUSCLES.length; i++) { var n = levelOf(map, MUSCLES[i]); if (n) out[MUSCLES[i]] = n; }
    return out;
  }
  function levelColors(pal, levels) {
    var out = {};
    for (var i = 0; i < MUSCLES.length; i++) {
      var k = MUSCLES[i];
      out[k] = mix(pal.muscle, pal.accent, LEVEL_MIX[levelOf(levels, k)]);
    }
    return out;
  }

  function rgb(c) {
    return 'rgb(' + Math.round(clamp(c[0], 0, 255)) + ',' + Math.round(clamp(c[1], 0, 255)) + ',' + Math.round(clamp(c[2], 0, 255)) + ')';
  }

  // Rasterise in the narrow column occupied by the figure. Each surface has
  // one base colour. Interpolation only varies its light, never its group.
  var buffers = typeof WeakMap === 'function' ? new WeakMap() : null;
  function pixels(ctx, fr, pal, cols, dpr) {
    var w = Math.round(fr.w * dpr), h = Math.round(fr.h * dpr);
    var left = Math.max(0, Math.floor(w / 2 - 41 * fr.scale * dpr));
    w -= 2 * left;
    var buf = buffers && buffers.get(ctx);
    if (!buf || buf.image.width !== w || buf.image.height !== h) {
      buf = { image: ctx.createImageData(w, h), depth: new Float32Array(w * h) };
      if (buffers) buffers.set(ctx, buf);
    }
    var data = buf.image.data, depth = buf.depth;
    depth.fill(-Infinity);
    data.fill(0);
    var S = fr.S, Z = fr.Z, light = fr.light;
    var rx = 27 * fr.scale * dpr, ry = 4.5 * fr.scale * dpr;
    var cx = fr.floor[0] * dpr - left, cy = fr.floor[1] * dpr;
    for (var y = Math.max(0, Math.floor(cy - ry)); y < Math.min(h, cy + ry); y++) {
      for (var x = Math.max(0, Math.floor(cx - rx)); x < Math.min(w, cx + rx); x++) {
        var r = 1 - (x - cx) * (x - cx) / (rx * rx) - (y - cy) * (y - cy) / (ry * ry);
        if (r > 0) data[4 * (y * w + x) + 3] = (pal.dark ? 130 : 47) * r * r;
      }
    }
    function triangle(a, b, c, color) {
      var ax = S[2 * a] * dpr - left - .5, ay = S[2 * a + 1] * dpr - .5;
      var bx = S[2 * b] * dpr - left - .5, by = S[2 * b + 1] * dpr - .5;
      var cx = S[2 * c] * dpr - left - .5, cy = S[2 * c + 1] * dpr - .5;
      var area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < .00001) return;
      var x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx))), x1 = Math.min(w - 1, Math.max(ax, bx, cx));
      var y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy))), y1 = Math.min(h - 1, Math.max(ay, by, cy));
      // Keep vertex data out of the hot pixel loop.
      var za = Z[a], zb = Z[b], zc = Z[c];
      var ka = light[2 * a], kb = light[2 * b], kc = light[2 * c];
      var sa = light[2 * a + 1], sb = light[2 * b + 1], sc = light[2 * c + 1];
      var ux = (cy - ay) / area, uy = (ax - cx) / area;
      var vx = (ay - by) / area, vy = (bx - ax) / area;
      for (var y = y0; y <= y1; y++) {
        var u = (x0 - ax) * ux + (y - ay) * uy, v = (x0 - ax) * vx + (y - ay) * vy;
        for (var x = x0; x <= x1; x++, u += ux, v += vx) {
          var t = 1 - u - v;
          if (u < -.00001 || v < -.00001 || t < -.00001) continue;
          var pos = y * w + x;
          var z = t * za + u * zb + v * zc;
          if (z <= depth[pos]) continue;
          depth[pos] = z;
          var k = t * ka + u * kb + v * kc;
          var shine = t * sa + u * sb + v * sc;
          var sp = pal.spec * shine;
          k = (pal.amb + pal.diff * k) * (1 - sp);
          var off = pos * 4;
          data[off] = color[0] * k + 255 * sp;
          data[off + 1] = color[1] * k + 255 * sp;
          data[off + 2] = color[2] * k + 255 * sp;
          data[off + 3] = 255;
        }
      }
    }
    for (var i = fr.polys.length - 1; i >= 0; i--) {
      var f = fr.polys[i].f, v = f.v, color = f.key ? cols[f.key] : pal.skin;
      triangle(v[0], v[1], v[2], color);
      triangle(v[0], v[2], v[3], color);
    }
    ctx.putImageData(buf.image, left, 0);
  }

  function render(ctx, fr, pal, levels, dpr) {
    var cols = levelColors(pal, levels), S = fr.S;
    if (ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (ctx.clearRect) ctx.clearRect(0, 0, fr.w, fr.h);
    if (typeof ctx.createImageData === 'function' && typeof ctx.putImageData === 'function') {
      try { return pixels(ctx, fr, pal, cols, dpr); }
      catch (err) { /* Some embedded contexts expose but disable pixel access. */ }
    }
    if (typeof ctx.ellipse === 'function') {
      ctx.beginPath();
      ctx.ellipse(fr.floor[0], fr.floor[1], 24 * fr.scale, 5 * fr.scale, 0, 0, Math.PI * 2);
      ctx.fillStyle = pal.shadow;
      ctx.fill();
    }
    ctx.lineJoin = 'round';
    for (var i = 0; i < fr.polys.length; i++) {
      var p = fr.polys[i], f = p.f, v = f.v;
      var base = f.key ? cols[f.key] : pal.skin;
      var k = pal.amb, sp = 0;
      for (var j = 0; j < 4; j++) {
        k += pal.diff * fr.light[2 * v[j]] * .25;
        sp += pal.spec * fr.light[2 * v[j] + 1] * .25;
      }
      var c = [base[0] * k, base[1] * k, base[2] * k];
      c = [c[0] + (255 - c[0]) * sp, c[1] + (255 - c[1]) * sp, c[2] + (255 - c[2]) * sp];
      var col = rgb(c);
      ctx.beginPath();
      ctx.moveTo(S[v[0] * 2], S[v[0] * 2 + 1]);
      ctx.lineTo(S[v[1] * 2], S[v[1] * 2 + 1]);
      ctx.lineTo(S[v[2] * 2], S[v[2] * 2 + 1]);
      ctx.lineTo(S[v[3] * 2], S[v[3] * 2 + 1]);
      ctx.closePath();
      ctx.fillStyle = col;
      ctx.fill();
      ctx.strokeStyle = col;   // hides anti-aliasing seams between quads
      ctx.lineWidth = 0.7;
      ctx.stroke();
    }
  }

  /* ---------- text ---------- */
  function list(names) {
    if (names.length < 2) return names.join('');
    return names.slice(0, -1).join(', ') + ' e ' + names[names.length - 1];
  }
  function describe(levels) {
    var main = [], other = [];
    for (var i = 0; i < MUSCLES.length; i++) {
      var n = levelOf(levels, MUSCLES[i]);
      if (n === 3) main.push(LABELS[MUSCLES[i]].toLowerCase());
      else if (n) other.push(LABELS[MUSCLES[i]].toLowerCase());
    }
    if (!main.length && !other.length) return 'Nenhum músculo marcado.';
    var s = main.length ? 'Principal: ' + list(main) + '.' : '';
    if (other.length) s += (s ? ' ' : '') + 'Secundário: ' + list(other) + '.';
    return s;
  }
  function viewName(yaw) {
    var a = wrapDeg(yaw);
    if (Math.abs(a) <= 35) return 'Frente';
    if (Math.abs(a) >= 145) return 'Costas';
    return a > 0 ? 'Lado direito' : 'Lado esquerdo';
  }
  function initialYaw(levels) {
    var front = 0, backSum = 0;
    for (var i = 0; i < MUSCLES.length; i++) {
      var n = levelOf(levels, MUSCLES[i]);
      // The primary group determines the opening view, even with several helpers.
      if (n === 3) n = MUSCLES.length * 2;
      if (BACK_KEYS.indexOf(MUSCLES[i]) !== -1) backSum += n; else front += n;
    }
    return backSum > front ? 164 : -16;
  }

  /* ---------- DOM ---------- */
  var CSS = '.shape-mv{position:relative;width:100%;max-width:360px;margin:0 auto;color:var(--text,#1c1917);-webkit-tap-highlight-color:transparent}' +
    '.shape-mv .shape-mv-canvas{display:block;width:100%;height:auto;margin:0 auto;touch-action:pan-y;cursor:grab;-webkit-user-select:none;user-select:none}' +
    '.shape-mv .shape-mv-canvas:active{cursor:grabbing}' +
    '.shape-mv .shape-mv-bar{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:6px;margin:0 0 2px}' +
    '.shape-mv .shape-mv-btn{-webkit-appearance:none;appearance:none;min-width:70px;min-height:44px;padding:0 10px;border:1px solid var(--line,rgba(28,25,23,.12));border-radius:12px;background:transparent;color:inherit;font:inherit;font-size:14px;line-height:1;cursor:pointer}' +
    '.shape-mv .shape-mv-btn[aria-pressed="true"]{background:var(--fill-strong,rgba(28,25,23,.1));font-weight:600}' +
    '.shape-mv .shape-mv-btn:focus-visible,.shape-mv .shape-mv-input:focus-visible{outline:2px solid var(--accent,#e04e14);outline-offset:2px}' +
    '.shape-mv .shape-mv-range{display:flex;align-items:center;flex:1 1 116px;min-width:108px;gap:6px;margin:0 2px;font-size:13px;color:var(--hint,#78716c)}' +
    '.shape-mv .shape-mv-input{flex:1 1 0;width:0;min-width:0;height:44px;margin:0;background:transparent;accent-color:var(--accent,#e04e14)}' +
    '.shape-mv .shape-mv-hint{margin:2px 0 0;font-size:12px;line-height:16px;color:var(--hint,#78716c);text-align:center}' +
    '@media (prefers-color-scheme:dark){.shape-mv{color:var(--text,#f5f5f4)}.shape-mv .shape-mv-btn{border-color:var(--line,rgba(255,255,255,.12))}}';

  function injectStyle(doc) {
    if (doc.getElementById && doc.getElementById('shape-mv-style')) return;
    var style = doc.createElement('style');
    style.id = 'shape-mv-style';
    style.textContent = CSS;
    (doc.head || doc.documentElement || doc.body).appendChild(style);
  }

  var registry = typeof WeakMap === 'function' ? new WeakMap() : null;

  function build(levels) {
    var doc = root.document;
    if (!doc || typeof doc.createElement !== 'function') return null;
    var canvas = doc.createElement('canvas');
    if (!canvas || typeof canvas.getContext !== 'function') return null;
    var ctx = canvas.getContext('2d');
    if (!ctx || typeof ctx.beginPath !== 'function' || typeof ctx.fill !== 'function') return null;
    var view = doc.defaultView || root;
    var mdl = model();
    injectStyle(doc);

    function node(tag, cls, text) {
      var n = doc.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      return n;
    }
    var el = node('div', 'shape-mv');
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'Corpo em 3D');
    canvas.className = 'shape-mv-canvas';
    canvas.setAttribute('role', 'img');
    var bar = node('div', 'shape-mv-bar');
    var btnFront = node('button', 'shape-mv-btn', 'Frente');
    var btnBack = node('button', 'shape-mv-btn', 'Costas');
    btnFront.type = 'button'; btnBack.type = 'button';
    btnFront.setAttribute('type', 'button'); btnBack.setAttribute('type', 'button');
    bar.appendChild(btnFront); bar.appendChild(btnBack);
    var label = node('label', 'shape-mv-range');
    var labelText = node('span', 'shape-mv-range-label', 'Girar');
    var input = node('input', 'shape-mv-input');
    input.type = 'range'; input.setAttribute('type', 'range');
    input.min = '-180'; input.max = '180'; input.step = '5';
    input.setAttribute('min', '-180'); input.setAttribute('max', '180'); input.setAttribute('step', '5');
    input.setAttribute('aria-label', 'Girar o corpo');
    label.appendChild(labelText); label.appendChild(input);
    var hint = node('p', 'shape-mv-hint', '');
    bar.appendChild(label);
    el.appendChild(bar); el.appendChild(canvas); el.appendChild(hint);

    var st = { yaw: 0, levels: cleanLevels(levels), pal: null, raf: 0, tween: 0, drag: null, name: '', frame: null };

    function sync() {
      var name = viewName(st.yaw), deg = Math.round(st.yaw);
      input.value = String(deg);
      input.setAttribute('aria-valuetext', name + ' (' + deg + '°)');
      btnFront.setAttribute('aria-pressed', name === 'Frente' ? 'true' : 'false');
      btnBack.setAttribute('aria-pressed', name === 'Costas' ? 'true' : 'false');
      if (name !== st.name) {
        st.name = name;
        canvas.setAttribute('aria-label', 'Corpo em 3D, vista: ' + name.toLowerCase() + '. ' + describe(st.levels));
        hint.textContent = 'Vista: ' + name.toLowerCase() + ' · arraste na horizontal para girar';
      }
    }
    function paint(turning) {
      var w = Math.round(canvas.clientWidth || el.clientWidth || 0) || 280;
      w = clamp(w, 160, 480);
      var h = Math.round(clamp(w * 1.12, 230, 380));
      // Use one sample per CSS pixel during motion and refine once on release.
      var moving = turning || (st.drag && st.drag.moved);
      var dpr = moving ? 1 : clamp(+view.devicePixelRatio || 1, 1, 2);
      var bw = Math.round(w * dpr), bh = Math.round(h * dpr);
      if (canvas.width !== bw) canvas.width = bw;
      if (canvas.height !== bh) canvas.height = bh;
      if (!st.pal) st.pal = palette(view, el, ctx);
      st.frame = frame(st.yaw, w, h, mdl);
      render(ctx, st.frame, st.pal, st.levels, dpr);
    }
    function schedule() {
      if (st.raf) return;
      var raf = view.requestAnimationFrame;
      if (typeof raf === 'function') st.raf = raf.call(view, function () { st.raf = 0; paint(); });
      else paint();
    }
    function setYaw(y, turning) {
      // Home and End look at the same side but must stay at opposite slider ends.
      st.yaw = y === -180 ? -180 : wrapDeg(y);
      sync();
      if (turning) paint(true); else schedule();
    }
    function stopTween() {
      if (st.tween && typeof view.cancelAnimationFrame === 'function') view.cancelAnimationFrame.call(view, st.tween);
      st.tween = 0;
    }
    function reduced() {
      try { return !!(view.matchMedia && view.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
    }
    function rotateTo(target) {
      stopTween();
      st.pal = null;
      var from = st.yaw, delta = wrapDeg(target - from), raf = view.requestAnimationFrame;
      if (reduced() || typeof raf !== 'function' || Math.abs(delta) < 1) { setYaw(target); return; }
      var t0 = null;
      function step(now) {
        if (t0 === null) t0 = now;
        var p = clamp((now - t0) / 360, 0, 1), e = 1 - Math.pow(1 - p, 3);
        st.tween = 0;
        setYaw(p < 1 ? from + delta * e : target, p < 1);
        if (p < 1) st.tween = raf.call(view, step);
      }
      st.tween = raf.call(view, step);
    }

    btnFront.addEventListener('click', function () { rotateTo(0); });
    btnBack.addEventListener('click', function () { rotateTo(180); });
    input.addEventListener('input', function () {
      stopTween();
      var v = Number(input.value);
      if (isFinite(v)) setYaw(v);
    });
    canvas.addEventListener('pointerdown', function (e) {
      if (e.isPrimary === false || (e.pointerType === 'mouse' && e.button)) return;
      var interrupted = !!st.tween;
      stopTween();
      st.pal = null;
      st.drag = { id: e.pointerId, x: e.clientX, yaw: st.yaw, moved: false, interrupted: interrupted };
      if (e.pointerId != null && typeof canvas.setPointerCapture === 'function') {
        try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
    });
    canvas.addEventListener('pointermove', function (e) {
      var d = st.drag;
      if (!d || (d.id != null && e.pointerId != null && e.pointerId !== d.id)) return;
      var dx = e.clientX - d.x;
      if (!d.moved && Math.abs(dx) < 3) return;
      d.moved = true;
      setYaw(d.yaw + dx * 0.75);
    });
    function endDrag() {
      var moved = st.drag && (st.drag.moved || st.drag.interrupted);
      st.drag = null;
      if (moved) schedule();
    }
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('lostpointercapture', endDrag);

    if (typeof view.ResizeObserver === 'function') {
      try { new view.ResizeObserver(function () { st.pal = null; schedule(); }).observe(el); } catch (e) { /* optional */ }
    }

    st.yaw = initialYaw(st.levels);
    sync();
    schedule();

    var handle = {
      setLevels: function (lv) { st.levels = cleanLevels(lv); st.name = ''; st.pal = null; sync(); schedule(); },
      setYaw: function (y) { stopTween(); setYaw(y); },
      state: function () { return { yaw: st.yaw, levels: st.levels, frame: st.frame }; },
      paint: paint
    };
    if (registry) registry.set(el, handle);
    return el;
  }

  function create(levels) {
    try { return build(levels); } catch (e) { return null; }
  }
  function update(el, levels) {
    var h = registry && el ? registry.get(el) : null;
    if (h) h.setLevels(levels);
    return el;
  }
  function handleOf(el) { return registry && el ? registry.get(el) || null : null; }

  var api = {
    MUSCLES: MUSCLES, LABELS: LABELS, CSS: CSS,
    create: create, update: update, describe: describe,
    model: model, frame: function (yaw, w, h) { return frame(yaw, w, h); }, project: project, pick: pick,
    palette: palette, levelColors: levelColors, parseColor: parseColor, viewName: viewName,
    wrapDeg: wrapDeg, initialYaw: initialYaw, render: render, _handle: handleOf
  };
  root.ShapeMuscleView = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
