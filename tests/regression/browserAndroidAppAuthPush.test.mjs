// The Echat Android app (Capacitor) in real Chrome, with a stand-in for its native plugins (window.Capacitor, the
// bridge the app puts in the page): PushNotifications (FCM) and FirebaseAuthentication (Google account picker).
// - Notifications: Android permission asked, the app's FCM token saved as platform "android", a refreshed token
//   replaces the old one, no web push is set up inside the app, a tapped notification opens its chat (also one
//   that started the app), logging out removes the token and stops the app's FCM registration.
// - Google sign-in: the native picker (not the web popup); cancel = nothing happens; if Android's account sheet is
//   unavailable the classic picker is used; a new Google account goes through the normal "Almost done" step; signing
//   in again later opens the SAME Echat account (no duplicate). Email/password login works in the app.
// - Phone Back (MainActivity asks window.echatNativeBack): closes what's on top, then Messages -> Home, and only
//   on Home answers "exit" (the app closes). Status bar icons follow the theme (dark icons on the light theme).
// - Website (no app bridge): Google still uses the web popup; the native plugins are never touched; no Back hook.
// The real FCM delivery and the real Google picker can only be checked on a phone.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, sleep, stack, waitFor } from '../harness/client.mjs';
import { LIVE_BROWSER_SKIP, PHONE, bodyText, closePrompts, login, openBrowser } from '../harness/liveBrowser.mjs';

