// Echat Conference with REAL audio / video (Echat Chat group calls): three browsers with fake cameras and
// microphones join one group call through a real LiveKit server running on this computer
// (LIVEKIT_SERVER_BIN, built from LiveKit's official source; the test is skipped when it is not there).
// Checks: ringing (accept, decline, ring again), the call screen, each person receives the others' video frames and audio, the active speaker,
// mute, camera off, leave and "End call for everyone", then the call in the Calls tab. Nothing leaves this computer.
//
// The app server keeps its usual test LiveKit stand-in (same test key); only the address in the join reply
// is pointed at the local LiveKit, so the tickets the server signs are checked by real LiveKit.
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
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  const errors = [];
  const flags = { failStart: false };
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
    // The microphone "talks": a steady tone made in the page (Chrome's own fake mic only beeps, too quietly to
    // count as talking). It still goes through LiveKit like any voice; the camera stays Chrome's fake camera.
    const realGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (!constraints || !constraints.audio) return realGetUserMedia(constraints);
      const stream = constraints.video ? await realGetUserMedia({ video: constraints.video }) : new MediaStream();
      const context = new AudioContext();
      const tone = context.createOscillator();
      const gain = context.createGain();
      tone.frequency.value = 300;
      gain.gain.value = 0.8;
      tone.connect(gain);
      const out = context.createMediaStreamDestination();
      gain.connect(out);
      tone.start();
      void context.resume();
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
    // Start / join a group call: the same reply, with the local LiveKit's address.
    if (request.method() === 'POST' && /\/api\/chat-groups\/[^/]+\/conference(\/join)?$/.test(new URL(url).pathname)) {
      if (flags.failStart) return request.respond({ status: 503, contentType: 'application/json', headers: { 'access-control-allow-origin': headers.origin || '*', 'access-control-allow-credentials': 'true' }, body: JSON.stringify({ error: 'Group calls are not available right now. Please try again later.' }) });
      return void fetch(url, { method: 'POST', headers, body: request.postData() }).then(async answer => {
        const body = await answer.json();
        if (body && body.url) body.url = LIVEKIT_URL;
        request.respond({ status: answer.status, contentType: 'application/json', headers: { 'access-control-allow-origin': headers.origin || '*', 'access-control-allow-credentials': 'true' }, body: JSON.stringify(body) });
      }).catch(() => request.abort());
    }
    request.continue({ headers });
  });
  return { browser, page, errors, flags };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
