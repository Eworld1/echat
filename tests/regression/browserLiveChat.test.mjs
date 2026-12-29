// Echat Live (main Echat) in real browsers: a host goes live through the real Go Live functions (Vercel in
// production, the local stand-in here) and viewers open the live and comment in the real viewer screen.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { RUN } from '../harness/stack.mjs';
import { call, newAccount, resign, sleep, stack, tokenFor, waitFor } from '../harness/client.mjs';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file));
const SHOTS = path.join(RUN, 'screens');
fs.mkdirSync(SHOTS, { recursive: true });
const FS = 'http://127.0.0.1:8085/v1/projects/demo-echat/databases/(default)/documents';
const fsValue = v => (Array.isArray(v) ? { arrayValue: { values: v.map(fsValue) } } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { booleanValue: v } : v === null ? { nullValue: null } : typeof v === 'object' ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fsValue(x)])) } } : { stringValue: String(v) });
/** Set some fields of a Firestore document (the rest stay). */
const fsMerge = async (collection, id, data) => {
  const mask = Object.keys(data).map(key => `updateMask.fieldPaths=${encodeURIComponent(key)}`).join('&');
  const res = await fetch(`${FS}/${collection}/${id}?${mask}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, fsValue(v)])) }) });
  assert.equal(res.status, 200, await res.text());
};
/** A Go Live function, called like the app calls it (same address as the website). */
const liveFn = async (account, route, body) => {
  const res = await fetch(`${stack.webUrl}/api/live/${route}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-firebase-id-token': tokenFor(account), origin: stack.webUrl }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
};

async function openBrowser() {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  const errors = []; const logs = [];
  page.on('pageerror', error => { if (!/fetchDynamicConfig/.test(error.stack || '')) errors.push(error.stack || error.message); });
  page.on('console', message => { if (/warn|error/.test(message.type())) logs.push(`${message.type()}: ${message.text()}`.slice(0, 300)); });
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
    for (const name of ['x-firebase-id-token', 'x-live-auth-token']) if (headers[name]) headers[name] = resign(headers[name]);
    if (headers.authorization?.startsWith('Bearer ey')) headers.authorization = `Bearer ${resign(headers.authorization.slice(7))}`;
    request.continue({ headers });
  });
  return { browser, page, errors, logs };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
