// Echat (main app) stories post in the background, once (real browser, phone size). Nothing leaves this computer.
// A photo story: Post closes the composer at once and "Your story" shows straight away from the phone (no
// "Posting…", no percentage); a refresh while the photo is still uploading carries on by itself; the story is
// saved exactly once in Firestore, with the uploaded https link (never the phone's blob: link), the photo
// uploaded once.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import puppeteer from 'puppeteer-core';
import { RUN } from '../harness/stack.mjs';
import { newAccount, resign, sleep, stack, waitFor } from '../harness/client.mjs';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file));
const SHOTS = path.join(RUN, 'screens');
const FILES = path.join(RUN, 'media-once-files');
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(FILES, { recursive: true });
const FS = 'http://127.0.0.1:8085/v1/projects/demo-echat/databases/(default)/documents';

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
fs.writeFileSync(path.join(FILES, 'beach.png'), png(180, 320, [40, 120, 220]));

async function openBrowser() {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  const errors = [];
  const net = { holdUploads: false, held: 0, uploadsDone: 0 };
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
      return request.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ secure_url: `https://res.cloudinary.com/gcsxnba1/image/upload/v1/echat/test/story-${net.uploadsDone}.png`, resource_type: 'image' }) });
    }
    if (url.startsWith('https://res.cloudinary.com/')) return request.respond({ status: 200, contentType: 'image/png', headers: cors, body: GREEN });
    if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  return { browser, page, errors, net };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
async function login(page, who) {
  await page.goto(`${stack.webUrl}/`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  if (!(await page.$('#echat-login-email'))) await page.evaluate(() => { const el = [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent); el?.click(); });
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  await page.waitForSelector('[data-testid=create-story-card]', { timeout: 25000 });
  await closePrompts(page);
}
/** My stories saved in Firestore (read as the emulator owner). */
async function myStories(uid) {
  const res = await fetch(`${FS}/stories?pageSize=300`, { headers: { authorization: 'Bearer owner' } });
  const data = await res.json();
  return (data.documents || []).filter(doc => doc.fields?.userId?.stringValue === uid).map(doc => ({ id: doc.name.split('/').pop(), mediaUrl: doc.fields?.mediaUrl?.stringValue || '' }));
}
const ownStoryCard = page => page.$('[data-testid=story-card][aria-label^="Your story"]');

describe('Echat stories post in the background, once (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('a photo story shows at once, survives a refresh during the upload and is saved once', async () => {
    const me = await newAccount('Story Background');
    const { browser, page, errors, net } = await openBrowser();
    try {
      await login(page, me);
      net.holdUploads = true;
      await page.click('[data-testid=create-story-card]');
      await page.waitForSelector('[role=dialog][aria-label="Add to story"]', { timeout: 8000 });
      await page.evaluate(() => [...document.querySelectorAll('[role=dialog][aria-label="Add to story"] button')].find(button => button.innerText.startsWith('Photos and video')).click());
      await page.waitForSelector('[role=dialog][aria-label="New story"] input[type=file]', { timeout: 8000 });
      const input = await page.$('[role=dialog][aria-label="New story"] input[type=file]');
      await input.uploadFile(path.join(FILES, 'beach.png'));
      assert.ok(await waitFor(async () => page.evaluate(() => [...document.querySelectorAll('[role=dialog][aria-label="New story"] button')].some(button => /^(Post|Post Story)$/.test(button.innerText.trim()) && !button.disabled)), 10000), 'Post is ready');
      // Post tapped 3 times quickly: one story.
      await page.evaluate(() => { const button = [...document.querySelectorAll('[role=dialog][aria-label="New story"] button')].find(item => /^(Post|Post Story)$/.test(item.innerText.trim())); for (let i = 0; i < 3; i++) button.click(); });
      assert.ok(await waitFor(async () => !(await page.$('[role=dialog][aria-label="New story"]')), 3000), 'the composer closed at once');
      assert.ok(await waitFor(async () => Boolean(await ownStoryCard(page)), 5000), '"Your story" shows straight away');
      assert.ok(!/Posting…|Uploading|\d+%/.test(await bodyText(page)), 'no "Posting…" or percentage');
      assert.ok(await waitFor(async () => net.held >= 1, 10000), 'the upload started (and hangs)');
      await page.screenshot({ path: path.join(SHOTS, 'story-background-phone.png') });
      assert.equal((await myStories(me.uid)).length, 0, 'not saved yet');

      // Refresh during the upload: it carries on by itself and is saved once.
      net.holdUploads = false; // the network is fine again (the upload that was hanging is gone with the refresh)
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid=create-story-card]', { timeout: 25000 });
      assert.ok(await waitFor(async () => (await myStories(me.uid)).length === 1, 25000), 'saved after the refresh');
      await sleep(3000);
      const saved = await myStories(me.uid);
      assert.equal(saved.length, 1, 'exactly one story');
      assert.match(saved[0].id, /^[0-9a-f-]{36}$/, 'saved under the id made when Post was tapped');
      assert.ok(saved[0].mediaUrl.startsWith('https://res.cloudinary.com/'), 'the uploaded link is saved, never the phone-only blob: link');
      assert.equal(net.uploadsDone, 1, 'the photo was uploaded once');
      assert.ok(await ownStoryCard(page), '"Your story" is still there (the saved one)');
      assert.deepEqual(errors, [], 'no page errors');
    } finally {
      await browser.close();
    }
  });
});