async function openGroup(page, who, groupId) {
  await page.goto(`${stack.webUrl}/chat`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  if (!(await page.$('#echat-login-email'))) await page.evaluate(() => { const el = [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent); el?.click(); });
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await waitFor(async () => /Chats/.test(await bodyText(page)), 25000), `${who.name} is in Echat Chat`);
  await closePrompts(page);
  await page.goto(`${stack.webUrl}/chat?group=${groupId}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid=group-chat-header]', { timeout: 20000 });
  await closePrompts(page);
}
/** Per tile: name, a video that really shows frames, the mic-off mark, speaking. */
const tiles = page => page.$$eval('[data-testid=conference-tile]', items => items.map(tile => {
  const video = tile.querySelector('video');
  return { name: tile.dataset.name, frames: Boolean(video && video.videoWidth > 0 && video.readyState >= 2), muted: Boolean(tile.querySelector('[aria-label="Muted"]')), speaking: tile.dataset.speaking === 'true' };
}));
/** How loud the sound from the others is (0 = silence), measured from the audio they really send. */
const loudness = page => page.evaluate(async () => {
  const streams = [...document.querySelectorAll('[data-testid=conference-screen] audio')].map(audio => audio.srcObject).filter(Boolean);
  if (!streams.length) return 0;
  const context = new AudioContext();
  await context.resume().catch(() => {});
  const levels = await Promise.all(streams.map(async stream => {
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    let peak = 0;
    for (let i = 0; i < 20; i++) { await new Promise(resolve => setTimeout(resolve, 100)); analyser.getFloatTimeDomainData(samples); for (const value of samples) peak = Math.max(peak, Math.abs(value)); }
    return peak;
  }));
  void context.close();
  return Math.min(...levels);
});
const connected = page => page.$eval('[data-testid=conference-screen]', el => el.dataset.state).then(state => state === 'connected').catch(() => false);
/** Remote audio really playing (LiveKit adds one audio element per person heard). */
const audioPlaying = page => page.$$eval('[data-testid=conference-screen] audio', items => items.filter(audio => !audio.paused && audio.srcObject && audio.srcObject.getAudioTracks().some(track => track.readyState === 'live')).length);

describe('Echat Conference with real audio and video (local LiveKit)', { skip: SKIP }, () => {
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

  it('3 people in a group video call: real video and audio, speaker, mute, camera off, leave, end for everyone', async () => {
    const host = await newAccount('Conf Host Real');
    const ama = await newAccount('Conf Ama Real');
    const bai = await newAccount('Conf Bai Real');
    const made = await call(host, 'POST', '/api/chat-groups', { name: 'Real call crew', memberIds: [ama.uid, bai.uid] });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    const groupId = made.json.group.id;
    const runs = [];
    try {
      for (const who of [host, ama, bai]) { const run = await openBrowser(); runs.push(run); await openGroup(run.page, who, groupId); }
      const [H, A, B] = runs.map(run => run.page);

      // How fast the call screen opens after tapping Voice call / Video call, on a slow mobile network (about
      // 3G: 400 ms delay, 1.6 Mbit/s down) and an empty cache, like a phone calling for the first time.
      // Target: the screen is there in under 1 second; it connects in the background.
      const opened = {};
      for (const [kind, P, others] of [['voice', H, [A, B]], ['video', A, [H, B]]]) {
        const client = await P.target().createCDPSession();
        await client.send('Network.enable');
        await client.send('Network.setCacheDisabled', { cacheDisabled: true });
        await client.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 200 * 1024, uploadThroughput: 90 * 1024 });
        await P.click('[data-testid=group-call]');
        await P.waitForSelector(`[data-testid=group-call-${kind}]`, { timeout: 5000 });
        const started = Date.now();
        await P.click(`[data-testid=group-call-${kind}]`);
        await P.waitForSelector('[data-testid=conference-screen]', { timeout: 90000 });
        opened[kind] = Date.now() - started;
        assert.ok(await waitFor(() => connected(P), 90000), `${kind} call connects in the background`);
        await client.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
        await client.send('Network.setCacheDisabled', { cacheDisabled: false });
        await client.detach();
        await P.click('[data-testid=conference-end]');
        await P.waitForSelector('[data-testid=conference-end-all]', { timeout: 5000 });
        await P.click('[data-testid=conference-end-all]');
        assert.ok(await waitFor(async () => !(await P.$('[data-testid=conference-screen]')), 10000));
        for (const page of others) {
          await waitFor(async () => !(await page.$('[data-testid=conference-ringing]')), 15000);
          await waitFor(async () => !(await page.$('[data-testid=conference-join]')), 15000);
        }
      }
      console.log(`[measure] tap -> call screen on slow 3G, empty cache: voice ${opened.voice} ms, video ${opened.video} ms`);

      // If the call can't be set up, the call screen says why and goes back to the chat (never a stuck spinner).
      runs[0].flags.failStart = true;
      await H.click('[data-testid=group-call]');
      await H.waitForSelector('[data-testid=group-call-voice]', { timeout: 5000 });
      await H.click('[data-testid=group-call-voice]');
      await H.waitForSelector('[data-testid=conference-error]', { timeout: 10000 });
      assert.match(await H.$eval('[data-testid=conference-error]', el => el.innerText), /not available right now/);
      await H.screenshot({ path: path.join(SHOTS, 'conference-start-failed-phone.png') });
      assert.ok(await waitFor(async () => !(await H.$('[data-testid=conference-screen]')), 8000), 'back to the chat by itself');
      assert.ok(await H.$('[data-testid=group-chat-header]'), 'the group chat is still open');
      runs[0].flags.failStart = false;

      // Voice call tapped twice quickly: one call (the others are rung once).
      if (process.env.MEASURE_ONLY !== '1') for (const kind of ['voice', 'video']) assert.ok(opened[kind] < 1000, `${kind} call screen opens in under 1 s (took ${opened[kind]} ms)`);

      // The host starts a video call from the group header (one button: Voice call / Video call), tapping twice.
      await H.click('[data-testid=group-call]');
      await H.waitForSelector('[data-testid=group-call-menu]', { timeout: 5000 });
      await H.screenshot({ path: path.join(SHOTS, 'conference-menu-phone.png') });
      await H.evaluate(() => { const button = document.querySelector('[data-testid=group-call-video]'); button.click(); button.click(); });
      await H.screenshot({ path: path.join(SHOTS, 'conference-connecting-phone.png') });
      assert.ok(await waitFor(() => connected(H), 20000), 'the host is in the call');
      assert.ok(await H.$('[data-testid=conference-waiting]'), '"Waiting for others to join…" while alone');

      // The others are rung: the incoming group call screen (group, who calls, video), with the ringtone.
      assert.equal(await H.$$eval('[data-testid=conference-screen]', items => items.length), 1, 'one call screen');
      for (const page of [A, B]) {
        assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=conference-ringing]')), 10000), 'it rings');
        assert.equal(await page.$eval('[data-testid=conference-ringing-group]', el => el.innerText), 'Real call crew');
        assert.equal(await page.$eval('[data-testid=conference-ringing-from]', el => el.innerText), 'Conf Host Real is calling');
        assert.match(await page.$eval('[data-testid=conference-ringing]', el => el.innerText), /group video call/);
      }
      await A.screenshot({ path: path.join(SHOTS, 'conference-ringing-phone.png') });
      // Ama accepts. Bai declines, then changes his mind and taps Join in the group.
      await A.click('[data-testid=conference-accept]');
      assert.ok(await waitFor(() => connected(A), 20000), 'Ama joined from the ring');
      await B.click('[data-testid=conference-decline]');
      assert.ok(await waitFor(async () => !(await B.$('[data-testid=conference-ringing]')), 5000), 'ringing stopped');
      assert.ok(await waitFor(async () => Boolean(await B.$('[data-testid=conference-join]')), 10000), 'Join shows in the group');
      await B.click('[data-testid=conference-join]');
      assert.ok(await waitFor(() => connected(B), 20000), 'Bai joined');

      // Everyone sees 3 tiles, with real video frames from the other two, and hears the other two.
      for (const [index, page] of [H, A, B].entries()) {
        assert.ok(await waitFor(async () => (await tiles(page)).length === 3, 15000), `3 tiles (${index})`);
        assert.ok(await waitFor(async () => (await tiles(page)).filter(tile => tile.name !== 'You' && tile.frames).length === 2, 20000), `video from both others arrives (${index}): ${JSON.stringify(await tiles(page))}`);
        assert.ok(await waitFor(async () => (await audioPlaying(page)) >= 2, 15000), `audio from both others plays (${index})`);
      }
      // The sound really arrives: each person hears both others (not silence).
      for (const [index, page] of [H, A, B].entries()) {
        const level = await loudness(page);
        assert.ok(level > 0.05, `real sound from both others (${index}): peak ${level.toFixed(3)}`);
      }
      // The microphones "talk": someone is shown as talking.
      assert.ok(await waitFor(async () => (await tiles(H)).some(tile => tile.speaking), 20000), 'the active speaker is marked');
      assert.match(await H.$eval('[data-testid=conference-status]', el => el.innerText), /Video call · \d+:\d\d · 3 people/);
      await H.screenshot({ path: path.join(SHOTS, 'conference-3-people-phone.png') });

      // Ama mutes: the others see her mic-off mark. Bai turns his camera off: his photo shows instead.
      await A.click('[data-testid=conference-mic]');
      assert.ok(await waitFor(async () => (await tiles(H)).find(tile => tile.name === 'Conf Ama Real')?.muted, 10000), 'Ama shows muted');
      await B.click('[data-testid=conference-camera]');
      assert.ok(await waitFor(async () => (await tiles(H)).find(tile => tile.name === 'Conf Bai Real')?.frames === false, 10000), 'Bai\'s camera is off');

      // The participants list.
      await H.click('[data-testid=conference-people]');
      const list = await H.$eval('[data-testid=conference-people-list]', el => el.innerText);
      assert.ok(/You/.test(list) && /Conf Ama Real/.test(list) && /Conf Bai Real/.test(list), list);
      await H.evaluate(() => document.querySelector('[role=dialog][aria-label^="In this call"] button[aria-label="Close"]').click());

      // Bai leaves (not the host: the red button just leaves). The others carry on with 2.
      await B.click('[data-testid=conference-end]');
      assert.ok(await waitFor(async () => !(await B.$('[data-testid=conference-screen]')), 8000), 'Bai is out');
      assert.ok(await waitFor(async () => (await tiles(H)).length === 2, 15000), 'the host now sees 2');
      assert.ok(await waitFor(async () => Boolean(await B.$('[data-testid=conference-join]')), 8000), 'Bai can join again');

      // The host rings Bai again from the participant list: it rings on his phone, he accepts, 3 again.
      await H.click('[data-testid=conference-people]');
      await H.waitForSelector('[data-testid=conference-ring]', { timeout: 5000 });
      await H.click('[data-testid=conference-ring]');
      assert.ok(await waitFor(async () => /Ringing/.test(await H.$eval('[data-testid=conference-ring]', el => el.innerText).catch(() => '')), 3000), '"Ringing" on the button');
      await H.evaluate(() => document.querySelector('[role=dialog][aria-label^="In this call"] button[aria-label="Close"]').click());
      assert.ok(await waitFor(async () => Boolean(await B.$('[data-testid=conference-ringing]')), 10000), 'Bai is rung again');
      await B.click('[data-testid=conference-accept]');
      assert.ok(await waitFor(() => connected(B), 20000), 'Bai is back');
      assert.ok(await waitFor(async () => (await tiles(H)).length === 3, 15000), 'the host sees 3 again');

      // The host ends it for everyone: Ama's call closes too, and Join goes away.
      await H.click('[data-testid=conference-end]');
      await H.waitForSelector('[data-testid=conference-end-all]', { timeout: 5000 });
      await H.click('[data-testid=conference-end-all]');
      assert.ok(await waitFor(async () => !(await A.$('[data-testid=conference-screen]')), 10000), 'Ama\'s call ended');
      assert.ok(await waitFor(async () => !(await B.$('[data-testid=conference-screen]')), 10000), 'Bai\'s call ended');
      assert.ok(await waitFor(async () => !(await B.$('[data-testid=conference-join]')), 10000), 'no Join after the end');
      assert.equal((await call(ama, 'GET', `/api/chat-groups/${groupId}/conference`)).json.conference, null);

      // Calls tab: the group call, as Ama saw it (incoming, joined, how long), with who was in it.
      await A.evaluate(() => [...document.querySelectorAll('[data-testid=chat-nav-bar] button')].find(button => /Calls/.test(button.innerText)).click());
      assert.ok(await waitFor(async () => A.evaluate(() => [...document.querySelectorAll('[data-testid=call-row][data-group=yes]')].some(row => /Real call crew/.test(row.innerText))), 15000), 'the group call is in Calls');
      const row = await A.evaluate(() => [...document.querySelectorAll('[data-testid=call-row][data-group=yes]')].find(item => /Real call crew/.test(item.innerText)).innerText);
      assert.match(row, /Incoming group video call/);
      assert.match(row, /\d+:\d\d/, 'with how long Ama was in it');
      await A.screenshot({ path: path.join(SHOTS, 'conference-calls-tab-phone.png') });
      await A.evaluate(() => [...document.querySelectorAll('[data-testid=call-row][data-group=yes]')].find(item => /Real call crew/.test(item.innerText)).querySelector('button').click());
      await A.waitForSelector('[data-testid=group-call-sheet]', { timeout: 5000 });
      const sheet = await A.$eval('[data-testid=group-call-sheet]', el => el.innerText);
      assert.ok(/Conf Host Real/.test(sheet) && /Started the call/.test(sheet) && /Conf Bai Real/.test(sheet) && /Joined/.test(sheet), sheet);
      assert.ok(await A.$('[data-testid=group-call-again]'), 'Call the group again');
      for (const run of runs) assert.deepEqual(run.errors, [], 'no page errors');
    } finally {
      for (const run of runs) await run.browser.close().catch(() => {});
    }
  });
});
