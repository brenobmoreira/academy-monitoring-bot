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
  var requestedWorker = null;
  var watchedWorkers = typeof WeakSet === 'function' ? new WeakSet() : null;
  var updateState = 'idle'; // 'idle' | 'waiting_send' | 'updating'
  var updateRequested = false;
  var pendingReload = false;
  var reloading = false;
  var unsubscribeGuard = null;
  var hadInitialController = Boolean(
    window.isSecureContext && 'serviceWorker' in navigator && navigator.serviceWorker && navigator.serviceWorker.controller
  );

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

  function performReloadOnce() {
    if (reloading) return;
    if (isAppBusy()) {
      pendingReload = true;
      subscribeUntilIdle();
      render();
      return;
    }
    pendingReload = false;
    reloading = true;
    clearGuardSubscription();
    location.reload();
  }

  function triggerSkipWaiting() {
    var waiting = getWaitingWorker();
    if (!waiting) {
      requestedWorker = null;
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
    requestedWorker = waiting;
    watchInstallingWorker(waiting);
    updateState = 'updating';
    updateRequested = true;
    render();
    try {
      waiting.postMessage({ type: 'SKIP_WAITING' });
    } catch (e) {
      requestedWorker = null;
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
      if (busy) return;
      if (pendingReload) {
        clearGuardSubscription();
        performReloadOnce();
        return;
      }
      if (updateState !== 'waiting_send') return;
      clearGuardSubscription();
      triggerSkipWaiting();
    });
  }

  updateBtn.addEventListener('click', function () {
    if (pendingReload || updateState === 'updating' || updateState === 'waiting_send') return;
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
    if (pendingReload || updateState === 'updating') return;
    var waiting = getWaitingWorker();
    if (waiting) dismissedWorker = waiting;
    requestedWorker = null;
    updateState = 'idle';
    updateRequested = false;
    clearGuardSubscription();
    render();
  });

  function render() {
    if (updateState === 'updating' && requestedWorker && requestedWorker.state === 'redundant') {
      requestedWorker = null;
      updateState = 'idle';
      updateRequested = false;
    }

    var waiting = getWaitingWorker();
    if (waiting && waiting !== dismissedWorker && waiting.state === 'redundant') {
      waiting = null;
    }
    // Never reset an in-progress activation ('updating') when registration.waiting becomes null
    // as the worker transitions to 'activating'/'activated' before controllerchange arrives.
    if (!waiting && updateState === 'waiting_send') {
      updateState = 'idle';
      updateRequested = false;
      clearGuardSubscription();
    }

    var isUpdating = updateState === 'updating';
    var showUpdate = pendingReload || isUpdating || !!(waiting && waiting !== dismissedWorker);
    var messages = [];
    if (navigator.onLine === false) messages.push('Sem conexão.');
    if (pendingReload) {
      messages.push('Aguardando envio terminar…');
    } else if (showUpdate) {
      if (updateState === 'waiting_send') {
        messages.push('Aguardando envio terminar…');
      } else if (isUpdating) {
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
      if (pendingReload || updateState === 'waiting_send') {
        updateBtn.disabled = true;
        updateBtn.textContent = 'Aguardando…';
        updateBtn.setAttribute('aria-busy', 'true');
        dismissBtn.hidden = pendingReload;
      } else if (isUpdating) {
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
      if (worker === requestedWorker && worker.state === 'redundant' && updateState === 'updating') {
        requestedWorker = null;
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
      if (reloading) return;
      if (!updateRequested && !hadInitialController) return;
      performReloadOnce();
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
