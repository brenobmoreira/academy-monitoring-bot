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
 * Geometry is original: a torso lofted from superelliptic cross-sections plus
 * capsule-like limbs, each a grid of quads. Every quad gets an anatomical region
 * from its position (height or limb parameter t, angle th around the axis:
 * 0 = front, +90 = lateral). Rendering is Canvas 2D: rotation, mild perspective,
 * back-face culling, painter's sort by depth, Lambert + soft specular + rim light,
 * and thin lines where regions meet. Paints only on demand (drag, slider, buttons,
 * resize); the only animation is a finite ~360 ms turn for the buttons, skipped
 * with prefers-reduced-motion. Listeners live on the component's own elements.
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
  var PITCH = 8;      // degrees, camera slightly above
  var CAM = 430;      // cm, perspective distance
  var PIVOT_Y = 89;   // cm, rotation centre height
  var LEVEL_MIX = [0, 0.4, 0.7, 1];

  /* ---------- small math ---------- */
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function bump(u) { return u > 0 && u < 1 ? Math.sin(Math.PI * u) : 0; }
  function sexp(v, n) { return (v < 0 ? -1 : 1) * Math.pow(Math.abs(v), 2 / n); }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function unit(a) { var l = Math.sqrt(dot(a, a)); return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0]; }
  function lin(a, b, n) { var out = []; for (var i = 0; i < n; i++) out.push(a + (b - a) * i / (n - 1)); return out; }
  function cosSpace(n) { var out = []; for (var i = 0; i < n; i++) out.push((1 - Math.cos(Math.PI * i / (n - 1))) / 2); return out; }
  function wrapDeg(a) {
    a = ((a + 180) % 360 + 360) % 360 - 180;
    return a === -180 ? 180 : a;
  }
  function catmull(p0, p1, p2, p3, f) {
    var f2 = f * f, f3 = f2 * f;
    return 0.5 * (2 * p1 + (p2 - p0) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f2 + (3 * p1 - p0 - 3 * p2 + p3) * f3);
  }

  /* ---------- torso: superelliptic cross-sections ---------- */
  // y, half width, front depth, back depth, centre z  (cm; height ~177)
  var TORSO = [
    [148, 6.2, 5, 5.6, -1.2],
    [146, 11, 6.2, 7, -1],
    [143.5, 16.5, 7.6, 8.6, -0.6],
    [141, 18.4, 9.2, 9.6, -0.3],
    [137, 18.6, 11, 10.2, 0],
    [132, 18, 11.8, 10.6, 0.3],
    [127, 17, 11.6, 10.6, 0.3],
    [121, 15.6, 10.8, 10.2, 0.2],
    [114, 14.2, 9.8, 9.2, 0],
    [107, 14.6, 9.6, 8.8, 0.2],
    [100, 16, 9.4, 10.2, 0],
    [94, 16.8, 9.2, 12, -0.4],
    [89, 15.8, 8.6, 11.4, -0.6],
    [85, 12.5, 7.2, 8.8, -0.6]
  ];
  var T_TOP = TORSO[0][0];
  var T_BOT = TORSO[TORSO.length - 1][0];

  function torsoRow(y) {
    var s = 1, yy = y;
    if (y > T_TOP) { s = Math.sqrt(Math.max(0, 1 - Math.pow((y - T_TOP) / 2.2, 2))); yy = T_TOP; }
    else if (y < T_BOT) { s = Math.sqrt(Math.max(0, 1 - Math.pow((T_BOT - y) / 2.8, 2))); yy = T_BOT; }
    var n = TORSO.length, i = 0;
    while (i < n - 2 && yy < TORSO[i + 1][0]) i++;
    var r0 = TORSO[Math.max(0, i - 1)], r1 = TORSO[i], r2 = TORSO[i + 1], r3 = TORSO[Math.min(n - 1, i + 2)];
    var f = clamp((r1[0] - yy) / (r1[0] - r2[0]), 0, 1);
    function c(k) { return catmull(r0[k], r1[k], r2[k], r3[k], f); }
    return { a: c(1) * s, bf: c(2) * s, bb: c(3) * s, cz: c(4), s: s };
  }

  function torsoPoint(y, th) {
    var r = torsoRow(y), sn = Math.sin(th * D2R), cs = Math.cos(th * D2R);
    var x = r.a * sexp(sn, 2.6);
    var front = cs >= 0;
    var z = r.cz + (front ? r.bf : r.bb) * sexp(cs, 2.6);
    var ax = Math.abs(x);
    if (front) {
      z += 1.2 * bump((y - 122.5) / 19) * bump((ax + 1) / 19) * r.s;   // pectoral mass
      z -= 0.7 * Math.exp(-ax * ax / 4) * bump((y - 100) / 42) * r.s;   // sternum / linea alba
    } else {
      z += 0.9 * Math.exp(-ax * ax / 5) * bump((y - 96) / 48) * r.s;    // spinal groove
      z -= 1.6 * bump((y - 83) / 15) * bump((ax - 0.5) / 16) * r.s;      // gluteal mass
    }
    return [x, y, z];
  }

  function torsoTag(y, th, p) {
    var a = Math.abs(th), px = Math.abs(p[0]);
    if (a >= 96 && Math.pow((px - 8.2) / 8.4, 2) + Math.pow((y - 90.5) / 7.6, 2) < 1) return 'gluteos';
    if (y < 84.6) return null;
    if (y > 143.6) return a > 28 ? 'trapezio' : null;
    if (a < 74) {
      var pecLow = 124.5 + Math.max(0, a - 30) * 0.22;
      if (y >= pecLow && y < 141.2 && a < 70) return 'peito';
      if (y >= 100 && y < 123.5 && a < 28) return 'abdomen.' + (y >= 118.5 ? 1 : y >= 113 ? 2 : y >= 107 ? 3 : 4);
      if (y >= 99 && y < 123 && a >= 28) return 'abdomen.o';
      return null;
    }
    if (a < 104) {
      if (y >= 111 && y < 137 && a >= 88) return 'costas';
      if (y >= 99 && y < 122) return 'abdomen.o';
      return null;
    }
    if (y >= 120 && px < Math.min(13.5, (y - 117.5) * 0.75)) return 'trapezio';
    if (y >= 106.5 && y < 141.5) return 'costas';
    if (y >= 97 && y < 106.5 && px < 10.5) return 'lombar';
    return null;
  }

  function torsoTs() {
    var ts = [T_TOP + 2.2, T_TOP + 1.9, T_TOP + 1.1];
    ts = ts.concat(lin(T_TOP, T_BOT, 46));
    return ts.concat([T_BOT - 1.2, T_BOT - 2.2, T_BOT - 2.8]);
  }

  /* ---------- limbs: capsules with anatomical bulges ---------- */
  function limb(name, spec) {
    var c0 = spec.c0, c1 = spec.c1, d = unit(sub(c1, c0));
    var u = cross([0, 0, 1], d);
    if (dot(u, u) < 0.25) u = cross([0, 1, 0], d);
    u = unit(u);
    var v = unit(cross(d, u));
    function capLen(t) { var r = spec.rad(t, 0); return (r[0] + r[1]) / 2 * 0.85; }
    var capA = capLen(0), capB = capLen(1);
    function at(t) {
      var tt = clamp(t, 0, 1), off = 0, s = 1, b;
      if (t < 0) { b = -t * Math.PI / 2; s = Math.cos(b); off = -Math.sin(b) * capA; }
      else if (t > 1) { b = (t - 1) * Math.PI / 2; s = Math.cos(b); off = Math.sin(b) * capB; }
      return {
        c: [lerp(c0[0], c1[0], tt) + d[0] * off, lerp(c0[1], c1[1], tt) + d[1] * off, lerp(c0[2], c1[2], tt) + d[2] * off],
        s: Math.max(0, s), tt: tt
      };
    }
    var ts = spec.ellipsoid ? cosSpace(spec.n) : lin(0, 1, spec.n);
    if (spec.caps) ts = [-1, -0.68, -0.36].concat(ts, [1.36, 1.68, 2]);
    return {
      name: name, mirror: !!spec.mirror, na: spec.na, ts: ts, tag: spec.tag || null,
      axis: function (t) { return at(t).c; },
      point: function (t, th) {
        var A = at(t), r = spec.rad(A.tt, th), sn = Math.sin(th * D2R), cs = Math.cos(th * D2R);
        var a = r[0] * sn * A.s, b = r[1] * cs * A.s;
        return [A.c[0] + u[0] * a + v[0] * b, A.c[1] + u[1] * a + v[1] * b, A.c[2] + u[2] * a + v[2] * b];
      }
    };
  }

  function ell(t) { return Math.sqrt(Math.max(0, 1 - Math.pow(2 * t - 1, 2))); }
  function fwd(th) { return Math.max(0, Math.cos(th * D2R)); }
  function back(th) { return Math.max(0, -Math.cos(th * D2R)); }
  function side(th) { return Math.abs(Math.sin(th * D2R)); }

  var PARTS = [
    { name: 'torso', mirror: false, na: 40, ts: torsoTs(), point: torsoPoint, tag: torsoTag,
      axis: function (y) { return [0, y, torsoRow(y).cz]; } },
    limb('neck', { c0: [0, 158, -1.6], c1: [0, 144.5, -0.9], n: 5, na: 16,
      rad: function () { return [5.2, 4.9]; },
      tag: function (t, th) { return t > 0.3 && Math.abs(th) > 105 ? 'trapezio' : null; } }),
    limb('head', { c0: [0, 176, 0.4], c1: [0, 151.6, 1], n: 13, na: 20, ellipsoid: true,
      rad: function (t) {
        var e = ell(t), jaw = t > 0.66 ? 1 - (t - 0.66) * 0.4 : 1;
        return [8.6 * e * jaw, 10 * e];
      } }),
    limb('deltoid', { c0: [20.4, 144.6, -0.4], c1: [22.6, 129.2, 0.2], n: 10, na: 16, ellipsoid: true, mirror: true,
      rad: function (t) { var e = ell(t) * (t > 0.5 ? 1 - (t - 0.5) * 0.7 : 1); return [5.4 * e, 6.4 * e]; },
      tag: function (t, th) { return th >= -120 && th < 22 ? 'ombros.a' : th >= 22 && th < 112 ? 'ombros.m' : 'ombros.p'; } }),
    limb('upperArm', { c0: [20.9, 140.2, -0.6], c1: [25.7, 112.4, -1.8], n: 14, na: 16, caps: true, mirror: true,
      rad: function (t, th) {
        var r = lerp(5.6, 4.1, t) + 1.4 * bump((t - 0.22) / 0.68) * Math.pow(fwd(th), 1.5) + 1.2 * bump((t - 0.1) / 0.7) * Math.pow(back(th), 1.3);
        return [r * 0.92, r];
      },
      tag: function (t, th) {
        var a = Math.abs(th);
        if (t < 0 || t > 0.92) return null;
        if (t < 0.3) return 'ombros.m';
        if (a < 78 && t <= 0.9) return 'biceps';
        if (a > 100 && t >= 0.18) return 'triceps';
        if (th > 0 && t < 0.72) return 'triceps.l';
        return null;
      } }),
    limb('forearm', { c0: [25.7, 112.4, -1.8], c1: [28.7, 88.2, 2.2], n: 12, na: 14, caps: true, mirror: true,
      rad: function (t) { var r = lerp(4.2, 2.5, t) + 1 * bump(t / 0.6); return [r * 1.08, r * 0.92]; },
      tag: function (t) { return t >= 0.06 && t <= 0.8 ? 'antebracos' : null; } }),
    limb('hand', { c0: [28.9, 86.4, 2.4], c1: [29.9, 75.6, 3.4], n: 6, na: 12, caps: true, mirror: true,
      rad: function (t) { return [1.3 * lerp(1, 0.85, t), 2.9 * lerp(1, 0.8, t)]; } }),
    limb('thigh', { c0: [8.9, 90.5, 0.2], c1: [10.4, 50.5, 0.8], n: 16, na: 18, caps: true, mirror: true,
      rad: function (t, th) {
        var r = lerp(7.7, 5, Math.pow(t, 0.9)) +
          1.1 * bump((t - 0.1) / 0.8) * fwd(th) +
          0.9 * bump((t - 0.55) / 0.4) * fwd(th) * Math.max(0, -Math.sin(th * D2R)) +
          0.7 * bump((t - 0.1) / 0.8) * back(th);
        return [r, r * 1.02];
      },
      tag: function (t, th) {
        var a = Math.abs(th);
        if (t < 0 || t > 1) return null;
        if (th > -140 && th < -45) return t > 0.03 && t < 0.62 ? 'adutores' : null;
        if (th >= -45 && th <= 108 && t > 0.05 && t < 0.88) {
          if (th < -12) return t < 0.5 ? 'adutores' : 'quadriceps.m';
          return th < 40 ? 'quadriceps.r' : 'quadriceps.l';
        }
        if (a >= 115 && t >= 0.06 && t < 0.9) return th > 0 ? 'posteriores.l' : 'posteriores.m';
        return null;
      } }),
    limb('shin', { c0: [10.4, 50.5, 0.8], c1: [10.9, 8.6, -1.2], n: 16, na: 16, caps: true, mirror: true,
      rad: function (t, th) {
        var calf = Math.pow(bump((t - 0.02) / 0.58), 0.8);
        var r = lerp(4.8, 2.7, t) + 2.4 * calf * Math.pow(back(th), 1.2) + 0.8 * calf * side(th);
        return [r, r * 0.95];
      },
      tag: function (t, th) {
        var a = Math.abs(th);
        if (a > 100 && t >= 0.06 && t <= 0.58) return th > 0 ? 'panturrilhas.l' : 'panturrilhas.m';
        if (a > 72 && a <= 100 && t >= 0.15 && t <= 0.62) return 'panturrilhas.s';
        return null;
      } }),
    limb('foot', { c0: [10.9, 4.2, -3.6], c1: [12.3, 2.8, 13.6], n: 7, na: 12, caps: true, mirror: true,
      rad: function (t) { return [lerp(2.6, 3.7, t), lerp(3, 1.5, t)]; } })
  ];

  /* ---------- mesh ---------- */
  function buildModel() {
    var V = [], F = [];
    for (var pi = 0; pi < PARTS.length; pi++) {
      var part = PARTS[pi];
      var sides = part.mirror ? [1, -1] : [1];
      for (var si = 0; si < sides.length; si++) {
        var sx = sides[si], ts = part.ts, na = part.na, nt = ts.length;
        var base = V.length / 3, axes = [], i, j;
        for (i = 0; i < nt; i++) {
          var ax = part.axis(ts[i]);
          axes.push([ax[0] * sx, ax[1], ax[2]]);
          for (j = 0; j < na; j++) {
            var p = part.point(ts[i], -180 + 360 * j / na);
            V.push(p[0] * sx, p[1], p[2]);
          }
        }
        var first = F.length;
        for (i = 0; i < nt - 1; i++) {
          for (j = 0; j < na; j++) {
            var jn = (j + 1) % na;
            var idx = [base + i * na + j, base + i * na + jn, base + (i + 1) * na + jn, base + (i + 1) * na + j];
            var P = idx.map(function (k) { return [V[k * 3], V[k * 3 + 1], V[k * 3 + 2]]; });
            var cen = [(P[0][0] + P[1][0] + P[2][0] + P[3][0]) / 4, (P[0][1] + P[1][1] + P[2][1] + P[3][1]) / 4, (P[0][2] + P[1][2] + P[2][2] + P[3][2]) / 4];
            var tm = (ts[i] + ts[i + 1]) / 2, thm = -180 + 360 * (j + 0.5) / na;
            var tag = part.tag ? part.tag(tm, thm, [cen[0] * sx, cen[1], cen[2]]) : null;
            var sideTag = part.mirror ? (sx > 0 ? 'R' : 'L') : (Math.sin(thm * D2R) >= 0 ? 'R' : 'L');
            var axm = [(axes[i][0] + axes[i + 1][0]) / 2, (axes[i][1] + axes[i + 1][1]) / 2, (axes[i][2] + axes[i + 1][2]) / 2];
            var out = sub(cen, axm);
            var n = cross(sub(P[2], P[0]), sub(P[3], P[1]));
            if (dot(n, out) < 0) n = [-n[0], -n[1], -n[2]];
            n = unit(n);
            if (!n[0] && !n[1] && !n[2]) n = unit(out);
            var key = tag ? tag.split('.')[0] : null, mk = null;
            if (part.tag) {   // corner samples: boundary quads blend colours instead of stair-stepping
              var tc = [ts[i], ts[i], ts[i + 1], ts[i + 1]], thc = [j, j + 1, j + 1, j];
              var keys = [key, key];
              for (var q = 0; q < 4; q++) {
                var ct = part.tag(tc[q], -180 + 360 * thc[q] / na, [P[q][0] * sx, P[q][1], P[q][2]]);
                keys.push(ct ? ct.split('.')[0] : null);
              }
              for (q = 2; q < 6; q++) if (keys[q] !== key) { mk = keys; break; }
            }
            F.push({ v: idx, key: key, tag: tag, mk: mk, et: tag ? tag + '|' + sideTag : '', edges: 0, n: n, c: cen, part: part.name });
          }
        }
        for (i = 0; i < nt - 1; i++) {
          for (j = 0; j < na; j++) {
            var f = F[first + i * na + j];
            var nb = [
              i > 0 ? F[first + (i - 1) * na + j] : null,
              F[first + i * na + (j + 1) % na],
              i < nt - 2 ? F[first + (i + 1) * na + j] : null,
              F[first + i * na + (j + na - 1) % na]
            ];
            if (f.mk) continue;
            for (var e = 0; e < 4; e++) if (nb[e] && !nb[e].mk && nb[e].et !== f.et) f.edges |= 1 << e;
          }
        }
      }
    }
    return { pos: new Float64Array(V), faces: F, count: V.length / 3 };
  }

  var MODEL = null;
  function model() { return MODEL || (MODEL = buildModel()); }

  /* ---------- view ---------- */
  function xform(yaw, w, h) {
    var y = yaw * D2R, p = PITCH * D2R;
    return {
      cy: Math.cos(y), sy: Math.sin(y), cp: Math.cos(p), sp: Math.sin(p),
      scale: Math.min((h - 18) / 186, (w - 8) / 78), ox: w / 2, oy: h / 2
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
    var S = new Float64Array(n * 2), Z = new Float64Array(n * 3), tmp = [0, 0, 0, 0, 0], i;
    for (i = 0; i < n; i++) {
      toView(X, M.pos[i * 3], M.pos[i * 3 + 1], M.pos[i * 3 + 2], tmp);
      S[i * 2] = tmp[0]; S[i * 2 + 1] = tmp[1];
      Z[i * 3] = tmp[2]; Z[i * 3 + 1] = tmp[3]; Z[i * 3 + 2] = tmp[4];
    }
    var polys = [];
    for (i = 0; i < M.faces.length; i++) {
      var f = M.faces[i], v = f.v, nn = f.n;
      var nx = nn[0] * X.cy + nn[2] * X.sy, nz1 = -nn[0] * X.sy + nn[2] * X.cy;
      var ny = nn[1] * X.cp - nz1 * X.sp, nz = nn[1] * X.sp + nz1 * X.cp;
      var cx = (Z[v[0] * 3] + Z[v[1] * 3] + Z[v[2] * 3] + Z[v[3] * 3]) / 4;
      var cyv = (Z[v[0] * 3 + 1] + Z[v[1] * 3 + 1] + Z[v[2] * 3 + 1] + Z[v[3] * 3 + 1]) / 4;
      var cz = (Z[v[0] * 3 + 2] + Z[v[1] * 3 + 2] + Z[v[2] * 3 + 2] + Z[v[3] * 3 + 2]) / 4;
      if (-nx * cx - ny * cyv + nz * (CAM - cz) <= 0) continue;   // back face
      var lam = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
      var spec = Math.pow(Math.max(0, nx * HALF[0] + ny * HALF[1] + nz * HALF[2]), 30);
      polys.push({ f: f, z: cz, lam: lam, spec: spec, rim: Math.pow(1 - clamp(nz, 0, 1), 3) });
    }
    polys.sort(function (a, b) { return a.z - b.z; });
    var floor = toView(X, 0, 1, 2, [0, 0, 0, 0, 0]);
    return { polys: polys, S: S, w: w, h: h, yaw: yaw, scale: X.scale, floor: [floor[0], floor[1]] };
  }

  function inQuad(S, v, x, y) {
    var inside = false;
    for (var a = 0, b = 3; a < 4; b = a++) {
      var xa = S[v[a] * 2], ya = S[v[a] * 2 + 1], xb = S[v[b] * 2], yb = S[v[b] * 2 + 1];
      if ((ya > y) !== (yb > y) && x < (xb - xa) * (y - ya) / (yb - ya) + xa) inside = !inside;
    }
    return inside;
  }
  // Frontmost visible face under a screen point: { key, tag, part } or null.
  function pick(fr, x, y) {
    for (var i = fr.polys.length - 1; i >= 0; i--) {
      var f = fr.polys[i].f;
      if (inQuad(fr.S, f.v, x, y)) return { key: f.key, tag: f.tag, part: f.part };
    }
    return null;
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
    var muscle = mix(surface, fill, weight);
    return {
      dark: dark,
      surface: surface,
      accent: over(accent, surface),
      muscle: muscle,
      skin: mix(muscle, surface, 0.1),
      amb: dark ? 0.5 : 0.46,
      diff: dark ? 0.7 : 0.68,
      spec: dark ? 0.1 : 0.16,
      rim: dark ? 0.16 : 0.06,
      line: dark ? 'rgba(0,0,0,0.5)' : 'rgba(40,30,20,0.2)',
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

  var EDGE = [[0, 1], [1, 2], [2, 3], [3, 0]];
  function render(ctx, fr, pal, levels, dpr) {
    var cols = levelColors(pal, levels), S = fr.S;
    if (ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (ctx.clearRect) ctx.clearRect(0, 0, fr.w, fr.h);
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
      if (f.mk) {
        base = [0, 0, 0];
        for (var m = 0; m < 6; m++) {
          var bc = f.mk[m] ? cols[f.mk[m]] : pal.skin;
          base[0] += bc[0] / 6; base[1] += bc[1] / 6; base[2] += bc[2] / 6;
        }
      }
      var k = pal.amb + pal.diff * p.lam, sp = p.spec * pal.spec + p.rim * pal.rim;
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
      if (f.edges) {
        ctx.beginPath();
        for (var e = 0; e < 4; e++) {
          if (!(f.edges & (1 << e))) continue;
          var a = v[EDGE[e][0]], b = v[EDGE[e][1]];
          ctx.moveTo(S[a * 2], S[a * 2 + 1]);
          ctx.lineTo(S[b * 2], S[b * 2 + 1]);
        }
        ctx.strokeStyle = pal.line;
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }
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
      if (BACK_KEYS.indexOf(MUSCLES[i]) !== -1) backSum += n; else front += n;
    }
    return backSum > front ? 164 : -16;
  }

  /* ---------- DOM ---------- */
  var CSS = '.shape-mv{position:relative;width:100%;max-width:360px;margin:0 auto;color:var(--text,#1c1917);-webkit-tap-highlight-color:transparent}' +
    '.shape-mv .shape-mv-canvas{display:block;width:100%;height:auto;margin:0 auto;touch-action:pan-y;cursor:grab;-webkit-user-select:none;user-select:none}' +
    '.shape-mv .shape-mv-canvas:active{cursor:grabbing}' +
    '.shape-mv .shape-mv-bar{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin:8px 0 0}' +
    '.shape-mv .shape-mv-btn{-webkit-appearance:none;appearance:none;min-width:88px;min-height:44px;padding:0 14px;border:1px solid var(--line,rgba(28,25,23,.12));border-radius:12px;background:transparent;color:inherit;font:inherit;font-size:14px;line-height:1;cursor:pointer}' +
    '.shape-mv .shape-mv-btn[aria-pressed="true"]{background:var(--fill-strong,rgba(28,25,23,.1));font-weight:600}' +
    '.shape-mv .shape-mv-btn:focus-visible,.shape-mv .shape-mv-input:focus-visible{outline:2px solid var(--accent,#e04e14);outline-offset:2px}' +
    '.shape-mv .shape-mv-range{display:flex;align-items:center;gap:10px;margin:4px 0 0;font-size:13px;color:var(--hint,#78716c)}' +
    '.shape-mv .shape-mv-input{flex:1 1 auto;min-width:0;height:44px;margin:0;background:transparent;accent-color:var(--accent,#e04e14)}' +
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
    el.appendChild(canvas); el.appendChild(bar); el.appendChild(label); el.appendChild(hint);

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
    function paint() {
      var w = Math.round(canvas.clientWidth || el.clientWidth || 0) || 280;
      w = clamp(w, 160, 480);
      var h = Math.round(clamp(w * 1.12, 230, 380));
      var dpr = clamp(+view.devicePixelRatio || 1, 1, 2);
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
    function setYaw(y, now) {
      st.yaw = wrapDeg(y);
      sync();
      if (now) paint(); else schedule();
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
        setYaw(from + delta * e, true);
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
      stopTween();
      st.pal = null;
      st.drag = { id: e.pointerId, x: e.clientX, yaw: st.yaw, moved: false };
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
    function endDrag() { st.drag = null; }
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
