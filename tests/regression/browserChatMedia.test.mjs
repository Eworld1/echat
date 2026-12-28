// Echat Chat in a real browser, two accounts: camera (pretend camera), gallery picks, photo editing,
// captions, upload progress / Retry, the "Media, links and docs" library, and Events with live answers.
// Nothing leaves this computer: uploads to the media store are answered by a stand-in inside the test,
// and every other outside address is blocked.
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
const FILES = path.join(RUN, 'media-files');
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(FILES, { recursive: true });
const SIZES = { phone: { width: 390, height: 844, isMobile: true, hasTouch: true }, desktop: { width: 1366, height: 900 } };

/** A real PNG of one colour (width x height). */
function png(width, height, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set([r, g, b], y * (width * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const RED = png(160, 120, [200, 30, 30]);
const BLUE = png(120, 160, [30, 60, 200]);
const GREEN = png(100, 100, [20, 150, 60]);
fs.writeFileSync(path.join(FILES, 'red.png'), RED);
fs.writeFileSync(path.join(FILES, 'blue.png'), BLUE);
fs.writeFileSync(path.join(FILES, 'green.png'), GREEN);
fs.writeFileSync(path.join(FILES, 'holiday.mp4'), Buffer.alloc(4096, 7));
fs.writeFileSync(path.join(FILES, 'minutes.pdf'), Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'));
fs.writeFileSync(path.join(FILES, 'page.html'), '<script>alert(1)</script>');

/** One browser. The media store's upload address is answered here; `cdn.fail` makes the next uploads fail. */
async function openBrowser(viewport, { fakeMedia = true } = {}) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', ...(fakeMedia ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] : [])] });
  const page = await browser.newPage();
  await page.setViewport(viewport);
  const errors = [];
  const cdn = { uploads: [], fail: 0 };
  page.on('pageerror', error => errors.push(error.message));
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
      if (cdn.fail > 0) { cdn.fail -= 1; return request.abort('internetdisconnected'); }
      const body = request.postData() || '';
      const name = (body.match(/filename="([^"]+)"/) || [])[1] || 'file';
      const kind = /\.(mp4|webm|mov)$/i.test(name) ? 'video' : /\.(png|jpe?g|webp|gif)$/i.test(name) ? 'image' : 'raw';
      const id = `${cdn.uploads.length + 1}-${name.replace(/[^\w.-]/g, '_')}`;
      cdn.uploads.push(name);
      return request.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ secure_url: `https://res.cloudinary.com/gcsxnba1/${kind}/upload/v1/echat/test/${id}`, resource_type: kind }) });
    }
    if (url.startsWith('https://res.cloudinary.com/')) return request.respond({ status: 200, contentType: 'image/png', headers: cors, body: GREEN });
    if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  return { browser, page, errors, cdn };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
