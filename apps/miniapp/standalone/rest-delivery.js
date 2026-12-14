// One optional alarm, addressed only by random ID. Exercise and user data stay in the app.
(function (root) {
  'use strict';
  function nativeBridge() {
    var bridge = root.ShapeRest || (root.webkit && root.webkit.messageHandlers && root.webkit.messageHandlers.shapeRest);
    return bridge && typeof bridge.postMessage === 'function' ? bridge : null;
  }
  function command(type, id, seconds) {
    var bridge = nativeBridge();
    if (!bridge) return Promise.resolve(false);
    return new Promise(function (resolve) {
      function done(ok) {
        root.clearTimeout(timeout);
        root.removeEventListener('shape-rest-native', reply);
        resolve(ok);
      }
      function reply(event) {
        var msg = event.detail || {};
        if (msg.type === type && msg.id === (id || '')) done(msg.ok === true);
      }
      var timeout = root.setTimeout(function () { done(false); }, type === 'enable' ? 60000 : 3500);
      root.addEventListener('shape-rest-native', reply);
      try { bridge.postMessage(JSON.stringify({ type: type, id: id, seconds: seconds })); }
      catch (error) { done(false); }
    });
  }
  function pushAvailable(key) {
    return !nativeBridge() && typeof key === 'string' && /^[A-Za-z0-9_-]{87}$/.test(key) &&
      !!(root.PushManager && root.navigator.serviceWorker && root.MessageChannel && root.indexedDB);
  }
  function vapidBytes(key) {
    var bytes = root.atob(key.replace(/-/g, '+').replace(/_/g, '/') + '=');
    return Uint8Array.from(bytes, function (c) { return c.charCodeAt(0); });
  }
  function matchesKey(subscription, publicKey) {
    var original = subscription.options && subscription.options.applicationServerKey;
    if (!original) return true;
    var bytes = new Uint8Array(original);
    return bytes.length === publicKey.length && bytes.every(function (v, i) { return v === publicKey[i]; });
  }
  async function subscribe(key) {
    if (!pushAvailable(key) || root.Notification.permission !== 'granted') return false;
    var registration = await root.navigator.serviceWorker.getRegistration();
    if (!registration || !registration.active || !registration.pushManager) return false;
    var bytes = vapidBytes(key);
    var previous = await registration.pushManager.getSubscription();
    // Rebind a rotated key only on a new, explicit opt-in.
    if (previous && !matchesKey(previous, bytes)) await previous.unsubscribe();
    var subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
    return !!subscription;
  }
  // Keep the opaque ID and the deadline on the device, even if cancellation is offline.
  function mark(worker, kind, id, endAt) {
    return new Promise(function (resolve) {
      var channel = new root.MessageChannel();
      var timeout = root.setTimeout(function () { done(false); }, 2500);
      function done(ok) {
        root.clearTimeout(timeout);
        channel.port1.close();
        resolve(ok);
      }
      channel.port1.onmessage = function (event) { done(event.data === true); };
      try { worker.postMessage({ type: kind, id: id, endAt: endAt }, [channel.port2]); }
      catch (error) { done(false); }
    });
  }
  function makeId() {
    var bytes = root.crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, function (n) { return n.toString(16).padStart(2, '0'); }).join('');
  }
  async function send(item, key, request, current) {
    var registration, subscription;
    if (!item.native) {
      if (!pushAvailable(key)) return false;
      registration = await root.navigator.serviceWorker.getRegistration();
      if (!current() || !registration || !registration.active || !registration.pushManager) return false;
      subscription = await registration.pushManager.getSubscription();
      if (!current()) return false;
      if (!subscription || !matchesKey(subscription, vapidBytes(key))) {
        item.reconnect = true;
        return false;
      }
      if (!await mark(registration.active, 'REST_START', item.id, item.endAt)) return false;
    }
    var seconds = Math.ceil((item.endAt - Date.now()) / 1000);
    if (!current() || seconds < 1 || seconds > 900) return false;
    if (item.native) return command('schedule', item.id, seconds);
    try {
      var response = await request('rest/reminder', 'POST', JSON.stringify({
        id: item.id, seconds: seconds, subscription: subscription.toJSON(),
      }), item.owner);
      return !!(response && response.status === 'scheduled');
    } catch (error) {
      if (current() && (error.status === 410 || error.status === 422)) {
        item.reconnect = true;
        if (error.status === 410) await subscription.unsubscribe();
      }
      return false;
    }
  }
  async function cancel(item, request) {
    if (item.native) return command('cancel', item.id);
    // Neither mechanism depends on the other. Local revocation still works offline
    // and a worker that has gone away cannot prevent a server cancellation.
    await Promise.allSettled([
      (async function () {
        var registration = await root.navigator.serviceWorker.getRegistration();
        if (registration && registration.active) await mark(registration.active, 'REST_STOP', item.id);
      })(),
      (async function () {
        if (request) await request('rest/reminder', 'DELETE', JSON.stringify({ id: item.id }), item.owner);
      })(),
    ]);
  }
  root.ShapeRestDelivery = {
    native: function () { return !!nativeBridge(); }, command: command,
    available: pushAvailable, subscribe: subscribe, makeId: makeId, send: send, cancel: cancel,
  };
})(window);
