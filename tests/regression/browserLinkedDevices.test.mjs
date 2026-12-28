// (helpers shared with browserStatusPrivacy.test.mjs)
// Echat Chat > Updates (Phase 1) in a real browser: the ⋮ menu (Create channel, Status privacy, Starred,
// Events, Settings), the Status privacy screen (saved, kept after a reload), close-friends statuses, the Share
// button hidden when sharing is off, reshare, statuses that are Echat Chat only, and a feed post shared to a
// status from the main app. Several accounts; phone, tablet and desktop. Nothing leaves this computer.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { RUN } from '../harness/stack.mjs';
import { call, newAccount, resign, sleep, stack, waitFor } from '../harness/client.mjs';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file));
const SHOTS = path.join(RUN, 'screens');
fs.mkdirSync(SHOTS, { recursive: true });
const SIZES = { phone: { width: 390, height: 844, isMobile: true, hasTouch: true }, tablet: { width: 820, height: 1180, isMobile: true, hasTouch: true }, desktop: { width: 1366, height: 900 } };
const CDN = 'https://res.cloudinary.com/gcsxnba1/image/upload/v1/echat/test';
const NOTE = 'Changes to your privacy settings won’t affect statuses you shared already.';

async function openBrowser(viewport) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  const page = await browser.newPage();
  await page.setViewport(viewport);
  const errors = [];
  const hold = { listen: false };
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
    if (url.startsWith('https://res.cloudinary.com/')) return request.respond({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
    if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
    // A slow phone: Firestore's live updates never arrive.
    if (hold.listen && url.includes('/Listen/channel')) return request.abort();
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  return { browser, page, errors, hold };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
const click = (page, selector) => page.evaluate(sel => { const el = [...document.querySelectorAll(sel)].filter(item => item.offsetParent || item.getClientRects().length).pop(); el?.click(); return Boolean(el); }, selector);
const clickText = (page, selector, text) => page.evaluate((sel, words) => { const el = [...document.querySelectorAll(sel)].filter(item => (item.offsetParent || item.getClientRects().length) && item.innerText.trim().includes(words)).pop(); el?.click(); return Boolean(el); }, selector, text);
const has = async (page, selector) => Boolean(await page.$(selector));
const setValue = (page, selector, value) => page.$eval(selector, (input, v) => { const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, v); input.dispatchEvent(new Event('input', { bubbles: true })); }, value);
const befriend = async (a, b) => {
  assert.ok((await call(a, 'POST', '/api/friends/request', { toUserId: b.uid })).status < 300);
  assert.ok((await call(b, 'POST', '/api/friends/accept', { fromUserId: a.uid })).status < 300);
};
async function login(page, who, target, marker) {
  await page.goto(`${stack.webUrl}${target}`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  if (!(await page.$('#echat-login-email'))) await page.evaluate(() => { const el = [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent); el?.click(); });
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await waitFor(async () => (await bodyText(page)).includes(marker), 25000), `${who.name} sees "${marker}"`);
  await closePrompts(page);
}
const openMenu = async page => { await click(page, 'button[aria-label="More"]'); await page.waitForSelector('[data-testid=header-menu]', { timeout: 5000 }); };
const goUpdates = async page => { await click(page, '[data-testid=chat-tab-updates]'); await page.waitForSelector('[data-testid=updates-tab]', { timeout: 10000 }); };
const storyCards = page => page.$$eval('[data-testid=story-card]', cards => cards.map(card => card.getAttribute('aria-label') || ''));


describe('Echat Chat Linked devices (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('link a computer with the QR code / code, same chats live on both, refresh, unlink cuts it off at once (phone + desktop)', async () => {
    const owner = await newAccount('Ola Linked');
    const friend = await newAccount('Femi Linked');
    await befriend(owner, friend);
    const stamp = Date.now().toString(36);
    await call(friend, 'POST', `/api/dm/${owner.uid}`, { text: `Before linking ${stamp}` });
    const phone = await openBrowser(SIZES.phone);
    const computer = await openBrowser(SIZES.desktop);
    try {
      const { page } = phone;
      const pc = computer.page;
      await login(page, owner, '/chat?from=echat', `Before linking ${stamp}`);
      // Settings has Linked devices too.
      await click(page, '[data-testid=chat-tab-settings]');
      await page.waitForSelector('[data-testid=settings-linked-devices]', { timeout: 10000 });
      await click(page, '[data-testid=settings-linked-devices]');
      await page.waitForSelector('[data-testid=linked-device]', { timeout: 10000 });
      // This phone (plus the test's own API helper, which also counts as a device of this account).
      const before = (await page.$$('[data-testid=linked-device]')).length;
      const qrRows = () => page.$$eval('[data-testid=linked-device]', rows => rows.filter(row => /Linked with QR code/.test(row.innerText)).length);

      // The computer: not logged in, "Link with QR code" shows a QR code, a countdown and the 8-letter code.
      await pc.goto(`${stack.webUrl}/chat`, { waitUntil: 'domcontentloaded' });
      await pc.waitForSelector('[data-testid=link-with-qr-button]', { timeout: 25000 });
      // How the login screen looks on a phone with the new button.
      await pc.setViewport(SIZES.phone);
      await pc.waitForSelector('[data-testid=link-with-qr-button]', { visible: true, timeout: 25000 });
      await sleep(800);
      await pc.screenshot({ path: path.join(SHOTS, 'chat-login-link-button-phone.png') });
      await pc.setViewport(SIZES.desktop);
      await pc.waitForSelector('[data-testid=link-with-qr-button]', { visible: true, timeout: 25000 });
      await sleep(800);
      await click(pc, '[data-testid=link-with-qr-button]');
      await pc.waitForSelector('[data-testid=link-qr]', { timeout: 15000 });
      const code = await pc.$eval('[data-testid=link-code]', el => el.innerText.trim());
      assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      assert.match(await pc.$eval('[data-testid=link-countdown]', el => el.innerText), /New code in (5\d|60) s/);
      // The QR code really holds just the link id (when this Chrome can read QR codes).
      const qrText = await pc.evaluate(async () => {
        if (!('BarcodeDetector' in window)) return 'no-detector';
        const img = document.querySelector('[data-testid=link-qr]');
        const found = await new window.BarcodeDetector({ formats: ['qr_code'] }).detect(img).catch(() => []);
        return found[0]?.rawValue || 'none';
      });
      if (qrText !== 'no-detector' && qrText !== 'none') assert.match(qrText, /^echat-link:[\w-]{20,}$/, 'QR holds only the link id');
      assert.equal(/token|password|eyJ/i.test(qrText), false, 'no login token in the QR code');
      await pc.screenshot({ path: path.join(SHOTS, 'link-with-qr-desktop.png') });

      // The phone: Link a device > Enter code instead > see the device > Link this device.
      await click(page, '[data-testid=link-a-device]');
      await page.waitForSelector('[data-testid=link-a-device-screen]', { timeout: 5000 });
      await click(page, '[data-testid=link-enter-code]');
      await page.waitForSelector('[data-testid=link-code-input]', { timeout: 5000 });
      await page.type('[data-testid=link-code-input]', code.replace('-', '').toLowerCase());
      await click(page, '[data-testid=link-code-submit]');
      await page.waitForSelector('[data-testid=link-confirm]', { timeout: 10000 });
      assert.match(await page.$eval('[data-testid=link-confirm]', el => el.innerText), /Link this device\?[\s\S]*(Chrome|Mac)/);
      assert.ok(await waitFor(async () => Boolean(await pc.$('[data-testid=link-scanned]')), 8000), 'the computer shows "Scanned"');
      await page.screenshot({ path: path.join(SHOTS, 'link-confirm-phone.png') });
      await click(page, '[data-testid=link-approve]');
      await page.waitForSelector('[data-testid=linked-notice]', { timeout: 10000 });

      // The computer signs in to the same account (no password) and has the same chats.
      assert.ok(await waitFor(async () => (await bodyText(pc)).includes(`Before linking ${stamp}`), 30000), 'the computer opens the same chats');
      assert.equal(Boolean(await pc.$('#echat-login-email')), false, 'no login form');
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=linked-device]')).length === before + 1 && (await qrRows()) === 1, 15000), 'the phone lists the computer, marked Linked with QR code');

      // Messages on both, live: a new message from Femi reaches both; one sent from the computer reaches the phone.
      await call(friend, 'POST', `/api/dm/${owner.uid}`, { text: `To both devices ${stamp}` });
      for (const p of [page, pc]) assert.ok(await waitFor(async () => (await bodyText(p)).includes(`To both devices ${stamp}`), 15000), 'arrives live on each device');
      await clickText(pc, 'button', 'Femi Linked');
      await pc.waitForSelector('textarea[aria-label="Type a message"]', { timeout: 10000 });
      await pc.type('textarea[aria-label="Type a message"]', `Sent from the computer ${stamp}`);
      await pc.keyboard.press('Enter');
      const friendSees = async () => { const chat = (await call(friend, 'GET', `/api/dm/${owner.uid}`)).json; return (Array.isArray(chat) ? chat : chat.messages).filter(m => m.text === `Sent from the computer ${stamp}`).length; };
      assert.ok(await waitFor(async () => (await friendSees()) === 1, 15000), 'Femi gets it once');
      // The phone's chat list (Back closes Linked devices, then the Chats tab) shows it, without a refresh.
      await page.goBack();
      await page.waitForSelector('[data-testid=linked-devices]', { hidden: true, timeout: 5000 });
      await click(page, '[data-testid=chat-tab-chats]');
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Sent from the computer ${stamp}`), 15000), 'and the phone shows it live');

      // Refresh the computer: still linked, chats still there.
      await pc.reload({ waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await bodyText(pc)).includes(`Sent from the computer ${stamp}`), 30000), 'still linked after a refresh');
      await sleep(1200);

      // Unlink from the phone (Chats ⋮ > Linked devices): the computer is thrown out at once, and stays out.
      await click(page, 'button[aria-label="More"]');
      await page.waitForSelector('[data-testid=menu-linked-devices]', { timeout: 5000 });
      await click(page, '[data-testid=menu-linked-devices]');
      assert.ok(await waitFor(async () => (await qrRows()) === 1, 10000), 'the computer is listed');
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=linked-device]')].find(row => /Linked with QR code/.test(row.innerText))?.querySelector('[data-testid=linked-device-logout]')?.click());
      await sleep(600);
      await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.offsetParent && b.innerText.trim() === 'Log out' && !b.closest('[data-testid=linked-device]')).pop()?.click());
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=linked-device]')).length === before && (await qrRows()) === 0, 10000), 'gone from the list');
      assert.ok(await waitFor(async () => Boolean(await pc.$('#echat-login-email')) || Boolean(await pc.$('[data-testid=link-with-qr-button]')), 20000), 'the computer is logged out at once');
      await call(friend, 'POST', `/api/dm/${owner.uid}`, { text: `After unlinking ${stamp}` });
      await pc.reload({ waitUntil: 'domcontentloaded' });
      await sleep(4000);
      assert.equal((await bodyText(pc)).includes(`After unlinking ${stamp}`), false, 'the unlinked computer can\'t read new messages');
      assert.ok(Boolean(await pc.$('#echat-login-email')) || Boolean(await pc.$('[data-testid=link-with-qr-button]')), 'still at the login screen after a refresh');
      // The phone keeps working.
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`After unlinking ${stamp}`) || (await call(owner, 'GET', '/api/dm/conversations')).status === 200, 10000));
      assert.deepEqual(phone.errors.filter(message => !/Failed to fetch/.test(message)), [], 'no page errors on the phone');
    } finally { await phone.browser.close(); await computer.browser.close(); }
  });
});
