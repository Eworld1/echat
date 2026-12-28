// Echat Chat "You (Message yourself)" in real Chrome: the same account on a phone and a computer.
// The row in Chats, the chat (no call buttons, only fitting menu items), notes, a link, a photo and a document,
// the computer gets them live, forward from a friend's chat (says who wrote it), search, delete one, clear, and
// the main Echat app's Messages never lists it. Uploads are answered inside the test; nothing leaves this computer.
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
const FILES = path.join(RUN, 'self-chat-files');
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(FILES, { recursive: true });
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const DESKTOP = { width: 1366, height: 900 };

/** A real one-colour PNG. */
function png(width, height, [r, g, b]) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const byte of buf) c = table[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set([r, g, b], y * (width * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const GREEN = png(100, 100, [20, 150, 60]);
fs.writeFileSync(path.join(FILES, 'receipt.png'), png(160, 120, [200, 30, 30]));
fs.writeFileSync(path.join(FILES, 'notes.pdf'), Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'));

async function openBrowser(viewport) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  const page = await browser.newPage();
  await page.setViewport(viewport);
  const errors = [];
  page.on('pageerror', error => { if (!/fetchDynamicConfig|installations/.test(`${error.message} ${error.stack || ''}`)) errors.push(`${error.message} @ ${page.url()} ${String(error.stack || '').split('\n').slice(1, 5).join(' | ')}`); });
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
  let uploads = 0;
  page.on('request', request => {
    const url = request.url();
    const cors = { 'access-control-allow-origin': '*' };
    if (url.startsWith('https://api.cloudinary.com/')) {
      if (request.method() === 'OPTIONS') return request.respond({ status: 204, headers: { ...cors, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' } });
      const name = ((request.postData() || '').match(/filename="([^"]+)"/) || [])[1] || 'file';
      const kind = /\.(png|jpe?g|webp|gif)$/i.test(name) ? 'image' : 'raw';
      uploads += 1;
      return request.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ secure_url: `https://res.cloudinary.com/gcsxnba1/${kind}/upload/v1/echat/test/${uploads}-${name.replace(/[^\w.-]/g, '_')}`, resource_type: kind }) });
    }
    if (url.startsWith('https://res.cloudinary.com/')) return request.respond({ status: 200, contentType: 'image/png', headers: cors, body: GREEN });
    if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  return { browser, page, errors };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
const clickText = (page, pattern, root = 'button') => page.evaluate((source, selector) => { const re = new RegExp(source, 'i'); const el = [...document.querySelectorAll(selector)].filter(b => re.test((b.innerText || '').trim()) && (b.offsetParent || b.getClientRects().length)).pop(); el?.click(); return Boolean(el); }, pattern.source, root);
async function loginChat(page, who) {
  await page.goto(`${stack.webUrl}/chat?from=echat`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=self-chat-row]')), 25000), `${who.name} sees "You (Message yourself)"\n${(await bodyText(page)).slice(0, 400)}`);
  await closePrompts(page);
}
const selfChat = async who => { const data = (await call(who, 'GET', `/api/dm/${who.uid}`)).json; return Array.isArray(data) ? data : data.messages; };
const box = 'textarea[aria-label="Type a message"]';
const sendText = async (page, text) => {
  await page.waitForSelector(box, { timeout: 10000 });
  await page.click(box);
  await page.type(box, text);
  await page.evaluate(() => document.querySelector('button[aria-label="Send message"]').click());
};
const messageMenu = (page, words) => page.evaluate(t => { const el = [...document.querySelectorAll('[data-testid=chat-messages] *')].filter(n => (n.textContent || '').includes(t)).pop(); el?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); return Boolean(el); }, words);
const openSelf = async page => {
  await page.evaluate(() => document.querySelector('[data-testid=self-chat-row]').click());
  assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=self-chat-title]')) && Boolean(await page.$(box)), 10000), 'the personal chat opens');
};

describe('Echat Chat: You (Message yourself), real browser', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('row, notes, link, photo, document, live on my computer, forward with the writer, search, delete, clear; never in the main app', async () => {
    const me = await newAccount('Self UI Owner');
    const aminata = await newAccount('Self UI Aminata');
    const stamp = Date.now().toString(36);
    assert.ok((await call(me, 'POST', '/api/friends/request', { toUserId: aminata.uid })).status < 300);
    assert.ok((await call(aminata, 'POST', '/api/friends/accept', { fromUserId: me.uid })).status < 300);
    const meeting = `Meeting moved to 5 pm ${stamp}`;
    await call(aminata, 'POST', `/api/dm/${me.uid}`, { text: meeting });
    const P = await openBrowser(PHONE); const D = await openBrowser(DESKTOP);
    try {
      const page = P.page;
      await loginChat(page, me);
      await loginChat(D.page, me);
      // The row: name and the bookmark picture, before anything is saved.
      assert.match(await page.$eval('[data-testid=self-chat-row]', el => el.innerText), /You \(Message yourself\)/);
      assert.ok(await page.$('[data-testid=self-chat-row] [data-testid=self-chat-avatar]'), 'bookmark picture');
      await page.screenshot({ path: path.join(SHOTS, 'self-chat-list-phone.png') });

      // The chat: my own, no calls, no Go live / Block / Contact info.
      await openSelf(page);
      assert.equal(await page.$('button[aria-label="Voice call"]'), null, 'no voice call');
      assert.equal(await page.$('button[aria-label="Video call"]'), null, 'no video call');
      await page.evaluate(() => document.querySelector('[aria-label="Chat options"]').click());
      await page.waitForSelector('[data-testid=chat-menu]', { timeout: 5000 });
      const menu = await page.$eval('[data-testid=chat-menu]', el => el.innerText);
      for (const word of ['Search', 'Media, links and docs', 'Clear chat']) assert.ok(menu.includes(word), `menu has ${word}`);
      for (const word of ['Go live', 'Block', 'Contact info', 'Mute notifications', 'Disappearing messages', 'Lock chat']) assert.ok(!menu.includes(word), `menu has no ${word}`);
      await page.evaluate(() => document.querySelector('[aria-label="Close menu"]').click());

      // Notes and a link: saved, shown, and on my computer at once.
      const note = `Buy rice and oil ${stamp}`;
      await sendText(page, note);
      assert.ok(await waitFor(async () => (await selfChat(me)).some(m => m.text === note), 10000), 'saved');
      assert.ok(await waitFor(async () => (await bodyText(D.page)).includes(note), 10000), 'my computer gets it live (in the list)');
      await sendText(page, `Form https://example.com/form/${stamp}`);
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`https://example.com/form/${stamp}`), 10000), 'the link shows');
      // Saved links are listed under Media, links and docs → Links.
      const links = (await call(me, 'GET', `/api/chat-media?chat=dm:${me.uid}&type=links`)).json;
      assert.ok(JSON.stringify(links).includes(`https://example.com/form/${stamp}`), `in Links: ${JSON.stringify(links).slice(0, 300)}`);
      // A photo and a document.
      await (await page.$('[data-testid=gallery-input]')).uploadFile(path.join(FILES, 'receipt.png'));
      await page.waitForSelector('[data-testid=media-composer]', { timeout: 10000 });
      await page.evaluate(() => document.querySelector('[data-testid=media-send]').click());
      assert.ok(await waitFor(async () => (await selfChat(me)).some(m => m.attachments?.[0]?.mimeType?.startsWith('image/')), 20000), 'photo saved');
      await (await page.$('[data-testid=document-input]')).uploadFile(path.join(FILES, 'notes.pdf'));
      await page.waitForSelector('button[aria-label="Send message"]', { timeout: 5000 });
      await page.evaluate(() => document.querySelector('button[aria-label="Send message"]').click());
      assert.ok(await waitFor(async () => (await selfChat(me)).some(m => m.attachments?.[0]?.name === 'notes.pdf'), 20000), 'document saved');
      assert.ok((await selfChat(me)).every(m => m.readAt), 'never unread');
      await page.screenshot({ path: path.join(SHOTS, 'self-chat-phone.png') });

      // Forward from Aminata's chat: "You (Message yourself)" is first in the list; the copy says who wrote it.
      await page.evaluate(() => document.querySelector('button[aria-label="Back"]').click());
      assert.ok(await waitFor(() => page.evaluate(() => { const row = [...document.querySelectorAll('.ec-chat-row')].find(el => /Self UI Aminata/.test(el.innerText)); row?.click(); return Boolean(row); }), 10000), 'open Aminata');
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(meeting), 10000));
      await messageMenu(page, meeting);
      await waitFor(async () => Boolean(await page.$('[role=menu][aria-label="Message options"]')), 5000);
      assert.ok(await clickText(page, /^forward$/), 'Forward');
      await page.waitForSelector('[data-testid=forward-self]', { timeout: 5000 });
      assert.match(await page.$eval('[data-testid=forward-sheet] li', el => el.innerText), /You \(Message yourself\)/, 'first in the list');
      await page.evaluate(() => document.querySelector('[data-testid=forward-self]').click());
      await page.evaluate(() => document.querySelector('[data-testid=forward-send]').click());
      assert.ok(await waitFor(async () => (await selfChat(me)).some(m => m.text === meeting && m.forwarded && m.forwardedFrom?.name === 'Self UI Aminata'), 10000), 'forwarded into my chat with the writer');
      assert.ok(!(await call(aminata, 'GET', `/api/dm/${aminata.uid}`)).json?.length, 'nothing went to Aminata');
      await page.evaluate(() => document.querySelector('button[aria-label="Back"]').click());
      await openSelf(page);
      assert.ok(await waitFor(async () => (await page.$$eval('[data-testid=forwarded-label]', els => els.map(el => el.innerText))).some(text => /Forwarded · from Self UI Aminata/.test(text)), 10000), '"Forwarded · from Self UI Aminata"');

      // Search in it.
      await page.evaluate(() => document.querySelector('[aria-label="Chat options"]').click());
      assert.ok(await clickText(page, /^Search$/, '[data-testid=chat-menu] button'), 'Search');
      await page.waitForSelector('input[aria-label="Search in this chat"]', { timeout: 5000 });
      await page.type('input[aria-label="Search in this chat"]', 'rice');
      assert.ok(await waitFor(async () => (await page.$eval('[data-testid=chat-search-count]', el => el.innerText)) === '1 of 1', 5000), 'found once');
      await page.evaluate(() => document.querySelector('button[aria-label="Close search"]').click());

      // Delete one.
      await messageMenu(page, note);
      await waitFor(async () => Boolean(await page.$('[role=menu][aria-label="Message options"]')), 5000);
      assert.ok(await clickText(page, /^delete$/), 'Delete');
      assert.ok(await waitFor(async () => Boolean(await page.$('[role=alertdialog]')), 5000), 'asks first');
      const dialog = await page.$eval('[role=alertdialog]', el => el.innerText);
      assert.ok(!/everyone/i.test(dialog), `my own chat: no "for everyone" (${dialog})`);
      assert.ok(await clickText(page, /Delete for me$/, '[role=alertdialog] button'), 'Delete for me');
      assert.ok(await waitFor(async () => !(await selfChat(me)).some(m => m.text === note), 10000), 'deleted');
      assert.ok(await waitFor(async () => !(await bodyText(page)).includes(note), 5000), 'gone from the screen');

      // Clear it: empty, and still offered in Chats.
      await page.evaluate(() => document.querySelector('[aria-label="Chat options"]').click());
      assert.ok(await clickText(page, /^Clear chat$/, '[data-testid=chat-menu] button'), 'Clear chat');
      await sleep(300);
      assert.ok(await clickText(page, /^Clear chat$/), 'confirm');
      assert.ok(await waitFor(async () => (await selfChat(me)).length === 0, 10000), 'cleared');
      await page.evaluate(() => document.querySelector('button[aria-label="Back"]').click());
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=self-chat-row]')), 10000), 'still in Chats');

      // The main Echat app's Messages: Aminata's chat, never "Message yourself".
      await call(me, 'POST', `/api/dm/${me.uid}`, { text: `Main app check ${stamp}` });
      await D.page.goto(`${stack.webUrl}/messages`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await bodyText(D.page)).includes('Self UI Aminata'), 25000), 'main app Messages loaded');
      await sleep(1500);
      const mainText = await bodyText(D.page);
      assert.ok(!mainText.includes('Message yourself') && !mainText.includes(`Main app check ${stamp}`), 'no personal chat in the main app');
      for (const side of [P, D]) assert.deepEqual(side.errors, [], 'no page errors');
    } finally {
      await P.browser.close(); await D.browser.close();
    }
  });
});
