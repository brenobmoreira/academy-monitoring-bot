/**
 * Motion layer of the Shape mini app. Decoration only: every function here animates elements that
 * are ALREADY in their final state, so the form never waits for an animation and nothing here can
 * block a tap. Classic script; exposes the browser global `ShapeMotion` (module.exports under Node
 * for the pure helper's tests). The app works unchanged without this file.
 *
 * Rules
 *   - transform and opacity only, through the Web Animations API; no layout is animated. Things that
 *     must "make room" or "close a gap" are moved with FLIP (one measurement, then a transform).
 *   - prefers-reduced-motion (or a WebView without Element.animate): every call is a no-op and the
 *     state change is instant.
 *   - no fill: 'forwards' except `handoff` and `out`, which the caller ends explicitly.
 *
 * API (all return quickly and never throw)
 *   viewIn(el, dir)        el's children enter, staggered: dir 1/-1 from the right/left (sibling
 *                          views), 0 rising (a deeper step, e.g. the review)
 *   settle(el)             el fades back in from 98.5% (coming back from a deeper step)
 *   stagger(list)          a list of blocks rises in one after another (cards of a session)
 *   enter(el)              one new block arrives
 *   review(el)             viewIn(el, 0) plus the avatar pop and the size meter filling
 *   pop(el)                a selected chip / filled status disc snaps into place
 *   roll(el, sign)         a number changed: it rolls in from below (+1) or above (-1); 0 = it hit
 *                          the limit and only nudges sideways
 *   fill(el)               roll every filled number inside el (values copied in at once)
 *   shake(elOrList)        "this needs a fix"
 *   snapshot(old, leave)   before replacing a card by its re-render; returns after(fresh, root):
 *                          blocks that stayed glide to their new place, new ones fade in, `leave`
 *                          (a block of the old card) fades out as a ghost, the cards below glide
 *   leave(el, root)        before a re-render that drops `el`; returns after(): a ghost of el fades
 *                          out where it was and what was below glides up
 *   out(el, done)          el fades out and then done() runs (true); false = not animating, the
 *                          caller hides el itself. keep(el) aborts it (el is needed again).
 *   handoff(el)            el lifts and dims while the payload is handed to Telegram; returns the
 *                          Animation (cancel() puts el back) or null
 *   match(o, n, ordered)   pure: pairs two lists of block signatures (see below)
 *   token(name, fallback)  a motion token from styles.css :root (`--ease-out`, `--dur-base`, ...);
 *                          `fallback` when the stylesheet is absent (Node, tests)
 *   ms(name, fallback)     the same token read as a number of milliseconds
 *
 * Curves and durations are CSS custom properties in styles.css (`--ease-*`, `--dur-*`) so motion.js,
 * src/stroll.js and the CSS transitions share one set of numbers; the literals below are fallbacks.
 * `data-motion="off"` on <html> turns every motion off, like prefers-reduced-motion.
 *
 * It also listens (passively, on document) for clicks on steppers and choice chips to roll the
 * number / pop the chosen chip after the app has handled the click.
 */
