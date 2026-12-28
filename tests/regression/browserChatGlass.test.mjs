// Echat Chat look in a real browser (chat list + one conversation), FLAT since 2026-12-23 (glass removed, like
// WhatsApp): flat header buttons with the solid green +, the grey search pill and filter pills (still filtering),
// flat chat rows, the flat tab bar with a light-green pill on the open tab, and in a chat the white header with
// plain green call buttons, solid white / light-green bubbles with grey time and green ticks (real read receipt), the
// date pill, the typing bubble above the message box, and the + | message | emoji | camera pill with the
// solid green send button. Sending, the attach menu, calls buttons and the main app's own Messages page
// (unchanged) are checked too. Phone, small phone and desktop. Nothing leaves this computer.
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

const style = (page, selector, props) => page.$eval(selector, (el, list) => { const s = getComputedStyle(el); return Object.fromEntries(list.map(p => [p, s[p]])); }, props);
const listText = page => page.$eval('aside', el => el.innerText);

describe('Echat Chat glass redesign (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('chat list and conversation wear the glass; everything still works (iPhone size)', async () => {
    const me = await newAccount('Ola Glasschat');
    const ama = await newAccount('Ama Glasschat');
    const bai = await newAccount('Bai Glasschat');
    for (const friend of [ama, bai]) await befriend(me, friend);
    const stamp = Date.now().toString(36);
    await call(me, 'POST', `/api/dm/${bai.uid}`, { text: `Read chat ${stamp}` });
    await call(ama, 'POST', `/api/dm/${me.uid}`, { text: `Good morning ${stamp}` });
    await call(ama, 'POST', `/api/dm/${me.uid}`, { text: `Welcome to Echat ${stamp}` });
    const group = (await call(bai, 'POST', '/api/chat-groups', { name: `Glass Group ${stamp}`, memberIds: [me.uid] })).json.group;
    assert.ok(group?.id, 'group made');

    const phone = await openBrowser({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    try {
      const { page, errors } = phone;
      await page.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1');
      await login(page, me, '/chat?from=echat', `Welcome to Echat ${stamp}`);

      // Header (WhatsApp style, flat): ⋯ light grey on the left, "Chats" in the middle, + solid green on the right;
      // the logo and "by EWORLD" are kept (menu + end of the list). Open Echat is in the ⋯ menu.
      assert.match(await bodyText(page), /by EWORLD/);
      assert.equal((await style(page, '[data-testid=header-more]', ['backgroundColor'])).backgroundColor, 'rgb(240, 242, 245)', '⋯ is a flat light-grey circle');
      assert.equal((await style(page, '[data-testid=new-chat]', ['backgroundColor'])).backgroundColor, 'rgb(11, 92, 63)', '+ stays solid green');
      assert.equal(await page.$eval('[data-testid=echat-chat-title]', el => el.innerText), 'Chats');

      // Search pill and filter pills: flat light grey (no glass); filters still filter.
      const search = await style(page, '[data-testid=chat-search-pill]', ['backdropFilter', 'backgroundColor']);
      assert.equal(search.backgroundColor, 'rgb(240, 242, 245)');
      assert.doesNotMatch(search.backdropFilter || 'none', /blur/);
      assert.equal((await style(page, '[data-testid=chat-filter-all]', ['color'])).color, 'rgb(11, 92, 63)', 'active filter green');
      assert.equal((await style(page, '[data-testid=chat-filter-unread]', ['backgroundColor'])).backgroundColor, 'rgb(240, 242, 245)', 'inactive filter flat grey');
      await click(page, '[data-testid=chat-filter-unread]');
      assert.ok(await waitFor(async () => { const t = await listText(page); return t.includes(`Welcome to Echat ${stamp}`) && !t.includes(`Read chat ${stamp}`); }, 5000), 'Unread filter');
      await click(page, '[data-testid=chat-filter-groups]');
      assert.ok(await waitFor(async () => { const t = await listText(page); return t.includes(`Glass Group ${stamp}`) && !t.includes(`Welcome to Echat ${stamp}`); }, 5000), 'Groups filter');
      await click(page, '[data-testid=chat-filter-all]');
      await setValue(page, 'input[aria-label="Search friends and chats"]', 'Bai Glass');
      assert.ok(await waitFor(async () => { const t = await listText(page); return t.includes('Bai Glasschat') && !t.includes(`Welcome to Echat ${stamp}`); }, 5000), 'search works');
      await setValue(page, 'input[aria-label="Search friends and chats"]', '');
      assert.ok(await waitFor(async () => (await listText(page)).includes(`Welcome to Echat ${stamp}`), 5000));

      // Rows (flat since 2026-12-23, like WhatsApp): no card, shadow or gap between rows; unread count kept.
      const row = await page.$$eval('.ec-chat-row', rows => rows.map(r => ({ shadow: getComputedStyle(r).boxShadow, margin: getComputedStyle(r).marginBottom, border: getComputedStyle(r).borderTopWidth, text: r.innerText })));
      assert.ok(row.length >= 3 && row.every(r => r.shadow === 'none' && r.margin === '0px' && r.border === '0px'), `flat rows ${JSON.stringify(row.map(r => [r.shadow, r.margin, r.border]))}`);
      assert.ok(row.some(r => r.text.includes(`Welcome to Echat ${stamp}`) && /\b2\b/.test(r.text)), 'unread count 2 on Ama');

      // Tab bar: flat white, full width at the bottom with a thin top line; a light-green pill behind the open tab's icon.
      const bar = await page.$eval('[data-testid=chat-nav-bar]', el => { const b = el.getBoundingClientRect(); const s = getComputedStyle(el); return { left: b.left, right: window.innerWidth - b.right, bottom: Math.round(window.innerHeight - b.bottom) <= 1 ? 0 : Math.round(window.innerHeight - b.bottom), line: s.borderTopWidth, bg: s.backgroundColor, blur: s.backdropFilter || 'none' }; });
      assert.deepEqual(bar, { left: 0, right: 0, bottom: 0, line: '1px', bg: 'rgb(255, 255, 255)', blur: 'none' }, 'flat full-width tab bar');
      assert.equal(await page.$('[data-testid=chat-nav-capsule]'), null, 'no floating capsule');
      assert.ok(await page.$('[data-testid=chat-tab-chats] [data-testid=chat-nav-pill]'), 'pill on Chats');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways scroll');
      await page.screenshot({ path: path.join(SHOTS, 'chat-glass-list-iphone.png') });
      for (const id of ['updates', 'calls', 'channels', 'settings', 'chats']) {
        await click(page, `[data-testid=chat-tab-${id}]`);
        assert.ok(await waitFor(async () => Boolean(await page.$(`[data-testid=chat-tab-${id}] [data-testid=chat-nav-pill]`)), 5000), `pill on ${id}`);
        assert.equal(await page.$eval(`[data-testid=chat-tab-${id}]`, el => el.getAttribute('aria-current')), 'page');
      }

      // Open Ama's chat.
      await page.evaluate(words => [...document.querySelectorAll('.ec-chat-row')].find(r => r.innerText.includes(words))?.click(), `Welcome to Echat ${stamp}`);
      await page.waitForSelector('.ec-conv-header', { visible: true, timeout: 10000 });
      // Flat since 2026-12-23 (like WhatsApp): white header with a thin line, plain green call icons, solid bubbles.
      const head = await style(page, '.ec-conv-header', ['backdropFilter', 'backgroundColor', 'borderBottomWidth']);
      assert.deepEqual([head.backdropFilter || 'none', head.backgroundColor, head.borderBottomWidth], ['none', 'rgb(255, 255, 255)', '1px'], 'flat white header');
      for (const label of ['Voice call', 'Video call']) {
        const button = await style(page, `.ec-conv-header button[aria-label="${label}"]`, ['color', 'boxShadow', 'backgroundColor']);
        assert.deepEqual(button, { color: 'rgb(11, 92, 63)', boxShadow: 'none', backgroundColor: 'rgba(0, 0, 0, 0)' }, `${label}: a plain green icon`);
      }
      assert.ok(await waitFor(async () => (await page.$$('.ec-bubble-theirs')).length >= 2, 10000), 'received bubbles');
      const theirs = await style(page, '.ec-bubble-theirs', ['backgroundColor', 'borderTopRightRadius', 'boxShadow']);
      assert.equal(theirs.backgroundColor, 'rgb(255, 255, 255)');
      assert.equal(theirs.borderTopRightRadius, '8px');
      assert.doesNotMatch(theirs.boxShadow, /inset/, 'no glass highlight');
      assert.ok(await page.$('.ec-daypill'), 'date pill');
      assert.equal((await style(page, '.ec-daypill', ['borderTopLeftRadius', 'backgroundColor'])).backgroundColor, 'rgb(255, 255, 255)');
      const box = await style(page, '[data-testid=composer-pill]', ['backgroundColor', 'backdropFilter']);
      assert.deepEqual([box.backgroundColor, box.backdropFilter || 'none'], ['rgb(255, 255, 255)', 'none'], 'solid white message box');

      // Composer: + | message | emoji | camera inside one glass pill, solid green round button beside it.
      const pillButtons = await page.$$eval('[data-testid=composer-pill] button', items => items.map(b => b.getAttribute('aria-label')));
      assert.deepEqual(pillButtons.filter(label => ['Attach files', 'Emoji', 'Camera'].includes(label)), ['Attach files', 'Emoji', 'Camera']);
      assert.ok(await page.$('[data-testid=composer-pill] textarea'), 'message box inside the pill');
      assert.equal((await style(page, 'button[aria-label="Record a voice message"]', ['backgroundColor'])).backgroundColor, 'rgb(11, 92, 63)', 'voice button solid green');
      // Attach menu still opens.
      await click(page, '[data-testid=composer-pill] button[aria-label="Attach files"]');
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=attach-gallery]')), 5000), 'attach menu');
      await click(page, '[data-testid=composer-pill] button[aria-label="Attach files"]');

      // Send: a light-green glass bubble with green time; it turns to the green read tick when Ama reads it.
      const long = `Thank you so much ${stamp} ` + 'I will be there on Sunday with my family and friends '.repeat(4);
      await page.type('[data-testid=composer-pill] textarea', long);
      assert.equal((await style(page, 'button[aria-label="Send message"]', ['backgroundColor'])).backgroundColor, 'rgb(11, 92, 63)', 'send button solid green');
      await click(page, 'button[aria-label="Send message"]');
      assert.ok(await waitFor(async () => (await page.$$eval('.ec-bubble-mine', (els, words) => els.some(el => el.innerText.includes(words)), `Thank you so much ${stamp}`)), 10000), 'sent bubble');
      const mine = await page.$$eval('.ec-bubble-mine', (els, words) => { const el = els.find(item => item.innerText.includes(words)); if (!el.querySelector('.ec-meta')) return { html: el.outerHTML.slice(0, 1500) }; const s = getComputedStyle(el); const meta = el.querySelector('.ec-meta'); return { bg: s.backgroundColor, border: s.borderTopColor, meta: getComputedStyle(meta).color, wide: el.getBoundingClientRect().right <= window.innerWidth }; }, `Thank you so much ${stamp}`);
      assert.ok(!mine.html, mine.html);
      assert.equal(mine.bg, 'rgb(217, 253, 211)', 'solid light green');
      assert.equal(mine.meta, 'rgb(102, 119, 129)', 'grey time, like WhatsApp');
      assert.ok(mine.wide, 'long message wraps inside the screen');
      assert.ok(await waitFor(async () => (await page.$$eval('.ec-bubble-mine [aria-label="Sent"], .ec-bubble-mine [aria-label="Read"]', els => els.length)) > 0, 10000), 'tick shown');
      assert.equal((await call(ama, 'POST', `/api/dm/${me.uid}/read`, {})).status < 300, true);
      assert.ok(await waitFor(async () => Boolean(await page.$('.ec-bubble-mine [aria-label="Read"]')), 20000), 'read receipt arrives');
      assert.equal(await page.$eval('.ec-bubble-mine [aria-label="Read"]', el => getComputedStyle(el).color), 'rgb(22, 163, 74)', 'green read ticks');

      // Typing (the same event the live connection raises): a white glass bubble above the message box.
      await page.evaluate((chatId, userId) => window.dispatchEvent(new CustomEvent('echat:chat-activity', { detail: { chatId, userId, name: 'Ama Glasschat', state: 'typing' } })), `dm_${[me.uid, ama.uid].sort().join('_')}`, ama.uid);
      assert.ok(await waitFor(async () => Boolean(await page.$('.ec-typing > div')), 4000), 'typing bubble');
      await sleep(500); // it slides open (0.2 s)
      const typing = await page.evaluate(() => { const bubble = document.querySelector('.ec-typing > div').getBoundingClientRect(); const pill = document.querySelector('[data-testid=composer-pill]').getBoundingClientRect(); return { box: [Math.round(bubble.top), Math.round(bubble.bottom), Math.round(pill.top)], above: bubble.bottom <= pill.top + 1, radius: getComputedStyle(document.querySelector('.ec-typing > div')).borderBottomRightRadius }; });
      assert.ok(typing.above, `typing bubble sits above the message box ${JSON.stringify(typing.box)}`);
      assert.equal(typing.radius, '8px');
      await page.screenshot({ path: path.join(SHOTS, 'chat-glass-conversation-iphone.png') });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways scroll in the chat');
      assert.deepEqual(errors.filter(message => !/Failed to fetch/.test(message)), [], 'no page errors');
    } finally { await phone.browser.close(); }

    // Ama sees my message as received (white) — real sending and receiving.
    const amaView = await openBrowser({ width: 320, height: 640, isMobile: true, hasTouch: true });
    try {
      const { page, errors } = amaView;
      await login(page, ama, '/chat?from=echat', 'Ola Glasschat');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'small phone: no sideways scroll');
      await page.evaluate(() => [...document.querySelectorAll('.ec-chat-row')].find(r => r.innerText.includes('Ola Glasschat'))?.click());
      assert.ok(await waitFor(async () => (await page.$$eval('.ec-bubble-theirs', els => els.some(el => el.innerText.includes('Thank you so much')))), 10000), 'Ama receives it');
      await page.screenshot({ path: path.join(SHOTS, 'chat-glass-small-phone.png') });
      assert.deepEqual(errors.filter(message => !/Failed to fetch/.test(message)), [], 'no page errors');
    } finally { await amaView.browser.close(); }

    // Desktop: list and conversation side by side; the main app's own Messages page keeps its old look.
    const desk = await openBrowser({ width: 1366, height: 900 });
    try {
      const { page, errors } = desk;
      await login(page, me, '/chat?from=echat', `Read chat ${stamp}`);
      await page.evaluate(words => [...document.querySelectorAll('.ec-chat-row')].find(r => r.innerText.includes(words))?.click(), 'Bai Glasschat');
      await page.waitForSelector('.ec-conv-header', { visible: true, timeout: 10000 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'desktop: no sideways scroll');
      await page.screenshot({ path: path.join(SHOTS, 'chat-glass-desktop.png') });
      await page.goto(`${stack.webUrl}/messages`, { waitUntil: 'domcontentloaded' });
      await closePrompts(page);
      assert.ok(await waitFor(async () => (await bodyText(page)).includes('Bai Glasschat'), 20000), 'main app Messages page');
      await page.evaluate(() => [...document.querySelectorAll('aside button')].find(r => r.innerText.includes('Bai Glasschat'))?.click());
      assert.ok(await waitFor(async () => Boolean(await page.$('textarea[aria-label="Type a message"]')), 10000));
      assert.equal(await page.$('[data-testid=composer-pill]'), null, 'main app keeps its own message box');
      assert.equal(await page.$('[data-testid=chat-search-pill]'), null, 'main app keeps its own search');
      assert.notEqual((await style(page, '.ec-conv-header', ['backgroundColor'])).backgroundColor, 'rgba(255, 255, 255, 0.72)', 'main app header not frosted');
      assert.equal(await page.$eval('.ec-chat-row', el => getComputedStyle(el).borderTopLeftRadius), '8px', 'main app rows unchanged');
      assert.deepEqual(errors.filter(message => !/Failed to fetch/.test(message)), [], 'no page errors');
    } finally { await desk.browser.close(); }
  });
});
