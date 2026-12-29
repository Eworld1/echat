// Echat Live (main Echat) stage 3 — reliability.
// 1. The Go Live functions (Vercel in production, the local stand-in here) write the records every open app listens to
//    only when needed: the host's "on air" record at most every 15 s, the live's own record every 60 s or when its
//    viewer count changed (at most every 10 s). Viewers coming and going never write the host's record.
//    A host whose video connection dropped gets a fresh ticket for the same room (rejoin); LiveKit telling us the
//    host left marks the live "host away" at once.
// 2. REAL video through a real LiveKit on this computer (LIVEKIT_SERVER_BIN; skipped when missing): a host goes live
//    from the real Go Live screen, a viewer watches moving video; no internet on either side shows a clear message and
//    the live carries on; the camera stops (another app took it) and comes back; LiveKit itself goes down and comes
//    back — the host's live returns to the same room and the viewer sees moving video again. Phone and computer sizes.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { AccessToken } from 'livekit-server-sdk';
import { RUN } from '../harness/stack.mjs';
import { FAKE_LIVEKIT_KEYS, FORWARD_FILE } from '../harness/fakeLiveKit.mjs';
import { call, newAccount, platformAdmin, resign, sleep, stack, tokenFor, waitFor } from '../harness/client.mjs';