(function (root) {
  'use strict';

  var OUT = 'cubic-bezier(0.2, 0.8, 0.2, 1)';    // decelerate: things arriving & leaving cleanly
  var IN = 'cubic-bezier(0.4, 0, 1, 1)';         // kept for token compatibility
  var SPRING = 'cubic-bezier(0.3, 1.5, 0.5, 1)'; // a small overshoot, for pops only
  var DRAWER = 'cubic-bezier(0.32, 0.72, 0, 1)'; // Vaul / iOS sheet & tray curve
  var MS = { quick: 150, exit: 180, base: 220, pop: 240, shake: 300 };
  var CURVES = { out: OUT, in: IN, spring: SPRING, drawer: DRAWER };
  var STILL = 'none';

  var tokens = {};
  /** A CSS custom property of :root; misses are not cached (the stylesheet may still be loading). */
  function token(name, fallback) {
    if (Object.prototype.hasOwnProperty.call(tokens, name)) return tokens[name];
    var v = '';
    try {
      if (typeof document !== 'undefined' && document.documentElement && root.getComputedStyle) {
        v = String(root.getComputedStyle(document.documentElement).getPropertyValue(name) || '').trim();
      }
    } catch (e) { v = ''; }
    if (!v) return fallback;
    tokens[name] = v;
    return v;
  }
  function ms(name, fallback) {
    var v = parseFloat(token(name, ''));
    return isFinite(v) ? v : fallback;
  }
  function ease(kind) { return token('--ease-' + kind, CURVES[kind]); }
  function dur(kind) { return ms('--dur-' + kind, MS[kind]); }

  function reduced() {
    try {
      if (typeof document !== 'undefined' && document.documentElement && document.documentElement.getAttribute &&
          document.documentElement.getAttribute('data-motion') === 'off') return true;
      return !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { return true; }
  }
  function on() {
    return typeof Element !== 'undefined' && !!Element.prototype.animate && !reduced();
  }
  function play(el, frames, opts) {
    if (!el || !el.animate || !on()) return null;
    try { return el.animate(frames, opts); } catch (e) { return null; }
  }
  /** Wrap a public function: decoration must never break the app. */
  function safe(fn, fallback) {
    return function () {
      try { return fn.apply(null, arguments); } catch (e) { return fallback; }
    };
  }
  function visible(el) { var r = el.getBoundingClientRect(); return r.width > 0 || r.height > 0; }
  function glide(el, dy) {
    if (Math.abs(dy) < 1) return;
    play(el, [{ transform: 'translateY(' + dy + 'px)' }, { transform: STILL }], { duration: dur('base'), easing: ease('out') });
  }

  /* entrances -------------------------------------------------------------------------------- */

  function viewIn(el, dir) {
    if (!el || !on()) return;
    var from = dir ? 'translateX(' + (dir * 22) + 'px)' : 'translateY(12px)';
    var kids = el.children;
    for (var i = 0; i < kids.length; i++) {
      play(kids[i], [{ opacity: 0, transform: from }, { opacity: 1, transform: STILL }],
        { duration: dur('base'), delay: Math.min(i, 5) * 20, easing: ease('out'), fill: 'backwards' });
    }
  }
  function settle(el) {
    play(el, [{ opacity: 0, transform: 'scale(0.985)' }, { opacity: 1, transform: STILL }], { duration: 200, easing: ease('out') });
  }
  function stagger(list) {
    if (!list || !on()) return;
    for (var i = 0; i < list.length; i++) {
      play(list[i], [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: STILL }],
        { duration: dur('base'), delay: Math.min(i, 6) * 30, easing: ease('out'), fill: 'backwards' });
    }
  }
  function enter(el) {
    play(el, [{ opacity: 0, transform: 'translateY(10px) scale(0.97)' }, { opacity: 1, transform: STILL }], { duration: 260, easing: ease('out') });
  }
  function review(el) {
    if (!el || !on()) return;
    viewIn(el, 0);
    play(el.querySelector('.mascot-scene .shape'), [{ transform: 'scale(0.8)' }, { transform: STILL }], { duration: 320, easing: ease('spring') });
    var bar = el.querySelector('.meter-bar i');
    if (bar) {
      bar.style.transformOrigin = '0 50%';
      play(bar, [{ transform: 'scaleX(0)' }, { transform: STILL }], { duration: 420, delay: 120, easing: ease('out'), fill: 'backwards' });
    }
  }

  /* touch feedback --------------------------------------------------------------------------- */

  function pop(el) {
    play(el, [{ transform: 'scale(0.9)' }, { transform: STILL }], { duration: dur('pop'), easing: ease('spring') });
  }
  function roll(el, sign) {
    if (!sign) {
      play(el, [{ transform: STILL }, { transform: 'translateX(-4px)' }, { transform: 'translateX(3px)' }, { transform: STILL }], { duration: dur('exit'), easing: 'ease-out' });
      return;
    }
    play(el, [{ opacity: 0.15, transform: 'translateY(' + (sign * 9) + 'px)' }, { opacity: 1, transform: STILL }], { duration: dur('quick'), easing: ease('out') });
  }
  function fill(el) {
    if (!el || !on()) return;
    var inputs = el.querySelectorAll('.step-input');
    var n = 0;
    for (var i = 0; i < inputs.length; i++) {
      if (!inputs[i].value) continue;
      play(inputs[i], [{ opacity: 0, transform: 'translateY(9px)' }, { opacity: 1, transform: STILL }],
        { duration: dur('base'), delay: Math.min(n++, 8) * 25, easing: ease('out'), fill: 'backwards' });
    }
  }
  function shake(target) {
    if (!target || !on()) return;
    var list = target.nodeType ? [target] : target;
    for (var i = 0; i < list.length; i++) {
      play(list[i], [{ transform: STILL }, { transform: 'translateX(-6px)' }, { transform: 'translateX(5px)' },
        { transform: 'translateX(-3px)' }, { transform: 'translateX(2px)' }, { transform: STILL }], { duration: dur('shake'), easing: 'ease-in-out' });
    }
  }

  /* leaving: a ghost fades out where the element was ------------------------------------------- */

  function ghost(el) {
    var r = el.getBoundingClientRect();
    if (!r.width || !r.height || !document.body) return;
    var g = el.cloneNode(true);
    var ids = g.querySelectorAll('[id]');
    for (var i = 0; i < ids.length; i++) ids[i].removeAttribute('id');
    g.removeAttribute('id');
    g.setAttribute('aria-hidden', 'true');
    g.setAttribute('inert', '');
    var bare = /rgba\(.*,\s*0\)|transparent/.test(getComputedStyle(el).backgroundColor);
    g.style.cssText += ';position:absolute;margin:0;box-sizing:border-box;pointer-events:none;z-index:4;' +
      'left:' + (r.left + root.pageXOffset) + 'px;top:' + (r.top + root.pageYOffset) + 'px;' +
      'width:' + r.width + 'px;height:' + r.height + 'px;' + (bare ? 'background:var(--surface);' : '');
    document.body.appendChild(g);
    var drop = function () { if (g.parentNode) g.parentNode.removeChild(g); };
    var a = play(g, [{ opacity: 1, transform: STILL }, { opacity: 0, transform: 'scale(0.96)' }], { duration: dur('exit'), easing: ease('out'), fill: 'forwards' });
    if (!a) { drop(); return; }
    a.onfinish = drop;
    a.oncancel = drop;
    setTimeout(drop, dur('exit') + 250);
  }

  /** Elements of `node` that start at or below page-Y `y` (descending only into what straddles it). */
  function below(node, y, out) {
    var kids = node.children;
    for (var i = 0; i < kids.length; i++) {
      var r = kids[i].getBoundingClientRect();
      if (!r.width && !r.height) continue;
      var top = r.top + root.pageYOffset;
      if (top >= y - 1) out.push(kids[i]);
      else if (top + r.height > y + 1) below(kids[i], y, out);
    }
    return out;
  }

  function leave(el, container) {
    if (!el || !container || !on() || !visible(el)) return null;
    var r = el.getBoundingClientRect();
    var next = el.nextElementSibling, prev = el.previousElementSibling;
    var gap = next ? next.getBoundingClientRect().top - r.bottom : prev ? r.top - prev.getBoundingClientRect().bottom : 0;
    var y = r.top + root.pageYOffset;
    var h0 = container.getBoundingClientRect().height;
    ghost(el);
    return safe(function () {
      // Only close the gap if the content really got shorter (an empty state may be taller).
      if (container.getBoundingClientRect().height > h0 - 1) return;
      var list = below(container, y, []);
      for (var i = 0; i < list.length; i++) glide(list[i], r.height + Math.max(0, gap));
    });
  }

  /* a card replaced by its re-render ----------------------------------------------------------- */

  function sig(el) {
    var label = el.querySelector('.set-label, .field-label > span, .card-name');
    return el.className + '|' + (label ? label.textContent : '');
  }
  /** The blocks of a card: its head and each visible child of its body. */
  function blocks(card, skip) {
    var out = [];
    var head = card.firstElementChild;
    if (!head) return out;
    out.push(head);
    var body = head.nextElementSibling;
    var kids = body ? body.children : [];
    for (var i = 0; i < kids.length; i++) if (kids[i] !== skip && visible(kids[i])) out.push(kids[i]);
    return out;
  }

  /**
   * Pair the blocks before (signatures `o`) and after (`n`) a re-render. Returns, for each index of
   * `n`, the index in `o` it came from, or -1 for a block that is new; null when it cannot tell.
   * `ordered`: the caller already took the removed block out of `o`, so equal lengths pair in order
   * even if labels were renumbered ("Série 2" became "Série 1").
   */
  function match(o, n, ordered) {
    var map = [], i, k;
    if (n.length === o.length) {
      for (i = 0; i < n.length; i++) {
        if (!ordered && n[i] !== o[i]) return null;
        map.push(i);
      }
      return map;
    }
    if (n.length > o.length) {
      var extra = n.length - o.length;
      for (i = 0, k = 0; i < n.length; i++) {
        if (extra > 0 && o.indexOf(n[i]) < 0) { map.push(-1); extra--; } else map.push(k++);
      }
      return extra === 0 && k === o.length ? map : null;
    }
    var gone = o.length - n.length;
    for (i = 0, k = 0; i < o.length && k < n.length; i++) {
      if (gone > 0 && n.indexOf(o[i]) < 0) { gone--; continue; }
      map.push(i);
      k++;
    }
    gone -= o.length - i;
    return gone === 0 && map.length === n.length ? map : null;
  }

  function snapshot(old, leaving) {
    if (!old || !on() || !visible(old)) return null;
    var box = old.getBoundingClientRect();
    var list = blocks(old, leaving);
    var before = list.map(function (b) { return { sig: sig(b), top: b.getBoundingClientRect().top - box.top }; });
    var head = old.firstElementChild;
    var wasOpen = head ? head.getAttribute('aria-expanded') : null;
    if (leaving && visible(leaving)) ghost(leaving);
    return safe(function (fresh, container) {
      var now = fresh.getBoundingClientRect();
      var fl = blocks(fresh, null);
      var tops = fl.map(function (b) { return b.getBoundingClientRect().top - now.top; });
      var map = match(before.map(function (b) { return b.sig; }), fl.map(sig), !!leaving);
      for (var i = 0; i < fl.length; i++) {
        if (!map) { if (i) play(fl[i], [{ opacity: 0 }, { opacity: 1 }], { duration: dur('quick'), easing: 'ease-out' }); continue; }
        if (map[i] < 0) play(fl[i], [{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: STILL }], { duration: dur('base'), easing: ease('out') });
        else glide(fl[i], before[map[i]].top - tops[i]);
      }
      var nowHead = fresh.firstElementChild;
      var open = nowHead ? nowHead.getAttribute('aria-expanded') : null;
      if (open !== wasOpen && nowHead) {
        play(nowHead.querySelector('.chev'), [{ transform: 'rotate(' + (open === 'true' ? 0 : 180) + 'deg)' }, { transform: 'rotate(' + (open === 'true' ? 180 : 0) + 'deg)' }],
          { duration: dur('base'), easing: ease('out') });
      }
      // Everything after the card, up to the container, follows its new height.
      var dy = box.height - now.height;
      for (var n = fresh; n && n !== container; n = n.parentNode) {
        for (var s = n.nextElementSibling; s; s = s.nextElementSibling) glide(s, dy);
      }
    });
  }

  /* sheet / hand-off --------------------------------------------------------------------------- */

  function out(el, done) {
    if (!el || !on()) return false;
    if (el._out) return true;
    var slide = el.classList && (el.classList.contains('sheet') || el.classList.contains('sc-modal'));
    var a = play(el, [{ opacity: 1, transform: STILL }, { opacity: 0, transform: slide ? 'translateY(48px)' : STILL }],
      { duration: dur('exit'), easing: ease('out'), fill: 'forwards' });
    if (!a) return false;
    el._out = a;
    el.style.pointerEvents = 'none'; // what is leaving never catches a tap
    a.onfinish = function () {
      if (el._out !== a) return;
      el._out = null;
      done();
      a.cancel();
      el.style.pointerEvents = '';
    };
    return true;
  }
  function keep(el) {
    if (!el || !el._out) return;
    var a = el._out;
    el._out = null;
    a.cancel();
    el.style.pointerEvents = '';
  }
  function handoff(el) {
    return play(el, [{ opacity: 1, transform: STILL }, { opacity: 0.35, transform: 'translateY(-10px)' }], { duration: 260, easing: ease('out'), fill: 'forwards' });
  }

  /* copy button micro-swap (never unmounts, never steals focus, never mutates textContent) ----- */

  var copiedFlashTimers = typeof WeakMap === 'function' ? new WeakMap() : null;

  function cancelFlashCopied(btn) {
    if (!btn) return;
    var timer = copiedFlashTimers ? copiedFlashTimers.get(btn) : btn._copiedFlashTimer;
    if (timer) {
      clearTimeout(timer);
      if (copiedFlashTimers) copiedFlashTimers.delete(btn);
      else btn._copiedFlashTimer = null;
    }
    if (btn.isConnected !== false && btn.classList) {
      try { btn.classList.remove('is-copied-flash'); } catch (e) { /* ignore */ }
    }
  }

  function flashCopied(btn, opts) {
    if (!btn || reduced() || btn.isConnected === false) return;
    var duration = (opts && typeof opts.duration === 'number' && opts.duration > 0) ? opts.duration : 180;
    var prev = copiedFlashTimers ? copiedFlashTimers.get(btn) : btn._copiedFlashTimer;
    if (prev) {
      clearTimeout(prev);
      if (copiedFlashTimers) copiedFlashTimers.delete(btn);
      else btn._copiedFlashTimer = null;
    }
    if (btn.classList) {
      btn.classList.remove('is-copied-flash');
      try { void btn.offsetWidth; } catch (e) { /* ignore */ }
      btn.classList.add('is-copied-flash');
      var timer = setTimeout(function () {
        if (copiedFlashTimers) copiedFlashTimers.delete(btn);
        else btn._copiedFlashTimer = null;
        if (btn.isConnected === false) return;
        try { btn.classList.remove('is-copied-flash'); } catch (e) { /* ignore */ }
      }, duration);
      if (copiedFlashTimers) copiedFlashTimers.set(btn, timer);
      else btn._copiedFlashTimer = timer;
    }
  }

  /* Vaul-style bottom sheet drag-to-dismiss ---------------------------------------------------- */

  function attachSheetDrag(sheetEl, handleEl, onClose) {
    var noop = function () {};
    if (!sheetEl || !handleEl || typeof handleEl.addEventListener !== 'function') return noop;
    var dragging = false;
    var activeId = null;
    var startY = 0;
    var startTime = 0;
    var lastY = 0;
    var snapTimer = null;

    function clearSnap() {
      if (snapTimer) {
        clearTimeout(snapTimer);
        snapTimer = null;
      }
    }

    function onDown(e) {
      if (!e) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      clearSnap();
      dragging = true;
      activeId = e.pointerId;
      startY = typeof e.clientY === 'number' ? e.clientY : 0;
      lastY = startY;
      startTime = (typeof e.timeStamp === 'number' && e.timeStamp > 0) ? e.timeStamp : Date.now();
      if (sheetEl.style) sheetEl.style.transition = 'none';
      if (typeof handleEl.setPointerCapture === 'function' && e.pointerId !== undefined) {
        try { handleEl.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
    }

    function onMove(e) {
      if (!dragging || !e) return;
      if (activeId !== undefined && e.pointerId !== undefined && e.pointerId !== activeId) return;
      var y = typeof e.clientY === 'number' ? e.clientY : lastY;
      lastY = y;
      var rawDy = y - startY;
      var dy = rawDy < 0 ? (rawDy * 0.18) : rawDy;
      if (sheetEl.style) sheetEl.style.transform = 'translateY(' + dy.toFixed(1) + 'px)';
    }

    function onEnd(e) {
      if (!dragging) return;
      if (e && activeId !== undefined && e.pointerId !== undefined && e.pointerId !== activeId) return;
      dragging = false;
      var pid = activeId;
      activeId = null;
      if (typeof handleEl.releasePointerCapture === 'function' && pid !== null && pid !== undefined) {
        try { handleEl.releasePointerCapture(pid); } catch (err) { /* ignore */ }
      }
      var endY = (e && typeof e.clientY === 'number') ? e.clientY : lastY;
      var rawDy = endY - startY;
      var endTime = (e && typeof e.timeStamp === 'number' && e.timeStamp > 0) ? e.timeStamp : Date.now();
      var dt = Math.max(1, endTime - startTime);
      var velocity = rawDy / dt;
      var shouldClose = e && e.type === 'pointerup' && (rawDy > 80 || (rawDy > 0 && velocity > 0.45));
      if (shouldClose) {
        clearSnap();
        if (sheetEl.style) {
          sheetEl.style.transition = '';
          sheetEl.style.transform = '';
        }
        if (typeof onClose === 'function') onClose();
        return;
      }
      if (reduced()) {
        if (sheetEl.style) {
          sheetEl.style.transition = '';
          sheetEl.style.transform = '';
        }
      } else {
        if (sheetEl.style) {
          sheetEl.style.transition = 'transform 220ms ' + ease('drawer');
          sheetEl.style.transform = '';
        }
        clearSnap();
        snapTimer = setTimeout(function () {
          snapTimer = null;
          if (sheetEl.style) sheetEl.style.transition = '';
        }, 240);
      }
    }

    handleEl.addEventListener('pointerdown', onDown);
    handleEl.addEventListener('pointermove', onMove);
    handleEl.addEventListener('pointerup', onEnd);
    handleEl.addEventListener('pointercancel', onEnd);

    return function detach() {
      var pid = activeId;
      dragging = false;
      activeId = null;
      if (pid !== null && pid !== undefined && typeof handleEl.releasePointerCapture === 'function') {
        try { handleEl.releasePointerCapture(pid); } catch (err) { /* ignore */ }
      }
      clearSnap();
      if (typeof handleEl.removeEventListener === 'function') {
        handleEl.removeEventListener('pointerdown', onDown);
        handleEl.removeEventListener('pointermove', onMove);
        handleEl.removeEventListener('pointerup', onEnd);
        handleEl.removeEventListener('pointercancel', onEnd);
      }
      if (sheetEl.style) {
        sheetEl.style.transition = '';
        sheetEl.style.transform = '';
      }
    };
  }

  /* Sonner-style stacked mini-toasts (max 2, swipe-to-dismiss, XSS-safe, account-isolated) ----- */

  var activeToasts = [];
  var leavingToasts = [];
  var toastViewport = null;

  function ensureToastViewport() {
    if (typeof document === 'undefined' || !document.body) return null;
    if (toastViewport && toastViewport.parentNode) return toastViewport;
    var existing = typeof document.getElementById === 'function' ? document.getElementById('st-viewport') : null;
    if (existing) {
      toastViewport = existing;
      return toastViewport;
    }
    var vp = document.createElement('div');
    vp.id = 'st-viewport';
    vp.className = 'st-viewport';
    document.body.appendChild(vp);
    toastViewport = vp;
    return vp;
  }

  function syncToastStack() {
    var len = activeToasts.length;
    for (var i = 0; i < len; i++) {
      var pos = len - 1 - i; // 0 = newest (front), 1 = older (back)
      var item = activeToasts[i];
      if (item && item.el && typeof item.el.setAttribute === 'function') {
        item.el.setAttribute('data-stack-pos', String(pos));
      }
    }
  }

  function maybeRemoveToastViewport() {
    if (!activeToasts.length && !leavingToasts.length && toastViewport && toastViewport.parentNode && !toastViewport.children.length) {
      toastViewport.parentNode.removeChild(toastViewport);
      toastViewport = null;
    }
  }

  function destroyToastEntry(entry) {
    if (!entry) return;
    entry.closed = true;
    if (entry.actionBtn) {
      entry.actionBtn.disabled = true;
    }
    if (entry.el) {
      if (typeof entry.el.setAttribute === 'function') entry.el.setAttribute('inert', '');
      try { entry.el.inert = true; } catch (e) { /* ignore */ }
    }
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (entry.exitTimer) {
      clearTimeout(entry.exitTimer);
      entry.exitTimer = null;
    }
    if (entry.exitAnim) {
      var anim = entry.exitAnim;
      entry.exitAnim = null;
      anim.onfinish = null;
      anim.oncancel = null;
      try { if (typeof anim.cancel === 'function') anim.cancel(); } catch (e) { /* ignore */ }
    }
    if (typeof entry.cleanupSwipe === 'function') {
      try { entry.cleanupSwipe(); } catch (e) { /* ignore */ }
      entry.cleanupSwipe = null;
    }
    var lIdx = leavingToasts.indexOf(entry);
    if (lIdx >= 0) leavingToasts.splice(lIdx, 1);
    if (entry.el && entry.el.parentNode) {
      entry.el.parentNode.removeChild(entry.el);
    }
  }

  function clearToasts() {
    var list = activeToasts.concat(leavingToasts);
    activeToasts = [];
    leavingToasts = [];
    for (var i = 0; i < list.length; i++) {
      destroyToastEntry(list[i]);
    }
    if (toastViewport && toastViewport.parentNode) {
      toastViewport.parentNode.removeChild(toastViewport);
    }
    toastViewport = null;
  }

  function toast(text, opts) {
    var msg = String(text === null || text === undefined ? '' : text).trim();
    if (!msg) return null;
    var vp = ensureToastViewport();
    if (!vp) return null;

    var o = opts || {};
    var duration = (typeof o.duration === 'number' && isFinite(o.duration) && o.duration >= 0) ? o.duration : 3200;

    // Enforce max 2 stacked toasts: evict oldest immediately
    while (activeToasts.length >= 2) {
      var oldest = activeToasts.shift();
      destroyToastEntry(oldest);
    }

    var node = document.createElement('div');
    node.className = 'st-toast';
    node.setAttribute('role', 'status');
    node.setAttribute('aria-live', 'polite');

    var span = document.createElement('span');
    span.className = 'st-toast-text';
    span.textContent = msg;
    node.appendChild(span);

    var entry = { el: node, timer: null, exitTimer: null, exitAnim: null, closed: false, actionBtn: null, cleanupSwipe: null };

    function dismiss(immediate) {
      if (entry.closed) return;
      entry.closed = true;
      if (entry.actionBtn) {
        entry.actionBtn.disabled = true;
      }
      if (typeof node.setAttribute === 'function') node.setAttribute('inert', '');
      try { node.inert = true; } catch (e) { /* ignore */ }
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      var idx = activeToasts.indexOf(entry);
      if (idx >= 0) activeToasts.splice(idx, 1);
      syncToastStack();

      if (immediate || !on()) {
        destroyToastEntry(entry);
        maybeRemoveToastViewport();
        return;
      }

      if (typeof entry.cleanupSwipe === 'function') {
        try { entry.cleanupSwipe(); } catch (e) { /* ignore */ }
        entry.cleanupSwipe = null;
      }
      if (node.style) node.style.pointerEvents = 'none';
      leavingToasts.push(entry);
      var finish = function () {
        destroyToastEntry(entry);
        maybeRemoveToastViewport();
      };
      var anim = play(node, [{ opacity: 1, transform: STILL }, { opacity: 0, transform: 'translateY(12px)' }],
        { duration: dur('exit'), easing: ease('out'), fill: 'forwards' });
      if (!anim) {
        finish();
        return;
      }
      entry.exitAnim = anim;
      anim.onfinish = finish;
      anim.oncancel = finish;
      entry.exitTimer = setTimeout(finish, dur('exit') + 120);
    }

    if (o.actionLabel && typeof o.onAction === 'function') {
      var actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      actionBtn.className = 'st-toast-action';
      actionBtn.textContent = String(o.actionLabel);
      actionBtn.addEventListener('click', function () {
        if (entry.closed) return;
        try { o.onAction(); } catch (e) { /* ignore */ }
        dismiss(false);
      });
      entry.actionBtn = actionBtn;
      node.appendChild(actionBtn);
    }

    // Swipe-to-dismiss via Pointer Events
    if (typeof node.addEventListener === 'function') {
      var swiping = false;
      var sId = null;
      var sx = 0;
      var sy = 0;
      var lastDx = 0;
      var lastDy = 0;

      var onSwipeDown = function (e) {
        if (!e || entry.closed) return;
        if (e.target && typeof e.target.closest === 'function' && e.target.closest('.st-toast-action')) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        swiping = true;
        sId = e.pointerId;
        sx = typeof e.clientX === 'number' ? e.clientX : 0;
        sy = typeof e.clientY === 'number' ? e.clientY : 0;
        lastDx = 0;
        lastDy = 0;
        if (node.style) node.style.transition = 'none';
      };
      var onSwipeMove = function (e) {
        if (!swiping || !e) return;
        if (sId !== undefined && e.pointerId !== undefined && e.pointerId !== sId) return;
        lastDx = (typeof e.clientX === 'number' ? e.clientX : sx) - sx;
        lastDy = Math.max(0, (typeof e.clientY === 'number' ? e.clientY : sy) - sy);
        if (node.style) {
          node.style.transform = 'translate(' + lastDx.toFixed(1) + 'px, ' + lastDy.toFixed(1) + 'px)';
        }
      };
      var onSwipeEnd = function (e) {
        if (!swiping) return;
        if (e && sId !== undefined && e.pointerId !== undefined && e.pointerId !== sId) return;
        swiping = false;
        sId = null;
        var dx = (e && typeof e.clientX === 'number') ? (e.clientX - sx) : lastDx;
        var dy = (e && typeof e.clientY === 'number') ? Math.max(0, e.clientY - sy) : lastDy;
        if (e && e.type === 'pointerup' && (Math.abs(dx) > 48 || dy > 36)) {
          dismiss(false);
        } else if (node.style) {
          node.style.transition = '';
          node.style.transform = '';
        }
      };

      node.addEventListener('pointerdown', onSwipeDown);
      node.addEventListener('pointermove', onSwipeMove);
      node.addEventListener('pointerup', onSwipeEnd);
      node.addEventListener('pointercancel', onSwipeEnd);
      entry.cleanupSwipe = function () {
        if (typeof node.removeEventListener === 'function') {
          node.removeEventListener('pointerdown', onSwipeDown);
          node.removeEventListener('pointermove', onSwipeMove);
          node.removeEventListener('pointerup', onSwipeEnd);
          node.removeEventListener('pointercancel', onSwipeEnd);
        }
      };
    }

    activeToasts.push(entry);
    vp.appendChild(node);
    syncToastStack();

    if (on()) {
      play(node, [{ opacity: 0, transform: 'translateY(16px) scale(0.96)' }, { opacity: 1, transform: STILL }],
        { duration: dur('base'), easing: ease('drawer') });
    }

    if (duration > 0) {
      entry.timer = setTimeout(function () { dismiss(false); }, duration);
    }

    return { dismiss: dismiss, el: node };
  }

  /* passive listeners: steppers roll, the chosen chip pops ------------------------------------- */

  function read(el) { return 'value' in el && el.tagName !== 'OUTPUT' ? el.value : el.textContent; }
  function isOn(el) {
    return el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-pressed') === 'true';
  }
  function wire() {
    var CHOICE = '.chip, .date-chip, .seg button';
    var pending = null;
    // iOS only applies :active (the press feedback in styles.css) when a touch listener exists.
    document.addEventListener('touchstart', function () {}, { passive: true });
    document.addEventListener('click', function (e) {
      pending = null;
      var t = e.target;
      if (!t || !t.closest || !on()) return;
      var step = t.closest('.step-btn, .mini-step button');
      if (step) {
        var holder = step.parentNode;
        var field = holder.querySelector('input, output');
        if (field) pending = { field: field, before: read(field), sign: step === holder.firstElementChild ? -1 : 1 };
        return;
      }
      var choice = t.closest(CHOICE);
      if (choice && !isOn(choice)) pending = { choice: choice.className + '|' + choice.textContent };
    }, true);
    document.addEventListener('click', safe(function () {
      var p = pending;
      pending = null;
      if (!p) return;
      if (p.field) { roll(p.field, read(p.field) === p.before ? 0 : p.sign); return; }
      // The app re-rendered: the chosen chip is a new element with the same class and text.
      var all = document.querySelectorAll(CHOICE);
      for (var i = 0; i < all.length; i++) {
        if (isOn(all[i]) && all[i].className + '|' + all[i].textContent === p.choice) { pop(all[i]); return; }
      }
    }));
  }

  var api = {
    viewIn: safe(viewIn), settle: safe(settle), stagger: safe(stagger), enter: safe(enter), review: safe(review),
    pop: safe(pop), roll: safe(roll), fill: safe(fill), shake: safe(shake),
    snapshot: safe(snapshot, null), leave: safe(leave, null),
    out: safe(out, false), keep: safe(keep), handoff: safe(handoff, null),
    flashCopied: safe(flashCopied),
    cancelFlashCopied: safe(cancelFlashCopied),
    attachSheetDrag: safe(attachSheetDrag, function () {}),
    toast: safe(toast, null),
    clearToasts: safe(clearToasts),
    match: match, enabled: on, token: token, ms: ms,
  };

  if (typeof document !== 'undefined' && document.addEventListener) { try { wire(); } catch (e) { /* decoration only */ } }
  root.ShapeMotion = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
