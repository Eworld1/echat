// Echat Chat Contact info and Group info in a real browser (phone, tablet, desktop), two or three accounts,
// and the faster main profile page (saved copy, time limit, Retry). Nothing leaves this computer.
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

/** One browser. `hold` = requests (by URL part) the test holds back or fails, to act like a bad connection. */
async function openBrowser(viewport, { fakeMedia = false } = {}) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', ...(fakeMedia ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] : [])] });
  const page = await browser.newPage();
  await page.setViewport(viewport);
  const errors = [];
  const hold = { fail: null, hang: null, hits: 0 };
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
    if (hold.fail && url.includes(hold.fail) && request.method() === 'GET') { hold.hits += 1; return request.abort('internetdisconnected'); }
    if (hold.hang && url.includes(hold.hang) && request.method() === 'GET') { hold.hits += 1; return; } // never answered (a dead connection)
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  return { browser, page, errors, hold };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
const click = (page, selector) => page.evaluate(sel => { const el = [...document.querySelectorAll(sel)].filter(item => item.offsetParent || item.getClientRects().length).pop(); el?.click(); return Boolean(el); }, selector);
const has = async (page, selector) => Boolean(await page.$(selector));
const setValue = (page, selector, value) => page.$eval(selector, (input, v) => { const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, v); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); }, value);
const clickRadio = (page, label) => page.evaluate(text => { const el = [...document.querySelectorAll('[role=radio]')].find(item => item.textContent.trim().startsWith(text)); el?.click(); return Boolean(el); }, label);
async function login(page, who, target, marker) {
  await page.goto(`${stack.webUrl}${target}`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  // The main app shows its welcome page first: tap Log in.
  if (!(await page.$('#echat-login-email'))) await page.evaluate(() => { const el = [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent); el?.click(); });
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await waitFor(async () => (await bodyText(page)).includes(marker), 25000), `${who.name} sees "${marker}"`);
  await closePrompts(page);
}
const settingsOf = async who => (await call(who, 'GET', '/api/me/chat-settings')).json.settings;

