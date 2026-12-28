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
// Echat Chat Updates: one row per friend with active statuses (name, then the time).
const statusRows = page => page.$$eval('[data-testid=status-friend-row]', rows => rows.map(row => row.innerText.trim()));

describe('Echat Chat Updates: status privacy and sharing (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('Updates ⋮ menu: Status privacy (saved, kept after reload), Starred and Events open the right chat, Create channel, Settings (phone)', async () => {
    const ama = await newAccount('Ama Updates');
    const bai = await newAccount('Bai Updates');
    const chernor = await newAccount('Chernor Updates');
    await befriend(ama, bai); await befriend(ama, chernor);
    const stamp = Date.now().toString(36);
    const old = (await call(bai, 'POST', `/api/dm/${ama.uid}`, { text: `Starred old line ${stamp}` })).json;
    for (let i = 0; i < 60; i++) await call(i % 2 ? ama : bai, 'POST', `/api/dm/${i % 2 ? bai.uid : ama.uid}`, { text: `Filler ${i} ${stamp}` });
    await call(ama, 'PUT', `/api/chat-stars/${old._id}`, { on: true });
    const group = (await call(ama, 'POST', '/api/chat-groups', { name: `Updates Group ${stamp}`, memberIds: [bai.uid, chernor.uid] })).json.group;
    const event = (await call(bai, 'POST', `/api/chat-groups/${group.id}/messages`, { event: { title: `Beach day ${stamp}`, startAt: Date.now() + 3 * 24 * 60 * 60_000 } })).json;
    assert.ok(event._id);
    const phone = await openBrowser(SIZES.phone);
    try {
      const { page, errors } = phone;
      await login(page, ama, '/chat?from=echat', 'Chats');
      await goUpdates(page);
      await openMenu(page);
      for (const id of ['menu-create-channel', 'menu-status-privacy', 'menu-starred', 'menu-events', 'menu-updates-settings']) assert.ok(await has(page, `[data-testid=${id}]`), `${id} in the Updates menu`);
      assert.deepEqual(await page.$$eval('[data-testid=updates-menu] [role=menuitem]', items => items.filter(item => item.offsetParent).map(item => item.innerText.trim())), ['New status', 'Create channel', 'Status privacy', 'Starred', 'Events', 'Settings']);
      await page.screenshot({ path: path.join(SHOTS, 'updates-menu-phone.png') });

      // Status privacy: My contacts except Bai (the picker opens first), close friends, both switches.
      await click(page, '[data-testid=menu-status-privacy]');
      await page.waitForSelector('[data-testid=status-audience-contacts]', { timeout: 10000 });
      assert.equal(await page.$eval('[data-testid=status-privacy-note]', el => el.innerText.trim()), NOTE, 'the exact note');
      assert.equal(await page.$eval('[data-testid=status-audience-contacts]', el => el.getAttribute('aria-checked')), 'true');
      await click(page, '[data-testid=status-audience-except]');
      await page.waitForSelector('[data-testid=status-contact-picker]', { timeout: 5000 });
      assert.equal((await page.$$('[data-testid=picker-person]')).length, 2, 'my two contacts');
      await setValue(page, '[data-testid=picker-search]', 'bai');
      assert.equal((await page.$$('[data-testid=picker-person]')).length, 1, 'search');
      await click(page, '[data-testid=picker-person]');
      assert.match(await page.$eval('[data-testid=picker-count]', el => el.innerText), /1 selected/);
      await click(page, '[data-testid=picker-save]');
      await page.waitForSelector('[data-testid=status-contact-picker]', { hidden: true, timeout: 8000 });
      assert.ok(await waitFor(async () => (await page.$eval('[data-testid=status-count-except]', el => el.innerText)) === '1 excluded', 5000));
      assert.equal(await page.$eval('[data-testid=status-audience-except]', el => el.getAttribute('aria-checked')), 'true');
      await click(page, '[data-testid=status-edit-closeFriends]');
      await page.waitForSelector('[data-testid=status-contact-picker]', { timeout: 5000 });
      await clickText(page, '[data-testid=picker-person]', 'Chernor');
      await click(page, '[data-testid=picker-save]');
      await page.waitForSelector('[data-testid=status-contact-picker]', { hidden: true, timeout: 8000 });
      assert.ok(await waitFor(async () => (await page.$eval('[data-testid=status-count-closeFriends]', el => el.innerText)) === '1 person', 5000));
      await click(page, '[data-testid=status-allow-sharing]');
      assert.ok(await waitFor(async () => (await page.$eval('[data-testid=status-allow-sharing]', el => el.getAttribute('aria-checked'))) === 'false', 5000));
      await click(page, '[data-testid=status-to-eworld]');
      assert.ok(await waitFor(async () => (await page.$eval('[data-testid=status-to-eworld]', el => el.getAttribute('aria-checked'))) === 'false', 5000));
      const saved = (await call(ama, 'GET', '/api/status-privacy')).json;
      assert.deepEqual({ audience: saved.audience, except: saved.except, closeFriends: saved.closeFriends, allowSharing: saved.allowSharing, toEworld: saved.toEworld }, { audience: 'except', except: [bai.uid], closeFriends: [chernor.uid], allowSharing: false, toEworld: false }, 'saved on the account');
      await page.screenshot({ path: path.join(SHOTS, 'status-privacy-phone.png') });
      // Back closes the screen (Back follows the stack).
      await page.goBack();
      await page.waitForSelector('[data-testid=status-privacy]', { hidden: true, timeout: 5000 });
      assert.ok(await has(page, '[data-testid=updates-tab]'), 'still on Updates');

      // Kept after a reload (and on any device: it is on the account).
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid=updates-tab]', { timeout: 25000 });
      await closePrompts(page);
      await openMenu(page);
      await click(page, '[data-testid=menu-status-privacy]');
      await page.waitForSelector('[data-testid=status-audience-except]', { timeout: 10000 });
      assert.equal(await page.$eval('[data-testid=status-audience-except]', el => el.getAttribute('aria-checked')), 'true');
      assert.equal(await page.$eval('[data-testid=status-count-except]', el => el.innerText), '1 excluded');
      assert.equal(await page.$eval('[data-testid=status-allow-sharing]', el => el.getAttribute('aria-checked')), 'false');
      assert.equal(await page.$eval('[data-testid=status-to-eworld]', el => el.getAttribute('aria-checked')), 'false');
      await page.goBack();
      await page.waitForSelector('[data-testid=status-privacy]', { hidden: true, timeout: 5000 });

      // Starred: every chat; tapping opens the chat at that (old) message.
      await openMenu(page);
      await click(page, '[data-testid=menu-starred]');
      await page.waitForSelector('[data-testid=all-starred-item]', { timeout: 10000 });
      assert.equal(await page.$eval('[data-testid=all-starred-chat]', el => el.innerText), 'Bai Updates');
      await click(page, '[data-testid=all-starred-open]');
      await page.waitForSelector('[data-testid=all-starred]', { hidden: true, timeout: 5000 });
      assert.ok(await waitFor(async () => page.evaluate(id => { const el = document.getElementById(`msg-${id}`); if (!el) return false; const box = el.getBoundingClientRect(); return box.top >= 0 && box.bottom <= window.innerHeight; }, old._id), 15000), 'the starred message is loaded and on screen');

      // Events: from all chats; tapping opens the group at the event. (Phone: Back closes the chat first.)
      await page.goBack();
      await page.waitForSelector('[data-testid=chat-tab-updates]', { visible: true, timeout: 5000 });
      await click(page, '[data-testid=chat-tab-updates]');
      await page.waitForSelector('[data-testid=updates-tab]', { timeout: 5000 });
      await openMenu(page);
      await click(page, '[data-testid=menu-events]');
      await page.waitForSelector('[data-testid=all-events-item]', { timeout: 10000 });
      assert.equal(await page.$eval('[data-testid=all-events-title]', el => el.innerText), `Beach day ${stamp}`);
      await click(page, '[data-testid=rsvp-going]');
      assert.ok(await waitFor(async () => (await call(ama, 'GET', '/api/chat-events')).json.items[0]?.event.mine === 'going', 8000), 'answer from the list is saved');
      await click(page, '[data-testid=all-events-open]');
      assert.ok(await waitFor(async () => page.evaluate(id => Boolean(document.getElementById(`msg-${id}`)), event._id), 15000), 'the group opens at the event');

      // Create channel opens the new channel form; Settings opens Settings.
      await page.goBack();
      await page.waitForSelector('[data-testid=chat-tab-updates]', { visible: true, timeout: 5000 });
      await click(page, '[data-testid=chat-tab-updates]');
      await page.waitForSelector('[data-testid=updates-tab]', { timeout: 5000 });
      await openMenu(page);
      await click(page, '[data-testid=menu-create-channel]');
      await page.waitForSelector('[data-testid=channel-create]', { timeout: 10000 });
      assert.equal(await page.$eval('[data-testid=chat-tab-channels]', el => el.getAttribute('aria-current')), 'page', 'Create channel opens on the Channels tab');
      await page.goBack();
      await page.waitForSelector('[data-testid=channel-create]', { hidden: true, timeout: 5000 });
      await click(page, '[data-testid=chat-tab-updates]');
      await page.waitForSelector('[data-testid=updates-tab]', { timeout: 5000 });
      await openMenu(page);
      await click(page, '[data-testid=menu-updates-settings]');
      await page.waitForSelector('[data-testid=settings-tab]', { timeout: 5000 });
      assert.deepEqual(errors.filter(message => !/Failed to fetch/.test(message)), [], 'no page errors');
    } finally { await phone.browser.close(); }
  });

  it('who sees what: except, close friends, Echat-Chat-only statuses, Share hidden when sharing is off, reshare, and a feed post shared to a status (tablet + desktop)', async () => {
    const owner = await newAccount('Ola Status');
    const ama = await newAccount('Ama Viewer');
    const bai = await newAccount('Bai Viewer');
    for (const friend of [ama, bai]) await befriend(owner, friend);
    await befriend(ama, bai);
    const stamp = Date.now().toString(36);
    // Bai is excluded; sharing OFF; Echat Chat only.
    await call(owner, 'PUT', '/api/status-privacy', { audience: 'except', except: [bai.uid], allowSharing: false, toEworld: false, closeFriends: [ama.uid] });
    const closed = (await call(owner, 'POST', '/api/stories', { type: 'text', text: `No sharing ${stamp}`, backgroundGradient: '#0B5C3F', surface: 'chat' })).json;
    assert.equal(closed.allowSharing, false);
    const tablet = await openBrowser(SIZES.tablet);
    try {
      const { page } = tablet;
      await login(page, ama, '/chat?from=echat', 'Chats');
      await goUpdates(page);
      assert.ok(await waitFor(async () => (await statusRows(page)).some(label => label.startsWith('Ola Status')), 15000), 'Ama sees Ola\'s status');
      await clickText(page, '[data-testid=status-friend-row]', 'Ola Status');
      await page.waitForSelector('button[aria-label="Close stories"]', { timeout: 10000 });
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`No sharing ${stamp}`), 10000));
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some(b => /^Share/.test(b.getAttribute('aria-label') || ''))), false, 'no Share button: sharing is off for this status');
      await page.screenshot({ path: path.join(SHOTS, 'status-no-share-tablet.png') });
      await page.keyboard.press('Escape');
      await click(page, 'button[aria-label="Close stories"]');
      await sleep(400);
    } finally { await tablet.browser.close(); }

    // Sharing back ON: a new status can be reshared from the viewer; close friends are marked.
    await call(owner, 'PUT', '/api/status-privacy', { allowSharing: true });
    const open = (await call(owner, 'POST', '/api/stories', { type: 'text', text: `Please share ${stamp}`, backgroundGradient: '#0B5C3F', surface: 'chat', closeFriends: true })).json;
    assert.equal(open.closeFriends, true);
    const desktop = await openBrowser(SIZES.desktop);
    try {
      const { page, errors } = desktop;
      await login(page, ama, '/chat?from=echat', 'Chats');
      await goUpdates(page);
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=story-close-friends]')).length > 0, 15000), 'close friends star on the row');
      await clickText(page, '[data-testid=status-friend-row]', 'Ola Status');
      await page.waitForSelector('button[aria-label="Close stories"]', { timeout: 10000 });
      // The viewer starts at Ola's first status: move on to the close-friends one.
      assert.ok(await waitFor(async () => {
        if (await has(page, '[data-testid=viewer-close-friends]')) return true;
        await page.keyboard.press('ArrowRight'); await sleep(400); return false;
      }, 12000), 'marked Close friends in the viewer');
      await page.evaluate(() => [...document.querySelectorAll('button')].find(b => /^Share/.test(b.getAttribute('aria-label') || ''))?.click());
      await page.waitForSelector('[data-testid=status-reshare]', { timeout: 5000 });
      await click(page, '[data-testid=status-reshare]');
      assert.ok(await waitFor(async () => (await bodyText(page)).includes('Reshared to your status'), 10000));
      assert.ok(await waitFor(async () => ((await call(bai, 'GET', '/api/stories')).json || []).some(story => story.authorId === ama.uid && story.resharedFrom?.userId === owner.uid), 8000), 'Bai sees Ama\'s reshare');
      assert.equal(((await call(bai, 'GET', '/api/stories')).json || []).some(story => story.id === open.id || story.id === closed.id), false, 'but never Ola\'s own statuses (excluded / not a close friend)');
      await click(page, 'button[aria-label="Close stories"]');

      // Echat-Chat-only statuses are not in the EWorld stories row.
      await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=create-story-card]')).length > 0, 20000), 'EWorld stories row');
      await sleep(2500);
      assert.equal((await storyCards(page)).some(label => label.startsWith('Ola Status')), false, 'EWorld story switch off: not on EWorld');

      // Main feed: share Ola's public photo post to my EChat Chat status (preview, caption, once).
      const post = (await call(owner, 'POST', '/api/posts', { content: `Feed photo ${stamp}`, privacy: 'public', mediaUrls: [`${CDN}/feed.jpg`], mediaType: 'image' })).json;
      const postId = post.id || post.post?.id;
      await page.goto(`${stack.webUrl}/?post=${encodeURIComponent(postId)}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Feed photo ${stamp}`), 20000), 'post opens');
      await closePrompts(page);
      await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.offsetParent && /^share$/i.test(b.innerText.trim())).pop()?.click());
      await page.waitForSelector('[data-testid=share-to-chat-status]', { timeout: 8000 });
      assert.ok(await has(page, '[data-testid=share-to-eworld-story]'), 'both options');
      await click(page, '[data-testid=share-to-chat-status]');
      await page.waitForSelector('[data-testid=status-share-preview]', { timeout: 5000 });
      assert.match(await page.$eval('[data-testid=status-share-preview]', el => el.innerText), /Shared from Ola Status's post/);
      await setValue(page, '[data-testid=status-share-caption]', `My caption ${stamp}`);
      await page.screenshot({ path: path.join(SHOTS, 'share-post-to-status-desktop.png') });
      await click(page, '[data-testid=status-share-confirm]');
      await page.waitForSelector('[data-testid=shared-chat-status]', { timeout: 10000 });
      assert.deepEqual(errors.filter(message => !/Failed to fetch/.test(message)), [], 'no page errors');
    } finally { await desktop.browser.close(); }
    // Bai (Ama's contact) has it in Echat Chat Updates, credited to Ola's post.
    const bob = await openBrowser(SIZES.phone);
    try {
      const { page } = bob;
      await login(page, bai, '/chat?from=echat', 'Chats');
      await goUpdates(page);
      assert.ok(await waitFor(async () => (await statusRows(page)).some(label => label.startsWith('Ama Viewer')), 15000));
      // The photo status (Firestore) is one more segment on Ama's ring.
      assert.ok(await waitFor(async () => page.evaluate(() => [...document.querySelectorAll('[data-testid=status-friend-row]')].some(row => /Ama Viewer/.test(row.innerText) && Number(row.querySelector('[data-testid=status-friend-ring]')?.getAttribute('data-segments')) >= 2)), 15000), 'the reshare and the shared photo: two segments');
      await clickText(page, '[data-testid=status-friend-row]', 'Ama Viewer');
      await page.waitForSelector('button[aria-label="Close stories"]', { timeout: 10000 });
      assert.ok(await waitFor(async () => {
        if ((await page.$$('[data-testid=viewer-shared-post]')).length) return true;
        await page.keyboard.press('ArrowRight'); await sleep(700); return false;
      }, 12000), 'the shared post status, credited');
      assert.match(await page.$eval('[data-testid=viewer-shared-post]', el => el.innerText), /Shared from Ola Status's post/);
      assert.ok((await bodyText(page)).includes(`My caption ${stamp}`));
    } finally { await bob.browser.close(); }
  });

  it('Share to EWorld Story: the shared photo is in my story at once, even when Firestore live updates are slow (desktop)', async () => {
    const admin = await newAccount('Echat Admin Grace');
    const me = await newAccount('Grace Sharer');
    await befriend(admin, me);
    const stamp = Date.now().toString(36);
    await call(me, 'POST', '/api/stories', { type: 'text', text: `Old story ${stamp}`, backgroundGradient: '#0B5C3F' });
    const post = (await call(admin, 'POST', '/api/posts', { content: `Grace 👑 ${stamp}`, privacy: 'public', mediaUrls: [`${CDN}/grace.jpg`], mediaType: 'image' })).json;
    const desk = await openBrowser(SIZES.desktop);
    try {
      const { page, errors, hold } = desk;
      await login(page, me, '/home', 'Create story');
      assert.ok(await waitFor(async () => (await storyCards(page)).some(label => label.startsWith('Your story')), 15000), 'my old story');
      await page.goto(`${stack.webUrl}/?post=${encodeURIComponent(post.id || post.post?.id)}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Grace 👑 ${stamp}`), 20000), 'post opens');
      await closePrompts(page);
      hold.listen = true; // from now on, no live Firestore updates reach this page
      await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.offsetParent && /^share$/i.test(b.innerText.trim())).pop()?.click());
      await page.waitForSelector('[data-testid=share-to-eworld-story]', { timeout: 8000 });
      await click(page, '[data-testid=share-to-eworld-story]');
      await page.waitForSelector('[data-testid=status-share-confirm]', { timeout: 5000 });
      await click(page, '[data-testid=status-share-confirm]');
      await page.waitForSelector('[data-testid=status-share-done]', { timeout: 15000 });
      assert.match(await page.$eval('[data-testid=status-share-done]', el => el.innerText), /Shared to your EWorld story/);
      // Back to the feed without reloading: "Your story" already shows the Grace photo.
      await page.keyboard.press('Escape');
      await page.evaluate(() => document.querySelector('button[aria-label="Close"]')?.click());
      await page.goBack();
      const graceInMyStory = () => waitFor(async () => page.evaluate(() => [...document.querySelectorAll('[data-testid=story-card]')].some(card => /^Your story/.test(card.getAttribute('aria-label') || '') && card.querySelector('img[src*="grace.jpg"]'))), 10000);
      assert.ok(await graceInMyStory(), 'the shared photo is in Your story at once');
      // Refreshing the feed (still no live updates) keeps it there.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await closePrompts(page);
      assert.ok(await graceInMyStory(), 'still there after a refresh');
      assert.deepEqual(errors.filter(message => !/Failed to fetch|Listen|offline|unavailable/i.test(message)), [], 'no page errors');
    } finally { await desk.browser.close(); }
  });

  it('Chats ⋮ menu: 8 items; New group, Linked devices (log out the other device), Starred, Events, Read all (both devices clear), Broadcast lists, Settings work (phone + desktop)', async () => {
    const ama = await newAccount('Ama Chats Menu');
    const bai = await newAccount('Bai Chats Menu');
    await befriend(ama, bai);
    const stamp = Date.now().toString(36);
    const msg = (await call(bai, 'POST', `/api/dm/${ama.uid}`, { text: `Menu star ${stamp}` })).json;
    await call(ama, 'PUT', `/api/chat-stars/${msg._id}`, { on: true });
    const phone = await openBrowser(SIZES.phone);
    const other = await openBrowser(SIZES.desktop);
    try {
      const { page, errors } = phone;
      // A second device on the same account.
      await login(other.page, ama, '/chat?from=echat', 'Chats');
      await login(page, ama, '/chat?from=echat', 'Chats');
      await openMenu(page);
      assert.deepEqual(await page.$$eval('[data-testid=chats-menu] [role=menuitem]', items => items.filter(item => item.offsetParent).map(item => item.innerText.replace(/\s+/g, ' ').trim())),
        ['New group', 'Broadcast lists', 'Go live', 'Linked devices', 'Starred', 'Read all', 'Events', 'Settings']);
      assert.equal(await page.evaluate(() => [...document.querySelectorAll('[data-testid=updates-menu]')].some(el => el.offsetParent)), false, 'Updates items are not on the Chats menu');
      // The whole menu on every tab: nothing twice (Settings once), Open Echat / Install / Log out once.
      const wholeMenu = () => page.$$eval('[data-testid=header-menu] [role=menuitem]', items => items.filter(item => item.offsetParent).map(item => item.innerText.replace(/\s+/g, ' ').trim()));
      const expectMenu = async (tabName, expected) => {
        const items = await wholeMenu();
        assert.deepEqual(items, expected, `${tabName} menu`);
        assert.equal(new Set(items).size, items.length, `${tabName}: nothing appears twice`);
      };
      const bottomItems = ['Open Echat', 'Install Echat Chat', 'Log out'];
      await expectMenu('Chats', ['New group', 'Broadcast lists', 'Go live', 'Linked devices', 'Starred', 'Read all', 'Events', 'Settings', ...bottomItems]);
      await page.screenshot({ path: path.join(SHOTS, 'chats-menu-clean-phone.png') });
      for (const [tabId, expected] of [
        ['updates', ['New status', 'Create channel', 'Status privacy', 'Starred', 'Events', 'Settings', ...bottomItems]],
        ['calls', ['Open Echat', 'Settings', 'Install Echat Chat', 'Log out']],
        ['channels', ['Open Echat', 'Settings', 'Install Echat Chat', 'Log out']],
        ['settings', bottomItems]
      ]) {
        await click(page, 'button[aria-label="More"]');
        await click(page, `[data-testid=chat-tab-${tabId}]`);
        await sleep(400);
        await openMenu(page);
        await expectMenu(tabId, expected);
      }
      await click(page, 'button[aria-label="More"]');
      await click(page, '[data-testid=chat-tab-chats]');
      await sleep(400);
      await openMenu(page);
      await page.screenshot({ path: path.join(SHOTS, 'chats-menu-phone.png') });
      // Broadcast lists opens its screen (its own test is below).
      await click(page, '[data-testid=menu-broadcast]');
      await page.waitForSelector('[data-testid=broadcast-lists]', { timeout: 8000 });
      await page.goBack();
      await page.waitForSelector('[data-testid=broadcast-lists]', { hidden: true, timeout: 5000 });

      // Read all: unread chats on this phone AND on the other device clear, without a refresh.
      await call(bai, 'POST', `/api/dm/${ama.uid}`, { text: `Unread one ${stamp}` });
      await call(bai, 'POST', `/api/dm/${ama.uid}`, { text: `Unread two ${stamp}` });
      const readGroup = (await call(bai, 'POST', '/api/chat-groups', { name: `Read group ${stamp}`, memberIds: [ama.uid] })).json.group;
      await call(bai, 'POST', `/api/chat-groups/${readGroup.id}/messages`, { text: `Group unread ${stamp}` });
      for (const p of [page, other.page]) assert.ok(await waitFor(async () => (await p.$$('[data-testid=dm-unread]')).length >= 1 && (await p.$$('[data-testid=group-unread]')).length >= 1, 15000), 'unread numbers show first');
      assert.ok(await has(page, '[data-testid=chats-tab-unread]'), 'Chats tab badge');
      await page.screenshot({ path: path.join(SHOTS, 'read-all-before-phone.png') });
      await openMenu(page);
      await click(page, '[data-testid=menu-read-all]');
      assert.ok(await waitFor(async () => /All chats marked as read/.test(await page.$eval('[data-testid=menu-notice]', el => el.innerText).catch(() => '')), 10000), 'confirmation shown');
      for (const p of [page, other.page]) assert.ok(await waitFor(async () => (await p.$$('[data-testid=dm-unread]')).length === 0 && (await p.$$('[data-testid=group-unread]')).length === 0, 10000), 'no unread numbers left');
      assert.ok(await waitFor(async () => !(await has(page, '[data-testid=chats-tab-unread]')), 10000), 'Chats tab badge gone');
      assert.equal((await call(ama, 'GET', '/api/unread')).json.messages, 0, 'saved on the server');
      assert.ok((await bodyText(page)).includes(`Unread two ${stamp}`), 'messages are still there');
      await page.screenshot({ path: path.join(SHOTS, 'read-all-after-phone.png') });

      // New group: the New group sheet, with my contacts.
      await openMenu(page);
      await click(page, '[data-testid=menu-new-group]');
      await page.waitForSelector('[data-testid=create-group]', { timeout: 8000 });
      assert.ok(await waitFor(async () => (await bodyText(page)).includes('Bai Chats Menu'), 10000), 'my contacts to pick');
      await page.goBack();
      await page.waitForSelector('[data-testid=create-group]', { hidden: true, timeout: 5000 });

      // Linked devices: this phone and the other device; log the other one out.
      await openMenu(page);
      await click(page, '[data-testid=menu-linked-devices]');
      await page.waitForSelector('[data-testid=linked-device]', { timeout: 10000 });
      // This phone, the desktop browser, and the test's own API helper (also a "device" of this account).
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=linked-device]')).length >= 2, 8000), 'this phone and the other device');
      assert.match(await page.$eval('[data-testid=linked-device-status]', el => el.innerText), /This device/);
      await page.screenshot({ path: path.join(SHOTS, 'linked-devices-phone.png') });
      // Log out every other device (confirming each time).
      for (let i = 0; i < 4 && (await page.$$('[data-testid=linked-device]')).length > 1; i++) {
        const before = (await page.$$('[data-testid=linked-device]')).length;
        await click(page, '[data-testid=linked-device-logout]');
        await sleep(600);
        await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.offsetParent && b.innerText.trim() === 'Log out' && !b.closest('[data-testid=linked-device]')).pop()?.click());
        assert.ok(await waitFor(async () => (await page.$$('[data-testid=linked-device]')).length === before - 1, 10000), 'one device fewer');
      }
      assert.equal((await page.$$('[data-testid=linked-device]')).length, 1, 'only this device left');
      assert.ok(await has(page, '[data-testid=linked-devices-empty]'));
      // The other device loses access: it is sent back to the login screen.
      await other.page.reload({ waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => Boolean(await other.page.$('#echat-login-email')), 25000), 'the removed device is logged out');
      await page.goBack();
      await page.waitForSelector('[data-testid=linked-devices]', { hidden: true, timeout: 5000 });

      // Starred and Events open their screens; Settings opens Settings.
      await openMenu(page);
      await click(page, '[data-testid=menu-chats-starred]');
      await page.waitForSelector('[data-testid=all-starred-item]', { timeout: 10000 });
      await page.goBack();
      await page.waitForSelector('[data-testid=all-starred]', { hidden: true, timeout: 5000 });
      await openMenu(page);
      await click(page, '[data-testid=menu-chats-events]');
      await page.waitForSelector('[data-testid=all-events]', { timeout: 10000 });
      await page.goBack();
      await page.waitForSelector('[data-testid=all-events]', { hidden: true, timeout: 5000 });
      await openMenu(page);
      await click(page, '[data-testid=menu-chats-settings]');
      await page.waitForSelector('[data-testid=settings-tab]', { timeout: 5000 });
      assert.deepEqual(errors.filter(message => !/Failed to fetch/.test(message)), [], 'no page errors');
    } finally { await phone.browser.close(); await other.browser.close(); }
  });

  it('Broadcast lists: create (pick people, name), send privately, sent / read info, edit recipients, rename, delete (phone + desktop)', async () => {
    const owner = await newAccount('Ola Broadcast');
    const ama = await newAccount('Ama Broadcast');
    const bai = await newAccount('Bai Broadcast');
    for (const friend of [ama, bai]) await befriend(owner, friend);
    const stamp = Date.now().toString(36);
    const phone = await openBrowser(SIZES.phone);
    const desk = await openBrowser(SIZES.desktop);
    try {
      const { page, errors } = phone;
      await login(page, owner, '/chat?from=echat', 'Chats');
      await openMenu(page);
      await click(page, '[data-testid=menu-broadcast]');
      await page.waitForSelector('[data-testid=broadcast-lists-empty]', { timeout: 10000 });
      // New list: choose Ama and Bai, then the name.
      await click(page, '[data-testid=broadcast-new]');
      await page.waitForSelector('[data-testid=status-contact-picker]', { timeout: 5000 });
      assert.equal((await page.$$('[data-testid=picker-person]')).length, 2, 'my two contacts');
      await clickText(page, '[data-testid=picker-person]', 'Ama');
      await clickText(page, '[data-testid=picker-person]', 'Bai');
      await click(page, '[data-testid=picker-save]');
      await page.waitForSelector('[data-testid=broadcast-name-input]', { timeout: 5000 });
      await page.type('[data-testid=broadcast-name-input]', `Family ${stamp}`);
      await click(page, '[data-testid=broadcast-name-save]');
      await page.waitForSelector('[data-testid=broadcast-chat]', { timeout: 10000 });
      assert.match(await page.$eval('[data-testid=broadcast-recipients]', el => el.innerText), /2 recipients/);
      // Send one message: each person gets it privately.
      await page.type('[data-testid=broadcast-text]', `Hello everyone ${stamp}`);
      await click(page, '[data-testid=broadcast-send]');
      await page.waitForSelector('[data-testid=broadcast-notice]', { timeout: 20000 });
      assert.match(await page.$eval('[data-testid=broadcast-notice]', el => el.innerText), /Sent to 2 people/);
      assert.ok(await waitFor(async () => /Sent to 2 of 2 · Read by 0/.test(await page.$eval('[data-testid=broadcast-status]', el => el.innerText).catch(() => '')), 8000));
      await page.screenshot({ path: path.join(SHOTS, 'broadcast-chat-phone.png') });
      // Ama sees it as a normal chat with Ola (desktop), and reading it shows "Read by 1".
      await login(desk.page, ama, `/chat?from=echat&chat=${owner.uid}`, `Hello everyone ${stamp}`);
      assert.equal((await bodyText(desk.page)).includes('Bai Broadcast'), false, 'Ama can\'t see who else got it');
      const baiChat = (await call(bai, 'GET', `/api/dm/${owner.uid}`)).json;
      assert.ok((Array.isArray(baiChat) ? baiChat : baiChat.messages).some(m => m.text === `Hello everyone ${stamp}`), 'Bai got it in his private chat');
      // Back out and in again to refresh the counts.
      await page.goBack();
      await page.waitForSelector('[data-testid=broadcast-chat]', { hidden: true, timeout: 5000 });
      await clickText(page, '[data-testid=broadcast-row]', `Family ${stamp}`);
      assert.ok(await waitFor(async () => /Read by 1/.test(await page.$eval('[data-testid=broadcast-status]', el => el.innerText).catch(() => '')), 10000), 'Read by 1');
      await click(page, '[data-testid=broadcast-message]');
      await page.waitForSelector('[data-testid=broadcast-info]', { timeout: 5000 });
      assert.match(await page.$eval('[data-testid=broadcast-info]', el => el.innerText), /Ama Broadcast\s*Read[\s\S]*Bai Broadcast\s*Sent/);
      await page.goBack();
      await page.waitForSelector('[data-testid=broadcast-info]', { hidden: true, timeout: 5000 });
      // Edit recipients: take Bai off.
      await click(page, '[data-testid=broadcast-menu]');
      await click(page, '[data-testid=broadcast-edit-people]');
      await page.waitForSelector('[data-testid=status-contact-picker]', { timeout: 5000 });
      await clickText(page, '[data-testid=picker-person]', 'Bai');
      await click(page, '[data-testid=picker-save]');
      await page.waitForSelector('[data-testid=status-contact-picker]', { hidden: true, timeout: 8000 });
      assert.ok(await waitFor(async () => /1 recipient\b/.test(await page.$eval('[data-testid=broadcast-recipients]', el => el.innerText)), 5000));
      // Rename.
      await click(page, '[data-testid=broadcast-menu]');
      await click(page, '[data-testid=broadcast-rename]');
      await page.waitForSelector('[data-testid=broadcast-name-input]', { timeout: 5000 });
      await setValue(page, '[data-testid=broadcast-name-input]', `Close family ${stamp}`);
      await click(page, '[data-testid=broadcast-name-save]');
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Close family ${stamp}`), 8000));
      const saved = (await call(owner, 'GET', '/api/broadcasts')).json.lists[0];
      assert.deepEqual({ name: saved.name, people: saved.recipients.map(p => p.name) }, { name: `Close family ${stamp}`, people: ['Ama Broadcast'] }, 'saved on the server');
      // Delete (confirm): the list is gone, the sent message stays in Ama's chat.
      await click(page, '[data-testid=broadcast-menu]');
      await click(page, '[data-testid=broadcast-delete]');
      await sleep(600);
      await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.offsetParent && b.innerText.trim() === 'Delete' && !b.closest('[role=menu]')).pop()?.click());
      await page.waitForSelector('[data-testid=broadcast-lists-empty]', { timeout: 10000 });
      const amaChat = (await call(ama, 'GET', `/api/dm/${owner.uid}`)).json;
      assert.ok((Array.isArray(amaChat) ? amaChat : amaChat.messages).some(m => m.text === `Hello everyone ${stamp}`), 'the message stays');
      assert.deepEqual(errors.filter(message => !/Failed to fetch/.test(message)), [], 'no page errors');
    } finally { await phone.browser.close(); await desk.browser.close(); }
  });
});