const FS = 'http://127.0.0.1:8085/v1/projects/demo-echat/databases/(default)/documents';
const fsValue = v => (Array.isArray(v) ? { arrayValue: { values: v.map(fsValue) } } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { booleanValue: v } : v === null ? { nullValue: null } : typeof v === 'object' ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fsValue(x)])) } } : { stringValue: String(v) });
const fromValue = v => (v == null ? undefined : 'integerValue' in v ? Number(v.integerValue) : 'doubleValue' in v ? v.doubleValue : 'booleanValue' in v ? v.booleanValue : 'stringValue' in v ? v.stringValue : 'nullValue' in v ? null : 'mapValue' in v ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, fromValue(x)])) : 'arrayValue' in v ? (v.arrayValue.values || []).map(fromValue) : undefined);
const fsMerge = async (collection, id, data) => {
  const mask = Object.keys(data).map(key => `updateMask.fieldPaths=${encodeURIComponent(key)}`).join('&');
  const res = await fetch(`${FS}/${collection}/${id}?${mask}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, fsValue(v)])) }) });
  assert.equal(res.status, 200, await res.text());
};
const fsRead = async (collection, id) => {
  const res = await fetch(`${FS}/${collection}/${id}`, { headers: { authorization: 'Bearer owner' } });
  if (res.status !== 200) return null;
  return fromValue({ mapValue: (await res.json()) });
};
const liveFn = async (account, route, body) => {
  const res = await fetch(`${stack.webUrl}/api/live/${route}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(account ? { 'x-firebase-id-token': tokenFor(account) } : {}), origin: stack.webUrl }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const goLive = async (host, title) => {
  await fsMerge('users', host.uid, { liveAccess: 'approved', name: host.name, email: host.email });
  const started = await liveFn(host, 'start', { title, category: 'Other', location: 'Freetown' });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  return started.json.live.id;
};
/** A webhook exactly as LiveKit signs it (sha256 of the body inside the signed ticket). */
const liveKitWebhook = async event => {
  const body = JSON.stringify(event);
  const ticket = new AccessToken(FAKE_LIVEKIT_KEYS.LIVEKIT_API_KEY, FAKE_LIVEKIT_KEYS.LIVEKIT_API_SECRET);
  ticket.sha256 = crypto.createHash('sha256').update(body).digest('base64');
  const res = await fetch(`${stack.webUrl}/api/live/webhook`, { method: 'POST', headers: { 'content-type': 'text/plain', authorization: await ticket.toJwt() }, body });
  return { status: res.status, json: await res.json().catch(() => null) };
};

describe('Echat Live stage 3: fewer database writes, rejoin, host away (Go Live functions)', { skip: !stack.webUrl && 'needs --web (the Go Live functions run with the website)' }, () => {
  it('the host\'s heartbeat writes lives/{host} at most every 15 s and the live\'s record every 60 s', async () => {
    const host = await newAccount('Beat Host');
    const streamId = await goLive(host, 'Heartbeat live');
    const pointer0 = await fsRead('lives', host.uid);
    const record0 = await fsRead('liveStreams', streamId);
    assert.equal(pointer0.status, 'live');
    // Right after going live: heartbeats don't write anything (the records are fresh).
    for (let i = 0; i < 3; i++) assert.equal((await liveFn(host, 'heartbeat', { streamId })).status, 200);
    assert.equal((await fsRead('lives', host.uid)).updatedAt, pointer0.updatedAt, 'lives/{host} not rewritten');
    assert.equal((await fsRead('liveStreams', streamId)).heartbeatAt, record0.heartbeatAt, 'the live record not rewritten');
    // 16 s since the last save: the next heartbeat saves lives/{host} (still < 30 s, what phones on the older app expect).
    await fsMerge('lives', host.uid, { updatedAt: Date.now() - 16_000 });
    const before = Date.now();
    assert.equal((await liveFn(host, 'heartbeat', { streamId })).status, 200);
    assert.ok((await fsRead('lives', host.uid)).updatedAt >= before, 'saved after 15 s');
    assert.equal((await fsRead('liveStreams', streamId)).heartbeatAt, record0.heartbeatAt, 'the live record waits for 60 s');
    // 61 s since the live record was saved: saved now.
    await fsMerge('liveStreams', streamId, { heartbeatAt: Date.now() - 61_000 });
    assert.equal((await liveFn(host, 'heartbeat', { streamId })).status, 200);
    assert.ok((await fsRead('liveStreams', streamId)).heartbeatAt >= before, 'live record saved after 60 s');
    // Someone else can't beat for this live, and an ended live answers 410.
    const other = await newAccount('Beat Other');
    assert.equal((await liveFn(other, 'heartbeat', { streamId })).status, 410);
    assert.equal((await liveFn(host, 'end', { streamId })).status, 200);
    assert.equal((await liveFn(host, 'heartbeat', { streamId })).status, 410);
  });

  it('viewers joining / leaving: the live\'s count saved at most every 10 s, never lives/{host}; the heartbeat carries it there', async () => {
    const host = await newAccount('Count Host');
    const viewers = await Promise.all(['Count A', 'Count B', 'Count C'].map(name => newAccount(name)));
    const streamId = await goLive(host, 'Viewer count live');
    const pointer0 = await fsRead('lives', host.uid);
    const first = await liveFn(viewers[0], 'viewer/join', { streamId });
    assert.equal(first.json.viewersCount, 1);
    assert.equal((await fsRead('liveStreams', streamId)).viewersCount, 1, 'first change saved');
    const second = await liveFn(viewers[1], 'viewer/join', { streamId });
    const third = await liveFn(viewers[2], 'viewer/join', { streamId });
    assert.equal(second.json.viewersCount, 2);
    assert.equal(third.json.viewersCount, 3, 'each viewer is told the real number');
    assert.equal((await fsRead('liveStreams', streamId)).viewersCount, 1, 'not saved again within 10 s');
    const pointer1 = await fsRead('lives', host.uid);
    assert.equal(pointer1.updatedAt, pointer0.updatedAt, 'viewers never write lives/{host}');
    assert.equal(pointer1.viewerCount, 0);
    // The heartbeat after 10 s saves the count (and lives/{host} gets it with its own 15 s save).
    await fsMerge('liveStreams', streamId, { viewersCountAt: Date.now() - 11_000 });
    await fsMerge('lives', host.uid, { updatedAt: Date.now() - 16_000 });
    const beat = await liveFn(host, 'heartbeat', { streamId });
    assert.equal(beat.json.viewersCount, 3);
    const record = await fsRead('liveStreams', streamId);
    assert.equal(record.viewersCount, 3);
    assert.equal(record.peakViewers, 3, 'peak kept');
    assert.equal((await fsRead('lives', host.uid)).viewerCount, 3, 'the Live list shows 3');
    // Leaving: counted down, peak stays.
    await fsMerge('liveStreams', streamId, { viewersCountAt: 0 });
    assert.equal((await liveFn(viewers[2], 'viewer/leave', { streamId })).json.viewersCount, 2);
    const after = await fsRead('liveStreams', streamId);
    assert.equal(after.viewersCount, 2);
    assert.equal(after.peakViewers, 3);
    await liveFn(host, 'end', { streamId });
  });

  it('the Live list: still listed 60 s after the last save (older phones see it fresh), gone after 90 s; host away from LiveKit', async () => {
    const host = await newAccount('List Host');
    const streamId = await goLive(host, 'List live');
    await fsMerge('lives', host.uid, { updatedAt: Date.now() - 60_000 });
    const listed = await liveFn(null, `current?all=1&_=${Date.now()}`);
    const mine = listed.json.lives.find(item => item.hostId === host.uid);
    assert.ok(mine, 'still on air after 60 s without a save');
    assert.ok(Date.now() - mine.updatedAt < 15_000, 'the server list says "now" for lives it judged fresh');
    await fsMerge('lives', host.uid, { updatedAt: Date.now() - 95_000 });
    assert.ok(!(await liveFn(null, `current?all=1&_=${Date.now() + 1}`)).json.lives.some(item => item.hostId === host.uid), 'silent for 90 s: not listed');
    // The next heartbeat brings it straight back (saved at once, the record is old).
    assert.equal((await liveFn(host, 'heartbeat', { streamId })).status, 200);
    assert.ok((await liveFn(null, `current?all=1&_=${Date.now() + 2}`)).json.lives.some(item => item.hostId === host.uid), 'back after a heartbeat');
    // LiveKit says the host's phone left the room: "host away" at once, not ended.
    const room = (await fsRead('liveStreams', streamId)).liveKitRoom;
    const hook = await liveKitWebhook({ event: 'participant_left', room: { name: room }, participant: { identity: host.uid } });
    assert.equal(hook.status, 200, JSON.stringify(hook.json));
    const pointer = await fsRead('lives', host.uid);
    assert.equal(pointer.status, 'live', 'not ended');
    assert.ok(Date.now() - pointer.updatedAt > 90_000, 'marked away');
    const state = await liveFn(null, `current?id=${host.uid}`);
    assert.equal(state.json.state.status, 'live');
    assert.equal(state.json.state.stale, true, 'viewers see "Reconnecting"');
    assert.equal((await liveFn(host, 'heartbeat', { streamId })).status, 200);
    assert.equal((await liveFn(null, `current?id=${host.uid}`)).json.state.stale, false, 'the host is back with the next heartbeat');
    // An unsigned webhook changes nothing.
    const forged = await fetch(`${stack.webUrl}/api/live/webhook`, { method: 'POST', headers: { 'content-type': 'text/plain', authorization: 'not-a-ticket' }, body: JSON.stringify({ event: 'participant_left', room: { name: room }, participant: { identity: host.uid } }) });
    assert.equal(forged.status, 401);
    assert.equal((await liveFn(null, `current?id=${host.uid}`)).json.state.stale, false);
    await liveFn(host, 'end', { streamId });
  });

  it('rejoin: only the host of a live on air gets a fresh ticket for the same room', async () => {
    const host = await newAccount('Rejoin Host');
    const other = await newAccount('Rejoin Other');
    const streamId = await goLive(host, 'Rejoin live');
    const room = (await fsRead('liveStreams', streamId)).liveKitRoom;
    const back = await liveFn(host, 'rejoin', { streamId });
    assert.equal(back.status, 200, JSON.stringify(back.json));
    assert.equal(back.json.roomName, room, 'the same room');
    assert.ok(back.json.liveKitToken && back.json.liveKitUrl);
    const claims = JSON.parse(Buffer.from(back.json.liveKitToken.split('.')[1], 'base64url').toString());
    assert.equal(claims.sub, host.uid);
    assert.equal(claims.video.room, room);
    assert.equal(claims.video.canPublish, true, 'can send video');
    assert.equal((await liveFn(other, 'rejoin', { streamId })).status, 403, 'not someone else');
    assert.equal((await liveFn(null, 'rejoin', { streamId })).status, 401, 'not signed out');
    assert.equal((await liveFn(host, 'rejoin', {})).status, 400);
    await liveFn(host, 'end', { streamId });
    const ended = await liveFn(host, 'rejoin', { streamId });
    assert.equal(ended.status, 410, 'an ended live is not reopened');
    assert.equal(ended.json.code, 'live-ended');
  });
});

// ---------------------------------------------------------------------------------------------------------------
const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file));
const LIVEKIT = process.env.LIVEKIT_SERVER_BIN || '/Users/hawabah/echat-test-tools/livekit-server';
const SKIP = !stack.webUrl ? 'needs --web' : !CHROME ? 'Chrome not found (set CHROME_PATH)' : !fs.existsSync(LIVEKIT) ? 'local LiveKit not found (set LIVEKIT_SERVER_BIN)' : false;
const SHOTS = path.join(RUN, 'screens');
fs.mkdirSync(SHOTS, { recursive: true });
const PORT = 7880;
const LIVEKIT_URL = `ws://127.0.0.1:${PORT}`;
const portOpen = port => new Promise(resolve => { const socket = net.connect(port, '127.0.0.1'); socket.on('connect', () => { socket.end(); resolve(true); }); socket.on('error', () => resolve(false)); });

