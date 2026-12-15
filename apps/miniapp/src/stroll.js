/**
 * Ember's stroll: the choreography between two exercises and the "Treino feito" finale.
 * Classic script; exposes the browser global `ShapeStroll` (module.exports under Node for tests).
 * The app works unchanged without this file. Prototype and reference: dev/exercise-transition-proto.html.
 *
 * One body, one continuous path. When the last planned set of an exercise is done, ONE Ember (the
 * avatar's flying body, lent by ShapeAvatar.borrowBody) walks along the finished card while it rolls
 * up into its head, stamps it, steps into a word-by-word "Agora: [Ember] <next>" sentence, dives onto
 * the next card's head and drags it up into place while the card unrolls under it, then returns
 * to the coach in the standalone workout or perches on the card elsewhere.
 *
 * Rules
 *   - The app commits the FINAL layout on frame 0 (spec.commit). What plays is ghosts + transforms
 *     resolving into it, so skip, cancel or a re-render at any moment lands on the same end state.
 *   - Every cue runs on the Web Animations clock (`playbackRate` slow-motion scales everything).
 *   - The route is a time-parameterised Hermite spline through waypoints (velocity continuous); gaits
 *     add small hops; squash, lean and gaze come from the sampled velocity. All baked into WAAPI.
 *   - prefers-reduced-motion, `data-motion="off"` (on <html> or the avatar) or no Element.animate:
 *     180 ms cross-fades into the identical end state, Ember stays home.
 *   - Tapping anywhere (the transparent `.stroll-skip` layer, which also blocks touch scrolling with
 *     `touch-action: none`), any key or a mouse-wheel turn skips. Escape only skips: it never also
 *     closes the finale behind it. Focus is never moved during the beat.
 *   - Any failure halfway (a throwing commit, a detached node) cleans up after itself: the borrowed
 *     body goes back to the avatar and no ghost, skip layer or `inert` is left behind.
 *   - Durations and curves are CSS tokens in styles.css (`--dur-*`, `--hop-*`, `--ease-*`).
 *
 * API (never throws)
 *   reduced(host)       true when the beat must not move things
 *   exercise(spec)      run the exercise beat; false if it could not (the caller commits instantly)
 *                       spec: { avatar, oldCard, nextHead, commit() -> { chip, card }, root,
 *                               topInset, bottomInset, nextName, onCue(name), onSettle(how) }
 *   finale(spec)        open the "Treino feito" screen (role="dialog", aria-modal; the page behind is
 *                       `inert` + aria-hidden until it closes); spec: { avatar, title, sub, stats: [{value,
 *                       label}], items: [{name, meta}], primary: {text, onClick}, secondary: {text,
 *                       onClick}, onClose(how) }
 *   finaleOpen()        whether the finale is on screen
 *   closeFinale(how)    remove it (Ember flies home); onClose(how) runs once
 *   active()            a beat is playing (exercise or finale intro)
 *   settle(how)         jump the running beat to its end state ('skip' | 'cancel')
 *   ambient(spec)       life while perched: { avatar, targets() -> { look, peek } }; stopAmbient()
 *   speed(rate)         playback rate for new beats (dev / verification; 1 = normal)
 *   makeSpline, buildMotion, gaitAt   pure route helpers (tests)
 */
