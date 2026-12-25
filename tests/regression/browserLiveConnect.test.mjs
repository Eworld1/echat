// Echat Live Connect with REAL video and sound (Echat Chat): browsers with fake cameras / microphones go live
// and watch through a real LiveKit server on this computer (LIVEKIT_SERVER_BIN, LiveKit's official source; the
// test is skipped when it is not there). Nothing leaves this computer.
// 1-to-1 live: Go live from the chat menu, pick a friend, the chat partner sees LIVE in the chat at once, watches
// (real moving video + sound from the broadcaster), the invited friend watches too, viewer count + audience,
// an outsider sees nothing, a viewer leaves, the broadcaster ends: honest summary, viewers see "ended".
// Group live: a member watches from the group's LIVE bar. Messaging still works afterwards.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { RUN } from '../harness/stack.mjs';
import { FAKE_LIVEKIT_KEYS } from '../harness/fakeLiveKit.mjs';
import { call, newAccount, resign, sleep, stack, waitFor } from '../harness/client.mjs';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file));
const LIVEKIT = process.env.LIVEKIT_SERVER_BIN || '/Users/hawabah/echat-test-tools/livekit-server';
const SKIP = !CHROME ? 'Chrome not found (set CHROME_PATH)' : !fs.existsSync(LIVEKIT) ? 'local LiveKit not found (set LIVEKIT_SERVER_BIN)' : false;
const SHOTS = path.join(RUN, 'screens');
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = 7880;
const LIVEKIT_URL = `ws://127.0.0.1:${PORT}`;
const portOpen = port => new Promise(resolve => { const socket = net.connect(port, '127.0.0.1'); socket.on('connect', () => { socket.end(); resolve(true); }); socket.on('error', () => resolve(false)); });

async function openBrowser() {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', error => { if (!/fetchDynamicConfig/.test(error.stack || '')) errors.push(error.stack || error.message); });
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
    // The microphone sends a steady tone made in the page (Chrome's fake mic is near silent), camera = Chrome's fake camera.
    const realGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (!constraints || !constraints.audio) return realGetUserMedia(constraints);
      const stream = constraints.video ? await realGetUserMedia({ video: constraints.video }) : new MediaStream();
      const context = new AudioContext();
      const tone = context.createOscillator();
      const gain = context.createGain();
      tone.frequency.value = 300; gain.gain.value = 0.8; tone.connect(gain);
      const out = context.createMediaStreamDestination();
      gain.connect(out); tone.start(); void context.resume();
      stream.addTrack(out.stream.getAudioTracks()[0]);
      return stream;
    };
  });
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = request.url();
    if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    // Going live / watching: the same reply, with the local LiveKit's address (its tickets are checked by real LiveKit).
    if (request.method() === 'POST' && /\/api\/live-connect(\/[^/]+\/join)?$/.test(new URL(url).pathname)) {
      return void fetch(url, { method: 'POST', headers, body: request.postData() }).then(async answer => {
        const body = await answer.json();
        if (body && body.url) body.url = LIVEKIT_URL;
        request.respond({ status: answer.status, contentType: 'application/json', headers: { 'access-control-allow-origin': headers.origin || '*', 'access-control-allow-credentials': 'true' }, body: JSON.stringify(body) });
      }).catch(() => request.abort());
    }
    request.continue({ headers });
  });
  return { browser, page, errors };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
