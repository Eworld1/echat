// Background sending, Stage B1 + B2 (real browser, the real service worker): items that need an upload first —
// long voice notes and event photos — are uploaded and sent by the service worker with Echat Chat closed.
// - B1: an event photo picked offline is kept on the phone already shrunk (JPEG), ready for the worker.
// - B2: with the app closed, Chrome's "sync": the long voice note and the event photo are uploaded once (the media
//   store) and sent once (same ids); the voice note arrives as a link, the event with its photo.
// - Cloudinary unreachable: the worker uploads through the Echat server instead (as the app does).
// - Over 5 MB: left for the app (sent when Echat Chat opens again).
// - The server's switch says background uploads are on.
// The media store is a small local stand-in started by this test; nothing leaves this computer.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import puppeteer from 'puppeteer-core';
import { RUN } from '../harness/stack.mjs';
import { call, newAccount, resign, sleep, stack, waitFor } from '../harness/client.mjs';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file));
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
function png(width, height, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set([r, g, b], y * (width * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const PHOTO = path.join(RUN, 'bg-event-photo.png');
// A detailed picture, like a real photo (a single colour would already be tiny as a PNG).
function noisyPng(width, height) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  let seed = 7;
  for (let y = 0; y < height; y++) for (let x = 0; x < width * 3; x++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; rows[y * (width * 3 + 1) + 1 + x] = seed >> 16; }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
fs.writeFileSync(PHOTO, png(2600, 1950, [30, 140, 90])); // bigger than 1080p: the app shrinks it

/** A stand-in for the media store's upload address (the worker uploads here). */
function startStore() {
  const store = { uploads: [] };
  const server = http.createServer((req, res) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
    if (req.method === 'GET') { store.checks = (store.checks || 0) + 1; res.writeHead(404, cors); res.end(); return; } // "can it be reached?"
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1');
      const name = (body.match(/filename="([^"]+)"/) || [])[1] || 'file';
      store.uploads.push({ name, bytes: chunks.reduce((sum, c) => sum + c.length, 0) });
      const kind = /\.(jpe?g|png)$/i.test(name) ? 'image' : 'video';
      res.writeHead(200, { ...cors, 'content-type': 'application/json' });
      res.end(JSON.stringify({ secure_url: `https://res.cloudinary.com/gcsxnba1/${kind}/upload/v1/echat/test/bg-${store.uploads.length}-${name}`, resource_type: kind }));
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ store, url: `http://127.0.0.1:${server.address().port}/v1_1/test/auto/upload`, close: () => server.close() })));
}

const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
/** Point the worker at the test's media store and re-sign its short-lived token for the test server. */
async function prepareWorker(page, uploadUrl, firstTime = false, apiUrl = '') {
  const meta = await page.evaluate(() => new Promise(resolve => { const r = indexedDB.open('echat-bg'); r.onsuccess = () => { if (!r.result.objectStoreNames.contains('meta')) { resolve(null); return; } const q = r.result.transaction('meta').objectStore('meta').get('send'); q.onsuccess = () => { resolve(q.result || null); r.result.close(); }; }; r.onerror = () => resolve(null); }));
  assert.ok(meta?.token, 'the app left what the worker needs');
  if (firstTime) assert.match(meta.uploadUrl || '', /^https:\/\/api\.cloudinary\.com\/v1_1\/[^/]+\/auto\/upload$/, 'the app left the real upload address (public)');
  assert.ok(meta.uploadPreset, 'the upload preset (public)');
  await page.evaluate((token, url, api) => new Promise(resolve => { const r = indexedDB.open('echat-bg'); r.onsuccess = () => { const store = r.result.transaction('meta', 'readwrite').objectStore('meta'); const q = store.get('send'); q.onsuccess = () => { store.put({ ...q.result, token, uploadUrl: url, ...(api ? { apiUrl: api } : {}) }).onsuccess = () => { r.result.close(); resolve(); }; }; }; }), resign(meta.token), uploadUrl, apiUrl);
}
/**
 * The Echat server, as the phone sees it right after the connection comes back: the first two tries do not get
 * through (connection not ready yet, or the server still waking up). Everything else is passed on as it is.
 */