const click = (page, selector) => page.evaluate(sel => { const el = [...document.querySelectorAll(sel)].filter(item => item.offsetParent || item.getClientRects().length).pop(); el?.click(); return Boolean(el); }, selector);
const setValue = (page, selector, value) => page.$eval(selector, (input, v) => { const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, v); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); }, value);
const has = async (page, selector) => Boolean(await page.$(selector));
const openAttach = async (page, item) => {
  await page.evaluate(() => document.querySelector('button[aria-label="Attach files"]').click());
  await page.waitForSelector(`[data-testid=${item}]`, { timeout: 5000 });
  await page.evaluate(sel => document.querySelector(sel).click(), `[data-testid=${item}]`);
};
async function loginChat(page, who, partner, marker) {
  await page.goto(`${stack.webUrl}/chat?from=echat&chat=${partner.uid}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await waitFor(async () => (await bodyText(page)).includes(marker), 20000), `${who.name} sees the chat`);
  await closePrompts(page);
}
const dmOf = async (viewer, partner) => { const data = (await call(viewer, 'GET', `/api/dm/${partner.uid}`)).json; return Array.isArray(data) ? data : data.messages; };

describe('Echat Chat camera, gallery, media library and events (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('camera photo + retake + video, gallery pick / remove / order / edit / captions, Retry, library, real time (phone + desktop)', async () => {
    const ama = await newAccount('Ama Media');
    const kofi = await newAccount('Kofi Media');
    const stamp = Date.now().toString(36);
    await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: `Media test ${stamp} see https://news.echat.test/story` });
    const phone = await openBrowser(SIZES.phone);
    const desk = await openBrowser(SIZES.desktop);
    try {
      const { page } = phone;
      await loginChat(page, ama, kofi, `Media test ${stamp}`);
      await loginChat(desk.page, kofi, ama, `Media test ${stamp}`);

      // 1) Camera: a real (pretend) camera stream, only one camera so no switch button, photo, Retake, caption, Send.
      await openAttach(page, 'attach-camera');
      await page.waitForSelector('[data-testid=chat-camera]', { timeout: 10000 });
      assert.ok(await waitFor(() => page.$eval('[data-testid=camera-shutter]', el => !el.disabled), 15000), 'the camera starts');
      assert.ok(await waitFor(() => page.$eval('[data-testid=camera-preview]', el => el.videoWidth > 0), 10000), 'the preview shows the camera');
      assert.equal(await has(page, '[data-testid=camera-switch]'), false, 'one camera: no switch button');
      await page.screenshot({ path: path.join(SHOTS, 'chat-camera-phone.png') });
      await click(page, '[data-testid=camera-shutter]');
      await page.waitForSelector('[data-testid=media-composer]', { timeout: 10000 });
      assert.equal(await has(page, '[data-testid=chat-camera]'), false, 'the camera closed (stream stopped)');
      assert.match(await page.$eval('[data-testid=media-count]', el => el.innerText), /1 selected/);
      await click(page, '[data-testid=media-retake]');
      await page.waitForSelector('[data-testid=chat-camera]', { timeout: 10000 });
      assert.ok(await waitFor(() => page.$eval('[data-testid=camera-shutter]', el => !el.disabled), 15000));
      await click(page, '[data-testid=camera-shutter]');
      await page.waitForSelector('[data-testid=media-composer]', { timeout: 10000 });
      await setValue(page, '[data-testid=media-caption]', `Camera hello ${stamp}`);
      await click(page, '[data-testid=media-send]');
      assert.ok(await waitFor(async () => (await dmOf(kofi, ama)).some(m => m.text === `Camera hello ${stamp}` && m.attachments?.[0]?.mimeType === 'image/jpeg'), 20000), 'the camera photo arrives with its caption');
      assert.ok(await waitFor(async () => (await bodyText(desk.page)).includes(`Camera hello ${stamp}`), 10000), 'Kofi sees it live');
      const tracksOpen = await page.evaluate(() => [...document.querySelectorAll('video')].some(v => v.srcObject && v.srcObject.getTracks().some(t => t.readyState === 'live')));
      assert.equal(tracksOpen, false, 'no camera left running');

      // 2) Camera video: start, the timer runs, stop, send.
      await openAttach(page, 'attach-camera');
      await page.waitForSelector('[data-testid=camera-mode-video]', { timeout: 10000 });
      await click(page, '[data-testid=camera-mode-video]');
      assert.ok(await waitFor(() => page.$eval('[data-testid=camera-shutter]', el => !el.disabled), 15000));
      await click(page, '[data-testid=camera-shutter]');
      await page.waitForSelector('[data-testid=camera-timer]', { timeout: 5000 });
      await sleep(2200);
      await click(page, '[data-testid=camera-shutter]');
      await page.waitForSelector('[data-testid=media-composer]', { timeout: 10000 });
      assert.equal(await page.$eval('[data-testid=media-preview]', el => el.tagName), 'VIDEO');
      await click(page, '[data-testid=media-send]');
      assert.ok(await waitFor(async () => (await dmOf(kofi, ama)).some(m => m.attachments?.[0]?.mimeType?.startsWith('video/') && m.attachments[0].duration >= 1.5), 20000), 'the recorded video arrives with its length');

      // 3) Gallery: 3 picks (2 photos + a video), an unsafe file refused, remove one, change the order, edit a photo, captions.
      const gallery = await page.$('[data-testid=gallery-input]');
      await gallery.uploadFile(path.join(FILES, 'red.png'), path.join(FILES, 'blue.png'), path.join(FILES, 'holiday.mp4'));
      await page.waitForSelector('[data-testid=media-composer]', { timeout: 10000 });
      assert.match(await page.$eval('[data-testid=media-count]', el => el.innerText), /3 selected/);
      assert.equal((await page.$$('[data-testid=media-thumb]')).length, 3);
      await page.evaluate(() => document.querySelectorAll('[data-testid=media-thumb]')[2].click());
      await click(page, '[data-testid=media-remove]');
      assert.match(await page.$eval('[data-testid=media-count]', el => el.innerText), /2 selected/, 'the video was removed');
      await page.evaluate(() => document.querySelectorAll('[data-testid=media-thumb]')[0].click());
      await click(page, '[data-testid=media-move-later]');
      // Now blue is first, red second (red is the current one).
      await setValue(page, '[data-testid=media-caption]', `Red one ${stamp}`);
      await click(page, '[data-testid=media-edit]');
      await page.waitForSelector('[data-testid=photo-editor] [data-testid=editor-canvas]', { timeout: 10000 });
      await click(page, '[data-testid=rotate-right]');
      await setValue(page, '[data-testid=editor-brightness]', '130');
      await setValue(page, '[data-testid=editor-zoom]', '2');
      await page.screenshot({ path: path.join(SHOTS, 'photo-editor-phone.png') });
      await click(page, '[data-testid=editor-done]');
      await page.waitForSelector('[data-testid=photo-editor]', { hidden: true, timeout: 10000 });
      await page.evaluate(() => document.querySelectorAll('[data-testid=media-thumb]')[0].click());
      await setValue(page, '[data-testid=media-caption]', `Blue one ${stamp}`);
      await page.screenshot({ path: path.join(SHOTS, 'media-composer-phone.png') });
      await click(page, '[data-testid=media-send]');
      const album = await waitFor(async () => (await dmOf(kofi, ama)).find(m => m.attachments?.length === 2), 20000);
      assert.ok(album, 'both photos arrive in one message');
      assert.deepEqual(album.attachments.map(a => a.caption), [`Blue one ${stamp}`, `Red one ${stamp}`], 'in the chosen order, each with its caption');
      assert.match(album.attachments[1].name, /^red-edited\.(jpg|png)$/, 'the edited photo is sent');
      assert.deepEqual([album.attachments[1].width, album.attachments[1].height], [60, 80], 'turned and cropped (zoom 2x) on the phone: 120x160 → 60x80');
      assert.ok(await waitFor(async () => (await bodyText(desk.page)).includes(`Red one ${stamp}`), 10000), 'captions show in the chat');

      // 4) Documents: a web page is refused; a PDF whose upload is cut off waits ("Waiting…") and goes by
      //    itself a moment later, once (nothing for the person to tap).
      const docs = await page.$('[data-testid=document-input]');
      await docs.uploadFile(path.join(FILES, 'page.html'));
      assert.ok(await waitFor(async () => /can't be sent in a chat/.test(await bodyText(page)), 5000), 'unsafe file refused on the phone');
      const uploadsBefore = phone.cdn.uploads.length;
      phone.cdn.fail = 1;
      await docs.uploadFile(path.join(FILES, 'minutes.pdf'));
      await page.waitForSelector('button[aria-label="Send message"]', { timeout: 5000 });
      await page.evaluate(() => document.querySelector('button[aria-label="Send message"]').click());
      await page.waitForSelector('[data-testid=upload-job][data-status=waiting]', { timeout: 15000 });
      await page.screenshot({ path: path.join(SHOTS, 'upload-waiting-phone.png') });
      assert.equal(await has(page, '[data-testid=upload-job][data-status=failed]'), false, 'never "failed" for a dropped connection');
      assert.ok(await waitFor(async () => (await dmOf(kofi, ama)).some(m => m.attachments?.[0]?.name === 'minutes.pdf'), 20000), 'sent by itself a moment later');
      await sleep(800);
      assert.equal((await dmOf(kofi, ama)).filter(m => m.attachments?.[0]?.name === 'minutes.pdf').length, 1, 'only once');
      assert.equal(phone.cdn.uploads.length - uploadsBefore, 1, 'uploaded once (the failed try never reached the store)');
      assert.ok(await waitFor(async () => !(await has(page, '[data-testid=upload-job]')), 8000), 'the tray clears');

      // 5) Kofi: Media, links and docs, from the real messages.
      const dp = desk.page;
      await dp.evaluate(() => document.querySelector('button[aria-label="Chat options"]').click());
      await dp.waitForSelector('[data-testid=chat-menu]', { timeout: 5000 });
      await dp.evaluate(() => [...document.querySelectorAll('[data-testid=chat-menu] [role=menuitem]')].find(b => /Media, links and docs/.test(b.textContent)).click());
      await dp.waitForSelector('[data-testid=chat-media-library]', { timeout: 10000 });
      assert.ok(await waitFor(async () => (await dp.$$('[data-testid=library-thumb]')).length === 4, 10000), 'camera photo, video and the two gallery photos');
      const kinds = await dp.$$eval('[data-testid=library-thumb]', els => els.map(el => el.dataset.kind));
      assert.deepEqual(kinds, ['image', 'image', 'video', 'image'], 'newest first');
      await dp.select('[data-testid=library-sort]', 'oldest');
      assert.ok(await waitFor(async () => JSON.stringify(await dp.$$eval('[data-testid=library-thumb]', els => els.map(el => el.dataset.kind))) === JSON.stringify(['image', 'video', 'image', 'image']), 10000), 'oldest first');
      await dp.select('[data-testid=library-sort]', 'newest');
      await dp.waitForFunction(() => document.querySelectorAll('[data-testid=library-thumb]').length === 4, { timeout: 10000 });
      await dp.evaluate(() => document.querySelector('[data-testid=library-thumb]').click());
      await dp.waitForSelector('[data-testid=viewer-details]', { timeout: 10000 });
      assert.match(await dp.$eval('[data-testid=viewer-details]', el => el.innerText), new RegExp(`Blue one ${stamp}[\\s\\S]*Ama Media`), 'the viewer shows caption, sender and date');
      await dp.keyboard.press('Escape');
      await dp.waitForSelector('[data-testid=viewer-details]', { hidden: true, timeout: 5000 });
      // Live: a new photo appears in the open library.
      await call(ama, 'POST', `/api/dm/${kofi.uid}`, { text: '', attachments: [{ url: 'https://res.cloudinary.com/gcsxnba1/image/upload/v1/echat/test/live.png', name: 'live.png', mimeType: 'image/png', size: 300 }] });
      assert.ok(await waitFor(async () => (await dp.$$('[data-testid=library-thumb]')).length === 5, 15000), 'a new photo appears without reopening');
      await dp.evaluate(() => document.querySelector('[data-testid=library-tab-links]').click());
      assert.ok(await waitFor(async () => (await dp.$$eval('[data-testid=library-link]', els => els.map(el => el.getAttribute('href')))).includes('https://news.echat.test/story'), 10000), 'the link is listed');
      await dp.evaluate(() => document.querySelector('[data-testid=library-tab-docs]').click());
      assert.ok(await waitFor(async () => /minutes\.pdf[\s\S]*PDF/.test(await dp.$eval('[data-testid=library-list]', el => el.innerText)), 10000), 'the PDF is listed with its type');
      assert.ok(await has(dp, '[data-testid=doc-open]') && await has(dp, '[data-testid=doc-download]'));
      await dp.screenshot({ path: path.join(SHOTS, 'media-library-desktop.png') });
      assert.deepEqual([...phone.errors, ...desk.errors].filter(message => !/Failed to fetch/.test(message)), [], 'no page errors (blocked outside addresses aside)');
    } finally { await phone.browser.close(); await desk.browser.close(); }
  });

  it('events in a group: create, answer live on both, change answer, edit, cancel (phone + desktop)', async () => {
    const ama = await newAccount('Ama Event');
    const kofi = await newAccount('Kofi Event');
    const stamp = Date.now().toString(36);
    await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: `Event test ${stamp}` });
    const group = (await call(ama, 'POST', '/api/chat-groups', { name: `Event group ${stamp}`, memberIds: [kofi.uid] })).json.group;
    const phone = await openBrowser(SIZES.phone, { fakeMedia: false });
    const desk = await openBrowser(SIZES.desktop, { fakeMedia: false });
    try {
      const { page } = phone;
      const dp = desk.page;
      await loginChat(page, ama, kofi, `Event test ${stamp}`);
      await loginChat(dp, kofi, ama, `Event test ${stamp}`);
      for (const p of [page, dp]) {
        await p.evaluate(() => [...document.querySelectorAll('button[aria-label="Back to chats"],button[aria-label="Back"]')].find(b => b.offsetParent)?.click());
        assert.ok(await waitFor(async () => Boolean(await p.$('[data-testid=group-row]')), 10000));
        await p.evaluate(name => [...document.querySelectorAll('[data-testid=group-row]')].find(b => b.textContent.includes(name))?.click(), `Event group ${stamp}`);
        await p.waitForSelector('button[aria-label="Attach files"]', { timeout: 10000 });
      }
      // Camera with no camera on this computer: a clear message and the phone-camera choice, never a blank screen.
      await openAttach(page, 'attach-camera');
      await page.waitForSelector('[data-testid=camera-problem]', { timeout: 10000 });
      assert.match(await page.$eval('[data-testid=camera-problem]', el => el.innerText), /(No camera found|Camera permission is off|Camera not available)[\s\S]*Use phone camera/);
      await click(page, '[data-testid=camera-close]');
      await page.waitForSelector('[data-testid=chat-camera]', { hidden: true, timeout: 5000 });

      await openAttach(page, 'attach-event');
      await page.waitForSelector('[data-testid=event-sheet]', { timeout: 10000 });
      await setValue(page, '[data-testid=event-title-input]', '');
      await click(page, '[data-testid=event-save]');
      assert.ok(await waitFor(async () => /Write the event name/.test(await bodyText(page)), 3000), 'a name is needed');
      const tomorrow = new Date(Date.now() + 24 * 60 * 60_000);
      const day = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
      await setValue(page, '[data-testid=event-title-input]', `Picnic ${stamp}`);
      await setValue(page, '[data-testid=event-date]', day);
      await setValue(page, '[data-testid=event-time]', '15:30');
      await setValue(page, '[data-testid=event-location]', 'Lumley Beach');
      await setValue(page, '[data-testid=event-link]', 'meet.echat.test/picnic');
      await setValue(page, '[data-testid=event-description]', 'Bring snacks');
      await page.screenshot({ path: path.join(SHOTS, 'event-sheet-phone.png') });
      await click(page, '[data-testid=event-save]');
      const cardText = p => p.evaluate(() => [...document.querySelectorAll('[data-testid=event-card]')].pop()?.innerText || '');
      assert.ok(await waitFor(async () => (await cardText(dp)).includes(`Picnic ${stamp}`), 15000), 'Kofi sees the event');
      assert.match(await cardText(dp), /Lumley Beach[\s\S]*meet\.echat\.test\/picnic[\s\S]*Bring snacks[\s\S]*1 going/);
      assert.match(await cardText(page), /Created by You/);
      // Kofi: Going → both see 2 going at once; then Interested.
      await click(dp, '[data-testid=event-card] [data-testid=rsvp-going]');
      assert.equal(await dp.$eval('[data-testid=event-card] [data-testid=rsvp-going]', el => el.dataset.chosen), 'yes', 'shown at once');
      assert.ok(await waitFor(async () => /2 going/.test(await cardText(page)), 10000), 'Ama sees it live');
      await click(dp, '[data-testid=event-card] [data-testid=rsvp-maybe]');
      assert.ok(await waitFor(async () => /1 going · 1 interested/.test(await cardText(page)), 10000), 'changed answer live');
      await page.screenshot({ path: path.join(SHOTS, 'event-card-phone.png') });
      // Ama: details → who answered → edit the name.
      await click(page, '[data-testid=event-view-details]');
      await page.waitForSelector('[data-testid=event-details]', { timeout: 10000 });
      await click(page, '[data-testid=event-tab-maybe]');
      assert.match(await page.$eval('[data-testid=event-people]', el => el.innerText), /Kofi Event/);
      await click(page, '[data-testid=event-edit]');
      await page.waitForSelector('[data-testid=event-sheet]', { timeout: 10000 });
      await setValue(page, '[data-testid=event-title-input]', `Beach picnic ${stamp}`);
      await click(page, '[data-testid=event-save]');
      await page.waitForSelector('[data-testid=event-sheet]', { hidden: true, timeout: 10000 });
      assert.ok(await waitFor(async () => (await cardText(dp)).includes(`Beach picnic ${stamp}`), 10000), 'Kofi sees the new name');
      assert.match(await cardText(dp), /Edited/);
      // Kofi can't edit or cancel Ama's event.
      await click(dp, '[data-testid=event-view-details]');
      await dp.waitForSelector('[data-testid=event-details]', { timeout: 10000 });
      assert.equal(await has(dp, '[data-testid=event-edit]'), false);
      await dp.screenshot({ path: path.join(SHOTS, 'event-details-desktop.png') });
      await click(dp, '[data-testid=event-details-close]');
      // Ama cancels.
      await click(page, '[data-testid=event-cancel]');
      await page.waitForSelector('[role=alertdialog]', { timeout: 5000 });
      await page.evaluate(() => [...document.querySelectorAll('[role=alertdialog] button')].pop().click());
      assert.ok(await waitFor(async () => dp.evaluate(() => [...document.querySelectorAll('[data-testid=event-card]')].pop()?.dataset.status === 'cancelled'), 10000), 'cancelled for Kofi');
      assert.equal(await dp.$('[data-testid=event-card] [data-testid=rsvp-going]'), null, 'no answers after it is cancelled');
      const stored = (await call(kofi, 'GET', `/api/chat-groups/${group.id}/messages`)).json.messages.find(m => m.event);
      assert.equal(stored.event.status, 'cancelled');
      assert.deepEqual(stored.event.counts, { going: 1, maybe: 1, no: 0 });
      assert.deepEqual([...phone.errors, ...desk.errors].filter(message => !/Failed to fetch/.test(message)), [], 'no page errors (blocked outside addresses aside)');
    } finally { await phone.browser.close(); await desk.browser.close(); }
  });
});