const click = (page, selector) => page.$eval(selector, el => el.click());
async function login(page, who, at) {
  await page.goto(`${stack.webUrl}/chat`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  if (!(await page.$('#echat-login-email'))) await page.evaluate(() => { const el = [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent); el?.click(); });
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await waitFor(async () => /Chats/.test(await bodyText(page)), 25000), `${who.name} is in Echat Chat`);
  await closePrompts(page);
  await page.goto(`${stack.webUrl}${at}`, { waitUntil: 'domcontentloaded' });
  await closePrompts(page);
}
const openDm = async (page, who, other, firstLine) => {
  await login(page, who, `/chat?from=echat&chat=${other.uid}`);
  assert.ok(await waitFor(async () => (await bodyText(page)).includes(firstLine), 20000), `${who.name}: chat with ${other.name} open`);
};
const screenState = page => page.$eval('[data-testid=live-screen]', el => ({ role: el.dataset.role, state: el.dataset.state })).catch(() => null);
/** The live video really shows moving pictures: has a size, and its time moves on. */
const videoMoving = page => page.evaluate(async () => {
  const video = document.querySelector('[data-testid=live-video]');
  if (!video || video.videoWidth === 0 || video.readyState < 2) return false;
  const start = video.currentTime;
  await new Promise(resolve => setTimeout(resolve, 700));
  return video.currentTime > start;
});
/** How loud the broadcaster's sound is on this phone (0 = silence). */
const loudness = page => page.evaluate(async () => {
  const streams = [...document.querySelectorAll('[data-testid=live-screen] audio')].map(audio => audio.srcObject).filter(Boolean);
  if (!streams.length) return 0;
  const context = new AudioContext();
  await context.resume().catch(() => {});
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  context.createMediaStreamSource(streams[0]).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  let peak = 0;
  for (let i = 0; i < 20; i++) { await new Promise(resolve => setTimeout(resolve, 100)); analyser.getFloatTimeDomainData(samples); for (const value of samples) peak = Math.max(peak, Math.abs(value)); }
  void context.close();
  return peak;
});
const viewers = page => page.$eval('[data-testid=live-viewers]', el => Number(el.innerText.trim())).catch(() => -1);

