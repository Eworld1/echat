// Shared helpers for Echat Live browser tests with a real LiveKit on this computer (main Echat Go Live).
// Same steps as browserLiveReliability.test.mjs: Chrome with a fake camera, the app's sign-in tokens re-signed for
// the test servers, and the Go Live answers pointed at the local LiveKit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { RUN } from './stack.mjs';
import { FAKE_LIVEKIT_KEYS, FORWARD_FILE } from './fakeLiveKit.mjs';
import { call, platformAdmin, resign, sleep, stack, tokenFor, waitFor } from './client.mjs';

export const FS = 'http://127.0.0.1:8085/v1/projects/demo-echat/databases/(default)/documents';
const fsValue = v => (Array.isArray(v) ? { arrayValue: { values: v.map(fsValue) } } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { booleanValue: v } : v === null ? { nullValue: null } : typeof v === 'object' ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fsValue(x)])) } } : { stringValue: String(v) });
const fromValue = v => (v == null ? undefined : 'integerValue' in v ? Number(v.integerValue) : 'doubleValue' in v ? v.doubleValue : 'booleanValue' in v ? v.booleanValue : 'stringValue' in v ? v.stringValue : 'nullValue' in v ? null : 'mapValue' in v ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, fromValue(x)])) : 'arrayValue' in v ? (v.arrayValue.values || []).map(fromValue) : undefined);
/** Write fields of a Firestore emulator doc (path may hold sub-collections: liveStreams/x/viewers). */
export const fsMerge = async (collection, id, data) => {
  const mask = Object.keys(data).map(key => `updateMask.fieldPaths=${encodeURIComponent(key)}`).join('&');
  const res = await fetch(`${FS}/${collection}/${id}?${mask}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, fsValue(v)])) }) });
  assert.equal(res.status, 200, await res.text());
};
/**
 * The app's own database (follows, Echat-wide blocks). The same as FS unless ECHAT_TEST_APP_DB runs the tests
 * with production's two databases (lives in (default), the app's data in a named one).
 */
export const FS_APP = `http://127.0.0.1:8085/v1/projects/demo-echat/databases/${encodeURIComponent(process.env.ECHAT_TEST_APP_DB || '(default)')}/documents`;
/** Write where the APP writes it (a follow from the Follow button, a block from Settings). */
export const fsMergeApp = async (collection, id, data) => {
  if (FS_APP === FS) return fsMerge(collection, id, data);
  const mask = Object.keys(data).map(key => `updateMask.fieldPaths=${encodeURIComponent(key)}`).join('&');
  const res = await fetch(`${FS_APP}/${collection}/${id}?${mask}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, fsValue(v)])) }) });
  assert.equal(res.status, 200, await res.text());
};
export const fsRead = async (collection, id) => {
  const res = await fetch(`${FS}/${collection}/${id}`, { headers: { authorization: 'Bearer owner' } });
  if (res.status !== 200) return null;
  return fromValue({ mapValue: (await res.json()) });
};
/** Read from the app's own database (Live-tab notices, reports, follows). */
export const fsReadApp = async (collection, id) => {
  const res = await fetch(`${FS_APP}/${collection}/${id}`, { headers: { authorization: 'Bearer owner' } });
  if (res.status !== 200) return null;
  return fromValue({ mapValue: (await res.json()) });
};
/** Call a Go Live function (Vercel in production, the local stand-in here). GET when there is no body. */
export const liveFn = async (account, route, body) => {
  const res = await fetch(`${stack.webUrl}/api/live/${route}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(account ? { 'x-firebase-id-token': tokenFor(account) } : {}), origin: stack.webUrl }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
};
export const goLive = async (host, title) => {
  await fsMerge('users', host.uid, { liveAccess: 'approved', name: host.name, email: host.email });
  const started = await liveFn(host, 'start', { title, category: 'Other', location: 'Freetown' });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  return started.json.live.id;
};

export const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file));
export const LIVEKIT = process.env.LIVEKIT_SERVER_BIN || '/Users/hawabah/echat-test-tools/livekit-server';
export const LIVE_BROWSER_SKIP = !stack.webUrl ? 'needs --web' : !CHROME ? 'Chrome not found (set CHROME_PATH)' : !fs.existsSync(LIVEKIT) ? 'local LiveKit not found (set LIVEKIT_SERVER_BIN)' : false;
export const SHOTS = path.join(RUN, 'screens');
fs.mkdirSync(SHOTS, { recursive: true });
export const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
export const DESKTOP = { width: 1366, height: 900 };
const PORT = 7880;
const LIVEKIT_URL = `ws://127.0.0.1:${PORT}`;
const portOpen = port => new Promise(resolve => { const socket = net.connect(port, '127.0.0.1'); socket.on('connect', () => { socket.end(); resolve(true); }); socket.on('error', () => resolve(false)); });

