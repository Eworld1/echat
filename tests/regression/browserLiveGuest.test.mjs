// Echat Chat: watching a live WITHOUT an account, with REAL video through a LiveKit server on this computer (skipped
// when LIVEKIT_SERVER_BIN is not there). Nothing leaves this computer.
// The broadcaster goes live from Chats ⋮ with Link access and "Let people without Echat watch"; a friend comments;
// someone who never logged in opens the link, taps "Watch without an account" and sees the moving video and the
// comment (read only, "Log in to comment"); the broadcaster sees "Guest joined" and the count; the visitor's internet
// drops and comes back; the broadcaster switches guests off (the visitor is out), on again (back in), and ends.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { RUN } from '../harness/stack.mjs';
import { FAKE_LIVEKIT_KEYS, FORWARD_FILE } from '../harness/fakeLiveKit.mjs';
import { call, newAccount, resign, sleep, stack, waitFor } from '../harness/client.mjs';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file));
const LIVEKIT = process.env.LIVEKIT_SERVER_BIN || '/Users/hawabah/echat-test-tools/livekit-server';
const SKIP = !CHROME ? 'Chrome not found (set CHROME_PATH)' : !fs.existsSync(LIVEKIT) ? 'local LiveKit not found (set LIVEKIT_SERVER_BIN)' : false;
const SHOTS = path.join(RUN, 'screens');
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = 7880;
const LIVEKIT_URL = `ws://127.0.0.1:${PORT}`;
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const DESKTOP = { width: 1366, height: 900 };
const portOpen = port => new Promise(resolve => { const socket = net.connect(port, '127.0.0.1'); socket.on('connect', () => { socket.end(); resolve(true); }); socket.on('error', () => resolve(false)); });

async function openBrowser(viewport = PHONE) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  await page.setViewport(viewport);
  const errors = []; const logs = [];
  page.on('console', message => { if (/warn|error/.test(message.type())) logs.push(`${message.type()}: ${message.text()}`.slice(0, 300)); });
  page.on('pageerror', error => { if (!/fetchDynamicConfig|installations/.test(`${error.message} ${error.stack || ''}`)) errors.push(error.stack || error.message); });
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
  });
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = request.url();
    if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    const pathname = new URL(url).pathname;
    // Going live / watching (also as a visitor): the same reply, with the local LiveKit's address.
    if (request.method() === 'POST' && /\/api\/live-connect(\/[^/]+\/join|\/public\/[^/]+\/watch)?$/.test(pathname)) {
      return void fetch(url, { method: 'POST', headers, body: request.postData() }).then(async answer => {
        const body = await answer.json();
        if (body && body.url) body.url = LIVEKIT_URL;
        request.respond({ status: answer.status, contentType: 'application/json', headers: { 'access-control-allow-origin': headers.origin || '*', 'access-control-allow-credentials': 'true' }, body: JSON.stringify(body) });
      }).catch(() => request.abort());
    }
    request.continue({ headers });
  });
  return { browser, page, errors, logs };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
const click = (page, selector) => page.$eval(selector, el => el.click());
async function login(page, who) {
  await page.goto(`${stack.webUrl}/chat`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  if (!(await page.$('#echat-login-email'))) await page.evaluate(() => { const el = [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent); el?.click(); });
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await waitFor(async () => /Chats/.test(await bodyText(page)), 25000), `${who.name} is in Echat Chat`);
  await closePrompts(page);
}
const videoMoving = (page, selector) => page.evaluate(async sel => {
  const video = document.querySelector(sel);
  if (!video || video.videoWidth === 0 || video.readyState < 2) return false;
  const start = video.currentTime;
  await new Promise(resolve => setTimeout(resolve, 700));
  return video.currentTime > start;
}, selector);
const viewers = page => page.$eval('[data-testid=live-viewers]', el => Number(el.innerText.trim())).catch(() => -1);
const toast = page => page.$eval('[data-testid=live-toast]', el => el.innerText).catch(() => '');
const guestState = page => page.$eval('[data-testid=guest-live], [data-testid=guest-live-ended]', el => el.dataset.state).catch(() => '');

