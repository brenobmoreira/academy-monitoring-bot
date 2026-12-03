(function () {
  'use strict';

  var isStandalone = location.search === '?mode=standalone' ||
    !!document.querySelector('meta[name="shape-mode"][content="standalone"]');
  if (location.pathname !== '/shape/' || !isStandalone) return;

  var banner = document.createElement('p');
  banner.className = 'preview-banner';
  banner.setAttribute('role', 'status');
  document.getElementById('coach').before(banner);
  var registration;

  function render() {
    var messages = [];
    if (navigator.onLine === false) messages.push('Sem conexão.');
    if (registration && registration.active && registration.waiting) {
      messages.push('Nova versão disponível — feche e reabra o Shape.');
    }
    var message = messages.join(' ');
    banner.hidden = !message;
    if (banner.textContent !== message) banner.textContent = message;
  }

  render();
  window.addEventListener('offline', render);
  window.addEventListener('online', render);
  window.addEventListener('pageshow', render);
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return;

  navigator.serviceWorker.register('/shape/sw.js', { scope: '/shape/', updateViaCache: 'none' })
    .then(function (result) {
      registration = result;
      function watchWorker() {
        if (registration.installing) registration.installing.addEventListener('statechange', render);
        render();
      }
      registration.addEventListener('updatefound', watchWorker);
      watchWorker();
    })
    .catch(function () {
      // A failed precache should leave the online app usable.
    });
}());
