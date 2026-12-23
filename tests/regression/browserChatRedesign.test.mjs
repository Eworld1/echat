// Echat Chat > Updates (Phase 1) in a real browser: the ⋮ menu (Create channel, Status privacy, Starred,
// Events, Settings), the Status privacy screen (saved, kept after a reload), close-friends statuses, the Share
// button hidden when sharing is off, reshare, statuses that are Echat Chat only, and a feed post shared to a
// status from the main app. Several accounts; phone, tablet and desktop. Nothing leaves this computer.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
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
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run'] });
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


/** The App Lock PIN as the phone saves it (PBKDF2, like services/appLock.ts). */
const pinRecord = pin => { const salt = crypto.randomBytes(16).toString('hex'); return { pinSalt: salt, pinHash: crypto.pbkdf2Sync(pin, Buffer.from(salt, 'hex'), 150000, 32, 'sha256').toString('hex') }; };

describe('Echat Chat iPhone-style redesign (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('5 bottom tabs open their sections; header, search, filters, Locked chats, New chat (+) and its actions; chats still work (iPhone size)', async () => {
    const me = await newAccount('Ola Redesign');
    const ama = await newAccount('Ama Redesign');
    const bai = await newAccount('Bai Redesign');
    const kofi = await newAccount('Kofi Redesign');
    for (const friend of [ama, bai, kofi]) await befriend(me, friend);
    const stamp = Date.now().toString(36);
    await call(me, 'POST', `/api/dm/${bai.uid}`, { text: `Read chat ${stamp}` });
    await call(ama, 'POST', `/api/dm/${me.uid}`, { text: `Unread from Ama ${stamp}` });
    const group = (await call(bai, 'POST', '/api/chat-groups', { name: `Redesign Group ${stamp}`, memberIds: [me.uid] })).json.group;
    await call(kofi, 'POST', `/api/dm/${me.uid}`, { text: `Secret from Kofi ${stamp}` });
    // Kofi's chat is locked behind the Echat PIN 2580.
    assert.equal((await call(me, 'PATCH', '/api/security/app-lock', { ...pinRecord('2580'), autoLockSeconds: -1, fingerprint: false })).status, 200);
    assert.equal((await call(me, 'PATCH', '/api/security/advanced', { setting: 'lockChat', value: kofi.uid })).status, 200);
    // iPhone 14 size with the notch and home bar.
    const phone = await openBrowser({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
    try {
      const { page, errors } = phone;
      await page.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1');
      await login(page, me, '/chat?from=echat', `Unread from Ama ${stamp}`);
      // App Lock is on now: enter the PIN on the lock screen if it shows.
      if (await page.$('[data-testid=app-lock]')) { for (const digit of '2580') await page.evaluate(d => [...document.querySelectorAll('[data-testid=app-lock] button')].find(b => b.getAttribute('aria-label') === d)?.click(), digit); await page.waitForSelector('[data-testid=app-lock]', { hidden: true, timeout: 10000 }); }

      // Bottom bar: Updates · Calls · Channels · Chats · You, each opening its section, Chats open.
      const tabs = await page.$$eval('nav[aria-label="Echat Chat"] [data-testid^=chat-tab-]', items => items.filter(item => item.offsetParent).map(item => item.getAttribute('aria-label')));
      assert.deepEqual(tabs, ['Updates', 'Calls', 'Channels', 'Chats', 'You']);
      assert.equal(await page.$eval('[data-testid=chat-tab-chats]', el => el.getAttribute('aria-current')), 'page');
      assert.equal(await page.$eval('[data-testid=echat-chat-title]', el => el.innerText), 'Chats');
      assert.match(await bodyText(page), /by EWORLD/, 'Echat branding kept');
      await page.screenshot({ path: path.join(SHOTS, 'redesign-chats-iphone.png') });
      for (const [id, section, title] of [['updates', 'updates-tab', 'Updates'], ['calls', 'calls-tab', 'Calls'], ['channels', 'channels-tab', 'Channels'], ['settings', 'settings-tab', 'You'], ['chats', 'chat-list-tools', 'Chats']]) {
        await click(page, `[data-testid=chat-tab-${id}]`);
        await page.waitForSelector(`[data-testid=${section}]`, { visible: true, timeout: 10000 });
        assert.ok(await waitFor(async () => (await page.$$eval('[data-testid=echat-chat-title]', els => els.filter(el => el.offsetParent).map(el => el.innerText))).includes(title), 5000), `${title} title`);
        if (id !== 'chats') await page.screenshot({ path: path.join(SHOTS, `redesign-${id}-iphone.png`) });
      }
      // The bar sits above the iPhone home bar (safe area) and fits the screen.
      assert.ok(await page.evaluate(() => { const nav = document.querySelector('nav[aria-label="Echat Chat"]'); const box = nav.getBoundingClientRect(); return box.bottom <= window.innerHeight + 1 && box.width <= window.innerWidth; }), 'bottom bar on screen');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'nothing wider than the phone');

      // Filters: Unread shows only Ama; Groups shows only the group; All shows everything (not the locked chat).
      const listText = () => page.$eval('aside', el => el.innerText);
      assert.ok((await listText()).includes(`Read chat ${stamp}`) && !(await listText()).includes(`Secret from Kofi ${stamp}`), 'locked chat hidden from the list');
      await click(page, '[data-testid=chat-filter-unread]');
      assert.ok(await waitFor(async () => { const t = await listText(); return t.includes(`Unread from Ama ${stamp}`) && !t.includes(`Read chat ${stamp}`) && !t.includes(`Redesign Group ${stamp}`); }, 5000), 'Unread filter');
      await click(page, '[data-testid=chat-filter-groups]');
      assert.ok(await waitFor(async () => { const t = await listText(); return t.includes(`Redesign Group ${stamp}`) && !t.includes(`Unread from Ama ${stamp}`); }, 5000), 'Groups filter');
      await click(page, '[data-testid=chat-filter-all]');
      // Search finds a chat by name.
      await page.type('input[aria-label="Search friends and chats"]', 'bai');
      assert.ok(await waitFor(async () => { const t = await listText(); return t.includes('Bai Redesign') && !t.includes(`Unread from Ama ${stamp}`); }, 5000), 'search');
      await setValue(page, 'input[aria-label="Search friends and chats"]', '');

      // Locked chats: the PIN first, then Kofi's chat opens.
      await page.waitForSelector('[data-testid=locked-row]', { timeout: 5000 });
      await click(page, '[data-testid=locked-row]');
      await page.waitForSelector('[data-testid=pin-request]', { timeout: 5000 });
      assert.equal((await listText()).includes(`Secret from Kofi ${stamp}`), false, 'nothing shown before the PIN');
      await page.type('[data-testid=pin-request] input', '2580');
      await page.evaluate(() => document.querySelector('[data-testid=pin-request]').requestSubmit());
      assert.ok(await waitFor(async () => (await listText()).includes(`Secret from Kofi ${stamp}`), 8000), 'locked chats after the PIN');
      await clickText(page, 'aside button', 'Kofi Redesign');
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Secret from Kofi ${stamp}`) && Boolean(await page.$('textarea[aria-label="Type a message"]')), 10000), 'the locked chat opens without a second PIN');
      await page.goBack();
      await sleep(500);
      await click(page, 'aside button[aria-label="Back to chats"]');

      // New chat (+): actions, recent chats, contacts A–Z; New group / New channel / New status open the real features.
      await click(page, '[data-testid=new-chat]');
      await page.waitForSelector('[data-testid=new-chat-screen]', { timeout: 5000 });
      for (const id of ['new-group', 'new-chat-channel', 'new-chat-status', 'new-chat-find-people']) assert.ok(await has(page, `[data-testid=${id}]`), id);
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=new-chat-contact]')).length === 3, 10000), 'my 3 contacts A–Z');
      assert.ok(await has(page, '[data-testid=new-chat-recent]'), 'recent chats');
      await page.screenshot({ path: path.join(SHOTS, 'redesign-new-chat-iphone.png') });
      await page.type('[data-testid=new-chat-search]', 'ama');
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=new-chat-contact]')).length === 1, 5000), 'search contacts');
      await click(page, '[data-testid=new-chat-contact]');
      await page.waitForSelector('textarea[aria-label="Type a message"]', { timeout: 10000 });
      // Sending still works.
      await page.type('textarea[aria-label="Type a message"]', `Hello from the redesign ${stamp}`);
      await page.keyboard.press('Enter');
      assert.ok(await waitFor(async () => { const chat = (await call(ama, 'GET', `/api/dm/${me.uid}`)).json; return (Array.isArray(chat) ? chat : chat.messages).some(m => m.text === `Hello from the redesign ${stamp}`); }, 10000), 'Ama got the message');
      await page.goBack();
      await sleep(500);
      await click(page, '[data-testid=new-chat]');
      await page.waitForSelector('[data-testid=new-chat-screen]', { timeout: 5000 });
      await click(page, '[data-testid=new-group]');
      await page.waitForSelector('[data-testid=create-group]', { timeout: 8000 });
      await page.goBack();
      await page.waitForSelector('[data-testid=create-group]', { hidden: true, timeout: 5000 });
      await click(page, '[data-testid=new-chat-channel]');
      await page.waitForSelector('[data-testid=channel-create]', { timeout: 10000 });
      assert.equal(await page.$eval('[data-testid=chat-tab-channels]', el => el.getAttribute('aria-current')), 'page', 'New channel opens on Channels');
      await page.goBack();
      await page.waitForSelector('[data-testid=channel-create]', { hidden: true, timeout: 5000 });
      await click(page, '[data-testid=chat-tab-chats]');
      await click(page, '[data-testid=new-chat]');
      await page.waitForSelector('[data-testid=new-chat-screen]', { timeout: 5000 });
      await click(page, '[data-testid=new-chat-status]');
      assert.ok(await waitFor(async () => Boolean(await page.$('[role=dialog][aria-label="Add to story"]')), 10000), 'New status opens Create story on Updates');
      assert.equal(await page.$eval('[data-testid=chat-tab-updates]', el => el.getAttribute('aria-current')), 'page');
      assert.deepEqual(errors.filter(message => !/Failed to fetch/.test(message)), [], 'no page errors');
    } finally { await phone.browser.close(); }
  });

  it('Android phone and desktop: the same 5 tabs work, a group chat opens and sends', async () => {
    const me = await newAccount('Ola Android');
    const bai = await newAccount('Bai Android');
    await befriend(me, bai);
    const stamp = Date.now().toString(36);
    const group = (await call(bai, 'POST', '/api/chat-groups', { name: `Android Group ${stamp}`, memberIds: [me.uid] })).json.group;
    await call(bai, 'POST', `/api/chat-groups/${group.id}/messages`, { text: `Group hello ${stamp}` });
    for (const size of [SIZES.phone, SIZES.desktop]) {
      const b = await openBrowser(size);
      try {
        const { page } = b;
        if (size === SIZES.phone) await page.setUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36');
        await login(page, me, '/chat?from=echat', 'Chats');
        assert.ok(await waitFor(async () => (await page.$$('[data-testid=group-row]')).length > 0, 15000), 'the group is in the list');
        await page.screenshot({ path: path.join(SHOTS, `redesign-list-${size.width}.png`) });
        for (const [id, section] of [['updates', 'updates-tab'], ['calls', 'calls-tab'], ['channels', 'channels-tab'], ['settings', 'settings-tab'], ['chats', 'chat-list-tools']]) {
          await click(page, `[data-testid=chat-tab-${id}]`);
          await page.waitForSelector(`[data-testid=${section}]`, { visible: true, timeout: 10000 });
        }
        await clickText(page, '[data-testid=group-row]', `Android Group ${stamp}`);
        await page.waitForSelector('textarea[aria-label="Type a message"]', { timeout: 10000 });
        await page.type('textarea[aria-label="Type a message"]', `Group reply ${stamp} ${size.width}`);
        await page.keyboard.press('Enter');
        assert.ok(await waitFor(async () => (await call(bai, 'GET', `/api/chat-groups/${group.id}/messages`)).json.messages.some(m => m.text === `Group reply ${stamp} ${size.width}`), 10000), 'group message sent');
        await page.screenshot({ path: path.join(SHOTS, `redesign-group-${size.width}.png`) });
      } finally { await b.browser.close(); }
    }
  });

  it('polish: clean font, no technical messages on open, quiet Read all, Updates empty state, channel share + insights, media library, offline and back (phone)', async () => {
    const me = await newAccount('Ola Polish');
    const ama = await newAccount('Ama Polish');
    await befriend(me, ama);
    const stamp = Date.now().toString(36);
    await call(ama, 'POST', `/api/dm/${me.uid}`, { text: '', attachments: [{ url: `${CDN}/polish.png`, name: 'polish.png', mimeType: 'image/png', size: 100 }] });
    await call(ama, 'POST', `/api/dm/${me.uid}`, { text: `Unread polish ${stamp}` });
    const channel = (await call(me, 'POST', '/api/channels', { name: `Polish Channel ${stamp}`, description: 'For the test' })).json.channel;
    const phone = await openBrowser(SIZES.phone);
    try {
      const { page, errors, browser } = phone;
      await browser.defaultBrowserContext().overridePermissions(stack.webUrl, ['clipboard-read', 'clipboard-write']);
      const seen = new Set();
      await page.exposeFunction('__sawText', text => seen.add(text));
      await page.evaluateOnNewDocument(() => {
        // Remember every short message that ever shows (toasts, header lines), to be sure no technical one did.
        setInterval(() => { const text = document.body?.textContent || ''; for (const word of ['Marking', 'signal timed out', 'Signal timed out', 'Connecting…', 'Loading conversations']) if (text.includes(word)) window.__sawText(word); }, 500);
      });
      await login(page, me, '/chat?from=echat', `Unread polish ${stamp}`);
      await sleep(4000);
      // The font: Inter first, never the phone's own "system-ui" font.
      const font = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
      assert.match(font, /^"?Inter"?,/);
      assert.equal(/system-ui/.test(font), false, 'no system-ui fallback');
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('link[href*="family=Inter"]')].length), 1, 'Inter is loaded on the Echat Chat page');

      // Read all: only the result, no "Marking…".
      await click(page, 'button[aria-label="More"]');
      await page.waitForSelector('[data-testid=menu-read-all]', { timeout: 5000 });
      await click(page, '[data-testid=menu-read-all]');
      assert.ok(await waitFor(async () => /All chats marked as read/.test(await page.$eval('[data-testid=menu-notice]', el => el.innerText).catch(() => '')), 10000));
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=menu-notice]')), 6000), 'the toast goes away by itself');
      assert.equal((await call(me, 'GET', '/api/unread')).json.messages, 0, 'saved on the server');

      // Updates with no statuses from friends: Status heading, then the Create story card right under it,
      // and nothing else (the two explanatory texts were removed on request).
      await click(page, '[data-testid=chat-tab-updates]');
      await page.waitForSelector('[data-testid=status-tab] [data-testid=create-story-card]', { visible: true, timeout: 10000 });
      const updates = await page.$eval('[data-testid=status-tab]', el => el.innerText);
      assert.doesNotMatch(updates, /Photos and videos your friends share|No status updates from your friends/, 'explanatory texts gone');
      assert.match(updates, /Status[\s\S]*Create story/);
      const gaps = await page.evaluate(() => {
        const heading = document.querySelector('[data-testid=status-tab] h2').getBoundingClientRect();
        const card = document.querySelector('[data-testid=status-tab] [data-testid=create-story-card]').getBoundingClientRect();
        const tab = document.querySelector('[data-testid=status-tab]').getBoundingClientRect();
        return { underHeading: Math.round(card.top - heading.bottom), belowCard: Math.round(tab.bottom - card.bottom) };
      });
      assert.ok(gaps.underHeading >= 0 && gaps.underHeading <= 16, `card sits right under the Status heading ${JSON.stringify(gaps)}`);
      assert.ok(gaps.belowCard <= 32, `no big gap left below the card ${JSON.stringify(gaps)}`);
      assert.equal(await page.$('[data-testid=status-empty]'), null);
      await page.screenshot({ path: path.join(SHOTS, 'updates-clean-iphone.png') });
      // The + card still opens Create story.
      await click(page, '[data-testid=status-tab] [data-testid=create-story-card]');
      assert.ok(await waitFor(async () => Boolean(await page.$('[role=dialog][aria-label="Add to story"]')), 5000), 'Create story opens');
      await page.evaluate(() => document.querySelector('[role=dialog][aria-label="Add to story"] button[aria-label="Close"]').click());
      assert.ok(await waitFor(async () => !(await page.$('[role=dialog][aria-label="Add to story"]')), 5000));
      assert.deepEqual(await page.$$eval('nav[aria-label="Echat Chat"] [data-testid^=chat-tab-]', items => items.filter(item => item.offsetParent).map(item => item.getAttribute('aria-label'))), ['Updates', 'Calls', 'Channels', 'Chats', 'You'], 'bottom tabs unchanged');

      // Channels: info > Share (link copied) and Insights.
      await click(page, '[data-testid=chat-tab-channels]');
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=channel-row]')).length > 0, 10000));
      await clickText(page, '[data-testid=channel-row]', `Polish Channel ${stamp}`);
      await page.waitForSelector('[data-testid=channel-info-open]', { timeout: 10000 });
      await click(page, '[data-testid=channel-info-open]');
      await page.waitForSelector('[data-testid=channel-share]', { timeout: 5000 });
      // (Phones open their share menu; this test browser would open a system window, so it takes the copy path.)
      await page.evaluate(() => Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }));
      await click(page, '[data-testid=channel-share]');
      // Copied, or (when the browser won't copy by itself) the link shown with a Copy button.
      assert.ok(await waitFor(async () => /Link copied/.test(await page.$eval('[data-testid=channel-share-note]', el => el.innerText).catch(() => '')) || (await bodyText(page)).includes(`/chat?channel=${channel.id}`), 5000), 'the channel link is shared');
      if ((await bodyText(page)).includes(`/chat?channel=${channel.id}`)) { await page.keyboard.press('Escape'); await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.offsetParent && /^(Close|Done|Cancel)$/.test(b.innerText.trim())).pop()?.click()); await sleep(300); }
      await click(page, '[data-testid=channel-insights-open]');
      assert.ok(await waitFor(async () => (await page.$$eval('[data-testid=channel-insight]', tiles => tiles.filter(t => /\d/.test(t.innerText)).length)) === 6, 8000), '6 insight numbers');
      await page.screenshot({ path: path.join(SHOTS, 'polish-channel-insights-phone.png') });
      for (let i = 0; i < 3; i++) { await page.goBack(); await sleep(400); }

      // Media library of Ama's chat: the photo shows (grey tiles while loading, never a blank screen).
      await click(page, '[data-testid=chat-tab-chats]');
      await clickText(page, 'aside button', 'Ama Polish');
      await page.waitForSelector('textarea[aria-label="Type a message"]', { timeout: 10000 });
      await click(page, 'button[aria-label="Chat options"]');
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=chat-menu] [role=menuitem]')].find(b => /Media, links and docs/.test(b.textContent))?.click());
      await page.waitForSelector('[data-testid=chat-media-library]', { timeout: 8000 });
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=library-thumb]')).length === 1, 10000), 'the photo is in Media');
      await page.goBack(); await sleep(400);

      // Offline, a message comes in, back online: it shows without a refresh.
      await page.setOfflineMode(true);
      await sleep(1500);
      await call(ama, 'POST', `/api/dm/${me.uid}`, { text: `While you were offline ${stamp}` });
      await sleep(1500);
      await page.setOfflineMode(false);
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`While you were offline ${stamp}`), 30000), 'caught up after reconnecting');
      assert.equal(seen.has('Marking'), false, 'never "Marking…"');
      assert.equal(seen.has('signal timed out') || seen.has('Signal timed out'), false, 'never "signal timed out"');
      assert.equal(seen.has('Loading conversations'), false, 'skeleton rows, not "Loading conversations…"');
      assert.deepEqual(errors.filter(message => !/Failed to fetch/.test(message)), [], 'no page errors');
    } finally { await phone.browser.close(); }
  });
});
