// Echat Chat voice notes in a real browser (the reported "voice note could not be sent" problem):
// - a real recording (pretend microphone) is made at voice quality and arrives once,
// - a recording typed with a space (Firefox) arrives, its type cleaned,
// - a long note (too big to travel inside the message) is uploaded first and arrives once as a link,
// - offline: it waits ("Waiting for connection"), survives closing the app, and goes once when back,
// - a busy server: it never says "Failed", tries again by itself, arrives once, and developers get a note,
// - group chats use the same path.
// Nothing leaves this computer: the media store is answered inside the test, other outside addresses are blocked.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { RUN } from '../harness/stack.mjs';
import { call, newAccount, resign, sleep, stack, waitFor } from '../harness/client.mjs';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file));
const SHOTS = path.join(RUN, 'screens');
fs.mkdirSync(SHOTS, { recursive: true });
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const DESKTOP = { width: 1366, height: 900 };

async function openBrowser(viewport, existing) {
  const browser = existing || await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  await page.setViewport(viewport);
  const errors = [];
  const cdn = { uploads: [] };
  const api = { failDm: 0, dmPosts: 0 };
  page.on('pageerror', error => { if (!/fetchDynamicConfig|installations/i.test(error.stack || error.message)) errors.push(error.message); });
  await page.exposeFunction('__resign', token => (token ? resign(token) : token)).catch(() => {});
  await page.evaluateOnNewDocument(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string' && data.includes('"type":"auth"')) { const message = JSON.parse(data); window.__resign(message.idToken).then(token => { message.idToken = token; send.call(this, JSON.stringify(message)); }); return; }
      return send.call(this, data);
    };
    localStorage.setItem('echat_permissions_intro', 'done');
    localStorage.setItem('echat_push_prompt_snooze', String(Date.now() + 86400000));
    localStorage.setItem('echat_install_dismissed_at', String(Date.now()));
    sessionStorage.setItem('echat_messenger_prompt_dismissed', '1');
    // The real recorder, watched (to check the voice quality asked for). window.__fakeVoice = { size, type }
    // makes the next recording a stand-in of that size and type instead (long notes, Firefox types).
    const Real = window.MediaRecorder;
    window.__recorderOptions = [];
    class Watched extends Real {
      constructor(stream, options) { super(stream, options); window.__recorderOptions.push(options || null); }
    }
    class Fake {
      constructor(stream, options) { window.__recorderOptions.push(options || null); this.stream = stream; this.state = 'inactive'; this.mimeType = window.__fakeVoice.type; this.spec = window.__fakeVoice; this.ondataavailable = null; this.onstop = null; }
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        const bytes = new Uint8Array(this.spec.size);
        for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 31 + 7) & 255;
        this.ondataavailable?.({ data: new Blob([bytes], { type: this.spec.type }) });
        window.setTimeout(() => this.onstop?.(), 0);
      }
      static isTypeSupported(type) { return Real.isTypeSupported(type); }
    }
    window.MediaRecorder = new Proxy(Watched, { construct(target, args) { return window.__fakeVoice ? new Fake(...args) : new target(...args); } });
  });
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = request.url();
    const cors = { 'access-control-allow-origin': '*' };
    if (url.startsWith('https://api.cloudinary.com/')) {
      if (request.method() === 'OPTIONS') return request.respond({ status: 204, headers: { ...cors, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' } });
      const body = request.postData() || '';
      const name = (body.match(/filename="([^"]+)"/) || [])[1] || 'file';
      cdn.uploads.push(name);
      return request.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ secure_url: `https://res.cloudinary.com/gcsxnba1/video/upload/v1/echat/test/${cdn.uploads.length}-${name.replace(/[^\w.-]/g, '_')}`, resource_type: 'video' }) });
    }
    if (url.startsWith('https://res.cloudinary.com/')) return request.respond({ status: 404, headers: cors, body: '' });
    if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
    // A busy server for the next `failDm` private-message sends.
    if (request.method() === 'POST' && /\/api\/dm\/[^/]+$/.test(new URL(url).pathname)) {
      api.dmPosts += 1;
      if (api.failDm > 0) { api.failDm -= 1; return request.respond({ status: 503, contentType: 'application/json', headers: { ...cors, 'access-control-allow-origin': stack.webUrl }, body: JSON.stringify({ error: 'Echat is updating. Please wait a moment.' }) }); }
    }
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  return { browser, page, errors, cdn, api };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
const click = (page, selector) => page.evaluate(sel => { const el = [...document.querySelectorAll(sel)].filter(item => item.offsetParent || item.getClientRects().length).pop(); el?.click(); return Boolean(el); }, selector);
async function login(page, who, query, marker) {
  await page.goto(`${stack.webUrl}/chat?from=echat&${query}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await waitFor(async () => (await bodyText(page)).includes(marker), 20000), `${who.name} sees the chat`);
  await closePrompts(page);
}
const dmOf = async (viewer, partner) => { const data = (await call(viewer, 'GET', `/api/dm/${partner.uid}`)).json; return Array.isArray(data) ? data : data.messages; };
const voicesOf = async (viewer, partner) => (await dmOf(viewer, partner)).filter(m => (m.text || '').startsWith('[VOICE]'));

/** Tap the mic, wait past one second, tap Send on the recording bar. `fake` = { size, type } or null for the real mic. */
async function recordAndSend(page, fake) {
  await page.evaluate(spec => { window.__fakeVoice = spec; }, fake);
  assert.ok(await click(page, '[aria-label="Record a voice message"]'), 'mic button');
  await page.waitForSelector('[aria-label="Recording a voice message"]', { timeout: 8000 });
  await sleep(2300);
  assert.ok(await click(page, '[aria-label="Recording a voice message"] [aria-label="Send voice message"]'), 'send on the recording bar');
}

describe('Echat Chat voice notes (real browser)', { skip: (!CHROME && 'Chrome not found (set CHROME_PATH)') || (!stack.webUrl && 'needs --web') }, () => {
  it('real, Firefox-typed, long, offline + restart, busy server, group: each voice note arrives exactly once', async () => {
    const ama = await newAccount('Ama Voice');
    const kofi = await newAccount('Kofi Voice');
    const stamp = Date.now().toString(36);
    await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: `Voice test ${stamp}` });
    const phone = await openBrowser(PHONE);
    const desk = await openBrowser(DESKTOP);
    try {
      const { page } = phone;
      await login(page, ama, `chat=${kofi.uid}`, `Voice test ${stamp}`);
      await login(desk.page, kofi, `chat=${ama.uid}`, `Voice test ${stamp}`);

      // 1) A real recording (pretend microphone): voice quality, arrives once, plays as a voice bubble for Kofi.
      await recordAndSend(page, null);
      assert.ok(await waitFor(async () => (await voicesOf(kofi, ama)).length === 1, 20000), 'the recording arrives');
      const first = (await voicesOf(kofi, ama))[0].text;
      assert.match(first, /^\[VOICE\]data:audio\/[a-z0-9]+(;codecs=[a-z0-9.]+)?;base64,/);
      const options = await page.evaluate(() => window.__recorderOptions);
      assert.equal(options.at(-1)?.audioBitsPerSecond, 32000, 'recorded at voice quality');
      assert.ok(await waitFor(() => desk.page.evaluate(() => document.querySelectorAll('[aria-label="Voice message"]').length >= 1), 10000), 'Kofi sees a voice bubble');

      // 2) Firefox writes "audio/ogg; codecs=opus" (with a space): before, the server took it as a too-long text.
      await recordAndSend(page, { size: 40_000, type: 'audio/ogg; codecs=opus' });
      assert.ok(await waitFor(async () => (await voicesOf(kofi, ama)).length === 2, 20000), 'the Firefox-typed note arrives');
      assert.match((await voicesOf(kofi, ama))[1].text, /^\[VOICE\]data:audio\/ogg;codecs=opus;base64,/, 'type cleaned');

      // 3) A long note (2.6 MB, over the 3 MB request limit once in text form): uploaded first, sent as a link, once.
      const uploadsBefore = phone.cdn.uploads.length;
      await recordAndSend(page, { size: 2_600_000, type: 'audio/webm;codecs=opus' });
      assert.ok(await waitFor(async () => (await voicesOf(kofi, ama)).length === 3, 30000), 'the long note arrives');
      const long = (await voicesOf(kofi, ama))[2].text;
      assert.match(long, /^\[VOICE\]https:\/\/res\.cloudinary\.com\/\S+$/, `as a link to the uploaded recording (got ${long.slice(0, 80)})`);
      assert.equal(phone.cdn.uploads.length - uploadsBefore, 1, 'uploaded once');
      assert.ok(!/could not be sent|failed/i.test(await bodyText(page)), 'no error on screen');
      await page.screenshot({ path: path.join(SHOTS, 'voice-sent-phone.png') });

      // 4) Offline: it waits on the phone ("Waiting for connection"), the app is closed, opened again online: sent once.
      await page.setOfflineMode(true);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await recordAndSend(page, { size: 30_000, type: 'audio/webm;codecs=opus' });
      assert.ok(await waitFor(async () => /waiting for connection/i.test(await page.$eval('[data-testid=queued-bubble]', el => el.innerText).catch(() => '')), 8000), 'shows "Waiting for connection"');
      await page.screenshot({ path: path.join(SHOTS, 'voice-waiting-offline-phone.png') });
      const saved = await page.evaluate(() => new Promise(resolve => { const r = indexedDB.open('echat-offline'); r.onsuccess = () => { const q = r.result.transaction('outbox').objectStore('outbox').getAll(); q.onsuccess = () => resolve(q.result.map(item => item.text.slice(0, 20))); }; r.onerror = () => resolve([]); }));
      assert.ok(saved.some(text => text.startsWith('[VOICE]data:')), 'kept on the phone');
      assert.equal((await voicesOf(kofi, ama)).length, 3, 'not sent while offline');
      await page.close();
      const reopened = await openBrowser(PHONE, phone.browser);
      await reopened.page.goto(`${stack.webUrl}/chat?chat=${kofi.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await voicesOf(kofi, ama)).length === 4, 30000), 'sent after the app opened again');
      await sleep(1500);
      assert.equal((await voicesOf(kofi, ama)).length, 4, 'exactly once');
      const again = reopened.page;
      await closePrompts(again);
      assert.ok(await waitFor(async () => (await bodyText(again)).includes(`Voice test ${stamp}`), 15000), 'the chat is open again');

      // 5) A busy server (503 twice): never "Failed", tries again by itself, arrives once.
      reopened.api.failDm = 2;
      await recordAndSend(again, { size: 30_000, type: 'audio/webm;codecs=opus' });
      let sawFailed = false;
      const arrived = await waitFor(async () => {
        if (/failed/i.test(await again.$eval('[data-testid=queued-bubble]', el => el.innerText).catch(() => ''))) sawFailed = true;
        return (await voicesOf(kofi, ama)).length === 5;
      }, 30000);
      assert.ok(arrived, 'arrives after the server is back');
      assert.equal(sawFailed, false, 'never shown as Failed');
      assert.ok(reopened.api.dmPosts >= 3, 'it really was refused twice first');
      await sleep(1200);
      assert.equal((await voicesOf(kofi, ama)).length, 5, 'exactly once');
      // Developers get a short note (no message content) within ~15 s.
      const logged = await waitFor(() => fs.readFileSync(path.join(RUN, 'server.log'), 'utf8').split('\n').find(line => line.startsWith('[diag] ') && line.includes('"chat-queue"') && line.includes('"retrying"') && line.includes('"status":503')), 25000);
      assert.ok(logged, 'the retry is in the developer log');
      assert.ok(!/base64|VOICE/.test(logged), 'the log has no message content');

      // 6) Group chat: same path, arrives once.
      const group = (await call(ama, 'POST', '/api/chat-groups', { name: `Voice group ${stamp}`, memberIds: [kofi.uid] })).json.group;
      await again.goto(`${stack.webUrl}/chat?group=${group.id}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await bodyText(again)).includes(`Voice group ${stamp}`) && Boolean(await again.$('[aria-label="Record a voice message"]')), 20000), 'the group opens');
      await closePrompts(again);
      await recordAndSend(again, { size: 30_000, type: 'audio/webm;codecs=opus' });
      const groupVoices = async () => ((await call(kofi, 'GET', `/api/chat-groups/${group.id}/messages`)).json?.messages || []).filter(m => (m.text || '').startsWith('[VOICE]'));
      assert.ok(await waitFor(async () => (await groupVoices()).length === 1, 20000), 'the group voice note arrives');
      await sleep(1000);
      assert.equal((await groupVoices()).length, 1, 'exactly once');

      assert.deepEqual([...phone.errors, ...reopened.errors, ...desk.errors], [], 'no app errors');
    } finally {
      await phone.browser.close();
      await desk.browser.close();
    }
  });
});
