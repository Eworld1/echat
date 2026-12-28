// Echat Chat: live comments fade away after 8 quiet seconds (display only), with REAL video through a LiveKit server
// on this computer (skipped when LIVEKIT_SERVER_BIN is not there). Nothing leaves this computer.
// Four phones: the broadcaster, a friend put on camera (guest), a viewer, and someone without an account. Each of
// the three who can comment writes one: it shows on every phone and fades after about 8 seconds. Many at once all
// show. After a fade, a new comment brings back only the newest few (old ones do not come back by themselves); a tap
// brings everything back without opening a comment. Leaving and coming back leaves one timer, never two. At the end
// every comment is still on the server and the summary counts them all: nothing was deleted.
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

// The comment list on each kind of phone (signed in, or watching without an account).
const SIGNED_IN = { list: '[data-testid=live-comments]', item: '[data-testid=live-comment]' };
const VISITOR = { list: '[data-testid=guest-live-comments]', item: '[data-testid=guest-live-comment]' };
const listState = (page, kind) => page.evaluate(({ list, item }) => {
  const box = document.querySelector(list);
  if (!box) return null;
  return { faded: box.dataset.faded, opacity: getComputedStyle(box).opacity, transition: getComputedStyle(box).transitionDuration, texts: [...box.querySelectorAll(item)].map(el => el.innerText) };
}, kind);
const fadeTimers = page => page.evaluate(() => window.__liveCommentFadeTimers || 0);
const say = async (page, words) => { await page.type('[data-testid=live-comment-input]', words); await page.keyboard.press('Enter'); };

/** The comment shows on this phone, stays a while, then fades (about 8 seconds after it arrived); still in the list. */
async function showsThenFades(page, kind, words) {
  assert.ok(await waitFor(async () => { const state = await listState(page, kind); return state && state.faded === 'false' && state.texts.some(text => text.includes(words)); }, 15000), `"${words}" shows`);
  const seenAt = Date.now();
  await sleep(5500);
  assert.equal((await listState(page, kind)).faded, 'false', `"${words}" still showing after 5.5 seconds`);
  assert.ok(await waitFor(async () => (await listState(page, kind)).faded === 'true', 9000), `"${words}" fades`);
  const after = Date.now() - seenAt;
  await sleep(1600); // the fade itself takes 1.2 seconds
  const state = await listState(page, kind);
  return { after, opacity: state.opacity, transition: state.transition, kept: state.texts.some(text => text.includes(words)) };
}