/** Start the local LiveKit and point the Go Live functions at it. Returns stop(). */
export async function startLocalLiveKit() {
  assert.equal(await portOpen(PORT), false, `port ${PORT} is free`);
  const livekit = spawn(LIVEKIT, ['--dev', '--bind', '127.0.0.1', '--node-ip', '127.0.0.1', '--keys', `${FAKE_LIVEKIT_KEYS.LIVEKIT_API_KEY}: ${FAKE_LIVEKIT_KEYS.LIVEKIT_API_SECRET}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  livekit.stdout.on('data', chunk => { log += chunk; });
  livekit.stderr.on('data', chunk => { log += chunk; });
  assert.ok(await waitFor(() => portOpen(PORT), 20000), `local LiveKit started\n${log.slice(-800)}`);
  fs.writeFileSync(FORWARD_FILE, `http://127.0.0.1:${PORT}`);
  return () => { fs.rmSync(FORWARD_FILE, { force: true }); livekit.kill('SIGTERM'); };
}

export async function openBrowser(viewport = PHONE) {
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
    if (url.includes(`:${PORT}/`)) return request.continue();
    const headers = { ...request.headers() };
    const fix = value => { try { return value.split('.').length === 3 ? resign(value) : value; } catch { return value; } };
    for (const name of ['x-firebase-id-token', 'x-live-auth-token']) if (headers[name]) headers[name] = fix(headers[name]);
    if (headers.authorization?.startsWith('Bearer ey')) headers.authorization = `Bearer ${fix(headers.authorization.slice(7))}`;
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
export const bodyText = page => page.evaluate(() => document.body.innerText);
export const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
export const clickText = (page, pattern, root = 'button') => page.evaluate((source, selector) => { const re = new RegExp(source, 'i'); const el = [...document.querySelectorAll(selector)].find(b => re.test(b.innerText.trim()) && b.offsetParent); el?.click(); return Boolean(el); }, pattern.source, root);
export async function login(page, who, logs = []) {
  await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  if (!(await page.$('#echat-login-email'))) await page.evaluate(() => [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent)?.click());
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await waitFor(async () => /what's on your mind/i.test(await bodyText(page)), 25000), `${who.name} logged in\n${(await bodyText(page)).slice(0, 400)}\n${logs.slice(-15).join('\n')}`);
  await closePrompts(page);
}

/** An approved creator (asks for Go Live access, an Echat admin approves) with a full profile in Firestore. */
export async function approveCreator(host) {
  const liveCall = async (account, method, pathname, body) => {
    const session = await call(account, 'POST', '/api/live/auth');
    assert.equal(session.status, 200, JSON.stringify(session.json));
    const res = await fetch(`${stack.apiUrl}${pathname}`, { method, headers: { 'content-type': 'application/json', 'x-user-id': session.json.userId, 'x-firebase-id-token': tokenFor(account), 'x-device-id': `test-${account.uid.slice(0, 12)}`, 'x-live-auth-token': session.json.liveAuthToken }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const asked = await liveCall(host, 'POST', '/api/live/request', { reason: 'Testing Echat Live' });
  assert.equal(asked.status, 201, JSON.stringify(asked.json));
  const approved = await liveCall(await platformAdmin(), 'POST', `/api/admin/live-access/requests/${asked.json.request.id}/review`, { decision: 'approved' });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  const me = (await call(host, 'GET', '/api/auth/me')).json?.user || {};
  const profile = Object.fromEntries(Object.entries(me).filter(([, value]) => value !== undefined && typeof value !== 'function'));
  await fsMerge('users', host.uid, { ...profile, liveAccess: 'approved' });
}

/** From the home page: Go Live → setup (title, Freetown) → GO LIVE NOW → the studio. Returns the streamId. */
/** `onStep(step)` (optional) runs on setup steps 1, 2 and 3, before going on. */
export async function goLiveFromScreen(side, host, title, shot = 'live-golive-fail', onStep = null) {
  const { page, logs } = side;
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=composer-live]')), 25000), 'home with Go Live');
  await closePrompts(page);
  assert.ok(await page.evaluate(() => { const el = [...document.querySelectorAll('[data-testid=composer-live]')].find(item => item.offsetParent); el?.click(); return Boolean(el); }), 'Go Live button');
  assert.ok(await waitFor(async () => Boolean(await page.$('[aria-label="Live title"]')), 20000), 'the Go Live setup opens');
  await page.$eval('[aria-label="Live title"]', el => { el.focus(); el.select(); });
  await page.type('[aria-label="Live title"]', title);
  await closePrompts(page);
  await clickText(page, /^Freetown$/);
  if (onStep) await onStep(1);
  // The full-screen setup: everything else is under Live settings (opened and closed here, like a host checking it).
  assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=live-setup-settings-open]')), 5000), 'Live settings button');
  await page.$eval('[data-testid=live-setup-settings-open]', el => el.click());
  assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=live-setup-settings]')), 5000), 'Live settings open');
  if (onStep) await onStep(2);
  assert.ok(await clickText(page, /^Done$/), 'Done');
  await sleep(300);
  if (onStep) await onStep(3);
  assert.ok(await waitFor(async () => { const go = await page.$('[data-testid=live-setup-go]'); if (!go) return false; await go.click(); return true; }, 10000), 'Go Live');
  const studioOn = await waitFor(async () => Boolean(await page.$('[aria-label="Live Studio"]')), 30000);
  if (!studioOn) await page.screenshot({ path: path.join(SHOTS, `${shot}.png`) });
  assert.ok(studioOn, `the studio is on\n${logs.slice(-12).join('\n')}`);
  const streamId = await waitFor(async () => (await fsRead('lives', host.uid))?.streamId, 10000);
  assert.ok(streamId, 'lives/{host} points at the live');
  return (await fsRead('lives', host.uid)).streamId;
}
