// Reliability, final check (Stage 4), both apps on a slow mobile connection (real browser, Chrome's own
// network throttling: 400 ms delay, ~400 kbit/s down, ~200 kbit/s up), and the connection dropping right after
// Send. Everything must arrive exactly once with no error on screen.
// - Echat Chat: a text, a voice note and a document on slow data; then a voice note and a text whose
//   connection drops right after Send.
// - Main Echat: Like and a comment on slow data; then a comment whose connection drops right after Send.
// (Offline + refresh / restart, cut-off uploads, busy server and duplicate guards have their own tests:
// browserChatVoice, browserChatMediaResume, browserPostOnce, browserMediaOnce, browserMainReliability,
// chatReliability, mainReliability.) Nothing leaves this computer.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { RUN } from '../harness/stack.mjs';
import { call, newAccount, resign, sleep, stack, waitFor } from '../harness/client.mjs';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file));
const SHOTS = path.join(RUN, 'screens');
const FILES = path.join(RUN, 'final-files');
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(FILES, { recursive: true });
fs.writeFileSync(path.join(FILES, 'receipt.pdf'), Buffer.from('%PDF-1.4\n% receipt\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'));
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const SLOW = { offline: false, latency: 400, downloadThroughput: 50 * 1024, uploadThroughput: 25 * 1024 };
const ALARM = /could not be sent|something went wrong|network error|request failed|upload failed|server error|not saved|failed/i;

async function openPhone() {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const page = await browser.newPage();
  await page.setViewport(PHONE);
  const errors = [];
  page.on('pageerror', error => { if (!/fetchDynamicConfig|installations/i.test(`${error.message} ${error.stack || ''}`)) errors.push(error.message); });
  await page.exposeFunction('__resign', token => (token ? resign(token) : token));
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
    // A stand-in recording (voice notes) of a chosen size.
    const Real = window.MediaRecorder;
    window.MediaRecorder = class {
      constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm;codecs=opus'; }
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; const bytes = new Uint8Array(window.__voiceSize || 60_000); for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 13 + 5) & 255; this.ondataavailable?.({ data: new Blob([bytes], { type: this.mimeType }) }); window.setTimeout(() => this.onstop?.(), 0); }
      static isTypeSupported(type) { return Real.isTypeSupported(type); }
    };
  });
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = request.url();
    const cors = { 'access-control-allow-origin': '*' };
    if (url.startsWith('https://api.cloudinary.com/')) {
      if (request.method() === 'OPTIONS') return request.respond({ status: 204, headers: { ...cors, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' } });
      return request.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ secure_url: `https://res.cloudinary.com/gcsxnba1/raw/upload/v1/echat/test/final-${Date.now()}.pdf`, resource_type: 'raw' }) });
    }
    if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  const cdp = await page.createCDPSession();
  await cdp.send('Network.enable');
  const slow = () => cdp.send('Network.emulateNetworkConditions', SLOW);
  return { browser, page, errors, slow };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