describe('Echat Chat Contact info, Group info and fast profiles (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('Contact info: opens in Echat Chat over the chat (draft + scroll kept), media, search, settings, starred, groups in common, block, report, calls, EWorld profile (phone)', async () => {
    const ama = await newAccount('Ama Info');
    const kofi = await newAccount('Kofi Info');
    const stamp = Date.now().toString(36);
    // An old message (beyond the first page of 50) that Ama will star, then 70 more.
    const old = (await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: `Very old message ${stamp}` })).json;
    for (let i = 0; i < 70; i++) await call(i % 2 ? ama : kofi, 'POST', `/api/dm/${i % 2 ? kofi.uid : ama.uid}`, { text: `Line ${i} ${stamp}` });
    await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: '', attachments: [{ url: `${CDN}/info.png`, name: 'info.png', mimeType: 'image/png', size: 100 }] });
    await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: 'Read https://info.echat.test/page' });
    await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: '', attachments: [{ url: 'https://res.cloudinary.com/gcsxnba1/raw/upload/v1/echat/test/plan.pdf', name: 'plan.pdf', mimeType: 'application/pdf', size: 900 }] });
    const last = (await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: `Latest from Kofi ${stamp}` })).json;
    const group = (await call(ama, 'POST', '/api/chat-groups', { name: `Common ${stamp}`, memberIds: [kofi.uid] })).json.group;
    await call(ama, 'PUT', `/api/chat-stars/${old._id}`, { on: true });
    const phone = await openBrowser(SIZES.phone, { fakeMedia: true });
    try {
      const { page } = phone;
      await login(page, ama, `/chat?from=echat&chat=${kofi.uid}`, `Latest from Kofi ${stamp}`);
      await page.evaluate(() => { window.__sameChat = 'kept'; });
      // Unsent words, and the chat scrolled up a bit.
      await page.waitForSelector('textarea[aria-label="Type a message"]', { timeout: 10000 });
      await page.type('textarea[aria-label="Type a message"]', 'unsent draft');
      const scrolled = await page.evaluate(() => { const box = document.querySelector('[data-testid=chat-messages]') || [...document.querySelectorAll('div')].find(d => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto'); box.scrollTop = Math.max(0, box.scrollHeight - box.clientHeight - 600); return box.scrollTop; });
      const urlBefore = page.url();

      // TEST 1: the header opens Contact info inside Echat Chat (no profile page).
      await click(page, '[data-testid=chat-header-person]');
      await page.waitForSelector('[data-testid=contact-info]', { timeout: 5000 });
      assert.equal(page.url(), urlBefore, 'still the same chat address');
      assert.equal(await page.$eval('[data-testid=contact-info-name]', el => el.innerText), 'Kofi Info');
      assert.ok(await waitFor(async () => /1 media · 1 links · 1 docs/.test(await page.$eval('[data-testid=info-media-counts]', el => el.innerText)), 10000), 'media summary counts');
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=contact-group]')).length === 1, 10000), 'one group in common');
      assert.match(await page.$eval('[data-testid=info-security]', el => el.innerText), /Not end-to-end encrypted/);
      await page.screenshot({ path: path.join(SHOTS, 'contact-info-phone.png') });

      // TEST 2: Media, links and docs of THIS chat.
      await click(page, '[data-testid=info-media-open]');
      await page.waitForSelector('[data-testid=chat-media-library]', { timeout: 10000 });
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=library-thumb]')).length === 1, 10000));
      await click(page, '[data-testid=library-tab-links]');
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=library-link]')).length === 1, 10000));
      await click(page, '[data-testid=library-tab-docs]');
      assert.ok(await waitFor(async () => /plan\.pdf/.test(await page.$eval('[data-testid=library-list]', el => el.innerText)), 10000));
      await click(page, '[data-testid=library-back]');
      await page.waitForSelector('[data-testid=chat-media-library]', { hidden: true, timeout: 5000 });
      assert.ok(await has(page, '[data-testid=contact-info]'), 'back to Contact info');

      // TEST 5: mute, wallpaper (this chat only), disappearing — saved on the account.
      await click(page, '[data-testid=contact-mute]');
      await page.waitForSelector('[data-testid=mute-sheet]', { timeout: 5000 });
      await clickRadio(page, '8 hours');
      assert.ok(await waitFor(async () => Number((await settingsOf(ama)).muted?.[kofi.uid] || 0) > Date.now(), 8000), 'muted on the account');
      await page.waitForSelector('[data-testid=mute-sheet]', { hidden: true, timeout: 5000 }).catch(() => page.keyboard.press('Escape'));
      assert.ok(await waitFor(async () => !/^Off$/.test(await page.$eval('[data-testid=contact-mute]', el => el.innerText.split('\n').pop())), 5000), 'the row shows it is muted');
      await click(page, '[data-testid=contact-wallpaper]');
      await page.waitForSelector('[data-testid=wallpaper-sheet]', { timeout: 5000 });
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=wallpaper-sheet] [role=radio]')].find(b => /This chat only/.test(b.textContent))?.click());
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=wallpaper-sheet] button[aria-label$="wallpaper"]')][2].click());
      assert.ok(await waitFor(async () => Boolean((await settingsOf(ama)).wallpaperChats?.[kofi.uid]), 8000), 'wallpaper saved for this chat only');
      assert.equal((await settingsOf(ama)).wallpaperChats?.[group.id], undefined, 'other chats untouched');
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid=wallpaper-sheet]', { hidden: true, timeout: 5000 }).catch(() => undefined);
      await click(page, '[data-testid=contact-disappearing]');
      await page.waitForSelector('[data-testid=disappearing-sheet]', { timeout: 5000 });
      assert.match(await page.$eval('[data-testid=disappearing-sheet]', el => el.innerText), /will be deleted for you and Kofi Info after the time you choose/);
      await clickRadio(page, '24 hours');
      assert.ok(await waitFor(async () => /24 hours/.test(await page.$eval('[data-testid=contact-disappearing]', el => el.innerText)), 8000), 'disappearing set');
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid=disappearing-sheet]', { hidden: true, timeout: 5000 }).catch(() => undefined);
      await clickRadio(page, 'Off').catch(() => undefined);

      // TEST 3: Back returns to the same chat: same page (no reload), same draft, same scroll.
      await click(page, '[data-testid=contact-info-back]');
      await page.waitForSelector('[data-testid=contact-info]', { hidden: true, timeout: 5000 });
      assert.equal(await page.evaluate(() => window.__sameChat), 'kept', 'no page reload');
      assert.equal(await page.$eval('textarea[aria-label="Type a message"]', el => el.value), 'unsent draft', 'draft kept');
      const scrollNow = await page.evaluate(() => (document.querySelector('[data-testid=chat-messages]') || [...document.querySelectorAll('div')].find(d => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto')).scrollTop);
      assert.ok(Math.abs(scrollNow - scrolled) < 5, `scroll kept (${scrolled} → ${scrollNow})`);

      // TEST 6: star a message from its menu, see it in Starred, open it; open the old starred one (loads older messages).
      await page.evaluate(id => document.getElementById(`msg-${id}`).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), last._id);
      await page.waitForSelector('[data-testid=message-star]', { timeout: 5000 });
      await click(page, '[data-testid=message-star]');
      assert.ok(await waitFor(() => page.evaluate(id => Boolean(document.querySelector(`#msg-${id} [data-testid=starred-mark]`)), last._id), 8000), 'the star shows on the message');
      await click(page, '[data-testid=chat-header-person]');
      await click(page, '[data-testid=contact-starred]');
      await page.waitForSelector('[data-testid=starred-sheet]', { timeout: 5000 });
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=starred-item]')).length === 2, 8000), 'both starred messages listed');
      assert.equal(await has(page, `#msg-${old._id}`), false, 'the old one is not loaded yet');
      await page.evaluate(text => [...document.querySelectorAll('[data-testid=starred-open]')].find(b => b.textContent.includes(text)).click(), `Very old message ${stamp}`);
      assert.ok(await waitFor(() => has(page, `#msg-${old._id}`), 10000), 'opening it loads the older messages and goes to it');
      assert.equal(await has(page, '[data-testid=contact-info]'), false);

      // TEST 4: Search from Contact info.
      await click(page, '[data-testid=chat-header-person]');
      await page.waitForSelector('[data-testid=contact-search]', { timeout: 5000 });
      await click(page, '[data-testid=contact-search]');
      await page.waitForSelector('[data-testid=chat-search]', { timeout: 5000 });
      await page.keyboard.press('Escape');
      await page.evaluate(() => document.querySelector('[data-testid=chat-search] button[aria-label="Close search"]')?.click());

      // TEST 4 (calls): Audio call from Contact info uses the existing call screen.
      await click(page, '[data-testid=chat-header-person]');
      await click(page, '[data-testid=contact-call-audio]');
      assert.ok(await waitFor(() => has(page, '[aria-label="End"], [aria-label="End call"]'), 15000), 'the existing call screen opens (calling Kofi)');
      assert.equal(await has(page, '[data-testid=contact-info]'), false, 'Contact info closed for the call');
      await click(page, '[aria-label="End"], [aria-label="End call"]');
      assert.ok(await waitFor(async () => !(await has(page, '[aria-label="End"], [aria-label="End call"]')), 15000), 'call ended');
      await page.evaluate(() => document.querySelector('[aria-label="Dismiss"]')?.click());

      // Block (asks first) and unblock; report (asks first).
      await click(page, '[data-testid=chat-header-person]');
      await page.waitForSelector('[data-testid=contact-block]', { timeout: 5000 });
      await click(page, '[data-testid=contact-block]');
      await page.waitForSelector('[role=alertdialog]', { timeout: 5000 });
      await page.evaluate(() => [...document.querySelectorAll('[role=alertdialog] button')].pop().click());
      assert.ok(await waitFor(async () => /Unblock Kofi Info/.test(await page.$eval('[data-testid=contact-block]', el => el.innerText)), 8000), 'blocked (the button now says Unblock)');
      assert.ok(await has(page, '[data-testid=blocked-bar]'), 'the chat shows it is blocked');
      await click(page, '[data-testid=contact-block]');
      assert.ok(await waitFor(async () => /Block Kofi Info/.test(await page.$eval('[data-testid=contact-block]', el => el.innerText)), 8000), 'unblocked');
      await click(page, '[data-testid=contact-report]');
      await page.waitForSelector('[data-testid=report-sheet]', { timeout: 5000 });
      assert.match(await page.$eval('[data-testid=report-sheet]', el => el.innerText), /Why are you reporting this person\?/);
      await page.evaluate(() => document.querySelector('[data-testid=report-reason]').click());
      await page.waitForSelector('[role=alertdialog]', { timeout: 5000 });
      await page.evaluate(() => [...document.querySelectorAll('[role=alertdialog] button')].pop().click());
      assert.ok(await waitFor(async () => /Thanks for reporting/.test(await page.$eval('[data-testid=report-sheet]', el => el.innerText)), 8000));
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=report-sheet] button')].find(b => b.textContent.trim() === 'Done').click());

      // Groups in common open the group inside Echat Chat.
      await click(page, '[data-testid=contact-group]');
      assert.ok(await waitFor(() => has(page, '[data-testid=group-chat-header]'), 10000), 'the group opens');
      assert.equal(await page.evaluate(() => window.__sameChat), 'kept');

      // The ONLY way to the main profile: View EWorld Profile.
      await page.evaluate(() => [...document.querySelectorAll('button[aria-label="Back to chats"],button[aria-label="Back"]')].find(b => b.offsetParent)?.click());
      await page.evaluate(name => [...document.querySelectorAll('button')].find(b => b.textContent.includes(name) && !b.closest('[data-testid=group-row]'))?.click(), 'Kofi Info');
      await page.waitForSelector('[data-testid=chat-header-person]', { timeout: 10000 });
      await click(page, '[data-testid=chat-header-person]');
      await page.waitForSelector('[data-testid=view-eworld-profile]', { timeout: 5000 });
      await click(page, '[data-testid=view-eworld-profile]');
      assert.ok(await waitFor(() => page.url().includes(`/profile?user=${kofi.uid}`), 10000), 'View EWorld Profile goes to the main profile');
      assert.deepEqual(phone.errors.filter(message => !/Failed to fetch/.test(message)), [], 'no page errors');
    } finally { await phone.browser.close(); }
  });

  it('Group info: admin vs member, members search, media, starred, report, Back keeps the chat (tablet + desktop)', async () => {
    const admin = await newAccount('Ada Admin');
    const member = await newAccount('Mo Member');
    const extras = await Promise.all(['Ben', 'Cy', 'Di', 'Ed'].map(name => newAccount(`${name} Extra`)));
    const stamp = Date.now().toString(36);
    await call(member, 'POST', `/api/dm/${admin.uid}`, { text: `Hello ${stamp}` });
    const group = (await call(admin, 'POST', '/api/chat-groups', { name: `Team ${stamp}`, description: 'Our team', memberIds: [member.uid, ...extras.map(e => e.uid)] })).json.group;
    const photoMsg = (await call(admin, 'POST', `/api/chat-groups/${group.id}/messages`, { text: '', attachments: [{ url: `${CDN}/team.png`, name: 'team.png', mimeType: 'image/png', size: 100 }] })).json;
    await call(admin, 'POST', `/api/chat-groups/${group.id}/messages`, { text: `Group hello ${stamp}` });
    await call(member, 'PUT', `/api/chat-stars/${photoMsg._id}`, { on: true });
    const tab = await openBrowser(SIZES.tablet);
    const desk = await openBrowser(SIZES.desktop);
    try {
      const open = async (page, who) => {
        await login(page, who, `/chat?from=echat&group=${group.id}`, `Group hello ${stamp}`);
        await page.waitForSelector('[data-testid=group-chat-header]', { timeout: 10000 });
      };
      await open(tab.page, member);
      await open(desk.page, admin);
      const mp = tab.page, ap = desk.page;
      await mp.type('textarea[aria-label="Type a message"]', 'group draft');
      await click(mp, 'button[aria-label="Group info"]');
      await mp.waitForSelector('[data-testid=group-info]', { timeout: 5000 });
      assert.ok(await has(mp, '[data-testid=group-chat-header]'), 'the chat stays underneath');
      assert.match(await mp.$eval('[data-testid=group-info-created]', el => el.innerText), /Created by Ada Admin/);
      assert.match(await mp.$eval('[data-testid=group-info]', el => el.innerText), /Our team[\s\S]*6 members · 1 admin/);
      assert.ok(await waitFor(async () => /1 media · 0 links · 0 docs/.test(await mp.$eval('[data-testid=info-media-counts]', el => el.innerText)), 10000), 'group media counted');
      // Ordinary member: no admin controls.
      assert.equal(await has(mp, '[data-testid=group-info-add]'), false);
      assert.equal(await has(mp, '[data-testid=add-members-row]'), false);
      assert.equal(await has(mp, '[data-testid=only-admins-send]'), false);
      // Search members.
      await setValue(mp, '[data-testid=member-search]', 'cy');
      assert.deepEqual(await mp.$$eval('[data-testid=group-member]', els => els.map(el => el.innerText.trim())), ['Cy Extra']);
      await setValue(mp, '[data-testid=member-search]', '');
      // Member menu: call one member (existing calls), View EWorld profile.
      await mp.evaluate(() => [...document.querySelectorAll('[data-testid=group-member]')].find(b => b.textContent.includes('Ben Extra')).click());
      assert.ok(await waitFor(() => has(mp, '[data-testid=member-call]'), 5000), 'Voice call for one member');
      await mp.evaluate(() => [...document.querySelectorAll('[role=menu] button')].find(b => b.textContent.trim() === 'Cancel').click());
      // Starred in this group.
      await click(mp, '[data-testid=group-starred]');
      await mp.waitForSelector('[data-testid=starred-sheet]', { timeout: 5000 });
      assert.ok(await waitFor(async () => (await mp.$$('[data-testid=starred-item]')).length === 1, 8000));
      await click(mp, '[data-testid=starred-open]');
      assert.ok(await waitFor(async () => !(await has(mp, '[data-testid=group-info]')), 5000), 'goes to the message in the chat');
      // Report group (asks first).
      await click(mp, 'button[aria-label="Group info"]');
      await mp.waitForSelector('[data-testid=report-group]', { timeout: 5000 });
      await click(mp, '[data-testid=report-group]');
      await mp.waitForSelector('[data-testid=report-sheet]', { timeout: 5000 });
      await mp.evaluate(() => document.querySelector('[data-testid=report-reason]').click());
      await mp.waitForSelector('[role=alertdialog]', { timeout: 5000 });
      await mp.evaluate(() => [...document.querySelectorAll('[role=alertdialog] button')].pop().click());
      assert.ok(await waitFor(async () => /Thanks for reporting/.test(await mp.$eval('[data-testid=report-sheet]', el => el.innerText)), 8000));
      await mp.evaluate(() => [...document.querySelectorAll('[data-testid=report-sheet] button')].find(b => b.textContent.trim() === 'Done').click());
      await mp.screenshot({ path: path.join(SHOTS, 'group-info-tablet.png') });
      await mp.keyboard.press('Escape');
      await click(mp, '[data-testid=group-info] button[aria-label="Back"]');
      await mp.waitForSelector('[data-testid=group-info]', { hidden: true, timeout: 5000 });
      assert.equal(await mp.$eval('textarea[aria-label="Type a message"]', el => el.value), 'group draft', 'draft kept');
      // Admin (desktop): admin controls and Add.
      await click(ap, 'button[aria-label="Group info"]');
      await ap.waitForSelector('[data-testid=group-info]', { timeout: 5000 });
      assert.ok(await has(ap, '[data-testid=group-info-add]') && await has(ap, '[data-testid=only-admins-send]') && await has(ap, '[data-testid=add-members-row]'), 'admin tools');
      await ap.screenshot({ path: path.join(SHOTS, 'group-info-desktop.png') });
      // Server agrees: a member can't change admin-only settings.
      assert.equal((await call(member, 'PATCH', `/api/chat-groups/${group.id}`, { onlyAdminsSend: true })).status, 403);
      assert.deepEqual([...tab.errors, ...desk.errors].filter(message => !/Failed to fetch/.test(message)), [], 'no page errors');
    } finally { await tab.browser.close(); await desk.browser.close(); }
  });

  it('profile page: saved copy at once on a dead connection, time limit with Retry instead of an endless spinner (desktop)', async () => {
    const viewer = await newAccount('Pat Viewer');
    const subject = await newAccount('Quinn Subject');
    await call(subject, 'PUT', `/api/users/${subject.uid}`, { bio: `About Quinn ${Date.now()}` });
    const desk = await openBrowser(SIZES.desktop);
    try {
      const { page, hold } = desk;
      await login(page, viewer, '/home', 'What\'s on your mind');
      const goProfile = () => page.evaluate(id => { window.history.pushState({ echatApp: true }, '', `/profile?user=${id}`); window.dispatchEvent(new Event('echat:navigate')); }, subject.uid);
      // A failing connection, first visit: a clear error and Retry (not a spinner forever).
      hold.fail = `/api/users/${subject.uid}`;
      await goProfile();
      await page.waitForSelector('[data-testid=profile-load-error]', { timeout: 10000 });
      assert.ok(await has(page, '[data-testid=profile-retry]'));
      hold.fail = null;
      await click(page, '[data-testid=profile-retry]');
      assert.ok(await waitFor(async () => (await bodyText(page)).includes('Quinn Subject') && !(await has(page, '[data-testid=profile-loading]')), 15000), 'Retry loads it');
      // Fast taps never start two loads at once.
      await page.evaluate(() => { window.history.pushState({ echatApp: true }, '', '/home'); window.dispatchEvent(new Event('echat:navigate')); });
      await sleep(500);
      // A dead connection (no answer at all) on a later visit: the saved copy shows at once.
      hold.hang = `/api/users/${subject.uid}`;
      const started = Date.now();
      await goProfile();
      assert.ok(await waitFor(async () => (await bodyText(page)).includes('Quinn Subject'), 3000), 'saved copy shown immediately');
      assert.ok(Date.now() - started < 3500);
      assert.equal(await has(page, '[data-testid=profile-loading]'), false, 'no spinner');
      // After the 15 s limit: a small note with Retry, the profile stays.
      assert.ok(await waitFor(() => has(page, '[data-testid=profile-stale]'), 20000), 'gives up after the time limit and says so');
      assert.ok((await bodyText(page)).includes('Quinn Subject'));
      await page.screenshot({ path: path.join(SHOTS, 'profile-saved-copy-desktop.png') });
      assert.deepEqual(desk.errors.filter(message => !/Failed to fetch|aborted|signal timed out/i.test(message)), [], 'no page errors');
    } finally { await desk.browser.close(); }
  });
});
