// Echat Chat > Settings > Privacy > App lock (Stage 4) in real Chrome on a phone:
// - Website (no fingerprint here): create a PIN = App lock on, saved on the account; the honest "no fingerprint or
//   face" note; lock timing Immediately / 1 minute / 15 minutes / 1 hour; the "Echat Locked" screen with the
//   official logo; wrong PIN refused, right PIN opens; a photo / file picker doesn't lock; 1 minute doesn't lock
//   on a short trip away; locked again after a reload; App lock off = never locked; 5 wrong PINs = a wait that a
//   reload doesn't skip.
// - The Echat Android app (a stand-in for its EchatBiometric plugin): "Unlock with fingerprint or face" asks
//   Android first; the lock screen asks Android at once and "Unlock Echat" opens it; a failed / cancelled check
//   leaves it locked and the PIN still works. Nothing is simulated in the app itself: only Android says "verified".
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, stack, waitFor } from '../harness/client.mjs';
import { LIVE_BROWSER_SKIP, PHONE, bodyText, closePrompts, login, openBrowser } from '../harness/liveBrowser.mjs';

const PIN = '2580';
const click = (page, selector) => page.evaluate(sel => { const el = document.querySelector(sel); el?.click(); return Boolean(el); }, selector);
const shown = (page, testId, ms = 10000) => waitFor(async () => Boolean(await page.$(`[data-testid=${testId}]`)), ms);
const typeInto = (page, selector, text) => page.$eval(selector, (el, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); }, text);
const checked = (page, testId) => page.$eval(`[data-testid=${testId}]`, el => el.getAttribute('aria-checked'));
/** Leave Echat (another app, the home screen) and come back after `ms`. */
const leaveAndReturn = (page, ms = 0) => page.evaluate(async wait => {
  const set = value => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
  set('hidden'); document.dispatchEvent(new Event('visibilitychange'));
  await new Promise(resolve => setTimeout(resolve, wait));
  set('visible'); document.dispatchEvent(new Event('visibilitychange'));
}, ms);
const typePin = async (page, digits) => { for (const digit of digits) await click(page, `[data-testid=app-lock] button[aria-label="${digit}"]`); };
const locked = page => page.$('[data-testid=app-lock]');
/** After Android's fingerprint / face prompt closes, Echat ignores leaving for 3 seconds (the prompt itself). */
const afterPrompt = () => new Promise(resolve => setTimeout(resolve, 3300));

async function openAppLock(page) {
  await page.goto(`${stack.webUrl}/chat?from=echat`, { waitUntil: 'domcontentloaded' });
  assert.ok(await waitFor(() => page.$('[data-testid=chat-tab-settings]'), 20000));
  await closePrompts(page);
  await click(page, '[data-testid=chat-tab-settings]');
  await shown(page, 'settings-sections');
  await click(page, '[data-testid=settings-open-privacy]');
  assert.ok(await shown(page, 'privacy-chat-lock'), 'Privacy loaded');
  await click(page, '[data-testid=privacy-chat-lock]');
  assert.ok(await waitFor(() => page.$('[data-testid=app-lock-new-pin], [data-testid=app-lock-current]'), 10000), 'App lock page loaded');
}
async function createPin(page) {
  await typeInto(page, '[data-testid=app-lock-new-pin]', PIN);
  await typeInto(page, '[data-testid=app-lock-new-pin-again]', PIN);
  await click(page, '[data-testid=app-lock-save-pin]');
  assert.ok(await shown(page, 'app-lock-enabled'), 'PIN saved');
  assert.equal(await checked(page, 'app-lock-enabled'), 'true', 'App lock on');
}
const chooseAfter = async (page, seconds) => {
  await typeInto(page, '[data-testid=app-lock-current]', PIN);
  await click(page, `[data-testid=app-lock-after] [data-choice="${seconds}"]`);
  assert.ok(await waitFor(async () => (await page.$eval(`[data-testid=app-lock-after] [data-choice="${seconds}"]`, el => el.getAttribute('aria-checked'))) === 'true', 8000), `lock after ${seconds}s saved`);
};

