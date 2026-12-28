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
 * - Time limits on every request; a connection not quite back yet (or the server waking up) is tried again here a
 *   few times, since Chrome waits 5 minutes or more after a failed run. One developer-log line per run (counts only).
 * iPhone Safari and Firefox have no Background Sync: nothing changes there.
 */
(function () {
  'use strict';
  var TAG = 'echat-outbox';
  var INLINE_TEXT_MAX = Math.ceil(1500000 * 4 / 3) + 200; // voice notes bigger than this need an upload (the app does it)
  // Chrome stops a background send after about 3 minutes, and after a failed one waits 5 minutes or more before the
  // next. So: every request has a time limit, a connection that is not quite back yet (or the Echat server still
  // waking up) is tried again here a few times, and nothing new is started near the end (the rest: next time).
  var BUDGET_MS = 150000;
  var START_NEW_UNTIL_MS = 110000;

  function pause(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  /** fetch with a time limit (the answer read too): { res, data }; throws on no connection or too slow. */
  async function call(url, options, ms) {
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, ms) : 0;
    try {
      var res = await fetch(url, Object.assign({}, options, controller ? { signal: controller.signal } : {}));
      var data = null;
      if (options && options.mode === 'no-cors') return { res: res, data: null };
      try { data = await res.json(); } catch (e) { if (controller && controller.signal.aborted) throw e; data = null; }
      return { res: res, data: data };
    } finally { clearTimeout(timer); }
  }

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
  /** Can the media store be reached on this network? (Some networks block it, and then a request can hang.) */
  async function storeReachable(run) {
    if (run.storeOk === undefined) {
      try { await call(run.info.uploadUrl, { method: 'GET', mode: 'no-cors', cache: 'no-store' }, 8000); run.storeOk = true; }
      catch (e) { run.storeOk = false; }
    }
    return run.storeOk;
  }

  async function upload(run, token, blob, name, folder) {
    var info = run.info;
    if (await storeReachable(run)) {
      try {
        var form = new FormData();
        form.append('file', blob, name);
        form.append('upload_preset', info.uploadPreset || '');
        form.append('folder', folder);
        var sent = await call(info.uploadUrl, { method: 'POST', body: form }, 90000);
        var data = sent.data || {};
        if (sent.res.ok && data.secure_url) return { url: data.secure_url };
        var code = sent.res.status;
        if (code >= 400 && code < 500 && code !== 408 && code !== 429) return { refused: (data.error && data.error.message) || 'This file could not be uploaded.' };
      } catch (e) { run.storeOk = false; /* cut off or blocked: the Echat server */ }
    }
    try {
      var relayed = await call(info.apiUrl + '/api/upload-relay?folder=' + encodeURIComponent(folder), {
        method: 'POST', body: blob,
        headers: { 'Content-Type': String(blob.type || 'application/octet-stream').split(';')[0], 'x-user-id': info.uid, 'x-firebase-id-token': token, 'x-device-id': info.deviceId || '' }
      }, 90000);
      var relay = relayed.res;
      var answer = relayed.data || {};
      if (relay.ok && answer.url) return { url: answer.url };
      if (relay.status === 400 || relay.status === 413 || relay.status === 415) return { refused: answer.error || 'This file could not be uploaded.' };
      return { temporary: true };
    } catch (e) { return { temporary: true }; }
  }

  /** Stage B: upload what this item needs first (a long voice note, an event photo); its link is kept. */
  async function uploadFirst(db, item, run, token) {
    var info = run.info;
    var text = String(item.text || '');
    var copy = Object.assign({}, item);
    var result;
    if (text.indexOf('[VOICE]data:') === 0 && text.length > INLINE_TEXT_MAX) {
      var voice = dataUrlToBlob(text.slice(7));
      if (voice.size > UPLOAD_MAX_BYTES) return 'wait';
      var ext = /ogg/.test(voice.type) ? 'ogg' : /mp4|aac|m4a/.test(voice.type) ? 'm4a' : 'webm';
      result = await upload(run, token, voice, 'voice-' + Date.now() + '.' + ext, 'echat/chat/voice');
      if (result.url) copy.text = '[VOICE]' + result.url;
    } else if (item.cardPhoto && ((item.card && item.card.event) || item.edit)) {
      if (!item.cardPhotoPrepared || item.cardPhoto.size > UPLOAD_MAX_BYTES) return 'wait'; // not shrunk yet / too big: the app
      result = await upload(run, token, item.cardPhoto, 'event-photo.jpg', 'echat/chat');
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
  async function processItem(db, item, run, token) {
    var info = run.info;
    var request = requestFor(item);
    if (!request) {
      if (!run.uploadsAllowed) return 'wait';
      var ready = await uploadFirst(db, item, run, token);
      if (typeof ready === 'string') return ready;
      item = ready;
      request = requestFor(item);
      if (!request) return 'wait';
    }
    var res = null;
    var answer = null;
    // The same clientId every time: a send that was cut off after the server saved it is not saved twice.
    for (var attempt = 0; !res; attempt += 1) {
      try {
        var sent = await call(info.apiUrl + request.path, {
          method: request.method || 'POST',
          headers: { 'Content-Type': 'application/json', 'x-user-id': info.uid, 'x-firebase-id-token': token, 'x-device-id': info.deviceId || '' },
          body: JSON.stringify(request.body)
        }, 60000);
        res = sent.res; answer = sent.data;
      } catch (e) {
        // The connection dropped again: a short wait and again, while there is time.
        if (attempt >= 2 || Date.now() - run.started > START_NEW_UNTIL_MS) return 'offline';
        await pause(4000 * (attempt + 1));
      }
    }
    if (res.ok) {
      await write(db, 'outbox', function (store) { store.delete(item.id); });
      return 'sent';
    }
    var status = res.status;
    var cancelledEvent = answer && answer.code === 'event-cancelled';
    if (!cancelledEvent && (status >= 500 || status === 401 || status === 408 || status === 409 || status === 429)) return 'temporary';
    // A real refusal (blocked, not accepting messages, event cancelled…): shown in the app as Failed with the reason.
    var reason = answer && typeof answer.error === 'string' ? answer.error : '';
    var failed = Object.assign({}, item, { state: 'failed', refused: true, error: reason || 'Not sent.', tries: (item.tries || 0) + 1 });
    await write(db, 'outbox', function (store) { store.put(failed); });
    note(info, { op: 'send', outcome: 'refused', status: status, opId: item.id });
    return 'refused';
  }

  /**
   * The server's settings (and its off switch). Right after the phone reconnects the connection is often not
   * quite ready, and a sleeping Echat server takes up to a minute to wake: tried again here a few times.
   */
  async function serverConfig(run) {
    var waits = [0, 3000, 8000, 15000];
    for (var i = 0; i < waits.length; i += 1) {
      if (waits[i]) {
        if (Date.now() - run.started + waits[i] > 60000) break;
        await pause(waits[i]);
      }
      run.serverTries = i + 1;
      try {
        var answer = await call(run.info.apiUrl + '/api/client-config', { cache: 'no-store' }, 45000);
        if (answer.res.ok && answer.data) return answer.data;
      } catch (e) { /* not reachable yet */ }
    }
    return null;
  }

  /**
   * Each time the phone wakes this sender, how far it got, kept on the phone (last 8, times and counts only). The
   * app reports it to developers when it opens (services/backgroundSend.ts): even when this sender could not reach
   * the server at all, developers then see whether the phone woke it, and what stopped it.
   */
  async function trace(entry) {
    try {
      if (!(await exists('echat-bg'))) return;
      var db = await openDb('echat-bg', 1, function (d) { if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'id' }); });
      try {
        var rows = await all(db, 'meta');
        var list = ((rows.find(function (row) { return row.id === 'runs'; }) || {}).list || []).filter(function (row) { return row.at !== entry.at; });
        list.push(entry);
        await write(db, 'meta', function (store) { store.put({ id: 'runs', list: list.slice(-8) }); });
      } finally { db.close(); }
    } catch (e) { /* never matters */ }
  }

  async function sendWaiting(step) {
    // An Echat window open and visible sends by itself.
    var windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (windows.some(function (w) { return w.visibilityState === 'visible'; })) { step.step = 'window-open'; return; }
    var info = await meta();
    if (!info || !info.uid || !info.apiUrl) { step.step = 'no-sign-in'; return; }
    if (!(await exists('echat-offline'))) { step.step = 'no-queue'; return; }
    step.step = 'server'; await trace(step);
    var run = { info: info, started: Date.now(), serverTries: 0, storeOk: undefined, uploadsAllowed: false };
    var config = await serverConfig(run);
    step.tries = run.serverTries;
    if (!config) { step.step = 'server-unreachable'; throw new Error('offline'); } // still no connection: Chrome tries again later
    if (config.backgroundSend !== true) { step.step = 'switched-off'; return; } // the server's off switch
    step.step = 'sending'; await trace(step);
    var db = await openDb('echat-offline');
    var temporaryTrouble = false;
    var sent = 0;
    try {
      var items = (await all(db, 'outbox'))
        .filter(function (item) { return item && item.uid === info.uid && typeof item.partnerId === 'string' && typeof item.id === 'string'; })
        .sort(function (a, b) { return a.createdAt - b.createdAt; });
      if (!items.length) { step.step = 'nothing-waiting'; return; }
      var token = signInToken(info);
      if (!token) { step.step = 'sign-in-ended'; note(info, { op: 'sign-in', outcome: 'gave-up', category: 'auth', detail: 'sign-in ended ' + Math.max(0, Math.round((Date.now() - (info.tokenExpires || 0)) / 60000)) + ' min ago, ' + items.length + ' waiting' }); return; } // expired: the app sends it when it opens
      run.uploadsAllowed = config.backgroundUploads === true && !saveData();
      var held = {};
      var waiting = {};
      var counted = 0;
      for (var i = 0; i < items.length; i += 1) {
        var item = items[i];
        if (item.state === 'failed') { held[item.partnerId] = true; continue; }
        counted += 1;
        if (held[item.partnerId]) { waiting.behind = (waiting.behind || 0) + 1; continue; }
        // Near Chrome's time limit: the rest next time (never cut off half way).
        if (Date.now() - run.started > START_NEW_UNTIL_MS) { waiting.time = (waiting.time || 0) + 1; temporaryTrouble = true; held[item.partnerId] = true; continue; }
        // One item at a time, under the same lock as the app (never both uploading or sending it).
        var outcome = await withItemLock(item.id, function () { return processItem(db, item, run, token); });
        if (outcome === 'sent') { sent += 1; continue; }
        waiting[outcome] = (waiting[outcome] || 0) + 1;
        held[item.partnerId] = true; // the ones behind it wait (keeps each chat in order)
        if (outcome === 'temporary' || outcome === 'busy') temporaryTrouble = true;
        if (outcome === 'offline') { temporaryTrouble = true; break; }
      }
    } finally { db.close(); }
    step.step = temporaryTrouble ? 'retry-later' : 'done'; step.sent = sent;
    // One line in the developer log per run (counts only: never message text or the token).
    if (counted) {
      var reasons = Object.keys(waiting).map(function (key) { return key + ':' + waiting[key]; }).join(' ');
      note(info, {
        op: 'run', outcome: sent === counted ? 'recovered' : temporaryTrouble ? 'retrying' : 'queued', attempts: sent,
        detail: 'waiting ' + counted + ', sent ' + sent + (reasons ? ', held ' + reasons : '') + ', server tries ' + run.serverTries +
          ', uploads ' + (run.uploadsAllowed ? 'on' : 'off') + (run.storeOk === false ? ', media store not reachable' : '') + ', ' + Math.round((Date.now() - run.started) / 1000) + 's'
      });
    }
    if (temporaryTrouble) throw new Error('try again later'); // Chrome tries the sync again later
  }

  self.addEventListener('sync', function (event) {
    if (event.tag !== TAG) return;
    var step = { at: Date.now(), step: 'woke', last: Boolean(event.lastChance) };
    event.waitUntil(trace(step).then(function () { return sendWaiting(step); }).then(
      function () { return trace(step); },
      function (error) { if (step.step === 'sending' || step.step === 'server') step.step = 'error'; return trace(step).then(function () { throw error; }); }
    ));
  });
})();
