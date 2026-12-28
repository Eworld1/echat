/*
 * Echat background sending (Stage A), loaded by the service workers (sw.js, chat-sw.js, messenger-sw.js).
 *
 * Android Chrome (and the Echat Android app) can wake the service worker when the internet comes back, even
 * with Echat closed ("Background Sync"). The app asks for that when a message is waiting (services/outbox.ts,
 * tag "echat-outbox"). Here the waiting chat messages are sent: text, small voice notes and camera photos, and
 * cards (location, poll, contact, event without a photo), and changes to events (without a new photo).
 * Stage B: long voice notes and event photos (new events and changes) are uploaded first (Cloudinary, or the
 * Echat server when Cloudinary can't be reached), up to 5 MB each, not with Data Saver on, and not when the
 * server says BACKGROUND_UPLOADS=off; the link is kept so it is never uploaded again. Bigger: the app.
 *
 * Safe by design:
 * - Same clientId as the app: the server saves one message per clientId (never twice, even if the app sends too).
 * - Sends as the signed-in person with the short-lived token the app left (expires within an hour): no password or
 *   long-lived key is ever kept for this. Expired: nothing is sent; the app sends when it opens.
 * - Sends nothing while an Echat window is open and visible (the app sends then), nothing for another account
 *   than the one signed in on this phone, nothing when the server's off switch says no (/api/client-config).
 * - Per chat in the order written; a refused message holds the ones behind it (like the app).
 * - Any problem here only means "the app sends it when it opens": it never stops the service worker itself.
 * iPhone Safari and Firefox have no Background Sync: nothing changes there.
 */
