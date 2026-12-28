// Echat Chat > Chats ⋮ > Go live with REAL video and sound through a LiveKit server on this computer (skipped when
// LIVEKIT_SERVER_BIN is not there). Nothing leaves this computer.
// The menu keeps every item and gains Go live; the preview (camera on screen, front / back, microphone, camera),
// Private stays a preview (nothing sent); Friends: a friend is told and watches moving video, the broadcaster sees
// them join and leave and the count, comments both ways, a stranger opening the link gets nothing; End: summary.
// Link access: someone who is not a friend opens the link and watches; the end reaches them.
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
  const errors = []; const logs = []; const starts = [];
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
    if (request.method() === 'POST' && pathname === '/api/live-connect') starts.push(request.postData() || '');
    // Going live / watching: the same reply, with the local LiveKit's address (its tickets are checked by real LiveKit).
    if (request.method() === 'POST' && /\/api\/live-connect(\/[^/]+\/join)?$/.test(pathname)) {
      return void fetch(url, { method: 'POST', headers, body: request.postData() }).then(async answer => {
        const body = await answer.json();
        if (body && body.url) body.url = LIVEKIT_URL;
        request.respond({ status: answer.status, contentType: 'application/json', headers: { 'access-control-allow-origin': headers.origin || '*', 'access-control-allow-credentials': 'true' }, body: JSON.stringify(body) });
      }).catch(() => request.abort());
    }
    request.continue({ headers });
  });
  return { browser, page, errors, logs, starts };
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
const videoMoving = (page, selector = '[data-testid=live-video]') => page.evaluate(async sel => {
  const video = document.querySelector(sel);
  if (!video || video.videoWidth === 0 || video.readyState < 2) return false;
  const start = video.currentTime;
  await new Promise(resolve => setTimeout(resolve, 700));
  return video.currentTime > start;
}, selector);
const viewers = page => page.$eval('[data-testid=live-viewers]', el => Number(el.innerText.trim())).catch(() => -1);
const toast = page => page.$eval('[data-testid=live-toast]', el => el.innerText).catch(() => '');
const myLiveId = async host => (await call(host, 'GET', '/api/live-connect')).json.lives.find(item => item.host.id === host.uid)?.id;
async function openMenuGoLive(page) {
  await click(page, '[data-testid=header-more]');
  await page.waitForSelector('[data-testid=menu-go-live]', { timeout: 5000 });
  await click(page, '[data-testid=menu-go-live]');
  assert.ok(await waitFor(async () => (await page.$eval('[data-testid=menu-live-preview]', el => el.dataset.ready).catch(() => '')) === 'true', 15000), 'the preview shows the camera');
}
async function endLive(page) {
  await click(page, '[data-testid=live-end]');
  await page.waitForSelector('[data-testid=live-end-confirm]', { timeout: 5000 });
  await click(page, '[data-testid=live-end-confirm]');
  assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=live-summary]')), 15000), 'summary');
}

