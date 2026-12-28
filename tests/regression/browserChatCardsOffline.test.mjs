// Echat Chat message cards offline (real browser): a location, a poll, a contact and an event sent with no
// internet wait in the message queue ("Waiting for connection"), are kept on the phone, survive closing the app,
// and are sent once, in order, when the connection returns. A card whose connection drops right after Send
// (the server may already have it) is sent again with the same id and saved once. A live location needs a
// connection and says so plainly. Group chats queue cards too. Nothing leaves this computer.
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
/** A real PNG of one colour (for the event photo). */
function png(width, height, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set([r, g, b], y * (width * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const PHOTO = path.join(RUN, 'event-photo.png');
fs.writeFileSync(PHOTO, png(200, 120, [240, 160, 40]));
/** The media store's upload address, answered here (counts the uploads). */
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
      return request.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ secure_url: `https://res.cloudinary.com/gcsxnba1/image/upload/v1/echat/test/event-${cdn.uploads}.jpg`, resource_type: 'image' }) });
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
const click = (page, selector) => page.evaluate(sel => { const el = [...document.querySelectorAll(sel)].filter(item => item.offsetParent || item.getClientRects().length).pop(); el?.click(); return Boolean(el); }, selector);
const setValue = (page, selector, value) => page.$eval(selector, (input, v) => { const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, v); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); }, value);
const openAttach = async (page, item) => {
  await page.evaluate(() => [...document.querySelectorAll('button[aria-label="Attach files"]')].find(el => el.offsetParent)?.click());
  await page.waitForSelector(`[data-testid=${item}]`, { timeout: 5000 });
  await page.evaluate(sel => document.querySelector(sel).click(), `[data-testid=${item}]`);
};
const goOffline = async page => { await page.setOfflineMode(true); await page.evaluate(() => window.dispatchEvent(new Event('offline'))); };
const goOnline = async page => { await page.setOfflineMode(false); await page.evaluate(() => window.dispatchEvent(new Event('online'))); };
const queuedTexts = page => page.$$eval('[data-testid=queued-bubble]', els => els.map(el => el.innerText.replace(/\s+/g, ' ')));
const kept = page => page.evaluate(() => new Promise(resolve => { const r = indexedDB.open('echat-offline'); r.onsuccess = () => { const q = r.result.transaction('outbox').objectStore('outbox').getAll(); q.onsuccess = () => resolve(q.result.filter(item => item.card).map(item => Object.keys(item.card)[0])); }; r.onerror = () => resolve([]); }));

async function sendPoll(page, question) {
  await openAttach(page, 'attach-poll');
  await page.waitForSelector('[data-testid=poll-sheet]', { timeout: 10000 });
  await page.type('[data-testid=poll-question-input]', question);
  const inputs = await page.$$('[data-testid=poll-option-input]');
  await inputs[0].type('Lumley');
  await inputs[1].type('Aberdeen');
  await page.evaluate(() => document.querySelector('[data-testid=poll-send]').click());
  assert.ok(await waitFor(async () => !(await page.$('[data-testid=poll-sheet]')), 8000), 'the poll sheet closes');
}

