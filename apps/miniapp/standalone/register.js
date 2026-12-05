(function () {
  'use strict';

  var isStandalone = location.search === '?mode=standalone' ||
    !!document.querySelector('meta[name="shape-mode"][content="standalone"]');
  if (location.pathname !== '/shape/' || !isStandalone) return;

  var banner = document.createElement('div');
  banner.className = 'preview-banner sw-banner';
  banner.setAttribute('role', 'status');
  banner.setAttribute('aria-live', 'polite');
  banner.hidden = true;

  var textEl = document.createElement('span');
  textEl.className = 'sw-banner-text';

  var actionsEl = document.createElement('span');
  actionsEl.className = 'sw-banner-actions';
  actionsEl.hidden = true;

  var updateBtn = document.createElement('button');
  updateBtn.type = 'button';
  updateBtn.className = 'sw-update-btn';
  updateBtn.textContent = 'Atualizar agora';

  var dismissBtn = document.createElement('button');
  dismissBtn.type = 'button';
  dismissBtn.className = 'sw-dismiss-btn';
  dismissBtn.textContent = 'Depois';
  dismissBtn.setAttribute('aria-label', 'Dispensar aviso de atualização');

  actionsEl.appendChild(updateBtn);
  actionsEl.appendChild(dismissBtn);
  banner.appendChild(textEl);
  banner.appendChild(actionsEl);

  var coach = document.getElementById('coach');
  if (coach && typeof coach.before === 'function') coach.before(banner);

  var registration = null;
  var dismissedWorker = null;
  var watchedWorkers = typeof WeakSet === 'function' ? new WeakSet() : null;
  var updateState = 'idle'; // 'idle' | 'waiting_send' | 'updating'
  var updateRequested = false;
  var reloading = false;
  var unsubscribeGuard = null;

  function getGuard() {
    var g = window.__shapeUpdateGuard;
    return g && typeof g.isBusy === 'function' ? g : null;
  }

  function isAppBusy() {
    var g = getGuard();
    if (!g) return false;
    try { return !!g.isBusy(); } catch (e) { return false; }
  }

  function clearGuardSubscription() {
    if (typeof unsubscribeGuard === 'function') {
      try { unsubscribeGuard(); } catch (e) { /* ignore */ }
    }
    unsubscribeGuard = null;
  }

  function getWaitingWorker() {
    if (!registration) return null;
    var candidate = registration.waiting ||
      (registration.installing && registration.installing.state === 'installed' ? registration.installing : null);
    if (!candidate) return null;
    var hasActive = !!(registration.active || (navigator.serviceWorker && navigator.serviceWorker.controller));
    return hasActive ? candidate : null;
  }

  function triggerSkipWaiting() {
    var waiting = getWaitingWorker();
    if (!waiting) {
      updateState = 'idle';
      updateRequested = false;
      clearGuardSubscription();
      render();
      return;
    }
    if (isAppBusy()) {
      updateState = 'waiting_send';
      subscribeUntilIdle();
      render();
      return;
    }
    clearGuardSubscription();
    updateState = 'updating';
    updateRequested = true;
    render();
    try {
      waiting.postMessage({ type: 'SKIP_WAITING' });
    } catch (e) {
      updateState = 'idle';
      updateRequested = false;
      render();
    }
  }

  function subscribeUntilIdle() {
    if (unsubscribeGuard) return;
    var g = getGuard();
    if (!g || typeof g.subscribe !== 'function') return;
    unsubscribeGuard = g.subscribe(function (busy) {
      if (busy || updateState !== 'waiting_send') return;
      clearGuardSubscription();
      triggerSkipWaiting();
    });
  }

  updateBtn.addEventListener('click', function () {
    if (updateState === 'updating' || updateState === 'waiting_send') return;
    if (!getWaitingWorker()) {
      render();
      return;
    }
    if (isAppBusy()) {
      updateState = 'waiting_send';
      subscribeUntilIdle();
      render();
      return;
    }
    triggerSkipWaiting();
  });

  dismissBtn.addEventListener('click', function () {
    var waiting = getWaitingWorker();
    if (waiting) dismissedWorker = waiting;
    updateState = 'idle';
    updateRequested = false;
    clearGuardSubscription();
    render();
  });

  function render() {
    var waiting = getWaitingWorker();
    if (waiting && waiting !== dismissedWorker && waiting.state === 'redundant') {
      waiting = null;
    }
    if (!waiting) {
      if (updateState !== 'idle') {
        updateState = 'idle';
        updateRequested = false;
        clearGuardSubscription();
      }
    }
    var showUpdate = !!(waiting && waiting !== dismissedWorker);
    var messages = [];
    if (navigator.onLine === false) messages.push('Sem conexão.');
    if (showUpdate) {
      if (updateState === 'waiting_send') {
        messages.push('Aguardando envio terminar…');
      } else if (updateState === 'updating') {
        messages.push('Atualizando o Shape…');
      } else {
        messages.push('Nova versão disponível.');
      }
    }
    var message = messages.join(' ');
    banner.hidden = !message;
    if (textEl.textContent !== message) textEl.textContent = message;
    actionsEl.hidden = !showUpdate;

    if (showUpdate) {
      if (updateState === 'waiting_send') {
        updateBtn.disabled = true;
        updateBtn.textContent = 'Aguardando…';
        updateBtn.setAttribute('aria-busy', 'true');
        dismissBtn.hidden = false;
      } else if (updateState === 'updating') {
        updateBtn.disabled = true;
        updateBtn.textContent = 'Atualizando…';
        updateBtn.setAttribute('aria-busy', 'true');
        dismissBtn.hidden = true;
      } else {
        updateBtn.disabled = false;
        updateBtn.textContent = 'Atualizar agora';
        updateBtn.removeAttribute('aria-busy');
        dismissBtn.hidden = false;
      }
    }
  }

  function watchInstallingWorker(worker) {
    if (!worker || typeof worker.addEventListener !== 'function') return;
    if (watchedWorkers) {
      if (watchedWorkers.has(worker)) return;
      watchedWorkers.add(worker);
    }
    worker.addEventListener('statechange', function () {
      if (worker.state === 'redundant' && updateState === 'updating') {
        updateState = 'idle';
        updateRequested = false;
      }
      render();
    });
  }

  render();
  window.addEventListener('offline', render);
  window.addEventListener('online', render);
  window.addEventListener('pageshow', render);
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return;

  if (typeof navigator.serviceWorker.addEventListener === 'function') {
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!updateRequested || reloading) return;
      reloading = true;
      location.reload();
    });
  }

  navigator.serviceWorker.register('/shape/sw.js', { scope: '/shape/', updateViaCache: 'none' })
    .then(function (result) {
      registration = result;
      function watchWorker() {
        if (registration.installing) watchInstallingWorker(registration.installing);
        if (registration.waiting) watchInstallingWorker(registration.waiting);
        render();
      }
      if (typeof registration.addEventListener === 'function') {
        registration.addEventListener('updatefound', watchWorker);
      }
      watchWorker();
    })
    .catch(function () {
      // A failed precache should leave the online app usable.
    });
}());
