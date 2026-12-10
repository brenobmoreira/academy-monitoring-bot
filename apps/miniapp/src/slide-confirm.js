/**
 * Shape "slide to confirm": the last step of an action that cannot be undone.
 *
 * render(h, opts) returns a track with a thumb the person drags to the end. Releasing before
 * 90% springs the thumb back; reaching the end shows the done state and calls onConfirm once.
 * If onConfirm returns false (the action did not start) or a Promise that rejects or resolves
 * false, the thumb goes back to the start with a short "try again" text and stays usable.
 *
 * - Pointer Events (touch + mouse), one pointer at a time. `touch-action: none` lives on the
 *   thumb only (styles.css), so a vertical swipe anywhere else on the track still scrolls.
 *   A cancelled or lost pointer always springs back, it never confirms.
 * - The thumb is role="slider" with aria-valuemin/max/now/valuetext and a hint through
 *   aria-describedby. Keyboard: arrows and End only move the thumb (up to 100%), Home/Escape
 *   reset; Enter or Space confirm when the thumb is at 100%, or when held for HOLD_MS.
 *   Auto-repeat never confirms.
 * - Screen readers: a visually hidden button ("Confirmar: …") that shows itself when focused
 *   confirms in one activation, since mobile screen readers cannot drag.
 * - prefers-reduced-motion or data-motion="off": no spring, every state is instant.
 * - busy (request in flight), disabled and offline render an inert track with their own text.
 *   Offline follows the browser: one pair of window listeners serves every mounted slider, and
 *   a slider that left the page is dropped from that list.
 * Markup is never parsed: every string reaches the page through h() / textContent.
 */