function startFlakyServer(target) {
  const seen = { configTries: 0, diag: [] };
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/client-config') && req.method === 'GET' && ++seen.configTries <= 2) { req.socket.destroy(); return; }
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (req.url.startsWith('/api/diag')) seen.diag.push(body.toString('utf8'));
      const url = new URL(req.url, target);
      const forward = http.request(url, { method: req.method, headers: { ...req.headers, host: url.host } }, answer => { res.writeHead(answer.statusCode, answer.headers); answer.pipe(res); });
      forward.on('error', () => { res.writeHead(502); res.end(); });
      forward.end(body);
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ seen, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}

/** Put waiting items in the phone's queue as the app does (used for the voice notes of chosen sizes). */
const queueItems = (page, rows) => page.evaluate(list => new Promise(resolve => {
  const r = indexedDB.open('echat-offline');
  r.onsuccess = () => {
    const store = r.result.transaction('outbox', 'readwrite').objectStore('outbox');
    const uid = localStorage.getItem('echat_user_id');
    list.forEach((row, index) => {
      const head = [0x1a, 0x45, 0xdf, 0xa3]; // a WebM file starts like this (the Echat server checks it)
      const bytes = new Uint8Array(row.voiceBytes); head.forEach((b, i) => { bytes[i] = b; }); for (let i = 4; i < bytes.length; i += 1) bytes[i] = (i * 7) & 255;
      let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      store.put({ id: row.id, uid, partnerId: row.partnerId, partnerName: 'Kofi', state: 'pending', tries: 0, createdAt: Date.now() + index, text: `[VOICE]data:audio/webm;base64,${btoa(binary)}` });
    });
    store.transaction.oncomplete = () => { r.result.close(); resolve(); };
  };
}), rows);

