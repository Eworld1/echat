// Echat Chat, WhatsApp-style statuses in a real browser:
// 1. Chats: the status row at the top (My status first, friends with active statuses, first names, rings),
//    collapsing into small circles in the header as the chat list scrolls, and back; search, filters (with
//    Favorites, saved on the account), ⋯ menu and + still work; status circles open the viewer / Updates.
// 2. Updates: header, search, My status (camera / text), Add channel status (channel picker, text status shared,
//    people without a channel get a message), friends' rows with segmented rings (recent / viewed), channel
//    statuses for followers, and expired statuses leaving.
// Phone, tablet and desktop. Nothing leaves this computer.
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
const SIZES = { phone: { width: 390, height: 844, isMobile: true, hasTouch: true }, small: { width: 360, height: 740, isMobile: true, hasTouch: true }, tablet: { width: 820, height: 1180, isMobile: true, hasTouch: true }, desktop: { width: 1366, height: 900 } };

async function openBrowser(viewport) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  const page = await browser.newPage();
  await page.setViewport(viewport);
  const errors = [];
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
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  return { browser, page, errors };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
const click = (page, selector) => page.evaluate(sel => { const el = [...document.querySelectorAll(sel)].filter(item => item.offsetParent || item.getClientRects().length).pop(); el?.click(); return Boolean(el); }, selector);
const clickText = (page, selector, text) => page.evaluate((sel, words) => { const el = [...document.querySelectorAll(sel)].filter(item => (item.offsetParent || item.getClientRects().length) && item.innerText.trim().includes(words)).pop(); el?.click(); return Boolean(el); }, selector, text);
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
const textStatus = (person, text) => call(person, 'POST', '/api/stories', { type: 'text', text, backgroundGradient: '#0B5C3F', surface: 'chat' });

/** Where the collapsing header is: progress, title / small circles opacity, positions. */
const headerState = page => page.evaluate(() => {
  const header = document.querySelector('[data-testid=chat-tab-chats]') && [...document.querySelectorAll('[data-testid=echat-chat-header]')].find(el => el.offsetParent);
  const title = header.querySelector('[data-testid=echat-chat-title]');
  const mini = header.querySelector('[data-testid=chats-status-mini]');
  const more = header.querySelector('[data-testid=header-more]').getBoundingClientRect();
  const plus = header.querySelector('[data-testid=new-chat]').getBoundingClientRect();
  const miniBox = mini?.getBoundingClientRect();
  const tools = document.querySelector('[data-testid=chat-list-tools]').getBoundingClientRect();
  return {
    progress: Number(header.style.getPropertyValue('--ec-status-p') || 0), collapsed: header.dataset.collapsed || 'false',
    titleOpacity: Number(getComputedStyle(title).opacity), miniOpacity: mini ? Number(getComputedStyle(mini).opacity) : -1,
    miniCircles: mini ? mini.children.length : 0,
    miniCenter: miniBox ? Math.round(miniBox.left + miniBox.width / 2) : null,
    middle: Math.round((more.right + plus.left) / 2), titleCenter: Math.round(title.getBoundingClientRect().left + title.getBoundingClientRect().width / 2),
    moreLeft: Math.round(more.left), plusRight: Math.round(plus.right), headerBottom: Math.round(header.getBoundingClientRect().bottom), toolsTop: Math.round(tools.top),
    miniOverlapsButtons: miniBox ? (miniBox.left < more.right || miniBox.right > plus.left) : false
  };
});
const scrollList = (page, top) => page.evaluate(y => { const list = document.querySelector('[data-testid=chat-list-scroll]'); list.scrollTop = y; list.dispatchEvent(new Event('scroll')); }, top);