async function login(page, who) {
  await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  if (!(await page.$('#echat-login-email'))) await page.evaluate(() => [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent)?.click());
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await waitFor(async () => /what's on your mind/i.test(await bodyText(page)), 25000), `${who.name} logged in`);
  await closePrompts(page);
}

describe('Echat Live chat in real browsers (main Echat)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('viewers comment: shown, saved once, seen by the other viewer at once; offline comment kept, sent once when back', async () => {
    const host = await newAccount('Live Chat Host');
    const viewer = await newAccount('Live Chat Viewer');
    const other = await newAccount('Live Chat Other');
    await fsMerge('users', host.uid, { liveAccess: 'approved', name: host.name, email: host.email });
    const started = await liveFn(host, 'start', { title: 'Comment test live', category: 'Other', location: 'Freetown' });
    assert.equal(started.status, 200, JSON.stringify(started.json));
    const streamId = started.json.live?.id || started.json.stream?.id || started.json.id;
    assert.ok(streamId, JSON.stringify(started.json).slice(0, 300));
    const beat = setInterval(() => void liveFn(host, 'heartbeat', { streamId }).catch(() => {}), 5000);
    const V = await openBrowser(); const W = await openBrowser();
    const openLive = async side => {
      await side.page.goto(`${stack.webUrl}/live/${host.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => Boolean(await side.page.$('input[aria-label="Add a comment"], button[aria-label="Open comments"]')), 25000), `viewer screen open\n${(await bodyText(side.page)).slice(0, 400)}`);
      await sleep(2000);
      if (!(await side.page.$('input[aria-label="Add a comment"]'))) await side.page.click('button[aria-label="Open comments"]');
      await side.page.waitForSelector('input[aria-label="Add a comment"]', { timeout: 8000 });
    };
    const say = async (side, text) => { await side.page.type('input[aria-label="Add a comment"]', text); await side.page.click('button[aria-label="Send comment"]'); };
    const savedTexts = async () => ((await call(viewer, 'GET', `/api/live/${streamId}/comments`)).json?.comments || []).map(c => c.text);
    try {
      await login(V.page, viewer);
      await login(W.page, other);
      await openLive(V); await openLive(W);

      // A viewer comments: shows on their screen, saved once, and the other viewer sees it without refreshing.
      await say(V, 'Hello from the viewer 👋');
      assert.ok(await waitFor(async () => (await savedTexts()).includes('Hello from the viewer 👋'), 10000), `saved\nlogs:\n${V.logs.slice(-10).join('\n')}`);
      assert.ok(await waitFor(async () => (await bodyText(V.page)).includes('Hello from the viewer 👋'), 8000), 'on my screen');
      assert.ok(await waitFor(async () => (await bodyText(W.page)).includes('Hello from the viewer 👋'), 8000), 'the other viewer sees it at once');
      assert.equal(await V.page.$eval('input[aria-label="Add a comment"]', el => el.value), '', 'the box is empty after sending');
      await V.page.screenshot({ path: path.join(SHOTS, 'live-chat-viewer.png') });

      // No internet: the comment is not shown as sent, and the words stay in the box.
      await sleep(2200);
      await W.page.setOfflineMode(true);
      await say(W, 'Written with no internet');
      assert.ok(await waitFor(async () => (await W.page.$eval('input[aria-label="Add a comment"]', el => el.value)) === 'Written with no internet', 15000), 'my words are kept');
      await sleep(1500);
      assert.ok(!(await savedTexts()).includes('Written with no internet'), 'not saved');
      // Back online, Send again: saved once.
      await W.page.setOfflineMode(false);
      await W.page.click('button[aria-label="Send comment"]');
      assert.ok(await waitFor(async () => (await savedTexts()).filter(text => text === 'Written with no internet').length === 1, 15000), 'sent once when back online');
      assert.ok(await waitFor(async () => (await bodyText(V.page)).includes('Written with no internet'), 8000), 'the first viewer sees it');
      await sleep(1500);
      assert.equal((await savedTexts()).filter(text => text === 'Written with no internet').length, 1, 'never twice');
      for (const side of [V, W]) assert.deepEqual(side.errors, [], 'no page errors');
    } finally {
      clearInterval(beat);
      for (const side of [V, W]) await side.browser.close();
    }
  });

  it('stage 2: a moderator sees only allowed actions (server agrees), report a comment, hearts float on other screens, host comments highlighted', async () => {
    const host = await newAccount('Studio Host');
    const mod = await newAccount('Studio Mod');
    const fan = await newAccount('Studio Fan');
    await fsMerge('users', host.uid, { liveAccess: 'approved', name: host.name, email: host.email });
    const started = await liveFn(host, 'start', { title: 'Moderation live', category: 'Other', location: 'Freetown' });
    assert.equal(started.status, 200, JSON.stringify(started.json));
    const streamId = started.json.live?.id || started.json.stream?.id || started.json.id;
    const beat = setInterval(() => void liveFn(host, 'heartbeat', { streamId }).catch(() => {}), 5000);
    const room = (who, action, data = {}) => liveFn(who, 'room', { streamId, action, ...data });
    const M = await openBrowser(); const F = await openBrowser();
    const openLive = async side => {
      await side.page.goto(`${stack.webUrl}/live/${host.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => Boolean(await side.page.$('input[aria-label="Add a comment"], button[aria-label="Open comments"]')), 25000));
      await sleep(2000);
      // The full chat (with the moderator menu and Report) is the comments sheet.
      if (await side.page.$('button[aria-label="Open comments"]')) await side.page.click('button[aria-label="Open comments"]');
      await side.page.waitForSelector('[data-testid=live-chat-pane] input[aria-label="Add a comment"]', { timeout: 8000 });
    };
    const lineWith = (side, words) => side.page.evaluate(text => Boolean([...document.querySelectorAll('[data-testid=live-comment]')].find(el => el.innerText.includes(text))), words);
    const clickIn = (side, words, testId) => side.page.evaluate((text, id) => { const line = [...document.querySelectorAll('[data-testid=live-comment]')].find(el => el.innerText.includes(text)); const button = line?.parentElement.querySelector(`[data-testid=${id}]`); button?.click(); return Boolean(button); }, words, testId);
    try {
      // The host makes a moderator who may only delete. The server refuses the rest.
      assert.equal((await room(host, 'cohost-add', { userId: mod.uid, perms: ['delete'] })).status, 200);
      assert.equal((await room(mod, 'pin', { commentId: 'x' })).status, 403, 'pin not allowed');
      assert.equal((await room(mod, 'slow-mode', { seconds: 5 })).status, 403, 'slow mode not allowed');
      assert.equal((await room(mod, 'chat-settings', { emojiOnly: true })).status, 403, 'filters not allowed');
      assert.equal((await room(fan, 'cohost-add', { userId: fan.uid })).status, 403, 'only the host makes moderators');
      assert.equal((await room(host, 'cohost-add', { userId: 'a.b' })).status, 400, 'odd ids refused');

      await login(M.page, mod); await login(F.page, fan);
      await openLive(M); await openLive(F);
      assert.equal((await call(fan, 'POST', `/api/live/${streamId}/comments`, { text: 'Fan here 👋', clientId: 'stage2-fan-01' })).status, 200);
      await call(host, 'POST', `/api/live/${streamId}/comments`, { text: 'Welcome from the host', clientId: 'stage2-host-1' });
      assert.ok(await waitFor(() => lineWith(M, 'Fan here 👋'), 10000));
      assert.ok(await waitFor(async () => M.page.evaluate(() => [...document.querySelectorAll('[data-testid=live-comment][data-host=true]')].some(el => el.innerText.includes('Welcome from the host'))), 10000), 'host comment highlighted');

      // The moderator's menu on the fan's comment: Delete and Report only.
      assert.ok(await clickIn(M, 'Fan here', 'live-mod-menu'), 'moderator menu button');
      await M.page.waitForSelector('[data-testid=live-mod-delete]', { timeout: 5000 });
      const menu = await M.page.evaluate(() => ['live-mod-pin', 'live-mod-delete', 'live-mod-timeout', 'live-mod-block', 'live-comment-report'].filter(id => document.querySelector(`[data-testid=${id}]`)));
      assert.deepEqual(menu, ['live-mod-delete', 'live-comment-report'], 'only what the host allowed');
      await M.page.screenshot({ path: path.join(SHOTS, 'live-mod-menu.png') });
      // The host allows pinning too: the moderator gets Pin (live, no reload).
      assert.equal((await room(host, 'mod-perms', { userId: mod.uid, perms: ['delete', 'pin'] })).status, 200);
      assert.ok(await waitFor(async () => Boolean(await M.page.$('[data-testid=live-mod-pin]')), 10000), 'Pin appears');
      await M.page.click('[data-testid=live-mod-delete]');
      assert.ok(await waitFor(async () => !(await lineWith(F, 'Fan here 👋')), 10000), 'deleted for the fan too');

      // The fan reports the moderator's comment (marked Mod).
      await call(mod, 'POST', `/api/live/${streamId}/comments`, { text: 'Mod message', clientId: 'stage2-mod-01' });
      assert.ok(await waitFor(() => lineWith(F, 'Mod message'), 10000));
      assert.match(await F.page.$eval('[data-testid=live-comment-mod]', el => el.innerText), /Mod/i, 'the moderator is marked');
      assert.ok(await clickIn(F, 'Mod message', 'live-comment-report'), 'report button');
      await F.page.waitForSelector('[data-testid=live-report-reason]', { timeout: 5000 });
      await F.page.$$eval('[data-testid=live-report-reason]', items => items[0].click());
      assert.ok(await waitFor(async () => /The Echat team will look at it/.test(await bodyText(F.page)), 8000), 'report sent');

      // Hearts: the fan double-taps the video; they float on the moderator's screen.
      await F.page.evaluate(() => { const pane = document.querySelector('[data-testid=live-video-pane]'); pane.click(); pane.click(); });
      assert.ok(await waitFor(async () => (await M.page.$$('[data-testid=live-floating-reaction]')).length > 0, 8000), 'hearts float on another screen');
      for (const side of [M, F]) assert.deepEqual(side.errors, [], 'no page errors');
    } finally {
      clearInterval(beat);
      for (const side of [M, F]) await side.browser.close();
    }
  });
});