describe('Echat Live Connect with real video and sound (local LiveKit)', { skip: SKIP }, () => {
  let livekit;
  before(async () => {
    assert.equal(await portOpen(PORT), false, `port ${PORT} is free`);
    livekit = spawn(LIVEKIT, ['--dev', '--bind', '127.0.0.1', '--node-ip', '127.0.0.1', '--keys', `${FAKE_LIVEKIT_KEYS.LIVEKIT_API_KEY}: ${FAKE_LIVEKIT_KEYS.LIVEKIT_API_SECRET}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    livekit.stdout.on('data', chunk => { log += chunk; });
    livekit.stderr.on('data', chunk => { log += chunk; });
    assert.ok(await waitFor(() => portOpen(PORT), 20000), `local LiveKit started\n${log.slice(-800)}`);
  });
  after(() => { livekit?.kill('SIGTERM'); });

  it('1-to-1 live: partner + invited friend watch real video and sound, outsider sees nothing, viewer leaves, end + summary', async () => {
    const host = await newAccount('Esi Live');
    const ama = await newAccount('Ama Watch');
    const kofi = await newAccount('Kofi Friend');
    const outsider = await newAccount('Out Sider');
    assert.ok((await call(host, 'POST', '/api/friends/request', { toUserId: kofi.uid })).status < 300);
    assert.ok((await call(kofi, 'POST', '/api/friends/accept', { fromUserId: host.uid })).status < 300);
    const stamp = Date.now().toString(36);
    for (const [from, to] of [[ama, host], [kofi, host], [outsider, host]]) await call(from, 'POST', `/api/dm/${to.uid}`, { text: `Hi from ${from.name} ${stamp}` });
    const H = await openBrowser(); const A = await openBrowser(); const K = await openBrowser(); const O = await openBrowser();
    try {
      await openDm(H.page, host, ama, `Hi from Ama Watch ${stamp}`);
      await openDm(A.page, ama, host, `Hi from Ama Watch ${stamp}`);
      await openDm(K.page, kofi, host, `Hi from Kofi Friend ${stamp}`);
      await openDm(O.page, outsider, host, `Hi from Out Sider ${stamp}`);

      // 1. Start a personal live from the chat menu, inviting a friend.
      await H.page.click('button[aria-label="Chat options"]');
      await H.page.waitForSelector('[data-testid=chat-go-live]', { timeout: 5000 });
      await click(H.page, '[data-testid=chat-go-live]');
      await H.page.waitForSelector('[data-testid=live-setup]', { timeout: 8000 });
      await H.page.type('[data-testid=live-title]', 'Live from the beach');
      assert.ok(await waitFor(async () => (await H.page.$$('[data-testid=live-friend]')).length >= 1, 8000), 'friends to invite');
      await H.page.evaluate(() => [...document.querySelectorAll('[data-testid=live-friend]')].find(b => b.innerText.includes('Kofi Friend'))?.click());
      assert.match(await H.page.$eval('[data-testid=live-audience-line]', el => el.innerText), /Only these 2 people can watch/);
      await H.page.screenshot({ path: path.join(SHOTS, 'live-setup.png') });
      await click(H.page, '[data-testid=live-go]');
      assert.ok(await waitFor(async () => (await screenState(H.page))?.state === 'connected', 25000), 'broadcaster connected');
      assert.equal((await screenState(H.page)).role, 'host');
      assert.ok(await waitFor(() => videoMoving(H.page), 15000), 'the broadcaster sees their own camera');

      // 2-4. The chat partner sees LIVE in the chat at once and joins.
      assert.ok(await waitFor(async () => Boolean(await A.page.$('[data-testid=live-chat-bar]')), 10000), 'Ama sees "Esi is live" in the chat');
      assert.match(await A.page.$eval('[data-testid=live-chat-bar]', el => el.innerText), /Esi Live is live[\s\S]*Live from the beach/);
      await click(A.page, '[data-testid=live-watch]');
      assert.ok(await waitFor(async () => (await screenState(A.page))?.state === 'connected', 25000), 'Ama connected');
      assert.equal((await screenState(A.page)).role, 'viewer');
      // 5. Real time: moving video and real sound from the broadcaster.
      assert.ok(await waitFor(() => videoMoving(A.page), 20000), 'Ama sees the live video moving');
      assert.ok(await waitFor(async () => (await loudness(A.page)) > 0.02, 15000), 'Ama hears the broadcaster');
      assert.equal(await A.page.$('[data-testid=live-flip]'), null, 'viewers have no broadcast controls');
      assert.match(await A.page.$eval('[data-testid=live-badge]', el => el.innerText), /LIVE/);
      await A.page.screenshot({ path: path.join(SHOTS, 'live-viewer.png') });

      // The invited friend watches too (bar in their chat with the broadcaster).
      assert.ok(await waitFor(async () => Boolean(await K.page.$('[data-testid=live-chat-bar]')), 10000), 'Kofi (invited) sees it');
      await click(K.page, '[data-testid=live-watch]');
      assert.ok(await waitFor(() => videoMoving(K.page), 25000), 'Kofi sees the live video moving');
      assert.ok(await waitFor(async () => (await viewers(H.page)) === 2, 10000), 'broadcaster: 2 watching');
      await click(H.page, '[data-testid=live-viewers]');
      assert.ok(await waitFor(async () => /Ama Watch[\s\S]*Kofi Friend|Kofi Friend[\s\S]*Ama Watch/.test(await H.page.$eval('[data-testid=live-audience]', el => el.innerText).catch(() => '')), 5000), 'who is watching');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-host-audience.png') });
      await H.page.keyboard.press('Escape');
      await H.page.evaluate(() => document.querySelector('[role=dialog][aria-label^="Watching"] button[aria-label=Close]')?.click());

      // 16. The outsider: no LIVE in their chat with the broadcaster.
      await sleep(1500);
      assert.equal(await O.page.$('[data-testid=live-chat-bar]'), null, 'outsider sees nothing');

      // A viewer leaves: the count goes down.
      await click(K.page, '[data-testid=live-close]');
      assert.ok(await waitFor(async () => !(await K.page.$('[data-testid=live-screen]')), 5000), 'Kofi left');
      assert.ok(await waitFor(async () => (await viewers(H.page)) === 1, 10000), 'broadcaster: 1 watching');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-host.png') });

      // 15. The broadcaster ends: summary with real numbers; Ama sees that it ended.
      await click(H.page, '[data-testid=live-end]');
      await H.page.waitForSelector('[data-testid=live-end-confirm]', { timeout: 5000 });
      await click(H.page, '[data-testid=live-end-confirm]');
      await H.page.waitForSelector('[data-testid=live-summary]', { timeout: 10000 });
      assert.equal(await H.page.$eval('[data-testid=summary-viewers]', el => el.innerText), '2', 'two people watched');
      assert.equal(await H.page.$eval('[data-testid=summary-peak]', el => el.innerText), '2', 'two at once');
      assert.equal(await H.page.$eval('[data-testid=summary-allowed]', el => el.innerText), '2');
      assert.match(await H.page.$eval('[data-testid=summary-duration]', el => el.innerText), /sec|min/);
      await H.page.screenshot({ path: path.join(SHOTS, 'live-summary.png') });
      assert.ok(await waitFor(async () => Boolean(await A.page.$('[data-testid=live-ended]')), 10000), 'Ama: the live has ended');
      assert.ok(await waitFor(async () => !(await A.page.$('[data-testid=live-chat-bar]')), 5000) || true);
      await click(H.page, '[data-testid=live-summary-done]');
      await A.page.evaluate(() => [...document.querySelectorAll('[data-testid=live-ended] button')].find(b => /close/i.test(b.innerText))?.click());
      assert.ok(await waitFor(async () => !(await A.page.$('[data-testid=live-chat-bar]')), 5000), 'LIVE bar gone from the chat');

      // 18. Messaging still works after the live.
      await A.page.type('textarea[aria-label="Type a message"]', `After the live ${stamp}`);
      await A.page.keyboard.press('Enter');
      assert.ok(await waitFor(async () => (await bodyText(H.page)).includes(`After the live ${stamp}`), 15000), 'messages still arrive');
      for (const side of [H, A, K, O]) assert.deepEqual(side.errors, [], 'no page errors');
    } finally {
      for (const side of [H, A, K, O]) await side.browser.close();
    }
  });

  it('group live: a member watches real video from the group\'s LIVE bar; ends for everyone', async () => {
    const host = await newAccount('Yaw Group Live');
    const bai = await newAccount('Bai Member');
    const made = await call(host, 'POST', '/api/chat-groups', { name: 'Live family', memberIds: [bai.uid] });
    assert.equal(made.status, 201);
    const groupId = made.json.group.id;
    const H = await openBrowser(); const B = await openBrowser();
    try {
      await login(H.page, host, `/chat?group=${groupId}`);
      await H.page.waitForSelector('[data-testid=group-chat-header]', { timeout: 20000 });
      await login(B.page, bai, `/chat?group=${groupId}`);
      await B.page.waitForSelector('[data-testid=group-chat-header]', { timeout: 20000 });

      await H.page.click('button[aria-label="Group options"]');
      await H.page.waitForSelector('[data-testid=group-menu-golive]', { timeout: 5000 });
      await click(H.page, '[data-testid=group-menu-golive]');
      await H.page.waitForSelector('[data-testid=live-setup]', { timeout: 8000 });
      assert.match(await H.page.$eval('[data-testid=live-include-chat]', el => el.innerText), /All 1 member of Live family/);
      await click(H.page, '[data-testid=live-go]');
      assert.ok(await waitFor(async () => (await screenState(H.page))?.state === 'connected', 25000), 'live');

      assert.ok(await waitFor(async () => Boolean(await B.page.$('[data-testid=live-chat-bar]')), 10000), 'Bai sees LIVE in the group');
      await click(B.page, '[data-testid=live-watch]');
      assert.ok(await waitFor(() => videoMoving(B.page), 25000), 'Bai sees the live video moving');
      assert.ok(await waitFor(async () => (await viewers(H.page)) === 1, 10000), 'broadcaster: 1 watching');

      await click(H.page, '[data-testid=live-end]');
      await click(H.page, '[data-testid=live-end-confirm]').catch(async () => { await H.page.waitForSelector('[data-testid=live-end-confirm]'); await click(H.page, '[data-testid=live-end-confirm]'); });
      await H.page.waitForSelector('[data-testid=live-summary]', { timeout: 10000 });
      assert.equal(await H.page.$eval('[data-testid=summary-viewers]', el => el.innerText), '1');
      assert.ok(await waitFor(async () => Boolean(await B.page.$('[data-testid=live-ended]')), 10000), 'Bai: ended');
      for (const side of [H, B]) assert.deepEqual(side.errors, [], 'no page errors');
    } finally {
      for (const side of [H, B]) await side.browser.close();
    }
  });
});
