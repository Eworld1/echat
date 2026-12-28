// Echat Chat channels offline (real browser): channel updates and channel statuses wait like messages.
// - Two updates written with no internet (one with a photo) wait ("Waiting for connection"), are kept on the
//   phone, survive closing the app, and are posted once each, in order, when online again (photo uploaded once).
// - An update whose connection drops right after Send (the server may already have it) is posted once.
// - A channel status shared offline waits on the Updates page and is shared once when back online.
// Nothing leaves this computer: the media store is answered inside the test, other outside addresses are blocked.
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
fs.mkdirSync(SHOTS, { recursive: true });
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
const PHOTO = path.join(RUN, 'channel-photo.png');
fs.writeFileSync(PHOTO, png(180, 120, [40, 120, 200]));
const cdn = { uploads: 0 };

async function openPage(browser) {
  const page = await browser.newPage();
  await page.setViewport(PHONE);
  const errors = [];
  page.on('pageerror', error => { if (!/fetchDynamicConfig|installations/i.test(`${error.message} ${error.stack || ''}`)) errors.push(error.message); });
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
      cdn.uploads += 1;
      return request.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ secure_url: `https://res.cloudinary.com/gcsxnba1/image/upload/v1/echat/test/channel-${cdn.uploads}.jpg`, resource_type: 'image' }) });
    }
    if (url.startsWith('https://res.cloudinary.com/')) return request.respond({ status: 200, contentType: 'image/png', headers: cors, body: fs.readFileSync(PHOTO) });
    if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  return { page, errors };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
const goOffline = async page => { await page.setOfflineMode(true); await page.evaluate(() => window.dispatchEvent(new Event('offline'))); };
const goOnline = async page => { await page.setOfflineMode(false); await page.evaluate(() => window.dispatchEvent(new Event('online'))); };
const waitingItems = page => page.$$eval('[data-testid=channel-waiting-item]', els => els.map(el => el.innerText.replace(/\s+/g, ' ')));
const kept = page => page.evaluate(() => new Promise(resolve => { const r = indexedDB.open('echat-channel-outbox'); r.onupgradeneeded = () => r.result.createObjectStore('items', { keyPath: 'id' }); r.onsuccess = () => { const q = r.result.transaction('items').objectStore('items').getAll(); q.onsuccess = () => { resolve(q.result.map(item => ({ what: item.what, text: item.text, files: item.files.map(f => (f.file instanceof Blob ? f.file.size : 0)) }))); r.result.close(); }; }; r.onerror = () => resolve([]); }));
async function writeUpdate(page, words, withPhoto = false) {
  if (withPhoto) {
    await (await page.$('[data-testid=channel-file-input]')).uploadFile(PHOTO);
    await sleep(300);
  }
  await page.type('[data-testid=channel-text]', words);
  await page.evaluate(() => document.querySelector('[data-testid=channel-send]').click());
}

