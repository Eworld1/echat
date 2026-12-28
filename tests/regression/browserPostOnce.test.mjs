// One tap = one post, in a real browser (Echat Home, phone size). Nothing leaves this computer.
// 1) Post tapped 5 times quickly: one post. 2) No internet when posting: the post shows at once, survives a
// refresh, and is saved once when the internet is back. 3) Photo post refreshed during the upload: one post,
// the photo uploaded once. 4) Delete a post that is not saved yet: gone at once, never comes back.
// 5) Delete a saved post offline: gone at once (no "are you sure?"), stays gone after a refresh, deleted when online.
// 6) Comment offline: shows at once, survives a refresh, saved once when online.
// Never on screen: "Posting…", a percentage, "Posting failed", "Tap to Retry".
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import puppeteer from 'puppeteer-core';
import { RUN } from '../harness/stack.mjs';
import { call, newAccount, resign, sleep, stack, waitFor } from '../harness/client.mjs';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file));
const SHOTS = path.join(RUN, 'screens');
const FILES = path.join(RUN, 'post-once-files');
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(FILES, { recursive: true });
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };

function png(width, height, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set([r, g, b], y * (width * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const GREEN = png(120, 90, [20, 150, 60]);
fs.writeFileSync(path.join(FILES, 'sunset.png'), png(160, 120, [220, 120, 40]));

/** net.blockPosts: new posts can't reach the server (no internet). net.holdUploads: photo uploads never answer. */
async function openBrowser() {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  const page = await browser.newPage();
  await page.setViewport(PHONE);
  const errors = [];
  const net = { blockPosts: false, blockDeletes: false, blockComments: false, holdUploads: false, uploadsDone: 0, held: 0, postCalls: 0, deleteCalls: 0, commentCalls: 0 };
  // Firebase Analytics can't reach Google here (outside requests are blocked on purpose): only those are ignored.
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
  });
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = request.url();
    const cors = { 'access-control-allow-origin': '*' };
    if (url.startsWith('https://api.cloudinary.com/')) {
      if (request.method() === 'OPTIONS') return request.respond({ status: 204, headers: { ...cors, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' } });
      if (net.holdUploads) { net.held += 1; return; } // never answers (very slow network)
      net.uploadsDone += 1;
      return request.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ secure_url: `https://res.cloudinary.com/gcsxnba1/image/upload/v1/echat/test/once-${net.uploadsDone}.png`, resource_type: 'image' }) });
    }
    if (url.startsWith('https://res.cloudinary.com/')) return request.respond({ status: 200, contentType: 'image/png', headers: cors, body: GREEN });
    if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
    if (request.method() === 'POST' && new URL(url).pathname === '/api/posts') {
      net.postCalls += 1;
      if (net.blockPosts) return request.abort('internetdisconnected');
    }
    if (request.method() === 'DELETE' && new URL(url).pathname.startsWith('/api/posts/')) {
      net.deleteCalls += 1;
      if (net.blockDeletes) return request.abort('internetdisconnected');
    }
    if (request.method() === 'POST' && /^\/api\/posts\/[^/]+\/comment$/.test(new URL(url).pathname)) {
      net.commentCalls += 1;
      if (net.blockComments) return request.abort('internetdisconnected');
    }
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  return { browser, page, errors, net };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
const setValue = (page, selector, value) => page.$eval(selector, (input, v) => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, v); input.dispatchEvent(new Event('input', { bubbles: true })); }, value);
async function login(page, who) {
  await page.goto(`${stack.webUrl}/`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  if (!(await page.$('#echat-login-email'))) await page.evaluate(() => { const el = [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent); el?.click(); });
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await page.waitForSelector('[data-testid=composer-open]', { timeout: 25000 }), `${who.name} sees Home`);
  await closePrompts(page);
}
/** Cards on screen with these words (waiting ones and saved ones). */
const cardsWith = (page, text) => page.evaluate(words => [...document.querySelectorAll('[data-testid=pending-post], [id^="post-post_"]')].filter(card => card.innerText.includes(words)).length, text);
const savedCount = async (who, text) => ((await call(who, 'GET', '/api/posts')).json.posts || []).filter(post => post.content === text).length;
const noWriteUps = async page => {
  const text = await bodyText(page);
  for (const word of [/Posting…/, /Posting\.\.\./, /Posting failed/i, /Tap to Retry/i, /Keep E-Chat open/i]) assert.ok(!word.test(text), `nothing like ${word} on screen`);
  const cards = await page.$$eval('[data-testid=pending-post]', items => items.map(item => item.innerText).join('\n'));
  assert.ok(!/\d+%/.test(cards) && !(await page.$('[data-testid=pending-post] [role=progressbar]')), 'no percentage or progress line');
};
async function writePost(page, text, tapTimes = 1) {
  await page.click('[data-testid=composer-open]');
  await page.waitForSelector('[data-testid=composer-text]', { timeout: 8000 });
  await setValue(page, '[data-testid=composer-text]', text);
  await page.evaluate(times => { const button = document.querySelector('[data-testid=composer-post]'); for (let i = 0; i < times; i++) button.click(); }, tapTimes);
}