(function (root) {
  'use strict';

  var THRESHOLD = 0.9;
  var STEP = 0.25;
  var HOLD_MS = 700;
  var SPRING_MS = 320;
  var HINT = 'Arraste até o fim. No teclado, leve até 100% com as setas e pressione Enter, ou segure Enter.';

  var uid = 0;
  var live = []; // { node, setOffline, seen, misses }
  var listening = false;

  function reducedMotion() {
    try {
      var d = root.document;
      if (d && d.documentElement && d.documentElement.getAttribute('data-motion') === 'off') return true;
      return !!(typeof root.matchMedia === 'function' && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      return false;
    }
  }

  function connected(el) {
    if (!el) return false;
    if (typeof el.isConnected === 'boolean') return el.isConnected;
    var d = el.ownerDocument || root.document;
    for (var n = el; n; n = n.parentNode) if (n === d) return true;
    return false;
  }

  /** Drops sliders that left the page (or never reached it after two checks). */
  function prune() {
    live = live.filter(function (r) {
      if (connected(r.node)) { r.seen = true; r.misses = 0; return true; }
      r.misses += 1;
      return !r.seen && r.misses < 2;
    });
  }

  function onNetwork(e) {
    var off = e && e.type === 'offline' ? true
      : e && e.type === 'online' ? false
        : !!(root.navigator && root.navigator.onLine === false);
    prune();
    live.slice().forEach(function (r) { r.setOffline(off); });
  }

  function listen() {
    if (listening || typeof root.addEventListener !== 'function') return;
    listening = true;
    root.addEventListener('online', onNetwork);
    root.addEventListener('offline', onNetwork);
  }

  function width(el) {
    if (!el) return 0;
    var r = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
    return (r && r.width) || Number(el.offsetWidth) || 0;
  }

  /**
   * opts: {
   *   id: id of the focusable thumb (focus management, tests),
   *   label: text on the track ("Deslize para remover"),
   *   ariaLabel: what is being confirmed ("Remover Breno da liga"),
   *   doneLabel, busyLabel, offlineLabel, failLabel,
   *   busy, disabled, offline: booleans for the inert states,
   *   onConfirm: function, called at most once per attempt; return false (or a Promise that
   *     rejects / resolves false) when the action did not happen, to get the slider back,
   *   className: extra class on the track
   * }
   */
  function render(h, opts) {
    var o = opts || {};
    var label = String(o.label || 'Deslize para confirmar');
    var ariaLabel = String(o.ariaLabel || label);
    var doneLabel = String(o.doneLabel || 'Confirmado');
    var busyLabel = String(o.busyLabel || doneLabel);
    var offlineLabel = String(o.offlineLabel || 'Sem conexão');
    var failLabel = String(o.failLabel || 'Não deu certo. Deslize de novo.');
    var busy = !!o.busy;
    var disabled = !!o.disabled;
    var offline = !!o.offline;
    var confirmed = busy;
    var failed = false;
    var progress = busy ? 1 : 0; // 0..1
    var maxPx = 0;
    var dragging = false;
    var moved = false; // a tap is not a drag: only real movement can confirm
    var pointer = null;
    var startX = 0;
    var holdTimer = null;
    var springTimer = null;

    function inert() { return busy || disabled || offline; }

    var baseId = o.id || ('slide-confirm-' + (++uid));
    var hint = h('span', { class: 'sr-only', id: baseId + '-hint', text: HINT });
    var labelEl = h('span', { class: 'slide-confirm-label', 'aria-hidden': 'true' });
    var fill = h('span', { class: 'slide-confirm-fill', 'aria-hidden': 'true' });
    var thumb = h('div', {
      class: 'slide-confirm-thumb',
      id: o.id || undefined,
      role: 'slider',
      tabindex: '0',
      'aria-label': ariaLabel,
      'aria-describedby': baseId + '-hint',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': '0',
      'aria-busy': busy ? 'true' : undefined,
    }, h('span', { class: 'slide-confirm-arrow', 'aria-hidden': 'true', text: '→' }));
    var srBtn = h('button', { type: 'button', class: 'slide-confirm-sr', text: 'Confirmar: ' + ariaLabel });
    var track = h('div', { class: 'slide-confirm' + (o.className ? ' ' + o.className : '') }, fill, labelEl, thumb);
    var wrap = h('div', { class: 'slide-confirm-wrap' }, track, hint, srBtn);

    function labelText() {
      if (busy) return busyLabel;
      if (confirmed) return doneLabel;
      if (offline) return offlineLabel;
      if (failed) return failLabel;
      return label;
    }

    function valueText() {
      if (busy) return busyLabel;
      if (confirmed) return doneLabel;
      if (offline) return offlineLabel;
      if (disabled) return 'Indisponível';
      var pct = Math.round(progress * 100);
      if (pct >= 100) return 'No fim. Pressione Enter para confirmar';
      if (pct > 0) return pct + '%. Continue até o fim para confirmar';
      return failed ? failLabel : label;
    }

    /** Classes, aria-disabled, the fallback button and the visible text for the current state. */
    function applyState() {
      track.classList.toggle('is-busy', busy);
      track.classList.toggle('is-done', confirmed);
      track.classList.toggle('is-disabled', disabled && !busy);
      track.classList.toggle('is-offline', offline && !busy && !confirmed);
      track.classList.toggle('is-failed', failed && !offline && !confirmed);
      if (inert() || confirmed) thumb.setAttribute('aria-disabled', 'true');
      else thumb.removeAttribute('aria-disabled');
      srBtn.disabled = inert() || confirmed;
      labelEl.textContent = labelText();
      thumb.setAttribute('aria-valuetext', valueText());
    }

    function measure() {
      maxPx = Math.max(0, width(track) - width(thumb) - 8); // 4px inset on each side
      return maxPx;
    }

    /** Paints `p` (0..1): CSS reads --sc-p for the fill and --sc-x for the thumb. */
    function paint(p) {
      progress = Math.max(0, Math.min(1, p));
      if (track.style && typeof track.style.setProperty === 'function') {
        track.style.setProperty('--sc-p', String(progress));
        track.style.setProperty('--sc-x', Math.round(progress * maxPx) + 'px');
      }
      thumb.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
      thumb.setAttribute('aria-valuetext', valueText());
    }

    function stopHold() {
      if (holdTimer) { root.clearTimeout(holdTimer); holdTimer = null; }
      track.classList.remove('is-holding');
    }

    function endDrag() {
      dragging = false;
      pointer = null;
      track.classList.remove('is-dragging');
    }

    /** The action did not happen: back to the start, usable again. */
    function fail() {
      if (!confirmed) return;
      confirmed = false;
      failed = true;
      applyState();
      springBack();
    }

    function complete() {
      if (confirmed || inert()) return;
      confirmed = true;
      failed = false;
      stopHold();
      endDrag();
      track.classList.remove('is-returning');
      paint(1);
      applyState();
      var result = typeof o.onConfirm === 'function' ? o.onConfirm() : undefined;
      if (result === false) {
        fail();
      } else if (result && typeof result.then === 'function') {
        result.then(function (v) { if (v === false) fail(); }, function () { fail(); });
      }
    }

    function springBack() {
      if (confirmed) return;
      stopHold();
      endDrag();
      if (reducedMotion()) {
        track.classList.remove('is-returning');
        paint(0);
        return;
      }
      track.classList.add('is-returning');
      paint(0);
      if (springTimer) root.clearTimeout(springTimer);
      springTimer = root.setTimeout(function () {
        springTimer = null;
        track.classList.remove('is-returning');
      }, SPRING_MS);
    }

    function stepTo(p) {
      if (confirmed || inert()) return;
      measure();
      track.classList.remove('is-returning');
      paint(p); // never confirms: Enter does, at 100%
    }

    function setOffline(off) {
      if (offline === !!off) return;
      offline = !!off;
      if (offline && !confirmed) springBack();
      applyState();
    }

    // ---- pointer ---------------------------------------------------------------------------

    function samePointer(e) {
      return pointer === null || e.pointerId === undefined || e.pointerId === pointer;
    }

    thumb.addEventListener('pointerdown', function (e) {
      if (confirmed || inert() || dragging) return; // a second finger is ignored
      if (e.isPrimary === false) return;
      if (e.button !== undefined && e.button !== 0) return;
      measure();
      dragging = true;
      moved = false;
      pointer = e.pointerId === undefined ? null : e.pointerId;
      startX = (Number(e.clientX) || 0) - progress * maxPx;
      track.classList.remove('is-returning');
      track.classList.add('is-dragging');
      if (typeof thumb.setPointerCapture === 'function' && e.pointerId !== undefined) {
        try { thumb.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
      }
      if (typeof e.preventDefault === 'function') e.preventDefault();
    });
    thumb.addEventListener('pointermove', function (e) {
      if (!dragging || !samePointer(e)) return;
      var x = (Number(e.clientX) || 0) - startX;
      moved = true;
      paint(maxPx > 0 ? x / maxPx : 0);
    });
    thumb.addEventListener('pointerup', function (e) {
      if (!dragging || !samePointer(e)) return;
      var reached = moved && maxPx > 0 && progress >= THRESHOLD;
      endDrag();
      if (reached) complete();
      else springBack();
    });
    function lost(e) {
      if (!dragging || !samePointer(e)) return;
      springBack(); // the browser took the gesture (scroll, capture lost): never a confirmation
    }
    thumb.addEventListener('pointercancel', lost);
    thumb.addEventListener('lostpointercapture', lost);

    // ---- keyboard --------------------------------------------------------------------------

    function isConfirmKey(k) { return k === 'Enter' || k === ' ' || k === 'Spacebar'; }

    thumb.addEventListener('keydown', function (e) {
      if (confirmed || inert()) return;
      var k = e.key;
      var handled = true;
      if (k === 'ArrowRight' || k === 'ArrowUp') stepTo(progress + STEP);
      else if (k === 'ArrowLeft' || k === 'ArrowDown') stepTo(progress - STEP);
      else if (k === 'End') stepTo(1);
      else if (k === 'Home' || k === 'Escape') springBack();
      else if (isConfirmKey(k)) {
        if (e.repeat) {
          // auto-repeat never confirms
        } else if (progress >= 1) {
          complete();
        } else if (!holdTimer) {
          measure();
          track.classList.remove('is-returning');
          if (!reducedMotion()) track.classList.add('is-holding');
          thumb.setAttribute('aria-valuetext', 'Segure para confirmar');
          holdTimer = root.setTimeout(function () {
            holdTimer = null;
            track.classList.remove('is-holding');
            if (!connected(track) || inert() || confirmed) return;
            complete();
          }, HOLD_MS);
        }
      } else handled = false;
      if (handled && typeof e.preventDefault === 'function') e.preventDefault();
    });
    thumb.addEventListener('keyup', function (e) {
      if (!isConfirmKey(e.key) || !holdTimer) return;
      stopHold(); // released early: nothing happens, the thumb stays where the arrows left it
      thumb.setAttribute('aria-valuetext', valueText());
    });
    thumb.addEventListener('blur', function () {
      stopHold();
      if (!dragging && progress > 0 && !confirmed) springBack();
    });

    srBtn.addEventListener('click', function () {
      if (confirmed || inert()) return;
      measure();
      complete();
    });

    paint(progress);
    applyState();
    prune();
    live.push({ node: wrap, setOffline: setOffline, seen: false, misses: 0 });
    listen();
    return wrap;
  }

  var api = {
    render: render,
    THRESHOLD: THRESHOLD,
    HOLD_MS: HOLD_MS,
    _liveCount: function () { prune(); return live.length; },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ShapeSlideConfirm = api;
})(typeof window !== 'undefined' ? window : globalThis);
