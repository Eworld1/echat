// Screen capture privacy (real Chrome).
// 1. In a browser / PWA nothing pretends to block phone screenshots: the Screenshot Block card says what it really
//    does, "Block screenshots in chats" explains it works in the Echat Android/iPhone app only, is OFF by default
//    and is saved on the account.
// 2. Inside the Echat Android app (Capacitor; stood in for here by window.Capacitor, the app's own bridge object)
//    the website asks for FLAG_SECURE: someone else's full-screen profile picture, a view-once photo, and chats when
//    the setting is on. Checked every frame: protected content is never drawn while the window is not yet secure,
//    and protection is switched off again when the screen closes. My own profile picture and chats with the
//    setting off are never protected.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { call, newAccount, sleep, stack, waitFor } from '../harness/client.mjs';
import { LIVE_BROWSER_SKIP, PHONE, SHOTS, bodyText, login, openBrowser } from '../harness/liveBrowser.mjs';

const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** Stand-in for the Android app: the bridge object Capacitor puts in the page + a per-frame leak check. */
async function pretendAndroidApp(page) {
  await page.evaluateOnNewDocument(() => {
    window.__secure = false;
    window.__calls = [];
    window.__leaks = [];
    window.__watchChats = sessionStorage.getItem('watch-chats') === '1'; // from the very first frame of a page load
    // A slow network: the account's security settings don't arrive (sessionStorage hold-security).
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => (sessionStorage.getItem('hold-security') === '1' && /\/api\/security(\?|$)/.test(String(input?.url || input)) && !(init?.method && init.method !== 'GET') ? new Promise(() => {}) : realFetch(input, init));
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      nativePromise: async (plugin, method, options) => {
        window.__calls.push({ plugin, method, secure: options?.secure });
        await new Promise(resolve => setTimeout(resolve, 40)); // the app switches the window flag on its UI thread
        if (options?.secure && sessionStorage.getItem('fail-secure') === '1') throw new Error('FLAG_SECURE refused (test)');
        window.__secure = Boolean(options?.secure);
        return { secure: window.__secure };
      }
    };
    const shown = el => Boolean(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[style*="visibility: hidden"]'));
    const watch = () => {
      if (!window.__secure) {
        const avatar = document.querySelector('[role=dialog][aria-label$="profile picture"] img');
        if (avatar && window.__watchAvatar && shown(avatar)) window.__leaks.push('profile picture drawn before the window was secure');
        if (shown(document.querySelector('[data-testid=view-once-open] img'))) window.__leaks.push('view-once photo drawn before the window was secure');
        if (window.__watchChats && shown(document.querySelector('section.ec-human'))) window.__leaks.push('chats drawn before the window was secure');
      }
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
  });
}
const calls = page => page.evaluate(() => window.__calls.map(item => item.secure));
const leaks = page => page.evaluate(() => window.__leaks.slice());
const secureNow = page => page.evaluate(() => window.__secure);
const openAvatar = (page, target) => page.evaluate(detail => window.dispatchEvent(new CustomEvent('echat:view-avatar', { detail })), target);
const closeDialog = page => page.evaluate(() => [...document.querySelectorAll('[role=dialog] button[aria-label="Close"]')].pop()?.click());

describe('Screen capture privacy: honest web wording, Android app FLAG_SECURE requests', { skip: LIVE_BROWSER_SKIP }, () => {
  it('browser: honest Screenshot Block text; "Block screenshots in chats" off by default, explained, saved on the account', async () => {
    const ama = await newAccount('Ama Privacy');
    const side = await openBrowser(PHONE);
    try {
      await login(side.page, ama, side.logs);
      assert.equal((await call(ama, 'GET', '/api/security')).json.advanced.chatScreenshotBlock, false, 'off by default');
      await side.page.goto(`${stack.webUrl}/settings`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => side.page.evaluate(() => { const tab = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Security' && b.offsetParent); tab?.click(); return Boolean(tab); }), 20000), 'Security tab');
      assert.ok(await waitFor(() => side.page.$('[data-testid=row-advanced]'), 20000), `Security & Privacy opened\n${side.page.url()}\n${(await bodyText(side.page)).slice(0, 500)}`);
      await side.page.click('[data-testid=row-advanced]');
      assert.ok(await waitFor(() => side.page.$('[data-testid=adv-chat-screenshot]'), 10000), 'Advanced Security opened');
      const text = await bodyText(side.page);
      assert.match(text, /Screenshot blocking works in the Echat Android\/iPhone app only\. Browser and PWA versions provide limited privacy protection\./, 'Screenshot Block explains its limits');
      assert.match(text, /Block screenshots in chats/);
      assert.equal(await side.page.$eval('[data-testid=adv-chat-screenshot-web]', el => el.innerText), 'Screenshot blocking works in the Echat Android/iPhone app only.');
      assert.equal(await side.page.$eval('[aria-label="Block screenshots in chats"]', el => el.getAttribute('aria-checked')), 'false', 'switch shows off');
      await side.page.click('[aria-label="Block screenshots in chats"]');
      assert.ok(await waitFor(async () => (await side.page.$eval('[aria-label="Block screenshots in chats"]', el => el.getAttribute('aria-checked'))) === 'true', 10000), 'switch turns on');
      assert.equal((await call(ama, 'GET', '/api/security')).json.advanced.chatScreenshotBlock, true, 'saved on the account');
      assert.equal(await side.page.evaluate(() => typeof window.Capacitor), 'undefined', 'no app bridge in a browser');
      await side.page.screenshot({ path: path.join(SHOTS, 'privacy-advanced-web.png') });
      // A new login session (another browser, nothing saved on it) gets the setting from the account.
      const second = await openBrowser(PHONE);
      try {
        await login(second.page, ama, second.logs);
        assert.ok(await waitFor(() => second.page.evaluate(() => JSON.parse(localStorage.getItem(`echat_advanced_${localStorage.getItem('echat_user_id')}`) || '{}').chatScreenshotBlock === true), 15000), 'a new login session gets the setting');
      } finally { await second.browser.close().catch(() => {}); }
      assert.equal((await call(ama, 'PATCH', '/api/security/advanced', { setting: 'chatScreenshotBlock', value: false })).status, 200, 'turned off again');
      assert.equal((await call(ama, 'GET', '/api/security')).json.advanced.chatScreenshotBlock, false);
      assert.deepEqual(side.errors, [], 'no page errors');
    } finally { await side.browser.close().catch(() => {}); }
  });

  it('Android app: secure before protected content shows, off after; own photo and chats with the setting off stay normal', async () => {
    const kofi = await newAccount('Kofi Viewer');
    const ama = await newAccount('Ama Sender');
    const side = await openBrowser(PHONE);
    await pretendAndroidApp(side.page);
    try {
      await login(side.page, kofi, side.logs);
      await side.page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => /what's on your mind/i.test(await bodyText(side.page)), 25000), 'home shown');
      assert.ok(await waitFor(() => side.page.evaluate(() => window.__calls.length > 0), 15000), 'the page tells the app where it stands at start');
      assert.deepEqual(await calls(side.page), [false], 'starts unprotected (ordinary screens can be screenshotted)');

      // Someone else's full-screen profile picture.
      await side.page.evaluate(() => { window.__watchAvatar = true; });
      await openAvatar(side.page, { userId: ama.uid, name: 'Ama Sender', avatar: PHOTO });
      assert.ok(await waitFor(() => side.page.$('[role=dialog][aria-label$="profile picture"]'), 10000), `profile picture open\n${(await bodyText(side.page)).slice(0, 300)}`);
      assert.ok(await waitFor(() => secureNow(side.page), 5000), 'secure while someone else\'s profile picture is open');
      assert.ok(await waitFor(() => side.page.$eval('[role=dialog][aria-label$="profile picture"] img', el => getComputedStyle(el).visibility !== 'hidden'), 5000), 'picture shown once secure');
      await closeDialog(side.page);
      assert.ok(await waitFor(async () => !(await secureNow(side.page)), 5000), 'unprotected again after closing');
      await side.page.evaluate(() => { window.__watchAvatar = false; });
      assert.deepEqual(await leaks(side.page), [], 'profile picture never drawn before the window was secure');
      // My own profile picture: never protected.
      const before = (await calls(side.page)).length;
      await openAvatar(side.page, { userId: kofi.uid, name: 'Kofi Viewer', avatar: PHOTO });
      assert.ok(await waitFor(() => side.page.$('[role=dialog][aria-label$="profile picture"]'), 10000));
      await sleep(400);
      assert.equal((await calls(side.page)).length, before, 'my own picture does not ask for protection');
      await closeDialog(side.page);

      // Chats with the setting OFF: no protection.
      await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: 'Hello Ama' });
      await side.page.goto(`${stack.webUrl}/messages`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => side.page.$('section.ec-human'), 20000), 'chats open');
      await sleep(800);
      assert.equal(await secureNow(side.page), false, 'setting off: chats are not protected');

      // A view-once photo from Ama.
      assert.equal((await call(ama, 'PATCH', '/api/security/advanced', { setting: 'viewOnce', value: true })).status, 200);
      assert.equal((await call(ama, 'POST', `/api/dm/${kofi.uid}`, { text: `[IMAGE]${PHOTO}` })).status < 300, true, 'view-once photo sent');
      await side.page.goto(`${stack.webUrl}/messages?chat=${ama.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => side.page.$('[data-testid=view-once]:not([disabled])'), 20000), `view-once bubble\n${(await bodyText(side.page)).slice(0, 300)}`);
      await side.page.click('[data-testid=view-once]:not([disabled])');
      assert.ok(await waitFor(() => side.page.$('[data-testid=view-once-open] img'), 10000), 'view-once photo shown');
      assert.equal(await secureNow(side.page), true, 'secure while the view-once photo is open');
      await side.page.click('[data-testid=view-once-open] button[aria-label="Close"]');
      assert.ok(await waitFor(async () => !(await secureNow(side.page)), 5000), 'unprotected after closing it');
      assert.deepEqual(await leaks(side.page), [], 'view-once photo never drawn before the window was secure');

      // Chats with the setting ON: the whole chats screen is secure while open, off on leaving.
      assert.equal((await call(kofi, 'PATCH', '/api/security/advanced', { setting: 'chatScreenshotBlock', value: true })).status, 200);
      assert.ok(await waitFor(() => side.page.evaluate(() => JSON.parse(localStorage.getItem(`echat_advanced_${localStorage.getItem('echat_user_id')}`) || '{}').chatScreenshotBlock === true), 15000), 'the setting reached this phone');
      await side.page.evaluate(() => sessionStorage.setItem('watch-chats', '1'));
      await side.page.goto(`${stack.webUrl}/messages`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => side.page.$('section.ec-human'), 20000), 'chats open');
      assert.ok(await waitFor(() => secureNow(side.page), 5000), 'setting on: chats are secure');
      assert.ok(await waitFor(() => side.page.$eval('section.ec-human', el => getComputedStyle(el).visibility !== 'hidden'), 5000), 'chats shown once secure');
      assert.deepEqual(await leaks(side.page), [], 'chats never drawn before the window was secure');
      await side.page.evaluate(() => { sessionStorage.removeItem('watch-chats'); window.__watchChats = false; });
      // Leaving chats (in-app, no reload): protection goes off.
      await side.page.evaluate(() => [...document.querySelectorAll('a,button')].find(el => /^(home|back)$/i.test((el.getAttribute('aria-label') || el.innerText || '').trim()) && el.offsetParent)?.click());
      assert.ok(await waitFor(async () => !(await side.page.$('section.ec-human')), 10000), 'left chats');
      assert.ok(await waitFor(async () => !(await secureNow(side.page)), 8000), 'unprotected after leaving chats');

      assert.deepEqual(await leaks(side.page), [], 'protected content never drawn before the window was secure');
      assert.deepEqual(side.errors, [], 'no page errors');
    } finally { await side.browser.close().catch(() => {}); }
  });

  it('Android app fails closed: if protection can\'t be switched on, nothing private is shown (and a view-once photo is not used up); unknown chat setting = protected', async () => {
    const kofi = await newAccount('Kofi Closed');
    const ama = await newAccount('Ama Closed');
    const side = await openBrowser(PHONE);
    await pretendAndroidApp(side.page);
    try {
      await login(side.page, kofi, side.logs);
      // The chat setting not known on this phone yet (new install): chats protected until it is.
      await side.page.evaluate(() => { localStorage.removeItem(`echat_advanced_${localStorage.getItem('echat_user_id')}`); sessionStorage.setItem('watch-chats', '1'); });
      await side.page.evaluate(() => sessionStorage.setItem('hold-security', '1'));
      await side.page.goto(`${stack.webUrl}/messages`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => side.page.$('section.ec-human'), 20000), 'chats open');
      assert.ok(await waitFor(() => secureNow(side.page), 5000), 'setting unknown: chats protected');
      assert.deepEqual(await leaks(side.page), [], 'chats never drawn before the window was secure');
      await side.page.evaluate(() => { sessionStorage.removeItem('watch-chats'); sessionStorage.removeItem('hold-security'); });

      // The app refuses FLAG_SECURE from now on.
      await side.page.evaluate(() => sessionStorage.setItem('fail-secure', '1'));
      await call(ama, 'PATCH', '/api/security/advanced', { setting: 'viewOnce', value: true });
      await call(ama, 'POST', `/api/dm/${kofi.uid}`, { text: `[IMAGE]${PHOTO}` });
      await side.page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => /what's on your mind/i.test(await bodyText(side.page)), 25000), 'home shown');
      await side.page.evaluate(() => { window.__watchAvatar = true; });
      await openAvatar(side.page, { userId: ama.uid, name: 'Ama Closed', avatar: PHOTO });
      assert.ok(await waitFor(() => side.page.$('[role=dialog][aria-label$="profile picture"] [role=alert]'), 10000), 'profile picture: says protection could not be turned on');
      assert.equal(await side.page.$eval('[role=dialog][aria-label$="profile picture"] img', el => getComputedStyle(el).visibility), 'hidden', 'picture stays hidden');
      assert.deepEqual(await leaks(side.page), [], 'picture never drawn');
      await closeDialog(side.page);
      await side.page.evaluate(() => { window.__watchAvatar = false; });

      assert.equal((await call(kofi, 'PATCH', '/api/security/advanced', { setting: 'chatScreenshotBlock', value: true })).status, 200);
      await side.page.goto(`${stack.webUrl}/messages?chat=${ama.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => side.page.$('[data-testid=chat-protection-failed]'), 20000), 'chats: says protection could not be turned on');
      assert.equal(await side.page.$eval('section.ec-human', el => getComputedStyle(el).visibility), 'hidden', 'chats stay hidden');
      const unopened = async () => { const data = (await call(kofi, 'GET', `/api/dm/${ama.uid}`)).json; return (Array.isArray(data) ? data : data.messages).filter(m => m.viewOnce === 'photo' && !m.viewedAt).length; };
      assert.equal(await unopened(), 1, 'the view-once photo is still unopened');
      // Turn the setting off so chats show, then try the view-once photo: refused, and NOT used up.
      assert.equal((await call(kofi, 'PATCH', '/api/security/advanced', { setting: 'chatScreenshotBlock', value: false })).status, 200);
      assert.ok(await waitFor(() => side.page.evaluate(() => JSON.parse(localStorage.getItem(`echat_advanced_${localStorage.getItem('echat_user_id')}`) || '{}').chatScreenshotBlock === false), 15000), 'setting off reached this phone');
      await side.page.goto(`${stack.webUrl}/messages?chat=${ama.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => side.page.$('[data-testid=view-once]:not([disabled])'), 20000), 'view-once bubble');
      await side.page.click('[data-testid=view-once]:not([disabled])');
      assert.ok(await waitFor(async () => /Screenshot protection could not be turned on, so it was not opened/.test(await bodyText(side.page)), 10000), 'view-once: refused with a clear message');
      assert.equal(await side.page.$('[data-testid=view-once-open]'), null, 'not shown');
      assert.equal(await unopened(), 1, 'still unopened on the server (can be opened later)');
      assert.equal(await secureNow(side.page), false, 'nothing left switched on');
      assert.deepEqual(side.errors, [], 'no page errors');
    } finally { await side.browser.close().catch(() => {}); }
  });
});