describe('Echat Home: one tap = one post, silent background posting (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('5 quick taps, no internet + refresh, refresh during a photo upload, delete before it is saved', async () => {
    const me = await newAccount('Once Poster');
    const { browser, page, errors, net } = await openBrowser();
    try {
      await login(page, me);

      // 1) Post tapped 5 times quickly: the composer closes, the post is at the top at once, and only one is saved.
      const five = `Five quick taps ${Date.now()}`;
      await writePost(page, five, 5);
      assert.ok(await waitFor(async () => (await cardsWith(page, five)) >= 1, 3000), 'the post shows straight away');
      assert.equal(await page.$('[data-testid=composer-text]'), null, 'the composer closed');
      assert.ok(await waitFor(async () => (await savedCount(me, five)) === 1, 15000), 'saved');
      await sleep(2500);
      assert.equal(await savedCount(me, five), 1, 'exactly one post saved');
      assert.equal(await cardsWith(page, five), 1, 'exactly one post on screen');
      await noWriteUps(page);

      // 2) No internet: the post still shows at once, with no "Posting…" or failure card, and survives a refresh.
      net.blockPosts = true;
      const offline = `Written offline ${Date.now()}`;
      await writePost(page, offline);
      assert.ok(await waitFor(async () => (await cardsWith(page, offline)) === 1, 3000), 'shows at once, offline');
      assert.ok(await waitFor(async () => net.postCalls >= 4, 15000), 'it kept trying quietly');
      await noWriteUps(page);
      await page.screenshot({ path: path.join(SHOTS, 'post-once-offline-phone.png') });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid=composer-open]', { timeout: 25000 });
      assert.ok(await waitFor(async () => (await cardsWith(page, offline)) === 1, 8000), 'still there after a refresh');
      assert.equal(await savedCount(me, offline), 0, 'not saved while offline');
      // Internet back: saved once, with the same id, and shown once.
      net.blockPosts = false;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      assert.ok(await waitFor(async () => (await savedCount(me, offline)) === 1, 15000), 'saved when the internet came back');
      assert.ok(await waitFor(async () => (await cardsWith(page, offline)) === 1 && !(await page.$('[data-testid=pending-post]')), 8000), 'one post, the saved one');
      const offlinePost = ((await call(me, 'GET', '/api/posts')).json.posts || []).find(post => post.content === offline);
      assert.match(offlinePost.id, /^post_[0-9a-f]{32}$/, 'saved under the id made when Post was tapped');

      // 3) Photo post, refreshed while the photo is still uploading: one post, the photo uploaded once.
      net.holdUploads = true;
      const photo = `Sunset photo ${Date.now()}`;
      const [chooser] = await Promise.all([page.waitForFileChooser(), page.evaluate(() => document.querySelector('[data-testid=composer-photo]').click())]);
      await chooser.accept([path.join(FILES, 'sunset.png')]);
      await page.waitForSelector('[data-testid=composer-text]', { timeout: 8000 });
      await setValue(page, '[data-testid=composer-text]', photo);
      await page.click('[data-testid=composer-post]');
      assert.ok(await waitFor(async () => (await cardsWith(page, photo)) === 1, 3000), 'photo post shows at once');
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=pending-post] img[src^="blob:"]')), 3000), 'with the photo from the phone');
      assert.ok(await waitFor(async () => net.held >= 1, 10000), 'upload started (and hangs)');
      await page.reload({ waitUntil: 'domcontentloaded' });
      net.holdUploads = false;
      await page.waitForSelector('[data-testid=composer-open]', { timeout: 25000 });
      assert.ok(await waitFor(async () => (await savedCount(me, photo)) === 1, 20000), 'saved after the refresh');
      await sleep(2500);
      assert.equal(await savedCount(me, photo), 1, 'one photo post');
      assert.equal(net.uploadsDone, 1, 'the photo was uploaded once');
      const photoPost = ((await call(me, 'GET', '/api/posts')).json.posts || []).find(post => post.content === photo);
      assert.equal((photoPost.mediaUrls || []).length, 1);
      assert.ok(photoPost.mediaUrls[0].startsWith('https://res.cloudinary.com/'), 'the saved post has the uploaded link, never a phone-only blob: link');
      assert.ok(await waitFor(async () => (await cardsWith(page, photo)) === 1, 8000), 'shown once');

      // 4) Delete before it is saved: gone at once, never saved, not back after a refresh.
      net.blockPosts = true;
      const gone = `Changed my mind ${Date.now()}`;
      await writePost(page, gone);
      assert.ok(await waitFor(async () => (await cardsWith(page, gone)) === 1, 3000));
      await page.evaluate(() => document.querySelector('[data-testid=pending-post] button[aria-label="Post options"]').click());
      await page.click('[data-testid=pending-post-delete]');
      assert.equal(await cardsWith(page, gone), 0, 'gone at once, no "are you sure?"');
      net.blockPosts = false;
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid=composer-open]', { timeout: 25000 });
      await sleep(4000);
      assert.equal(await cardsWith(page, gone), 0, 'not back after a refresh');
      assert.equal(await savedCount(me, gone), 0, 'never saved');

      // 5) Delete a saved post with no internet: gone at once (no "are you sure?"), still gone after a refresh,
      // and deleted on the server when the internet is back.
      const doomed = `Delete me offline ${Date.now()}`;
      await writePost(page, doomed);
      assert.ok(await waitFor(async () => (await savedCount(me, doomed)) === 1, 15000), 'saved first');
      const doomedId = ((await call(me, 'GET', '/api/posts')).json.posts || []).find(post => post.content === doomed).id;
      assert.ok(await page.waitForSelector(`#post-${doomedId}`, { timeout: 8000 }), 'the saved post is on screen');
      net.blockDeletes = true;
      await page.evaluate(id => document.querySelector(`#post-${id} button[aria-label="Post options"]`).click(), doomedId);
      await page.evaluate(() => [...document.querySelectorAll('[role=menuitem]')].find(item => item.innerText.trim() === 'Delete post').click());
      assert.equal(await cardsWith(page, doomed), 0, 'gone at once');
      assert.ok(!/Delete this post\?|can't be undone|Deleting/i.test(await bodyText(page)), 'no confirmation or "Deleting…" write-up');
      assert.ok(await waitFor(async () => net.deleteCalls >= 1, 8000), 'the delete was sent (and failed: no internet)');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid=composer-open]', { timeout: 25000 });
      await sleep(3000);
      assert.equal(await cardsWith(page, doomed), 0, 'still gone after a refresh');
      assert.equal(await savedCount(me, doomed), 1, 'not deleted on the server yet (offline)');
      net.blockDeletes = false;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      assert.ok(await waitFor(async () => (await savedCount(me, doomed)) === 0, 15000), 'deleted on the server when the internet came back');
      assert.equal(await cardsWith(page, doomed), 0);

      // 6) Comment with no internet: shows at once ("Just now", never "Posting…"), survives a refresh, and is
      // saved once when the internet is back.
      const host = `Comment on me ${Date.now()}`;
      await writePost(page, host);
      assert.ok(await waitFor(async () => (await savedCount(me, host)) === 1, 15000), 'post saved');
      const hostId = ((await call(me, 'GET', '/api/posts')).json.posts || []).find(post => post.content === host).id;
      await page.waitForSelector(`#post-${hostId}`, { timeout: 8000 });
      const openComments = () => page.evaluate(id => { const card = document.getElementById(`post-${id}`); const button = [...card.querySelectorAll('button')].find(item => /^comment$/i.test((item.innerText || '').trim()) || /^comment$/i.test(item.getAttribute('aria-label') || '')); button?.click(); return Boolean(button); }, hostId);
      const box = `#post-${hostId} input[aria-label="Write a comment"]`;
      net.blockComments = true;
      assert.ok(await openComments(), 'Comment button');
      await page.waitForSelector(box, { timeout: 8000 });
      const words = `Offline comment ${Date.now()}`;
      await page.type(box, words);
      await page.evaluate(selector => document.querySelector(selector).closest('form').requestSubmit(), box);
      const cardText = () => page.$eval(`#post-${hostId}`, el => el.innerText);
      assert.ok(await waitFor(async () => (await cardText()).includes(words), 3000), 'the comment shows at once');
      assert.ok(!/Posting|Sending/i.test(await cardText()), 'no "Posting…" on the comment');
      assert.ok(await waitFor(async () => net.commentCalls >= 2, 15000), 'it kept trying quietly');
      const savedComments = async () => { const full = (await call(me, 'GET', `/api/posts/${hostId}`)).json; return ((full.post || full).comments || []).filter(comment => comment.content === words).length; };
      assert.equal(await savedComments(), 0, 'not saved while offline');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector(`#post-${hostId}`, { timeout: 25000 });
      await openComments();
      assert.ok(await waitFor(async () => (await cardText()).includes(words), 8000), 'still there after a refresh');
      net.blockComments = false;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      assert.ok(await waitFor(async () => (await savedComments()) === 1, 15000), 'saved when the internet came back');
      await sleep(2500);
      assert.equal(await savedComments(), 1, 'exactly one comment');
      assert.equal((await cardText()).split(words).length - 1, 1, 'shown once');

      await page.screenshot({ path: path.join(SHOTS, 'post-once-home-phone.png') });
      assert.deepEqual(errors, [], 'no page errors');
    } finally {
      await browser.close();
    }
  });
});