describe('Echat Chat channels offline (real browser)', { skip: (!CHROME && 'Chrome not found (set CHROME_PATH)') || (!stack.webUrl && 'needs --web') }, () => {
  it('updates and a channel status wait offline, survive a restart, and are posted once each (photo uploaded once); a cut-off update is posted once', async () => {
    const ama = await newAccount('Ama Channels');
    const stamp = Date.now().toString(36);
    const channel = (await call(ama, 'POST', '/api/channels', { name: `Bo Prices ${stamp}`, description: 'Market prices' })).json.channel;
    assert.ok(channel?.id, 'channel made');
    const posts = async () => ((await call(ama, 'GET', `/api/channels/${channel.id}/posts`)).json.posts || []).slice().sort((a, b) => a.createdAt - b.createdAt);
    const statuses = async () => ((await call(ama, 'GET', '/api/channels/statuses')).json.channels || []).find(group => group.channel.id === channel.id)?.statuses || [];
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
    const allErrors = [];
    try {
      let { page, errors } = await openPage(browser);
      allErrors.push(errors);
      await page.goto(`${stack.webUrl}/chat?from=echat&channel=${channel.id}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', ama.email);
      await page.type('#echat-current-password', ama.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      await page.waitForSelector('[data-testid=channel-composer]', { timeout: 25000 });
      await closePrompts(page);

      // 1) Offline: two updates (the first with a photo). The box is free again at once; both wait.
      const uploadsBefore = cdn.uploads;
      await goOffline(page);
      await writeUpdate(page, `Rice Le 450 ${stamp}`, true);
      assert.ok(await waitFor(async () => (await waitingItems(page)).length === 1, 8000), 'the first update waits');
      assert.equal(await page.$eval('[data-testid=channel-text]', el => el.value), '', 'the box is free again');
      await writeUpdate(page, `Palm oil Le 30 ${stamp}`);
      assert.ok(await waitFor(async () => (await waitingItems(page)).length === 2, 8000), 'both wait');
      const waiting = await waitingItems(page);
      assert.match(waiting[0], new RegExp(`Rice Le 450 ${stamp} · 1 file`));
      assert.ok(waiting.every(text => /Waiting for connection/.test(text)), `each says "Waiting for connection": ${JSON.stringify(waiting)}`);
      assert.ok(!/could not|failed|you are offline/i.test(await page.$eval('[data-testid=channel-composer]', el => el.innerText)), 'no error in the composer');
      const onPhone = await kept(page);
      assert.equal(onPhone.length, 2, 'kept on the phone');
      assert.ok(onPhone.some(item => item.files[0] > 0), 'with the photo itself');
      assert.equal((await posts()).length, 0, 'nothing posted while offline');
      assert.equal(cdn.uploads, uploadsBefore, 'nothing uploaded while offline');
      await page.screenshot({ path: path.join(SHOTS, 'channel-updates-waiting.png') });

      // 2) The app is closed and opened again online: both posted once, in order; the photo uploaded once.
      await page.close();
      ({ page, errors } = await openPage(browser));
      allErrors.push(errors);
      await page.goto(`${stack.webUrl}/chat?channel=${channel.id}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await posts()).length === 2, 30000), 'both posted after the restart');
      await sleep(2000);
      const sent = await posts();
      assert.equal(sent.length, 2, 'each exactly once');
      assert.equal(sent[0].text, `Rice Le 450 ${stamp}`);
      assert.equal(sent[0].media.length, 1, 'with its photo');
      assert.match(sent[0].media[0].url, /^https:\/\/res\.cloudinary\.com\//);
      assert.equal(sent[1].text, `Palm oil Le 30 ${stamp}`);
      assert.equal(cdn.uploads - uploadsBefore, 1, 'the photo was uploaded once');
      await page.waitForSelector('[data-testid=channel-composer]', { timeout: 20000 });
      await closePrompts(page);
      assert.ok(await waitFor(async () => (await waitingItems(page)).length === 0, 15000), 'nothing left waiting');
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Palm oil Le 30 ${stamp}`), 15000), 'the updates show in the channel');
      await page.screenshot({ path: path.join(SHOTS, 'channel-updates-posted.png') });

      // 3) The connection drops right after Send, then comes back: posted once.
      await writeUpdate(page, `Cassava Le 20 ${stamp}`);
      await sleep(120);
      await goOffline(page);
      await sleep(3000);
      await goOnline(page);
      assert.ok(await waitFor(async () => (await posts()).filter(post => post.text === `Cassava Le 20 ${stamp}`).length === 1, 30000), 'the cut-off update is posted');
      await sleep(4000);
      assert.equal((await posts()).filter(post => post.text === `Cassava Le 20 ${stamp}`).length, 1, 'exactly once');

      // 4) Channel status offline: waits on the Updates page, shared once when back online.
      await page.goto(`${stack.webUrl}/chat`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid=chat-tab-updates]', { timeout: 20000 });
      await page.evaluate(() => document.querySelector('[data-testid=chat-tab-updates]').click());
      await page.waitForSelector('[data-testid=updates-add-channel-status]', { timeout: 20000 });
      await closePrompts(page);
      await goOffline(page);
      await page.evaluate(() => document.querySelector('[data-testid=updates-add-channel-status]').click());
      await waitFor(async () => Boolean(await page.$('[data-testid=channel-status-pick-item]')) || Boolean(await page.$('[data-testid=channel-status-kind]')), 10000);
      if (await page.$('[data-testid=channel-status-pick-item]')) await page.evaluate(() => document.querySelector('[data-testid=channel-status-pick-item]').click());
      await page.waitForSelector('[data-testid=channel-status-kind]', { timeout: 5000 });
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=channel-status-kind] button')].find(b => /Text/.test(b.textContent))?.click());
      await page.waitForSelector('[data-testid=channel-status-composer][data-mode=text]', { timeout: 5000 });
      await page.type('[data-testid=channel-status-input]', `Market open ${stamp}`);
      await page.evaluate(() => document.querySelector('[data-testid=channel-status-share]').click());
      assert.ok(await waitFor(async () => /will be shared when you're back online/.test(await page.$eval('[data-testid=updates-toast]', el => el.innerText).catch(() => '')), 8000), 'a calm note, not an error');
      assert.ok(await waitFor(async () => /Waiting for connection/.test(await page.$eval('[data-testid=channel-status-waiting]', el => el.innerText).catch(() => '')), 8000), 'the status waits on the Updates page');
      await page.screenshot({ path: path.join(SHOTS, 'channel-status-waiting.png') });
      assert.equal((await statuses()).filter(status => status.text === `Market open ${stamp}`).length, 0, 'not shared while offline');
      await goOnline(page);
      assert.ok(await waitFor(async () => (await statuses()).filter(status => status.text === `Market open ${stamp}`).length === 1, 20000), 'shared when back online');
      await sleep(2000);
      assert.equal((await statuses()).filter(status => status.text === `Market open ${stamp}`).length, 1, 'exactly once');
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=channel-status-waiting]')), 10000), 'nothing left waiting');
      assert.deepEqual(allErrors.flat(), [], 'no app errors');
    } finally {
      await browser.close();
    }
  });
});
