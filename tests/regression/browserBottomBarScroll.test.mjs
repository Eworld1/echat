// Main eChat app: the floating bottom bar hides while scrolling the page down and comes back on scrolling up
// (Facebook / Instagram style), always shows near the top and on every new page, never flickers on slow or
// tiny moves, keeps its look, badge and tabs, isn't moved by scrolling inside a dialog, and the last post
// stays reachable. Real touch scroll gestures on an iPhone-size screen. Nothing leaves this computer.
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
const barHidden = page => page.$eval('[data-testid=bottom-nav]', el => el.hasAttribute('data-hidden'));
const barStyle = page => page.$eval('[data-testid=bottom-nav]', el => { const s = getComputedStyle(el); return { transform: s.transform, opacity: s.opacity, pointer: s.pointerEvents, transition: s.transitionDuration, blur: s.backdropFilter, radius: s.borderTopLeftRadius, bottom: s.bottom }; });
/** A real finger swipe (touch scroll gesture). Negative distance = finger moves up = page scrolls down. */
const swipe = async (cdp, distance, speed) => cdp.send('Input.synthesizeScrollGesture', { x: 195, y: 420, yDistance: distance, speed, gestureSourceType: 'touch', repeatCount: 1 });

describe('eChat bottom bar hides on scroll (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('hides scrolling down, shows scrolling up / at the top / on every page; no flicker; tabs, badge and last post kept', async () => {
    const me = await newAccount('Ola Scroll');
    const ama = await newAccount('Ama Scroll');
    assert.ok((await call(ama, 'POST', '/api/friends/request', { toUserId: me.uid })).status < 300);
    assert.ok((await call(me, 'POST', '/api/friends/accept', { fromUserId: ama.uid })).status < 300);
    const stamp = Date.now().toString(36);
    for (let i = 1; i <= 12; i++) assert.ok((await call(ama, 'POST', '/api/posts', { content: `Scroll post ${i} ${stamp}\n${'A long line of words so every post is tall enough. '.repeat(6)}`, privacy: 'public' })).status < 300);
    await call(ama, 'POST', `/api/dm/${me.uid}`, { text: `Hi ${stamp}` });

    const phone = await openBrowser({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    try {
      const { page, errors } = phone;
      const cdp = await page.createCDPSession();
      await login(page, me, `Scroll post 12 ${stamp}`);
      assert.ok(await waitFor(async () => (await page.$$('.ec-home-feed > [id^="post-"]')).length >= 8, 15000), 'feed loaded');
      const look = await barStyle(page);

      // 1. Top of the page: shown. The page scrolls the window (no inner scroll box).
      assert.equal(await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight * 2), true, 'the page itself scrolls');
      assert.equal(await barHidden(page), false, 'shown at the top');
      assert.ok(await waitFor(async () => (await page.$eval('nav[aria-label="Mobile navigation"] button[aria-label^="Messages"]', el => el.getAttribute('aria-label'))) === 'Messages, 1 unread', 10000), 'badge at the top');

      // 2. Fast swipe down the feed: hides, with a transform (nothing on the page moves).
      const heightBefore = await page.evaluate(() => document.documentElement.scrollHeight);
      await swipe(cdp, -700, 3000);
      assert.ok(await waitFor(() => barHidden(page), 3000), 'fast scroll down hides');
      await sleep(400);
      const hiddenLook = await barStyle(page);
      assert.equal(hiddenLook.opacity, '0');
      assert.equal(hiddenLook.pointer, 'none', 'hidden bar can\'t be tapped by mistake');
      // The flat bar (57px with its top line) slides down by its own height.
      assert.match(hiddenLook.transform, /matrix\(1, 0, 0, 1, 0, (5[5-9]|6[0-9])(\.\d+)?\)/, `slid down 100% (${hiddenLook.transform})`);
      assert.equal(hiddenLook.transition, '0.3s, 0.3s');
      assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), heightBefore, 'no layout jump');

      // 4. Swipe up: shows again; same look as before (glass, rounded, place).
      await swipe(cdp, 300, 1500);
      assert.ok(await waitFor(async () => !(await barHidden(page)), 3000), 'scroll up shows');
      await sleep(400);
      const back = await barStyle(page);
      assert.deepEqual({ ...back, transform: undefined }, { ...look, transform: undefined }, 'look unchanged');
      assert.equal(back.opacity, '1');
      assert.equal(back.pointer, 'auto');
      assert.ok(await page.$eval('nav[aria-label="Mobile navigation"] button[aria-label^="Messages"] span span', el => el.innerText === '1'), 'badge shows with the bar');

      // 3. Slow scroll down, 2 px at a time: hides once, never flickers.
      await page.evaluate(() => { window.__barChanges = 0; new MutationObserver(() => { window.__barChanges++; }).observe(document.querySelector('[data-testid=bottom-nav]'), { attributes: true, attributeFilter: ['data-hidden'] }); });
      for (let i = 0; i < 40; i++) { await page.evaluate(() => window.scrollBy(0, 2)); await sleep(30); }
      assert.equal(await barHidden(page), true, 'slow scroll down hides');
      assert.equal(await page.evaluate(() => window.__barChanges), 1, 'changed exactly once (no flicker)');

      // Tiny jitter (a resting finger, under 8 px each way): no change.
      for (let i = 0; i < 10; i++) { await page.evaluate(i => window.scrollBy(0, i % 2 ? 3 : -3), i); await sleep(30); }
      assert.equal(await page.evaluate(() => window.__barChanges), 1, 'tiny moves ignored');

      // 5. Stop mid-scroll: stays as it is.
      await sleep(1500);
      assert.equal(await barHidden(page), true, 'stays hidden when scrolling stops');

      // 12. Scrolling inside a dialog doesn't move the bar or the page.
      await swipe(cdp, 200, 1500);
      assert.ok(await waitFor(async () => !(await barHidden(page)), 3000));
      const yBefore = await page.evaluate(() => window.scrollY);
      {
        await page.evaluate(() => document.querySelector('[data-testid=feed-composer] button').click());
        assert.ok(await waitFor(async () => Boolean(await page.$('button[aria-label="Close composer"]')), 8000), 'post editor open');
        const changesBefore = await page.evaluate(() => window.__barChanges);
        const pageY = await page.evaluate(() => window.scrollY);
        // Swipes inside the editor (text area, empty space), both ways, fast and slow: the feed behind stays put.
        for (const [y, distance, speed] of [[422, -400, 2000], [600, -600, 3000], [300, 400, 1500], [700, -300, 600]]) {
          await cdp.send('Input.synthesizeScrollGesture', { x: 195, y, yDistance: distance, speed, gestureSourceType: 'touch' });
        }
        await sleep(400);
        assert.equal(await page.evaluate(() => window.scrollY), pageY, 'the feed behind the post editor does not scroll');
        assert.equal(await page.evaluate(() => window.__barChanges), changesBefore, 'scrolling in the post editor leaves the bar alone');
        // Typing still works and the editor's own area can scroll if it is taller than the screen.
        await page.type('textarea', 'Line\n'.repeat(30));
        assert.ok(await page.$eval('textarea', el => el.value.includes('Line')), 'typing works');
        await page.click('button[aria-label="Close composer"]');
        // Closing with text asks to keep or discard the draft (existing behaviour): discard.
        await sleep(300);
        await page.evaluate(() => [...document.querySelectorAll('button')].find(b => /^discard/i.test(b.innerText.trim()))?.click());
        assert.ok(await waitFor(async () => !(await page.$('button[aria-label="Close composer"]')), 5000), 'post editor closed');
        assert.equal(await page.evaluate(() => [document.documentElement.style.overflow, document.body.style.overflow].join('|')), '|', 'page unlocked after closing');
        await page.evaluate(() => window.scrollBy(0, 200));
        assert.ok(await waitFor(async () => (await page.evaluate(() => window.scrollY)) > pageY, 2000), 'the feed scrolls again after closing');
        await page.evaluate(y => window.scrollTo(0, y), pageY);
      }
      assert.ok(yBefore > 0);

      // 6. Back at the top: always shown.
      await page.evaluate(() => window.scrollTo(0, 600));
      await swipe(cdp, -500, 3000);
      assert.ok(await waitFor(() => barHidden(page), 3000));
      await page.evaluate(() => window.scrollTo(0, 20));
      assert.ok(await waitFor(async () => !(await barHidden(page)), 3000), 'shown near the top');

      // 11. Bottom of the feed: the last post can be scrolled above the bar's place.
      // Scroll to the very end (more posts can load on the way), until the page stops growing.
      for (let i = 0, height = 0; i < 10; i++) {
        const now = await page.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight); return document.documentElement.scrollHeight; });
        if (now === height) break;
        height = now;
        await sleep(1200);
      }
      const end = await page.evaluate(() => { const posts = [...document.querySelectorAll('.ec-home-feed > [id^="post-"]')]; const last = posts[posts.length - 1].getBoundingClientRect(); const nav = document.querySelector('[data-testid=bottom-nav]'); return { last: Math.round(last.bottom), barTop: nav.offsetTop, vh: window.innerHeight, y: Math.round(window.scrollY), max: document.documentElement.scrollHeight - window.innerHeight }; });
      assert.ok(end.last <= end.barTop, `last post ends above where the bar sits when shown ${JSON.stringify(end)}`);

      // 10. Route change while hidden: the next page shows the bar. 8. Tabs still work.
      await swipe(cdp, -400, 3000);
      await page.evaluate(() => window.scrollTo(0, 1500));
      await swipe(cdp, -400, 3000);
      assert.ok(await waitFor(() => barHidden(page), 3000), 'hidden before the page change');
      await page.evaluate(() => document.querySelector('header button[aria-label^="Notifications"]').click());
      assert.ok(await waitFor(async () => new URL(page.url()).pathname === '/notifications', 5000));
      assert.ok(await waitFor(async () => !(await barHidden(page)), 3000), 'new page: shown');
      for (const [label, check] of [['Reels', url => url.pathname === '/reels'], ['Marketplace', url => url.pathname.startsWith('/marketplace')], ['Home', url => ['/', '/home', '/feed'].includes(url.pathname)]]) {
        await page.evaluate(name => [...document.querySelectorAll('nav[aria-label="Mobile navigation"] button')].find(b => b.innerText.trim().split('\n').pop() === name)?.click(), label);
        assert.ok(await waitFor(async () => check(new URL(page.url())), 8000), `${label} opens`);
        assert.equal(await barHidden(page), false, `${label}: bar shown`);
      }
      // Messages (it first offers Echat Chat: stay here) and the Menu drawer.
      await page.evaluate(() => [...document.querySelectorAll('nav[aria-label="Mobile navigation"] button')].find(b => b.innerText.trim().split('\n').pop() === 'Messages')?.click());
      assert.ok(await waitFor(async () => /stay here/i.test(await bodyText(page)), 5000));
      await closePrompts(page);
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Hi ${stamp}`), 15000), 'Messages opens');
      assert.equal(await barHidden(page), false);
      await page.evaluate(() => [...document.querySelectorAll('nav[aria-label="Mobile navigation"] button')].find(b => b.innerText.trim().split('\n').pop() === 'Menu')?.click());
      assert.ok(await waitFor(async () => Boolean(await page.$('button[aria-label="Close navigation menu"]')), 5000), 'Menu opens');
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), [], 'no page errors');
    } finally { await phone.browser.close(); }
  });
});
