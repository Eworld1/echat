// Background sending, Stage A (real browser, the real service worker): waiting chat messages are sent by the
// service worker when Chrome says the internet is back (Background Sync), even with Echat Chat closed.
// - Offline, a text and a poll wait in the queue; the app asks Chrome for a background send ("echat-outbox").
// - While Echat Chat is open and visible, the worker sends nothing (the app sends itself).
// - The app is closed (its tab leaves Echat): the worker sends both once, in order; the phone's queue is empty.
// - A voice note over 5 MB is left for the app (too big for the worker), and the ones behind it wait too.
// Every outside address is blocked for the whole browser (the service worker included): nothing leaves this computer.
// - The server's off switch (/api/client-config) says on by default.
// Chrome's own "sync" event is fired by the test (DevTools), as Chrome does when the connection comes back.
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

const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
const queueOnPhone = page => page.evaluate(() => new Promise(resolve => { const r = indexedDB.open('echat-offline'); r.onsuccess = () => { const q = r.result.transaction('outbox').objectStore('outbox').getAll(); q.onsuccess = () => { resolve(q.result.map(item => ({ id: item.id, text: (item.text || '').slice(0, 30), card: item.card ? Object.keys(item.card)[0] : '', state: item.state }))); r.result.close(); }; }; r.onerror = () => resolve([]); }));

/** The test server only trusts tokens signed with the test key: re-sign the short-lived token the app left for the worker. */
async function resignSavedLogin(page) {
  const meta = await page.evaluate(() => new Promise(resolve => { const r = indexedDB.open('echat-bg'); r.onsuccess = () => { if (!r.result.objectStoreNames.contains('meta')) { resolve(null); return; } const q = r.result.transaction('meta').objectStore('meta').get('send'); q.onsuccess = () => { resolve(q.result || null); r.result.close(); }; }; r.onerror = () => resolve(null); }));
  assert.ok(meta?.token && meta.tokenExpires > Date.now(), 'the app left a short-lived sign-in token for the worker');
  assert.ok(!('refreshToken' in meta) && !('password' in meta), 'never a long-lived key or a password');
  assert.ok(meta.tokenExpires - Date.now() <= 61 * 60_000, 'it expires within the hour');
  const token = resign(meta.token);
  await page.evaluate(access => new Promise(resolve => { const r = indexedDB.open('echat-bg'); r.onsuccess = () => { const store = r.result.transaction('meta', 'readwrite').objectStore('meta'); const q = store.get('send'); q.onsuccess = () => { store.put({ ...q.result, token: access }).onsuccess = () => { r.result.close(); resolve(); }; }; }; }), token);
}