(function (root) {
  'use strict';

  var BODY = 44;  // the avatar glider's layout box
  var PERCH = 32; // Ember's size perched on a card (ShapeAvatar 'card' anchor)
  var FALLBACK_EASE = {
    out: 'cubic-bezier(0.2, 0.8, 0.2, 1)', in: 'cubic-bezier(0.4, 0, 1, 1)',
    spring: 'cubic-bezier(0.3, 1.5, 0.5, 1)', soft: 'cubic-bezier(0.22, 1, 0.36, 1)',
    drawer: 'cubic-bezier(0.32, 0.72, 0, 1)',
  };

  /* tokens ------------------------------------------------------------------------------------ */

  function M() { return root.ShapeMotion || null; }
  function rawToken(name) {
    var m = M();
    if (m && typeof m.token === 'function') return m.token(name, '');
    try {
      if (typeof document !== 'undefined' && root.getComputedStyle) {
        return String(root.getComputedStyle(document.documentElement).getPropertyValue(name) || '').trim();
      }
    } catch (e) { /* ignore */ }
    return '';
  }
  function ms(name, fallback) {
    var v = parseFloat(rawToken(name));
    return isFinite(v) ? v : fallback;
  }
  function ease(kind) { return rawToken('--ease-' + kind) || FALLBACK_EASE[kind]; }

  function canAnimate() {
    return typeof Element !== 'undefined' && !!(Element.prototype && Element.prototype.animate);
  }
  function reduced(host) {
    try {
      var html = typeof document !== 'undefined' ? document.documentElement : null;
      if (html && html.getAttribute && html.getAttribute('data-motion') === 'off') return true;
      if (host && host.getAttribute && host.getAttribute('data-motion') === 'off') return true;
      if (!canAnimate()) return true;
      return !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { return true; }
  }

  /* math -------------------------------------------------------------------------------------- */

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function easeInOut(t) { t = clamp(t, 0, 1); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function easeOut3(t) { t = clamp(t, 0, 1); return 1 - Math.pow(1 - t, 3); }
  function px(v) { return (isFinite(v) ? v : 0).toFixed(1) + 'px'; }

  function rect(el) {
    var r = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    var o = { left: r ? r.left || 0 : 0, top: r ? r.top || 0 : 0, width: r ? r.width || 0 : 0, height: r ? r.height || 0 : 0 };
    o.right = o.left + o.width;
    o.bottom = o.top + o.height;
    o.cx = o.left + o.width / 2;
    o.cy = o.top + o.height / 2;
    return o;
  }

  /** Waypoints {t,x,y,s} joined by a time-parameterised cubic Hermite spline (Catmull-Rom tangents).
   *  `k` < 1 slows near a point without stopping; `v`/`vin`/`vout` override tangents. */
  function makeSpline(wps) {
    var keys = ['x', 'y', 's'];
    var n = wps.length;
    wps.forEach(function (w, i) {
      var auto = { x: 0, y: 0, s: 0 };
      if (i > 0 && i < n - 1) {
        var a = wps[i - 1], b = wps[i + 1], dt = (b.t - a.t) || 1;
        var k = w.k == null ? 1 : w.k;
        keys.forEach(function (key) { auto[key] = (b[key] - a[key]) / dt * k; });
      }
      w._in = Object.assign({}, auto, w.v || {}, w.vin || {});
      w._out = Object.assign({}, auto, w.v || {}, w.vout || {});
    });
    return function at(t) {
      var first = wps[0], last = wps[n - 1];
      if (t <= first.t) return { x: first.x, y: first.y, s: first.s };
      if (t >= last.t) return { x: last.x, y: last.y, s: last.s };
      var i = 0;
      while (i < n - 2 && t >= wps[i + 1].t) i++;
      var p = wps[i], q = wps[i + 1], dt = (q.t - p.t) || 1, u = (t - p.t) / dt;
      var u2 = u * u, u3 = u2 * u;
      var h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
      var out = {};
      keys.forEach(function (key) {
        out[key] = h00 * p[key] + h10 * dt * p._out[key] + h01 * q[key] + h11 * dt * q._in[key];
      });
      return out;
    };
  }

  /** Hops superimposed on a leg (|sin| bounces) and how much the body is in contact (for squash). */
  function gaitAt(gaits, t) {
    var off = 0, c = 0;
    for (var i = 0; i < gaits.length; i++) {
      var g = gaits[i];
      if (t < g.t0 || t > g.t1 || g.t1 <= g.t0) continue;
      var ph = (t - g.t0) / (g.t1 - g.t0) * g.n;
      off -= g.h * Math.abs(Math.sin(Math.PI * ph));
      var r = Math.round(ph), d = Math.abs(ph - r);
      if ((r > 0 || g.c0 !== false) && (r < g.n || g.c1 !== false)) c = Math.max(c, 1 - d / 0.14);
    }
    return { off: off, c: Math.max(0, c) };
  }

  function impactAt(imps, t) {
    var v = 0;
    for (var i = 0; i < imps.length; i++) {
      var m = imps[i], p = (t - m.t) / (m.d || 1);
      if (p < 0 || p > 1) continue;
      v += p < 0.42 ? m.a * Math.sin(Math.PI * p / 0.42) : -0.35 * m.a * Math.sin(Math.PI * (p - 0.42) / 0.58);
    }
    return v;
  }

  function lookAt(looks, t) {
    for (var i = 0; i < looks.length; i++) if (t >= looks[i].t0 && t < looks[i].t1) return looks[i];
    return null;
  }

  /** Bake the route into dense linear keyframes: body (translate/scale), squash (lean/scale), gaze. */
  function buildMotion(spec) {
    var at = makeSpline(spec.wps);
    var gaits = spec.gaits || [], imps = spec.impacts || [], looks = spec.looks || [];
    var T = Math.max(1, spec.end);
    function pos(t) {
      var p = at(t);
      var g = gaitAt(gaits, t);
      p.y += g.off;
      p.c = g.c;
      return p;
    }
    var n = Math.max(2, Math.ceil(T / (1000 / 90)));
    var wrapF = [], squashF = [], gazeF = [];
    var lean = 0, gx = 0, gy = 0;
    for (var i = 0; i <= n; i++) {
      var t = T * i / n;
      var p = pos(t);
      var ta = Math.max(0, t - 5), tb = Math.min(T, t + 5);
      var a = pos(ta), b = pos(tb), dtv = (tb - ta) || 1;
      var vx = (b.x - a.x) / dtv, vy = (b.y - a.y) / dtv, sp = Math.sqrt(vx * vx + vy * vy);
      lean += (clamp(vx * 22, -8, 8) - lean) * 0.3;
      var stretch = clamp(Math.abs(vy) * 0.09, 0, 0.1);
      var squash = 0.13 * p.c * p.c + impactAt(imps, t);
      var sy = 1 + stretch - squash, sx = 1 - stretch * 0.55 + squash * 0.9;
      var tgx = 0, tgy = 0, look = lookAt(looks, t);
      if (look) { tgx = look.x; tgy = look.y; } else if (sp > 0.04) { var m = Math.min(1, sp / 0.25) * 2.6; tgx = vx / sp * m; tgy = vy / sp * m; }
      gx += (tgx - gx) * 0.16;
      gy += (tgy - gy) * 0.16;
      if (i === n) { lean = 0; gx = 0; gy = 0; sx = 1; sy = 1; }
      var off = i / n;
      wrapF.push({ offset: off, transform: 'translate3d(' + (p.x - BODY / 2).toFixed(2) + 'px,' + (p.y - BODY / 2).toFixed(2) + 'px,0) scale(' + (p.s / BODY).toFixed(4) + ')' });
      squashF.push({ offset: off, transform: 'rotate(' + lean.toFixed(2) + 'deg) scale(' + sx.toFixed(3) + ',' + sy.toFixed(3) + ')' });
      gazeF.push({ offset: off, transform: 'translate(' + gx.toFixed(2) + 'px,' + gy.toFixed(2) + 'px)' });
    }
    return { pos: pos, wrapF: wrapF, squashF: squashF, gazeF: gazeF, T: T };
  }

  /** Dense keyframes for a property that follows the route between t0 and t1. */
  function sampleWindow(t0, t1, fn) {
    var frames = [];
    var n = Math.max(2, Math.ceil((t1 - t0) / 16));
    for (var i = 0; i <= n; i++) {
      var f = fn(t0 + (t1 - t0) * i / n);
      f.offset = i / n;
      frames.push(f);
    }
    return frames;
  }

  /* the beat runner ------------------------------------------------------------------------------ */

  var rate = 1;
  var run = null; // the beat playing now: { anims, finish(how), done }

  function newRun(finish) {
    run = { anims: [], finish: finish, done: false };
    return run;
  }
  function track(r, a) {
    if (!a) return null;
    if (rate !== 1) { try { a.playbackRate = rate; } catch (e) { /* ignore */ } }
    r.anims.push(a);
    return a;
  }
  function anim(r, el, frames, delay, duration, extra) {
    if (!el || !el.animate || r.done) return null;
    var o = Object.assign({ delay: Math.max(0, delay), duration: Math.max(1, duration), fill: 'backwards', easing: 'linear' }, extra || {});
    r.end = Math.max(r.end || 0, o.delay + o.duration);
    try { return track(r, el.animate(frames, o)); } catch (e) { return null; }
  }
  /** fn() after `t` ms on the animation clock (slow-motion safe), only while the run is alive. */
  function at(r, clock, t, fn) {
    r.end = Math.max(r.end || 0, t);
    var a = null;
    try { a = clock.animate([{ opacity: 0 }, { opacity: 0 }], { duration: Math.max(1, t) }); } catch (e) { a = null; }
    if (!a) { setTimeout(function () { if (!r.done) fn(); }, t / rate); return; }
    track(r, a);
    a.onfinish = function () { if (!r.done) fn(); };
  }
  function cancelAll(r) {
    while (r.anims.length) { var a = r.anims.pop(); try { a.onfinish = null; a.cancel(); } catch (e) { /* ignore */ } }
  }

  /** Jump whatever is playing to its end state. */
  function settle(how) {
    if (run && !run.done) run.finish(how || 'skip');
  }
  function active() { return !!(run && !run.done); }

  /* overlays ---------------------------------------------------------------------------------- */

  function make(tag, cls, parent) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (parent) parent.appendChild(el);
    return el;
  }
  function detach(el) { if (el && el.parentNode) el.parentNode.removeChild(el); }

  var skippedBy = null; // the key event that skipped a beat (it must not also close the finale)

  /** Tap on the layer / any key / a mouse-wheel turn skips the beat. Returns a remover. */
  function skipLayer(onSkip) {
    var layer = make('div', 'stroll-skip', document.body);
    layer.setAttribute('aria-hidden', 'true');
    var pill = make('span', 'stroll-skip-pill', layer);
    pill.textContent = 'Toque para pular';
    var fired = false;
    var fire = function () { if (fired) return; fired = true; onSkip(); };
    var onKey = function (e) {
      if (fired) return;
      skippedBy = e || null;
      if (e && e.key === 'Escape') {
        if (e.preventDefault) e.preventDefault();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      }
      fire();
    };
    var onScroll = function () { fire(); };
    layer.addEventListener('click', fire);
    document.addEventListener('keydown', onKey, true);
    if (root.addEventListener) root.addEventListener('wheel', onScroll, { passive: true });
    if (root.requestAnimationFrame) {
      root.requestAnimationFrame(function () { if (layer.parentNode) layer.classList.add('is-visible'); });
    }
    return function remove() {
      fired = true;
      document.removeEventListener('keydown', onKey, true);
      if (root.removeEventListener) root.removeEventListener('wheel', onScroll, { passive: true });
      detach(layer);
    };
  }

  function ghostLayer() {
    var layer = make('div', 'stroll-ghosts', document.body);
    layer.setAttribute('aria-hidden', 'true');
    return layer;
  }
  function addGhost(layer, node, r) {
    var g = make('div', 'stroll-ghost', layer);
    g.setAttribute('inert', '');
    g.style.left = r.left + 'px';
    g.style.top = r.top + 'px';
    g.style.width = r.width + 'px';
    g.style.height = r.height + 'px';
    g.appendChild(node);
    return g;
  }

  /** Siblings after `el`, then after each ancestor, up to (not including) `stop`. */
  function following(el, stop, max) {
    var out = [];
    for (var n = el; n && n !== stop && n.parentNode; n = n.parentNode) {
      for (var s = n.nextElementSibling; s && out.length < max; s = s.nextElementSibling) out.push(s);
      if (n.parentNode === stop) break;
    }
    return out;
  }
  function between(a, b) {
    var out = [];
    if (!a || !b || a.parentNode !== b.parentNode) return out;
    for (var s = a.nextElementSibling; s && s !== b; s = s.nextElementSibling) out.push(s);
    return s === b ? out : [];
  }

  function scrollByY(dy) {
    if (!dy || !root.scrollBy) return;
    try { root.scrollBy({ top: dy, left: 0, behavior: 'instant' }); } catch (e) {
      try { root.scrollBy(0, dy); } catch (ignore) { /* ignore */ }
    }
  }

  function bodyParts(body) {
    return {
      svg: body.el.querySelector ? body.el.querySelector('.dt-svg') : null,
      gaze: body.el.querySelector ? body.el.querySelector('.dt-gaze') : null,
    };
  }

  /* exercise beat ------------------------------------------------------------------------------ */

  function exercise(spec) {
    var st = {}; // what has been taken so far, so a failure anywhere can give it all back
    try { return exerciseUnsafe(spec, st); } catch (e) {
      cleanupExercise(st);
      return false;
    }
  }

  function cleanupExercise(st) {
    if (st.run && st.run.finish && !st.run.done) {
      try { st.run.finish('cancel'); return; } catch (e) { /* fall through to the manual cleanup */ }
    }
    if (st.run) { st.run.done = true; cancelAll(st.run); if (run === st.run) run = null; }
    if (st.removeSkip) { try { st.removeSkip(); } catch (e) { /* ignore */ } }
    (st.restore || []).forEach(function (fn) { try { fn(); } catch (e) { /* ignore */ } });
    detach(st.layer);
    if (st.body && st.avatar && st.avatar.releaseBody) {
      try { st.avatar.releaseBody(null, null); } catch (e) { /* ignore */ }
    }
  }

  function exerciseUnsafe(spec, st) {
    st = st || {};
    if (typeof document === 'undefined' || !document.body || !spec || !spec.oldCard || !spec.nextHead || !spec.commit) return false;
    settle('cancel');
    stopAmbient();
    var avatar = spec.avatar || null;
    var host = avatar && avatar.mood ? document.getElementById('shape') : null;
    var still = reduced(host);
    var cue = function (name) { try { if (spec.onCue) spec.onCue(name); } catch (e) { /* ignore */ } };

    // 1. Measure the "before" layout.
    var oldR = rect(spec.oldCard), fromR = rect(spec.nextHead);
    var mid = between(spec.oldCard, spec.nextHead);
    var after = following(spec.nextHead, spec.root || null, 14);
    var midBefore = mid.map(rect), afterBefore = after.map(rect);
    var oldCard = spec.oldCard, nextHead = spec.nextHead;

    // 2. One body: take Ember out of the header / perch on this frame.
    var body = !still && avatar && avatar.borrowBody ? avatar.borrowBody() : null;
    st.avatar = avatar;
    st.body = body;
    if (!body) still = true;

    // 3. Commit the final layout (the app re-renders both cards; the old nodes are now detached).
    var fresh = spec.commit();
    var chip = fresh && fresh.chip, card = fresh && fresh.card;
    if (!chip || !card) {
      cleanupExercise(st);
      return false;
    }
    var layer = ghostLayer();
    st.layer = layer;
    var ghostCard = addGhost(layer, oldCard, oldR);
    var ghostHead = addGhost(layer, nextHead, fromR);

    // 4. Camera: the stamped head must sit under the coach, never hidden behind it.
    var chipR = rect(chip);
    var topInset = spec.topInset || 0;
    if (chipR.height && chipR.top < topInset + 4) {
      scrollByY(chipR.top - (topInset + 12));
      chipR = rect(chip);
    }
    var cardR = rect(card);
    // Stay clear of the daily workout chevron, including the handoff on skip.
    var daily = spec.root && spec.root.hasAttribute && spec.root.hasAttribute('data-daily-workout');
    function landingX(box) { return daily ? box.cx : box.right - 22; }
    var midAfter = mid.map(rect), afterAfter = after.map(rect);
    var cardBody = card.querySelector ? card.querySelector('.card-body') : null;
    var rows = cardBody ? Array.prototype.slice.call(cardBody.children || [], 0, 10) : [];
    var rowRs = rows.map(rect); // before any transform lands on the card

    var r = newRun(null);
    st.run = r;
    var removeSkip = null;
    var restore = [];
    st.restore = restore;
    var clock = make('div', 'stroll-clock', layer);
    var finished = false;

    function finish(how) {
      if (finished) return;
      finished = true;
      r.done = true;
      cancelAll(r);
      if (removeSkip) removeSkip();
      restore.forEach(function (fn) { try { fn(); } catch (e) { /* ignore */ } });
      detach(layer);
      if (body && avatar && avatar.releaseBody) {
        var cr = rect(card);
        avatar.releaseBody(card, cr.width ? { x: landingX(cr), y: cr.top - 2, size: PERCH } : null);
      }
      if (run === r) run = null;
      try { if (spec.onSettle) spec.onSettle(how || 'end'); } catch (e) { /* ignore */ }
    }
    r.finish = finish;
    removeSkip = skipLayer(function () { finish('skip'); });
    st.removeSkip = removeSkip;

    var fadeOut = [{ opacity: 1 }, { opacity: 0 }], fadeIn = [{ opacity: 0 }, { opacity: 1 }];
    if (still) {
      // Reduced motion: plain cross-fades into the identical end state.
      var rMs = ms('--dur-reduced', 180);
      anim(r, ghostCard, fadeOut, 0, rMs, { fill: 'both', easing: 'ease-out' });
      anim(r, ghostHead, fadeOut, 0, rMs, { fill: 'both', easing: 'ease-out' });
      [chip, card].concat(mid, after).forEach(function (el) { anim(r, el, fadeIn, 0, rMs, { easing: 'ease-out' }); });
      at(r, clock, rMs, function () { finish('end'); });
      return true;
    }

    var parts = bodyParts(body);
    if (parts.svg && parts.svg.style) {
      var origin = parts.svg.style.transformOrigin || '';
      parts.svg.style.transformOrigin = '50% 86%';
      restore.push(function () { parts.svg.style.transformOrigin = origin; });
    }

    // 5. Where the next head waits while the sentence plays (on screen, below the stamped head).
    var anchorBottom = midAfter.length ? midAfter[midAfter.length - 1].bottom : chipR.bottom;
    var vh = root.innerHeight || 800;
    var maxVisible = vh - (spec.bottomInset || 0) - fromR.height - 16;
    var deck = fromR.top <= maxVisible ? fromR.top : Math.max(anchorBottom + 120, maxVisible);
    var gapBelow = Math.max(0, fromR.top - oldR.bottom);

    // 6. The sentence: an overlay that never moves the layout.
    var sentence = make('div', 'stroll-sentence', layer);
    var lead = make('span', 'stroll-word is-lead', sentence);
    lead.textContent = 'Agora:';
    var slot = make('span', 'stroll-slot', sentence);
    var words = String(spec.nextName || '').split(/\s+/).filter(Boolean).map(function (w) {
      var sp = make('span', 'stroll-word', sentence);
      sp.textContent = w;
      return sp;
    });
    var sH = sentence.offsetHeight || 40;
    var sentenceCY = clamp((anchorBottom + deck) / 2, anchorBottom + 30, Math.max(anchorBottom + 30, deck - 30));
    sentence.style.top = (sentenceCY - sH / 2) + 'px';
    var slotR = rect(slot);
    if (!slotR.width) slotR = { cx: chipR.left + 110, cy: sentenceCY, left: 0, top: 0, width: 0, height: 0 };

    // 7. Route.
    var tA = ms('--dur-anticipate', 100);
    var tW2 = tA + ms('--dur-stroll', 900);
    var tW3 = tW2 + ms('--dur-step-down', 280);
    var tW3b = tW3 + ms('--dur-breath', 600);
    var tW4 = tW3b + ms('--dur-dive', 380);
    var tW5 = tW4 + ms('--dur-pull', 620);
    var tEnd = tW5 + ms('--dur-settle', 190);
    var hopWalk = ms('--hop-walk', 10), hopStep = ms('--hop-step', 16), hopDive = ms('--hop-dive', 30);

    var surf = chipR.top - 2;
    var o = { x: body.x, y: body.y, s: body.size };
    var fromPerch = Math.abs(o.y - (oldR.top - 2)) < 8 && Math.abs(o.x - (oldR.right - 22)) < 40 && Math.abs(oldR.top - chipR.top) < 1;
    var w2x = Math.max(slotR.cx + 28, chipR.left + 48);
    var perchX = landingX(cardR), perchY = cardR.top - 2;
    var itemX = clamp(slotR.cx + 60, cardR.left + 40, Math.max(cardR.left + 40, perchX - 90));
    var zero = { x: 0, y: 0, s: 0 };
    var wps = [
      { t: 0, x: o.x, y: o.y, s: o.s, v: zero },
      { t: tA, x: o.x, y: o.y, s: o.s, v: zero },
    ];
    var gaits = [];
    var tLand = tA;
    if (fromPerch) {
      gaits.push({ t0: tA, t1: tW2, n: 3, h: hopWalk, c0: false });
    } else {
      // Hop out of the header in a hooked arc, land on the stamped head, walk two steps.
      tLand = tA + Math.round((tW2 - tA) * 0.5);
      var landX = Math.min(chipR.right - 40, Math.max(w2x + 110, chipR.cx + 40));
      wps.push({ t: tA + Math.round((tW2 - tA) * 0.27), x: o.x + (landX - o.x) * 0.62, y: Math.min(o.y, surf) - 34, s: PERCH + 4 });
      wps.push({ t: tLand, x: landX, y: surf, s: PERCH, vin: { x: -0.05, y: 0.6, s: 0 }, vout: { x: -(landX - w2x) / ((tW2 - tLand) || 1), y: 0, s: 0 } });
      gaits.push({ t0: tLand, t1: tW2, n: 2, h: hopWalk });
    }
    wps.push({ t: tW2, x: w2x, y: surf, s: PERCH });
    gaits.push({ t0: tW2, t1: tW3, n: 1, h: hopStep });
    wps.push({ t: tW3, x: slotR.cx, y: slotR.cy, s: 34, k: 0.6, vout: { x: 0.004, y: -0.006, s: 0 } });
    wps.push({ t: tW3b, x: slotR.cx + 3, y: slotR.cy - 5, s: 34, k: 0.7, vin: { x: 0.006, y: -0.008, s: 0 } });
    gaits.push({ t0: tW3b, t1: tW4, n: 1, h: hopDive, c1: false });
    wps.push({ t: tW4, x: itemX, y: deck - 2, s: PERCH, vout: { x: 0.12, y: -0.04, s: 0 } });
    gaits.push({ t0: tW4 + 60, t1: tW5, n: 2, h: hopWalk * 0.6, c0: false });
    wps.push({ t: tW5, x: perchX, y: perchY, s: PERCH, v: zero });
    wps.push({ t: tEnd, x: perchX, y: perchY, s: PERCH, v: zero });

    var toItem = { x: itemX - slotR.cx, y: deck - 2 - slotR.cy };
    var toItemLen = Math.sqrt(toItem.x * toItem.x + toItem.y * toItem.y) || 1;
    var motion = buildMotion({
      wps: wps,
      gaits: gaits,
      impacts: [
        { t: 0, d: tA * 2.4, a: 0.13 },      // anticipation squash, launch stretch
        { t: tW4, d: 220, a: 0.12 },         // grabs the next head
        { t: tW5, d: tEnd - tW5, a: 0.09 },  // perch landing
      ],
      looks: [
        { t0: tW3 + 90, t1: tW3b - 330, x: 2.6, y: 0.2 },                                              // reads the name
        { t0: tW3b - 330, t1: tW4 - 40, x: toItem.x / toItemLen * 2.8, y: toItem.y / toItemLen * 2.8 }, // spots the next card
        { t0: tW5 - 170, t1: tEnd + 1, x: 0, y: 0 },
      ],
      end: tEnd,
    });
    anim(r, body.el, motion.wrapF, 0, motion.T, { fill: 'both' });
    anim(r, parts.svg, motion.squashF, 0, motion.T, { fill: 'both' });
    anim(r, parts.gaze, motion.gazeF, 0, motion.T, { fill: 'both' });
    exercise.lastRoute = { pos: motion.pos, marks: { tA: tA, tLand: tLand, tW2: tW2, tW3: tW3, tW3b: tW3b, tW4: tW4, tW5: tW5, tEnd: tEnd }, deck: deck };

    // 8. The finished card rolls up behind Ember into its head; Ember stamps it.
    var foldStart = fromPerch ? tA + 30 : tA + 60;
    var tC = Math.max(foldStart + 260, tW2 - 60);
    var foldE = function (t) { return easeInOut((t - foldStart) / (tC - foldStart)); };
    var ghostBottom = function (t) { return lerp(oldR.bottom, chipR.bottom, foldE(t)); };
    anim(r, ghostCard, sampleWindow(foldStart, tC, function (t) {
      var e = foldE(t);
      var top = lerp(oldR.top, chipR.top, e), bottom = lerp(oldR.bottom, chipR.bottom, e);
      var left = lerp(oldR.left, chipR.left, e), right = lerp(oldR.right, chipR.right, e);
      return { clipPath: 'inset(' + px(top - oldR.top) + ' ' + px(oldR.right - right) + ' ' + px(oldR.bottom - bottom) + ' ' + px(left - oldR.left) + ' round 16px)' };
    }), foldStart, tC - foldStart, { fill: 'both' });
    var oldBody = oldCard.querySelector ? oldCard.querySelector('.card-body') : null;
    anim(r, oldBody, fadeOut, foldStart, Math.max(120, (tC - foldStart) * 0.55), { fill: 'both', easing: 'ease-in' });
    anim(r, ghostCard, fadeOut, tC, 120, { fill: 'both', easing: 'ease-out' });
    anim(r, chip, [
      { transform: 'translateY(-3px) scale(0.985)' },
      { transform: 'translateY(1px) scale(1.004)', offset: 0.6 },
      { transform: 'none' },
    ], tC - 20, ms('--dur-chip-pop', 220), { easing: ease('out') });
    anim(r, chip.querySelector ? chip.querySelector('.dot') : null, [
      { transform: 'scale(0.86)' }, { transform: 'scale(1.08)', offset: 0.6 }, { transform: 'none' },
    ], tC - 20, ms('--dur-chip-pop', 220), { easing: ease('out') });

    // Cards that were between the two slide to their new place with the fold.
    mid.forEach(function (el, i) {
      var d = midBefore[i].top - midAfter[i].top;
      if (Math.abs(d) >= 0.5) anim(r, el, [{ transform: 'translateY(' + px(d) + ')' }, { transform: 'none' }], foldStart, tC - foldStart, { easing: ease('drawer') });
    });

    // The next head follows the folding card up (accordion), then waits on deck.
    var headTop = function (t) { return Math.max(deck, Math.min(fromR.top, ghostBottom(t) + gapBelow)); };
    anim(r, ghostHead, sampleWindow(0, tW4, function (t) {
      return { transform: 'translateY(' + px(headTop(t) - fromR.top) + ')' };
    }), 0, tW4, { fill: 'both' });
    at(r, clock, tW3b - 330, function () { if (nextHead.classList) nextHead.classList.add('is-called'); });
    anim(r, ghostHead, fadeOut, tW4 - 10, 140, { fill: 'forwards', easing: 'ease-out' });

    // 9. Sentence reveals word by word around Ember, dissolves as it leaves.
    var wordMs = ms('--dur-word', 190), wordStagger = ms('--dur-word-stagger', 150);
    var wordIn = [
      { opacity: 0, filter: 'blur(4px)', transform: 'translateY(6px)' },
      { opacity: 1, filter: 'blur(0px)', transform: 'translateY(0)' },
    ];
    anim(r, lead, wordIn, tW2 - 120, wordMs, { fill: 'both', easing: ease('out') });
    words.forEach(function (w, i) { anim(r, w, wordIn, tW3 - 70 + i * wordStagger, wordMs, { fill: 'both', easing: ease('out') }); });
    anim(r, sentence, [
      { opacity: 1, transform: 'translateY(0)', filter: 'blur(0px)' },
      { opacity: 0, transform: 'translateY(-4px)', filter: 'blur(2px)' },
    ], tW3b + 30, 220, { fill: 'both', easing: ease('out') });

    // 10. Ember drags the head up to the perch; the card unrolls under it.
    var openU = function (t) { return clamp((t - tW4) / ((tW5 - tW4) || 1), 0, 1); };
    var openTop = function (t) { return clamp(motion.pos(t).y + 2, Math.min(cardR.top, deck), Math.max(cardR.top, deck)); };
    var visH = function (t) { return lerp(fromR.height || 64, cardR.height, easeOut3(openU(t))); };
    var visBottom = function (t) { return t < tW4 ? deck + (fromR.height || 64) : openTop(t) + visH(t); };
    anim(r, card, [{ opacity: 0 }, { opacity: 0 }], 0, Math.max(1, tW4 - 12), { fill: 'backwards' });
    anim(r, card, sampleWindow(tW4 - 12, tW5, function (t) {
      var dy = openTop(t) - cardR.top;
      return {
        transform: 'translateY(' + px(dy) + ')',
        clipPath: 'inset(0px 0px ' + px(Math.max(0, cardR.height - visH(t))) + ' 0px round 16px)',
      };
    }), tW4 - 12, tW5 - tW4 + 12, {});
    var chev = card.querySelector ? card.querySelector('.chev') : null;
    anim(r, chev, [{ transform: 'rotate(0deg)' }, { transform: 'rotate(180deg)' }], tW4, 240, { easing: ease('out') });

    // Blocks of the new card fill in as the unrolling edge uncovers them (top-down).
    var rowMs = ms('--dur-row', 240), rowStagger = ms('--dur-row-stagger', 65);
    var nextAt = -Infinity;
    rows.forEach(function (row, ri) {
      var rr = rowRs[ri], offset = rr.top - cardR.top + rr.height * 0.6, show = tW5;
      for (var tr = tW4; tr <= tW5; tr += 8) { if (visH(tr) >= offset) { show = tr; break; } }
      show = Math.max(show, nextAt + rowStagger);
      nextAt = show;
      anim(r, row, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], show - 30, rowMs, { easing: ease('out') });
    });

    // Everything below rides with the next head, then with the unrolling bottom edge.
    after.forEach(function (el, i) {
      var b = afterBefore[i], n = afterAfter[i];
      anim(r, el, sampleWindow(0, tW5, function (t) {
        var dy = t < tW4 ? b.top - n.top + headTop(t) - fromR.top : visBottom(t) - cardR.bottom;
        return { transform: 'translateY(' + px(dy) + ')' };
      }), 0, tW5, {});
    });

    // 11. Face cues on the same clock.
    cue('start');
    at(r, clock, fromPerch ? 40 : tLand, function () { blink(body); });
    at(r, clock, tW3 - 50, function () { cue('read'); });
    at(r, clock, tW4 - 20, function () { cue('grab'); });
    at(r, clock, tW5 - 80, function () { cue('perch'); });
    at(r, clock, tEnd, function () { finish('end'); });
    return true;
  }

  function blink(body) {
    var el = body && body.el;
    if (!el || !el.querySelector) return;
    var eyes = el.querySelector('.f-' + (el.getAttribute('data-state') || 'idle') + ' .dt-eyes') || el.querySelector('.f-happy .dt-eyes');
    if (!eyes || !eyes.animate) return;
    try {
      eyes.animate([{ transform: 'scaleY(1)' }, { transform: 'scaleY(.12)', offset: 0.35 }, { transform: 'scaleY(1)' }],
        { duration: 150, easing: ease('out') });
    } catch (e) { /* ignore */ }
  }

  /* finale ---------------------------------------------------------------------------------------- */

  var fin = null; // { el, body, avatar, spec, closed, onKey, focusTimer }

  function finaleOpen() { return !!(fin && !fin.closed); }

  function finale(spec) {
    try { return finaleUnsafe(spec); } catch (e) {
      if (run && !run.done && !run.finish) run = null; // a run that never got its finish()
      closeFinale('cancel');
      return false;
    }
  }

  /** aria-modal is not enough: the page behind the finale is made inert (and hidden from assistive
   *  tech) so Tab cannot wander into the form. Returns a restore function. */
  var OVERLAY = /\b(stroll-finale|stroll-skip|stroll-ghosts|orb-flight-layer|pl-intro)\b/;
  function inertBackground(dialog) {
    var kids = document.body && document.body.children ? Array.prototype.slice.call(document.body.children) : [];
    var saved = [];
    kids.forEach(function (el) {
      if (el === dialog || !el.setAttribute || /^(SCRIPT|STYLE|LINK|TEMPLATE)$/.test(el.tagName)) return;
      if (OVERLAY.test(el.className || '')) return;
      saved.push({ el: el, inert: el.hasAttribute('inert'), hidden: el.getAttribute('aria-hidden') });
      el.setAttribute('inert', '');
      el.setAttribute('aria-hidden', 'true');
    });
    return function restore() {
      saved.forEach(function (s) {
        if (!s.inert) s.el.removeAttribute('inert');
        if (s.hidden === null) s.el.removeAttribute('aria-hidden'); else s.el.setAttribute('aria-hidden', s.hidden);
      });
      saved = [];
    };
  }

  /** The body lives in a fixed layer, so it does not move with the finale's layout by itself: `fn` runs
   *  whenever its slot may have moved. Event driven (no frame loop). Returns a remover. */
  function watchLayout(els, fn) {
    var ro = null;
    if (root.addEventListener) {
      root.addEventListener('resize', fn);
      root.addEventListener('scroll', fn, true);
    }
    if (typeof root.ResizeObserver === 'function') {
      ro = new root.ResizeObserver(function () { fn(); });
      els.forEach(function (el) { ro.observe(el); });
    }
    return function remove() {
      if (root.removeEventListener) {
        root.removeEventListener('resize', fn);
        root.removeEventListener('scroll', fn, true);
      }
      if (ro) ro.disconnect();
    };
  }

  function finaleUnsafe(spec) {
    if (typeof document === 'undefined' || !document.body || !spec) return false;
    settle('cancel');
    stopAmbient();
    if (finaleOpen()) closeFinale('cancel');
    var avatar = spec.avatar || null;
    var host = document.getElementById('shape');
    var still = reduced(host);

    var el = make('section', 'stroll-finale', document.body);
    if (spec.studio) el.setAttribute('data-shaping', 'studio');
    // Registered at once, so closeFinale() can undo everything even if building it fails below.
    fin = { el: el, body: null, avatar: avatar, spec: spec, closed: false, onKey: null, focusTimer: null, heroAt: null, uninert: null, follow: null, unfollow: null };
    fin.uninert = inertBackground(el);
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'stroll-finale-title');
    var bg = make('div', 'stroll-finale-bg', el);
    bg.setAttribute('aria-hidden', 'true');
    var grain = make('div', 'stroll-finale-grain', el);
    grain.setAttribute('aria-hidden', 'true');
    // Constant markup only (an SVG noise filter, never user text).
    grain.innerHTML = '<svg width="100%" height="100%" aria-hidden="true" focusable="false"><filter id="stroll-grain">' +
      '<feTurbulence type="fractalNoise" baseFrequency="0.78" numOctaves="3" stitchTiles="stitch"/>' +
      '<feColorMatrix type="saturate" values="0"/></filter><rect width="100%" height="100%" filter="url(#stroll-grain)"/></svg>';
    var tone = make('div', 'stroll-finale-halftone', el);
    tone.setAttribute('aria-hidden', 'true');
    var content = make('div', 'stroll-finale-content', el);
    var hero = make('div', 'stroll-finale-hero', content);
    hero.setAttribute('aria-hidden', 'true');
    var title = make('h2', 'stroll-finale-title', content);
    title.id = 'stroll-finale-title';
    var titleText = spec.title || 'Treino feito';
    title.setAttribute('aria-label', titleText);
    var chars = [];
    for (var i = 0; i < titleText.length; i++) {
      var ch = make('span', titleText[i] === ' ' ? 'stroll-char is-space' : 'stroll-char', title);
      ch.setAttribute('aria-hidden', 'true');
      ch.textContent = titleText[i] === ' ' ? ' ' : titleText[i];
      chars.push(ch);
    }
    var sub = make('p', 'stroll-finale-sub', content);
    sub.textContent = spec.sub || '';
    var box = make('div', 'stroll-finale-card', content);
    var stats = make('div', 'stroll-finale-stats', box);
    (spec.stats || []).forEach(function (s) {
      var cell = make('div', 'stroll-finale-stat', stats);
      make('b', '', cell).textContent = String(s.value);
      make('small', '', cell).textContent = s.label;
    });
    var list = make('ul', 'stroll-finale-list', box);
    (spec.items || []).forEach(function (it) {
      var li = make('li', '', list);
      make('span', '', li).textContent = '✓ ' + it.name;
      make('span', '', li).textContent = it.meta || '';
    });
    var actions = make('div', 'stroll-finale-actions', content);
    var primary = null, secondary = null;
    if (spec.primary) {
      primary = make('button', 'stroll-finale-primary', actions);
      primary.type = 'button';
      primary.textContent = spec.primary.text;
      primary.addEventListener('click', function () { var fn = spec.primary.onClick; closeFinale('primary'); if (fn) fn(); });
    }
    if (spec.secondary) {
      secondary = make('button', 'stroll-finale-secondary', actions);
      secondary.type = 'button';
      secondary.textContent = spec.secondary.text;
      secondary.addEventListener('click', function () { var fn = spec.secondary.onClick; closeFinale('secondary'); if (fn) fn(); });
    }

    fin.onKey = function (e) {
      if (active() || e === skippedBy) return; // that key skipped the intro: it does not close too
      if (e && e.key === 'Escape') { closeFinale('escape'); if (spec.secondary && spec.secondary.onClick) spec.secondary.onClick(); }
    };
    document.addEventListener('keydown', fin.onKey);

    var focusPrimary = function () {
      // Only when nothing has focus: never pull focus away from where the user is.
      var a = document.activeElement;
      if (fin && !fin.closed && primary && primary.focus && (!a || a === document.body || a === document.documentElement)) {
        try { primary.focus({ preventScroll: true }); } catch (e) { primary.focus(); }
      }
    };

    var body = !still && avatar && avatar.borrowBody ? avatar.borrowBody() : null;
    fin.body = body;
    var r = newRun(null);
    var clock = make('div', 'stroll-clock', el);
    var removeSkip = null;
    var restore = [];
    var heroR = rect(hero);
    fin.heroAt = { x: heroR.cx, y: heroR.cy, size: heroR.width || 96 };
    if (!body) {
      // No flying body (reduced motion, no avatar): a static Ember in the hero slot and a cross-fade.
      // The header orb stays home, covered by the full-screen finale, so there is still one Ember.
      still = true;
      var orb = avatar && avatar.create ? avatar.create('happy', { progress: 1, form: 'revisao' }) : null;
      if (orb) hero.appendChild(orb);
    } else if (body.el.classList) {
      body.el.classList.add('is-celebrating');
    }

    /** Puts the body on its slot as laid out now. During the intro the baked route keeps playing and
     *  the `translate` property (it composes with the animated transform) adds what the slot moved. */
    function follow() {
      if (!body || !body.el || !body.el.style || !fin || fin.el !== el) return;
      var h = rect(hero), stage = rect(el);
      // The stage scales in during the intro: undo that to get the slot's final place.
      var k = !r.done && el.offsetWidth && stage.width ? stage.width / el.offsetWidth : 1;
      var to = { x: stage.cx + (h.cx - stage.cx) / k, y: stage.cy + (h.cy - stage.cy) / k, size: h.width / k || 96 };
      fin.heroAt = to;
      body.el.style.translate = r.done ? '' : px(to.x - heroR.cx) + ' ' + px(to.y - heroR.cy);
      if (r.done) body.el.style.transform = 'translate3d(' + (to.x - BODY / 2).toFixed(2) + 'px,' + (to.y - BODY / 2).toFixed(2) + 'px,0) scale(' + (to.size / BODY).toFixed(4) + ')';
    }
    if (body) {
      fin.follow = follow;
      fin.unfollow = watchLayout([el, content], follow);
    }

    function showCheer(staticPose) {
      if (!fin || fin.el !== el || !spec.studio || !avatar || !avatar.studio) return;
      if (fin.clearCheer) fin.clearCheer();
      fin.clearCheer = avatar.studio(body ? body.el : orb, 'cheer', staticPose);
    }
    function end(how) {
      if (r.done) return;
      r.done = true;
      cancelAll(r);
      if (how === 'skip') showCheer(true);
      if (removeSkip) removeSkip();
      removeSkip = null;
      restore.forEach(function (fn) { try { fn(); } catch (e) { /* ignore */ } });
      follow();
      if (run === r) run = null;
      if (how !== 'cancel') focusPrimary();
    }
    r.finish = end;
    fin.end = end;

    if (still) {
      showCheer(true);
      anim(r, el, [{ opacity: 0 }, { opacity: 1 }], 0, ms('--dur-reduced', 180), { easing: 'ease-out' });
      at(r, clock, ms('--dur-reduced', 180), function () { end('end'); });
      return true;
    }
    removeSkip = skipLayer(function () { end('skip'); });

    var parts = bodyParts(body);
    if (parts.svg && parts.svg.style) {
      var origin = parts.svg.style.transformOrigin || '';
      parts.svg.style.transformOrigin = '50% 86%';
      restore.push(function () { parts.svg.style.transformOrigin = origin; });
    }
    var tA = ms('--dur-anticipate', 100) + 10;
    var tHero = tA + ms('--dur-finale-leap', 470);
    at(r, clock, tHero, function () { showCheer(false); });
    var zero = { x: 0, y: 0, s: 0 };
    var motion = buildMotion({
      wps: [
        { t: 0, x: body.x, y: body.y, s: body.size, v: zero },
        { t: tA, x: body.x, y: body.y, s: body.size, v: zero },
        { t: tA + (tHero - tA) * 0.5, x: lerp(body.x, heroR.cx, 0.5), y: Math.min(body.y, heroR.cy) - 60, s: 64 },
        { t: tHero, x: heroR.cx, y: heroR.cy, s: heroR.width || 96, v: zero },
      ],
      impacts: [{ t: 0, d: tA * 2.4, a: 0.14 }],
      looks: [{ t0: tHero - 160, t1: tHero + 1, x: 0, y: 0 }],
      end: tHero,
    });
    anim(r, body.el, motion.wrapF, 0, motion.T, { fill: 'forwards' });
    anim(r, parts.svg, motion.squashF, 0, motion.T, {});
    anim(r, parts.gaze, motion.gazeF, 0, motion.T, {});
    anim(r, el, [{ opacity: 0, transform: 'scale(0.95)' }, { opacity: 1, transform: 'scale(1)' }], tA, ms('--dur-finale-bg', 480), { easing: ease('out') });

    var letterMs = ms('--dur-letter', 340), letterStagger = ms('--dur-letter-stagger', 48);
    chars.forEach(function (c, i) {
      anim(r, c, [
        { opacity: 0, filter: 'blur(6px)', transform: 'translateY(8px) scale(0.94)' },
        { opacity: 1, filter: 'blur(0px)', transform: 'none' },
      ], tHero + i * letterStagger, letterMs, { easing: ease('out') });
    });
    var hopMs = ms('--dur-celebrate-hop', 360);
    [22, 14].forEach(function (height, i) {
      anim(r, parts.svg, [
        { transform: 'translateY(0) scale(1.12, 0.86)' },
        { transform: 'translateY(' + (-height) + 'px) scale(0.92, 1.1)', offset: 0.44 },
        { transform: 'translateY(0) scale(1.08, 0.9)', offset: 0.82 },
        { transform: 'none' },
      ], tHero + i * hopMs, hopMs, { easing: ease('out') });
    });
    var summaryAt = tHero + Math.round(chars.length * letterStagger * 0.65);
    anim(r, sub, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], summaryAt, 280, { easing: ease('out') });
    anim(r, box, [{ opacity: 0, transform: 'translateY(14px) scale(0.96)' }, { opacity: 1, transform: 'none' }], summaryAt + 90, 340, { easing: ease('out') });
    anim(r, actions, [{ opacity: 0, transform: 'translateY(10px) scale(0.97)' }, { opacity: 1, transform: 'none' }], summaryAt + 170, 280, { easing: ease('out') });
    at(r, clock, Math.max(r.end || 0, tHero + 2 * hopMs), function () { end('end'); });
    return true;
  }

  function closeFinale(how) {
    if (!fin || fin.closed) return;
    var f = fin;
    f.closed = true;
    if (f.end) { try { f.end('cancel'); } catch (e) { /* ignore */ } }
    else if (run && !run.done && run.finish) { try { run.finish('cancel'); } catch (e) { /* ignore */ } }
    if (f.onKey) document.removeEventListener('keydown', f.onKey);
    if (f.unfollow) f.unfollow();
    if (f.clearCheer) f.clearCheer();
    if (f.follow) f.follow(); // leave from where the slot is now
    detach(f.el);
    if (f.uninert) f.uninert();
    if (f.body && f.avatar && f.avatar.releaseBody) {
      if (f.body.el && f.body.el.classList) f.body.el.classList.remove('is-celebrating');
      f.avatar.releaseBody(null, f.heroAt);
    }
    fin = null;
    try { if (f.spec.onClose) f.spec.onClose(how || 'close'); } catch (e) { /* ignore */ }
  }

  /* ambient life while perched ------------------------------------------------------------------- */

  var amb = { spec: null, anims: [], timers: [], bound: false };

  function stopAmbient() {
    while (amb.anims.length) { try { amb.anims.pop().cancel(); } catch (e) { /* ignore */ } }
    while (amb.timers.length) clearTimeout(amb.timers.pop());
  }
  function ambLater(ms0, fn) { amb.timers.push(setTimeout(fn, ms0 / rate)); }
  function ambAnim(el, frames, opts) {
    if (!el || !el.animate) return null;
    try {
      var a = el.animate(frames, opts);
      if (rate !== 1) a.playbackRate = rate;
      amb.anims.push(a);
      return a;
    } catch (e) { return null; }
  }
  function idleBody() {
    var s = amb.spec;
    if (!s || !s.avatar || !s.avatar.perchedBody || active() || finaleOpen()) return null;
    if (reduced(document.getElementById('shape'))) return null;
    if (document.hidden) return null;
    var a = document.activeElement;
    if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return null;
    return s.avatar.perchedBody();
  }
  function dirTo(from, el, mag) {
    var a = rect(from), b = rect(el);
    var dx = b.cx - a.cx, dy = b.cy - a.cy, len = Math.sqrt(dx * dx + dy * dy) || 1;
    return { x: dx / len * mag, y: dy / len * mag };
  }
  function glanceAt(body, d, hold) {
    var g = body.querySelector('.dt-gaze');
    var total = hold + 520, edge = 260 / total;
    var to = 'translate(' + d.x.toFixed(2) + 'px,' + d.y.toFixed(2) + 'px)';
    var curve = 'cubic-bezier(0.3, 0, 0.2, 1)';
    ambAnim(g, [
      { transform: 'translate(0px,0px)', easing: curve }, { transform: to, offset: edge },
      { transform: to, offset: 1 - edge, easing: curve }, { transform: 'translate(0px,0px)' },
    ], { duration: total });
  }
  function startAmbient() {
    stopAmbient();
    var body = idleBody();
    if (!body) return;
    var svg = body.querySelector('.dt-svg');
    if (svg && svg.style) svg.style.transformOrigin = '50% 86%';
    var curve = 'cubic-bezier(0.45, 0, 0.55, 1)';
    ambAnim(svg, [
      { transform: 'rotate(0deg) translateY(0px)', easing: curve },
      { transform: 'rotate(1.6deg) translateY(-0.6px)', offset: 0.25, easing: curve },
      { transform: 'rotate(0deg) translateY(0px)', offset: 0.5, easing: curve },
      { transform: 'rotate(-1.6deg) translateY(-0.6px)', offset: 0.75, easing: curve },
      { transform: 'rotate(0deg) translateY(0px)' },
    ], { duration: 5600, iterations: Infinity });
    ambientCycle();
  }
  function ambientCycle() {
    var targets = function () { try { return (amb.spec.targets && amb.spec.targets()) || {}; } catch (e) { return {}; } };
    ambLater(2200, function () {
      var body = idleBody();
      if (!body) { stopAmbient(); return; }
      var t = targets();
      if (t.look) glanceAt(body, dirTo(body, t.look, 3), 1100);
    });
    ambLater(6200, function () {
      var body = idleBody();
      if (!body) { stopAmbient(); return; }
      var t = targets();
      if (!t.peek) return;
      var curve = 'cubic-bezier(0.3, 0, 0.2, 1)';
      ambAnim(body.querySelector('.dt-anim'), [
        { transform: 'none', easing: curve },
        { transform: 'translate(1px,2px) rotate(8deg)', offset: 0.22 },
        { transform: 'translate(1px,2px) rotate(8deg)', offset: 0.78, easing: curve },
        { transform: 'none' },
      ], { duration: 1500, composite: 'add' });
      glanceAt(body, dirTo(body, t.peek, 3), 980);
    });
    ambLater(10400, function () { if (idleBody()) ambientCycle(); else stopAmbient(); });
  }
  function onInteract() {
    if (!amb.spec) return;
    stopAmbient();
    ambLater(2200, startAmbient);
  }
  /** Life between sets while Ember rests on a card: sway, a glance at the next field, a peek at the
   *  next card. Pointer-events none; any touch, key or scroll stops it at once. */
  function ambient(spec, delay) {
    amb.spec = spec || null;
    stopAmbient();
    if (!amb.spec || typeof document === 'undefined') return;
    if (!amb.bound && document.addEventListener) {
      amb.bound = true;
      document.addEventListener('pointerdown', onInteract, true);
      document.addEventListener('keydown', onInteract, true);
      document.addEventListener('scroll', onInteract, true);
    }
    ambLater(delay === undefined ? 1400 : delay, startAmbient);
  }

  var api = {
    reduced: reduced,
    exercise: exercise,
    finale: finale,
    finaleOpen: finaleOpen,
    closeFinale: closeFinale,
    active: active,
    settle: settle,
    ambient: ambient,
    stopAmbient: stopAmbient,
    speed: function (v) { if (isFinite(v) && v > 0) rate = v; return rate; },
    ms: ms,
    makeSpline: makeSpline,
    buildMotion: buildMotion,
    gaitAt: gaitAt,
  };
  root.ShapeStroll = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
