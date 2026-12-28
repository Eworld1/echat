// "View once is on" note in Echat Chat (real browser): with View Once on (Advanced Security), the person sees a
// short note while recording a voice note and before sending photos, so a view-once message is never a surprise.
// Off: no note. Nothing leaves this computer: outside addresses are blocked, the media store is answered here.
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
const PHOTO = path.join(RUN, 'view-once-photo.png');
fs.writeFileSync(PHOTO, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));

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
const note = page => page.evaluate(() => { const el = [...document.querySelectorAll('[data-testid=view-once-note]')].find(item => item.getClientRects().length); return el ? el.textContent : ''; });

describe('Echat Chat "View once is on" note (real browser)', { skip: (!CHROME && 'Chrome not found (set CHROME_PATH)') || (!stack.webUrl && 'needs --web') }, () => {
  it('shown while recording and before sending photos when View Once is on; not when it is off', async () => {
    const ama = await newAccount('Ama Once');
    const kofi = await newAccount('Kofi Once');
    const stamp = Date.now().toString(36);
    await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: `Once test ${stamp}` });
    assert.equal((await call(ama, 'PATCH', '/api/security/advanced', { setting: 'viewOnce', value: true })).status, 200, 'View Once turned on');
    const phone = await openBrowser(PHONE);
    try {
      const { page } = phone;
      await login(page, ama, `chat=${kofi.uid}`, `Once test ${stamp}`);
      assert.equal(await note(page), '', 'no note before recording');

      // Recording: the note says the voice note can be played once, and where to change it.
      await page.evaluate(() => { window.__fakeVoice = { size: 40_000, type: 'audio/webm;codecs=opus' }; });
      assert.ok(await click(page, '[aria-label="Record a voice message"]'), 'mic button');
      await page.waitForSelector('[aria-label="Recording a voice message"]', { timeout: 8000 });
      assert.ok(await waitFor(async () => /View once is on\..*voice note can be played once.*Advanced Security/.test(await note(page)), 8000), `note while recording: "${await note(page)}"`);
      await page.screenshot({ path: path.join(SHOTS, 'view-once-note-voice.png') });
      await sleep(1300);
      assert.ok(await click(page, '[aria-label="Recording a voice message"] [aria-label="Send voice message"]'), 'send');
      const voices = async () => { const data = (await call(kofi, 'GET', `/api/dm/${ama.uid}`)).json; return (Array.isArray(data) ? data : data.messages).filter(m => m.viewOnce === 'voice'); };
      assert.ok(await waitFor(async () => (await voices()).length === 1, 20000), 'it arrives as view once, as the note said');
      assert.ok(await waitFor(async () => (await note(page)) === '', 5000), 'the note goes when the voice note is sent');

      // Photos: the note shows in the photo screen before Send.
      await (await page.$('[data-testid=gallery-input]')).uploadFile(PHOTO);
      await page.waitForSelector('[data-testid=media-composer]', { timeout: 8000 });
      assert.ok(await waitFor(async () => /View once is on\..*Photos you send can be opened once/.test(await note(page)), 8000), `note before sending photos: "${await note(page)}"`);
      await page.screenshot({ path: path.join(SHOTS, 'view-once-note-photo.png') });
      await click(page, '[data-testid=media-cancel]');
      await page.waitForFunction(() => !document.querySelector('[data-testid=media-composer]'), { timeout: 5000 });

      // View Once off (on the account): no note any more.
      assert.equal((await call(ama, 'PATCH', '/api/security/advanced', { setting: 'viewOnce', value: false })).status, 200, 'View Once turned off');
      await page.goto(`${stack.webUrl}/chat?chat=${kofi.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Once test ${stamp}`), 20000));
      await closePrompts(page);
      await sleep(2500); // the app has read the account's settings again
      await page.evaluate(() => { window.__fakeVoice = { size: 40_000, type: 'audio/webm;codecs=opus' }; });
      assert.ok(await click(page, '[aria-label="Record a voice message"]'), 'mic button');
      await page.waitForSelector('[aria-label="Recording a voice message"]', { timeout: 8000 });
      await sleep(1500);
      assert.equal(await note(page), '', 'no note with View Once off');
      await click(page, '[aria-label="Recording a voice message"] [aria-label="Send voice message"]');
      assert.deepEqual(phone.errors, [], 'no app errors');
    } finally {
      await phone.browser.close();
    }
  });
});
