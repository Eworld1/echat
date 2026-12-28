// eChat Home (main app) in a real browser, flat since the UI quality audit (2026-12-23, glass removed): white
// header, composer, four action buttons, stories and post cards; the flat bottom bar with the sliding green line that follows the
// real active tab, the real Messages unread count (hidden at zero), the composer and tabs still working, no
// overflow on phone / tablet / desktop, and other pages keeping their flat header. Nothing leaves this computer.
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
const CDN = 'https://res.cloudinary.com/gcsxnba1/image/upload/v1/echat/test';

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
const tab = (page, label) => page.evaluate(name => { const el = [...document.querySelectorAll('nav[aria-label="Mobile navigation"] button')].find(b => b.innerText.trim().split('\n').pop() === name); el?.click(); return Boolean(el); }, label);
async function login(page, who, marker) {
  await page.goto(`${stack.webUrl}/`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  if (!(await page.$('#echat-login-email'))) await page.evaluate(() => { const el = [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent); el?.click(); });
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await waitFor(async () => (await bodyText(page)).includes(marker), 25000), `${who.name} sees "${marker}"`);
  await closePrompts(page);
}
/** Where the green pill is (x of its left edge) and whether it's showing. */
const pill = page => page.$eval('[data-testid=bottom-nav-pill]', el => ({ x: Math.round(el.getBoundingClientRect().left), width: Math.round(el.getBoundingClientRect().width), opacity: getComputedStyle(el).opacity, transition: getComputedStyle(el).transitionDuration }));
const tabBoxes = page => page.$$eval('nav[aria-label="Mobile navigation"] button', items => items.map(b => ({ label: b.innerText.trim().split('\n').pop(), x: Math.round(b.getBoundingClientRect().left), green: getComputedStyle(b).color === 'rgb(11, 92, 63)' })));
// Tab positions are read on every check too (read once up front, they could be from mid-change and never match).
const settled = (page, index) => waitFor(async () => Math.abs((await pill(page)).x - (await tabBoxes(page))[index].x) <= 2, 8000);

