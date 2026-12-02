(function () {
  'use strict';

  var isStandalone = location.search === '?mode=standalone' ||
    !!document.querySelector('meta[name="shape-mode"][content="standalone"]');
  if (location.pathname !== '/shape/' || !isStandalone ||
      !window.isSecureContext || !('serviceWorker' in navigator)) return;

  navigator.serviceWorker.register('/shape/sw.js', { scope: '/shape/', updateViaCache: 'none' })
    .catch(function () {
      // A failed precache should leave the online app usable.
    });
}());