describe('Echat Chat: watching a live without an account (real video, local LiveKit)', { skip: SKIP }, () => {
  let livekit;
  before(async () => {
    assert.equal(await portOpen(PORT), false, `port ${PORT} is free`);
    livekit = spawn(LIVEKIT, ['--dev', '--bind', '127.0.0.1', '--node-ip', '127.0.0.1', '--keys', `${FAKE_LIVEKIT_KEYS.LIVEKIT_API_KEY}: ${FAKE_LIVEKIT_KEYS.LIVEKIT_API_SECRET}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    livekit.stdout.on('data', chunk => { log += chunk; });
    livekit.stderr.on('data', chunk => { log += chunk; });
    assert.ok(await waitFor(() => portOpen(PORT), 20000), `local LiveKit started\n${log.slice(-800)}`);
    fs.writeFileSync(FORWARD_FILE, `http://127.0.0.1:${PORT}`);
  });
  after(() => { fs.rmSync(FORWARD_FILE, { force: true }); livekit?.kill('SIGTERM'); });

  it('guest switch on; a visitor without an account watches, reads comments, survives a network drop; switched off and on; end', async () => {
    const host = await newAccount('Guest UI Host');
    const friend = await newAccount('Guest UI Friend');
    assert.ok((await call(host, 'POST', '/api/friends/request', { toUserId: friend.uid })).status < 300);
    assert.ok((await call(friend, 'POST', '/api/friends/accept', { fromUserId: host.uid })).status < 300);
    const H = await openBrowser(PHONE); const V = await openBrowser(PHONE);
    const sides = [H, V];
    try {
      await login(H.page, host);
      // Go live: Link access + "Let people without Echat watch".
      await click(H.page, '[data-testid=header-more]');
      await H.page.waitForSelector('[data-testid=menu-go-live]', { timeout: 5000 });
      await click(H.page, '[data-testid=menu-go-live]');
      assert.ok(await waitFor(async () => (await H.page.$eval('[data-testid=menu-live-preview]', el => el.dataset.ready).catch(() => '')) === 'true', 15000), 'preview');
      await H.page.type('[data-testid=menu-live-title]', 'Open evening');
      assert.equal(await H.page.$('[data-testid=live-guests-switch]'), null, 'no guest switch for Friends');
      await click(H.page, '[data-testid=menu-live-audience-link]');
      assert.equal(await H.page.$eval('[data-testid=live-guests-switch]', el => el.getAttribute('aria-checked')), 'false', 'off by default');
      await click(H.page, '[data-testid=live-guests-switch]');
      assert.match(await H.page.$eval('[data-testid=menu-live-note]', el => el.innerText), /even without Echat/);
      await H.page.screenshot({ path: path.join(SHOTS, 'guest-live-setup-phone.png') });
      await click(H.page, '[data-testid=menu-live-go]');
      assert.ok(await waitFor(() => videoMoving(H.page, '[data-testid=live-video]'), 30000), 'live');
      const liveId = (await call(host, 'GET', '/api/live-connect')).json.lives.find(item => item.host.id === host.uid)?.id;
      assert.ok(liveId);
      assert.equal((await call(friend, 'POST', `/api/live-connect/${liveId}/comments`, { clientId: 'guest-ui-c1', text: 'Welcome everyone 👋' })).status < 300, true);

      // The visitor: never logged in. The link's page, then Watch without an account.
      const link = `${stack.webUrl}/chat/live/${liveId}`;
      await V.page.goto(link, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => Boolean(await V.page.$('[data-testid=live-link-guest]')), 20000), '"Watch without an account"');
      await click(V.page, '[data-testid=live-link-guest]');
      assert.ok(await waitFor(() => videoMoving(V.page, '[data-testid=guest-live-video]'), 30000), `the visitor sees moving video\n${V.logs.slice(-6).join('\n')}`);
      assert.equal(await V.page.$eval('[data-testid=guest-live-host]', el => el.innerText), 'Guest UI Host');
      assert.ok(await waitFor(async () => (await bodyText(V.page)).includes('Welcome everyone 👋'), 10000), 'the comment, read only');
      assert.ok(await V.page.$('[data-testid=guest-live-login]'), '"Log in to comment"');
      assert.equal(await V.page.$('[data-testid=live-comment-input]'), null, 'no comment box');
      await V.page.screenshot({ path: path.join(SHOTS, 'guest-live-viewer-phone.png') });
      assert.ok(await waitFor(async () => /Guest joined/.test(await toast(H.page)), 10000), 'the broadcaster sees "Guest joined"');
      assert.ok(await waitFor(async () => (await viewers(H.page)) === 1, 10000), '1 watching');
      await call(friend, 'POST', `/api/live-connect/${liveId}/comments`, { clientId: 'guest-ui-c2', text: 'Second comment' });
      assert.ok(await waitFor(async () => (await bodyText(V.page)).includes('Second comment'), 12000), 'new comments arrive');

      // The visitor's internet drops and comes back: told, then the video carries on.
      await V.page.setOfflineMode(true);
      assert.ok(await waitFor(async () => /No internet/.test(await bodyText(V.page)), 8000), '"No internet"');
      await sleep(3000);
      await V.page.setOfflineMode(false);
      assert.ok(await waitFor(async () => !/No internet/.test(await bodyText(V.page)), 8000));
      assert.ok(await waitFor(() => videoMoving(V.page, '[data-testid=guest-live-video]'), 30000), 'video again after the drop');

      // Switched off from the share sheet: the visitor is out. On again: back in from the link.
      await click(H.page, '[data-testid=live-share]');
      await H.page.waitForSelector('[data-testid=live-guests-switch]', { timeout: 5000 });
      assert.equal(await H.page.$eval('[data-testid=live-guests-switch]', el => el.getAttribute('aria-checked')), 'true');
      await click(H.page, '[data-testid=live-guests-switch]');
      assert.ok(await waitFor(async () => (await guestState(V.page)) === 'removed', 15000), 'the visitor is out');
      assert.ok(await waitFor(async () => (await H.page.$eval('[data-testid=live-guests-switch]', el => el.getAttribute('aria-checked')).catch(() => '')) === 'false', 8000));
      await click(H.page, '[data-testid=live-guests-switch]');
      assert.ok(await waitFor(async () => (await H.page.$eval('[data-testid=live-guests-switch]', el => el.getAttribute('aria-checked')).catch(() => '')) === 'true', 8000));
      await H.page.keyboard.press('Escape').catch(() => {});
      await H.page.evaluate(() => document.querySelector('[role=dialog][aria-label="Share live"] button[aria-label="Close"]')?.click());
      await V.page.goto(link, { waitUntil: 'domcontentloaded' });
      await V.page.waitForSelector('[data-testid=live-link-guest]', { timeout: 20000 });
      await click(V.page, '[data-testid=live-link-guest]');
      assert.ok(await waitFor(() => videoMoving(V.page, '[data-testid=guest-live-video]'), 30000), 'back in');

      // The end: the visitor sees it ended; the summary counts the visits.
      await click(H.page, '[data-testid=live-end]');
      await H.page.waitForSelector('[data-testid=live-end-confirm]', { timeout: 5000 });
      await click(H.page, '[data-testid=live-end-confirm]');
      assert.ok(await waitFor(async () => Boolean(await H.page.$('[data-testid=live-summary]')), 20000), 'summary');
      assert.equal(await H.page.$eval('[data-testid=summary-guest-viewers]', el => el.innerText), '2', 'watched without an account: 2 visits');
      assert.ok(await waitFor(async () => (await guestState(V.page)) === 'ended', 15000), 'the visitor sees the live ended');
      for (const side of sides) assert.deepEqual(side.errors, [], 'no page errors');
    } finally {
      for (const side of sides) await side.browser.close();
    }
  });
});