async function login(page, url, who, marker) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await sleep(2000);
  if (!(await page.$('#echat-login-email'))) await page.evaluate(() => { const el = [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent); el?.click(); });
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await waitFor(async () => (await bodyText(page)).includes(marker), 30000), `${who.name} sees "${marker}"`);
  await closePrompts(page);
}
/** Go offline for `ms` right after `action` (the request is cut on its way), then back online. */
async function dropRightAfter(page, action, ms = 4000) {
  await action();
  await sleep(150);
  await page.setOfflineMode(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await sleep(ms);
  await page.setOfflineMode(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
}

describe('Reliability final check: slow mobile data and a connection dropped right after Send (both apps)', { skip: (!CHROME && 'Chrome not found (set CHROME_PATH)') || (!stack.webUrl && 'needs --web') }, () => {
  it('Echat Chat: text, voice note and document on slow data; voice note and text with the connection cut after Send; each once', async () => {
    const ama = await newAccount('Ama Final');
    const kofi = await newAccount('Kofi Final');
    const stamp = Date.now().toString(36);
    await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: `Final chat ${stamp}` });
    const phone = await openPhone();
    try {
      const { page } = phone;
      await login(page, `${stack.webUrl}/chat?from=echat&chat=${kofi.uid}`, ama, `Final chat ${stamp}`);
      await phone.slow();
      const thread = async () => { const data = (await call(kofi, 'GET', `/api/dm/${ama.uid}`)).json; return Array.isArray(data) ? data : data.messages; };
      const count = async test => (await thread()).filter(test).length;
      const typeAndSend = async words => {
        await page.$eval('form textarea', (el, v) => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }, words);
        await page.evaluate(() => [...document.querySelectorAll('[aria-label="Send message"]')].find(el => el.offsetParent)?.click());
      };
      const recordAndSend = async () => {
        await page.evaluate(() => [...document.querySelectorAll('[aria-label="Record a voice message"]')].find(el => el.offsetParent)?.click());
        await page.waitForSelector('[aria-label="Recording a voice message"]', { timeout: 8000 });
        await sleep(2300);
        await page.evaluate(() => document.querySelector('[aria-label="Recording a voice message"] [aria-label="Send voice message"]').click());
      };

      // Slow data.
      await typeAndSend(`Slow hello ${stamp}`);
      await recordAndSend();
      const docs = await page.waitForSelector('[data-testid=document-input]', { timeout: 10000 });
      await docs.uploadFile(path.join(FILES, 'receipt.pdf'));
      await page.waitForSelector('button[aria-label="Send message"]', { timeout: 5000 });
      await page.evaluate(() => document.querySelector('button[aria-label="Send message"]').click());
      assert.ok(await waitFor(async () => (await count(m => m.text === `Slow hello ${stamp}`)) === 1 && (await count(m => (m.text || '').startsWith('[VOICE]'))) === 1 && (await count(m => m.attachments?.[0]?.name === 'receipt.pdf')) === 1, 60000), 'text, voice note and document arrive on slow data');
      assert.ok(!ALARM.test(await bodyText(page)), 'no error on screen (slow data)');

      // The connection drops right after Send (the requests are cut on their way), then comes back.
      await dropRightAfter(page, recordAndSend);
      await dropRightAfter(page, () => typeAndSend(`Cut off hello ${stamp}`));
      assert.ok(await waitFor(async () => (await count(m => (m.text || '').startsWith('[VOICE]'))) === 2 && (await count(m => m.text === `Cut off hello ${stamp}`)) === 1, 60000), 'both arrive after the connection is back');
      await sleep(3000);
      assert.equal(await count(m => (m.text || '').startsWith('[VOICE]')), 2, 'each voice note exactly once');
      assert.equal(await count(m => m.text === `Cut off hello ${stamp}`), 1, 'the text exactly once');
      assert.equal(await count(m => m.text === `Slow hello ${stamp}`), 1, 'the first text still once');
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=queued-bubble]')), 20000), 'nothing left waiting');
      assert.ok(!ALARM.test(await bodyText(page)), 'no error on screen');
      await page.screenshot({ path: path.join(SHOTS, 'final-chat-slow-phone.png') });
      assert.deepEqual(phone.errors, [], 'no app errors');
    } finally { await phone.browser.close(); }
  });

  it('Main Echat: Like and comment on slow data; a comment with the connection cut after Send; each once', async () => {
    const me = await newAccount('Kemi Final');
    const ama = await newAccount('Ama Final Post');
    assert.ok((await call(ama, 'POST', '/api/friends/request', { toUserId: me.uid })).status < 300);
    assert.ok((await call(me, 'POST', '/api/friends/accept', { fromUserId: ama.uid })).status < 300);
    const stamp = Date.now().toString(36);
    const made = await call(ama, 'POST', '/api/posts', { content: `Harvest day in Kenema ${stamp}`, privacy: 'public' });
    const postId = made.json.id || made.json.post?.id;
    const full = async () => { const data = (await call(me, 'GET', `/api/posts/${postId}`)).json; return data.post || data; };
    const commentsWith = async words => ((await full()).comments || []).filter(comment => comment.content === words).length;
    const phone = await openPhone();
    try {
      const { page } = phone;
      await login(page, `${stack.webUrl}/`, me, `Harvest day in Kenema ${stamp}`);
      await phone.slow();
      const card = `#post-${postId}`;
      const likeButton = await page.evaluateHandle(sel => [...document.querySelector(sel).querySelectorAll('button')].find(b => /^(Like|Liked)$/.test(b.innerText.trim())), card);
      await page.evaluate(el => { el.scrollIntoView({ block: 'center' }); el.click(); }, likeButton);
      assert.ok(await waitFor(async () => ((await full()).reactions || []).some(r => r.userId === me.uid), 30000), 'Like saved on slow data');

      const openComments = () => page.evaluate(sel => { const button = [...document.querySelector(sel).querySelectorAll('button')].find(item => /^comment$/i.test((item.innerText || '').trim()) || /^comment$/i.test(item.getAttribute('aria-label') || '')); button?.click(); return Boolean(button); }, card);
      const box = `${card} input[aria-label="Write a comment"]`;
      assert.ok(await openComments(), 'Comment button');
      await page.waitForSelector(box, { timeout: 10000 });
      const say = async words => { await page.type(box, words); await page.evaluate(selector => document.querySelector(selector).closest('form').requestSubmit(), box); };
      await say(`Slow comment ${stamp}`);
      assert.ok(await waitFor(async () => (await commentsWith(`Slow comment ${stamp}`)) === 1, 30000), 'comment saved on slow data');

      await dropRightAfter(page, () => say(`Cut off comment ${stamp}`));
      assert.ok(await waitFor(async () => (await commentsWith(`Cut off comment ${stamp}`)) === 1, 45000), 'the cut-off comment is saved when the connection is back');
      await sleep(3000);
      assert.equal(await commentsWith(`Cut off comment ${stamp}`), 1, 'exactly once');
      assert.equal(await commentsWith(`Slow comment ${stamp}`), 1, 'the first comment still once');
      const cardText = await page.$eval(card, el => el.innerText);
      assert.equal(cardText.split(`Cut off comment ${stamp}`).length - 1, 1, 'shown once');
      assert.ok(!ALARM.test(await bodyText(page)), 'no error on screen');
      await page.screenshot({ path: path.join(SHOTS, 'final-main-slow-phone.png') });
      assert.deepEqual(phone.errors, [], 'no app errors');
    } finally { await phone.browser.close(); }
  });
});