async function openBrowser(viewport = { width: 390, height: 844, isMobile: true, hasTouch: true }) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  await page.setViewport(viewport);
  const errors = []; const logs = [];
  page.on('pageerror', error => { if (!/fetchDynamicConfig/.test(error.stack || '')) errors.push(error.stack || error.message); });
  page.on('console', message => { if (/warn|error/.test(message.type()) || /Live|LiveKit|livekit/.test(message.text())) logs.push(`${message.type()}: ${message.text()}`.slice(0, 300)); });
  page.on('requestfailed', request => logs.push(`failed: ${request.method()} ${request.url().slice(0, 120)} ${request.failure()?.errorText || ''}`));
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
    if (url.includes(`:${PORT}/`)) return request.continue(); // LiveKit itself: its own tickets
    const headers = { ...request.headers() };
    // Firebase emulator sign-in tokens are re-signed for the test servers; other tokens (the app's own) pass as they are.
    const fix = value => { try { return value.split('.').length === 3 ? resign(value) : value; } catch { return value; } };
    for (const name of ['x-firebase-id-token', 'x-live-auth-token']) if (headers[name]) headers[name] = fix(headers[name]);
    if (headers.authorization?.startsWith('Bearer ey')) headers.authorization = `Bearer ${fix(headers.authorization.slice(7))}`;
    // Going live / rejoining / watching: the same answer, with the local LiveKit's address (real LiveKit checks the tickets).
    const pathname = new URL(url).pathname;
    if (/^\/api\/live\/(start|rejoin|watch)$/.test(pathname) && request.method() !== 'OPTIONS') {
      return void fetch(url, { method: request.method(), headers, body: request.postData() }).then(async answer => {
        const body = await answer.json().catch(() => null);
        if (body?.liveKitUrl) body.liveKitUrl = LIVEKIT_URL;
        if (body?.url) body.url = LIVEKIT_URL;
        request.respond({ status: answer.status, contentType: 'application/json', body: JSON.stringify(body) });
      }).catch(() => request.abort());
    }
    request.continue({ headers });
  });
  return { browser, page, errors, logs };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