(function () {
  'use strict';
  var TAG = 'echat-outbox';
  var INLINE_TEXT_MAX = Math.ceil(1500000 * 4 / 3) + 200; // voice notes bigger than this need an upload (the app does it)

  function openDb(name, version, upgrade) {
    return new Promise(function (resolve, reject) {
      var request = version ? indexedDB.open(name, version) : indexedDB.open(name);
      if (upgrade) request.onupgradeneeded = function () { upgrade(request.result); };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error); };
      request.onblocked = function () { reject(new Error('blocked')); };
    });
  }
  /** Never create the app's storage from here (an empty one would stop the app from setting it up). */
  async function exists(name) {
    try { var list = await indexedDB.databases(); return list.some(function (d) { return d.name === name; }); }
    catch (e) { return false; }
  }
  function all(db, store) {
    return new Promise(function (resolve, reject) {
      if (!db.objectStoreNames.contains(store)) { resolve([]); return; }
      var request = db.transaction(store, 'readonly').objectStore(store).getAll();
      request.onsuccess = function () { resolve(request.result || []); };
      request.onerror = function () { reject(request.error); };
    });
  }
  function write(db, store, work) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(store, 'readwrite');
      work(tx.objectStore(store));
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
    });
  }

  /** What the app left for us: API address, account, device, and a short-lived sign-in token. */
  async function meta() {
    if (!(await exists('echat-bg'))) return null;
    var db = await openDb('echat-bg', 1, function (d) { if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'id' }); });
    try { var rows = await all(db, 'meta'); return rows.find(function (row) { return row.id === 'send'; }) || null; }
    finally { db.close(); }
  }

  /** The short-lived sign-in token the app left (Firebase makes it expire within an hour), or '' when expired. */
  function signInToken(info) {
    return info.token && info.tokenExpires && info.tokenExpires - Date.now() > 60000 ? info.token : '';
  }

  function note(info, fields) {
    try {
      var body = JSON.stringify({ session: 'bg', app: info.app === 'chat' ? 'chat' : 'main', notes: [Object.assign({ at: new Date().toISOString(), feature: 'bg-send', online: true }, fields)] });
      fetch(info.apiUrl + '/api/diag', { method: 'POST', body: body, headers: { 'Content-Type': 'text/plain' }, keepalive: true }).catch(function () {});
    } catch (e) { /* never matters */ }
  }

  /** The request for one waiting item, or null when it must wait for the app (it needs an upload). */
  function requestFor(item) {
    // A change to an event already sent: saved as it is (a repeat changes nothing). With a new photo: the app.
    if (item.edit && typeof item.edit.messageId === 'string') {
      if (item.cardPhoto) return null; // its new photo is uploaded first (Stage B, or the app)
      return { method: 'PATCH', path: '/api/chat-cards/' + encodeURIComponent(item.edit.messageId) + '/event', body: { event: item.edit.event } };
    }
    var group = String(item.partnerId).indexOf('grp_') === 0;
    var path = group ? '/api/chat-groups/' + encodeURIComponent(item.partnerId) + '/messages' : '/api/dm/' + encodeURIComponent(item.partnerId);
    var body = { clientId: item.id };
    if (item.replyToId) body.replyToId = item.replyToId;
    if (item.card) {
      if (item.cardPhoto) return null; // an event photo to upload first (Stage B, or the app)
      var card = item.card;
      if (card.location) body.sharedLocation = card.location;
      else if (card.poll) body.poll = card.poll;
      else if (card.event) body.event = card.event;
      else if (card.contact) body.contact = card.contact;
      else return null;
    } else {
      var text = String(item.text || '');
      if (!text) return null;
      if (text.indexOf('[VOICE]data:') === 0 && text.length > INLINE_TEXT_MAX) return null; // long voice note: upload first (Stage B, or the app)
      body.text = text;
    }
    return { path: path, body: body };
  }

  var UPLOAD_MAX_BYTES = 5 * 1024 * 1024; // Stage B: bigger files wait for the app (Chrome gives the worker a few minutes)

  /** The phone's Data Saver is on: no uploads in the background. */
  function saveData() {
    try { return Boolean(self.navigator.connection && self.navigator.connection.saveData); } catch (e) { return false; }
  }

  /** The same lock the app takes for this item (services/outbox.ts): 'busy' when the app holds it. */
  async function withItemLock(id, work) {
    if (!self.navigator.locks || !self.navigator.locks.request) return work();
    return self.navigator.locks.request('echat-outbox:' + id, { ifAvailable: true }, function (lock) { return lock ? work() : 'busy'; });
  }

  function dataUrlToBlob(dataUrl) {
    var comma = dataUrl.indexOf(',');
    var mime = dataUrl.slice(5, dataUrl.indexOf(';')) || 'audio/webm';
    var binary = atob(dataUrl.slice(comma + 1));
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  /**
   * Upload one file like the app: Cloudinary first; if it can't be reached, through the Echat server.
   * { url } | { refused: reason } (the file can never go) | { temporary: true } (network: later).
   */
  async function upload(info, token, blob, name, folder) {
    try {
      var form = new FormData();
      form.append('file', blob, name);
      form.append('upload_preset', info.uploadPreset || '');
      form.append('folder', folder);
      var res = await fetch(info.uploadUrl, { method: 'POST', body: form });
      var data = {};
      try { data = await res.json(); } catch (e) { data = {}; }
      if (res.ok && data.secure_url) return { url: data.secure_url };
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) return { refused: (data.error && data.error.message) || 'This file could not be uploaded.' };
    } catch (e) { /* Cloudinary blocked on this network: the Echat server */ }
    try {
      var relay = await fetch(info.apiUrl + '/api/upload-relay?folder=' + encodeURIComponent(folder), {
        method: 'POST', body: blob,
        headers: { 'Content-Type': String(blob.type || 'application/octet-stream').split(';')[0], 'x-user-id': info.uid, 'x-firebase-id-token': token, 'x-device-id': info.deviceId || '' }
      });
      var answer = {};
      try { answer = await relay.json(); } catch (e) { answer = {}; }
      if (relay.ok && answer.url) return { url: answer.url };
      if (relay.status === 400 || relay.status === 413 || relay.status === 415) return { refused: answer.error || 'This file could not be uploaded.' };
      return { temporary: true };
    } catch (e) { return { temporary: true }; }
  }

  /** Stage B: upload what this item needs first (a long voice note, an event photo); its link is kept. */
  async function uploadFirst(db, item, info, token) {
    var text = String(item.text || '');
    var copy = Object.assign({}, item);
    var result;
    if (text.indexOf('[VOICE]data:') === 0 && text.length > INLINE_TEXT_MAX) {
      var voice = dataUrlToBlob(text.slice(7));
      if (voice.size > UPLOAD_MAX_BYTES) return 'wait';
      var ext = /ogg/.test(voice.type) ? 'ogg' : /mp4|aac|m4a/.test(voice.type) ? 'm4a' : 'webm';
      result = await upload(info, token, voice, 'voice-' + Date.now() + '.' + ext, 'echat/chat/voice');
      if (result.url) copy.text = '[VOICE]' + result.url;
    } else if (item.cardPhoto && ((item.card && item.card.event) || item.edit)) {
      if (!item.cardPhotoPrepared || item.cardPhoto.size > UPLOAD_MAX_BYTES) return 'wait'; // not shrunk yet / too big: the app
      result = await upload(info, token, item.cardPhoto, 'event-photo.jpg', 'echat/chat');
      if (result.url) {
        if (copy.edit) copy.edit = Object.assign({}, copy.edit, { event: Object.assign({}, copy.edit.event, { imageUrl: result.url }) });
        else copy.card = { event: Object.assign({}, copy.card.event, { imageUrl: result.url }) };
        delete copy.cardPhoto; delete copy.cardPhotoPrepared;
      }
    } else return 'wait';
    if (result.refused) {
      var failed = Object.assign({}, item, { state: 'failed', refused: true, error: result.refused, tries: (item.tries || 0) + 1 });
      await write(db, 'outbox', function (store) { store.put(failed); });
      note(info, { op: 'upload', outcome: 'refused', opId: item.id });
      return 'refused';
    }
    if (!result.url) return 'temporary';
    await write(db, 'outbox', function (store) { store.put(copy); }); // the link is kept: never uploaded again
    note(info, { op: 'upload', outcome: 'recovered', opId: item.id });
    return copy;
  }

  /** Send one waiting item: 'sent' | 'wait' | 'refused' | 'temporary' | 'offline'. */
  async function processItem(db, item, info, token, uploadsAllowed) {
    var request = requestFor(item);
    if (!request) {
      if (!uploadsAllowed) return 'wait';
      var ready = await uploadFirst(db, item, info, token);
      if (typeof ready === 'string') return ready;
      item = ready;
      request = requestFor(item);
      if (!request) return 'wait';
    }
    var res;
    try {
      res = await fetch(info.apiUrl + request.path, {
        method: request.method || 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-id': info.uid, 'x-firebase-id-token': token, 'x-device-id': info.deviceId || '' },
        body: JSON.stringify(request.body)
      });
    } catch (e) { return 'offline'; } // the connection dropped again
    if (res.ok) {
      await write(db, 'outbox', function (store) { store.delete(item.id); });
      return 'sent';
    }
    var status = res.status;
    var answer = null;
    try { answer = await res.json(); } catch (e) { answer = null; }
    var cancelledEvent = answer && answer.code === 'event-cancelled';
    if (!cancelledEvent && (status >= 500 || status === 401 || status === 408 || status === 409 || status === 429)) return 'temporary';
    // A real refusal (blocked, not accepting messages, event cancelled…): shown in the app as Failed with the reason.
    var reason = answer && typeof answer.error === 'string' ? answer.error : '';
    var failed = Object.assign({}, item, { state: 'failed', refused: true, error: reason || 'Not sent.', tries: (item.tries || 0) + 1 });
    await write(db, 'outbox', function (store) { store.put(failed); });
    note(info, { op: 'send', outcome: 'refused', status: status, opId: item.id });
    return 'refused';
  }

  async function sendWaiting() {
    // An Echat window open and visible sends by itself.
    var windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (windows.some(function (w) { return w.visibilityState === 'visible'; })) return;
    var info = await meta();
    if (!info || !info.uid || !info.apiUrl) return;
    // The server's off switch.
    try {
      var config = await (await fetch(info.apiUrl + '/api/client-config', { cache: 'no-store' })).json();
      if (!config || config.backgroundSend !== true) return;
    } catch (e) { throw new Error('offline'); } // no connection yet: Chrome tries again later
    if (!(await exists('echat-offline'))) return;
    var db = await openDb('echat-offline');
    var temporaryTrouble = false;
    var sent = 0;
    try {
      var items = (await all(db, 'outbox'))
        .filter(function (item) { return item && item.uid === info.uid && typeof item.partnerId === 'string' && typeof item.id === 'string'; })
        .sort(function (a, b) { return a.createdAt - b.createdAt; });
      if (!items.length) return;
      var token = signInToken(info);
      if (!token) { note(info, { op: 'sign-in', outcome: 'gave-up', category: 'auth' }); return; } // expired: the app sends it when it opens
      var uploadsAllowed = config.backgroundUploads === true && !saveData();
      var held = {};
      for (var i = 0; i < items.length; i += 1) {
        var item = items[i];
        if (held[item.partnerId]) continue;
        if (item.state === 'failed') { held[item.partnerId] = true; continue; }
        // One item at a time, under the same lock as the app (never both uploading or sending it).
        var outcome = await withItemLock(item.id, function () { return processItem(db, item, info, token, uploadsAllowed); });
        if (outcome === 'sent') { sent += 1; continue; }
        held[item.partnerId] = true; // the ones behind it wait (keeps each chat in order)
        if (outcome === 'temporary' || outcome === 'busy') temporaryTrouble = true;
        if (outcome === 'offline') { temporaryTrouble = true; break; }
      }
    } finally { db.close(); }
    if (sent) note(info, { op: 'send', outcome: 'recovered', attempts: sent });
    if (temporaryTrouble) throw new Error('try again later'); // Chrome tries the sync again later
  }

  self.addEventListener('sync', function (event) {
    if (event.tag !== TAG) return;
    event.waitUntil(sendWaiting());
  });
})();
