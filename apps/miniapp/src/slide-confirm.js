/**
 * Shape "slide to confirm": the last step of an action that cannot be undone.
 *
 * render(h, opts) returns a track with a thumb the person drags to the end. Releasing before
 * 90% springs the thumb back; reaching the end shows the done state and calls onConfirm once.
 *
 * - Pointer Events (touch + mouse). `touch-action: none` lives on the thumb only (styles.css),
 *   so a vertical swipe anywhere else on the track still scrolls the page.
 * - The thumb is role="slider" with aria-valuemin/max/now/valuetext. Keyboard: ArrowRight /
 *   ArrowUp / PageUp advance a quarter, End jumps to the end (confirms), ArrowLeft / Home go
 *   back, Escape resets, Enter / Space confirm after being held for HOLD_MS.
 * - Screen readers: a visually hidden button ("Confirmar: …") that shows itself when focused
 *   confirms in one activation, since mobile screen readers cannot drag.
 * - prefers-reduced-motion or data-motion="off": no spring, every state is instant.
 * - busy (request in flight), disabled and offline render an inert track with their own text.
 * Markup is never parsed: every string reaches the page through h() / textContent.
 */
(function (root) {
  'use strict';

  var THRESHOLD = 0.9;
  var STEP = 0.25;
  var HOLD_MS = 700;
  var SPRING_MS = 320;

  function reducedMotion() {
    try {
      var d = root.document;
      if (d && d.documentElement && d.documentElement.getAttribute('data-motion') === 'off') return true;
      return !!(typeof root.matchMedia === 'function' && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      return false;
    }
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
   *   doneLabel, busyLabel, offlineLabel,
   *   busy, disabled, offline: booleans for the inert states,
   *   onConfirm: function, called at most once per rendered control,
   *   className: extra class on the root
   * }
   */
  function render(h, opts) {
    var o = opts || {};
    var label = String(o.label || 'Deslize para confirmar');
    var ariaLabel = String(o.ariaLabel || label);
    var doneLabel = String(o.doneLabel || 'Confirmado');
    var busyLabel = String(o.busyLabel || doneLabel);
    var offlineLabel = String(o.offlineLabel || 'Sem conexão');
    var inert = !!(o.busy || o.disabled || o.offline);
    var confirmed = !!o.busy;
    var progress = o.busy ? 1 : 0; // 0..1
    var maxPx = 0;
    var dragging = false;
    var startX = 0;
    var holdTimer = null;
    var springTimer = null;

    var text = o.busy ? busyLabel : o.offline ? offlineLabel : label;
    var labelEl = h('span', { class: 'slide-confirm-label', 'aria-hidden': 'true', text: text });
    var fill = h('span', { class: 'slide-confirm-fill', 'aria-hidden': 'true' });
    var thumb = h('div', {
      class: 'slide-confirm-thumb',
      id: o.id || undefined,
      role: 'slider',
      tabindex: '0',
      'aria-label': ariaLabel,
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': '0',
      'aria-disabled': inert ? 'true' : undefined,
      'aria-busy': o.busy ? 'true' : undefined,
    }, h('span', { class: 'slide-confirm-arrow', 'aria-hidden': 'true', text: '→' }));
    var srBtn = h('button', {
      type: 'button',
      class: 'slide-confirm-sr',
      disabled: inert,
      text: 'Confirmar: ' + ariaLabel,
    });
    var cls = 'slide-confirm' + (o.className ? ' ' + o.className : '')
      + (o.busy ? ' is-busy is-done' : '') + (o.disabled && !o.busy ? ' is-disabled' : '')
      + (o.offline && !o.busy ? ' is-offline' : '');
    var track = h('div', { class: cls }, fill, labelEl, thumb);
    srBtn.disabled = inert;
    var wrap = h('div', { class: 'slide-confirm-wrap' }, track, srBtn);

    function valueText() {
      if (o.busy) return busyLabel;
      if (o.offline) return offlineLabel;
      if (confirmed) return doneLabel;
      if (o.disabled) return 'Indisponível';
      var pct = Math.round(progress * 100);
      return pct > 0 ? pct + '%. Continue até o fim para confirmar' : label;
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

    function complete() {
      if (confirmed || inert) return;
      confirmed = true;
      clearTimers();
      dragging = false;
      track.classList.remove('is-dragging', 'is-returning', 'is-holding');
      track.classList.add('is-done');
      thumb.setAttribute('aria-disabled', 'true');
      srBtn.disabled = true;
      labelEl.textContent = doneLabel;
      paint(1);
      if (typeof o.onConfirm === 'function') o.onConfirm();
    }

    function springBack() {
      if (confirmed) return;
      dragging = false;
      track.classList.remove('is-dragging', 'is-holding');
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

    function clearTimers() {
      if (holdTimer) { root.clearTimeout(holdTimer); holdTimer = null; }
      if (springTimer) { root.clearTimeout(springTimer); springTimer = null; }
    }

    function stepTo(p) {
      if (confirmed || inert) return;
      measure();
      track.classList.remove('is-returning');
      if (p >= 1) { complete(); return; }
      paint(p);
    }

    // ---- pointer ---------------------------------------------------------------------------

    thumb.addEventListener('pointerdown', function (e) {
      if (confirmed || inert) return;
      if (e.button !== undefined && e.button !== 0) return;
      measure();
      dragging = true;
      startX = (Number(e.clientX) || 0) - progress * maxPx;
      track.classList.remove('is-returning');
      track.classList.add('is-dragging');
      if (typeof thumb.setPointerCapture === 'function' && e.pointerId !== undefined) {
        try { thumb.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
      }
      if (typeof e.preventDefault === 'function') e.preventDefault();
    });
    thumb.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var x = (Number(e.clientX) || 0) - startX;
      paint(maxPx > 0 ? x / maxPx : 0);
    });
    function release() {
      if (!dragging) return;
      dragging = false;
      track.classList.remove('is-dragging');
      if (maxPx > 0 && progress >= THRESHOLD) complete();
      else springBack();
    }
    thumb.addEventListener('pointerup', release);
    thumb.addEventListener('pointercancel', function () { if (dragging) springBack(); });
    thumb.addEventListener('lostpointercapture', function () { if (dragging) release(); });

    // ---- keyboard --------------------------------------------------------------------------

    thumb.addEventListener('keydown', function (e) {
      if (confirmed || inert) return;
      var k = e.key;
      var handled = true;
      if (k === 'ArrowRight' || k === 'ArrowUp' || k === 'PageUp') stepTo(progress + STEP);
      else if (k === 'ArrowLeft' || k === 'ArrowDown' || k === 'PageDown') stepTo(progress - STEP);
      else if (k === 'End') stepTo(1);
      else if (k === 'Home' || k === 'Escape') springBack();
      else if (k === 'Enter' || k === ' ' || k === 'Spacebar') {
        if (!e.repeat && !holdTimer) {
          measure();
          track.classList.remove('is-returning');
          if (!reducedMotion()) track.classList.add('is-holding');
          thumb.setAttribute('aria-valuetext', 'Segure para confirmar');
          holdTimer = root.setTimeout(function () { holdTimer = null; complete(); }, HOLD_MS);
        }
      } else handled = false;
      if (handled && typeof e.preventDefault === 'function') e.preventDefault();
    });
    thumb.addEventListener('keyup', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      if (holdTimer) {
        root.clearTimeout(holdTimer);
        holdTimer = null;
        springBack();
      }
    });
    thumb.addEventListener('blur', function () {
      if (holdTimer) { root.clearTimeout(holdTimer); holdTimer = null; }
      if (!dragging && progress > 0 && !confirmed) springBack();
    });

    srBtn.addEventListener('click', function () {
      if (confirmed || inert) return;
      measure();
      complete();
    });

    paint(progress);
    return wrap;
  }

  var api = { render: render, THRESHOLD: THRESHOLD, HOLD_MS: HOLD_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ShapeSlideConfirm = api;
})(typeof window !== 'undefined' ? window : globalThis);