describe('Echat Chat: live comments fade after 8 quiet seconds (real video, local LiveKit)', { skip: SKIP }, () => {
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

  it('host, guest on camera, viewer and visitor: show, fade after 8 s, many at once, newest come back, nothing deleted, one timer', async () => {
    const host = await newAccount('Fade Host');
    const gina = await newAccount('Fade Gina');
    const ama = await newAccount('Fade Ama');
    const H = await openBrowser(); const G = await openBrowser(); const A = await openBrowser(); const V = await openBrowser();
    const sides = [H, G, A, V];
    const everyone = [[H, SIGNED_IN, 'host'], [G, SIGNED_IN, 'guest'], [A, SIGNED_IN, 'viewer'], [V, VISITOR, 'visitor']];
    const sent = [];
    try {
      await login(H.page, host); await login(G.page, gina); await login(A.page, ama);

      // Go live from Chats ⋮: Link access + "Let people without Echat watch".
      await click(H.page, '[data-testid=header-more]');
      await H.page.waitForSelector('[data-testid=menu-go-live]', { timeout: 5000 });
      await click(H.page, '[data-testid=menu-go-live]');
      assert.ok(await waitFor(async () => (await H.page.$eval('[data-testid=menu-live-preview]', el => el.dataset.ready).catch(() => '')) === 'true', 15000), 'preview');
      await click(H.page, '[data-testid=menu-live-audience-link]');
      await click(H.page, '[data-testid=live-guests-switch]');
      await click(H.page, '[data-testid=menu-live-go]');
      assert.ok(await waitFor(() => videoMoving(H.page, '[data-testid=live-video]'), 30000), 'live');
      const liveId = (await call(host, 'GET', '/api/live-connect')).json.lives.find(item => item.host.id === host.uid)?.id;
      assert.ok(liveId);
      const link = `${stack.webUrl}/chat/live/${liveId}`;

      // Gina and Ama open the link (signed in); the visitor watches without an account.
      for (const side of [G, A]) {
        await side.page.goto(link, { waitUntil: 'domcontentloaded' });
        assert.ok(await waitFor(() => videoMoving(side.page, '[data-testid=live-video]'), 30000), `watching\n${side.logs.slice(-6).join('\n')}`);
      }
      assert.ok(await waitFor(async () => (await viewers(H.page)) === 2, 10000), '2 watching');
      // Gina on camera (the broadcaster asks, she says yes): her comments are a guest's.
      assert.ok((await call(host, 'POST', `/api/live-connect/${liveId}/guest/ask`, { userId: gina.uid })).status < 300);
      const yes = await call(gina, 'POST', `/api/live-connect/${liveId}/guest/answer`, { accept: true });
      assert.ok(yes.status < 300, JSON.stringify(yes.json));
      await V.page.goto(link, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => Boolean(await V.page.$('[data-testid=live-link-guest]')), 20000), '"Watch without an account"');
      await click(V.page, '[data-testid=live-link-guest]');
      assert.ok(await waitFor(() => videoMoving(V.page, '[data-testid=guest-live-video]'), 30000), `the visitor watches\n${V.logs.slice(-6).join('\n')}`);

      // 1-3. The broadcaster, the guest on camera and the viewer each comment (typed in the comment box).
      for (const [writer, words] of [[H, 'Hello from the host'], [G, 'Hello from the guest on camera'], [A, 'Hello from a viewer']]) {
        await say(writer.page, words);
        sent.push(words);
        const results = await Promise.all(everyone.map(([side, kind]) => showsThenFades(side.page, kind, words)));
        results.forEach((result, index) => {
          const who = everyone[index][2];
          assert.ok(result.after >= 6500 && result.after <= 11000, `${who}: faded ${result.after} ms after "${words}" arrived (about 8000)`);
          assert.equal(result.opacity, '0', `${who}: faded out completely`);
          assert.equal(result.transition, '1.2s', `${who}: a smooth 1.2 second fade, not a jump`);
          assert.ok(result.kept, `${who}: "${words}" is still in the list (hidden, not deleted)`);
        });
      }
      const roles = (await call(host, 'GET', `/api/live-connect/${liveId}/comments?after=0`)).json.comments.map(item => `${item.role}:${item.text}`);
      assert.deepEqual(roles, ['host:Hello from the host', 'guest:Hello from the guest on camera', 'viewer:Hello from a viewer'], 'host, guest and viewer comments');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-comments-faded-host.png') });

      // 4. Many at once (three people, two each, together): every one shows, once, in order, on every phone.
      const rapid = ['Fast 1', 'Fast 2', 'Fast 3', 'Fast 4', 'Fast 5', 'Fast 6'];
      await Promise.all([[host, 0], [gina, 1], [ama, 2]].map(async ([who, n]) => {
        for (const index of [n, n + 3]) assert.ok((await call(who, 'POST', `/api/live-connect/${liveId}/comments`, { clientId: `fade-rapid-${index}`, text: rapid[index] })).status < 300);
      }));
      sent.push(...rapid);
      for (const [side, kind, who] of everyone) {
        assert.ok(await waitFor(async () => { const state = await listState(side.page, kind); return state.faded === 'false' && rapid.every(words => state.texts.filter(text => text.includes(words)).length === 1); }, 15000), `${who}: all 6 fast comments show, once each`);
      }
      const order = (await listState(H.page, SIGNED_IN)).texts.map(text => rapid.findIndex(words => text.includes(words))).filter(index => index >= 0);
      const serverOrder = (await call(host, 'GET', `/api/live-connect/${liveId}/comments?after=0`)).json.comments.map(item => rapid.indexOf(item.text)).filter(index => index >= 0);
      assert.deepEqual(order, serverOrder, 'in the order the server got them');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-comments-rapid-host.png') });

      // 5. Quiet: all fade. Then one new comment: it shows with the newest few; the old ones stay away.
      for (const [side, kind, who] of everyone) assert.ok(await waitFor(async () => (await listState(side.page, kind)).faded === 'true', 15000), `${who}: faded`);
      await say(A.page, 'Back after the quiet');
      sent.push('Back after the quiet');
      for (const [side, kind, who] of everyone) {
        assert.ok(await waitFor(async () => { const state = await listState(side.page, kind); return state.faded === 'false' && state.texts.some(text => text.includes('Back after the quiet')); }, 15000), `${who}: the new comment brings the list back`);
        await sleep(400);
        const { texts, opacity } = await listState(side.page, kind);
        assert.equal(opacity, '1', `${who}: shown again`);
        assert.equal(texts.length, 3, `${who}: the newest few only (${texts.join(' | ')})`);
        assert.ok(texts[2].includes('Back after the quiet') && texts[1].includes(rapid[serverOrder[5]]) && texts[0].includes(rapid[serverOrder[4]]), `${who}: the new one and the two before it`);
        assert.ok(!texts.some(text => text.includes('Hello from')), `${who}: old comments do not come back by themselves`);
      }
      await V.page.screenshot({ path: path.join(SHOTS, 'live-comments-back-visitor.png') });

      // A tap on the faded comments brings everything back (history is still there) without opening a comment.
      assert.ok(await waitFor(async () => (await listState(H.page, SIGNED_IN)).faded === 'true', 15000), 'faded again');
      const box = await (await H.page.$(`${SIGNED_IN.list} ${SIGNED_IN.item}`)).boundingBox();
      await H.page.mouse.click(box.x + 10, box.y + box.height / 2);
      assert.ok(await waitFor(async () => (await listState(H.page, SIGNED_IN)).faded === 'false', 3000), 'the tap shows them');
      assert.equal((await listState(H.page, SIGNED_IN)).texts.length, sent.length, 'every comment is back in the list');
      await sleep(400);
      assert.equal(await H.page.$('[data-testid=live-action-pin]'), null, 'the tap did not open a comment');
      // Now visible: a tap opens the comment as before (pin / delete / report still work).
      await sleep(300);
      const newest = await (await H.page.$$(`${SIGNED_IN.list} ${SIGNED_IN.item}`)).pop().boundingBox();
      await H.page.mouse.click(newest.x + 10, newest.y + newest.height / 2);
      assert.ok(await waitFor(async () => Boolean(await H.page.$('[data-testid=live-action-pin]')), 3000), 'comment actions open');
      await H.page.evaluate(() => document.querySelector('[role=dialog] button[aria-label="Close"]')?.click());

      // 8. Ama leaves (no timer left behind) and comes back: one timer, and it still fades after about 8 seconds.
      for (const [side, , who] of everyone) assert.ok((await fadeTimers(side.page)) <= 1, `${who}: one timer at most`);
      await click(A.page, '[data-testid=live-close]');
      assert.ok(await waitFor(async () => !(await A.page.$(SIGNED_IN.list)), 10000), 'Ama left');
      assert.equal(await fadeTimers(A.page), 0, 'no timer left after leaving');
      await A.page.goto(link, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => videoMoving(A.page, '[data-testid=live-video]'), 30000), 'Ama is back');
      await say(H.page, 'Welcome back Ama');
      sent.push('Welcome back Ama');
      const again = await showsThenFades(A.page, SIGNED_IN, 'Welcome back Ama');
      assert.ok(again.after >= 6500 && again.after <= 11000, `after coming back: faded after ${again.after} ms`);
      for (const [side, , who] of everyone) assert.ok((await fadeTimers(side.page)) <= 1, `${who}: still one timer at most`);
      assert.ok(await waitFor(async () => (await fadeTimers(A.page)) === 0, 3000), 'and none waiting once faded');

      // 6-7. Nothing deleted: every comment is still on the server, and the summary counts them all.
      const stored = (await call(host, 'GET', `/api/live-connect/${liveId}/comments?after=0`)).json.comments;
      assert.deepEqual(stored.map(item => item.text).sort(), [...sent].sort(), 'every comment is still saved');
      assert.ok(stored.every(item => item.text), 'none emptied');
      await click(H.page, '[data-testid=live-end]');
      await H.page.waitForSelector('[data-testid=live-end-confirm]', { timeout: 5000 });
      await click(H.page, '[data-testid=live-end-confirm]');
      assert.ok(await waitFor(async () => Boolean(await H.page.$('[data-testid=live-summary]')), 20000), 'summary');
      assert.equal(await H.page.$eval('[data-testid=summary-comments]', el => el.innerText), String(sent.length), `the summary counts all ${sent.length} comments`);
      for (const side of sides) assert.deepEqual(side.errors, [], 'no page errors');
    } finally {
      for (const side of sides) await side.browser.close();
    }
  });
});
