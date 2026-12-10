/**
 * Shape shared sliding indicator for tabs and segmented controls ("the pill travels").
 *
 * attach(container, key) adds one decorative `.seg-pill` child (aria-hidden) and, on the next
 * frame, measures the selected child (aria-selected / aria-checked / aria-pressed = "true") and
 * writes its box to CSS custom properties on the container: --seg-x, --seg-y, --seg-w, --seg-h.
 * styles.css moves the pill with transform + width from those, so nothing else reflows.
 *
 * - First paint never animates: the container only gets `seg-ready` (pill visible, the selected
 *   child's own fill turned off) after the first measurement, and `seg-anim` (the transition)
 *   only when there is a previous position to travel from.
 * - The screens rebuild their DOM on every selection, so the last box is remembered per `key`:
 *   a rebuilt control starts at the old box and slides to the new one.
 * - prefers-reduced-motion or data-motion="off": instant, no transition class at all.
 * - Window resize (and ResizeObserver where present) re-measures every attached control.
 * ARIA, ids and keyboard handling stay with the owner of the control; this only paints.
 */
(function (root) {
  'use strict';

  var memory = {}; // key -> { box, at }
  var TRAVEL_MS = 1500; // a remembered box older than this is a new visit: no travel, just place it
  var live = [];
  var listening = false;
  var observer = null;

  function doc() { return root.document || null; }

  function reducedMotion() {
    try {
      var d = doc();
      if (d && d.documentElement && d.documentElement.getAttribute('data-motion') === 'off') return true;
      return !!(typeof root.matchMedia === 'function' && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      return false;
    }
  }

  function nextFrame(fn) {
    if (typeof root.requestAnimationFrame === 'function') return root.requestAnimationFrame(fn);
    return root.setTimeout(fn, 0);
  }

  function isSelected(el) {
    if (!el || typeof el.getAttribute !== 'function') return false;
    return el.getAttribute('aria-selected') === 'true'
      || el.getAttribute('aria-checked') === 'true'
      || el.getAttribute('aria-pressed') === 'true';
  }

  function pillOf(container) {
    var kids = container.children || [];
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].classList && kids[i].classList.contains('seg-pill')) return kids[i];
    }
    return null;
  }

  function selectedOf(container) {
    var kids = container.children || [];
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].classList && kids[i].classList.contains('seg-pill')) continue;
      if (isSelected(kids[i])) return kids[i];
    }
    return null;
  }

  function connected(el) {
    if (typeof el.isConnected === 'boolean') return el.isConnected;
    var d = doc();
    for (var n = el; n; n = n.parentNode) if (n === d) return true;
    return false;
  }

  function ensurePill(container) {
    var pill = pillOf(container);
    if (pill) return pill;
    var d = container.ownerDocument || doc();
    pill = d.createElement('span');
    pill.className = 'seg-pill';
    pill.setAttribute('aria-hidden', 'true');
    // Last, so the options keep their indexes; it is absolutely positioned, out of the flow.
    container.appendChild(pill);
    return pill;
  }

  function boxOf(el) {
    return {
      x: Number(el.offsetLeft) || 0,
      y: Number(el.offsetTop) || 0,
      w: Number(el.offsetWidth) || 0,
      h: Number(el.offsetHeight) || 0,
    };
  }

  function same(a, b) {
    return !!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
  }

  function write(container, box) {
    var s = container.style;
    if (!s || typeof s.setProperty !== 'function') return;
    s.setProperty('--seg-x', box.x + 'px');
    s.setProperty('--seg-y', box.y + 'px');
    s.setProperty('--seg-w', box.w + 'px');
    s.setProperty('--seg-h', box.h + 'px');
  }

  function now() { return Date.now(); }

  /**
   * Measures now and moves the pill. `instant`: never animate (resize, fonts, reappearing).
   * Animates only from a known previous box: this control's own, or the same key's box saved
   * moments ago by the control this one replaced (a re-render after a selection).
   */
  function measure(container, instant) {
    if (!container || !connected(container)) return null;
    var pill = ensurePill(container);
    var sel = selectedOf(container);
    if (!sel) {
      container.classList.remove('seg-ready', 'seg-anim');
      return null;
    }
    var box = boxOf(sel);
    if (!box.w) return null; // not laid out (hidden): keep the child's own selected style
    var key = container.getAttribute('data-seg') || '';
    var remembered = key && memory[key] && now() - memory[key].at <= TRAVEL_MS ? memory[key].box : null;
    var prev = container._segBox || remembered;
    var animate = !instant && !!prev && !same(prev, box) && !reducedMotion();
    if (!animate) {
      container.classList.remove('seg-anim');
      write(container, box);
    } else {
      if (!container._segBox) {
        // Rebuilt control: start where the old one was, then travel.
        container.classList.remove('seg-anim');
        write(container, prev);
        container.classList.add('seg-ready');
        void pill.offsetWidth; // flush so the transition starts from `prev`
      }
      container.classList.add('seg-anim');
      write(container, box);
    }
    container.classList.add('seg-ready');
    container._segBox = box;
    if (key) memory[key] = { box: box, at: now() };
    return box;
  }

  function track(container) {
    if (live.indexOf(container) < 0) live.push(container);
    if (observer) {
      try { observer.observe(container); } catch (e) { /* older engines */ }
    }
    if (listening) return;
    listening = true;
    if (typeof root.addEventListener === 'function') root.addEventListener('resize', refreshAll);
    var d = doc();
    if (d && d.fonts && d.fonts.ready && typeof d.fonts.ready.then === 'function') {
      d.fonts.ready.then(function () { refreshAll(); }, function () { /* no fonts API */ });
    }
    if (typeof root.ResizeObserver === 'function') {
      observer = new root.ResizeObserver(function () { refreshAll(); });
      try { observer.observe(container); } catch (e) { observer = null; }
    }
  }

  /**
   * Resize, web fonts, a hidden control shown again: re-measure every attached control that is
   * still on the page, without animation. measure() also marks it ready, so a control that was
   * hidden at attach time gets its pill when it appears.
   */
  function refreshAll() {
    live = live.filter(function (c) {
      if (!connected(c)) {
        if (observer) { try { observer.unobserve(c); } catch (e) { /* gone */ } }
        return false;
      }
      return true;
    });
    live.forEach(function (c) {
      var sel = selectedOf(c);
      if (sel && c._segBox && c.classList.contains('seg-ready') && same(c._segBox, boxOf(sel))) return;
      measure(c, true);
    });
  }


  /**
   * Marks `container` as a sliding-indicator control and measures it on the next frame (the
   * caller usually appends it to the page right after building it). `key` keeps the position
   * across re-renders. Returns the container, so it can wrap an h(...) call.
   */
  function attach(container, key) {
    if (!container || typeof container.getAttribute !== 'function') return container;
    container.classList.add('has-seg-pill');
    if (key) container.setAttribute('data-seg', String(key));
    ensurePill(container);
    track(container);
    nextFrame(function () { measure(container); });
    return container;
  }

  /** For controls that flip aria-* in place: re-measure now (animated when it moved). */
  function refresh(container) {
    return measure(container);
  }

  var api = {
    attach: attach,
    refresh: refresh,
    refreshAll: refreshAll,
    _reset: function () { memory = {}; live = []; },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ShapeSegPill = api;
})(typeof window !== 'undefined' ? window : globalThis);
