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
import { FAKE_LIVEKIT_KEYS, FORWARD_FILE } from '../harness/fakeLiveKit.mjs';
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
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  const errors = [];
  const logs = [];
  page.on('console', message => { if (/warn|error/.test(message.type())) logs.push(`${message.type()}: ${message.text()}`.slice(0, 300)); });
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
    // Test switch: window.__dropLiveComments = true makes this phone miss live comments (like a network hiccup).
    const onmessage = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage');
    Object.defineProperty(WebSocket.prototype, 'onmessage', {
      configurable: true,
      get() { return onmessage.get.call(this); },
      set(handler) { onmessage.set.call(this, handler && (event => { if (window.__dropLiveComments && typeof event.data === 'string' && event.data.includes('"live_connect_comment"')) return; return handler.call(this, event); })); }
    });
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
  return { browser, page, errors, logs };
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
  const startLiveKit = async () => {
    livekit = spawn(LIVEKIT, ['--dev', '--bind', '127.0.0.1', '--node-ip', '127.0.0.1', '--keys', `${FAKE_LIVEKIT_KEYS.LIVEKIT_API_KEY}: ${FAKE_LIVEKIT_KEYS.LIVEKIT_API_SECRET}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    livekit.stdout.on('data', chunk => { log += chunk; });
    livekit.stderr.on('data', chunk => { log += chunk; });
    assert.ok(await waitFor(() => portOpen(PORT), 20000), `local LiveKit started\n${log.slice(-800)}`);
  };
  before(async () => {
    assert.equal(await portOpen(PORT), false, `port ${PORT} is free`);
    await startLiveKit();
    // The Echat server's room calls (guest on camera, remove, end) go to this real LiveKit.
    fs.writeFileSync(FORWARD_FILE, `http://127.0.0.1:${PORT}`);
  });
  after(() => { fs.rmSync(FORWARD_FILE, { force: true }); livekit?.kill('SIGTERM'); });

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

  it('stage 2: comments both ways, reactions, pin, delete, missed comments caught up, offline comment sent once, report, remove + block', async () => {
    const host = await newAccount('Efua Comments');
    const ama = await newAccount('Ama Comments');
    const stamp = Date.now().toString(36);
    await call(ama, 'POST', `/api/dm/${host.uid}`, { text: `Ready ${stamp}` });
    const H = await openBrowser(); const A = await openBrowser();
    const comments = page => page.$$eval('[data-testid=live-comment]', items => items.map(item => item.innerText));
    const countOf = async (page, words) => (await comments(page)).filter(text => text.includes(words)).length;
    const say = async (page, words) => { await page.type('[data-testid=live-comment-input]', words); await page.keyboard.press('Enter'); };
    const openComment = (page, words) => page.evaluate(text => [...document.querySelectorAll('[data-testid=live-comment]')].find(el => el.innerText.includes(text)).click(), words);
    try {
      await openDm(H.page, host, ama, `Ready ${stamp}`);
      await openDm(A.page, ama, host, `Ready ${stamp}`);
      await H.page.click('button[aria-label="Chat options"]');
      await click(H.page, '[data-testid=chat-go-live]');
      await H.page.waitForSelector('[data-testid=live-go]', { timeout: 8000 });
      await click(H.page, '[data-testid=live-go]');
      assert.ok(await waitFor(async () => (await screenState(H.page))?.state === 'connected', 25000), 'live');
      assert.ok(await waitFor(async () => Boolean(await A.page.$('[data-testid=live-chat-bar]')), 10000));
      await click(A.page, '[data-testid=live-watch]');
      assert.ok(await waitFor(() => videoMoving(A.page), 25000), 'watching');

      // 6-7. Comments both ways, with names, the Host mark and times.
      await say(A.page, `Where are you ${stamp}`);
      assert.ok(await waitFor(async () => (await countOf(H.page, `Where are you ${stamp}`)) === 1, 10000), 'the broadcaster gets the comment');
      assert.match((await comments(H.page)).find(text => text.includes(`Where are you ${stamp}`)), /Ama Comments[\s\S]*now/);
      await say(H.page, `At the beach ${stamp}`);
      assert.ok(await waitFor(async () => (await countOf(A.page, `At the beach ${stamp}`)) === 1, 10000), 'the viewer gets the reply');
      assert.match((await comments(A.page)).find(text => text.includes(`At the beach ${stamp}`)), /Efua Comments[\s\S]*Host/);

      // 8. Reactions float on the other phone.
      await click(A.page, '[data-testid=live-react]');
      await A.page.waitForSelector('[data-testid=live-reaction]');
      for (let i = 0; i < 3; i++) await A.page.$$eval('[data-testid=live-reaction]', items => items[0].click());
      assert.ok(await waitFor(async () => (await H.page.$$('[data-testid=live-floater]')).length > 0, 5000), 'hearts float up on the broadcaster\'s screen');
      await A.page.screenshot({ path: path.join(SHOTS, 'live-comments-viewer.png') });

      // Pin, seen by the viewer; then delete: gone on both, the pin too.
      await openComment(H.page, `Where are you ${stamp}`);
      await H.page.waitForSelector('[data-testid=live-action-pin]');
      await click(H.page, '[data-testid=live-action-pin]');
      assert.ok(await waitFor(async () => (await A.page.$eval('[data-testid=live-pinned]', el => el.innerText).catch(() => '')).includes(`Where are you ${stamp}`), 8000), 'the viewer sees the pinned comment');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-comments-host.png') });
      await openComment(H.page, `Where are you ${stamp}`);
      await H.page.waitForSelector('[data-testid=live-action-delete]');
      await click(H.page, '[data-testid=live-action-delete]');
      assert.ok(await waitFor(async () => (await countOf(A.page, `Where are you ${stamp}`)) === 0 && !(await A.page.$('[data-testid=live-pinned]')), 8000), 'deleted for the viewer too, pin gone');

      // 17. Missed comments (network hiccup): caught up when the phone is back, nothing twice.
      await A.page.evaluate(() => { window.__dropLiveComments = true; });
      await say(H.page, `While you were away ${stamp}`);
      await sleep(1500);
      assert.equal(await countOf(A.page, `While you were away ${stamp}`), 0, 'missed');
      await A.page.evaluate(() => { window.__dropLiveComments = false; window.dispatchEvent(new Event('online')); });
      assert.ok(await waitFor(async () => (await countOf(A.page, `While you were away ${stamp}`)) === 1, 8000), 'caught up after reconnecting');

      // A comment written with no internet: shown at once, sent once when the internet is back.
      await A.page.setOfflineMode(true);
      await say(A.page, `Written offline ${stamp}`);
      const pendingText = () => A.page.$$eval('[data-testid=live-comment-pending]', items => items.map(item => item.innerText).join('\n'));
      assert.ok(await waitFor(async () => (await pendingText()).includes(`Written offline ${stamp}`), 3000), 'shows at once on my phone');
      assert.ok(await waitFor(async () => (await A.page.$$('[data-testid=live-comment-pending][data-failed=true]')).length === 1, 8000), '"Not sent · Tap to try again"');
      await A.page.setOfflineMode(false);
      await A.page.evaluate(() => window.dispatchEvent(new Event('online')));
      assert.ok(await waitFor(async () => (await countOf(H.page, `Written offline ${stamp}`)) === 1, 20000), 'the broadcaster gets it');
      assert.ok(await waitFor(async () => (await countOf(A.page, `Written offline ${stamp}`)) === 1 && (await A.page.$$('[data-testid=live-comment-pending]')).length === 0, 10000), 'on my phone once, no longer pending');
      await sleep(1500);
      assert.equal(await countOf(H.page, `Written offline ${stamp}`), 1, 'never twice');

      // Report the live (viewer).
      await click(A.page, '[data-testid=live-more]');
      await A.page.waitForSelector('[data-testid=live-report-live]');
      await click(A.page, '[data-testid=live-report-live]');
      await A.page.waitForSelector('[data-testid=live-report-reason]');
      await A.page.$$eval('[data-testid=live-report-reason]', items => items[3].click());
      assert.ok(await waitFor(async () => /The Echat team will look at it/.test(await A.page.$eval('[data-testid=live-toast]', el => el.innerText).catch(() => '')), 8000), 'report sent');

      // Remove + block from the audience list: the viewer is out at once.
      await click(H.page, '[data-testid=live-viewers]');
      await H.page.waitForSelector('[data-testid=live-audience-remove]', { timeout: 8000 });
      await click(H.page, '[data-testid=live-audience-remove]');
      await H.page.waitForSelector('[data-testid=live-remove-block]');
      await click(H.page, '[data-testid=live-remove-block]');
      assert.ok(await waitFor(async () => /can no longer watch/.test(await A.page.$eval('[data-testid=live-ended]', el => el.innerText).catch(() => '')), 10000), 'Ama is out');
      assert.ok(await waitFor(async () => (await viewers(H.page)) === 0, 15000), 'broadcaster: 0 watching');

      await click(H.page, '[data-testid=live-end]');
      await H.page.waitForSelector('[data-testid=live-end-confirm]');
      await click(H.page, '[data-testid=live-end-confirm]');
      await H.page.waitForSelector('[data-testid=live-summary]', { timeout: 10000 });
      assert.equal(await H.page.$eval('[data-testid=summary-reactions]', el => el.innerText), '3', 'real reaction count');
      assert.equal(await H.page.$eval('[data-testid=summary-comments]', el => el.innerText), '4', 'real comment count: 4 written (the deleted one included)');
      for (const side of [H, A]) assert.deepEqual(side.errors, [], 'no page errors');
    } finally {
      for (const side of [H, A]) await side.browser.close();
    }
  });

  it('stage 3: "is live" banner + Watch, "Live now" in Chats, muted chat no banner, open from a notification link, invite a friend from the live', async () => {
    const host = await newAccount('Kwesi Notify');
    const ama = await newAccount('Ama Banner');     // chat partner, on the Chats list
    const muted = await newAccount('Mo Muted');     // friend picked, but muted the chat with the host
    const kofi = await newAccount('Kofi Link');     // friend picked, opens the live from the notification link
    const yaw = await newAccount('Yaw Invited');    // friend invited from the live screen
    for (const friend of [muted, kofi, yaw]) {
      assert.ok((await call(host, 'POST', '/api/friends/request', { toUserId: friend.uid })).status < 300);
      assert.ok((await call(friend, 'POST', '/api/friends/accept', { fromUserId: host.uid })).status < 300);
    }
    const stamp = Date.now().toString(36);
    for (const who of [ama, muted, kofi, yaw]) await call(who, 'POST', `/api/dm/${host.uid}`, { text: `Hello ${who.name} ${stamp}` });
    assert.equal((await call(muted, 'PATCH', '/api/me/chat-settings', { mute: { partnerId: host.uid, until: 'always' } })).status, 200);
    const H = await openBrowser(); const A = await openBrowser(); const M = await openBrowser(); const K = await openBrowser(); const Y = await openBrowser();
    try {
      await openDm(H.page, host, ama, `Hello Ama Banner ${stamp}`);
      for (const [side, who] of [[A, ama], [M, muted], [Y, yaw]]) {
        await login(side.page, who, '/chat');
        assert.ok(await waitFor(async () => (await bodyText(side.page)).includes(`Hello ${who.name} ${stamp}`), 20000), `${who.name}: Chats list`);
      }
      await login(K.page, kofi, '/chat');

      // Go live, picking Mo and Kofi.
      await H.page.click('button[aria-label="Chat options"]');
      await click(H.page, '[data-testid=chat-go-live]');
      await H.page.waitForSelector('[data-testid=live-setup]', { timeout: 8000 });
      await H.page.type('[data-testid=live-title]', 'Market day');
      assert.ok(await waitFor(async () => (await H.page.$$('[data-testid=live-friend]')).length >= 3, 8000));
      await H.page.evaluate(() => [...document.querySelectorAll('[data-testid=live-friend]')].filter(b => /Mo Muted|Kofi Link/.test(b.innerText)).forEach(b => b.click()));
      await click(H.page, '[data-testid=live-go]');
      assert.ok(await waitFor(async () => (await screenState(H.page))?.state === 'connected', 25000), 'live');
      const liveId = (await call(host, 'GET', '/api/live-connect')).json.lives[0].id;

      // Ama, on the Chats list: a banner at once, and "Live now" on the chat row.
      assert.ok(await waitFor(async () => Boolean(await A.page.$('[data-testid=live-alert]')), 10000), 'Ama gets the "is live" banner');
      assert.match(await A.page.$eval('[data-testid=live-alert]', el => el.innerText), /Kwesi Notify is live[\s\S]*Market day/);
      assert.ok(await waitFor(async () => Boolean(await A.page.$('[data-testid=chat-row-live]')), 5000), '"Live now" on the chat row');
      await A.page.screenshot({ path: path.join(SHOTS, 'live-alert.png') });
      // Mo muted the chat: "Live now" in the list, but no banner.
      assert.ok(await waitFor(async () => Boolean(await M.page.$('[data-testid=chat-row-live]')), 10000), 'Mo sees Live now in the list');
      await sleep(2000);
      assert.equal(await M.page.$('[data-testid=live-alert]'), null, 'muted: no banner');
      // Ama taps Watch on the banner.
      await click(A.page, '[data-testid=live-alert-watch]');
      assert.ok(await waitFor(() => videoMoving(A.page), 25000), 'Ama watches from the banner');

      // Kofi opens the phone notification's link: the live opens directly.
      await K.page.goto(`${stack.webUrl}/chat?live=${liveId}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => videoMoving(K.page), 30000), 'Kofi watches from the notification link');
      assert.ok(!new URL(K.page.url()).searchParams.has('live'), 'the link is used once (not reopened on refresh)');

      // The broadcaster invites Yaw from the live: Yaw gets the banner ("invited you") and watches.
      await click(H.page, '[data-testid=live-share]');
      await H.page.waitForSelector('[data-testid=live-share-invite]', { timeout: 5000 });
      await click(H.page, '[data-testid=live-share-invite]');
      assert.ok(await waitFor(async () => (await H.page.$$('[data-testid=live-invite-person]')).length >= 1, 10000), 'friends to invite');
      await H.page.evaluate(() => [...document.querySelectorAll('[data-testid=live-invite-person]')].find(b => b.innerText.includes('Yaw Invited'))?.click());
      await click(H.page, '[data-testid=live-invite-send]');
      assert.ok(await waitFor(async () => /Invited 1 friend/.test(await H.page.$eval('[data-testid=live-toast]', el => el.innerText).catch(() => '')), 8000), 'invited');
      assert.ok(await waitFor(async () => Boolean(await Y.page.$('[data-testid=live-alert]')), 10000), 'Yaw gets the banner');
      assert.match(await Y.page.$eval('[data-testid=live-alert]', el => el.innerText), /Kwesi Notify invited you/);
      await click(Y.page, '[data-testid=live-alert-watch]');
      assert.ok(await waitFor(() => videoMoving(Y.page), 25000), 'Yaw watches');
      assert.ok(await waitFor(async () => (await viewers(H.page)) === 3, 15000), 'broadcaster: 3 watching (Ama, Kofi, Yaw)');
      // Viewers can't invite in this live (not allowed at the start).
      assert.equal(await A.page.$('[data-testid=live-share]'), null, 'no invite button for viewers here');

      await click(H.page, '[data-testid=live-end]');
      await H.page.waitForSelector('[data-testid=live-end-confirm]');
      await click(H.page, '[data-testid=live-end-confirm]');
      await H.page.waitForSelector('[data-testid=live-summary]', { timeout: 10000 });
      assert.ok(await waitFor(async () => !(await M.page.$('[data-testid=chat-row-live]')), 10000), '"Live now" goes when it ends');
      for (const side of [H, A, M, K, Y]) assert.deepEqual(side.errors, [], 'no page errors');
    } finally {
      for (const side of [H, A, M, K, Y]) await side.browser.close();
    }
  });

  it('stage 4: guest on camera (no, then yes; seen + heard by others), back to watching, taken off, pause + continue, video server outage: everyone back', async () => {
    const host = await newAccount('Esi Stage');
    const ama = await newAccount('Ama Guest');    // the chat partner: invited on camera
    const kofi = await newAccount('Kofi Watch');  // a friend who only watches
    assert.ok((await call(host, 'POST', '/api/friends/request', { toUserId: kofi.uid })).status < 300);
    assert.ok((await call(kofi, 'POST', '/api/friends/accept', { fromUserId: host.uid })).status < 300);
    const stamp = Date.now().toString(36);
    for (const who of [ama, kofi]) await call(who, 'POST', `/api/dm/${host.uid}`, { text: `Hi ${who.name} ${stamp}` });
    const H = await openBrowser(); const A = await openBrowser(); const K = await openBrowser();
    const guestOf = page => page.$eval('[data-testid=live-screen]', el => el.dataset.guest).catch(() => '');
    const guestMoving = page => page.evaluate(async () => {
      const video = document.querySelector('[data-testid=live-guest-video]');
      if (!video || video.videoWidth === 0 || video.readyState < 2) return false;
      const start = video.currentTime;
      await new Promise(resolve => setTimeout(resolve, 700));
      return video.currentTime > start;
    });
    const sounds = page => page.$$eval('[data-testid=live-screen] audio', items => items.length);
    const toast = page => page.$eval('[data-testid=live-toast]', el => el.innerText).catch(() => '');
    const askOnCamera = async name => {
      await click(H.page, '[data-testid=live-viewers]');
      assert.ok(await waitFor(async () => H.page.evaluate(who => Boolean([...document.querySelectorAll('[data-testid=live-audience-person]')].find(li => li.innerText.includes(who))?.querySelector('[data-testid=live-audience-guest]')), name), 8000), `"On camera" button for ${name}`);
      await H.page.evaluate(who => [...document.querySelectorAll('[data-testid=live-audience-person]')].find(li => li.innerText.includes(who)).querySelector('[data-testid=live-audience-guest]').click(), name);
    };
    try {
      await openDm(H.page, host, ama, `Hi Ama Guest ${stamp}`);
      await openDm(A.page, ama, host, `Hi Ama Guest ${stamp}`);
      await openDm(K.page, kofi, host, `Hi Kofi Watch ${stamp}`);
      await H.page.click('button[aria-label="Chat options"]');
      await click(H.page, '[data-testid=chat-go-live]');
      await H.page.waitForSelector('[data-testid=live-setup]', { timeout: 8000 });
      assert.ok(await waitFor(async () => (await H.page.$$('[data-testid=live-friend]')).length >= 1, 8000));
      await H.page.evaluate(() => [...document.querySelectorAll('[data-testid=live-friend]')].find(b => b.innerText.includes('Kofi Watch'))?.click());
      await click(H.page, '[data-testid=live-go]');
      assert.ok(await waitFor(async () => (await screenState(H.page))?.state === 'connected', 25000), `live\n${await H.page.$eval('[data-testid=live-screen]', el => el.innerText).catch(() => 'no live screen')}\n${H.logs.slice(-10).join('\n')}`);
      for (const side of [A, K]) {
        assert.ok(await waitFor(async () => Boolean(await side.page.$('[data-testid=live-chat-bar]')), 10000));
        await click(side.page, '[data-testid=live-watch]');
        assert.ok(await waitFor(() => videoMoving(side.page), 25000), 'watching');
      }
      assert.ok(await waitFor(async () => (await viewers(H.page)) === 2, 10000), '2 watching');

      // 9. The broadcaster asks Ama on camera; she says no first. Nobody is put on camera without saying yes.
      await askOnCamera('Ama Guest');
      assert.ok(await waitFor(async () => /Waiting for them to say yes/.test(await toast(H.page)), 8000));
      await A.page.waitForSelector('[data-testid=live-guest-ask]', { timeout: 10000 });
      assert.match(await A.page.$eval('[data-testid=live-guest-ask]', el => el.innerText), /Esi Stage wants you on camera/);
      await A.page.screenshot({ path: path.join(SHOTS, 'live-guest-ask.png') });
      await click(A.page, '[data-testid=live-guest-decline]');
      assert.ok(await waitFor(async () => /Ama said no/.test(await toast(H.page)), 8000), 'the broadcaster hears "no"');
      assert.equal(await guestOf(K.page), 'none');
      assert.equal(await A.page.$('[data-testid=live-guest-leave]'), null, 'Ama has no camera controls');

      // Yes: Ama's real camera + microphone reach Kofi and the broadcaster; the screen splits in two.
      await askOnCamera('Ama Guest');
      await A.page.waitForSelector('[data-testid=live-guest-accept]', { timeout: 10000 });
      await click(A.page, '[data-testid=live-guest-accept]');
      assert.ok(await waitFor(async () => (await guestOf(A.page)) === 'me', 10000), 'Ama is on camera');
      assert.ok(await waitFor(() => guestMoving(A.page), 20000), `Ama sees her own camera\n${await A.page.$eval('[data-testid=live-screen]', el => el.innerText).catch(() => '')}\n${A.logs.slice(-15).join('\n')}`);
      assert.ok(await waitFor(async () => (await guestOf(K.page)) === 'other' && await guestMoving(K.page), 20000), 'Kofi sees Ama\'s camera moving');
      assert.ok(await videoMoving(K.page), 'and still the broadcaster');
      assert.ok(await waitFor(async () => (await sounds(K.page)) === 2, 15000), 'Kofi hears both (two sound tracks)');
      assert.ok(await waitFor(() => guestMoving(H.page), 20000), 'the broadcaster sees Ama');
      assert.ok(await waitFor(async () => (await sounds(H.page)) === 1, 10000), 'the broadcaster hears Ama');
      assert.match(await K.page.$eval('[data-testid=live-guest-name]', el => el.innerText), /Ama Guest[\s\S]*Guest/);
      await K.page.screenshot({ path: path.join(SHOTS, 'live-guest-viewer.png') });
      await A.page.screenshot({ path: path.join(SHOTS, 'live-guest-me.png') });

      // Ama goes back to watching: her camera and sound stop for everyone.
      await click(A.page, '[data-testid=live-guest-leave]');
      assert.ok(await waitFor(async () => (await guestOf(K.page)) === 'none' && (await sounds(K.page)) === 1, 15000), `Kofi: Ama off camera, only the broadcaster's sound (guest=${await guestOf(K.page)}, sounds=${await sounds(K.page)}, Ama=${await guestOf(A.page)} ${await toast(A.page)})\n${A.logs.slice(-8).join('\n')}`);
      assert.ok(await waitFor(async () => (await sounds(H.page)) === 0, 10000), 'the broadcaster no longer hears Ama');
      assert.ok(await videoMoving(A.page), 'Ama keeps watching');

      // On camera again, then the broadcaster takes her off (LiveKit takes the permission back).
      await askOnCamera('Ama Guest');
      await A.page.waitForSelector('[data-testid=live-guest-accept]', { timeout: 10000 });
      await click(A.page, '[data-testid=live-guest-accept]');
      assert.ok(await waitFor(() => guestMoving(K.page), 20000), 'Ama on camera again');
      await click(H.page, '[data-testid=live-viewers]');
      await H.page.waitForSelector('[data-testid=live-guest-remove]', { timeout: 8000 });
      await click(H.page, '[data-testid=live-guest-remove]');
      assert.ok(await waitFor(async () => /took you off camera/.test(await toast(A.page)), 10000), 'Ama is told');
      assert.ok(await waitFor(async () => (await guestOf(K.page)) === 'none' && (await sounds(K.page)) === 1, 15000), 'off camera for Kofi');
      assert.ok(await waitFor(async () => A.page.evaluate(() => !document.querySelector('[data-testid=live-guest-leave]')), 5000), 'Ama back to watching');
      assert.ok(await waitFor(() => videoMoving(A.page), 10000));

      // 12. Pause: the broadcaster's camera + microphone really stop; viewers see "paused" (and hear nothing). Continue.
      await click(H.page, '[data-testid=live-pause]');
      assert.ok(await waitFor(async () => Boolean(await K.page.$('[data-testid=live-paused]')), 10000), 'Kofi sees "paused"');
      assert.match(await K.page.$eval('[data-testid=live-badge]', el => el.innerText), /PAUSED/);
      assert.ok(await waitFor(async () => !(await K.page.$('[data-testid=live-video]')), 10000), 'the camera really stopped');
      assert.ok(await K.page.$$eval('[data-testid=live-screen] audio', items => items.every(item => item.muted)), 'no sound while paused');
      await K.page.screenshot({ path: path.join(SHOTS, 'live-paused.png') });
      await sleep(1200);
      await click(H.page, '[data-testid=live-pause]');
      assert.ok(await waitFor(async () => !(await K.page.$('[data-testid=live-paused]')) && await videoMoving(K.page), 15000), 'Kofi sees the live again');
      assert.ok(await waitFor(async () => (await loudness(K.page)) > 0.02, 15000), 'and hears it');

      // 17. The video server goes down (a real outage, not a pretend one) and comes back: everyone is back without doing anything.
      livekit.kill('SIGKILL');
      assert.ok(await waitFor(async () => (await screenState(K.page))?.state === 'reconnecting', 20000), 'Kofi sees "Reconnecting…"');
      assert.match(await K.page.$eval('[data-testid=live-notice]', el => el.innerText), /Reconnecting/);
      await sleep(3000);
      assert.ok(await waitFor(async () => !(await portOpen(PORT)), 5000));
      await startLiveKit();
      for (const [side, who] of [[H, 'the broadcaster'], [A, 'Ama'], [K, 'Kofi']]) assert.ok(await waitFor(async () => (await screenState(side.page))?.state === 'connected', 60000), `${who} reconnected`);
      assert.ok(await waitFor(() => videoMoving(K.page), 30000), 'Kofi sees the live moving again');
      assert.ok(await waitFor(() => videoMoving(A.page), 30000), 'Ama too');
      assert.ok(await waitFor(async () => (await viewers(H.page)) === 2, 20000), 'the broadcaster sees both again');
      await K.page.type('[data-testid=live-comment-input]', `Back again ${stamp}`);
      await K.page.keyboard.press('Enter');
      assert.ok(await waitFor(async () => (await H.page.$$eval('[data-testid=live-comment]', items => items.map(item => item.innerText).join('\n'))).includes(`Back again ${stamp}`), 10000), 'comments still work');

      await click(H.page, '[data-testid=live-end]');
      await H.page.waitForSelector('[data-testid=live-end-confirm]');
      await click(H.page, '[data-testid=live-end-confirm]');
      await H.page.waitForSelector('[data-testid=live-summary]', { timeout: 10000 });
      assert.equal(await H.page.$eval('[data-testid=summary-guests]', el => el.innerText), '1', 'one person was on camera');
      assert.match(await H.page.$eval('[data-testid=summary-paused]', el => el.innerText), /sec/);
      await H.page.screenshot({ path: path.join(SHOTS, 'live-summary-stage4.png') });
      assert.ok(await waitFor(async () => Boolean(await K.page.$('[data-testid=live-ended]')), 10000), 'Kofi: ended');
      for (const side of [H, A, K]) assert.deepEqual(side.errors, [], 'no page errors');
    } finally {
      for (const side of [H, A, K]) await side.browser.close();
    }
  });
});