describe('Echat Chat statuses: collapsing Chats header and WhatsApp-style Updates (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('Chats: status row, collapse on scroll and back, small circles, menu, +, search, filters with Favorites (phone + small phone)', async () => {
    const me = await newAccount('Ola Statusrow');
    const ama = await newAccount('Amadou Longname-Statusrow');
    const bai = await newAccount('Bai Statusrow');
    const kofi = await newAccount('Kofi Nostatus');
    for (const friend of [ama, bai, kofi]) await befriend(me, friend);
    const stamp = Date.now().toString(36);
    assert.equal((await textStatus(ama, `Ama first ${stamp}`)).status < 300, true);
    await textStatus(ama, `Ama second ${stamp}`);
    await textStatus(bai, `Bai only ${stamp}`);
    // A long chat list (groups), so the list really scrolls.
    for (let i = 0; i < 14; i++) await call(me, 'POST', '/api/chat-groups', { name: `Status Group ${i} ${stamp}`, memberIds: [kofi.uid] });
    const phone = await openBrowser(SIZES.phone);
    try {
      const { page, errors } = phone;
      await login(page, me, '/chat?from=echat', 'Chats');
      await page.waitForSelector('[data-testid=chats-status-row] [data-testid=chats-my-status]', { timeout: 20000 });
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=chats-status-friend]')).length === 2, 15000), 'two friends with active statuses (Kofi has none)');
      const row = await page.$$eval('[data-testid=chats-status-row] [role=listitem]', items => items.map(item => ({ text: item.innerText.trim(), segments: item.querySelector('[data-segments]')?.getAttribute('data-segments') || null, width: item.getBoundingClientRect().width, nameWidth: item.querySelector('.ec-status-name').scrollWidth, nameBox: item.querySelector('.ec-status-name').clientWidth })));
      assert.equal(row[0].text, 'My status', 'My status first');
      assert.deepEqual(row.slice(1).map(item => item.text).sort(), ['Amadou', 'Bai'], 'first names only');
      assert.equal(row.find(item => item.text === 'Amadou').segments, '2', 'two statuses: two ring segments');
      assert.ok(await page.$('[data-testid=chats-my-status] span[aria-hidden=true]'), 'green + on My status');
      assert.equal(await page.$eval('[data-testid=chats-my-status] span[aria-hidden=true]', el => getComputedStyle(el).backgroundColor), 'rgb(11, 92, 63)');
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=group-row]')].length >= 14, { timeout: 15000 });

      // Expanded at the top: ⋯ left, "Chats" centered, + right; search and filters (All · Unread · Favorites · Groups) under the row.
      let state = await headerState(page);
      assert.equal(state.collapsed, 'false');
      assert.ok(state.titleOpacity > 0.95 && state.miniOpacity < 0.05, `expanded: title shown, small circles hidden ${JSON.stringify(state)}`);
      assert.ok(state.moreLeft < 40 && state.plusRight > 350, 'menu left, + right');
      assert.ok(Math.abs(state.titleCenter - 195) <= 3, `title centered ${state.titleCenter}`);
      assert.deepEqual(await page.$$eval('[data-testid^=chat-filter-]', items => items.map(item => item.innerText.trim().replace(/\d+$/, ''))), ['All', 'Unread', 'Favorites', 'Groups']);
      const order = await page.evaluate(() => { const r = document.querySelector('[data-testid=chats-status-row]').getBoundingClientRect(); const t = document.querySelector('[data-testid=chat-list-tools]').getBoundingClientRect(); return r.bottom <= t.top + 1; });
      assert.ok(order, 'status row above search');
      await page.screenshot({ path: path.join(SHOTS, 'chat-status-expanded-phone.png') });

      // Part way: follows the scroll position (not an on / off switch).
      await scrollList(page, 30);
      assert.ok(await waitFor(async () => { const s = await headerState(page); return s.progress > 0.1 && s.progress < 0.9; }, 3000), 'in between while scrolling');
      state = await headerState(page);
      assert.ok(state.titleOpacity < 0.95 && state.titleOpacity > 0, `title fading ${JSON.stringify(state)}`);

      // Scrolled down: collapsed; up to three small circles centered between ⋯ and +; title gone; search stays.
      await scrollList(page, 500);
      assert.ok(await waitFor(async () => (await headerState(page)).collapsed === 'true', 3000), 'collapsed');
      await sleep(200);
      state = await headerState(page);
      assert.ok(state.titleOpacity < 0.05 && state.miniOpacity > 0.95, `collapsed: circles shown, title hidden ${JSON.stringify(state)}`);
      assert.equal(state.miniCircles, 2, 'one small circle per friend with a status (max 3)');
      assert.ok(Math.abs(state.miniCenter - state.middle) <= 3, `small circles centered ${JSON.stringify(state)}`);
      assert.equal(state.miniOverlapsButtons, false, 'never over ⋯ or +');
      assert.ok(Math.abs(state.toolsTop - state.headerBottom) <= 2, `search stays right under the header ${JSON.stringify(state)}`);
      assert.ok(await page.evaluate(() => document.querySelector('[data-testid=chat-list-scroll]').scrollTop) > 300, 'the list really scrolled');
      await page.screenshot({ path: path.join(SHOTS, 'chat-status-collapsed-phone.png') });
      // Search and filters still work while collapsed.
      await click(page, '[data-testid=chat-filter-groups]');
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=group-row]')).length >= 14, 5000), 'Groups filter');
      await click(page, '[data-testid=chat-filter-all]');

      // Back to the top: expanded again.
      await scrollList(page, 0);
      assert.ok(await waitFor(async () => { const s = await headerState(page); return s.collapsed === 'false' && s.progress === 0; }, 3000), 'expanded again');
      await sleep(200);
      state = await headerState(page);
      assert.ok(state.titleOpacity > 0.95 && state.miniOpacity < 0.05, `restored ${JSON.stringify(state)}`);

      // Tapping the small circles (collapsed) opens Updates.
      await scrollList(page, 500);
      assert.ok(await waitFor(async () => (await headerState(page)).collapsed === 'true', 3000));
      await click(page, '[data-testid=chats-status-mini]');
      await page.waitForSelector('[data-testid=status-tab]', { visible: true, timeout: 10000 });
      await click(page, '[data-testid=chat-tab-chats]');
      await page.waitForSelector('[data-testid=chat-list-tools]', { visible: true, timeout: 5000 });
      await scrollList(page, 0);

      // A friend's circle opens that friend's statuses; the ring turns grey once seen.
      await clickText(page, '[data-testid=chats-status-friend]', 'Bai');
      await page.waitForSelector('button[aria-label="Close stories"]', { timeout: 10000 });
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Bai only ${stamp}`), 10000), 'Bai\'s status');
      await click(page, 'button[aria-label="Close stories"]');
      assert.ok(await waitFor(async () => page.evaluate(() => [...document.querySelectorAll('[data-testid=chats-status-friend]')].some(el => el.innerText.includes('Bai') && el.dataset.seen === 'true')), 8000), 'seen: grey ring');
      // My status (none yet) opens Create story.
      await click(page, '[data-testid=chats-my-status]');
      assert.ok(await waitFor(async () => Boolean(await page.$('[role=dialog][aria-label="Add to story"]')), 5000), 'Create story');
      await page.evaluate(() => document.querySelector('[role=dialog][aria-label="Add to story"] button[aria-label="Close"]').click());

      // ⋯ menu opens on the left with the logo; + opens New chat.
      await click(page, '[data-testid=header-more]');
      await page.waitForSelector('[data-testid=menu-read-all]', { visible: true, timeout: 5000 });
      const menu = await page.evaluate(() => { const m = [...document.querySelectorAll('[data-testid=header-menu]')].find(el => el.offsetParent).getBoundingClientRect(); return { left: m.left, right: m.right }; });
      assert.ok(menu.left >= 0 && menu.right <= 390, `menu on screen ${JSON.stringify(menu)}`);
      assert.ok(await page.$('[data-testid=menu-brand]'), 'logo and by EWORLD in the menu');
      await click(page, '[data-testid=header-more]');
      await click(page, '[data-testid=new-chat]');
      await page.waitForSelector('[data-testid=new-chat-screen]', { timeout: 5000 });
      await page.goBack();
      await page.waitForSelector('[data-testid=chat-list-tools]', { visible: true, timeout: 5000 });

      // Favorites: empty, then a group added from its ⋮ menu shows there (saved on the account).
      await click(page, '[data-testid=chat-filter-favorites]');
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=chat-filter-empty]')), 5000), 'no favorites yet');
      await click(page, '[data-testid=chat-filter-all]');
      await clickText(page, '[data-testid=group-row]', `Status Group 3 ${stamp}`);
      await page.waitForSelector('textarea[aria-label="Type a message"]', { timeout: 10000 });
      await click(page, 'button[aria-label="Group options"]');
      await page.waitForSelector('[data-testid=group-menu-favorite]', { timeout: 5000 });
      await click(page, '[data-testid=group-menu-favorite]');
      assert.ok(await waitFor(async () => ((await call(me, 'GET', '/api/me/chat-settings')).json.settings.favorites || []).length === 1, 8000), 'saved on the account');
      await page.goBack();
      await page.waitForSelector('[data-testid=chat-list-tools]', { visible: true, timeout: 5000 });
      await click(page, '[data-testid=chat-filter-favorites]');
      assert.ok(await waitFor(async () => { const rows = await page.$$eval('[data-testid=group-row]', items => items.map(item => item.innerText)); return rows.length === 1 && rows[0].includes(`Status Group 3 ${stamp}`); }, 5000), 'Favorites shows the group');
      await click(page, '[data-testid=chat-filter-all]');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'nothing wider than the phone');
      assert.match(await bodyText(page), /by EWORLD/, 'Echat branding kept');
      assert.deepEqual(errors.filter(message => !/Failed to fetch/.test(message)), [], 'no page errors');
    } finally { await phone.browser.close(); }

    // Small Android phone: circles, header and names fit.
    const small = await openBrowser(SIZES.small);
    try {
      const { page } = small;
      await page.setUserAgent('Mozilla/5.0 (Linux; Android 13; SM-A135F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36');
      await login(page, me, '/chat?from=echat', 'Chats');
      await page.waitForSelector('[data-testid=chats-status-friend]', { timeout: 20000 });
      const fit = await page.evaluate(() => [...document.querySelectorAll('[data-testid=chats-status-row] [role=listitem]')].every(item => { const name = item.querySelector('.ec-status-name'); return name.scrollWidth <= name.clientWidth + 1 || getComputedStyle(name).textOverflow === 'ellipsis'; }));
      assert.ok(fit, 'long names are cut with …');
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=group-row]').length >= 14, { timeout: 15000 });
      await scrollList(page, 500);
      assert.ok(await waitFor(async () => (await headerState(page)).collapsed === 'true', 3000));
      await sleep(200);
      const state = await headerState(page);
      assert.equal(state.miniOverlapsButtons, false, 'small circles fit between ⋯ and + on a small phone');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'nothing wider than the phone');
      await page.screenshot({ path: path.join(SHOTS, 'chat-status-collapsed-small.png') });
    } finally { await small.browser.close(); }
  });

  it('Updates: header, search, My status, Add channel status (picker, text status, no channel), friends and channel statuses, seen rings, expiry (phone, tablet, desktop)', async () => {
    const me = await newAccount('Ola Updatespage');
    const ama = await newAccount('Ama Updatespage');
    const bai = await newAccount('Bai Updatespage');
    const fan = await newAccount('Fan Updatespage');
    for (const friend of [ama, bai, fan]) await befriend(me, friend);
    const stamp = Date.now().toString(36);
    await textStatus(ama, `Ama one ${stamp}`);
    await textStatus(ama, `Ama two ${stamp}`);
    await textStatus(bai, `Bai one ${stamp}`);
    const first = (await call(me, 'POST', '/api/channels', { name: `Morning Market ${stamp}`, description: 'Prices' })).json.channel;
    const second = (await call(me, 'POST', '/api/channels', { name: `Evening Market ${stamp}`, description: 'Prices' })).json.channel;
    assert.ok(first?.id && second?.id, 'two channels');
    await call(fan, 'POST', `/api/channels/${first.id}/follow`);

    const phone = await openBrowser(SIZES.phone);
    try {
      const { page, errors } = phone;
      await login(page, me, '/chat?from=echat', 'Chats');
      await click(page, '[data-testid=chat-tab-updates]');
      await page.waitForSelector('[data-testid=updates-my-status]', { visible: true, timeout: 15000 });
      // Header: ⋯ left, "Updates" centered; Search; the big "Status" heading.
      const head = await page.evaluate(() => {
        const header = [...document.querySelectorAll('[data-testid=echat-chat-header]')].find(el => el.offsetParent);
        const title = header.querySelector('[data-testid=echat-chat-title]').getBoundingClientRect();
        return { title: header.innerText.trim(), center: Math.round(title.left + title.width / 2), more: Math.round(header.querySelector('[data-testid=header-more]').getBoundingClientRect().left) };
      });
      assert.equal(head.title, 'Updates');
      assert.ok(Math.abs(head.center - 195) <= 3 && head.more < 40, `header ${JSON.stringify(head)}`);
      assert.equal(await page.$eval('[data-testid=updates-search]', el => el.placeholder), 'Search');
      assert.match(await page.$eval('[data-testid=status-tab]', el => el.innerText), /^Status\s+My status\s+Tap to add status update\s+Add channel status\s+Disappears after 24 hours/);
      // Friends: one row each, unseen first, segmented ring, time.
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=status-friend-row]')).length === 2, 15000), 'Ama and Bai');
      const rows = await page.$$eval('[data-testid=status-friend-row]', items => items.map(item => ({ text: item.innerText, seen: item.dataset.seen, segments: item.querySelector('[data-segments]').getAttribute('data-segments') })));
      assert.ok(rows.every(item => item.seen === 'false' && /Just now|\dm ago/.test(item.text)), JSON.stringify(rows));
      assert.equal(rows.find(item => item.text.includes('Ama')).segments, '2');
      assert.match(await page.$eval('[data-testid=status-tab]', el => el.innerText), /Recent updates/);
      // Search: by name.
      await setValue(page, '[data-testid=updates-search]', 'bai');
      assert.ok(await waitFor(async () => (await page.$$eval('[data-testid=status-friend-row]', items => items.map(item => item.innerText))).join() .includes('Bai') && (await page.$$('[data-testid=status-friend-row]')).length === 1, 5000), 'search finds Bai');
      await setValue(page, '[data-testid=updates-search]', 'nobody here');
      await page.waitForSelector('[data-testid=updates-search-empty]', { timeout: 5000 });
      await setValue(page, '[data-testid=updates-search]', '');
      await page.screenshot({ path: path.join(SHOTS, 'updates-status-phone.png') });

      // Viewing Bai: moves to "Viewed updates" with a grey ring.
      await clickText(page, '[data-testid=status-friend-row]', 'Bai');
      await page.waitForSelector('button[aria-label="Close stories"]', { timeout: 10000 });
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Bai one ${stamp}`), 10000));
      await click(page, 'button[aria-label="Close stories"]');
      assert.ok(await waitFor(async () => page.evaluate(() => [...document.querySelectorAll('[data-testid=status-friend-row]')].some(el => el.innerText.includes('Bai') && el.dataset.seen === 'true' && el.querySelector('[data-unseen]').getAttribute('data-unseen') === '0')), 8000), 'Bai seen');
      assert.match(await page.$eval('[data-testid=status-tab]', el => el.innerText), /Recent updates[\s\S]*Ama[\s\S]*Viewed updates[\s\S]*Bai/);

      // My status: camera opens the photo / video status, pencil the text status.
      await click(page, '[data-testid=updates-status-camera]');
      await page.waitForSelector('[role=dialog][aria-label="New story"]', { timeout: 10000 });
      await page.goBack();
      await page.waitForSelector('[role=dialog][aria-label="New story"]', { hidden: true, timeout: 5000 }).catch(async () => { await page.keyboard.press('Escape'); });
      if (await page.$('[role=dialog][aria-label="New story"]')) await page.evaluate(() => [...document.querySelectorAll('[role=dialog][aria-label="New story"] button')].find(b => /close/i.test(b.getAttribute('aria-label') || ''))?.click());
      await page.waitForSelector('[role=dialog][aria-label="New story"]', { hidden: true, timeout: 5000 });
      await click(page, '[data-testid=updates-status-text]');
      await page.waitForSelector('#create-story-title', { visible: true, timeout: 10000 });
      await page.evaluate(() => [...document.querySelectorAll('[role=dialog][aria-labelledby=create-story-title] button')].find(b => /close/i.test(b.getAttribute('aria-label') || ''))?.click());
      await page.waitForSelector('#create-story-title', { hidden: true, timeout: 5000 });
      // After sharing a status: ring and time on My status.
      await textStatus(me, `My own ${stamp}`);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await closePrompts(page);
      await page.waitForSelector('[data-testid=updates-my-status]', { visible: true, timeout: 20000 });
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=my-status-ring]')) && /Just now|\dm ago/.test(await page.$eval('[data-testid=my-status-text]', el => el.innerText)), 15000), 'My status shows a ring and the time');
      await click(page, '[data-testid=updates-my-status]');
      await page.waitForSelector('button[aria-label="Close stories"]', { timeout: 10000 });
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`My own ${stamp}`), 10000), 'my status opens in the viewer');
      await click(page, 'button[aria-label="Close stories"]');

      // Add channel status: two channels -> choose one -> Text -> share.
      await click(page, '[data-testid=updates-add-channel-status]');
      await page.waitForSelector('[data-testid=channel-status-pick-item]', { timeout: 10000 });
      assert.equal((await page.$$('[data-testid=channel-status-pick-item]')).length, 2, 'both my channels');
      await clickText(page, '[data-testid=channel-status-pick-item]', `Morning Market ${stamp}`);
      await page.waitForSelector('[data-testid=channel-status-kind]', { timeout: 5000 });
      await clickText(page, '[data-testid=channel-status-kind] button', 'Text');
      await page.waitForSelector('[data-testid=channel-status-composer][data-mode=text]', { timeout: 5000 });
      await click(page, '[data-testid=channel-status-share]');
      await page.waitForSelector('[data-testid=channel-status-composer] [role=alert]', { timeout: 5000 });
      await page.type('[data-testid=channel-status-input]', `Rice is cheaper today ${stamp}`);
      await page.screenshot({ path: path.join(SHOTS, 'channel-status-text-phone.png') });
      await click(page, '[data-testid=channel-status-share]');
      assert.ok(await waitFor(async () => /Shared to Morning Market/.test(await page.$eval('[data-testid=updates-toast]', el => el.innerText).catch(() => '')), 10000), 'shared');
      const saved = (await call(fan, 'GET', '/api/channels/statuses')).json.channels.find(group => group.channel.id === first.id);
      assert.equal(saved?.statuses[0]?.text, `Rice is cheaper today ${stamp}`, 'saved for the channel\'s followers');
      assert.equal(((await call(fan, 'GET', '/api/stories')).json || []).some(story => (story.text || '').includes('Rice is cheaper')), false, 'not a personal status');
      // The camera button goes to the photo / video composer of the chosen channel.
      await click(page, '[data-testid=channel-status-camera]');
      await page.waitForSelector('[data-testid=channel-status-pick-item]', { timeout: 10000 });
      await clickText(page, '[data-testid=channel-status-pick-item]', `Evening Market ${stamp}`);
      await page.waitForSelector('[data-testid=channel-status-composer][data-mode=media] [data-testid=channel-status-choose]', { timeout: 5000 });
      await page.goBack();
      await page.waitForSelector('[data-testid=channel-status-composer]', { hidden: true, timeout: 5000 });
      assert.deepEqual(errors.filter(message => !/Failed to fetch/.test(message)), [], 'no page errors');
    } finally { await phone.browser.close(); }

    // A follower (tablet): the channel status shows under Channel statuses, opens, and turns seen.
    const tablet = await openBrowser(SIZES.tablet);
    try {
      const { page, errors } = tablet;
      await login(page, fan, '/chat?from=echat', 'Chats');
      await click(page, '[data-testid=chat-tab-updates]');
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=status-channel-row]')).length === 1, 15000), 'one channel status row');
      assert.match(await page.$eval('[data-testid=status-tab]', el => el.innerText), new RegExp(`Channel statuses[\\s\\S]*Morning Market ${stamp}`));
      await click(page, '[data-testid=status-channel-row]');
      await page.waitForSelector('[data-testid=channel-status-viewer]', { timeout: 5000 });
      assert.match(await page.$eval('[data-testid=channel-status-viewer]', el => el.innerText), new RegExp(`Rice is cheaper today ${stamp}`));
      assert.equal(await page.$('[data-testid=channel-status-delete]'), null, 'followers can\'t delete');
      await page.screenshot({ path: path.join(SHOTS, 'channel-status-viewer-tablet.png') });
      await click(page, '[data-testid=channel-status-close]');
      assert.ok(await waitFor(async () => (await page.$eval('[data-testid=status-channel-row]', el => el.dataset.seen)) === 'true', 5000), 'seen');
      // No channel of my own: a short message and a way to make one.
      await click(page, '[data-testid=updates-add-channel-status]');
      await page.waitForSelector('[data-testid=channel-status-no-channel]', { timeout: 10000 });
      await click(page, '[data-testid=channel-status-create-channel]');
      await page.waitForSelector('[data-testid=channel-create]', { timeout: 10000 });
      assert.equal(await page.$eval('[data-testid=chat-tab-channels]', el => el.getAttribute('aria-current')), 'page');
      assert.deepEqual(errors.filter(message => !/Failed to fetch/.test(message)), [], 'no page errors');
    } finally { await tablet.browser.close(); }

    // Desktop: the same list; 25 hours later (the app comes back to the front) every status has expired.
    const desktop = await openBrowser(SIZES.desktop);
    try {
      const { page } = desktop;
      await login(page, me, '/chat?from=echat', 'Chats');
      await page.waitForSelector('[data-testid=chats-status-friend]', { timeout: 20000 });
      await click(page, '[data-testid=chat-tab-updates]');
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=status-friend-row]')).length === 2 && (await page.$$('[data-testid=status-channel-row]')).length === 1, 15000), 'friends and my channel');
      await page.screenshot({ path: path.join(SHOTS, 'updates-status-desktop.png') });
      await page.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 25 * 3600_000; document.dispatchEvent(new Event('visibilitychange')); });
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=status-friend-row]')).length === 0 && (await page.$$('[data-testid=status-channel-row]')).length === 0, 8000), 'expired statuses are gone');
      assert.match(await page.$eval('[data-testid=my-status-text]', el => el.innerText), /Tap to add status update/, 'my expired status too');
      await click(page, '[data-testid=chat-tab-chats]');
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=chats-status-friend]')).length === 0, 8000), 'and from the Chats row');
    } finally { await desktop.browser.close(); }
  });
});