const clickText = (page, pattern) => page.evaluate(source => { const re = new RegExp(source, 'i'); const el = [...document.querySelectorAll('button')].find(b => re.test(b.innerText.trim()) && b.offsetParent); el?.click(); return Boolean(el); }, pattern.source);
async function login(page, who, logs = []) {
  await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  if (!(await page.$('#echat-login-email'))) await page.evaluate(() => [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent)?.click());
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await waitFor(async () => /what's on your mind/i.test(await bodyText(page)), 25000), `${who.name} logged in\n${(await bodyText(page)).slice(0, 400)}\n${logs.slice(-15).join("\n")}`);
  await closePrompts(page);
}
/** The viewer's live video really moves: it has a size and its time goes on. */
const videoMoving = page => page.evaluate(async () => {
  const video = [...document.querySelectorAll('[data-testid=live-video-pane] video')].find(v => v.videoWidth > 0);
  if (!video || video.readyState < 2) return false;
  const start = video.currentTime;
  await new Promise(resolve => setTimeout(resolve, 800));
  return video.currentTime > start;
});
const hostConn = page => page.$eval('[data-testid=live-host-conn]', el => el.dataset.state).catch(() => '');

describe('Echat Live stage 3 with real video (local LiveKit): no internet, camera lost, LiveKit down and back', { skip: SKIP }, () => {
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
    fs.writeFileSync(FORWARD_FILE, `http://127.0.0.1:${PORT}`);
  });
  after(() => { fs.rmSync(FORWARD_FILE, { force: true }); livekit?.kill('SIGTERM'); });

  it('host goes live from the Go Live screen; viewer (phone) and viewer (computer) watch; offline, camera lost, LiveKit restart; end', async () => {
    const host = await newAccount('Reliable Host');
    const phone = await newAccount('Phone Viewer');
    const desk = await newAccount('Desk Viewer');
    const H = await openBrowser();
    const P = await openBrowser();
    const D = await openBrowser();
    const DESKTOP = { width: 1366, height: 900 };
    try {
      // 1. Go live from the real Go Live screen (host on a computer).
      await login(H.page, host, H.logs);
      // An approved creator: asks for Go Live access, an Echat admin approves it (as in the app).
      // Go Live requests use the Echat server's live sign-in (POST /api/live/auth with the Firebase sign-in).
      const liveCall = async (account, method, pathname, body) => {
        const session = await call(account, 'POST', '/api/live/auth');
        assert.equal(session.status, 200, JSON.stringify(session.json));
        const res = await fetch(`${stack.apiUrl}${pathname}`, { method, headers: { 'content-type': 'application/json', 'x-user-id': session.json.userId, 'x-firebase-id-token': tokenFor(account), 'x-device-id': `test-${account.uid.slice(0, 12)}`, 'x-live-auth-token': session.json.liveAuthToken }, body: JSON.stringify(body) });
        return { status: res.status, json: await res.json().catch(() => null) };
      };
      const asked = await liveCall(host, 'POST', '/api/live/request', { reason: 'Testing live reliability' });
      assert.equal(asked.status, 201, JSON.stringify(asked.json));
      const approved = await liveCall(await platformAdmin(), 'POST', `/api/admin/live-access/requests/${asked.json.request.id}/review`, { decision: 'approved' });
      assert.equal(approved.status, 200, JSON.stringify(approved.json));
      // The Go Live functions read the approval from Firestore (the Echat server copies it there in production).
      // A full profile there too, as real accounts have (the app re-reads it when the internet comes back).
      const me = (await call(host, 'GET', '/api/auth/me')).json?.user || {};
      const profile = Object.fromEntries(Object.entries(me).filter(([, value]) => value !== undefined && typeof value !== 'function'));
      await fsMerge('users', host.uid, { ...profile, liveAccess: 'approved' });
      await H.page.setViewport(DESKTOP);
      await H.page.reload({ waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => Boolean(await H.page.$('[data-testid=composer-live]')), 25000), 'home with Go Live');
      await closePrompts(H.page);
      assert.ok(await H.page.evaluate(() => { const el = [...document.querySelectorAll('[data-testid=composer-live]')].find(item => item.offsetParent); el?.click(); return Boolean(el); }), 'Go Live button');
      const setupOpen = await waitFor(async () => Boolean(await H.page.$('[aria-label="Live title"]')), 20000);
      if (!setupOpen) await H.page.screenshot({ path: path.join(SHOTS, 'live-reliable-golive-fail.png') });
      assert.ok(setupOpen, `the Go Live setup opens\n${(await H.page.evaluate(() => document.querySelector('[role=dialog]')?.innerText || 'no dialog')).slice(0, 700)}\n${H.logs.slice(-8).join('\n')}`);
      await H.page.$eval('[aria-label="Live title"]', el => { el.focus(); el.select(); });
      await H.page.type('[aria-label="Live title"]', 'Reliability test live');
      await closePrompts(H.page);
      await clickText(H.page, /^Freetown$/);
      assert.ok(await waitFor(async () => { const go = await H.page.$('[data-testid=live-setup-go]'); if (!go) return false; await go.click(); return true; }, 10000), 'Go Live');
      const studioOn = await waitFor(async () => /End Live/.test(await bodyText(H.page)), 30000);
      if (!studioOn) await H.page.screenshot({ path: path.join(SHOTS, 'live-reliable-golive-fail.png') });
      assert.ok(studioOn, `the studio is on\n${(await H.page.evaluate(() => [...document.querySelectorAll('[role=dialog],[role=alert]')].map(el => el.innerText).join('\n---\n'))).slice(0, 800)}\n${H.logs.slice(-12).join('\n')}`);
      const streamId = (await fsRead('lives', host.uid))?.streamId;
      assert.ok(streamId, 'lives/{host} points at the live');

      // 2. Viewers watch real moving video (phone + computer).
      for (const [side, who] of [[P, phone], [D, desk]]) {
        await login(side.page, who, side.logs);
        if (side === D) await side.page.setViewport(DESKTOP);
        await side.page.goto(`${stack.webUrl}/live/${host.uid}`, { waitUntil: 'domcontentloaded' });
      }
      for (const side of [P, D]) assert.ok(await waitFor(() => videoMoving(side.page), 40000), `viewer sees moving video\n${(await bodyText(side.page)).slice(0, 300)}\n${side.logs.slice(-8).join('\n')}`);
      await P.page.screenshot({ path: path.join(SHOTS, 'live-reliable-phone.png') });
      await D.page.screenshot({ path: path.join(SHOTS, 'live-reliable-desktop.png') });

      // 3. Picture-in-picture button on the player (computer).
      await D.page.mouse.move(600, 300);
      assert.ok(await waitFor(async () => Boolean(await D.page.$('[data-testid=live-pip]')), 5000), 'picture-in-picture button');
      await D.page.click('[data-testid=live-pip]');
      assert.ok(await waitFor(() => D.page.evaluate(() => Boolean(document.pictureInPictureElement) || /small window/.test(document.body.innerText)), 5000), 'opens the small window (or says this browser cannot)');
      const pipOpened = await D.page.evaluate(() => Boolean(document.pictureInPictureElement));
      if (pipOpened) await D.page.evaluate(() => document.exitPictureInPicture());

      // 4. Viewer loses the internet: clear message; back online: the live carries on.
      await P.page.setOfflineMode(true);
      assert.ok(await waitFor(async () => Boolean(await P.page.$('[data-testid=live-viewer-offline]')), 5000), 'viewer: "No internet" message');
      await P.page.screenshot({ path: path.join(SHOTS, 'live-reliable-viewer-offline.png') });
      await P.page.setOfflineMode(false);
      assert.ok(await waitFor(async () => !(await P.page.$('[data-testid=live-viewer-offline]')), 5000), 'message goes when back online');
      assert.ok(await waitFor(() => videoMoving(P.page), 30000), 'viewer video moving again');

      // 5. Host loses the internet: clear message, the live is NOT ended; back online.
      await H.page.setOfflineMode(true);
      assert.ok(await waitFor(async () => (await hostConn(H.page)) === 'offline', 5000), 'host: "No internet" message');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-reliable-host-offline.png') });
      await sleep(3000);
      await H.page.setOfflineMode(false);
      assert.ok(await waitFor(async () => (await hostConn(H.page)) === '', 30000), `host message goes\n${H.logs.slice(-8).join('\n')}`);
      assert.ok(/End Live/.test(await bodyText(H.page)), `the studio is still on screen\n${H.logs.slice(-8).join('\n')}`);
      assert.deepEqual(H.errors, [], 'no page errors on the host');
      assert.equal((await fsRead('lives', host.uid)).status, 'live', 'still live');

      // 6. The camera stops by itself (another app took it): host sees it and turns it back on; viewers get video again.
      await H.page.evaluate(() => {
        const track = document.querySelector('video:not([data-testid=live-blur-fill])')?.srcObject?.getVideoTracks()[0];
        track.stop(); track.dispatchEvent(new Event('ended')); // what the browser does when another app takes the camera
      });
      assert.ok(await waitFor(async () => Boolean(await H.page.$('[data-testid=live-device-lost]')), 5000), 'host: "Your camera stopped"');
      assert.match(await H.page.$eval('[data-testid=live-device-lost]', el => el.innerText), /camera stopped[\s\S]*Turn camera back on/i);
      assert.ok(await H.page.evaluate(() => { const button = document.querySelector('[data-testid=live-device-restore]'); button?.click(); return Boolean(button); }), 'the "Turn camera back on" button');
      assert.ok(await waitFor(async () => !(await H.page.$('[data-testid=live-device-lost]')), 10000), 'camera back');
      assert.ok(await waitFor(() => H.page.evaluate(() => document.querySelector('video:not([data-testid=live-blur-fill])')?.srcObject?.getVideoTracks()[0]?.readyState === 'live'), 5000), 'a live camera track');
      await sleep(2000);
      const videoState = page => page.evaluate(() => [...document.querySelectorAll('video')].map(v => `${v.videoWidth}x${v.videoHeight} t=${v.currentTime.toFixed(1)} rs=${v.readyState} src=${Boolean(v.srcObject)} tracks=${v.srcObject?.getTracks().map(t => `${t.kind}:${t.readyState}:${t.enabled}:${t.muted}`).join(',')}`).join(' | '));
      for (const side of [P, D]) assert.ok(await waitFor(() => videoMoving(side.page), 20000), `viewers see the new camera\nviewer: ${await videoState(side.page)}\nhost: ${await videoState(H.page)}\nhost logs:\n${H.logs.slice(-10).join('\n')}\nviewer logs:\n${side.logs.slice(-8).join('\n')}`);

      // 7. LiveKit goes down (crash) and comes back: the host returns to the same live, viewers see video again.
      livekit.kill('SIGKILL');
      assert.ok(await waitFor(async () => ['reconnecting', 'rejoining'].includes(await hostConn(H.page)), 30000), 'host: "Reconnecting"');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-reliable-host-reconnecting.png') });
      await sleep(4000);
      await startLiveKit();
      assert.ok(await waitFor(async () => (await hostConn(H.page)) === '', 90000), `host back on air\n${H.logs.slice(-10).join('\n')}`);
      assert.equal((await fsRead('lives', host.uid)).streamId, streamId, 'the SAME live');
      for (const side of [P, D]) assert.ok(await waitFor(() => videoMoving(side.page), 90000), `viewer sees video again\n${(await bodyText(side.page)).slice(0, 300)}\n${side.logs.slice(-8).join('\n')}`);
      assert.ok(!(/Live Ended/.test(await bodyText(P.page))), 'never shown as ended');

      // 8. End: viewers see Live Ended.
      await clickText(H.page, /^End Live$/);
      await sleep(700);
      // The confirm box's own "End Live" (the last one on the screen).
      assert.ok(await H.page.evaluate(() => { const buttons = [...document.querySelectorAll('button')].filter(b => /^End Live$/i.test(b.innerText.trim()) && b.offsetParent); buttons.at(-1)?.click(); return buttons.length >= 2; }), 'End Live? asked');
      assert.ok(await waitFor(async () => (await fsRead('lives', host.uid))?.status === 'ended', 15000), 'the live is ended');
      for (const side of [P, D]) assert.ok(await waitFor(async () => /Live Ended/.test(await bodyText(side.page)), 20000), 'viewers see Live Ended');
      for (const side of [H, P, D]) assert.deepEqual(side.errors, [], 'no page errors');
    } finally {
      for (const side of [H, P, D]) await side.browser.close();
    }
  });
});