/** Stand-in for the Android app's bridge + plugins. Everything it is asked is logged in sessionStorage (survives reloads). */
async function pretendAndroidApp(page) {
  await page.evaluateOnNewDocument(() => {
    const log = entry => { const all = JSON.parse(sessionStorage.getItem('native-log') || '[]'); all.push(entry); sessionStorage.setItem('native-log', JSON.stringify(all)); };
    const listeners = {};
    let nextId = 1;
    const fire = (plugin, eventName, data) => (listeners[`${plugin}:${eventName}`] || []).forEach(callback => callback(data));
    window.__fire = fire;
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      PluginHeaders: [{ name: 'EchatPrivacy' }, { name: 'PushNotifications' }, { name: 'FirebaseAuthentication' }, { name: 'EchatSystemBars' }],
      nativeCallback(plugin, method, options, callback) {
        if (method !== 'addListener') return String(nextId++);
        const key = `${plugin}:${options.eventName}`;
        (listeners[key] ||= []).push(callback);
        // A notification tapped while the app was closed: Android hands it over when Echat starts listening.
        const coldTap = sessionStorage.getItem('cold-tap');
        if (key === 'PushNotifications:pushNotificationActionPerformed' && coldTap) {
          sessionStorage.removeItem('cold-tap');
          setTimeout(() => callback({ actionId: 'tap', notification: { data: { url: coldTap } } }), 0);
        }
        return String(nextId++);
      },
      async nativePromise(plugin, method, options = {}) {
        log(`${plugin}.${method}${options.useCredentialManager !== undefined ? `(${options.useCredentialManager})` : ''}`);
        if (plugin === 'EchatPrivacy') return { secure: Boolean(options.secure) };
        if (plugin === 'EchatSystemBars') { log(`EchatSystemBars.dark=${Boolean(options.dark)}`); return {}; }
        if (plugin === 'PushNotifications') {
          if (method === 'checkPermissions') return { receive: sessionStorage.getItem('push-perm') || 'prompt' };
          if (method === 'requestPermissions') { sessionStorage.setItem('push-perm', 'granted'); return { receive: 'granted' }; }
          if (method === 'register') { setTimeout(() => fire('PushNotifications', 'registration', { value: sessionStorage.getItem('fcm-token') || 'fcm-native-token-aaaaaaaaaaaaaaaa' }), 50); return undefined; }
          return {};
        }
        if (plugin === 'FirebaseAuthentication') {
          if (method !== 'signInWithGoogle') return {};
          const mode = sessionStorage.getItem('google-mode') || 'ok';
          if (mode === 'cancel') throw new Error('The user canceled the sign-in flow.');
          if (mode === 'sheet-fails' && options.useCredentialManager) throw new Error('No credentials available');
          return { user: null, credential: { providerId: 'google.com', idToken: sessionStorage.getItem('google-id-token') }, additionalUserInfo: null };
        }
        throw new Error(`${plugin} is not in this app`);
      }
    };
    // The server's push routes, answered here (the test server has no FCM): record what the app saves / removes.
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = String(input?.url || input);
      const route = url.match(/\/api\/push\/token(\/remove)?$/);
      if (route) {
        const saves = JSON.parse(sessionStorage.getItem('push-saves') || '[]');
        saves.push({ remove: Boolean(route[1]), ...JSON.parse(init?.body || '{}') });
        sessionStorage.setItem('push-saves', JSON.stringify(saves));
        return Promise.resolve(new Response('{"success":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      return realFetch(input, init);
    };
  });
}
const nativeLog = page => page.evaluate(() => JSON.parse(sessionStorage.getItem('native-log') || '[]'));
const pushSaves = page => page.evaluate(() => JSON.parse(sessionStorage.getItem('push-saves') || '[]'));
const clickButton = (page, pattern) => page.evaluate(source => { const el = [...document.querySelectorAll('button,a,[role=menuitem]')].find(item => new RegExp(source, 'i').test((item.innerText || item.getAttribute('aria-label') || '').trim()) && item.offsetParent); el?.click(); return Boolean(el); }, pattern.source);
const fakeGoogleToken = (sub, email, name) => JSON.stringify({ sub, email, email_verified: true, name });

async function openLogin(page) {
  await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  if (!(await page.$('#echat-login-email'))) await clickButton(page, /^log ?in$/);
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
}

describe('Echat Android app: native notifications and native Google sign-in (website unchanged)', { skip: LIVE_BROWSER_SKIP }, () => {
  it('notifications: permission, android token saved and refreshed, no web push, taps open the chat (also from closed), logout removes it', async () => {
    const kofi = await newAccount('Kofi Push');
    const ama = await newAccount('Ama Push');
    await call(ama, 'POST', `/api/dm/${kofi.uid}`, { text: 'Hello from Ama' });
    const side = await openBrowser(PHONE);
    await pretendAndroidApp(side.page);
    try {
      await login(side.page, kofi, side.logs); // email + password login inside the app
      await side.page.goto(`${stack.webUrl}/settings`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => side.page.evaluate(() => { const tab = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Preferences' && b.offsetParent); tab?.click(); return Boolean(tab); }), 20000), 'Preferences tab');
      assert.ok(await waitFor(() => side.page.$('[aria-label="Push notifications"]'), 20000), 'notifications switch');
      assert.ok(await waitFor(() => side.page.$eval('[aria-label="Push notifications"]', el => !el.disabled), 10000), 'switch usable in the app (not "unsupported")');
      await side.page.click('[aria-label="Push notifications"]');
      assert.ok(await waitFor(async () => (await side.page.$eval('[aria-label="Push notifications"]', el => el.getAttribute('aria-checked'))) === 'true', 15000), 'switch on');
      const log = await nativeLog(side.page);
      assert.ok(log.includes('PushNotifications.requestPermissions'), 'asked Android for permission (Android 13+)');
      assert.ok(log.includes('PushNotifications.register'), 'registered with FCM');
      assert.ok(log.includes('PushNotifications.createChannel'), 'Echat notification channel made');
      assert.deepEqual((await pushSaves(side.page)).filter(item => !item.remove), [{ remove: false, token: 'fcm-native-token-aaaaaaaaaaaaaaaa', platform: 'android' }], 'the app\'s FCM token saved as android, once');
      // No web push inside the app (no duplicates): no web push subscription, and only the android token was saved.
      assert.equal(await side.page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration('/firebase-cloud-messaging-push-scope'); return Boolean(reg && await reg.pushManager?.getSubscription()); }), false, 'no web push subscription inside the app');
      assert.ok((await pushSaves(side.page)).every(item => item.platform === 'android' || item.remove), 'no web token saved');

      // FCM hands out a new token: the server gets the new one and forgets the old one.
      await side.page.evaluate(() => window.__fire('PushNotifications', 'registration', { value: 'fcm-native-token-bbbbbbbbbbbbbbbb' }));
      assert.ok(await waitFor(async () => (await pushSaves(side.page)).some(item => item.remove && item.token === 'fcm-native-token-aaaaaaaaaaaaaaaa'), 5000), 'old token removed');
      assert.ok((await pushSaves(side.page)).some(item => !item.remove && item.token === 'fcm-native-token-bbbbbbbbbbbbbbbb' && item.platform === 'android'), 'new token saved');

      // Tapping a notification while Echat is open: the chat opens.
      await side.page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => /what's on your mind/i.test(await bodyText(side.page)), 25000), 'home');
      await side.page.evaluate(url => window.__fire('PushNotifications', 'pushNotificationActionPerformed', { actionId: 'tap', notification: { data: { url } } }), `/messages?chat=${ama.uid}`);
      assert.ok(await waitFor(async () => /Hello from Ama/.test(await bodyText(side.page)), 20000), `tap opens the chat with Ama\n${(await bodyText(side.page)).slice(0, 300)}`);

      // Tapped while the app was closed: Echat starts, then opens the chat.
      await side.page.evaluate(url => sessionStorage.setItem('cold-tap', url), `/messages?chat=${ama.uid}`);
      await side.page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => /Hello from Ama/.test(await bodyText(side.page)), 25000), 'a tap that started the app opens the chat');
      // App started again: the token is refreshed quietly (no question asked again).
      const asks = (await nativeLog(side.page)).filter(item => item === 'PushNotifications.requestPermissions').length;
      assert.equal(asks, 1, 'permission asked only once');

      // Logging out: the token is removed and the app stops its FCM registration + forgets the Google account.
      await side.page.setViewport({ width: 1280, height: 800 }); // the account menu (with Log Out) is in the top bar
      await side.page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => /what's on your mind/i.test(await bodyText(side.page)), 25000), 'home');
      await closePrompts(side.page);
      assert.ok(await waitFor(() => side.page.evaluate(() => { const b = document.querySelector('[aria-label="Account menu"]'); b?.click(); return Boolean(b); }), 10000), 'account menu');
      assert.ok(await waitFor(() => clickButton(side.page, /^log ?out$/), 10000), 'Log Out');
      assert.ok(await waitFor(async () => (await nativeLog(side.page)).includes('PushNotifications.unregister'), 15000), 'FCM registration stopped');
      assert.ok((await pushSaves(side.page)).some(item => item.remove && item.token === 'fcm-native-token-bbbbbbbbbbbbbbbb'), 'token removed from the server');
      assert.ok(await waitFor(async () => (await nativeLog(side.page)).includes('FirebaseAuthentication.signOut'), 15000), `Google account forgotten in the app\n${JSON.stringify((await nativeLog(side.page)).slice(-12))}`);
      assert.deepEqual(side.errors, [], 'no page errors');
    } finally { await side.browser.close().catch(() => {}); }
  });

  it('Google sign-in in the app: native picker, cancel, fallback picker, new account step, then the SAME account next time', async () => {
    const stamp = Date.now().toString(36);
    const googleToken = fakeGoogleToken(`google-${stamp}`, `ama.google.${stamp}@gmail.com`, 'Ama Google');
    const first = await openBrowser(PHONE);
    await pretendAndroidApp(first.page);
    let accountId = '';
    try {
      await openLogin(first.page);
      // Cancelled: nothing happens, no error.
      await first.page.evaluate(() => { sessionStorage.setItem('google-mode', 'cancel'); window.open = () => { sessionStorage.setItem('web-popup', '1'); return null; }; });
      assert.ok(await clickButton(first.page, /continue with google/), 'Google button');
      await sleep(1500);
      assert.ok((await nativeLog(first.page)).includes('FirebaseAuthentication.signInWithGoogle(true)'), 'native account picker used');
      assert.equal(await first.page.evaluate(() => sessionStorage.getItem('web-popup')), null, 'no web popup in the app');
      assert.equal(await first.page.$('[role=alert]'), null, 'cancel shows no error');
      // Android's account sheet unavailable: the classic picker; a new Google account -> the normal "Almost done" step.
      await first.page.evaluate(token => { sessionStorage.setItem('google-mode', 'sheet-fails'); sessionStorage.setItem('google-id-token', token); }, googleToken);
      assert.ok(await clickButton(first.page, /continue with google/));
      assert.ok(await waitFor(async () => /Almost done/.test(await bodyText(first.page)), 20000), `new Google account: finish sign-up\n${(await bodyText(first.page)).slice(0, 300)}`);
      assert.ok((await nativeLog(first.page)).includes('FirebaseAuthentication.signInWithGoogle(false)'), 'fell back to the classic picker');
      assert.match(await bodyText(first.page), new RegExp(`ama.google.${stamp}@gmail.com`), 'the chosen Google account');
      await first.page.$eval('input[aria-label="Date of birth"]', el => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '1995-05-05'); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
      await first.page.click('form input[type=checkbox]');
      await first.page.evaluate(() => [...document.querySelectorAll('form button[type=submit]')].find(b => b.offsetParent)?.click());
      assert.ok(await waitFor(async () => /what's on your mind/i.test(await bodyText(first.page)), 30000), `account made, home shown\n${(await bodyText(first.page)).slice(0, 300)}`);
      accountId = await first.page.evaluate(() => localStorage.getItem('echat_user_id'));
      assert.ok(accountId, 'signed in');
      assert.deepEqual(first.errors, [], 'no page errors');
    } finally { await first.browser.close().catch(() => {}); }

    // Another phone / a reinstall: the same Google account opens the same Echat account (no "Almost done", no duplicate).
    const second = await openBrowser(PHONE);
    await pretendAndroidApp(second.page);
    try {
      await openLogin(second.page);
      await second.page.evaluate(token => sessionStorage.setItem('google-id-token', token), googleToken);
      assert.ok(await clickButton(second.page, /continue with google/));
      assert.ok(await waitFor(async () => /what's on your mind/i.test(await bodyText(second.page)), 30000), `straight to home\n${(await bodyText(second.page)).slice(0, 300)}`);
      assert.equal(await second.page.evaluate(() => localStorage.getItem('echat_user_id')), accountId, 'the same Echat account');
      assert.deepEqual(second.errors, [], 'no page errors');
    } finally { await second.browser.close().catch(() => {}); }
  });

  it('phone Back in the app: chat -> Messages -> Home, and only Home closes the app; status bar icons follow the theme', async () => {
    const kofi = await newAccount('Kofi Back');
    const ama = await newAccount('Ama Back');
    await call(ama, 'POST', `/api/dm/${kofi.uid}`, { text: 'Hello for Back' });
    const side = await openBrowser(PHONE);
    await pretendAndroidApp(side.page);
    try {
      await login(side.page, kofi, side.logs);
      assert.ok(await waitFor(async () => (await nativeLog(side.page)).includes('EchatSystemBars.dark=false'), 15000), 'light theme: dark status bar icons');
      await side.page.goto(`${stack.webUrl}/messages?chat=${ama.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => /Hello for Back/.test(await bodyText(side.page)), 25000), 'chat open');
      assert.ok(await waitFor(() => side.page.evaluate(() => typeof window.echatNativeBack === 'function'), 10000), 'Back hook ready in the app');
      await closePrompts(side.page);
      const answers = [];
      for (let press = 0; press < 4; press += 1) {
        const answer = await side.page.evaluate(() => window.echatNativeBack());
        answers.push(answer);
        await sleep(1200);
        if (answer === 'exit') break;
      }
      assert.equal(answers.at(-1), 'exit', `Back eventually closes the app\n${answers.join(',')}`);
      assert.ok(answers.length >= 2 && answers.slice(0, -1).every(answer => answer === 'handled'), `Messages first goes back inside the app\n${answers.join(',')}`);
      assert.ok(/what's on your mind/i.test(await bodyText(side.page)), 'Home is on show when the app closes');
      assert.equal(await side.page.evaluate(() => window.echatNativeBack()), 'exit', 'on Home, Back closes the app');
      // Dark theme: white status bar icons.
      await side.page.evaluate(() => localStorage.setItem('echat_color_theme', 'dark'));
      await side.page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await nativeLog(side.page)).includes('EchatSystemBars.dark=true'), 15000), 'dark theme: white status bar icons');
      assert.deepEqual(side.errors, [], 'no page errors');
    } finally { await side.browser.close().catch(() => {}); }
  });

  it('website (no app): Google keeps the web popup; native plugins never used', async () => {
    const side = await openBrowser(PHONE);
    try {
      await openLogin(side.page);
      // The website's own Google sign-in (Firebase popup) starts by loading Google's script; outside addresses are
      // blocked in tests, so the popup itself can't open here, but the web flow starting is visible.
      const googleRequests = [];
      side.page.on('request', request => { if (/apis\.google\.com|accounts\.google\.com|\/__\/auth\/|\/emulator\/auth\//.test(request.url())) googleRequests.push(request.url()); });
      await side.page.evaluate(() => { window.__popups = []; window.open = url => { window.__popups.push(String(url)); return null; }; });
      assert.ok(await clickButton(side.page, /continue with google/), 'Google button');
      assert.ok(await waitFor(async () => googleRequests.length > 0 || (await side.page.evaluate(() => window.__popups.length)) > 0, 15000), `the website's own Google sign-in started\n${side.logs.slice(-6).join('\n')}`);
      assert.equal(await side.page.evaluate(() => typeof window.Capacitor), 'undefined', 'no app bridge on the website');
      assert.equal(await side.page.evaluate(() => typeof window.echatNativeBack), 'undefined', 'no app Back hook on the website');
    } finally { await side.browser.close().catch(() => {}); }
  });
});