describe('Echat Chat message cards offline (real browser)', { skip: (!CHROME && 'Chrome not found (set CHROME_PATH)') || (!stack.webUrl && 'needs --web') }, () => {
  it('location, poll, contact and event wait offline, survive a restart, send once in order; a cut-off card is saved once; live location needs a connection; groups too', async () => {
    const ama = await newAccount('Ama Cards');
    const kofi = await newAccount('Kofi Cards');
    const fatmata = await newAccount('Fatmata Cards');
    const stamp = Date.now().toString(36);
    await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: `Cards test ${stamp}` });
    await call(fatmata, 'POST', `/api/dm/${ama.uid}`, { text: `Hello from Fatmata ${stamp}` });
    const group = (await call(ama, 'POST', '/api/chat-groups', { name: `Cards group ${stamp}`, memberIds: [kofi.uid] })).json.group;
    const thread = async () => { const data = (await call(kofi, 'GET', `/api/dm/${ama.uid}`)).json; return (Array.isArray(data) ? data : data.messages).filter(m => m.location || m.poll || m.contact || m.event); };
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
    const allErrors = [];
    try {
      let { page, errors } = await openPage(browser);
      allErrors.push(errors);
      await browser.defaultBrowserContext().overridePermissions(new URL(stack.webUrl).origin, ['geolocation']);
      await page.setGeolocation({ latitude: 8.4844, longitude: -13.2344, accuracy: 10 });
      await page.goto(`${stack.webUrl}/chat?from=echat&chat=${kofi.uid}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', ama.email);
      await page.type('#echat-current-password', ama.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Cards test ${stamp}`), 20000), 'Ama sees the chat');
      await closePrompts(page);
      // The location sheet finds the phone's position while online (the map and address need the internet).
      await openAttach(page, 'attach-location');
      await page.waitForSelector('[data-testid=location-sheet]', { timeout: 15000 });
      assert.ok(await waitFor(async () => !(await page.$eval('[data-testid=send-current]', el => el.disabled)), 15000), 'position found');
      await page.evaluate(() => document.querySelector('[data-testid=location-cancel]').click());

      // 1) Offline: live location says plainly that it needs a connection, and nothing waits.
      await goOffline(page);
      await openAttach(page, 'attach-location');
      await page.waitForSelector('[data-testid=location-sheet]', { timeout: 15000 });
      await page.evaluate(() => document.querySelector('[data-testid=live-open]').click());
      await page.waitForSelector('[data-testid=live-send]', { timeout: 5000 });
      // The sheet looks up the position first; the button is off until then (a person waits for it too).
      assert.ok(await waitFor(() => page.$eval('[data-testid=live-send]', el => !el.disabled), 15000), 'live location button ready');
      await page.evaluate(() => document.querySelector('[data-testid=live-send]').click());
      assert.ok(await waitFor(async () => /Live location needs a connection/.test(await bodyText(page)), 10000), 'live location: plain message');
      assert.equal((await kept(page)).length, 0, 'nothing waits');

      // 2) Offline: current location, a poll, a contact and an event go into the queue.
      await page.evaluate(() => document.querySelector('[data-testid=send-current]').click());
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=location-sheet]')), 10000), 'the location sheet closes');
      await sendPoll(page, `Meet where ${stamp}?`);
      await openAttach(page, 'attach-contact');
      await page.waitForSelector('[data-testid=contact-sheet]', { timeout: 10000 });
      assert.ok(await waitFor(async () => Boolean(await page.$(`[data-testid=contact-option][data-user-id="${fatmata.uid}"]`)), 10000), 'Fatmata is in the list (offline)');
      await page.evaluate(id => document.querySelector(`[data-testid=contact-option][data-user-id="${id}"]`).click(), fatmata.uid);
      await page.evaluate(() => document.querySelector('[data-testid=contact-send]').click());
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=contact-sheet]')), 8000), 'the contact sheet closes');
      await openAttach(page, 'attach-event');
      await page.waitForSelector('[data-testid=event-sheet]', { timeout: 10000 });
      const tomorrow = new Date(Date.now() + 24 * 60 * 60_000);
      await setValue(page, '[data-testid=event-title-input]', `Picnic ${stamp}`);
      await setValue(page, '[data-testid=event-date]', `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`);
      await setValue(page, '[data-testid=event-time]', '15:30');
      await click(page, '[data-testid=event-save]');
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=event-sheet]')), 8000), 'the event sheet closes');

      assert.ok(await waitFor(async () => (await queuedTexts(page)).length === 4, 8000), 'four waiting bubbles');
      const waiting = await queuedTexts(page);
      assert.match(waiting[0], /^Location/);
      assert.match(waiting[1], new RegExp(`Poll: Meet where ${stamp}\\?`));
      assert.match(waiting[2], /Contact: Fatmata Cards/);
      assert.match(waiting[3], new RegExp(`Event: Picnic ${stamp}`));
      assert.ok(waiting.every(text => /Waiting for connection/.test(text)), `each says "Waiting for connection": ${JSON.stringify(waiting)}`);
      assert.ok(!/could not|failed|connect to the internet to send/i.test(await bodyText(page)), 'no error on screen');
      assert.deepEqual((await kept(page)).sort(), ['contact', 'event', 'location', 'poll'], 'kept on the phone (all four)');
      assert.equal((await thread()).length, 0, 'nothing sent while offline');
      await page.screenshot({ path: path.join(SHOTS, 'cards-waiting-offline.png') });

      // 3) The app is closed while offline and opened again online: all four go once, in order.
      await page.close();
      ({ page, errors } = await openPage(browser));
      allErrors.push(errors);
      await page.goto(`${stack.webUrl}/chat?chat=${kofi.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await thread()).length === 4, 30000), 'all four arrive after the restart');
      await sleep(2000);
      const sent = await thread();
      assert.equal(sent.length, 4, 'each exactly once');
      assert.ok(sent[0].location && Math.abs(sent[0].location.lat - 8.4844) < 0.001, 'the location, first');
      assert.equal(sent[1].poll?.question, `Meet where ${stamp}?`, 'then the poll');
      assert.equal(sent[2].contact?.userId, fatmata.uid, 'then the contact');
      assert.equal(sent[3].event?.title, `Picnic ${stamp}`, 'then the event');
      assert.ok(sent.every((m, i) => i === 0 || m.createdAt >= sent[i - 1].createdAt), 'in the order they were made');
      assert.ok(await waitFor(async () => (await queuedTexts(page)).length === 0, 15000), 'nothing left waiting');
      await closePrompts(page);
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Meet where ${stamp}?`), 15000), 'the cards show in the chat');
      await page.screenshot({ path: path.join(SHOTS, 'cards-sent-after-restart.png') });

      // 4) The connection drops right after Send (the server may already have it) and comes back: saved once.
      await sendPoll(page, `Cut off ${stamp}?`).catch(() => {});
      await page.setOfflineMode(true);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await sleep(3000);
      await goOnline(page);
      assert.ok(await waitFor(async () => (await thread()).filter(m => m.poll?.question === `Cut off ${stamp}?`).length === 1, 30000), 'the cut-off poll arrives');
      await sleep(4000);
      assert.equal((await thread()).filter(m => m.poll?.question === `Cut off ${stamp}?`).length, 1, 'exactly once');

      // 5) Group chat: a poll sent offline goes once when back online.
      await page.goto(`${stack.webUrl}/chat?group=${group.id}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Cards group ${stamp}`) && Boolean(await page.$('button[aria-label="Attach files"]')), 20000), 'the group opens');
      await closePrompts(page);
      await goOffline(page);
      await sendPoll(page, `Group lunch ${stamp}?`);
      assert.ok(await waitFor(async () => (await queuedTexts(page)).some(text => text.includes(`Poll: Group lunch ${stamp}?`) && /Waiting for connection/.test(text)), 8000), 'waits in the group');
      const groupPolls = async () => ((await call(kofi, 'GET', `/api/chat-groups/${group.id}/messages`)).json.messages || []).filter(m => m.poll?.question === `Group lunch ${stamp}?`);
      assert.equal((await groupPolls()).length, 0, 'not sent while offline');
      await goOnline(page);
      assert.ok(await waitFor(async () => (await groupPolls()).length === 1, 20000), 'sent in the group when back online');
      await sleep(2000);
      assert.equal((await groupPolls()).length, 1, 'exactly once');
      assert.deepEqual(allErrors.flat(), [], 'no app errors');
    } finally {
      await browser.close();
    }
  });
  it('an event photo picked offline waits with its event, survives a restart, and both arrive once (photo uploaded once)', async () => {
    const ama = await newAccount('Ama Event Photo');
    const kofi = await newAccount('Kofi Event Photo');
    const stamp = Date.now().toString(36);
    await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: `Event photo test ${stamp}` });
    const events = async () => { const data = (await call(kofi, 'GET', `/api/dm/${ama.uid}`)).json; return (Array.isArray(data) ? data : data.messages).filter(m => m.event); };
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
    const allErrors = [];
    try {
      let { page, errors } = await openPage(browser);
      allErrors.push(errors);
      await page.goto(`${stack.webUrl}/chat?from=echat&chat=${kofi.uid}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', ama.email);
      await page.type('#echat-current-password', ama.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Event photo test ${stamp}`), 20000), 'Ama sees the chat');
      await closePrompts(page);

      // Offline: pick a photo (kept on the phone, "Uploads when you're back online"), fill in, Send.
      await goOffline(page);
      await openAttach(page, 'attach-event');
      await page.waitForSelector('[data-testid=event-sheet]', { timeout: 10000 });
      const uploadsBefore = cdn.uploads;
      await (await page.$('[data-testid=event-image-input]')).uploadFile(PHOTO);
      assert.ok(await waitFor(() => page.$('[data-testid=event-photo-waiting]'), 8000), 'the photo waits ("Uploads when you\'re back online")');
      assert.ok(!(await page.$('[data-testid=event-sheet-error]')), 'no error');
      const tomorrow = new Date(Date.now() + 24 * 60 * 60_000);
      await setValue(page, '[data-testid=event-title-input]', `Photo picnic ${stamp}`);
      await setValue(page, '[data-testid=event-date]', `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`);
      await setValue(page, '[data-testid=event-time]', '16:00');
      await page.screenshot({ path: path.join(SHOTS, 'event-photo-offline-sheet.png') });
      await click(page, '[data-testid=event-save]');
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=event-sheet]')), 8000), 'the event sheet closes');
      assert.ok(await waitFor(async () => (await queuedTexts(page)).some(text => text.includes(`Event: Photo picnic ${stamp}`) && /Waiting for connection/.test(text)), 8000), 'the event waits');
      const keptPhoto = await page.evaluate(() => new Promise(resolve => { const r = indexedDB.open('echat-offline'); r.onsuccess = () => { const q = r.result.transaction('outbox').objectStore('outbox').getAll(); q.onsuccess = () => resolve(q.result.filter(item => item.card?.event).map(item => ({ photo: item.cardPhoto instanceof Blob ? item.cardPhoto.size : 0, url: item.card.event.imageUrl || '' }))); }; r.onerror = () => resolve([]); }));
      assert.equal(keptPhoto.length, 1);
      assert.ok(keptPhoto[0].photo > 0 && !keptPhoto[0].url, 'the photo itself is kept on the phone with the event');
      assert.equal(cdn.uploads, uploadsBefore, 'nothing uploaded while offline');
      assert.equal((await events()).length, 0, 'nothing sent while offline');

      // The app is closed and opened again online: the photo uploads once, the event arrives once with it.
      await page.close();
      ({ page, errors } = await openPage(browser));
      allErrors.push(errors);
      await page.goto(`${stack.webUrl}/chat?chat=${kofi.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await events()).length === 1, 30000), 'the event arrives after the restart');
      await sleep(2500);
      const sent = await events();
      assert.equal(sent.length, 1, 'exactly once');
      assert.equal(sent[0].event.title, `Photo picnic ${stamp}`);
      assert.match(sent[0].event.imageUrl || '', /^https:\/\/res\.cloudinary\.com\/.+event-\d+\.jpg$/, 'with its photo');
      assert.equal(cdn.uploads - uploadsBefore, 1, 'the photo was uploaded once');
      assert.ok(await waitFor(async () => (await queuedTexts(page)).length === 0, 15000), 'nothing left waiting');
      await closePrompts(page);
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Photo picnic ${stamp}`), 15000), 'the event shows in the chat');
      await page.screenshot({ path: path.join(SHOTS, 'event-photo-sent.png') });
      assert.deepEqual(allErrors.flat(), [], 'no app errors');
    } finally {
      await browser.close();
    }
  });
  it('changing an event\'s photo offline: the card says the changes will be saved; when back online the photo uploads once and the event is changed once', async () => {
    const ama = await newAccount('Ama Edit Photo');
    const kofi = await newAccount('Kofi Edit Photo');
    const stamp = Date.now().toString(36);
    const made = await call(ama, 'POST', `/api/dm/${kofi.uid}`, { event: { title: `Beach day ${stamp}`, startAt: Date.now() + 2 * 24 * 60 * 60_000 }, clientId: `evt-photo-edit-${stamp}` });
    assert.equal(made.status, 201);
    const eventNow = async () => ((await call(kofi, 'GET', `/api/dm/${ama.uid}`)).json.messages || (await call(kofi, 'GET', `/api/dm/${ama.uid}`)).json).find(m => m._id === made.json._id)?.event;
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
    try {
      const { page, errors } = await openPage(browser);
      await page.goto(`${stack.webUrl}/chat?from=echat&chat=${kofi.uid}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', ama.email);
      await page.type('#echat-current-password', ama.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Beach day ${stamp}`), 20000), 'the event shows');
      await closePrompts(page);

      // Offline: open the event, Edit, pick a new photo (kept: "Uploads when you're back online"), Save.
      await goOffline(page);
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=event-open]')].pop().click());
      await page.waitForSelector('[data-testid=event-edit]', { timeout: 10000 });
      await page.evaluate(() => document.querySelector('[data-testid=event-edit]').click());
      await page.waitForSelector('[data-testid=event-sheet]', { timeout: 10000 });
      const uploadsBefore = cdn.uploads;
      await (await page.$('[data-testid=event-image-input]')).uploadFile(PHOTO);
      assert.ok(await waitFor(() => page.$('[data-testid=event-photo-waiting]'), 8000), 'the photo waits on the phone');
      await page.evaluate(() => document.querySelector('[data-testid=event-save]').click());
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=event-sheet]')), 8000), 'the edit sheet closes (no error)');
      await page.evaluate(() => document.querySelector('[data-testid=event-details-close]')?.click());
      assert.ok(await waitFor(async () => /saved when you're back online/.test(await page.$eval('[data-testid=event-change-waiting]', el => el.innerText).catch(() => '')), 8000), 'the card says the changes will be saved');
      await page.screenshot({ path: path.join(SHOTS, 'event-edit-waiting.png') });
      assert.ok(!(await eventNow()).imageUrl, 'not changed while offline');
      assert.equal(cdn.uploads, uploadsBefore, 'nothing uploaded while offline');

      // Back online: the photo uploads once and the event is changed once.
      await goOnline(page);
      assert.ok(await waitFor(async () => /^https:\/\/res\.cloudinary\.com\//.test((await eventNow())?.imageUrl || ''), 30000), 'the new photo is on the event');
      await sleep(2500);
      assert.equal(cdn.uploads - uploadsBefore, 1, 'uploaded once');
      assert.equal((await eventNow()).rev, 1, 'changed once');
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=event-change-waiting]')), 10000), 'the note is gone');
      assert.deepEqual(errors, [], 'no app errors');
    } finally {
      await browser.close();
    }
  });
});