describe('Background sending, Stage A (real browser, service worker)', { skip: (!CHROME && 'Chrome not found (set CHROME_PATH)') || (!stack.webUrl && 'needs --web') }, () => {
  it('waiting messages are sent by the service worker only when Echat Chat is closed: once each, in order; uploads wait for the app', async () => {
    const config = await fetch(`${stack.apiUrl}/api/client-config`).then(res => res.json());
    assert.equal(config.backgroundSend, true, 'the off switch is on by default');
    const ama = await newAccount('Ama Background');
    const kofi = await newAccount('Kofi Background');
    const binta = await newAccount('Binta Background');
    const stamp = Date.now().toString(36);
    await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: `Background test ${stamp}` });
    await call(binta, 'POST', `/api/dm/${ama.uid}`, { text: `Binta here ${stamp}` });
    const thread = async who => { const data = (await call(who, 'GET', `/api/dm/${ama.uid}`)).json; return Array.isArray(data) ? data : data.messages; };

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
        if (location.protocol === 'about:') return; // the blank page used to "close" Echat Chat has no storage
        localStorage.setItem('echat_permissions_intro', 'done');
        localStorage.setItem('echat_push_prompt_snooze', String(Date.now() + 86400000));
        localStorage.setItem('echat_install_dismissed_at', String(Date.now()));
        sessionStorage.setItem('echat_messenger_prompt_dismissed', '1');
      });
      await page.setRequestInterception(true);
      page.on('request', request => {
        const url = request.url();
        // The media store (long voice notes are uploaded by the app), answered here.
        if (url.startsWith('https://api.cloudinary.com/')) {
          const cors = { 'access-control-allow-origin': '*' };
          if (request.method() === 'OPTIONS') return request.respond({ status: 204, headers: { ...cors, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' } });
          return request.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ secure_url: `https://res.cloudinary.com/gcsxnba1/video/upload/v1/echat/test/voice-${Date.now()}.webm`, resource_type: 'video' }) });
        }
        if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
        const headers = { ...request.headers() };
        if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
        request.continue({ headers });
      });
      // The service worker's registrations (to fire Chrome's "sync" event like Chrome does when back online).
      const cdp = await page.createCDPSession();
      const registrations = new Map();
      cdp.on('ServiceWorker.workerRegistrationUpdated', event => { for (const r of event.registrations) if (!r.isDeleted) registrations.set(r.scopeURL, r.registrationId); });
      await cdp.send('ServiceWorker.enable');

      await page.goto(`${stack.webUrl}/chat?from=echat&chat=${kofi.uid}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', ama.email);
      await page.type('#echat-current-password', ama.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Background test ${stamp}`), 20000), 'Ama sees the chat');
      await closePrompts(page);
      assert.ok(await waitFor(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), 20000), 'Echat Chat\'s service worker is running');
      const scope = `${new URL(stack.webUrl).origin}/chat`;
      assert.ok(await waitFor(() => [...registrations.keys()].some(key => key.startsWith(scope)), 10000), 'its registration is known');
      const registrationId = [...registrations.entries()].find(([key]) => key.startsWith(scope))[1];
      const fireSync = () => cdp.send('ServiceWorker.dispatchSyncEvent', { origin: new URL(stack.webUrl).origin, registrationId, tag: 'echat-outbox', lastChance: false }).catch(() => {});

      // 1) Offline: a text and a poll wait; the app asks Chrome for a background send.
      await page.setOfflineMode(true);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await page.$eval('form textarea', (el, v) => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); }, `Sent in the background ${stamp}`);
      await page.evaluate(() => [...document.querySelectorAll('[aria-label="Send message"]')].find(el => el.offsetParent)?.click());
      await page.evaluate(() => [...document.querySelectorAll('button[aria-label="Attach files"]')].find(el => el.offsetParent)?.click());
      await page.waitForSelector('[data-testid=attach-poll]', { timeout: 5000 });
      await page.evaluate(() => document.querySelector('[data-testid=attach-poll]').click());
      await page.waitForSelector('[data-testid=poll-sheet]', { timeout: 10000 });
      await page.type('[data-testid=poll-question-input]', `Background poll ${stamp}?`);
      const inputs = await page.$$('[data-testid=poll-option-input]');
      await inputs[0].type('Yes');
      await inputs[1].type('No');
      await page.evaluate(() => document.querySelector('[data-testid=poll-send]').click());
      assert.ok(await waitFor(async () => (await queueOnPhone(page)).length === 2, 8000), 'both wait on the phone');
      // The app asked Chrome for a background send and left the worker what it needs. (Chrome may fire it at once
      // when it thinks the phone is online; the worker then sees the app open and leaves it to the app.)
      const askedAt = await waitFor(() => page.evaluate(() => new Promise(resolve => { const r = indexedDB.open('echat-bg'); r.onsuccess = () => { if (!r.result.objectStoreNames.contains('meta')) { resolve(0); return; } const q = r.result.transaction('meta').objectStore('meta').get('send'); q.onsuccess = () => { resolve(q.result?.at || 0); r.result.close(); }; }; r.onerror = () => resolve(0); })), 8000);
      assert.ok(askedAt, 'the app asked for a background send');

      // 2) Echat Chat is open and visible: the worker sends nothing (the app sends itself).
      await resignSavedLogin(page);
      await fireSync();
      await sleep(3000);
      assert.equal((await thread(kofi)).filter(m => m.text === `Sent in the background ${stamp}` || m.poll).length, 0, 'nothing sent while the app is visible');

      // A long voice note to Binta (needs an upload: left for the app) and a text behind it.
      await page.evaluate((binta, stampValue) => new Promise(resolve => {
        const r = indexedDB.open('echat-offline');
        r.onsuccess = () => {
          const store = r.result.transaction('outbox', 'readwrite').objectStore('outbox');
          const uid = localStorage.getItem('echat_user_id');
          const base = { uid, partnerId: binta, partnerName: 'Binta', state: 'pending', tries: 0 };
          store.put({ ...base, id: `bglong${stampValue}`, text: `[VOICE]data:audio/webm;base64,${'A'.repeat(7_400_000)}`, createdAt: Date.now() });
          store.put({ ...base, id: `bgafter${stampValue}`, text: `After the voice note ${stampValue}`, createdAt: Date.now() + 1 }).onsuccess = () => { r.result.close(); resolve(); };
        };
      }), binta.uid, stamp);

      // 3) The app is closed (the tab leaves Echat); Chrome says the internet is back: the worker sends.
      await page.setOfflineMode(false);
      await page.goto('about:blank');
      await fireSync();
      assert.ok(await waitFor(async () => (await thread(kofi)).filter(m => m.text === `Sent in the background ${stamp}`).length === 1 && (await thread(kofi)).some(m => m.poll?.question === `Background poll ${stamp}?`), 20000), 'both sent by the service worker');
      await sleep(2000);
      const sent = (await thread(kofi)).filter(m => m.text === `Sent in the background ${stamp}` || m.poll?.question === `Background poll ${stamp}?`).sort((a, b) => a.createdAt - b.createdAt);
      assert.equal(sent.length, 2, 'each exactly once');
      assert.equal(sent[0].text, `Sent in the background ${stamp}`, 'in the order written');
      assert.equal(sent[1].poll?.question, `Background poll ${stamp}?`);
      assert.equal((await thread(binta)).filter(m => /After the voice note|^\[VOICE\]/.test(m.text || '')).length, 0, 'the long voice note (and the text behind it) wait for the app');
      const logged = await waitFor(() => fs.readFileSync(path.join(RUN, 'server.log'), 'utf8').split('\n').find(line => line.startsWith('[diag] ') && line.includes('"bg-send"') && line.includes('"op":"run"')), 8000);
      assert.ok(logged, 'developers see the background send');
      // Counts only: the two sent, the long voice note (and the text behind it) held for the app.
      assert.match(logged, /sent 2/, logged);
      assert.ok(!/Sent in the background|Background poll|VOICE|eyJ/.test(logged), 'no message content or sign-in token in the log');

      // 4) Echat Chat opens again: what was sent is gone from the queue; the app sends the rest itself.
      await page.goto(`${stack.webUrl}/chat?chat=${kofi.uid}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('form textarea', { timeout: 20000 });
      const left = await queueOnPhone(page);
      assert.ok(!left.some(item => item.text.startsWith('Sent in the background') || item.card === 'poll'), 'sent ones left the queue');
      assert.ok(await waitFor(async () => (await thread(binta)).filter(m => m.text === `After the voice note ${stamp}`).length === 1, 30000), 'the app sends the rest when it opens');
      await sleep(1500);
      assert.equal((await thread(kofi)).filter(m => m.text === `Sent in the background ${stamp}`).length, 1, 'still exactly once');
      // The app tells developers what happened in the background meanwhile: asked while offline, the phone woke
      // the sender, and how far it got (times and counts only).
      const report = await waitFor(() => fs.readFileSync(path.join(RUN, 'server.log'), 'utf8').split('\n').find(line => line.startsWith('[diag] ') && line.includes('"bg-send"') && line.includes('"op":"report"')), 30000);
      assert.ok(report, 'the app reports the background runs when it opens');
      assert.match(report, /asked \d+m ago offline: asked; woke [1-9]\d*x: .*done( t\d+)? sent2/, report);
      assert.ok(!/Sent in the background|Background poll|VOICE|eyJ/.test(report), 'no message content or sign-in token in the report');
      assert.deepEqual(errors, [], 'no app errors');
    } finally {
      await browser.close();
    }
  });
});