describe('Echat Chat App lock (real browser)', { skip: LIVE_BROWSER_SKIP }, () => {
  it('website: PIN lock, timings, Echat Locked screen, wrong / right PIN, pickers, reload, off, wrong-PIN wait', async () => {
    const me = await newAccount('Lock Owner');
    const side = await openBrowser(PHONE);
    const { page } = side;
    try {
      await login(page, me, side.logs);
      await openAppLock(page);
      await createPin(page);
      const security = (await call(me, 'GET', '/api/security')).json.appLock;
      assert.equal(security.enabled, true, 'saved on the account');
      assert.ok(/^[0-9a-f]{64}$/.test(security.pinHash) && !JSON.stringify(security).includes(PIN), 'only a hash of the PIN is saved');
      // Only what the device really has: the browser's own fingerprint / face (e.g. Touch ID) or the honest note.
      const deviceHasIt = await page.evaluate(async () => Boolean(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false)));
      if (deviceHasIt) assert.ok(await shown(page, 'app-lock-biometric'), 'this device has its own fingerprint / face: the switch');
      else {
        assert.match(await bodyText(page), /no fingerprint or face unlock that Echat can use here/, 'honest: no fake fingerprint');
        assert.equal(await page.$('[data-testid=app-lock-biometric]'), null);
      }
      const options = await page.$$eval('[data-testid=app-lock-after] [role=radio]', items => items.map(item => item.innerText.trim()));
      assert.deepEqual(options, ['Immediately', 'After 1 minute', 'After 15 minutes', 'After 1 hour']);

      // Immediately: leaving Echat locks it; the Echat Locked screen.
      await chooseAfter(page, 0);
      assert.equal((await call(me, 'GET', '/api/security')).json.appLock.autoLockSeconds, 0);
      await leaveAndReturn(page);
      assert.ok(await waitFor(() => locked(page), 5000), 'locked at once');
      const screen = await page.$eval('[data-testid=app-lock]', el => ({ text: el.innerText, variant: el.dataset.variant, logo: el.querySelector('img')?.getAttribute('src') }));
      assert.equal(screen.variant, 'chat'); assert.match(screen.text, /Echat Locked/); assert.match(screen.text, /Unlock Echat to continue/);
      assert.equal(screen.logo, '/chat/logo-256.png', 'the official Echat Chat logo');
      await typePin(page, '1111');
      assert.ok(await waitFor(async () => /Wrong PIN/.test(await page.$eval('[data-testid=app-lock]', el => el.innerText)), 5000), 'wrong PIN refused');
      assert.ok(await locked(page), 'still locked');
      await typePin(page, PIN);
      assert.ok(await waitFor(async () => !(await locked(page)), 8000), 'the right PIN opens Echat');

      // A photo / file picker that Echat opens doesn't lock it.
      await page.evaluate(() => { const input = document.createElement('input'); input.type = 'file'; input.id = 'lock-test-picker'; input.style.display = 'none'; input.addEventListener('click', event => event.preventDefault()); document.body.appendChild(input); input.click(); });
      await leaveAndReturn(page, 200);
      await new Promise(resolve => setTimeout(resolve, 400));
      assert.equal(await locked(page), null, 'back from the picker: not locked');

      // After 1 minute: a short trip away doesn't lock.
      await chooseAfter(page, 60);
      await leaveAndReturn(page, 300);
      await new Promise(resolve => setTimeout(resolve, 400));
      assert.equal(await locked(page), null, '1 minute: not locked after a few seconds');

      // A reload (Echat opened again) asks to unlock.
      await page.reload({ waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => locked(page), 20000), 'locked when Echat opens');
      await typePin(page, PIN);
      assert.ok(await waitFor(async () => !(await locked(page)), 8000));

      // App lock off: never locked (the PIN stays for Locked chats).
      await openAppLock(page);
      await typeInto(page, '[data-testid=app-lock-current]', PIN);
      await click(page, '[data-testid=app-lock-enabled]');
      assert.ok(await waitFor(async () => (await checked(page, 'app-lock-enabled')) === 'false', 8000), 'App lock off');
      assert.equal((await call(me, 'GET', '/api/security')).json.appLock.enabled, false);
      await page.reload({ waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => page.$('[data-testid=chat-tab-settings]'), 20000));
      assert.equal(await locked(page), null, 'off: not locked when Echat opens');

      // On again; 5 wrong PINs = a 30-second wait that a reload doesn't skip.
      await openAppLock(page);
      await typeInto(page, '[data-testid=app-lock-current]', PIN);
      await click(page, '[data-testid=app-lock-enabled]');
      assert.ok(await waitFor(async () => (await checked(page, 'app-lock-enabled')) === 'true', 8000));
      await page.reload({ waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => locked(page), 20000));
      for (let i = 0; i < 5; i += 1) { await typePin(page, '9999'); await new Promise(resolve => setTimeout(resolve, 700)); }
      assert.ok(await waitFor(async () => /Too many wrong PINs/.test(await page.$eval('[data-testid=app-lock]', el => el.innerText)), 5000), 'too many tries');
      await page.reload({ waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => locked(page), 20000));
      await typePin(page, PIN);
      assert.ok(await waitFor(async () => /Too many tries\. Wait/.test(await page.$eval('[data-testid=app-lock]', el => el.innerText)), 5000), 'the wait survives a reload');
      assert.ok(await locked(page), 'still locked during the wait');
      assert.deepEqual(side.errors, [], 'no page errors');
    } finally { await side.browser.close().catch(() => {}); }
  });

  it('Android app: unlock with fingerprint or face through Android; a failed check stays locked, the PIN still works', async () => {
    const me = await newAccount('Lock Android');
    const side = await openBrowser(PHONE);
    const { page } = side;
    await page.evaluateOnNewDocument(() => {
      const log = entry => { const all = JSON.parse(sessionStorage.getItem('bio-log') || '[]'); all.push(entry); sessionStorage.setItem('bio-log', JSON.stringify(all)); };
      window.Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        PluginHeaders: [{ name: 'EchatBiometric' }],
        nativeCallback: () => '1',
        async nativePromise(plugin, method) {
          if (plugin !== 'EchatBiometric') throw new Error(`${plugin} is not in this app`);
          log(method);
          if (method === 'isAvailable') return { available: true, fingerprint: true, face: true };
          if (method === 'verify') return { verified: (sessionStorage.getItem('bio-result') || 'yes') === 'yes' };
          return {};
        }
      };
    });
    const bioLog = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('bio-log') || '[]'));
    try {
      await login(page, me, side.logs);
      await openAppLock(page);
      await createPin(page);
      assert.ok(await shown(page, 'app-lock-biometric'), 'the fingerprint / face switch (Android has it)');
      assert.match(await page.$eval('[data-testid=settings-app-lock]', el => el.innerText), /Unlock with fingerprint or face/);
      await typeInto(page, '[data-testid=app-lock-current]', PIN);
      await click(page, '[data-testid=app-lock-biometric]');
      assert.ok(await waitFor(async () => (await checked(page, 'app-lock-biometric')) === 'true', 8000), 'turned on');
      assert.ok((await bioLog()).includes('verify'), 'Android checked the finger / face before turning it on');
      assert.equal((await call(me, 'GET', '/api/security')).json.appLock.fingerprint, true);
      await chooseAfter(page, 0);
      await afterPrompt();

      // Locked: Android is asked at once and says yes -> open.
      const before = (await bioLog()).filter(item => item === 'verify').length;
      await leaveAndReturn(page);
      assert.ok(await waitFor(async () => !(await locked(page)) && (await bioLog()).filter(item => item === 'verify').length > before, 8000), 'unlocked by Android\'s check');

      // Android says no (cancelled / not recognised): still locked; "Unlock Echat" asks again; the PIN works.
      await page.evaluate(() => sessionStorage.setItem('bio-result', 'no'));
      await afterPrompt();
      await leaveAndReturn(page);
      assert.ok(await waitFor(() => locked(page), 5000));
      await new Promise(resolve => setTimeout(resolve, 600));
      assert.ok(await locked(page), 'a failed check stays locked');
      assert.ok(await page.$('[data-testid=app-lock-unlock]'), 'Unlock Echat button');
      assert.match(await page.$eval('[data-testid=app-lock]', el => el.innerText), /Use fingerprint or face, or your PIN/);
      await page.evaluate(() => sessionStorage.setItem('bio-result', 'yes'));
      await click(page, '[data-testid=app-lock-unlock]');
      assert.ok(await waitFor(async () => !(await locked(page)), 8000), 'Unlock Echat -> Android -> open');
      await page.evaluate(() => sessionStorage.setItem('bio-result', 'no'));
      await afterPrompt();
      await leaveAndReturn(page);
      assert.ok(await waitFor(() => locked(page), 5000));
      await typePin(page, PIN);
      assert.ok(await waitFor(async () => !(await locked(page)), 8000), 'the PIN still opens Echat');
      assert.deepEqual(side.errors, [], 'no page errors');
    } finally { await side.browser.close().catch(() => {}); }
  });
});