describe('Background sending, Stage B1 + B2: uploads by the service worker (real browser)', { skip: (!CHROME && 'Chrome not found (set CHROME_PATH)') || (!stack.webUrl && 'needs --web') }, () => {
  it('long voice notes and event photos are uploaded and sent once with Echat Chat closed; Cloudinary blocked uses the Echat server; over 5 MB waits for the app', async () => {
    const config = await fetch(`${stack.apiUrl}/api/client-config`).then(res => res.json());
    assert.equal(config.backgroundUploads, true, 'background uploads are on by default');
    const ama = await newAccount('Ama Uploads');
    const kofi = await newAccount('Kofi Uploads');
    const stamp = Date.now().toString(36);
    await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: `Upload test ${stamp}` });
    const thread = async () => { const data = (await call(kofi, 'GET', `/api/dm/${ama.uid}`)).json; return Array.isArray(data) ? data : data.messages; };
    const voices = async () => (await thread()).filter(m => (m.text || '').startsWith('[VOICE]'));
    const mediaStore = await startStore();
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] }); // every outside address blocked (the service worker too)
    const errors = [];
    try {
      const page = await browser.newPage();
      await page.setViewport(PHONE);
      page.on('pageerror', error => { if (!/fetchDynamicConfig|installations/i.test(`${error.message} ${error.stack || ''}`)) errors.push(error.message); });
      await page.exposeFunction('__resign', token => (token ? resign(token) : token));
      await page.evaluateOnNewDocument(() => {
        const send = WebSocket.prototype.send;
        WebSocket.prototype.send = function (data) {
          if (typeof data === 'string' && data.includes('"type":"auth"')) { const message = JSON.parse(data); window.__resign(message.idToken).then(token => { message.idToken = token; send.call(this, JSON.stringify(message)); }); return; }
          return send.call(this, data);
        };
        if (location.protocol === 'about:') return;
        localStorage.setItem('echat_permissions_intro', 'done');
        localStorage.setItem('echat_push_prompt_snooze', String(Date.now() + 86400000));
        localStorage.setItem('echat_install_dismissed_at', String(Date.now()));
        sessionStorage.setItem('echat_messenger_prompt_dismissed', '1');
      });
      await page.setRequestInterception(true);
      page.on('request', request => {
        const url = request.url();
        const cors = { 'access-control-allow-origin': '*' };
        // The app's own uploads (when it opens again) go to a stand-in too.
        if (url.startsWith('https://api.cloudinary.com/')) {
          if (request.method() === 'OPTIONS') return request.respond({ status: 204, headers: { ...cors, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' } });
          mediaStore.store.uploads.push({ name: 'by-the-app', bytes: 0 });
          return request.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ secure_url: `https://res.cloudinary.com/gcsxnba1/video/upload/v1/echat/test/app-${Date.now()}.webm`, resource_type: 'video' }) });
        }
        if (url.startsWith('https://res.cloudinary.com/')) return request.respond({ status: 404, headers: cors, body: '' });
        if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
        const headers = { ...request.headers() };
        if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
        request.continue({ headers });
      });
      const cdp = await page.createCDPSession();
      const registrations = new Map();
      cdp.on('ServiceWorker.workerRegistrationUpdated', event => { for (const r of event.registrations) if (!r.isDeleted) registrations.set(r.scopeURL, r.registrationId); });
      await cdp.send('ServiceWorker.enable');

      await page.goto(`${stack.webUrl}/chat?from=echat&chat=${kofi.uid}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', ama.email);
      await page.type('#echat-current-password', ama.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Upload test ${stamp}`), 20000), 'Ama sees the chat');
      await closePrompts(page);
      assert.ok(await waitFor(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), 20000), 'the service worker is running');
      const scope = `${new URL(stack.webUrl).origin}/chat`;
      assert.ok(await waitFor(() => [...registrations.keys()].some(key => key.startsWith(scope)), 10000));
      const registrationId = [...registrations.entries()].find(([key]) => key.startsWith(scope))[1];
      const fireSync = () => cdp.send('ServiceWorker.dispatchSyncEvent', { origin: new URL(stack.webUrl).origin, registrationId, tag: 'echat-outbox', lastChance: false }).catch(() => {});

      // B1: offline, an event with a photo (picked in the event form) waits, the photo already shrunk.
      await page.setOfflineMode(true);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await page.evaluate(() => [...document.querySelectorAll('button[aria-label="Attach files"]')].find(el => el.offsetParent)?.click());
      await page.waitForSelector('[data-testid=attach-event]', { timeout: 5000 });
      await page.evaluate(() => document.querySelector('[data-testid=attach-event]').click());
      await page.waitForSelector('[data-testid=event-sheet]', { timeout: 10000 });
      await (await page.$('[data-testid=event-image-input]')).uploadFile(PHOTO);
      await page.waitForSelector('[data-testid=event-photo-waiting]', { timeout: 8000 });
      const tomorrow = new Date(Date.now() + 24 * 60 * 60_000);
      const setValue = (selector, value) => page.$eval(selector, (input, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, v); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); }, value);
      await setValue('[data-testid=event-title-input]', `Background picnic ${stamp}`);
      await setValue('[data-testid=event-date]', `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`);
      await setValue('[data-testid=event-time]', '14:00');
      await page.evaluate(() => document.querySelector('[data-testid=event-save]').click());
      const keptPhoto = () => page.evaluate(() => new Promise(resolve => { const r = indexedDB.open('echat-offline'); r.onsuccess = () => { const q = r.result.transaction('outbox').objectStore('outbox').getAll(); q.onsuccess = async () => { const item = q.result.find(row => row.card?.event); r.result.close(); if (!item) { resolve(null); return; } const bitmap = item.cardPhoto ? await createImageBitmap(item.cardPhoto) : null; resolve({ prepared: Boolean(item.cardPhotoPrepared), type: item.cardPhoto?.type || '', width: bitmap?.width || 0, height: bitmap?.height || 0 }); }; }; r.onerror = () => resolve(null); }));
      assert.ok(await waitFor(keptPhoto, 8000), 'the event waits on the phone');
      const photo = await keptPhoto();
      assert.equal(photo.prepared, true, 'shrunk when it was queued');
      assert.equal(photo.type, 'image/jpeg');
      assert.ok(photo.width > 0 && Math.max(photo.width, photo.height) <= 1920 && Math.min(photo.width, photo.height) <= 1080, `shrunk to 1080p (picked 2600 x 1950, kept ${photo.width} x ${photo.height})`);
      // A long voice note (2.4 MB: too big to go without an upload).
      await queueItems(page, [{ id: `bgvoice${stamp}`, partnerId: kofi.uid, voiceBytes: 2_400_000 }]);

      // B2: the app is closed; Chrome says the internet is back: both are uploaded and sent, once each.
      await prepareWorker(page, mediaStore.url, true);
      await page.setOfflineMode(false);
      await page.goto('about:blank');
      await fireSync();
      assert.ok(await waitFor(async () => (await voices()).length === 1 && (await thread()).some(m => m.event?.title === `Background picnic ${stamp}`), 30000), 'both sent by the service worker');
      await sleep(2000);
      const voice = (await voices())[0];
      assert.match(voice.text, /^\[VOICE\]https:\/\/res\.cloudinary\.com\/.+voice-\d+\.webm$/, 'the voice note arrives as a link');
      const event = (await thread()).find(m => m.event?.title === `Background picnic ${stamp}`).event;
      assert.match(event.imageUrl || '', /^https:\/\/res\.cloudinary\.com\/.+event-photo\.jpg$/, 'the event arrives with its photo');
      const names = mediaStore.store.uploads.map(u => u.name);
      assert.equal(names.length, 2, `each file uploaded once, by the worker (${names.join(', ')})`);
      assert.ok(names.includes('event-photo.jpg') && names.some(name => /^voice-\d+\.webm$/.test(name)), names.join(', '));
      assert.equal((await voices()).length, 1, 'exactly once');
      assert.equal((await thread()).filter(m => m.event?.title === `Background picnic ${stamp}`).length, 1, 'exactly once');

      // Cloudinary blocked: the worker uploads through the Echat server. And over 5 MB: left for the app.
      await page.goto(`${stack.webUrl}/chat?chat=${kofi.uid}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('form textarea', { timeout: 20000 });
      await page.setOfflineMode(true);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await queueItems(page, [{ id: `bgrelay${stamp}`, partnerId: kofi.uid, voiceBytes: 2_300_000 }]);
      await queueItems(page, [{ id: `bgbig${stamp}`, partnerId: kofi.uid, voiceBytes: 5_400_000 }]);
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await prepareWorker(page, 'http://127.0.0.1:9/unreachable');
      const storeBefore = mediaStore.store.uploads.length;
      await page.setOfflineMode(false);
      await page.goto('about:blank');
      await fireSync();
      assert.ok(await waitFor(async () => (await voices()).length === 2, 30000), 'the voice note goes through the Echat server');
      await sleep(1500);
      const relayed = (await voices()).find(m => !/res\.cloudinary\.com/.test(m.text));
      assert.match(relayed?.text || '', /^\[VOICE\]https?:\/\/[^/]+\/uploads\/[\w.-]+$/, 'kept by the Echat server');
      assert.equal(mediaStore.store.uploads.length, storeBefore, 'nothing reached the blocked media store');
      assert.equal((await voices()).length, 2, 'the 5.4 MB voice note was left for the app');

      // Echat Chat opens again: the app sends the big one (its own upload), once.
      await page.goto(`${stack.webUrl}/chat?chat=${kofi.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await voices()).length === 3, 40000), 'the app sends the big voice note when it opens');
      await sleep(2000);
      assert.equal((await voices()).length, 3, 'exactly three voice notes in all');
      assert.ok((mediaStore.store.checks || 0) >= 1, 'the worker checked the media store could be reached');

      // Right after the connection comes back it is often not ready yet (or the server is waking up): the worker
      // tries again by itself in the same run (Chrome would wait 5 minutes or more), and still sends once.
      await page.waitForSelector('form textarea', { timeout: 20000 });
      await page.setOfflineMode(true);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await queueItems(page, [{ id: `bglate${stamp}`, partnerId: kofi.uid, voiceBytes: 40_000 }]);
      const flaky = await startFlakyServer(stack.apiUrl);
      try {
        await prepareWorker(page, mediaStore.url, false, flaky.url);
        await page.setOfflineMode(false);
        await page.goto('about:blank');
        const started = Date.now();
        await fireSync();
        assert.ok(await waitFor(async () => (await voices()).length === 4, 40000), 'sent in the same run, without waiting for Chrome to try again');
        assert.ok(flaky.seen.configTries >= 3, `tried again by itself (${flaky.seen.configTries} tries)`);
        assert.ok(Date.now() - started < 40000);
        assert.ok(await waitFor(() => flaky.seen.diag.some(body => body.includes('"op":"run"')), 10000), 'one developer-log line for the run');
        const line = flaky.seen.diag.find(body => body.includes('"op":"run"'));
        assert.match(line, /server tries 3/);
        assert.ok(!/VOICE|data:|base64|eyJ/.test(line), 'no message content or sign-in token in the log line');
        await sleep(1500);
        assert.equal((await voices()).length, 4, 'exactly once');
      } finally { flaky.close(); }
      assert.deepEqual(errors, [], 'no app errors');
    } finally {
      await browser.close();
      mediaStore.close();
    }
  });
});