describe('Echat Chat: Go live from the Chats menu (real video, local LiveKit)', { skip: SKIP }, () => {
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

  it('menu + preview + Private; Friends: watched with joins / leaves / comments, a stranger with the link gets nothing; Link access: a non-friend watches from the link', async () => {
    const host = await newAccount('Menu UI Host');
    const ama = await newAccount('Menu UI Ama');
    const ben = await newAccount('Menu UI Ben'); // not a friend
    assert.ok((await call(host, 'POST', '/api/friends/request', { toUserId: ama.uid })).status < 300);
    assert.ok((await call(ama, 'POST', '/api/friends/accept', { fromUserId: host.uid })).status < 300);
    const H = await openBrowser(PHONE); const A = await openBrowser(PHONE); const B = await openBrowser(DESKTOP);
    const sides = [H, A, B];
    try {
      await login(H.page, host); await login(A.page, ama); await login(B.page, ben);

      // The ⋮ menu: every item still there, and Go live (next to Broadcast lists).
      await click(H.page, '[data-testid=header-more]');
      await H.page.waitForSelector('[data-testid=chats-menu]', { timeout: 5000 });
      const menu = await H.page.$eval('[role=menu], [data-testid=chats-menu]', el => el.closest('[role=menu]')?.innerText || el.innerText);
      for (const item of ['New group', 'Broadcast lists', 'Go live', 'Linked devices', 'Starred', 'Read all', 'Events', 'Settings', 'Open Echat', 'Log out']) assert.ok(menu.includes(item), `menu has ${item}`);
      assert.ok(menu.indexOf('Go live') > menu.indexOf('Broadcast lists') && menu.indexOf('Go live') < menu.indexOf('Linked devices'), 'beside Broadcast lists');
      await click(H.page, '[data-testid=header-more]');

      // The preview: camera on screen; front / back; microphone and camera buttons; Private sends nothing.
      await openMenuGoLive(H.page);
      assert.ok(await waitFor(() => H.page.$eval('[data-testid=menu-live-preview]', el => el.videoWidth > 0), 10000), 'camera picture');
      await click(H.page, '[data-testid=menu-live-flip]');
      assert.ok(await waitFor(async () => (await H.page.$eval('[data-testid=menu-live-preview]', el => el.dataset.ready)) === 'true', 10000), 'the other camera (or the same, on a computer)');
      await click(H.page, '[data-testid=menu-live-mic]');
      assert.equal(await H.page.$eval('[data-testid=menu-live-mic]', el => el.getAttribute('aria-pressed')), 'true', 'microphone off');
      assert.equal(await H.page.$eval('[data-testid=menu-live-preview]', el => el.srcObject.getAudioTracks().every(track => !track.enabled)), true, 'and really off');
      await click(H.page, '[data-testid=menu-live-mic]');
      await click(H.page, '[data-testid=menu-live-audience-private]');
      assert.match(await H.page.$eval('[data-testid=menu-live-note]', el => el.innerText), /preview only/i);
      assert.equal(await H.page.$eval('[data-testid=menu-live-go]', el => el.disabled), true, 'Private never goes live');
      await H.page.screenshot({ path: path.join(SHOTS, 'menu-live-preview-phone.png') });
      await click(H.page, '[data-testid=menu-live-close]');
      assert.ok(await waitFor(async () => !(await H.page.$('[data-testid=menu-live-setup]')), 5000));
      assert.ok(await H.page.evaluate(() => ![...document.querySelectorAll('video')].some(v => v.srcObject && v.srcObject.getTracks().some(t => t.readyState === 'live'))), 'the camera is let go');
      assert.equal(H.starts.length, 0, 'nothing sent to the server');

      // Friends.
      await openMenuGoLive(H.page);
      await H.page.type('[data-testid=menu-live-title]', 'Menu live for friends');
      await click(H.page, '[data-testid=menu-live-audience-friends]');
      await click(H.page, '[data-testid=menu-live-go]');
      assert.ok(await waitFor(() => videoMoving(H.page), 30000), `the broadcaster's own picture\n${H.logs.slice(-6).join('\n')}`);
      const friendsLive = await myLiveId(host);
      assert.ok(friendsLive, 'live on the server');
      assert.ok(await waitFor(async () => Boolean(await A.page.$('[data-testid=live-alert-watch]')), 15000), 'Ama is told');
      await click(A.page, '[data-testid=live-alert-watch]');
      assert.ok(await waitFor(() => videoMoving(A.page), 30000), `Ama sees moving video\n${A.logs.slice(-6).join('\n')}`);
      assert.ok(await waitFor(async () => /Menu UI Ama joined/.test(await toast(H.page)), 10000), 'the broadcaster sees Ama join');
      assert.ok(await waitFor(async () => (await viewers(H.page)) === 1, 10000), '1 watching');
      await A.page.type('[data-testid=live-comment-input]', 'Hello from Ama 👋');
      await click(A.page, '[data-testid=live-comment-send]');
      assert.ok(await waitFor(async () => (await bodyText(H.page)).includes('Hello from Ama 👋'), 10000), 'the broadcaster gets the comment');
      await H.page.screenshot({ path: path.join(SHOTS, 'menu-live-host-phone.png') });
      // Ben has the link but isn't a friend: nothing to watch.
      await B.page.goto(`${stack.webUrl}/chat/live/${friendsLive}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => /has ended|not available|can't/i.test(await bodyText(B.page)), 20000), 'a stranger with a Friends link gets nothing');
      assert.equal(await B.page.$('[data-testid=live-video]'), null);
      // Ama leaves: the broadcaster sees it.
      await click(A.page, '[data-testid=live-close]');
      assert.ok(await waitFor(async () => /Menu UI Ama left/.test(await toast(H.page)), 10000), 'the broadcaster sees Ama leave');
      assert.ok(await waitFor(async () => (await viewers(H.page)) === 0, 10000));
      await endLive(H.page);
      assert.equal(await H.page.$eval('[data-testid=summary-viewers]', el => el.innerText), '1');
      await click(H.page, '[data-testid=live-summary-done]');

      // Link access + Share live.
      const cora = await newAccount('Menu UI Cora'); // not signed in yet, no account link to the host
      await B.page.goto(`${stack.webUrl}/chat`, { waitUntil: 'domcontentloaded' });
      await openMenuGoLive(H.page);
      await H.page.type('[data-testid=menu-live-title]', 'Open rehearsal');
      await click(H.page, '[data-testid=menu-live-audience-link]');
      await click(H.page, '[data-testid=menu-live-go]');
      assert.ok(await waitFor(() => videoMoving(H.page), 30000));
      const linkLive = await myLiveId(host);
      assert.ok(linkLive && linkLive !== friendsLive, 'a new live, a new id');
      assert.ok(!(await call(ben, 'GET', '/api/live-connect')).json.lives.some(item => item.id === linkLive), 'not advertised to Ben');
      const link = `${stack.webUrl}/chat/live/${linkLive}`;

      // The share sheet: the link, who can open it, Copy, and Send in Echat Chat (to Ama).
      await click(H.page, '[data-testid=live-share]');
      await H.page.waitForSelector('[data-testid=live-share-sheet]', { timeout: 5000 });
      assert.equal(await H.page.$eval('[data-testid=live-share-link]', el => el.value), link);
      assert.match(await H.page.$eval('[data-testid=live-share-who]', el => el.innerText), /Anyone on Echat with this link/);
      await H.page.screenshot({ path: path.join(SHOTS, 'menu-live-share-phone.png') });
      await click(H.page, '[data-testid=live-share-copy]');
      assert.ok(await waitFor(async () => /Link copied|Copy the link/.test(await toast(H.page)), 5000), 'Copy answers');
      await click(H.page, '[data-testid=live-share-chat]');
      assert.ok(await waitFor(() => H.page.evaluate(() => { const row = [...document.querySelectorAll('[data-testid=forward-person]')].find(el => /Menu UI Ama/.test(el.innerText)); row?.click(); return Boolean(row); }), 15000), 'Ama in the list');
      await click(H.page, '[data-testid=forward-send]');
      assert.ok(await waitFor(async () => { const data = (await call(ama, 'GET', `/api/dm/${host.uid}`)).json; return (Array.isArray(data) ? data : data.messages).some(m => m.text.includes(link)); }, 10000), 'the link reached Ama in Echat Chat');
      await waitFor(async () => !(await H.page.$('[data-testid=forward-sheet]')), 5000);

      // Ama taps "Watch live" under the link in her chat.
      await A.page.goto(`${stack.webUrl}/chat?chat=${host.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => Boolean(await A.page.$('[data-testid=live-link-watch]')), 20000), '"Watch live" under the link');
      await A.page.screenshot({ path: path.join(SHOTS, 'menu-live-link-in-chat-phone.png') });
      await A.page.evaluate(() => [...document.querySelectorAll('[data-testid=live-link-watch]')].pop().click());
      assert.ok(await waitFor(() => videoMoving(A.page), 30000), `Ama watches from the chat\n${A.logs.slice(-6).join('\n')}`);

      // Ben (not a friend) opens the link itself and watches.
      await B.page.goto(link, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => videoMoving(B.page), 30000), `Ben watches from the link\n${B.logs.slice(-6).join('\n')}`);
      assert.ok(await waitFor(async () => (await viewers(H.page)) === 2, 10000), '2 watching');
      await B.page.screenshot({ path: path.join(SHOTS, 'menu-live-link-viewer-desktop.png') });

      // Cora, signed out: an ended link says so; the live link shows who is live, then Log in, and the live opens.
      const C = await openBrowser(PHONE);
      sides.push(C);
      await C.page.goto(`${stack.webUrl}/chat/live/${friendsLive}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await C.page.$eval('[data-testid=live-link-landing]', el => el.dataset.state).catch(() => '')) === 'gone', 20000), 'ended: not available');
      await C.page.goto(link, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await C.page.$eval('[data-testid=live-link-landing]', el => el.dataset.state).catch(() => '')) === 'live', 20000), 'the landing card');
      assert.equal(await C.page.$eval('[data-testid=live-link-host]', el => el.innerText), 'Menu UI Host is live');
      assert.equal(await C.page.$eval('[data-testid=live-link-title]', el => el.innerText), 'Open rehearsal');
      await C.page.screenshot({ path: path.join(SHOTS, 'menu-live-landing-phone.png') });
      await click(C.page, '[data-testid=live-link-login]');
      await C.page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await C.page.type('#echat-login-email', cora.email);
      await C.page.type('#echat-current-password', cora.password);
      await C.page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(() => videoMoving(C.page), 40000), `after logging in, the live opens by itself\n${C.logs.slice(-6).join('\n')}`);
      assert.ok(await waitFor(async () => (await viewers(H.page)) === 3, 10000), '3 watching');

      await endLive(H.page);
      for (const side of [A, B, C]) assert.ok(await waitFor(async () => Boolean(await side.page.$('[data-testid=live-ended]')), 15000), 'viewers see the live ended');
      for (const side of sides) assert.deepEqual(side.errors, [], 'no page errors');
    } finally {
      for (const side of sides) await side.browser.close();
    }
  });
});