describe('eChat Home glass redesign (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('glass header, composer, actions, stories and posts; floating bar with sliding pill and real unread count (iPhone size)', async () => {
    const me = await newAccount('Ola Glass');
    const ama = await newAccount('Ama Glass');
    assert.ok((await call(ama, 'POST', '/api/friends/request', { toUserId: me.uid })).status < 300);
    assert.ok((await call(me, 'POST', '/api/friends/accept', { fromUserId: ama.uid })).status < 300);
    const stamp = Date.now().toString(36);
    assert.ok((await call(ama, 'POST', '/api/posts', { content: `Grace ${stamp}`, privacy: 'public', mediaUrls: [`${CDN}/a.jpg`, `${CDN}/b.jpg`], mediaType: 'image' })).status < 300);
    assert.ok((await call(ama, 'POST', '/api/stories', { type: 'text', text: `Ama story ${stamp}`, backgroundGradient: '#0B5C3F' })).status < 300);
    // Two real unread messages for the badge.
    await call(ama, 'POST', `/api/dm/${me.uid}`, { text: `Hello ${stamp}` });
    await call(ama, 'POST', `/api/dm/${me.uid}`, { text: `Are you there ${stamp}` });

    const phone = await openBrowser({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    try {
      const { page, errors } = phone;
      await page.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1');
      await login(page, me, `Grace ${stamp}`);

      // Flat like Facebook (glass removed 2026-12-23): white header, composer and bar, no blur; logo and name kept.
      const flat = await page.evaluate(() => ['header', '[data-testid=feed-composer]', '[data-testid=bottom-nav]'].map(sel => { const style = getComputedStyle(document.querySelector(sel)); return { bg: style.backgroundColor, blur: style.backdropFilter || style.webkitBackdropFilter || 'none' }; }));
      assert.ok(flat.every(item => item.bg === 'rgb(255, 255, 255)' && !/blur/.test(item.blur)), `flat white, no blur: ${JSON.stringify(flat)}`);
      assert.equal(await page.$('.ec-frost, .ec-frost-strong, .ec-frost-btn'), null, 'no glass anywhere on eChat Home');
      assert.match(await page.$eval('header', el => el.innerText), /Echat/);
      for (const label of ['Search', 'Notifications']) assert.ok(await page.$(`header button[aria-label^="${label}"]`), `${label} button`);
      assert.deepEqual(await page.$$eval('[data-testid=composer-actions] > *', items => items.map(el => [el.innerText.trim(), Math.round(el.getBoundingClientRect().height), getComputedStyle(el).borderTopWidth])),
        [['Photo', 40, '0px'], ['Video', 40, '0px'], ['Voice', 40, '0px'], ['Live', 40, '0px']], 'four plain, equal action buttons (no boxes)');
      // Stories: since the Facebook-style Stories change (2026-12-23) a flat white section, no glass.
      assert.equal(await page.$eval('[data-testid=feed-stories]', el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)', 'flat white stories section');
      assert.ok(await waitFor(async () => (await bodyText(page)).includes('Create story') && (await page.$$('[data-testid=feed-stories] img, [data-testid=feed-stories] [role=button], [data-testid=feed-stories] button')).length > 1, 10000), 'stories tray filled');
      const card = await page.$eval('.ec-home-feed > [id^="post-"]', el => ({ radius: parseFloat(getComputedStyle(el).borderTopLeftRadius), shadow: getComputedStyle(el).boxShadow, text: el.innerText }));
      assert.ok(card.radius <= 8, `post cards: 8px corners at most (${card.radius})`);
      assert.doesNotMatch(card.shadow, /inset/, 'no glass highlight on post cards');
      assert.match(card.text, new RegExp(`Grace ${stamp}`));

      // Bottom bar: full width at the very bottom, square, a thin line on top; five tabs, real unread count.
      const nav = await page.$eval('[data-testid=bottom-nav]', el => { const box = el.getBoundingClientRect(); return { left: box.left, right: window.innerWidth - box.right, bottom: Math.round(window.innerHeight - box.bottom), radius: getComputedStyle(el).borderTopLeftRadius, line: getComputedStyle(el).borderTopWidth }; });
      assert.deepEqual(nav, { left: 0, right: 0, bottom: 0, radius: '0px', line: '1px' }, 'flat full-width bar');
      assert.deepEqual((await tabBoxes(page)).map(item => item.label), ['Home', 'Reels', 'Marketplace', 'Messages', 'Menu']);
      assert.ok(await waitFor(async () => (await page.$eval('nav[aria-label="Mobile navigation"]', el => el.innerText)).includes('2'), 15000), 'Messages badge shows the 2 unread');
      assert.equal(await page.$eval('nav[aria-label="Mobile navigation"] button[aria-label^="Messages"]', el => el.getAttribute('aria-label')), 'Messages, 2 unread');
      assert.ok(await settled(page, 0), 'pill on Home');
      assert.deepEqual((await tabBoxes(page)).map(item => item.green), [true, false, false, false, false], 'only Home is green');
      assert.notEqual((await pill(page)).transition, '0s', 'pill animates');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways scroll');
      await page.screenshot({ path: path.join(SHOTS, 'home-glass-iphone.png') });

      // The last post isn't hidden behind the floating bar.
      for (let i = 0, height = 0; i < 10; i++) {
        const now = await page.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight); return document.documentElement.scrollHeight; });
        if (now === height) break;
        height = now;
        await sleep(1200);
      }
      // Measured against where the bar sits when shown (it slides away while scrolling down).
      assert.ok(await page.evaluate(() => { const posts = [...document.querySelectorAll('.ec-home-feed > [id^="post-"]')]; const last = posts[posts.length - 1]; return last.getBoundingClientRect().bottom <= document.querySelector('[data-testid=bottom-nav]').offsetTop + 1; }), 'last post ends above the bar');
      await page.evaluate(() => window.scrollTo(0, 0));

      // The composer still opens the post editor.
      await page.evaluate(() => document.querySelector('[data-testid=feed-composer] button').click());
      assert.ok(await waitFor(async () => Boolean(await page.$('[role=dialog]')), 8000), 'post editor opens');
      await page.keyboard.press('Escape');
      await page.evaluate(() => [...document.querySelectorAll('[role=dialog] button')].find(b => /close|cancel/i.test(b.getAttribute('aria-label') || b.innerText))?.click());
      await waitFor(async () => !(await page.$('[role=dialog]')), 5000);

      // Each tab still opens its page, and the pill follows the real tab.
      assert.ok(await tab(page, 'Reels'));
      assert.ok(await settled(page, 1), 'pill slid to Reels');
      assert.equal(new URL(page.url()).pathname, '/reels');
      assert.equal(await page.$('header[data-home-glass]'), null, 'the same flat header everywhere');
      await page.screenshot({ path: path.join(SHOTS, 'home-glass-reels-iphone.png') });
      assert.ok(await waitFor(() => tab(page, 'Marketplace'), 5000));
      assert.ok(await settled(page, 2), `pill slid to Marketplace: ${JSON.stringify(await pill(page))} ${JSON.stringify(await tabBoxes(page))} ${page.url()}`);
      assert.ok(await waitFor(async () => new URL(page.url()).pathname.startsWith('/marketplace'), 5000));
      assert.ok(await waitFor(() => tab(page, 'Messages'), 5000), 'Messages tab');
      // Messages first offers Echat Chat (existing behaviour): stay in eChat.
      assert.ok(await waitFor(async () => /stay here/i.test(await bodyText(page)), 5000), 'Open-in-Echat-Chat choice');
      await closePrompts(page);
      assert.ok(await settled(page, 3), 'pill slid to Messages');
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Are you there ${stamp}`), 15000), 'Messages opens the chats');
      assert.ok(await waitFor(() => tab(page, 'Menu'), 5000));
      assert.ok(await settled(page, 4), 'pill slid to Menu');
      await page.evaluate(() => document.querySelector('button[aria-label="Close navigation menu"]')?.click());
      assert.ok(await waitFor(() => tab(page, 'Home'), 5000));
      assert.ok(await settled(page, 0), 'pill back on Home');
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Grace ${stamp}`), 10000), 'Home feed back');
      // A page that isn't one of the five tabs: the pill fades out.
      await page.evaluate(() => document.querySelector('header button[aria-label^="Notifications"]').click());
      assert.ok(await waitFor(async () => (await pill(page)).opacity === '0', 5000), 'no pill on Notifications');

      // Reduced motion: the pill jumps instead of sliding.
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
      assert.equal((await pill(page)).transition, '0s');
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), [], 'no page errors (outside requests are blocked on purpose)');
    } finally { await phone.browser.close(); }

    // Tablet and desktop: fits the screen; on desktop the bottom bar is hidden (the top bar has the tabs).
    for (const [name, viewport] of [['tablet', { width: 820, height: 1180, isMobile: true, hasTouch: true }], ['desktop', { width: 1366, height: 900 }], ['small-phone', { width: 320, height: 640, isMobile: true, hasTouch: true }]]) {
      const run = await openBrowser(viewport);
      try {
        const { page, errors } = run;
        await login(page, ama, `Grace ${stamp}`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${name}: no sideways scroll`);
        assert.ok(await page.$('[data-testid=feed-composer]'), `${name}: composer`);
        const navShown = await page.$eval('[data-testid=bottom-nav]', el => getComputedStyle(el).display !== 'none');
        assert.equal(navShown, name === 'small-phone', `${name}: bottom bar ${name === 'small-phone' ? 'shown' : 'hidden'}`);
        if (navShown) {
          // Ama has no unread messages: no badge, never a made-up number.
          assert.equal(await page.$eval('nav[aria-label="Mobile navigation"] button[aria-label^="Messages"]', el => el.getAttribute('aria-label')), 'Messages');
          assert.ok(await page.evaluate(() => [...document.querySelectorAll('[data-testid=composer-actions] .truncate')].every(el => el.scrollWidth <= el.clientWidth + 1)), `action labels not cut off on a small phone: ${await page.$$eval('[data-testid=composer-actions] .truncate', els => els.map(el => `${el.innerText} ${el.scrollWidth}/${el.clientWidth}`).join(', '))}`);
        }
        await page.screenshot({ path: path.join(SHOTS, `home-glass-${name}.png`) });
        assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), [], 'no page errors (outside requests are blocked on purpose)');
      } finally { await run.browser.close(); }
    }
  });
});
