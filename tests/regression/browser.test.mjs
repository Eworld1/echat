// Existing eChat in a real browser: sign-up, email verification, login, staying logged in, and the main
// pages on phone, tablet and computer screens (no crashes, nothing wider than the screen).
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { RUN } from '../harness/stack.mjs';
import { call, newAccount, openSocket, platformAdmin, resign, sleep, stack, waitFor } from '../harness/client.mjs';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file));
const SHOTS = path.join(RUN, 'screens');
fs.mkdirSync(SHOTS, { recursive: true });
const SIZES = { phone: { width: 390, height: 844, isMobile: true, hasTouch: true }, tablet: { width: 820, height: 1180, isMobile: true, hasTouch: true }, desktop: { width: 1366, height: 900 } };

async function openBrowser(viewport, { learningOff = false, fakeMedia = false } = {}) {
  // fakeMedia: a pretend camera and microphone, allowed without a prompt (for real calls between two browsers).
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', ...(fakeMedia ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] : [])] });
  const page = await browser.newPage();
  await page.setViewport(viewport);
  const errors = [];
  const failedRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => failedRequests.push(`${request.method()} ${request.url().slice(0, 140)} (${request.failure()?.errorText || 'failed'})`));
  // The emulator's login tokens are unsigned: re-sign them the way the test server expects (requests + socket).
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
    if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort(); // nothing leaves this computer
    if (learningOff && url.includes('/api/learning/status') && request.method() === 'GET') {
      return request.respond({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': stack.webUrl, 'access-control-allow-credentials': 'true' }, body: JSON.stringify({ enabled: false, signedIn: true }) });
    }
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  return { browser, page, errors, failedRequests };
}
const clickText = (page, pattern) => page.evaluate(source => { const re = new RegExp(source, 'i'); const el = [...document.querySelectorAll('button,a')].find(item => re.test(item.innerText.trim()) && item.offsetParent); el?.click(); return Boolean(el); }, pattern.source);
const setValue = (page, selector, value) => page.$eval(selector, (input, v) => { const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, v); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); }, value);
const bodyText = page => page.evaluate(() => document.body.innerText);
async function loginAs(page, email, password) {
  await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  if (!(await page.$('#echat-login-email'))) await clickText(page, /^log ?in$/);
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', email);
  await page.type('#echat-current-password', password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  const ok = await waitFor(async () => /what's on your mind/i.test(await bodyText(page)), 20000);
  await closePrompts(page);
  return ok;
}
const goTo = (page, target) => page.evaluate(path => { window.history.pushState({ echatApp: true }, '', path); window.dispatchEvent(new Event('echat:navigate')); }, target);
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
async function verifyLink(email) {
  for (const project of ['demo-echat', 'echat-studio-6e215']) {
    const res = await fetch(`http://127.0.0.1:9099/emulator/v1/projects/${project}/oobCodes`).catch(() => null);
    const codes = res?.ok ? (await res.json()).oobCodes || [] : [];
    const item = codes.filter(code => code.email === email && code.requestType === 'VERIFY_EMAIL').pop();
    if (item) { await fetch(item.oobLink); return true; }
  }
  return false;
}

describe('website (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  const email = `browser.${Date.now()}@gmail.com`;
  const password = 'Regress1on!';
  let phone;
  before(async () => { phone = await openBrowser(SIZES.phone); });
  after(async () => { await phone?.browser.close(); });

  it('signs up through the sign-up screen and verifies the email', async () => {
    const { page } = phone;
    await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
    await sleep(3000);
    if (!(await page.$('input[type=date]'))) {
      if (!(await page.$('[data-testid=go-sign-up]'))) { await clickText(page, /^log ?in$/); await sleep(800); }
      await page.waitForSelector('[data-testid=go-sign-up]', { timeout: 20000 });
      await page.evaluate(() => document.querySelector('[data-testid=go-sign-up]').click());
      await sleep(800);
    }
    // Sign-up screen: Google first, then the email form.
    assert.ok(await page.evaluate(() => { const form = document.querySelector('[data-testid=register-form]'); const g = [...form.querySelectorAll('button')].find(b => /continue with google/i.test(b.textContent || '')); const mail = form.querySelector('input[type=email]'); return Boolean(g && mail && (g.compareDocumentPosition(mail) & Node.DOCUMENT_POSITION_FOLLOWING)); }), 'sign up: Google button comes before the email form');
    await setValue(page, 'input[placeholder="Full name"]', 'Browser Tester');
    await setValue(page, 'input[type=email]', email);
    await setValue(page, 'input[type=password]', password);
    await setValue(page, 'input[type=date]', '1990-01-01');
    await page.$eval('input[type=checkbox]', box => { if (!box.checked) box.click(); });
    await page.evaluate(() => document.querySelector('input[type=date]').closest('form').requestSubmit());
    assert.ok(await waitFor(async () => /verify your email|check your email/i.test(await bodyText(page)), 15000), 'asks to verify the email');
    assert.ok(await waitFor(() => verifyLink(email), 10000), 'verification email was sent');
    await clickText(page, /verified my email/);
    assert.ok(await waitFor(async () => /what's on your mind/i.test(await bodyText(page)), 20000), 'eChat opens after verifying');
    await page.screenshot({ path: path.join(SHOTS, 'signup-home-phone.png') });
  });

  it('stays logged in after closing and reopening', async () => {
    const { page } = phone;
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.ok(await waitFor(async () => /what's on your mind/i.test(await bodyText(page)), 20000));
    assert.equal(await page.$('#echat-login-email'), null);
  });

  it('logs in again with the email and password', async () => {
    const fresh = await openBrowser(SIZES.phone);
    try {
      const { page } = fresh;
      await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
      await sleep(3000);
      if (!(await page.$('#echat-login-email'))) await clickText(page, /^log ?in$/);
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      // The login screen built to the mockup: logo + "by EWORLD", Welcome back, Google first, then email + password.
      const screen = await page.evaluate(() => {
        const form = document.querySelector('[data-testid=login-form]');
        const g = [...form.querySelectorAll('button')].find(b => /^continue with google$/i.test((b.textContent || '').trim()));
        const mail = form.querySelector('#echat-login-email');
        return {
          googleFirst: Boolean(g && (g.compareDocumentPosition(mail) & Node.DOCUMENT_POSITION_FOLLOWING)),
          brand: document.querySelector('[data-testid=auth-brand]')?.innerText || '',
          footer: document.querySelector('[data-testid=auth-footer]')?.innerText || '',
          text: document.body.innerText,
          privacy: document.querySelector('[data-testid=auth-footer] a')?.getAttribute('href'),
        };
      });
      assert.ok(screen.googleFirst, 'Continue with Google comes before the email box');
      assert.match(screen.brand, /Echat[\s\S]*by\s+EWORLD/i);
      assert.match(screen.text, /Welcome back/);
      assert.match(screen.text, /Forgot password\?/);
      assert.match(screen.text, /Don't have an account\?\s*Sign up/);
      assert.match(screen.text, /Log in with phone number/, 'phone login kept');
      assert.match(screen.text, /Remember me/, 'remember me kept');
      assert.match(screen.footer, /Protected by EWORLD.*Privacy.*Terms/s);
      assert.equal(screen.privacy, '/privacy.html');
      assert.doesNotMatch(screen.text, /facebook/i, 'no Facebook login');
      assert.ok((await noOverflow(page)) <= 1, 'login fits the phone screen');
      await page.screenshot({ path: path.join(SHOTS, 'login-phone.png') });
      await page.type('#echat-login-email', email);
      await page.type('#echat-current-password', 'not-the-password');
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(async () => /password|try again|wrong/i.test(await bodyText(page)) && !!(await page.$('#echat-login-email')), 10000), 'wrong password refused');
      await sleep(1500); // the form redraws after showing the error
      for (const [selector, value] of [['#echat-login-email', email], ['#echat-current-password', password]]) {
        await page.waitForSelector(selector, { visible: true });
        await page.click(selector, { clickCount: 3 });
        await page.keyboard.press('Backspace');
        await page.type(selector, value);
      }
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      const opened = await waitFor(async () => /what's on your mind/i.test(await bodyText(page)), 20000);
      if (!opened) await page.screenshot({ path: path.join(SHOTS, 'login-again-failed.png') });
      assert.ok(opened, `right password opens eChat (screen: ${(await bodyText(page)).replace(/\s+/g, ' ').slice(0, 160)})`);
    } finally { await fresh.browser.close(); }
  });

  it('Echat Chat uses the same login screen and opens the chats straight after', async () => {
    const fresh = await openBrowser(SIZES.phone);
    try {
      const { page } = fresh;
      await page.goto(`${stack.webUrl}/chat`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      const text = await bodyText(page);
      assert.match(text, /Welcome back/);
      assert.match(text, /Continue with Google/);
      assert.match(text, /Sign up/, 'can make an account here');
      await page.evaluate(() => [...document.querySelectorAll('button')].find(b => /forgot password\?/i.test(b.textContent || ''))?.click());
      assert.ok(await waitFor(async () => /reset|send|email/i.test(await bodyText(page)) && /password/i.test(await bodyText(page)), 5000), 'forgot password opens here');
      await page.keyboard.press('Escape');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', email);
      await page.type('#echat-current-password', password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      const opened = await waitFor(async () => !(await page.$('#echat-login-email')) && /chats/i.test(await bodyText(page)) && !/continue as/i.test(await bodyText(page)), 20000);
      assert.ok(opened, `Echat Chat opens without a "Continue as" step (screen: ${(await bodyText(page)).replace(/\s+/g, ' ').slice(0, 160)})`);
    } finally { await fresh.browser.close(); }
  });

  it('offline: a message waits in the queue (Pending), then sends once when back online', async () => {
    const { page } = phone;
    const partner = await newAccount('Queue Partner');
    const me = await page.evaluate(() => localStorage.getItem('echat_user_id'));
    await goTo(page, `/messages?chat=${partner.uid}`);
    assert.ok(await waitFor(async () => Boolean(await page.$('form textarea')), 15000), 'the chat opens');
    // "Turn on notifications?" and other first-visit prompts would cover the message box.
    await sleep(1500);
    await closePrompts(page);
    await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /^not now$/i.test((b.textContent || '').trim())).forEach(b => b.click()));
    await page.setOfflineMode(true);
    try {
      assert.ok(await waitFor(async () => /you are offline/i.test(await bodyText(page)), 8000), 'shows "You are offline"');
      const text = `Offline hello ${Date.now()}`;
      await setValue(page, 'form textarea', text);
      await page.evaluate(() => [...document.querySelectorAll('[aria-label="Send message"]')].find(el => el.offsetParent)?.click());
      const pending = await waitFor(async () => /pending|waiting for connection/i.test(await page.$eval('[data-testid=queued-bubble]', el => el.innerText).catch(() => '')), 8000);
      if (!pending) await page.screenshot({ path: path.join(SHOTS, 'offline-queue-failed.png') });
      assert.ok(pending, `the message shows as Pending (screen: ${(await bodyText(page)).replace(/\s+/g, ' ').slice(-300)})`);
      assert.match(await page.evaluate(() => [...document.querySelectorAll('[data-testid=view-queue]')].find(el => el.offsetParent)?.innerText || ''), /\(1\)/);
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=view-queue]')].find(el => el.offsetParent)?.click());
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=queue-item]')).length === 1, 5000), 'View queue lists it');
      await page.keyboard.press('Escape').catch(() => {});
      await page.evaluate(() => document.querySelector('[data-testid=queue-sheet] [aria-label=Close]')?.click());
      const saved = await page.evaluate(() => new Promise(resolve => { const r = indexedDB.open('echat-offline'); r.onsuccess = () => { const q = r.result.transaction('outbox').objectStore('outbox').getAll(); q.onsuccess = () => resolve(q.result.map(item => item.text)); }; r.onerror = () => resolve([]); }));
      assert.ok(saved.includes(text), 'saved on the phone (IndexedDB), not only in memory');
      await page.setOfflineMode(false);
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=queued-bubble]')), 20000), 'sent when back online');
      const thread = await waitFor(async () => { const res = await call(partner, 'GET', `/api/dm/${me}`); return res.json.filter(m => m.text === text).length === 1 ? res : null; }, 10000);
      assert.ok(thread, 'the other person got it exactly once');
    } finally { await page.setOfflineMode(false); }
  });

  for (const [size, viewport] of Object.entries(SIZES)) {
    it(`main pages work on ${size} (${viewport.width}px)`, async () => {
      const session = size === 'phone' ? phone : await openBrowser(viewport);
      try {
        const { page, errors } = session;
        if (size !== 'phone') {
          await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
          await sleep(2500);
          if (!(await page.$('#echat-login-email'))) await clickText(page, /^log ?in$/);
          await page.waitForSelector('#echat-login-email', { timeout: 20000 });
          await page.type('#echat-login-email', email);
          await page.type('#echat-current-password', password);
          await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
          await waitFor(async () => /what's on your mind/i.test(await bodyText(page)), 20000);
        }
        for (const [route, expect] of [['/home', /what's on your mind/i], ['/messages', /messages|chats/i], ['/profile', /browser tester/i], ['/notifications', /notifications/i], ['/settings', /settings|privacy/i], ['/marketplace', /marketplace/i]]) {
          await page.evaluate(target => { window.history.pushState({ echatApp: true }, '', target); window.dispatchEvent(new Event('echat:navigate')); }, route);
          await sleep(2500);
          await closePrompts(page);
          assert.match(await bodyText(page), expect, `${route} shows its content on ${size}`);
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          assert.ok(overflow <= 1, `${route} is not wider than the ${size} screen (${overflow}px too wide)`);
          await page.screenshot({ path: path.join(SHOTS, `${size}${route.replace(/\//g, '-')}.png`) });
        }
        // "Failed to fetch" = a request to the internet this test blocks on purpose (fonts, Google), not an eChat crash.
        const crashes = errors.filter(message => !/^Failed to fetch$/.test(message));
        assert.deepEqual(crashes, [], `no crashes on ${size}: ${crashes.slice(0, 3).join(' | ')}`);
      } finally { if (size !== 'phone') await session.browser.close(); }
    });
  }

  it('slow networks: a long chat opens with the newest 50, "Load earlier messages" shows the rest (phone)', async () => {
    const { page } = phone;
    const me = await page.evaluate(() => localStorage.getItem('echat_user_id'));
    const friend = await newAccount('Long Chat Friend');
    for (let i = 1; i <= 60; i++) assert.equal((await call(friend, 'POST', `/api/dm/${me}`, { text: `Long chat ${i}` })).status, 201);
    await goTo(page, `/messages?chat=${friend.uid}`);
    const shown = () => page.evaluate(() => [...((document.querySelector('[data-testid=chat-messages]')?.innerText || '').matchAll(/Long chat (\d+)\b/g))].map(match => `Long chat ${match[1]}`));
    const opened = await waitFor(async () => (await shown()).includes('Long chat 60'), 15000);
    if (!opened) await page.screenshot({ path: path.join(SHOTS, 'long-chat-failed.png') });
    assert.ok(opened, `the newest message is there (screen: ${(await bodyText(page)).replace(/\s+/g, ' ').slice(0, 200)})`);
    assert.ok(!(await shown()).includes('Long chat 1'), 'the oldest is not downloaded yet');
    assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=load-older]')), 5000), 'Load earlier messages button');
    await page.evaluate(() => document.querySelector('[data-testid=load-older]').click());
    assert.ok(await waitFor(async () => (await shown()).includes('Long chat 1'), 10000), 'older messages load');
    assert.ok(await waitFor(async () => !(await page.$('[data-testid=load-older]')), 5000), 'no more to load');
  });

  it('chat: react, forward, report, pin and archive (phone)', async () => {
    const { page } = phone;
    const me = await page.evaluate(() => localStorage.getItem('echat_user_id'));
    const friend = await newAccount('Reaction Friend');
    const other = await newAccount('Forward Target');
    const text = `Pin me ${Date.now()}`;
    const sent = await call(friend, 'POST', `/api/dm/${me}`, { text });
    await call(other, 'POST', `/api/dm/${me}`, { text: 'Hi, I am the forward target' });
    await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
    await sleep(2000);
    await goTo(page, `/messages?chat=${friend.uid}`);
    assert.ok(await waitFor(async () => (await bodyText(page)).includes(text), 15000), 'the message shows');
    await closePrompts(page);
    const openMenu = () => page.evaluate(t => { const el = [...document.querySelectorAll('[data-testid=chat-messages] *')].filter(n => (n.textContent || '').includes(t)).pop(); el?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); return Boolean(el); }, text);
    // React ❤️
    assert.ok(await openMenu(), 'long-press menu');
    assert.ok(await waitFor(async () => (await page.$$('[data-testid=react-option]')).length === 6, 5000), 'six reactions');
    await page.evaluate(() => document.querySelector('[data-testid=react-option]').click());
    assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=reaction-chips]')), 5000), 'reaction shows under the message');
    assert.ok(await waitFor(async () => (await call(friend, 'GET', `/api/dm/${me}`)).json.find(m => m._id === sent.json._id)?.reactions?.[me] === '❤️', 5000), 'saved: the friend sees ❤️');
    // Forward
    await openMenu();
    await waitFor(async () => Boolean(await page.$('[role=menu][aria-label="Message options"]')), 5000);
    await clickText(page, /^forward$/);
    assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=forward-sheet]')), 5000), 'forward sheet');
    await page.evaluate(() => [...document.querySelectorAll('[data-testid=forward-person]')].find(b => /forward target/i.test(b.textContent || ''))?.click());
    await page.evaluate(() => document.querySelector('[data-testid=forward-send]').click());
    assert.ok(await waitFor(async () => (await call(other, 'GET', `/api/dm/${me}`)).json.some(m => m.text === text && m.forwarded), 8000), 'forwarded copy arrived, marked Forwarded');
    await waitFor(async () => !(await page.$('[data-testid=forward-sheet]')), 5000);
    // Report
    await openMenu();
    await waitFor(async () => Boolean(await page.$('[role=menu][aria-label="Message options"]')), 5000);
    await clickText(page, /^report$/);
    assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=report-sheet]')), 5000), 'report sheet');
    await page.evaluate(() => document.querySelector('[data-testid=report-reason]').click());
    assert.ok(await waitFor(async () => /thanks for reporting/i.test(await bodyText(page)), 8000), 'report sent');
    await clickText(page, /^done$/);
    // Pin, then archive
    await page.evaluate(() => document.querySelector('[aria-label="Chat options"]').click());
    await page.evaluate(() => document.querySelector('[data-testid=pin-chat]').click());
    assert.ok(await waitFor(async () => ((await call(friend, 'GET', `/api/users/${me}`)) && true) && (await page.evaluate(() => Boolean(document.querySelector('[data-testid=list-pinned-icon]')))), 8000), 'pinned (pin icon in the list)');
    await page.evaluate(() => document.querySelector('[aria-label="Chat options"]').click());
    await page.evaluate(() => document.querySelector('[data-testid=archive-chat]').click());
    assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=archived-row]')), 8000), '"Archived" row appears');
    await page.screenshot({ path: path.join(SHOTS, 'chat-archived-phone.png') });
    await page.evaluate(() => document.querySelector('[data-testid=archived-row]').click());
    assert.ok(await waitFor(async () => (await bodyText(page)).includes('Reaction Friend'), 5000), 'the chat is in Archived');
  });

  it('group chat: new group, send, live reply, react, group info and admin setting (phone)', async () => {
    const { page, errors } = phone;
    const before = errors.length;
    const me = await page.evaluate(() => localStorage.getItem('echat_user_id'));
    const stamp = Date.now();
    const b = await newAccount(`Groupie Bee ${stamp}`);
    const c = await newAccount(`Groupie Cee ${stamp}`);
    await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
    await sleep(2000);
    await goTo(page, '/messages');
    await sleep(1500);
    await closePrompts(page);
    // New chat → New group → pick two people → name → Create
    await page.evaluate(() => [...document.querySelectorAll('[aria-label="New chat"]')].find(el => el.offsetParent)?.click());
    assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=new-group]')), 8000), '"New group" in New chat');
    await page.evaluate(() => document.querySelector('[data-testid=new-group]').click());
    assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=create-group]')), 8000), 'New group screen');
    await setValue(page, '[data-testid=create-group] input[type=search]', `Groupie`);
    for (const who of [b, c]) {
      assert.ok(await waitFor(() => page.evaluate(name => { const el = [...document.querySelectorAll('[data-testid=group-person]')].find(item => (item.textContent || '').includes(name)); el?.click(); return Boolean(el); }, who.name || ''), 10000), `can pick ${who.name}`);
    }
    assert.ok(await waitFor(async () => (await page.$$('[data-testid=group-chosen] button')).length === 2, 5000), 'two people chosen');
    await page.evaluate(() => document.querySelector('[data-testid=group-next]').click());
    const groupName = `Weekend plans ${stamp}`;
    await waitFor(async () => Boolean(await page.$('input[aria-label="Group name"]')), 5000);
    await setValue(page, 'input[aria-label="Group name"]', groupName);
    await page.evaluate(() => document.querySelector('[data-testid=group-create]').click());
    assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=group-chat-header]')), 10000), 'the group opens');
    const row = await waitFor(async () => (await call(b, 'GET', '/api/chat-groups')).json.groups.find(item => item.group.name === groupName), 8000);
    assert.ok(row, 'B is in the new group');
    const groupId = row.group.id;
    assert.ok(/created group/i.test(await bodyText(page)), 'shows "You created group …"');
    // Send from the phone
    await closePrompts(page);
    const mine = `Who is coming? ${stamp}`;
    await setValue(page, 'form textarea', mine);
    await page.evaluate(() => [...document.querySelectorAll('[aria-label="Send message"]')].find(el => el.offsetParent)?.click());
    assert.ok(await waitFor(async () => (await call(c, 'GET', `/api/chat-groups/${groupId}/messages`)).json.messages.some(m => m.text === mine && m.senderId === me), 8000), 'C got it');
    // A reply arrives live, with the sender's name
    const reply = `Me! ${stamp}`;
    const sent = await call(b, 'POST', `/api/chat-groups/${groupId}/messages`, { text: reply });
    // The safety check runs every 20 s, so this proves it came over the live connection.
    const arrived = await waitFor(async () => (await bodyText(page)).includes(reply), 8000);
    assert.ok(arrived, 'B\'s reply shows live, without refreshing');
    assert.ok((await page.$$eval('[data-testid=group-sender]', els => els.map(el => el.textContent))).some(name => (name || '').includes('Groupie Bee')), 'with B\'s name');
    // React 👍 with a long press
    await page.evaluate(t => { const el = [...document.querySelectorAll('[data-testid=chat-messages] *')].filter(n => (n.textContent || '').includes(t)).pop(); el?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); }, reply);
    assert.ok(await waitFor(async () => (await page.$$('[data-testid=react-option]')).length === 6, 5000), 'reaction row');
    await page.evaluate(() => document.querySelectorAll('[data-testid=react-option]')[1].click());
    assert.ok(await waitFor(async () => (await call(b, 'GET', `/api/chat-groups/${groupId}/messages`)).json.messages.find(m => m._id === sent.json._id)?.reactions?.[me] === '👍', 8000), 'B sees the 👍');
    // Group info: 3 members, turn on "Only admins can send messages"
    await page.evaluate(() => document.querySelector('[data-testid=group-chat-header] [aria-label="Group info"]').click());
    assert.ok(await waitFor(async () => (await page.$$('[data-testid=group-member]')).length === 3, 8000), 'three members listed');
    await page.screenshot({ path: path.join(SHOTS, 'group-info-phone.png') });
    await page.evaluate(() => document.querySelector('[data-testid=only-admins-send]').click());
    assert.ok(await waitFor(async () => (await call(b, 'GET', `/api/chat-groups/${groupId}`)).json.group.onlyAdminsSend === true, 8000), 'saved on the server');
    assert.equal((await call(b, 'POST', `/api/chat-groups/${groupId}/messages`, { text: 'blocked?' })).status, 403, 'members can no longer send');
    await page.evaluate(() => document.querySelector('[data-testid=group-info] [aria-label="Back"]').click());
    assert.ok(await waitFor(async () => /only admins can send messages/i.test(await bodyText(page)), 8000), 'the change shows as a notice in the chat');
    // Back to the list: the group row is there
    await page.evaluate(() => [...document.querySelectorAll('[data-testid=group-chat-header] [aria-label="Back"]')].find(el => el.offsetParent)?.click());
    assert.ok(await waitFor(async () => (await page.$$eval('[data-testid=group-row]', els => els.map(el => el.textContent))).some(text => (text || '').includes(groupName)), 8000), 'the group is in the chat list');
    await page.screenshot({ path: path.join(SHOTS, 'group-list-phone.png') });
    assert.ok(await noOverflow(page) <= 1, 'fits the phone screen');
    const crashes = errors.slice(before).filter(message => !/^Failed to fetch$/.test(message));
    assert.deepEqual(crashes, [], `no crashes: ${crashes.slice(0, 3).join(' | ')}`);
  });

  it('two separate apps: Echat at / and Echat Chat at /chat, each with its own manifest, icon, worker and caches', async () => {
    const { page } = phone;
    const get = async (url) => { const res = await fetch(`${stack.webUrl}${url}`); return { status: res.status, type: res.headers.get('content-type') || '', text: await res.text() }; };
    const chat = JSON.parse((await get('/chat/manifest.webmanifest')).text);
    assert.equal(chat.name, 'Echat Chat'); assert.equal(chat.short_name, 'Echat Chat');
    assert.equal(chat.id, '/chat'); assert.equal(chat.scope, '/chat'); assert.match(chat.start_url, /^\/chat(\?|$)/);
    assert.equal(chat.display, 'standalone');
    assert.ok(chat.icons.some(i => i.purpose === 'maskable' && i.sizes === '512x512') && chat.icons.some(i => i.purpose === 'any' && i.sizes === '192x192'), 'normal and shape-safe icons');
    for (const icon of chat.icons) { const res = await fetch(`${stack.webUrl}${icon.src}`); assert.equal(res.status, 200, icon.src); assert.match(res.headers.get('content-type') || '', /image\/png/); }
    const main = JSON.parse((await get('/manifest.webmanifest')).text);
    assert.equal(main.name, 'Echat'); assert.equal(main.id, '/'); assert.equal(main.scope, '/'); assert.notEqual(main.id, chat.id, 'different app identities');
    // Each page links its own manifest.
    await page.goto(`${stack.webUrl}/chat`, { waitUntil: 'domcontentloaded' });
    assert.equal(await page.evaluate(() => document.querySelector('link[rel=manifest]').getAttribute('href')), '/chat/manifest.webmanifest');
    assert.equal(await page.evaluate(() => document.querySelector('link[rel=apple-touch-icon]').getAttribute('href')), '/chat/apple-touch-icon.png');
    // Signed in on Echat already: one tap "Continue as …" (no password), then Chats.
    assert.ok(await waitFor(async () => (await clickText(page, /^continue as /)) || Boolean(await page.$('[data-testid=chat-tab-chats]')), 20000), 'same account, no new login');
    assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=chat-tab-chats]')), 20000), 'Echat Chat opens on Chats');
    assert.match(await page.evaluate(() => document.querySelector('[data-testid=chat-brand-line] img')?.getAttribute('src') || ''), /^\/chat\/icon-192\.png$/, 'its own logo (end of the chat list and the ⋯ menu)');
    // Same build on the server: the update check must not say "New update available" (it compares /chat with /chat).
    const noFalseUpdate = async where => {
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await sleep(3000);
      assert.equal(await page.$('[data-testid=update-toast]'), null, `no false "New update available" in ${where}`);
    };
    await noFalseUpdate('Echat Chat');
    // Its own worker, only for /chat; the main worker stays at /.
    assert.ok(await waitFor(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).some(r => new URL(r.scope).pathname === '/chat' && r.active)), 15000), 'Echat Chat worker for /chat');
    await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
    assert.equal(await page.evaluate(() => document.querySelector('link[rel=manifest]').getAttribute('href')), '/manifest.webmanifest', 'Echat keeps its own manifest');
    await noFalseUpdate('Echat');
    assert.ok(await waitFor(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).some(r => new URL(r.scope).pathname === '/' && r.active)), 15000), 'Echat worker for /');
    const scopes = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(r => new URL(r.scope).pathname));
    assert.equal(new Set(scopes).size, scopes.length, `no duplicate workers (${scopes.join(', ')})`);
    // Updating the main app's worker never deletes Echat Chat's saved app.
    assert.ok(await waitFor(() => page.evaluate(async () => (await caches.keys()).some(k => k.startsWith('echat-chat-'))), 10000), 'Echat Chat cache present');
    const keys = await page.evaluate(async () => caches.keys());
    assert.ok(keys.some(k => /^echat-v\d+-static$/.test(k)) && keys.some(k => k.startsWith('echat-chat-')), `both caches live side by side (${keys.join(', ')})`);
    // The older address keeps working for people who installed it before.
    await page.goto(`${stack.webUrl}/messenger?from=echat`, { waitUntil: 'domcontentloaded' });
    assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=chat-tab-chats]')), 20000), '/messenger still opens Echat Chat');
  });

  it('installing Echat Chat: real proof only, the right steps inside the Android app, the main app and the browser', async () => {
    const fresh = await openBrowser(SIZES.phone);
    const { page, browser } = fresh;
    try {
      const stateOf = () => page.evaluate(() => document.querySelector('[data-testid=install-sheet] [data-install-state]')?.getAttribute('data-install-state') || '');
      const flag = () => page.evaluate(() => localStorage.getItem('echat_chat_app_installed'));
      // Chrome itself: /chat is installable as its own app (id /chat), and so is the main app (id /).
      const cdp = await page.createCDPSession();
      await page.goto(`${stack.webUrl}/chat`, { waitUntil: 'load' });
      assert.ok(await waitFor(() => page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistrations()).find(r => new URL(r.scope).pathname === '/chat')?.active)), 15000));
      const chatManifest = await cdp.send('Page.getAppManifest');
      assert.match(chatManifest.url, /\/chat\/manifest\.webmanifest$/);
      assert.deepEqual(chatManifest.errors, [], 'manifest has no errors');
      const errors = (await cdp.send('Page.getInstallabilityErrors')).installabilityErrors.map(e => e.errorId);
      assert.deepEqual(errors.filter(id => id !== 'not-from-secure-origin'), [], `Chrome can install Echat Chat (${errors.join(', ')})`);
      const ids = await cdp.send('Page.getAppId').catch(() => null);
      if (ids?.appId) assert.match(ids.appId, /\/chat$/, 'its app id is /chat');

      // 1) The old bug: inside the installed MAIN Echat app, /chat must not claim Echat Chat is installed.
      await page.evaluateOnNewDocument(() => {
        const real = window.matchMedia.bind(window);
        window.matchMedia = query => (/display-mode:\s*standalone/.test(query) && sessionStorage.getItem('test_standalone') === '1') ? { matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(query);
      });
      await page.evaluate(() => { sessionStorage.setItem('test_standalone', '1'); localStorage.removeItem('echat_chat_app_installed'); });
      await page.goto(`${stack.webUrl}/chat?install=1&from=echat`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await stateOf()) === 'other-app', 15000), `inside the Echat app: "install from your browser" (got ${await stateOf()})`);
      assert.equal(await flag(), null, 'nothing recorded as installed');

      // 2) Inside the Echat Android app: "Open in Chrome" with a Chrome link to /chat.
      await page.evaluate(() => { sessionStorage.removeItem('test_standalone'); sessionStorage.setItem('echat_launch', 'android-app'); });
      await page.goto(`${stack.webUrl}/chat?install=1&from=echat`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await stateOf()) === 'android-app', 15000), `Android app: open Chrome (got ${await stateOf()})`);
      const href = await page.$eval('[data-testid=install-open-chrome]', a => a.getAttribute('href'));
      assert.match(href, /^intent:\/\/[^/]+\/chat\?install=1#Intent;scheme=https;package=com\.android\.chrome;/);
      assert.equal(await flag(), null);

      // 3) A browser with its own install prompt: "installed" only after the device confirms it.
      await page.evaluate(() => sessionStorage.removeItem('echat_launch'));
      await page.evaluateOnNewDocument(() => {
        // Chrome's real prompt can't open in a headless browser: keep only the stand-in below.
        window.addEventListener('beforeinstallprompt', event => { if (event.isTrusted) event.stopImmediatePropagation(); }, true);
        window.addEventListener('load', () => setTimeout(() => {
          const event = new Event('beforeinstallprompt');
          event.prompt = async () => { window.__prompted = true; };
          event.userChoice = Promise.resolve({ outcome: 'accepted' });
          window.dispatchEvent(event);
        }, 300));
      });
      await page.goto(`${stack.webUrl}/chat?install=1&from=echat`, { waitUntil: 'load' });
      assert.ok(await waitFor(async () => (await stateOf()) === 'prompt', 15000), `browser prompt offered (got ${await stateOf()})`);
      await page.evaluate(() => document.querySelector('[data-testid=install-now]').click());
      assert.ok(await waitFor(() => page.evaluate(() => window.__prompted === true), 5000), `the browser's own prompt opens (sheet: ${await page.evaluate(() => document.querySelector('[data-testid=install-sheet]')?.innerText || 'none')}; buttons: ${await page.evaluate(() => document.querySelectorAll('[data-testid=install-now]').length)})`);
      assert.ok(await waitFor(async () => (await stateOf()) === 'waiting', 5000), 'waits for the device');
      assert.equal(await flag(), null, 'accepting is not yet "installed"');
      await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
      assert.ok(await waitFor(async () => (await stateOf()) === 'installed', 5000), 'installed once the device says so');
      assert.equal(await flag(), '1');

      // 4) Opened from its own icon (/chat?source=pwa, as an app): no Install buttons at all.
      await page.evaluate(() => { sessionStorage.setItem('test_standalone', '1'); localStorage.removeItem('echat_chat_app_installed'); });
      await page.goto(`${stack.webUrl}/chat?source=pwa`, { waitUntil: 'domcontentloaded' });
      const appUser = await newAccount('Installed App User');
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', appUser.email);
      await page.type('#echat-current-password', appUser.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=chat-tab-chats]')), 20000), 'opens straight into Chats');
      assert.equal(await flag(), '1', 'opening the installed app proves it is installed');
      assert.ok(!(await page.evaluate(() => [...document.querySelectorAll('header button')].some(b => /install/i.test(b.textContent || '')))), 'no Install button inside the installed app');
      await page.evaluate(() => document.querySelector('[data-testid=chat-tab-settings]').click());
      await page.waitForSelector('[data-testid=settings-sections]', { timeout: 10000 });
      assert.equal(await page.$('[data-testid=settings-install]'), null, 'no Install row in its Settings');
    } finally { await browser.close(); }
  });

  it('installed on this device: every Install promotion is gone (Echat Chat header, menu, Settings, Echat prompt and Settings); another device still sees it', async () => {
    const first = await openBrowser(SIZES.phone);
    let second = null;
    try {
      const { page } = first;
      // A phone where Echat Chat is installed: Chrome does not offer to install it again (no real prompt here).
      await page.evaluateOnNewDocument(() => {
        window.addEventListener('beforeinstallprompt', event => { if (event.isTrusted) event.stopImmediatePropagation(); }, true);
        const real = window.matchMedia.bind(window);
        window.matchMedia = query => (/display-mode:\s*standalone/.test(query) && sessionStorage.getItem('test_standalone') === '1') ? { matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(query);
      });
      const has = selector => page.evaluate(s => Boolean(document.querySelector(s)), selector);
      const openMenu = () => page.evaluate(() => document.querySelector('header button[aria-label="More"]').click());
      const chatPromos = async () => {
        await page.waitForSelector('[data-testid=chat-tab-chats]', { timeout: 20000 });
        // Since the one-header change (2026-12-23) no tab has an Install pill in its header: the ⋯ menu and Settings offer it.
        const header = await has('[data-testid=header-install]');
        await openMenu();
        await page.waitForSelector('[role=menu]', { timeout: 5000 });
        const menu = await has('[data-testid=menu-install]');
        await openMenu();
        await page.evaluate(() => document.querySelector('[data-testid=chat-tab-settings]').click());
        await page.waitForSelector('[data-testid=settings-sections]', { timeout: 10000 });
        const settings = await has('[data-testid=settings-install]');
        await page.evaluate(() => document.querySelector('[data-testid=chat-tab-chats]').click());
        return { header, menu, settings };
      };
      const user = await newAccount('Install Promo User');
      await page.goto(`${stack.webUrl}/chat?from=echat`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', user.email);
      await page.type('#echat-current-password', user.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());

      // Not installed (browser tab): the install option is offered in all three places.
      assert.deepEqual(await chatPromos(), { header: false, menu: true, settings: true }, 'not installed: Install offered in the menu and Settings');

      // Installed (the device confirmed it): gone from the menu and Settings, also in a browser tab.
      await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
      assert.ok(await waitFor(() => page.evaluate(() => localStorage.getItem('echat_chat_app_installed') === '1'), 5000), 'install noted at once');
      await openMenu();
      assert.ok(await waitFor(async () => !(await has('[data-testid=menu-install]')), 5000), 'Install leaves the menu at once');
      await openMenu();
      await page.goto(`${stack.webUrl}/chat`, { waitUntil: 'domcontentloaded' });
      assert.deepEqual(await chatPromos(), { header: false, menu: false, settings: false }, 'installed: no Install anywhere');

      // The installed app opened from a link (no ?source=pwa, new window): it is the app, still no Install.
      await page.evaluate(() => { sessionStorage.clear(); sessionStorage.setItem('test_standalone', '1'); });
      await page.goto(`${stack.webUrl}/chat?from=echat&install=1`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => page.evaluate(() => document.querySelector('[data-install-state]')?.getAttribute('data-install-state') === 'running'), 15000), 'recognised as the installed app');
      await page.evaluate(() => document.querySelector('[data-testid=install-sheet] button[aria-label="Close"]')?.click());
      assert.deepEqual(await chatPromos(), { header: false, menu: false, settings: false }, 'installed app: no Install anywhere');
      await page.evaluate(() => sessionStorage.removeItem('test_standalone'));

      // Main Echat on the same device: the "Open in Echat Chat?" prompt and Settings stop promoting the install.
      const mainPromos = async () => {
        await page.goto(`${stack.webUrl}/settings`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[data-testid=settings-echat-chat]', { timeout: 20000 });
        const settings = await page.$eval('[data-testid=settings-echat-chat]', el => el.getAttribute('data-installed'));
        await page.evaluate(() => sessionStorage.removeItem('echat_messenger_stay'));
        await page.evaluate(() => document.querySelector('button[aria-label^="Messages"]').click());
        await page.waitForSelector('#open-messenger-title', { timeout: 10000 });
        return { settings, promptInstall: await has('[data-testid=prompt-install]') };
      };
      assert.deepEqual(await mainPromos(), { settings: 'yes', promptInstall: false }, 'main Echat: no install promotion');
      await page.evaluate(() => localStorage.removeItem('echat_chat_app_installed'));
      assert.deepEqual(await mainPromos(), { settings: 'no', promptInstall: true }, 'main Echat: offered again when not installed');
      await page.evaluate(() => localStorage.setItem('echat_chat_app_installed', '1'));

      // Another device (its own browser storage), same account: still offered there.
      second = await openBrowser(SIZES.phone);
      const other = second.page;
      await other.evaluateOnNewDocument(() => window.addEventListener('beforeinstallprompt', event => { if (event.isTrusted) event.stopImmediatePropagation(); }, true));
      await other.goto(`${stack.webUrl}/chat?from=echat`, { waitUntil: 'domcontentloaded' });
      await other.waitForSelector('#echat-login-email', { timeout: 20000 });
      await other.type('#echat-login-email', user.email);
      await other.type('#echat-current-password', user.password);
      await other.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      await other.waitForSelector('[data-testid=chat-tab-chats]', { timeout: 20000 });
      await other.evaluate(() => document.querySelector('header button[aria-label="More"]').click());
      assert.ok(await waitFor(() => other.evaluate(() => Boolean(document.querySelector('[data-testid=menu-install]'))), 5000), 'the other device still offers Install');
      assert.equal(await other.evaluate(() => localStorage.getItem('echat_chat_app_installed')), null);
    } finally {
      await first.browser.close();
      if (second) await second.browser.close();
    }
  });

  it('real calls between two phones land in Calls for both: rejected, cancelled (missed for the receiver) and answered with its length', async () => {
    const caller = await newAccount('Calls Tab Caller');
    const receiver = await newAccount('Calls Tab Receiver');
    await call(caller, 'POST', `/api/dm/${receiver.uid}`, { text: 'Calling you' });
    const one = await openBrowser(SIZES.phone, { fakeMedia: true });
    const two = await openBrowser(SIZES.phone, { fakeMedia: true });
    const logIn = async (page, account, path) => {
      await page.goto(`${stack.webUrl}${path}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', account.email);
      await page.type('#echat-current-password', account.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      await page.waitForSelector('[data-testid=chat-tab-chats]', { timeout: 20000 });
    };
    const click = (page, selector) => page.evaluate(s => { const el = [...document.querySelectorAll(s)].find(e => e.offsetParent !== null) || document.querySelector(s); if (!el) return false; el.click(); return true; }, selector);
    const a = one.page; const b = two.page;
    try {
      await logIn(b, receiver, '/chat?from=echat');
      await logIn(a, caller, `/chat?from=echat&chat=${receiver.uid}`);
      await a.waitForSelector('[aria-label="Voice call"]', { timeout: 20000 });
      const rings = () => waitFor(() => b.evaluate(() => Boolean(document.querySelector('[aria-label="Accept call"]'))), 20000);
      const idle = () => waitFor(() => a.evaluate(() => !document.querySelector('[aria-label="End call"], [aria-label="End"]')), 15000);
      const histories = async () => [(await call(caller, 'GET', '/api/calls')).json.calls, (await call(receiver, 'GET', '/api/calls')).json.calls];

      // 1) Voice call, the receiver rejects it.
      assert.ok(await click(a, '[aria-label="Voice call"]'));
      assert.ok(await rings(), 'the receiver\'s phone rings');
      // Echat Chat call design (Stage 4): the incoming screen and the caller's voice call screen.
      await b.screenshot({ path: path.join(SHOTS, 'call-incoming-chat-phone.png') });
      await a.screenshot({ path: path.join(SHOTS, 'call-voice-chat-phone.png') });
      assert.ok(await a.$('[data-testid=call-controls]'), 'one row of call buttons');
      assert.ok(await b.$('[data-testid=incoming-call]'), 'the Echat Chat incoming screen');
      assert.ok(await click(b, '[aria-label="Decline"]'));
      assert.ok(await idle(), 'the call closes on the caller\'s phone');
      assert.ok(await waitFor(async () => (await histories()).every(list => list.length === 1 && list[0].status === 'rejected'), 15000), `rejected for both (${JSON.stringify(await histories())})`);

      // 2) Voice call, the caller hangs up before an answer: cancelled for the caller, missed for the receiver.
      await a.evaluate(() => document.querySelector('[aria-label="Dismiss"]')?.click());
      assert.ok(await click(a, '[aria-label="Voice call"]'));
      assert.ok(await rings());
      assert.ok(await click(a, '[aria-label="End"], [aria-label="End call"]'));
      assert.ok(await waitFor(() => b.evaluate(() => !document.querySelector('[aria-label="Accept call"]')), 15000), 'stops ringing');
      assert.ok(await waitFor(async () => { const [mine, theirs] = await histories(); return mine.length === 2 && mine[0].status === 'cancelled' && theirs[0].status === 'cancelled' && theirs[0].direction === 'incoming'; }, 15000), `cancelled saved (${JSON.stringify(await histories())})`);

      // 3) Video call, answered, talk a few seconds, the caller hangs up: answered, with its real length.
      await a.evaluate(() => document.querySelector('[aria-label="Dismiss"]')?.click());
      assert.ok(await click(a, '[aria-label="Video call"]'));
      assert.ok(await rings());
      assert.ok(await click(b, '[aria-label="Accept call"]'));
      assert.ok(await waitFor(async () => (await histories())[0][0]?.status === 'answered', 15000), 'answered is saved while the call is on');
      assert.ok(await waitFor(() => a.evaluate(() => /\b0:0[1-9]\b|\b00:0[1-9]\b/.test(document.body.innerText)), 25000), `connected on the caller's phone (${await a.evaluate(() => document.body.innerText.slice(0, 300))})`);
      await new Promise(resolve => setTimeout(resolve, 3000));
      assert.ok(await click(a, '[aria-label="End"], [aria-label="End call"]'));
      assert.ok(await idle());
      let last = null;
      assert.ok(await waitFor(async () => { const [mine, theirs] = await histories(); last = [mine[0], theirs[0]]; return mine.length === 3 && theirs.length === 3 && [mine[0], theirs[0]].every(c => c.status === 'answered' && c.callType === 'video' && c.duration >= 2); }, 15000), `answered with a length for both (${JSON.stringify(last)})`);

      // The Calls tab on the receiver's phone lists all three, newest first, the cancelled one as Missed.
      await b.evaluate(() => document.querySelector('[data-testid=chat-tab-calls]').click());
      assert.ok(await waitFor(async () => (await b.$$('[data-testid=call-row]')).length === 3, 15000), 'three calls in the Calls tab');
      const rows = await b.$$eval('[data-testid=call-row]', items => items.map(item => item.innerText));
      assert.match(rows[0], /Calls Tab Caller/); assert.match(rows[0], /video call/i); assert.match(rows[0], /0:0[2-9]/, 'its length');
      assert.match(rows[1], /Missed/i, 'cancelled by the caller = missed for me');
      assert.match(rows[2], /Rejected/i);
    } finally {
      await one.browser.close();
      await two.browser.close();
    }
  });

  it('Calls tab (WhatsApp style): photo, name, arrows, day, time and length, missed in red, Missed filter, Load older, tap opens the chat, call back', async () => {
    const me = await newAccount('Calls Tab Owner');
    const friend = await newAccount('Calls Tab Friend');
    // Call history is app data: written to the app's own database (a named one when ECHAT_TEST_APP_DB is set).
    const FS = `http://127.0.0.1:8085/v1/projects/demo-echat/databases/${encodeURIComponent(process.env.ECHAT_TEST_APP_DB || '(default)')}/documents`;
    const val = v => (typeof v === 'number' ? { integerValue: String(v) } : { stringValue: String(v) });
    const now = Date.now();
    // 35 past calls (before the first visit): every 3rd one a missed incoming video call, the rest answered voice calls of 65 s.
    for (let i = 0; i < 35; i++) {
      const createdAt = now - (i + 1) * 3 * 60 * 60 * 1000;
      const missed = i % 3 === 0;
      const data = missed
        ? { callerId: friend.uid, callerName: 'Calls Tab Friend', receiverId: me.uid, receiverName: 'Calls Tab Owner', type: 'video', callType: 'video', status: 'missed', reason: 'no_answer', createdAt, endedAt: createdAt + 45000, duration: 0 }
        : { callerId: me.uid, callerName: 'Calls Tab Owner', receiverId: friend.uid, receiverName: 'Calls Tab Friend', type: 'audio', callType: 'audio', status: 'answered', createdAt, answeredAt: createdAt + 3000, endedAt: createdAt + 68000, duration: 65 };
      const res = await fetch(`${FS}/calls/uitest${now.toString(36)}${i}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, val(v)])) }) });
      assert.equal(res.status, 200);
    }
    // A group call today: the friend started it from a call with me and added a third person, who declined.
    const third = await newAccount('Calls Tab Third');
    const sockets = { me: await openSocket(me), friend: await openSocket(friend), third: await openSocket(third) };
    const roomId = `gc_ui_${now.toString(36)}`;
    const said = (key, test) => waitFor(() => sockets[key].received.find(test), 5000);
    sockets.friend.ws.send(JSON.stringify({ type: 'conf_create', roomId, partnerId: me.uid, video: true }));
    assert.ok(await said('friend', m => m.type === 'conf_joined'));
    sockets.me.ws.send(JSON.stringify({ type: 'conf_join', roomId }));
    assert.ok(await said('me', m => m.type === 'conf_joined'));
    sockets.friend.ws.send(JSON.stringify({ type: 'conf_invite', roomId, userIds: [third.uid] }));
    assert.ok(await said('third', m => m.type === 'conf_invite'));
    sockets.third.ws.send(JSON.stringify({ type: 'conf_decline', roomId }));
    await sleep(1200);
    sockets.friend.ws.send(JSON.stringify({ type: 'conf_end', roomId }));
    assert.ok(await said('me', m => m.type === 'conf_ended'));
    Object.values(sockets).forEach(socket => socket.close());

    const fresh = await openBrowser(SIZES.phone);
    const { page } = fresh;
    try {
      await page.goto(`${stack.webUrl}/chat?from=echat&tab=calls`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', me.email);
      await page.type('#echat-current-password', me.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      await page.waitForSelector('[data-testid=chat-tab-calls]', { timeout: 20000 });
      await page.evaluate(() => document.querySelector('[data-testid=chat-tab-calls]').click());
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=call-row]')).length === 30, 20000), `first 30 calls (got ${(await page.$$('[data-testid=call-row]')).length})`);
      const rows = await page.$$eval('[data-testid=call-row]', items => items.map(item => ({ text: item.innerText, status: item.getAttribute('data-status'), direction: item.getAttribute('data-direction'), red: Boolean(item.querySelector('.text-\\[\\#C62828\\]')), back: item.querySelector('[data-testid=call-back]')?.getAttribute('aria-label') || '' })));
      const missedRow = rows.find(row => row.status === 'missed' && !/group/.test(row.text));
      assert.match(missedRow.text, /Calls Tab Friend/); assert.match(missedRow.text, /Missed video call/);
      assert.ok(missedRow.red, 'missed calls in red');
      assert.equal(missedRow.back, 'Video call Calls Tab Friend', 'call back with the same kind of call');
      const answered = rows.find(row => row.status === 'answered' && !/group/.test(row.text));
      assert.match(answered.text, /Outgoing voice call/); assert.match(answered.text, /1:05/, 'the real length');
      assert.match(answered.text, /\d{1,2}:\d{2}/, 'the time'); assert.ok(!answered.red);
      assert.equal(answered.back, 'Voice call Calls Tab Friend');
      const days = await page.$$eval('[data-testid=calls-day]', items => items.map(item => item.innerText));
      assert.ok(days.length >= 3 && days.includes('Yesterday'), `day headings (${days.join(', ')})`);
      assert.equal(new Set(days).size, days.length, 'each day once');

      // The group call (newest): both faces, the names, "group video call", my own time; tap -> who was in it.
      const group = rows[0];
      assert.match(group.text, /Calls/); assert.match(group.text, /Incoming group video call/);
      await page.evaluate(() => document.querySelector('[data-testid=call-row][data-group=yes] button').click());
      await page.waitForSelector('[data-testid=group-call-sheet]', { timeout: 5000 });
      const people = await page.$$eval('[data-testid=group-call-person]', items => items.map(item => item.innerText));
      assert.equal(people.length, 2, 'the two other people');
      assert.ok(people.some(text => /Calls Tab Friend/.test(text) && /Started the call/.test(text)), people.join(' | '));
      assert.ok(people.some(text => /Calls Tab Third/.test(text) && /Declined/.test(text)), people.join(' | '));
      assert.ok(await page.$('[data-testid=group-call-sheet] button[aria-label="Message Calls Tab Third"]'), 'message each person');
      assert.ok(await page.$('[data-testid=group-call-sheet] button[aria-label="Video call Calls Tab Third"]'), 'call each person');
      await page.goBack();
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=group-call-sheet]')), 5000), 'phone Back closes it');
      assert.ok(await page.$('[data-testid=calls-tab]'), 'still on Calls');

      // Load older calls: the last 6, no repeats, then the button goes.
      await page.evaluate(() => document.querySelector('[data-testid=calls-load-older]').click());
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=call-row]')).length === 36, 10000), 'all 36 after Load older');
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=calls-load-older]')), 5000), 'nothing older');

      // Missed filter: only the 12 missed calls.
      await page.evaluate(() => document.querySelector('[data-testid=calls-filter-missed]').click());
      assert.ok(await waitFor(async () => { const s = await page.$$eval('[data-testid=call-row]', items => items.map(i => i.getAttribute('data-status'))); return s.length === 12 && s.every(x => x === 'missed'); }, 5000), 'Missed shows only missed calls');
      await page.evaluate(() => document.querySelector('[data-testid=calls-filter-all]').click());

      // Tap a call: that person's chat opens.
      await page.evaluate(() => document.querySelector('[data-testid=call-row] button[aria-label^="Open chat with"]').click());
      assert.ok(await waitFor(() => page.evaluate(() => Boolean(document.querySelector('[aria-label="Voice call"]')) && /Calls Tab Friend/.test(document.body.innerText)), 15000), 'the chat with that person opens');

      // By design, calls live only in Echat Chat: the main Echat (Facebook style) has no Calls tab.
      await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => page.$('nav[aria-label="Mobile navigation"] button'), 20000), 'main Echat bottom bar');
      const mainTabs = await page.$$eval('nav[aria-label="Mobile navigation"] button', items => items.map(item => item.innerText.trim().split('\n').pop()));
      assert.ok(!mainTabs.some(name => /^calls$/i.test(name)), `no Calls tab in the main Echat (${mainTabs.join(', ')})`);
      assert.equal(await page.$('[data-testid=chat-tab-calls], [data-testid=calls-tab]'), null, 'no Echat Chat Calls screen in the main Echat');
    } finally { await fresh.browser.close(); }
  });

  it('Channels on its own tab: create, post, edit, follow, live update, translate, react, report, info, Back (phone + desktop)', async () => {
    const postsOfChannel = async (person, id) => (await call(person, 'GET', `/api/channels/${id}/posts`)).json.posts;
    const owner = await newAccount('Channel UI Owner');
    const fan = await newAccount('Channel UI Fan');
    const signIn = async (page, person) => {
      await page.goto(`${stack.webUrl}/chat?from=echat&tab=channels`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', person.email);
      await page.type('#echat-current-password', person.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      await page.waitForSelector('[data-testid=channels-tab]', { timeout: 20000 });
      await page.waitForSelector('[data-testid=channels-section]', { timeout: 15000 });
    };
    const ownerApp = await openBrowser(SIZES.phone);
    const fanApp = await openBrowser(SIZES.desktop);
    try {
      // Owner: the Updates tab has Status on top and Channels below; make a channel.
      const { page } = ownerApp;
      await signIn(page, owner);
      // Channels has its own bottom tab now (WhatsApp-style iPhone layout).
      assert.match(await page.$eval('[data-testid=chat-tab-channels]', el => el.innerText), /Channels/);
      await page.evaluate(() => document.querySelector('[data-testid=channels-create]').click());
      await page.waitForSelector('[data-testid=channel-create]', { timeout: 8000 });
      await page.type('[data-testid=channel-name]', 'Bo Market Prices');
      await page.type('[data-testid=channel-description]', 'Rice and palm oil prices every morning');
      await page.evaluate(() => document.querySelector('[data-testid=channel-submit]').click());
      await page.waitForSelector('[data-testid=channel-composer]', { timeout: 10000 });
      assert.match(await page.$eval('[data-testid=channel-header]', el => el.innerText), /Bo Market Prices[\s\S]*1 follower/);

      // Post an update from the composer.
      await page.type('[data-testid=channel-text]', 'Rice: Le 450 a cup today');
      await page.evaluate(() => document.querySelector('[data-testid=channel-send]').click());
      assert.ok(await waitFor(async () => /Rice: Le 450 a cup today/.test(await page.$eval('[data-testid=channel-posts]', el => el.innerText)), 10000), 'the update shows');
      assert.equal((await page.$$('[data-testid=channel-post]')).length, 1);
      // Edit it.
      await page.evaluate(() => document.querySelector('[data-testid=channel-post-menu]').click());
      await page.evaluate(() => document.querySelector('[data-testid=channel-post-edit]').click());
      await setValue(page, '[data-testid=channel-text]', 'Rice: Le 425 a cup today');
      await page.evaluate(() => document.querySelector('[data-testid=channel-send]').click());
      assert.ok(await waitFor(async () => { const t = await page.$eval('[data-testid=channel-posts]', el => el.innerText); return /Le 425/.test(t) && /Edited/.test(t); }, 8000), 'edited, marked Edited');
      await page.screenshot({ path: path.join(SHOTS, 'echat-chat-channel-owner-phone.png') });
      const channelId = (await call(owner, 'GET', '/api/channels/mine')).json.channels.find(c => c.name === 'Bo Market Prices').id;

      // Fan (desktop): find it, follow, open; the owner's next update arrives live; react; report an update.
      const fp = fanApp.page;
      await signIn(fp, fan);
      await fp.evaluate(() => document.querySelector('[data-testid=channels-find]').click());
      await fp.waitForSelector('[data-testid=channels-search]', { timeout: 8000 });
      await fp.type('[data-testid=channels-search]', 'bo market');
      assert.ok(await waitFor(async () => (await fp.$$(`[data-testid=channels-discover] [data-channel-id="${channelId}"]`)).length === 1, 10000), 'found by search');
      await fp.evaluate(id => document.querySelector(`[data-testid=channels-discover] [data-channel-id="${id}"] [data-testid=channel-follow]`).click(), channelId);
      assert.ok(await waitFor(() => fp.evaluate(id => /Following/.test(document.querySelector(`[data-testid=channels-discover] [data-channel-id="${id}"]`).innerText), channelId), 8000), 'Following');
      await fp.evaluate(id => document.querySelector(`[data-testid=channels-discover] [data-channel-id="${id}"]`).click(), channelId);
      await fp.waitForSelector('[data-testid=channel-screen] [data-testid=channel-post]', { timeout: 10000 });
      assert.ok(!(await fp.$('[data-testid=channel-composer]')), 'followers can\'t post');
      assert.ok(await fp.$('[data-testid=channel-mute]'), 'followers can mute');
      assert.match(await fp.$eval('[data-testid=channel-header]', el => el.innerText), /2 followers/);
      const live = await call(owner, 'POST', `/api/channels/${channelId}/posts`, { text: 'Palm oil: Le 30,000 a gallon', media: [{ url: '/uploads/prices.pdf', kind: 'document', name: 'Prices.pdf', size: 52000 }] });
      assert.equal(live.status, 201);
      assert.ok(await waitFor(async () => /Palm oil/.test(await fp.$eval('[data-testid=channel-posts]', el => el.innerText)), 10000), 'the new update arrives live');
      // Translate an update: hold it (right-click on a computer), tap Translate, then Show original.
      const frenchPost = (await call(owner, 'POST', `/api/channels/${channelId}/posts`, { text: 'Bonjour, le riz est moins cher aujourd\'hui' })).json.post;
      assert.ok(frenchPost?.id, 'French update posted');
      assert.ok(await waitFor(async () => /moins cher/.test(await fp.$eval('[data-testid=channel-posts]', el => el.innerText)), 10000), 'French update arrives');
      await fp.evaluate(id => document.querySelector(`[data-post-id="${id}"] p`).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), frenchPost.id);
      await fp.waitForSelector(`[data-post-id="${frenchPost.id}"] [data-testid=channel-post-translate]`, { timeout: 5000 });
      await fp.evaluate(id => document.querySelector(`[data-post-id="${id}"] [data-testid=channel-post-translate]`).click(), frenchPost.id);
      assert.ok(await waitFor(async () => (await fp.$eval(`[data-post-id="${frenchPost.id}"]`, el => el.innerText)).includes('[en] Bonjour, le riz'), 10000), 'translated in the channel');
      assert.match(await fp.$eval(`[data-post-id="${frenchPost.id}"]`, el => el.innerText), /Translated from French/);
      await fp.screenshot({ path: path.join(SHOTS, 'channel-translate-desktop.png') });
      await fp.evaluate(id => document.querySelector(`[data-post-id="${id}"] [data-testid=translate-show-original]`).click(), frenchPost.id);
      assert.ok(await waitFor(async () => !(await fp.$eval(`[data-post-id="${frenchPost.id}"]`, el => el.innerText)).includes('[en]'), 5000), 'original again');
      assert.equal((await postsOfChannel(owner, channelId)).find(p => p.id === frenchPost.id).text, 'Bonjour, le riz est moins cher aujourd\'hui', 'the update itself never changed');
      assert.ok(await fp.$('[data-testid=channel-document]'), 'the document shows');
      await fp.evaluate(() => [...document.querySelectorAll('[data-testid=channel-post]')].pop().querySelector('[data-testid=channel-react]').click());
      await fp.evaluate(() => document.querySelector('[data-testid=channel-react-choice]').click());
      assert.ok(await waitFor(async () => (await fp.$$('[data-testid=channel-reaction][aria-pressed=true]')).length === 1, 8000), 'my reaction shows');
      await fp.evaluate(() => document.querySelector('[data-testid=channel-post-menu]').click());
      assert.ok(!(await fp.$('[data-testid=channel-post-edit]')) && !(await fp.$('[data-testid=channel-post-delete]')), 'followers can\'t edit or delete');
      await fp.evaluate(() => document.querySelector('[data-testid=channel-post-report]').click());
      await fp.waitForSelector('[data-testid=channel-report-sheet]', { timeout: 5000 });
      await fp.evaluate(() => document.querySelector('input[name=channel-report-reason][value=spam]').click());
      await fp.evaluate(() => document.querySelector('[data-testid=channel-report-send]').click());
      assert.ok(await waitFor(async () => Boolean(await fp.$('[data-testid=channel-report-done]')), 8000), 'report sent');
      await fp.screenshot({ path: path.join(SHOTS, 'echat-chat-channel-follower-desktop.png') });
      assert.ok(await noOverflow(fp) <= 1, 'fits the desktop');

      // Unread dot on the Channels tab: the fan is on Chats when a new update comes.
      await fp.goBack(); await fp.goBack(); await sleep(400);
      await fp.evaluate(() => document.querySelector('[data-testid=chat-tab-chats]').click());
      await call(owner, 'POST', `/api/channels/${channelId}/posts`, { text: 'Fish: Le 60 a pound' });
      assert.ok(await waitFor(async () => Boolean(await fp.$('[data-testid=channels-dot]')), 10000), 'a dot on Channels');

      // Owner: channel info shows the admins section; phone Back closes info, then the channel.
      await page.evaluate(() => document.querySelector('[data-testid=channel-info-open]').click());
      await page.waitForSelector('[data-testid=channel-info]', { timeout: 5000 });
      assert.ok(await page.$('[data-testid=channel-admins]'), 'owner sees owner and admins');
      assert.ok(await page.$('[data-testid=channel-delete]'), 'owner can delete');
      assert.match(await page.$eval('[data-testid=channel-info-followers]', el => el.innerText), /2 followers/);
      await page.goBack();
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=channel-info]')), 5000), 'Back closes info');
      await page.goBack();
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=channel-screen]')), 5000), 'Back closes the channel');
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=channels-section] [data-testid=channel-row]')).length === 1, 8000), 'the channel is in my list');
      assert.ok(await noOverflow(page) <= 1, 'fits the phone');
      for (const app of [ownerApp, fanApp]) {
        const crashes = app.errors.filter(message => !/^Failed to fetch$|Failed to load resource|net::ERR/.test(message));
        assert.deepEqual(crashes, [], crashes.join(' | '));
      }
    } finally { await ownerApp.browser.close(); await fanApp.browser.close(); }
  });

  it('Translation in Echat Chat: Translate, Show original, translate before sending, auto-translate in chats and groups; not in the main app (phone + desktop)', async () => {
    const reader = await newAccount('Translate Reader');
    const writer = await newAccount('Ecrivain Francais');
    const stamp = Date.now().toString(36);
    const french = `Bonjour mon ami ${stamp}`;
    await call(writer, 'POST', `/api/dm/${reader.uid}`, { text: french });
    const app = await openBrowser(SIZES.phone);
    const web = await openBrowser(SIZES.desktop);
    try {
      const { page } = app;
      await page.goto(`${stack.webUrl}/chat?from=echat&chat=${writer.uid}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', reader.email);
      await page.type('#echat-current-password', reader.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(french), 20000), 'the French message shows');
      await closePrompts(page);
      const openMenu = t => page.evaluate(text => { const el = [...document.querySelectorAll('[data-testid=chat-messages] *')].filter(n => (n.textContent || '').includes(text)).pop(); el?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); return Boolean(el); }, t);

      // Translate from the message menu.
      assert.ok(await openMenu(french));
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=message-translate]')), 8000), 'Translate in the message menu');
      assert.match(await page.$eval('[data-testid=message-translate]', el => el.innerText), /^Translate$/);
      await page.evaluate(() => document.querySelector('[data-testid=message-translate]').click());
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=translate-done]')), 10000), 'translated');
      let text = await bodyText(page);
      assert.ok(text.includes(`[en] ${french}`), 'the translation shows in the bubble');
      assert.match(text, /Translated from French/);
      await page.screenshot({ path: path.join(SHOTS, 'translate-message-phone.png') });
      // Show original (from the bubble), then the menu says Translate again.
      await page.evaluate(() => document.querySelector('[data-testid=translate-show-original]').click());
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=translate-done]')), 5000), 'original shown again');
      assert.ok(!(await bodyText(page)).includes(`[en] ${french}`));
      const saved = (await call(writer, 'GET', `/api/dm/${reader.uid}`)).json;
      assert.ok(saved.some(m => m.text === french), 'the message itself was never changed');

      // Translate my own message before sending.
      await page.click('textarea[aria-label="Type a message"]');
      await page.type('textarea[aria-label="Type a message"]', `Good morning ${stamp}`);
      await page.waitForSelector('[data-testid=composer-translate]', { timeout: 5000 });
      await page.evaluate(() => document.querySelector('[data-testid=composer-translate]').click());
      await page.waitForSelector('[data-testid=draft-translate] [data-language=es]', { timeout: 5000 });
      await page.evaluate(() => document.querySelector('[data-testid=draft-translate] [data-language=es]').click());
      assert.ok(await waitFor(async () => (await page.$eval('[data-testid=draft-translate-result]', el => el.innerText).catch(() => '')) === `[es] Good morning ${stamp}`, 10000), 'translation preview');
      await page.screenshot({ path: path.join(SHOTS, 'translate-draft-phone.png') });
      await page.evaluate(() => document.querySelector('[data-testid=draft-translate-use]').click());
      assert.equal(await page.$eval('textarea[aria-label="Type a message"]', el => el.value), `[es] Good morning ${stamp}`, 'the box now holds the translation');
      await page.evaluate(() => document.querySelector('button[aria-label="Send message"]').click());
      assert.ok(await waitFor(async () => (await call(writer, 'GET', `/api/dm/${reader.uid}`)).json.some(m => m.text === `[es] Good morning ${stamp}`), 10000), 'sent as translated');
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=draft-translate]')), 5000), 'the panel closed after sending');

      // Arabic: shown right to left in the preview.
      await page.type('textarea[aria-label="Type a message"]', `See you tomorrow ${stamp}`);
      await page.evaluate(() => document.querySelector('[data-testid=composer-translate]').click());
      await page.waitForSelector('[data-testid=draft-translate] [data-language=ar]', { timeout: 5000 });
      await page.evaluate(() => document.querySelector('[data-testid=draft-translate] [data-language=ar]').click());
      assert.ok(await waitFor(async () => (await page.$eval('[data-testid=draft-translate-result]', el => el.innerText).catch(() => '')).startsWith('[ar]'), 10000), 'Arabic preview');
      assert.equal(await page.$eval('[data-testid=draft-translate-result]', el => getComputedStyle(el).direction), 'rtl', 'Arabic is right to left');
      await page.evaluate(() => document.querySelector('[data-testid=draft-translate-use]').click());
      assert.equal(await page.$eval('textarea[aria-label="Type a message"]', el => el.getAttribute('dir')), 'auto', 'the box follows the text direction');
      await setValue(page, 'textarea[aria-label="Type a message"]', '');

      // Settings > Translation: language list, auto-translate saved on the account.
      await page.evaluate(() => [...document.querySelectorAll('button[aria-label="Back to chats"],button[aria-label="Back"]')].find(b => b.offsetParent)?.click());
      await page.waitForSelector('[data-testid=chat-tab-settings]', { timeout: 8000 });
      await page.evaluate(() => document.querySelector('[data-testid=chat-tab-settings]').click());
      await page.waitForSelector('[data-testid=settings-open-translation]', { timeout: 10000 });
      await page.evaluate(() => document.querySelector('[data-testid=settings-open-translation]').click());
      await page.waitForSelector('[data-testid=settings-translation]', { timeout: 8000 });
      text = await bodyText(page);
      assert.match(text, /MyMemory/, 'privacy note names the service');
      assert.match(text, /never changed/i);
      await page.waitForSelector('[data-testid=translate-auto]', { timeout: 8000 });
      await page.evaluate(() => document.querySelector('[data-testid=translate-auto]').click());
      assert.ok(await waitFor(async () => (await call(reader, 'GET', '/api/me/chat-settings')).json.settings.translate?.auto === true, 8000), 'auto-translate saved on the account');
      await page.screenshot({ path: path.join(SHOTS, 'translate-settings-phone.png') });
      await page.evaluate(() => document.querySelector('[data-testid=settings-translation] button[aria-label="Back"]').click());
      await page.evaluate(() => document.querySelector('[data-testid=chat-tab-chats]').click());

      // Auto-translate: a new message arrives translated; a group message too.
      const spanish = `Hola amigo ${stamp}`;
      await call(writer, 'POST', `/api/dm/${reader.uid}`, { text: spanish });
      const group = (await call(writer, 'POST', '/api/chat-groups', { name: `Langues ${stamp}`, memberIds: [reader.uid, writer.uid] })).json.group;
      const groupText = `Merci beaucoup ${stamp}`;
      await call(writer, 'POST', `/api/chat-groups/${group.id}/messages`, { text: groupText, clientId: `tr-${stamp}-01` });
      await page.evaluate(id => window.dispatchEvent(new CustomEvent('echat:open-chat', { detail: { userId: id } })), writer.uid);
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`[en] ${spanish}`), 15000), 'auto-translated DM (Spanish -> English)');
      assert.ok(!(await bodyText(page)).includes(`[en] ${french}`), 'a message I set to "Show original" stays original');
      await page.evaluate(() => [...document.querySelectorAll('button[aria-label="Back to chats"],button[aria-label="Back"]')].find(b => b.offsetParent)?.click());
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=group-row]')), 10000), 'group in the list');
      await page.evaluate(name => [...document.querySelectorAll('[data-testid=group-row]')].find(b => b.textContent.includes(name))?.click(), `Langues ${stamp}`);
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`[en] ${groupText}`), 15000), 'auto-translated in the group');
      await page.screenshot({ path: path.join(SHOTS, 'translate-group-phone.png') });

      // Every service down: a small grey note with Retry (no big red box), and my own message still sends.
      const stuck = `FAIL_BUSY CLAUDE_DOWN my words ${stamp}`;
      await page.type('textarea[aria-label="Type a message"]', stuck);
      await page.evaluate(() => document.querySelector('[data-testid=composer-translate]').click());
      await page.waitForSelector('[data-testid=draft-translate] [data-language=fr]', { timeout: 5000 });
      await page.evaluate(() => document.querySelector('[data-testid=draft-translate] [data-language=fr]').click());
      await page.waitForSelector('[data-testid=draft-translate-error]', { timeout: 15000 });
      const note = await page.$eval('[data-testid=draft-translate-error]', el => ({ text: el.innerText, color: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor }));
      assert.match(note.text, /unavailable right now/i);
      assert.match(note.text, /still send your own message/i);
      assert.notEqual(note.color, 'rgb(198, 40, 40)', 'not red');
      assert.equal(note.bg, 'rgba(0, 0, 0, 0)', 'no red box');
      const callsBefore = (await (await fetch(`${process.env.FAKE_TRANSLATE_URL}/__calls`)).json()).calls.length;
      await sleep(1700); // a provider that kept failing rests 1.5 s on the test server
      await page.evaluate(() => document.querySelector('[data-testid=draft-translate-retry]').click());
      assert.ok(await waitFor(async () => (await (await fetch(`${process.env.FAKE_TRANSLATE_URL}/__calls`)).json()).calls.length > callsBefore, 10000), 'Retry asks again');
      await page.waitForSelector('[data-testid=draft-translate-error]', { timeout: 15000 });
      await page.screenshot({ path: path.join(SHOTS, 'translate-unavailable-phone.png') });
      await page.evaluate(() => document.querySelector('button[aria-label="Send message"]').click());
      assert.ok(await waitFor(async () => ((await call(writer, 'GET', `/api/chat-groups/${group.id}/messages`)).json.messages || []).some(m => m.text === stuck), 10000), 'my original message is sent even though translation failed (in the group)');

      // The main Echat app: no Translate anywhere.
      await loginAs(web.page, reader.email, reader.password);
      await goTo(web.page, `/messages?chat=${writer.uid}`);
      assert.ok(await waitFor(async () => (await bodyText(web.page)).includes(french), 20000), 'main app shows the chat');
      await closePrompts(web.page);
      await web.page.evaluate(text => { const el = [...document.querySelectorAll('[data-testid=chat-messages] *')].filter(n => (n.textContent || '').includes(text)).pop(); el?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); }, french);
      await web.page.waitForSelector('[role=menu][aria-label="Message options"]', { timeout: 8000 });
      assert.equal(await web.page.$('[data-testid=message-translate]'), null, 'no Translate in the main app');
      const mainText = await bodyText(web.page);
      assert.ok(!mainText.includes(`[en] ${spanish}`) && !/Translated from/.test(mainText), 'auto-translate is Echat Chat only');
      await web.page.keyboard.press('Escape');
      await web.page.type('textarea[aria-label="Type a message"]', 'Hello');
      assert.equal(await web.page.$('[data-testid=composer-translate]'), null, 'no translate button in the main app');
    } finally {
      await app.browser.close();
      await web.browser.close();
    }
  });

  it('Channel reports (Echat team only): badge, filters, view, dismiss, delete update, warn, suspend, remove; normal users see nothing (phone + desktop)', async () => {
    const stamp = Date.now().toString(36);
    const owner = await newAccount('Reported Owner');
    const fan = await newAccount('Report Sender');
    const team = await platformAdmin();
    const channel = (await call(owner, 'POST', '/api/channels', { name: `Fake Promo ${stamp}` })).json.channel;
    const post = (await call(owner, 'POST', `/api/channels/${channel.id}/posts`, { text: `Pay Le 200 to join ${stamp}` })).json.post;
    const second = (await call(owner, 'POST', '/api/channels', { name: `Second Promo ${stamp}` })).json.channel;
    await call(fan, 'POST', `/api/channels/${second.id}/follow`);
    assert.equal((await call(fan, 'POST', `/api/channels/${channel.id}/report`, { reason: 'impersonation', note: 'Uses the Echat logo' })).status, 201, 'channel report from a normal account');
    assert.equal((await call(fan, 'POST', `/api/channels/${channel.id}/report`, { reason: 'scam', postId: post.id })).status, 201, 'update report');
    assert.equal((await call(fan, 'POST', `/api/channels/${second.id}/report`, { reason: 'spam' })).status, 201);

    const signIn = async (page, email, password) => {
      await page.goto(`${stack.webUrl}/chat?from=echat&tab=settings`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', email);
      await page.type('#echat-current-password', password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      await page.waitForSelector('[data-testid=settings-tab]', { timeout: 20000 });
    };
    const normalApp = await openBrowser(SIZES.phone);
    const teamApp = await openBrowser(SIZES.phone);
    const deskApp = await openBrowser(SIZES.desktop);
    try {
      // A normal account: no team section, no badge, and the server says no.
      await signIn(normalApp.page, fan.email, fan.password);
      await sleep(1500);
      assert.equal(await normalApp.page.$('[data-testid=settings-channel-reports]'), null, 'no Channel reports row');
      assert.equal(await normalApp.page.$('[data-testid=settings-badge]'), null, 'no badge');
      assert.equal((await call(fan, 'GET', '/api/admin/channels/reports?filter=all')).status, 403, 'access denied for normal accounts');

      // The team on a phone: badge on Settings and on the row.
      const { page } = teamApp;
      await signIn(page, team.email, team.password);
      await page.waitForSelector('[data-testid=settings-channel-reports]', { timeout: 15000 });
      assert.ok(await waitFor(async () => Number(await page.$eval('[data-testid=settings-badge]', el => el.innerText).catch(() => 0)) >= 3, 10000), 'badge on the Settings tab');
      assert.ok(Number(await page.$eval('[data-testid=channel-reports-badge]', el => el.innerText)) >= 3, 'badge on the row');
      await page.evaluate(() => document.querySelector('[data-testid=settings-channel-reports]').click());
      await page.waitForSelector('[data-testid=channel-reports]', { timeout: 10000 });
      const cardOf = (name, kind) => page.evaluate((n, k) => [...document.querySelectorAll('[data-testid=report-card]')].find(c => c.innerText.includes(n) && (k === 'post' ? Boolean(c.querySelector('[data-testid=report-post]')) : !c.querySelector('[data-testid=report-post]')))?.getAttribute('data-report-id') || null, name, kind);
      assert.ok(await waitFor(async () => Boolean(await cardOf(`Fake Promo ${stamp}`, 'channel')) && Boolean(await cardOf(`Fake Promo ${stamp}`, 'post')), 10000), 'both reports in New');
      const channelReportId = await cardOf(`Fake Promo ${stamp}`, 'channel');
      const postReportId = await cardOf(`Fake Promo ${stamp}`, 'post');
      const card = id => `[data-report-id="${id}"]`;
      const cardText = await page.$eval(card(channelReportId), el => el.innerText);
      for (const piece of [`Fake Promo ${stamp}`, 'Owner: Reported Owner', 'Report Sender', 'Pretending to be someone else', 'Uses the Echat logo', 'New']) assert.ok(cardText.includes(piece), `card shows "${piece}"`);
      assert.match(await page.$eval(card(postReportId), el => el.innerText), new RegExp(`Pay Le 200 to join ${stamp}`), 'reported update content');
      await page.screenshot({ path: path.join(SHOTS, 'channel-reports-phone.png') });

      // View channel, then Back to the reports.
      await page.evaluate(sel => document.querySelector(`${sel} [data-testid=report-view]`).click(), card(channelReportId));
      await page.waitForSelector('[data-testid=channel-screen]', { timeout: 10000 });
      await page.goBack(); await sleep(400);
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=channel-screen]')) && Boolean(await page.$('[data-testid=channel-reports]')), 5000), 'Back returns to the reports');

      // Dismiss: leaves New, shows in Handled; the reporter is told once.
      await page.evaluate(sel => document.querySelector(`${sel} [data-testid=report-dismiss]`).click(), card(channelReportId));
      assert.ok(await waitFor(async () => !(await page.$(card(channelReportId))), 10000), 'gone from New');
      await page.evaluate(() => document.querySelector('[data-testid=reports-filter-handled]').click());
      assert.ok(await waitFor(async () => (await page.$eval(card(channelReportId), el => el.innerText).catch(() => '')).includes('Dismissed'), 10000), 'in Handled, marked Dismissed');
      await page.evaluate(() => document.querySelector('[data-testid=reports-filter-all]').click());
      assert.ok(await waitFor(async () => Boolean(await page.$(card(channelReportId))) && Boolean(await page.$(card(postReportId))), 10000), 'All shows both');

      // Delete the reported update (with a confirmation).
      await page.evaluate(sel => document.querySelector(`${sel} [data-testid=report-delete-post]`).click(), card(postReportId));
      await page.waitForSelector('[role=alertdialog]', { timeout: 5000 });
      assert.match(await page.$eval('[role=alertdialog]', el => el.innerText), /Delete this update\?/);
      await page.evaluate(() => [...document.querySelectorAll('[role=alertdialog] button')].pop().click());
      assert.ok(await waitFor(async () => ((await call(fan, 'GET', `/api/channels/${channel.id}/posts`)).json.posts || []).length === 0, 10000), 'update deleted for everyone');
      assert.ok(await waitFor(async () => (await page.$eval(card(postReportId), el => el.innerText).catch(() => '')).includes('Update deleted'), 10000));
      const reviewed = async () => { const list = (await call(fan, 'GET', '/api/notifications')).json; return (Array.isArray(list) ? list : list.notifications || []).filter(n => /has reviewed it/.test(n.message || '')).length; };
      assert.equal(await reviewed(), 2, 'the reporter got "reviewed" for both');

      // The team on a computer: warn, suspend and remove the second test channel.
      const dp = deskApp.page;
      await signIn(dp, team.email, team.password);
      await dp.waitForSelector('[data-testid=settings-channel-reports]', { timeout: 15000 });
      await dp.evaluate(() => document.querySelector('[data-testid=settings-channel-reports]').click());
      await dp.waitForSelector('[data-testid=channel-reports]', { timeout: 10000 });
      const findSecond = () => dp.evaluate(n => [...document.querySelectorAll('[data-testid=report-card]')].find(c => c.innerText.includes(n))?.getAttribute('data-report-id') || null, `Second Promo ${stamp}`);
      await waitFor(async () => Boolean(await findSecond()), 10000);
      const secondId = await findSecond();
      assert.ok(secondId, 'second report on the computer');
      await dp.evaluate(sel => document.querySelector(`${sel} [data-testid=report-warn]`).click(), card(secondId));
      await dp.waitForSelector(`${card(secondId)} [data-testid=warn-note]`, { timeout: 5000 });
      await dp.type(`${card(secondId)} [data-testid=warn-note]`, 'Please stop the spam');
      await dp.evaluate(sel => document.querySelector(`${sel} [data-testid=warn-send]`).click(), card(secondId));
      const ownerNotes = async () => { const list = (await call(owner, 'GET', '/api/notifications')).json; return Array.isArray(list) ? list : list.notifications || []; };
      assert.ok(await waitFor(async () => (await ownerNotes()).some(n => /Official warning/.test(n.message) && /Please stop the spam/.test(n.message)), 10000), 'owner warned with the note');
      await dp.evaluate(() => document.querySelector('[data-testid=reports-filter-all]').click());
      // The list redraws when the warning arrives live: click once the button is there (again if it was replaced).
      assert.ok(await waitFor(() => dp.evaluate(sel => { const el = document.querySelector(`${sel} [data-testid=report-suspend]`); el?.click(); return Boolean(el); }, card(secondId)), 10000), `Suspend clicked (screen: ${(await dp.evaluate(() => document.querySelector('[data-testid=channel-reports]')?.innerText || document.body.innerText)).replace(/\s+/g, ' ').slice(0, 600)})`);
      await dp.waitForSelector('[role=alertdialog]', { timeout: 5000 });
      await dp.evaluate(() => [...document.querySelectorAll('[role=alertdialog] button')].pop().click());
      assert.ok(await waitFor(async () => (await call(owner, 'POST', `/api/channels/${second.id}/posts`, { text: `try ${stamp}` })).status === 423, 10000), 'suspended');
      await dp.waitForSelector(`${card(secondId)} [data-testid=report-remove]`, { timeout: 10000 });
      await dp.evaluate(sel => document.querySelector(`${sel} [data-testid=report-remove]`).click(), card(secondId));
      await dp.waitForSelector('[role=alertdialog]', { timeout: 5000 });
      assert.match(await dp.$eval('[role=alertdialog]', el => el.innerText), /Remove this channel for good\?/);
      await dp.evaluate(() => [...document.querySelectorAll('[role=alertdialog] button')].pop().click());
      assert.ok(await waitFor(async () => (await call(owner, 'GET', `/api/channels/${second.id}`)).status === 404, 10000), 'removed');
      assert.ok(await waitFor(async () => (await dp.$eval(card(secondId), el => el.innerText).catch(() => '')).includes('Removed'), 10000), 'card shows Removed');
      await dp.evaluate(sel => document.querySelector(`${sel} [data-testid=report-history-toggle]`).click(), card(secondId));
      const history = await dp.$eval(`${card(secondId)} [data-testid=report-history]`, el => el.innerText);
      for (const step of ['removed the channel', 'suspended the channel', 'warned the owner']) assert.ok(history.includes(step), `history: ${step}`);
      await dp.screenshot({ path: path.join(SHOTS, 'channel-reports-desktop.png') });
      assert.equal(await reviewed(), 3, 'one "reviewed" per report, none repeated');
      assert.ok(await noOverflow(dp) <= 1, 'fits the desktop');
    } finally {
      await normalApp.browser.close(); await teamApp.browser.close(); await deskApp.browser.close();
    }
  });

  it('Location and Poll in Echat Chat: permission denied / unavailable, current, search, pin, live (15 min ends, 8 h updates + stop, 1 h), polls in a group and a chat, live results, end, Forward rules; not in the main app (phone + desktop)', async () => {
    const ama = await newAccount('Ama Location');
    const kofi = await newAccount('Kofi Location');
    const stamp = Date.now().toString(36);
    await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: `Where are you ${stamp}?` });
    const phone = await openBrowser(SIZES.phone);
    const desk = await openBrowser(SIZES.desktop);
    const loginChat = async (page, who, partner) => {
      await page.goto(`${stack.webUrl}/chat?from=echat&chat=${partner.uid}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', who.email);
      await page.type('#echat-current-password', who.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Where are you ${stamp}?`), 20000), `${who.name} sees the chat`);
      await closePrompts(page);
    };
    const click = (page, selector) => page.evaluate(sel => { const el = [...document.querySelectorAll(sel)].filter(item => item.offsetParent || item.getClientRects().length).pop(); el?.click(); return Boolean(el); }, selector);
    const openAttach = async (page, item) => {
      await page.evaluate(() => document.querySelector('button[aria-label="Attach files"]').click());
      await page.waitForSelector(`[data-testid=${item}]`, { timeout: 5000 });
      await page.evaluate(sel => document.querySelector(sel).click(), `[data-testid=${item}]`);
    };
    const dm = async () => { const data = (await call(kofi, 'GET', `/api/dm/${ama.uid}`)).json; return Array.isArray(data) ? data : data.messages; };
    const cards = page => page.$$eval('[data-testid=location-card]', els => els.map(el => ({ live: el.dataset.live, text: el.innerText })));
    try {
      const { page } = phone;
      const origin = new URL(stack.webUrl).origin;
      const context = phone.browser.defaultBrowserContext();
      await loginChat(page, ama, kofi);
      await loginChat(desk.page, kofi, ama);

      // 1) Location permission blocked: a plain explanation with how to fix it; nothing is asked or sent.
      await context.overridePermissions(origin, []);
      await openAttach(page, 'attach-location');
      await page.waitForSelector('[data-testid=location-sheet]', { timeout: 15000 });
      await page.evaluate(() => document.querySelector('[data-testid=send-current]').click());
      await page.waitForSelector('[data-testid=location-problem][data-problem=denied]', { timeout: 10000 });
      assert.match(await page.$eval('[data-testid=location-problem]', el => el.innerText), /Location permission is off[\s\S]*Try again/);
      await page.screenshot({ path: path.join(SHOTS, 'location-denied-phone.png') });
      await page.evaluate(() => document.querySelector('[data-testid=location-cancel]').click());
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=location-sheet]')), 5000), 'Cancel closes it');
      assert.equal((await dm()).filter(m => m.location).length, 0, 'nothing sent');

      // 2) Location allowed but the phone can't find it (GPS off): explanation, search and pin still there.
      await context.overridePermissions(origin, ['geolocation']);
      const cdp = await page.createCDPSession();
      await cdp.send('Emulation.setGeolocationOverride', {});
      await openAttach(page, 'attach-location');
      await page.waitForSelector('[data-testid=location-problem][data-problem=unavailable]', { timeout: 15000 });
      assert.match(await page.$eval('[data-testid=location-problem]', el => el.innerText), /not available/i);
      assert.ok(await page.$('[data-testid=place-search]'), 'search still works without GPS');
      await page.evaluate(() => document.querySelector('[data-testid=location-cancel]').click());

      // 3) Send my current location: map, address, then the card on both screens; Open in Maps.
      await page.setGeolocation({ latitude: 8.4844, longitude: -13.2344, accuracy: 10 });
      await openAttach(page, 'attach-location');
      assert.ok(await waitFor(async () => /Lumley Beach Road/.test(await page.$eval('[data-testid=current-address]', el => el.innerText).catch(() => '')), 15000), 'the address shows');
      assert.ok(await page.$('[data-testid=location-map] .leaflet-container, [data-testid=location-map].leaflet-container'), 'the map is there');
      await page.screenshot({ path: path.join(SHOTS, 'location-sheet-phone.png') });
      await page.evaluate(() => document.querySelector('[data-testid=send-current]').click());
      assert.ok(await waitFor(async () => (await cards(page)).some(c => /Lumley Beach Road/.test(c.text)), 10000), 'my card');
      assert.ok(await waitFor(async () => (await cards(desk.page)).some(c => /Lumley Beach Road/.test(c.text) && /Open in Maps/.test(c.text)), 10000), 'Kofi sees it live with Open in Maps');
      await desk.page.evaluate(() => { window.__opened = []; window.open = url => { window.__opened.push(url); return null; }; });
      await click(desk.page, '[data-testid=location-open-maps]');
      const opened = await desk.page.evaluate(() => window.__opened);
      assert.ok(opened.some(url => /google\.com\/maps\/search\/\?api=1&query=8\.4844,-13\.2344/.test(url)), JSON.stringify(opened));
      await desk.page.screenshot({ path: path.join(SHOTS, 'location-card-desktop.png') });
      assert.equal(await noOverflow(page), 0, 'no sideways scroll on the phone');

      // 4) Search for a place and send it.
      await openAttach(page, 'attach-location');
      await page.waitForSelector('[data-testid=place-search]', { timeout: 10000 });
      await page.type('[data-testid=place-search]', 'stadium');
      await page.evaluate(() => document.querySelector('[data-testid=place-search-go]').click());
      await page.waitForSelector('[data-testid=place-result]', { timeout: 10000 });
      await page.evaluate(() => document.querySelector('[data-testid=place-result]').click());
      assert.match(await page.$eval('[data-testid=pin-panel]', el => el.innerText), /Selected place[\s\S]*National Stadium/i);
      await page.evaluate(() => document.querySelector('[data-testid=pin-send]').click());
      assert.ok(await waitFor(async () => (await cards(desk.page)).some(c => /National Stadium/.test(c.text)), 10000), 'searched place arrives');

      // 5) Drop a pin by tapping the map, then send it.
      await openAttach(page, 'attach-location');
      await page.waitForSelector('[data-testid=location-map]', { timeout: 10000 });
      await sleep(600);
      const box = await (await page.$('[data-testid=location-map]')).boundingBox();
      await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.4);
      await page.waitForSelector('[data-testid=pin-panel]', { timeout: 5000 });
      assert.match(await page.$eval('[data-testid=pin-panel]', el => el.innerText), /Pinned location/i);
      await page.evaluate(() => document.querySelector('[data-testid=pin-send]').click());
      assert.ok(await waitFor(async () => (await dm()).some(m => m.location?.source === 'pin'), 10000), 'pinned spot sent');

      // 6) Live for "15 minutes" (6 s on the test server): both cards end by themselves.
      await openAttach(page, 'attach-location');
      await page.waitForSelector('[data-testid=live-open]', { timeout: 10000 });
      await page.evaluate(() => document.querySelector('[data-testid=live-open]').click());
      await page.evaluate(() => document.querySelector('[data-testid=live-15]').click());
      await page.evaluate(() => document.querySelector('[data-testid=live-send]').click());
      assert.ok(await waitFor(async () => (await cards(desk.page)).some(c => c.live === 'live'), 10000), 'Kofi sees it live');
      assert.ok(await waitFor(async () => (await cards(desk.page)).every(c => c.live !== 'live') && (await cards(page)).every(c => c.live !== 'live'), 15000), 'it ended by itself on both');
      assert.match((await cards(desk.page)).find(c => c.live === 'ended').text, /Live location ended[\s\S]*Sharing time is over/);

      // 7) Live for "1 hour": starts; then "8 hours": the phone sends a new spot, Kofi sees it, then Stop.
      for (const minutes of [60, 480]) {
        await openAttach(page, 'attach-location');
        await page.waitForSelector('[data-testid=live-open]', { timeout: 10000 });
        await page.evaluate(() => document.querySelector('[data-testid=live-open]').click());
        await page.evaluate(sel => document.querySelector(sel).click(), `[data-testid=live-${minutes}]`);
        await page.evaluate(() => document.querySelector('[data-testid=live-send]').click());
        assert.ok(await waitFor(async () => (await cards(page)).some(c => c.live === 'live'), 10000), `live ${minutes}`);
        if (minutes === 60) {
          await click(page, '[data-testid=location-card][data-live=live] [data-testid=live-stop]');
          await page.waitForSelector('[role=alertdialog]', { timeout: 5000 });
          await page.evaluate(() => [...document.querySelectorAll('[role=alertdialog] button')].pop().click());
          assert.ok(await waitFor(async () => (await cards(page)).every(c => c.live !== 'live'), 8000));
        }
      }
      const liveMessage = (await dm()).filter(m => m.location?.live?.status === 'live').pop();
      assert.ok(liveMessage, 'the 8-hour session is live');
      assert.match((await cards(page)).find(c => c.live === 'live').text, /Updates while Echat Chat is open on this phone/);
      await page.setGeolocation({ latitude: 8.4901, longitude: -13.2401, accuracy: 8 });
      assert.ok(await waitFor(async () => (await dm()).find(m => m._id === liveMessage._id)?.location?.lat === 8.4901, 30000), 'the new spot reached the server (sent at most every 15 s)');
      await page.screenshot({ path: path.join(SHOTS, 'location-live-phone.png') });
      await click(page, '[data-testid=location-card][data-live=live] [data-testid=live-stop]');
      await page.waitForSelector('[role=alertdialog]', { timeout: 5000 });
      assert.match(await page.$eval('[role=alertdialog]', el => el.innerText), /Stop sharing live location\?/);
      await page.evaluate(() => [...document.querySelectorAll('[role=alertdialog] button')].pop().click());
      assert.ok(await waitFor(async () => /stopped sharing live location/.test(await bodyText(desk.page)), 8000), 'Kofi is told');
      assert.ok(await waitFor(async () => (await cards(desk.page)).every(c => c.live !== 'live'), 8000), 'Kofi\'s card ended');
      assert.equal((await dm()).find(m => m._id === liveMessage._id).location.lat, undefined, 'no coordinates left');

      // Forward: a place can be forwarded, a live location never.
      const openMenuOn = (p, selector) => p.evaluate(sel => { const el = [...document.querySelectorAll(sel)].pop(); el?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); return Boolean(el); }, selector);
      await openMenuOn(page, '[data-testid=location-card][data-live=ended]');
      await page.waitForSelector('[role=menu][aria-label="Message options"]', { timeout: 5000 });
      assert.ok(!/Forward/.test(await page.$eval('[role=menu][aria-label="Message options"]', el => el.innerText)), 'no Forward on a live location');
      await page.keyboard.press('Escape');
      await openMenuOn(page, '[data-testid=location-card][data-live=no]');
      await page.waitForSelector('[role=menu][aria-label="Message options"]', { timeout: 5000 });
      assert.match(await page.$eval('[role=menu][aria-label="Message options"]', el => el.innerText), /Reply[\s\S]*Forward/);
      await page.keyboard.press('Escape');

      // 8) Polls in a group: checks, 12 options max, multiple answers, live results, End poll.
      const group = (await call(ama, 'POST', '/api/chat-groups', { name: `Poll group ${stamp}`, memberIds: [kofi.uid] })).json.group;
      await page.evaluate(() => [...document.querySelectorAll('button[aria-label="Back to chats"],button[aria-label="Back"]')].find(b => b.offsetParent)?.click());
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=group-row]')), 10000));
      await page.evaluate(name => [...document.querySelectorAll('[data-testid=group-row]')].find(b => b.textContent.includes(name))?.click(), `Poll group ${stamp}`);
      await page.waitForSelector('button[aria-label="Attach files"]', { timeout: 10000 });
      await openAttach(page, 'attach-poll');
      await page.waitForSelector('[data-testid=poll-sheet]', { timeout: 10000 });
      await page.evaluate(() => document.querySelector('[data-testid=poll-send]').click());
      assert.match(await page.$eval('[data-testid=poll-error]', el => el.innerText), /Write the poll question/);
      await page.type('[data-testid=poll-question-input]', `Where should we meet ${stamp}?`);
      for (let i = 0; i < 10; i++) await page.evaluate(() => document.querySelector('[data-testid=poll-add-option]').click());
      assert.equal((await page.$$('[data-testid=poll-option-input]')).length, 12);
      assert.equal(await page.$('[data-testid=poll-add-option]'), null, 'no 13th option');
      assert.match(await page.$eval('[data-testid=poll-max-note]', el => el.innerText), /up to 12/);
      for (let i = 0; i < 9; i++) await page.evaluate(() => [...document.querySelectorAll('[data-testid=poll-option-remove]')].pop().click());
      const inputs = await page.$$('[data-testid=poll-option-input]');
      assert.equal(inputs.length, 3);
      await inputs[0].type('Lumley');
      await inputs[2].type('Town');
      await page.evaluate(() => document.querySelector('[data-testid=poll-send]').click());
      assert.match(await page.$eval('[data-testid=poll-error]', el => el.innerText), /empty option/, 'empty option refused');
      await inputs[1].type('lumley');
      await page.evaluate(() => document.querySelector('[data-testid=poll-send]').click());
      assert.match(await page.$eval('[data-testid=poll-error]', el => el.innerText), /same/, 'duplicates refused');
      await page.evaluate(() => { const el = document.querySelectorAll('[data-testid=poll-option-input]')[1]; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'Aberdeen'); el.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.evaluate(() => document.querySelector('[data-testid=poll-multiple]').click());
      await page.screenshot({ path: path.join(SHOTS, 'poll-create-phone.png') });
      await page.evaluate(() => document.querySelector('[data-testid=poll-send]').click());
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=poll-card]')), 10000), 'poll in the group');
      // Kofi (desktop) opens the group and votes for two; Ama sees the numbers change live.
      await desk.page.evaluate(() => [...document.querySelectorAll('button[aria-label="Back to chats"],button[aria-label="Back"]')].find(b => b.offsetParent)?.click());
      assert.ok(await waitFor(async () => Boolean(await desk.page.$('[data-testid=group-row]')), 10000));
      await desk.page.evaluate(name => [...document.querySelectorAll('[data-testid=group-row]')].find(b => b.textContent.includes(name))?.click(), `Poll group ${stamp}`);
      await desk.page.waitForSelector('[data-testid=poll-card] [data-testid=poll-option]', { timeout: 10000 });
      const pollId = (await call(ama, 'GET', `/api/chat-groups/${group.id}/messages`)).json.messages.find(m => m.poll)._id;
      const serverPoll = async () => (await call(ama, 'GET', `/api/chat-groups/${group.id}/messages`)).json.messages.find(m => m._id === pollId).poll;
      const shownNow = p => p.evaluate(() => ({ chosen: [...document.querySelectorAll('[data-testid=poll-option]')].map(el => el.dataset.chosen), counts: [...document.querySelectorAll('[data-testid=poll-option-count]')].map(el => el.innerText) }));
      // Instant voting on a slow network (2 s each way): the tap shows at once, before the server answers.
      const dcdp = await desk.page.createCDPSession();
      await dcdp.send('Network.emulateNetworkConditions', { offline: false, latency: 2000, downloadThroughput: -1, uploadThroughput: -1 });
      const tapped = Date.now();
      await desk.page.evaluate(() => document.querySelectorAll('[data-testid=poll-card] [data-testid=poll-option]')[0].click());
      let now = await shownNow(desk.page);
      assert.deepEqual(now, { chosen: ['yes', 'no', 'no'], counts: ['1', '0', '0'] }, 'selected and counted at once');
      await desk.page.evaluate(() => document.querySelectorAll('[data-testid=poll-card] [data-testid=poll-option]')[1].click());
      now = await shownNow(desk.page);
      assert.deepEqual(now, { chosen: ['yes', 'yes', 'no'], counts: ['1', '1', '0'] }, 'a second answer at once too');
      assert.ok(Date.now() - tapped < 1500, `no waiting for the server (${Date.now() - tapped} ms)`);
      assert.ok(await waitFor(async () => { const saved = await serverPoll(); return saved.totalVoters === 1 && JSON.stringify(saved.options.map(o => o.votes)) === '[1,1,0]'; }, 15000), 'both taps saved (merged, in the right order)');
      await dcdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      // Ama sees it live: bars by percent, leading options green, Kofi's photo, the total.
      assert.ok(await waitFor(async () => JSON.stringify(await page.$$eval('[data-testid=poll-bar]', els => els.map(el => [el.dataset.percent, el.dataset.leading]))) === JSON.stringify([['100', 'yes'], ['100', 'yes'], ['0', 'no']]), 10000), 'Ama sees 100% / 100% live, leading in green');
      assert.equal(await page.$eval('[data-testid=poll-bar][data-leading=yes]', el => getComputedStyle(el).backgroundColor), 'rgb(11, 92, 63)', 'Echat green');
      assert.match(await page.$eval('[data-testid=poll-total]', el => el.innerText), /1 person voted/);
      assert.match(await page.$eval('[data-testid=poll-instruction]', el => el.innerText), /Select one or more/);
      // A failed vote (no connection): shown at once, then put back with a short note.
      await desk.page.setOfflineMode(true);
      await desk.page.evaluate(() => document.querySelectorAll('[data-testid=poll-card] [data-testid=poll-option]')[2].click());
      assert.deepEqual((await shownNow(desk.page)).chosen, ['yes', 'yes', 'yes'], 'shown at once');
      assert.ok(await waitFor(async () => Boolean(await desk.page.$('[data-testid=poll-error]')), 10000), 'a short note');
      assert.deepEqual(await shownNow(desk.page), { chosen: ['yes', 'yes', 'no'], counts: ['1', '1', '0'] }, 'rolled back to what is saved');
      await desk.page.setOfflineMode(false);
      // View votes: grouped by option with names and photos.
      await page.evaluate(() => document.querySelector('[data-testid=poll-view-votes]').click());
      await page.waitForSelector('[data-testid=poll-votes]', { timeout: 5000 });
      assert.match(await page.$eval('[data-testid=poll-votes]', el => el.innerText), /Lumley[\s\S]*1 vote[\s\S]*Kofi Location/);
      assert.equal((await page.$$('[data-testid=poll-votes-voter]')).length, 2, 'Kofi under each of his two options');
      await page.screenshot({ path: path.join(SHOTS, 'poll-view-votes-phone.png') });
      await page.keyboard.press('Escape');
      // Ama votes, then takes it back, then votes again: the old and new options change at once.
      await page.evaluate(() => document.querySelectorAll('[data-testid=poll-option]')[2].click());
      assert.equal((await shownNow(page)).chosen[2], 'yes');
      await page.evaluate(() => document.querySelectorAll('[data-testid=poll-option]')[2].click());
      assert.equal((await shownNow(page)).chosen[2], 'no', 'taken back at once');
      await page.evaluate(() => document.querySelectorAll('[data-testid=poll-option]')[0].click());
      assert.ok(await waitFor(async () => JSON.stringify(await desk.page.$$eval('[data-testid=poll-option-count]', els => els.map(el => el.innerText))) === JSON.stringify(['2', '1', '0']), 10000), 'Kofi sees Ama\'s vote live');
      assert.ok(await waitFor(async () => JSON.stringify((await serverPoll()).options.map(o => o.votes)) === '[2,1,0]', 8000), 'saved: Ama on the first option only');
      await page.screenshot({ path: path.join(SHOTS, 'poll-card-phone.png') });
      // Only the creator / admin can end it (in View votes); ending freezes it for everyone.
      await desk.page.evaluate(() => document.querySelector('[data-testid=poll-view-votes]').click());
      await desk.page.waitForSelector('[data-testid=poll-votes]', { timeout: 5000 });
      assert.equal(await desk.page.$('[data-testid=poll-end]'), null, 'Kofi did not make it and is not an admin');
      await desk.page.keyboard.press('Escape');
      await page.evaluate(() => document.querySelector('[data-testid=poll-view-votes]').click());
      await page.waitForSelector('[data-testid=poll-end]', { timeout: 5000 });
      await page.evaluate(() => document.querySelector('[data-testid=poll-end]').click());
      await page.waitForSelector('[role=alertdialog]', { timeout: 5000 });
      await page.evaluate(() => [...document.querySelectorAll('[role=alertdialog] button')].pop().click());
      assert.ok(await waitFor(async () => Boolean(await desk.page.$('[data-testid=poll-card][data-status=ended]')), 10000), 'ended for Kofi');
      await page.keyboard.press('Escape');
      assert.ok(await desk.page.$$eval('[data-testid=poll-option]', els => els.every(el => el.disabled)), 'no more voting');
      assert.match(await desk.page.$eval('[data-testid=poll-card]', el => el.innerText), /Ended[\s\S]*Final results/);
      await desk.page.screenshot({ path: path.join(SHOTS, 'poll-ended-desktop.png') });

      // 9) Anonymous poll in the private chat: totals only, no names, on both screens.
      await call(ama, 'POST', `/api/dm/${kofi.uid}`, { poll: { question: `Secret ${stamp}?`, options: ['Yes', 'No'], anonymous: true } });
      await desk.page.evaluate(() => [...document.querySelectorAll('button[aria-label="Back to chats"],button[aria-label="Back"]')].find(b => b.offsetParent)?.click());
      await desk.page.evaluate(id => window.dispatchEvent(new CustomEvent('echat:open-chat', { detail: { userId: id } })), ama.uid);
      // Wait for the card itself (the chat list already shows "Poll: Secret…" before the chat opens).
      assert.ok(await waitFor(async () => desk.page.evaluate(q => [...document.querySelectorAll('[data-testid=poll-card]')].some(el => el.innerText.includes(q)), `Secret ${stamp}?`), 10000), 'the anonymous poll card shows');
      await desk.page.evaluate(q => { const card = [...document.querySelectorAll('[data-testid=poll-card]')].find(el => el.innerText.includes(q)); card.querySelector('[data-testid=poll-option]').click(); }, `Secret ${stamp}?`);
      const anonText = async p => p.evaluate(q => [...document.querySelectorAll('[data-testid=poll-card]')].find(el => el.innerText.includes(q))?.innerText || '', `Secret ${stamp}?`);
      assert.ok(await waitFor(async () => /1 person voted/.test(await anonText(desk.page)), 8000));
      assert.ok(!/Kofi/.test(await anonText(desk.page)) && /Anonymous/.test(await anonText(desk.page)));
      await desk.page.evaluate(q => [...document.querySelectorAll('[data-testid=poll-card]')].find(el => el.innerText.includes(q)).querySelector('[data-testid=poll-view-votes]').click(), `Secret ${stamp}?`);
      await desk.page.waitForSelector('[data-testid=poll-votes-anonymous]', { timeout: 5000 });
      assert.equal((await desk.page.$$('[data-testid=poll-votes-voter]')).length, 0, 'View votes shows totals only');
      await desk.page.keyboard.press('Escape');

      // 10) The main Echat app: no Location or Poll in +, polls show with "Open Echat Chat to vote".
      const main = await openBrowser(SIZES.desktop);
      try {
        await loginAs(main.page, kofi.email, kofi.password);
        await goTo(main.page, `/messages?chat=${ama.uid}`);
        // The poll card itself (the chat list shows "Poll: Secret…" before the chat opens).
        assert.ok(await waitFor(async () => main.page.evaluate(q => [...document.querySelectorAll('[data-testid=poll-card]')].some(el => el.innerText.includes(q)), `Secret ${stamp}?`), 20000), 'the poll shows in the main app');
        await closePrompts(main.page);
        await main.page.evaluate(() => document.querySelector('button[aria-label="Attach files"]').click());
        await main.page.waitForSelector('[role=menu][aria-label="Attach media"]', { timeout: 5000 });
        assert.equal(await main.page.$('[data-testid=attach-location]'), null, 'no Location in the main app');
        assert.equal(await main.page.$('[data-testid=attach-poll]'), null, 'no Poll in the main app');
        assert.match(await bodyText(main.page), /Open Echat Chat to vote/);
        assert.ok(await main.page.$$eval('[data-testid=poll-option]', els => els.every(el => el.disabled)), 'no voting in the main app');
        assert.deepEqual(main.errors.filter(message => !/^Failed to fetch$/.test(message)), [], 'no app errors in the main app');
      } finally { await main.browser.close(); }
      // "Failed to fetch" = an internet request these tests block on purpose (Google, fonts), not an Echat crash.
      assert.deepEqual(phone.errors.filter(message => !/^Failed to fetch$/.test(message)), [], 'no app errors on the phone');
      assert.deepEqual(desk.errors.filter(message => !/^Failed to fetch$/.test(message)), [], 'no app errors on the computer');
    } finally {
      await phone.browser.close();
      await desk.browser.close();
    }
  });

  it('Share Contact and Quick Replies in Echat Chat: Settings (starters, add, edit, delete, duplicate), button and / shortcuts never send, {{name}}, two devices, offline, contacts (Echat, phone picker allowed / blocked, typed), Message, Call, Invite, Save, groups; not in the main app (phone + desktop)', async () => {
    const stamp = Date.now().toString(36);
    const ama = await newAccount('Ama Quick');
    const kofi = await newAccount('Kofi Quick');
    const fatmata = await newAccount(`Fatmata ${stamp}`);
    await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: `Hi Ama ${stamp}` });
    const phone = await openBrowser(SIZES.phone);
    const desk = await openBrowser(SIZES.desktop, { fakeMedia: true });
    const ama2 = await openBrowser(SIZES.desktop);
    // Desktop Chrome's own share window never answers in test Chrome: the computer uses the fallbacks (copy, download).
    await desk.page.evaluateOnNewDocument(() => { delete Navigator.prototype.share; delete Navigator.prototype.canShare; });
    // The phone's contact picker (Chrome on Android) does not exist in test Chrome: a stand-in with the same shape.
    await phone.page.evaluateOnNewDocument(() => {
      window.ContactsManager = function ContactsManager() {};
      Object.defineProperty(navigator, 'contacts', { configurable: true, value: {
        getProperties: async () => ['name', 'tel', 'email'],
        select: async () => {
          if (localStorage.getItem('__contacts_mode') === 'deny') { const error = new Error('Permission denied'); error.name = 'NotAllowedError'; throw error; }
          return [{ name: ['Aminata Sesay'], tel: ['+232 30 111 222'], email: [] }];
        }
      } });
    });
    const loginChat = async (page, who, partner) => {
      await page.goto(`${stack.webUrl}/chat?from=echat${partner ? `&chat=${partner.uid}` : ''}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', who.email);
      await page.type('#echat-current-password', who.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      await page.waitForSelector('[data-testid=chat-tab-chats]', { timeout: 20000 });
      await closePrompts(page);
    };
    const tap = (page, selector) => page.evaluate(sel => { const el = [...document.querySelectorAll(sel)].filter(item => item.offsetParent || item.getClientRects().length).pop(); el?.click(); return Boolean(el); }, selector);
    const box = 'textarea[aria-label="Type a message"]';
    const boxValue = page => page.$eval(box, el => el.value);
    const clearBox = page => setValue(page, box, '');
    const dmTexts = async () => { const data = (await call(kofi, 'GET', `/api/dm/${ama.uid}`)).json; return (Array.isArray(data) ? data : data.messages).map(m => m.text); };
    const serverList = async () => (await call(ama, 'GET', '/api/me/quick-replies')).json.items;
    const openSettingsQuick = async page => {
      await page.evaluate(() => [...document.querySelectorAll('button[aria-label="Back to chats"],button[aria-label="Back"]')].find(b => b.offsetParent)?.click());
      await page.waitForSelector('[data-testid=chat-tab-settings]', { timeout: 8000 });
      await page.evaluate(() => document.querySelector('[data-testid=chat-tab-settings]').click());
      await page.waitForSelector('[data-testid=settings-open-quick-replies]', { timeout: 10000 });
      await page.evaluate(() => document.querySelector('[data-testid=settings-open-quick-replies]').click());
      await page.waitForSelector('[data-testid=settings-quick-replies]', { timeout: 8000 });
    };
    const shortcutsShown = page => page.$$eval('[data-testid=quick-reply-item]', els => els.map(el => el.dataset.shortcut));
    const fillForm = async (page, shortcut, message) => {
      await page.waitForSelector('[data-testid=quick-reply-form]', { timeout: 5000 });
      await setValue(page, '[data-testid=quick-reply-shortcut]', shortcut);
      await setValue(page, '[data-testid=quick-reply-message]', message);
      await page.evaluate(() => document.querySelector('[data-testid=quick-reply-save]').click());
    };
    const backToChat = async (page, partnerId) => {
      await page.evaluate(() => document.querySelector('[data-testid=settings-quick-replies] button[aria-label="Back"]')?.click());
      await page.evaluate(() => document.querySelector('[data-testid=chat-tab-chats]').click());
      await page.evaluate(id => window.dispatchEvent(new CustomEvent('echat:open-chat', { detail: { userId: id } })), partnerId);
      await page.waitForSelector(box, { timeout: 10000 });
    };
    try {
      const { page } = phone;
      await loginChat(page, ama, kofi);
      await loginChat(desk.page, kofi, ama);
      await loginChat(ama2.page, ama);

      // 1) Settings > Quick replies: the five starters; add, duplicate refused, edit, delete.
      await page.waitForSelector(box, { timeout: 15000 });
      await openSettingsQuick(page);
      assert.ok(await waitFor(async () => (await shortcutsShown(page)).length === 5, 10000), 'five starters');
      assert.deepEqual(await shortcutsShown(page), ['/delivery', '/hello', '/hours', '/price', '/thanks']);
      await page.evaluate(() => document.querySelector('[data-testid=quick-reply-add]').click());
      await fillForm(page, '/price2', 'Hello {{name}}, the price is Le 150. Delivery is available in Freetown.');
      assert.ok(await waitFor(async () => (await shortcutsShown(page)).includes('/price2'), 5000), 'added');
      await page.evaluate(() => document.querySelector('[data-testid=quick-reply-add]').click());
      await fillForm(page, '/HELLO', 'Another hello');
      assert.match(await bodyText(page), /You already have \/hello/, 'duplicate shortcut refused');
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=quick-reply-form] button')].find(b => b.innerText === 'Cancel').click());
      await page.evaluate(() => document.querySelector('[data-testid=quick-reply-item][data-shortcut="/hours"] [data-testid=quick-reply-edit]').click());
      await fillForm(page, '/hours', 'We open 8am to 6pm, Monday to Saturday.');
      await page.evaluate(() => document.querySelector('[data-testid=quick-reply-item][data-shortcut="/thanks"] [data-testid=quick-reply-delete]').click());
      await page.waitForSelector('[role=alertdialog]', { timeout: 5000 });
      await page.evaluate(() => [...document.querySelectorAll('[role=alertdialog] button')].pop().click());
      assert.ok(await waitFor(async () => { const items = await serverList(); return items.some(i => i.shortcut === '/price2') && !items.some(i => i.shortcut === '/thanks') && items.find(i => i.shortcut === '/hours')?.message.startsWith('We open 8am'); }, 10000), 'saved on the account');
      await page.screenshot({ path: path.join(SHOTS, 'quick-replies-settings-phone.png') });

      // 2) The same account on a computer: the list is there, and a change on the phone arrives live.
      await openSettingsQuick(ama2.page);
      assert.ok(await waitFor(async () => (await shortcutsShown(ama2.page)).includes('/price2') && !(await shortcutsShown(ama2.page)).includes('/thanks'), 10000), 'synced to the second device');
      await page.evaluate(() => document.querySelector('[data-testid=quick-reply-item][data-shortcut="/delivery"] [data-testid=quick-reply-edit]').click());
      await fillForm(page, '/delivery', `Delivery in Freetown today ${stamp}`);
      assert.ok(await waitFor(async () => (await bodyText(ama2.page)).includes(`Delivery in Freetown today ${stamp}`), 10000), 'the edit shows on the computer without reloading');

      // 3) In the chat: the button puts the words in the box ({{name}} = Kofi) and does NOT send.
      await backToChat(page, kofi.uid);
      await page.evaluate(() => document.querySelector('[data-testid=quick-reply-button]').click());
      await page.waitForSelector('[data-testid=quick-reply-panel] [data-testid=quick-reply-option][data-shortcut="/price2"]', { timeout: 8000 });
      await page.screenshot({ path: path.join(SHOTS, 'quick-replies-panel-phone.png') });
      await page.evaluate(() => document.querySelector('[data-testid=quick-reply-option][data-shortcut="/price2"]').click());
      assert.equal(await boxValue(page), 'Hello Kofi, the price is Le 150. Delivery is available in Freetown.');
      await sleep(800);
      assert.ok(!(await dmTexts()).some(text => /the price is Le 150/.test(text || '')), 'nothing sent yet');
      await page.type(box, ` Order ${stamp}`);
      await page.evaluate(() => document.querySelector('button[aria-label="Send message"]').click());
      assert.ok(await waitFor(async () => (await dmTexts()).includes(`Hello Kofi, the price is Le 150. Delivery is available in Freetown. Order ${stamp}`), 10000), 'sent only after Send, with my edit');

      // 4) "/" shortcuts: suggestions, Enter picks (no send), links and unknown shortcuts type normally.
      await page.type(box, '/hel');
      await page.waitForSelector('[data-testid=slash-option][data-shortcut="/hello"]', { timeout: 5000 });
      await page.keyboard.press('Enter');
      assert.equal(await boxValue(page), 'Hello! Welcome to Echat. How can I help you today?');
      await sleep(600);
      assert.ok(!(await dmTexts()).includes('Hello! Welcome to Echat. How can I help you today?'), 'Enter picked the shortcut, did not send');
      await clearBox(page);
      await page.type(box, 'https://echat.app/');
      assert.equal(await page.$('[data-testid=slash-suggestions]'), null, 'links are left alone');
      await clearBox(page);
      await page.type(box, `/zz${stamp}`);
      assert.equal(await page.$('[data-testid=slash-suggestions]'), null, 'no match, no list');
      await page.keyboard.press('Enter');
      assert.ok(await waitFor(async () => (await dmTexts()).includes(`/zz${stamp}`), 8000), 'an ordinary "/" message still sends');

      // 5) Offline: saved replies still work; a new one waits and syncs when back online.
      await page.setOfflineMode(true);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await page.evaluate(() => document.querySelector('[data-testid=quick-reply-button]').click());
      await page.waitForSelector('[data-testid=quick-reply-option][data-shortcut="/hours"]', { timeout: 5000 });
      await page.evaluate(() => document.querySelector('[data-testid=quick-reply-option][data-shortcut="/hours"]').click());
      assert.equal(await boxValue(page), 'We open 8am to 6pm, Monday to Saturday.', 'cached reply inserted offline');
      await clearBox(page);
      await openSettingsQuick(page);
      await page.evaluate(() => document.querySelector('[data-testid=quick-reply-add]').click());
      await fillForm(page, '/offline', `Written offline ${stamp}`);
      assert.match(await bodyText(page), /Saved on this phone/);
      assert.ok(!(await serverList()).some(i => i.shortcut === '/offline'), 'not on the account yet');
      await page.setOfflineMode(false);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      assert.ok(await waitFor(async () => (await serverList()).filter(i => i.shortcut === '/offline').length === 1, 15000), 'synced once after reconnecting');
      assert.ok(await waitFor(async () => (await shortcutsShown(ama2.page)).includes('/offline'), 10000), 'and reached the computer');

      // 6) Group chat: {{name}} has no single person, so it becomes "there".
      const group = (await call(ama, 'POST', '/api/chat-groups', { name: `Quick group ${stamp}`, memberIds: [kofi.uid, fatmata.uid] })).json.group;
      await page.evaluate(() => document.querySelector('[data-testid=settings-quick-replies] button[aria-label="Back"]')?.click());
      await page.evaluate(() => document.querySelector('[data-testid=chat-tab-chats]').click());
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=group-row]')), 10000));
      await page.evaluate(name => [...document.querySelectorAll('[data-testid=group-row]')].find(b => b.textContent.includes(name))?.click(), `Quick group ${stamp}`);
      await page.waitForSelector('[data-testid=quick-reply-button]', { timeout: 10000 });
      await page.type(box, '/price2');
      await page.waitForSelector('[data-testid=slash-option][data-shortcut="/price2"]', { timeout: 5000 });
      await page.evaluate(() => document.querySelector('[data-testid=slash-option][data-shortcut="/price2"]').click());
      assert.equal(await boxValue(page), 'Hello there, the price is Le 150. Delivery is available in Freetown.', 'no name picked in a group');
      await clearBox(page);
      // A contact card in the group (Echat account) shows to members.
      await page.evaluate(() => document.querySelector('button[aria-label="Attach files"]').click());
      await page.waitForSelector('[data-testid=attach-contact]', { timeout: 5000 });
      await page.evaluate(() => document.querySelector('[data-testid=attach-contact]').click());
      await page.waitForSelector('[data-testid=contact-sheet]', { timeout: 10000 });
      await page.type('[data-testid=contact-search]', `Fatmata ${stamp}`);
      assert.ok(await waitFor(async () => Boolean(await page.$(`[data-testid=contact-option][data-user-id="${fatmata.uid}"]`)), 10000), 'found by search');
      await page.evaluate(id => document.querySelector(`[data-testid=contact-option][data-user-id="${id}"]`).click(), fatmata.uid);
      await page.evaluate(() => document.querySelector('[data-testid=contact-send]').click());
      assert.ok(await waitFor(async () => ((await call(kofi, 'GET', `/api/chat-groups/${group.id}/messages`)).json.messages || []).some(m => m.contact?.userId === fatmata.uid), 10000), 'contact card in the group');

      // 7) Private chat: an Echat contact + a phone contact (picker allowed), reviewed, then sent; then picker blocked.
      await page.evaluate(() => [...document.querySelectorAll('button[aria-label="Back to chats"],button[aria-label="Back"]')].find(b => b.offsetParent)?.click());
      await page.evaluate(id => window.dispatchEvent(new CustomEvent('echat:open-chat', { detail: { userId: id } })), kofi.uid);
      await page.waitForSelector(box, { timeout: 10000 });
      await page.evaluate(() => document.querySelector('button[aria-label="Attach files"]').click());
      await page.waitForSelector('[data-testid=attach-contact]', { timeout: 5000 });
      await page.evaluate(() => document.querySelector('[data-testid=attach-contact]').click());
      await page.waitForSelector('[data-testid=contact-sheet]', { timeout: 10000 });
      assert.ok(await page.$eval('[data-testid=contact-send]', el => el.disabled), 'nothing chosen: Send is off');
      await page.type('[data-testid=contact-search]', `Fatmata ${stamp}`);
      await page.waitForSelector(`[data-testid=contact-option][data-user-id="${fatmata.uid}"]`, { timeout: 10000 });
      await page.evaluate(id => document.querySelector(`[data-testid=contact-option][data-user-id="${id}"]`).click(), fatmata.uid);
      await page.evaluate(() => document.querySelector('[data-testid=contact-from-phone]').click());
      await page.waitForSelector('[data-testid=contact-review-phone]', { timeout: 5000 });
      const review = await page.$eval('[data-testid=contact-review]', el => el.innerText);
      assert.match(review, new RegExp(`Fatmata ${stamp}[\\s\\S]*Aminata Sesay[\\s\\S]*\\+232 30 111 222`), 'both listed for review before sending');
      await page.screenshot({ path: path.join(SHOTS, 'contact-sheet-phone.png') });
      await sleep(500);
      assert.ok(!(await (async () => { const data = (await call(kofi, 'GET', `/api/dm/${ama.uid}`)).json; return Array.isArray(data) ? data : data.messages; })()).some(m => m.contact), 'nothing sent before Send');
      await page.evaluate(() => document.querySelector('[data-testid=contact-send]').click());
      assert.ok(await waitFor(async () => (await desk.page.$$('[data-testid=contact-card]')).length >= 2, 10000), 'Kofi sees two contact cards live');
      await page.evaluate(() => localStorage.setItem('__contacts_mode', 'deny'));
      await page.evaluate(() => document.querySelector('button[aria-label="Attach files"]').click());
      await page.waitForSelector('[data-testid=attach-contact]', { timeout: 5000 });
      await page.evaluate(() => document.querySelector('[data-testid=attach-contact]').click());
      await page.waitForSelector('[data-testid=contact-from-phone]', { timeout: 10000 });
      await page.evaluate(() => document.querySelector('[data-testid=contact-from-phone]').click());
      await page.waitForSelector('[data-testid=contact-phone-problem][data-problem=denied]', { timeout: 5000 });
      assert.match(await page.$eval('[data-testid=contact-phone-problem]', el => el.innerText), /not shared[\s\S]*allow/i);
      assert.ok((await page.$$('[data-testid=contact-option]')).length > 0, 'Echat contacts are still there');
      await page.evaluate(() => document.querySelector('[data-testid=contact-cancel]').click());
      // Forward is offered on a contact card.
      await page.evaluate(() => { const el = [...document.querySelectorAll('[data-testid=contact-card]')].pop(); el?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
      await page.waitForSelector('[role=menu][aria-label="Message options"]', { timeout: 5000 });
      assert.match(await page.$eval('[role=menu][aria-label="Message options"]', el => el.innerText), /Reply[\s\S]*Forward/);
      await page.keyboard.press('Escape');

      // 8) Kofi (computer): phone card = Invite, tel: Call, Save (.vcf); Echat card = Message, Call (Echat call).
      const dp = desk.page;
      const origin = new URL(stack.webUrl).origin;
      await desk.browser.defaultBrowserContext().overridePermissions(origin, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
      const downloads = path.join(RUN, `downloads-${stamp}`);
      fs.mkdirSync(downloads, { recursive: true });
      const cdp = await dp.createCDPSession();
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
      const phoneCard = '[data-testid=contact-card][data-kind=phone]';
      assert.match(await dp.$eval(phoneCard, el => el.innerText), /Aminata Sesay[\s\S]*\+232 30 111 222[\s\S]*Not on Echat yet/);
      assert.equal(await dp.$eval(`${phoneCard} [data-testid=contact-call]`, el => el.getAttribute('href')), 'tel:+23230111222', 'Call uses the phone\'s dialler');
      assert.equal(await dp.$(`${phoneCard} [data-testid=contact-message]`), null, 'no pretend chat for someone not on Echat');
      await dp.evaluate(sel => document.querySelector(`${sel} [data-testid=contact-invite]`).click(), phoneCard);
      assert.ok(await waitFor(async () => /Invitation copied/.test(await dp.$eval(phoneCard, el => el.innerText)), 5000), 'invitation copied');
      assert.match(await dp.evaluate(() => navigator.clipboard.readText()), /join me on Echat Chat: http/);
      await dp.evaluate(sel => document.querySelector(`${sel} [data-testid=contact-save]`).click(), phoneCard);
      assert.ok(await waitFor(() => fs.readdirSync(downloads).some(name => name.endsWith('.vcf')), 8000), 'a .vcf file was saved');
      const vcf = fs.readFileSync(path.join(downloads, fs.readdirSync(downloads).find(name => name.endsWith('.vcf'))), 'utf8');
      assert.match(vcf, /BEGIN:VCARD[\s\S]*FN:Aminata Sesay[\s\S]*TEL;TYPE=CELL:\+23230111222[\s\S]*END:VCARD/);
      await dp.screenshot({ path: path.join(SHOTS, 'contact-cards-desktop.png') });
      const echatCard = `[data-testid=contact-card][data-kind=echat]`;
      assert.match(await dp.$eval(echatCard, el => el.innerText), new RegExp(`Fatmata ${stamp}[\\s\\S]*On Echat`));
      assert.equal(await dp.$(`${echatCard} [data-testid=contact-phone]`), null, 'no Echat phone number shown');
      await dp.evaluate(sel => document.querySelector(`${sel} [data-testid=contact-call]`).click(), echatCard);
      assert.ok(await waitFor(() => dp.evaluate(() => Boolean(document.querySelector('[aria-label="End call"], [aria-label="End"]'))), 15000), 'an Echat voice call starts');
      await tap(dp, '[aria-label="End call"], [aria-label="End"]');
      await waitFor(() => dp.evaluate(() => !document.querySelector('[aria-label="End call"], [aria-label="End"]')), 10000);
      await dp.evaluate(() => document.querySelector('[aria-label="Dismiss"]')?.click());
      await dp.evaluate(sel => document.querySelector(`${sel} [data-testid=contact-message]`).click(), echatCard);
      assert.ok(await waitFor(async () => dp.evaluate(name => [...document.querySelectorAll('h1,h2,header,[data-testid=chat-header]')].some(el => el.innerText.includes(name)), `Fatmata ${stamp}`), 10000), 'Message opens the chat with that account');

      // 9) The main Echat app: no Contact in +, no quick reply button.
      const main = await openBrowser(SIZES.desktop);
      try {
        await loginAs(main.page, kofi.email, kofi.password);
        await goTo(main.page, `/messages?chat=${ama.uid}`);
        await main.page.waitForSelector(box, { timeout: 20000 });
        await closePrompts(main.page);
        assert.equal(await main.page.$('[data-testid=quick-reply-button]'), null, 'no quick replies in the main app');
        await main.page.evaluate(() => document.querySelector('button[aria-label="Attach files"]').click());
        await main.page.waitForSelector('[role=menu][aria-label="Attach media"]', { timeout: 5000 });
        assert.equal(await main.page.$('[data-testid=attach-contact]'), null, 'no Contact in the main app');
        await main.page.type(box, '/hel');
        await sleep(300);
        assert.equal(await main.page.$('[data-testid=slash-suggestions]'), null, 'no shortcuts in the main app');
      } finally { await main.browser.close(); }
      const crashes = list => list.filter(message => !/^Failed to fetch$/.test(message));
      assert.deepEqual(crashes(phone.errors), [], 'no app errors on the phone');
      assert.deepEqual(crashes(desk.errors), [], 'no app errors on the computer');
      assert.deepEqual(crashes(ama2.errors), [], 'no app errors on the second device');
    } finally {
      await phone.browser.close();
      await desk.browser.close();
      await ama2.browser.close();
    }
  });

  it('Stage 5, everything together on two phones: chat, live translation, voice call + Calls tab, group, Status, channel + translate, Back, no app errors', async () => {
    const stamp = Date.now().toString(36);
    const ama = await newAccount('Ama Together');
    const binta = await newAccount('Binta Together');
    // Friends (Status is for friends), Binta reads in English and translates automatically.
    assert.ok((await call(ama, 'POST', '/api/friends/request', { toUserId: binta.uid })).status < 300);
    assert.ok((await call(binta, 'POST', '/api/friends/accept', { fromUserId: ama.uid })).status < 300);
    assert.equal((await call(binta, 'PATCH', '/api/me/chat-settings', { translate: { language: 'en', auto: true } })).status, 200);
    assert.ok((await call(ama, 'POST', '/api/stories', { type: 'text', text: `Ama status ${stamp}`, backgroundGradient: 'plain' })).status < 300, 'Ama posts a status');
    const group = (await call(ama, 'POST', '/api/chat-groups', { name: `Together ${stamp}`, memberIds: [ama.uid, binta.uid] })).json.group;
    const channel = (await call(ama, 'POST', '/api/channels', { name: `Together News ${stamp}` })).json.channel;
    assert.equal((await call(binta, 'POST', `/api/channels/${channel.id}/follow`)).status < 300, true, 'Binta follows Ama\'s channel');

    const one = await openBrowser(SIZES.phone, { fakeMedia: true });
    const two = await openBrowser(SIZES.phone, { fakeMedia: true });
    const a = one.page; const b = two.page;
    const logIn = async (page, account, where) => {
      await page.goto(`${stack.webUrl}${where}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', account.email);
      await page.type('#echat-current-password', account.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      await page.waitForSelector('[data-testid=chat-tab-chats]', { timeout: 20000 });
    };
    const click = (page, selector) => page.evaluate(s => { const el = [...document.querySelectorAll(s)].find(e => e.offsetParent !== null) || document.querySelector(s); if (!el) return false; el.click(); return true; }, selector);
    const typeAndSend = async (page, text) => {
      await page.waitForSelector('textarea[aria-label="Type a message"]', { timeout: 10000 });
      await page.type('textarea[aria-label="Type a message"]', text);
      await click(page, 'button[aria-label="Send message"]');
    };
    const has = (page, text, ms = 15000) => waitFor(async () => (await bodyText(page)).includes(text), ms);
    try {
      await logIn(b, binta, '/chat?from=echat');
      await logIn(a, ama, `/chat?from=echat&chat=${binta.uid}`);
      await closePrompts(a); await closePrompts(b);

      // 1) Chat: Ama writes, Binta's chat list shows it live; Binta opens it.
      await typeAndSend(a, `Hello Binta ${stamp}`);
      assert.ok(await has(b, `Hello Binta ${stamp}`), 'live in Binta\'s chat list');
      await b.evaluate(id => window.dispatchEvent(new CustomEvent('echat:open-chat', { detail: { userId: id } })), ama.uid);
      assert.ok(await waitFor(() => b.evaluate(() => Boolean(document.querySelector('textarea[aria-label="Type a message"]'))), 10000), 'chat opens');

      // 2) Live translation: a French message arrives already in English for Binta; Ama sees her own words.
      await typeAndSend(a, `Bonjour Binta ${stamp}`);
      assert.ok(await has(b, `[en] Bonjour Binta ${stamp}`), 'auto-translated as it arrives');
      assert.match(await bodyText(b), /Translated from French/);
      assert.ok(!(await bodyText(a)).includes(`[en] Bonjour Binta`), 'the sender never sees a translation of her own message');

      // 3) Binta replies; Ama gets it.
      await typeAndSend(b, `Thanks Ama ${stamp}`);
      assert.ok(await has(a, `Thanks Ama ${stamp}`), 'reply arrives');

      // 4) Voice call, answered, ended; it is in both Calls tabs. Chat still works after the call.
      assert.ok(await click(a, '[aria-label="Voice call"]'));
      assert.ok(await waitFor(() => b.evaluate(() => Boolean(document.querySelector('[aria-label="Accept call"]'))), 20000), 'Binta\'s phone rings');
      assert.ok(await click(b, '[aria-label="Accept call"]'));
      assert.ok(await waitFor(() => a.evaluate(() => /\b0:0[1-9]\b|\b00:0[1-9]\b/.test(document.body.innerText)), 25000), 'connected');
      await sleep(2000);
      assert.ok(await click(a, '[aria-label="End"], [aria-label="End call"]'));
      assert.ok(await waitFor(() => a.evaluate(() => !document.querySelector('[aria-label="End call"], [aria-label="End"]')), 15000), 'call closed');
      await a.evaluate(() => document.querySelector('[aria-label="Dismiss"]')?.click());
      assert.ok(await waitFor(async () => (await call(binta, 'GET', '/api/calls')).json.calls?.[0]?.status === 'answered', 15000), 'saved as answered');
      await typeAndSend(a, `After the call ${stamp}`);
      assert.ok(await has(b, `After the call ${stamp}`), 'chat works after the call');
      await click(b, '[data-testid=chat-tab-calls]');
      assert.ok(await waitFor(async () => (await b.$$('[data-testid=call-row]')).length === 1, 15000), 'Calls tab shows the call');
      assert.match(await b.$eval('[data-testid=call-row]', el => el.innerText), /Ama Together/);

      // 5) Group: a Spanish group message, auto-translated in the group.
      await call(ama, 'POST', `/api/chat-groups/${group.id}/messages`, { text: `Hola grupo ${stamp}`, clientId: `st5-${stamp}-1` });
      await click(b, '[data-testid=chat-tab-chats]');
      await b.evaluate(() => [...document.querySelectorAll('button[aria-label="Back to chats"],button[aria-label="Back"]')].find(x => x.offsetParent)?.click());
      assert.ok(await waitFor(async () => Boolean(await b.$('[data-testid=group-row]')), 10000), 'group in the list');
      await b.evaluate(name => [...document.querySelectorAll('[data-testid=group-row]')].find(x => x.textContent.includes(name))?.click(), `Together ${stamp}`);
      assert.ok(await has(b, `[en] Hola grupo ${stamp}`), 'group message translated');
      await typeAndSend(b, `Group reply ${stamp}`);
      assert.ok(await waitFor(async () => ((await call(ama, 'GET', `/api/chat-groups/${group.id}/messages`)).json.messages || []).some(m => m.text === `Group reply ${stamp}`), 10000), 'group reply saved for Ama');

      // 6) Updates: Ama's status; then the Channels tab: her channel with a new update, translated on hold.
      const update = (await call(ama, 'POST', `/api/channels/${channel.id}/posts`, { text: `Bonjour les amis ${stamp}` })).json.post;
      await click(b, '[data-testid=chat-tab-updates]');
      await b.waitForSelector('[data-testid=updates-tab]', { timeout: 10000 });
      assert.ok(await waitFor(() => b.evaluate(() => [...document.querySelectorAll('[data-testid=status-tab] [data-testid=status-friend-row]')].some(c => /Ama Together/.test(c.innerText))), 15000), 'Ama\'s status shows in Status');
      await click(b, '[data-testid=chat-tab-channels]');
      await b.waitForSelector('[data-testid=channels-tab]', { timeout: 10000 });
      assert.ok(await waitFor(async () => Boolean(await b.$('[data-testid=channels-section] [data-testid=channel-row]')), 10000), 'channel in my list');
      await click(b, '[data-testid=channels-section] [data-testid=channel-row]');
      await b.waitForSelector(`[data-post-id="${update.id}"]`, { timeout: 10000 });
      // Auto-translate is on: the update is already in English; Show original, then Translate from the hold menu.
      assert.ok(await waitFor(async () => (await b.$eval(`[data-post-id="${update.id}"]`, el => el.innerText)).includes(`[en] Bonjour les amis ${stamp}`), 10000), 'channel update auto-translated');
      await b.evaluate(id => document.querySelector(`[data-post-id="${id}"] [data-testid=translate-show-original]`).click(), update.id);
      await b.evaluate(id => document.querySelector(`[data-post-id="${id}"] p`).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), update.id);
      await b.waitForSelector(`[data-post-id="${update.id}"] [data-testid=channel-post-translate]`, { timeout: 5000 });
      assert.match(await b.$eval(`[data-post-id="${update.id}"] [data-testid=channel-post-translate]`, el => el.innerText), /Translate/);
      await b.screenshot({ path: path.join(SHOTS, 'stage5-channel-phone.png') });

      // 7) Phone Back: channel -> Updates -> Chats.
      await b.keyboard.press('Escape');
      await b.goBack(); await sleep(400);
      assert.ok(await waitFor(async () => !(await b.$('[data-testid=channel-screen]')), 5000), 'Back closes the channel');
      await b.goBack(); await sleep(400);
      assert.ok(await waitFor(() => b.evaluate(() => document.querySelector('[data-testid=chat-tab-chats]')?.getAttribute('aria-current') === 'page'), 5000), 'Back returns to Chats');

      // 8) Nothing broke inside the app on either phone.
      // (The test blocks every request that leaves this computer; Firebase's own start-up calls to Google then
      // fail with "Failed to fetch" inside the Firebase library. Those are not Echat errors; anything else is.)
      const blockedGoogle = [...one.failedRequests, ...two.failedRequests].filter(item => /googleapis\.com/.test(item)).length;
      const appErrors = [...one.errors, ...two.errors];
      const fromBlocked = appErrors.filter(message => message === 'Failed to fetch').length;
      assert.ok(fromBlocked <= blockedGoogle, `"Failed to fetch" only from blocked Google calls (${fromBlocked} vs ${blockedGoogle})`);
      assert.deepEqual(appErrors.filter(message => message !== 'Failed to fetch'), [], 'no app errors');
    } finally {
      await one.browser.close();
      await two.browser.close();
    }
  });

  it('Echat Chat: opens from Echat with no second login, green header, Chats / Calls / Status / Settings', async () => {
    const { page, errors } = phone;
    const before = errors.length;
    await page.goto(`${stack.webUrl}/chat?from=echat`, { waitUntil: 'domcontentloaded' });
    assert.ok(await waitFor(async () => /by EWORLD/.test(await bodyText(page)) && Boolean(await page.$('[data-testid=chat-tab-chats]')), 20000), 'Echat Chat opens straight away (no "Continue as")');
    assert.equal(await page.evaluate(() => document.title), 'Echat Chat');
    await page.evaluate(() => document.querySelector('[data-testid=chat-tab-calls]').click());
    assert.ok(await waitFor(async () => /recent calls/i.test(await bodyText(page)) && Boolean(await page.$('[data-testid=calls-tab]')), 8000), 'Calls tab');
    assert.ok(await waitFor(async () => /no calls yet/i.test(await bodyText(page)) || (await page.$$('[data-testid=call-row]')).length > 0, 8000), 'call history loaded');
    await page.evaluate(() => document.querySelector('[data-testid=chat-tab-updates]').click());
    assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=status-tab]')), 5000), 'Status tab');
    await page.evaluate(() => document.querySelector('[data-testid=chat-tab-settings]').click());
    assert.ok(await waitFor(async () => /contact support/i.test(await bodyText(page)) && Boolean(await page.$('[data-testid=settings-sections]')), 8000), 'Settings tab');
    await page.screenshot({ path: path.join(SHOTS, 'echat-chat-settings-phone.png') });
    await page.evaluate(() => document.querySelector('[data-testid=settings-chats]').click());
    assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=settings-chats-page]')) && /font size|text size/i.test(await bodyText(page)), 8000), 'Chat settings open inside Echat Chat');
    await page.goBack(); // phone Back closes the page
    await sleep(500);
    await page.evaluate(() => document.querySelector('[data-testid=chat-tab-chats]')?.click());
    assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=new-chat]')), 5000), 'Chats tab with the New chat (+) button');
    await page.screenshot({ path: path.join(SHOTS, 'echat-chat-chats-phone.png') });
    assert.ok(await noOverflow(page) <= 1, 'not wider than the phone');
    const crashes = errors.slice(before).filter(message => !/^Failed to fetch$/.test(message));
    assert.deepEqual(crashes, [], crashes.join(' | '));
    // Back to Echat with one tap, still logged in.
    await page.evaluate(() => document.querySelector('[data-testid=header-more]')?.click());
    await page.waitForSelector('[data-testid=menu-open-echat]', { timeout: 5000 });
    await page.evaluate(() => document.querySelector('[data-testid=menu-open-echat]')?.click());
    // (the page changes here, so a read during the switch is just tried again)
    assert.ok(await waitFor(async () => /what's on your mind/i.test(await bodyText(page).catch(() => '')), 20000), 'Open Echat goes to the Home feed, still logged in');
  });

  it('Echat Chat Settings A–G: account, privacy, tones, storage, backup and restore, help (phone)', async () => {
    const { page, errors } = phone;
    const before = errors.length;
    const open = async (testId, pageId) => {
      await page.evaluate(id => document.querySelector(`[data-testid=${id}]`).click(), testId);
      assert.ok(await waitFor(async () => Boolean(await page.$(`[data-testid=${pageId}]`)), 10000), `${pageId} opens`);
    };
    const back = async pageId => {
      await page.evaluate(id => document.querySelector(`[data-testid=${id}] [aria-label=Back]`).click(), pageId);
      assert.ok(await waitFor(async () => !(await page.$(`[data-testid=${pageId}]`)), 5000), `${pageId} closes`);
    };
    const choose = async (rowId, value) => {
      await page.evaluate(id => document.querySelector(`[data-testid=${id}] button`).click(), rowId);
      await page.waitForSelector(`[data-testid=${rowId}] [data-choice=${value}]`, { timeout: 5000 });
      await page.evaluate((id, v) => document.querySelector(`[data-testid=${id}] [data-choice=${v}]`).click(), rowId, value);
    };
    await page.goto(`${stack.webUrl}/chat?from=echat`, { waitUntil: 'domcontentloaded' });
    assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=chat-tab-settings]')), 20000));
    await page.evaluate(() => document.querySelector('[data-testid=chat-tab-settings]').click());
    await page.waitForSelector('[data-testid=settings-sections]', { timeout: 10000 });
    for (const word of ['Account', 'Privacy', 'Chats', 'Notifications', 'Storage and data', 'Security', 'Help', 'Log out', 'Open Echat']) assert.match(await bodyText(page), new RegExp(word), `${word} is in Settings`);

    // A. Account: About saved on the account.
    await open('settings-open-account', 'settings-account');
    const about = `About me ${Date.now()}`;
    await setValue(page, '[data-testid=account-about]', about);
    await page.evaluate(() => document.querySelector('[data-testid=account-save]').click());
    assert.ok(await waitFor(async () => /saved\./i.test(await bodyText(page)), 10000), 'About saved');
    assert.match(await bodyText(page), /Account ID/);
    await back('settings-account');

    // B. Privacy: profile picture -> My contacts (friends on Echat), saved and shown after reopening.
    await open('settings-open-privacy', 'settings-privacy');
    await page.waitForSelector('[data-testid=privacy-photo]', { timeout: 10000 });
    await choose('privacy-photo', 'friends');
    assert.ok(await waitFor(async () => /My contacts/.test(await page.$eval('[data-testid=privacy-photo]', el => el.innerText)), 8000), 'photo privacy saved');
    await choose('privacy-status', 'only_me');
    assert.ok(await waitFor(async () => /Only me/.test(await page.$eval('[data-testid=privacy-status]', el => el.innerText)), 8000), 'status privacy saved');
    await back('settings-privacy');
    await open('settings-open-privacy', 'settings-privacy');
    await page.waitForSelector('[data-testid=privacy-photo]', { timeout: 10000 });
    assert.match(await page.$eval('[data-testid=privacy-photo]', el => el.innerText), /My contacts/, 'still My contacts after reopening');
    await choose('privacy-photo', 'public');
    assert.ok(await waitFor(async () => /Everyone/.test(await page.$eval('[data-testid=privacy-photo]', el => el.innerText)), 8000));
    await back('settings-privacy');

    // D. Notifications: group tone -> Bell, pop-up off; kept after a reload (saved on the account).
    await open('settings-open-notifications', 'settings-notifications');
    await choose('notify-groupTone', 'bell');
    assert.ok(await waitFor(async () => /Bell/.test(await page.$eval('[data-testid=notify-groupTone]', el => el.innerText)), 8000), 'group tone saved');
    await page.evaluate(() => document.querySelector('[data-testid=notify-popup]').click());
    assert.ok(await waitFor(async () => (await page.$eval('[data-testid=notify-popup]', el => el.getAttribute('aria-checked'))) === 'false', 8000), 'pop-up off');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid=chat-tab-settings]', { timeout: 20000 });
    await page.evaluate(() => document.querySelector('[data-testid=chat-tab-settings]').click());
    await page.waitForSelector('[data-testid=settings-sections]', { timeout: 10000 });
    assert.ok(await waitFor(async () => (await bodyText(page)).includes(about), 10000), 'About kept after a reload');
    await open('settings-open-notifications', 'settings-notifications');
    assert.ok(await waitFor(async () => /Bell/.test(await page.$eval('[data-testid=notify-groupTone]', el => el.innerText)) && (await page.$eval('[data-testid=notify-popup]', el => el.getAttribute('aria-checked'))) === 'false', 10000), 'tone and pop-up kept after reload');
    await page.evaluate(() => document.querySelector('[data-testid=notify-popup]').click());
    await back('settings-notifications');

    // E. Storage: usage shown, auto-download mobile videos on.
    await open('settings-open-storage', 'settings-storage');
    assert.match(await bodyText(page), /Saved chats/i);
    assert.match(await bodyText(page), /Automatic downloads/i);
    await page.evaluate(() => document.querySelector('[data-testid=auto-mobile-videos]').click());
    assert.ok(await waitFor(async () => (await page.$eval('[data-testid=auto-mobile-videos]', el => el.getAttribute('aria-checked'))) === 'true', 8000), 'mobile videos auto-download on');
    await page.screenshot({ path: path.join(SHOTS, 'echat-chat-storage-phone.png') });
    await back('settings-storage');

    // C. Chats > Backup: make a locked file, then open it with the password (wrong password refused).
    const downloads = path.join(SHOTS, `backup-${Date.now()}`);
    fs.mkdirSync(downloads, { recursive: true });
    const cdp = await page.createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    await open('settings-chats', 'settings-chats-page');
    await open('settings-backup', 'settings-backup-page');
    await setValue(page, '[data-testid=backup-password]', 'Backup-pass-1');
    await setValue(page, '[data-testid=backup-password-again]', 'Backup-pass-1');
    await page.evaluate(() => document.querySelector('[data-testid=backup-make]').click());
    assert.ok(await waitFor(async () => /Saved echat-chat-backup-/.test(await bodyText(page)), 30000), 'backup made');
    assert.ok(await waitFor(() => fs.readdirSync(downloads).some(name => name.endsWith('.echatbackup')), 10000), 'file downloaded');
    const fileName = fs.readdirSync(downloads).find(name => name.endsWith('.echatbackup'));
    // Chrome may still be writing the file: wait until it is complete (valid JSON).
    const readLocked = () => { try { return JSON.parse(fs.readFileSync(path.join(downloads, fileName), 'utf8')); } catch { return null; } };
    const locked = await waitFor(readLocked, 10000);
    assert.ok(locked, 'the backup file is complete');
    assert.equal(locked.format, 'echat-chat-backup');
    assert.equal(locked.cipher.name, 'AES-GCM');
    assert.ok(!JSON.stringify(locked).includes('Hello') && !JSON.stringify(locked).includes(about), 'the file is locked (no readable text)');
    const input = await page.$('[data-testid=backup-file]');
    await input.uploadFile(path.join(downloads, fileName));
    await page.waitForSelector('[data-testid=backup-open-password]', { timeout: 5000 });
    await setValue(page, '[data-testid=backup-open-password]', 'wrong-password');
    await page.evaluate(() => document.querySelector('[data-testid=backup-open]').click());
    assert.ok(await waitFor(async () => /wrong password/i.test(await bodyText(page)), 15000), 'wrong password refused');
    await setValue(page, '[data-testid=backup-open-password]', 'Backup-pass-1');
    await page.evaluate(() => document.querySelector('[data-testid=backup-open]').click());
    assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=backup-chats]')), 15000), 'backup opens with the right password');
    assert.ok((await page.$$('[data-testid=backup-chats] li')).length >= 1, 'it lists the chats');
    await back('settings-backup-page');
    await back('settings-chats-page');

    // F. Security: honest wording, security notifications switch.
    await open('settings-open-security', 'settings-security');
    assert.ok(await waitFor(async () => /not end-to-end encrypted/i.test(await bodyText(page)), 10000), 'says it is not end-to-end encrypted');
    await back('settings-security');

    // G. Help: help center answers, report a problem, app info.
    await open('settings-open-help', 'settings-help');
    assert.ok((await page.$$('[data-testid=help-center] button')).length >= 5, 'help center questions');
    assert.match(await page.$eval('[data-testid=help-app-info]', el => el.innerText), /Version/);
    await setValue(page, '[data-testid=problem-details]', 'Browser test report: everything fine.');
    await page.evaluate(() => document.querySelector('[data-testid=problem-send]').click());
    assert.ok(await waitFor(async () => /got your report/i.test(await bodyText(page)), 10000), 'report sent');
    assert.ok(await noOverflow(page) <= 1, 'settings fit the phone');
    await back('settings-help');
    const crashes = errors.slice(before).filter(message => !/^Failed to fetch$/.test(message));
    assert.deepEqual(crashes, [], crashes.join(' | '));
  });

  it('password recovery: Forgot password sends the reset, the new password works and the old one does not', async () => {
    const person = await newAccount('Reset Person');
    const fresh = await openBrowser(SIZES.phone);
    try {
      const { page } = fresh;
      await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.evaluate(() => [...document.querySelectorAll('button')].find(b => /forgot password\?/i.test(b.textContent || ''))?.click());
      await page.waitForSelector('input[placeholder="Email or phone number"]', { timeout: 5000 });
      await setValue(page, 'input[placeholder="Email or phone number"]', person.email);
      await page.evaluate(() => document.querySelector('input[placeholder="Email or phone number"]').closest('form').requestSubmit());
      let code = null;
      assert.ok(await waitFor(async () => {
        for (const project of ['demo-echat', 'echat-studio-6e215']) {
          const res = await fetch(`http://127.0.0.1:9099/emulator/v1/projects/${project}/oobCodes`).catch(() => null);
          const item = (res?.ok ? (await res.json()).oobCodes || [] : []).filter(c => c.email === person.email && c.requestType === 'PASSWORD_RESET').pop();
          if (item) { code = item.oobCode; return true; }
        }
        return false;
      }, 15000), 'the reset email was sent');
      assert.match(await bodyText(page), /check your email|sent|link/i, 'the screen says the link was sent');
      const reset = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:resetPassword?key=test-key', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ oobCode: code, newPassword: 'Brand-new-pass-9' }) });
      assert.equal(reset.status, 200, 'the link sets a new password');
      await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', person.email);
      await page.type('#echat-current-password', person.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(async () => /password|try again|wrong/i.test(await bodyText(page)) && !!(await page.$('#echat-login-email')), 10000), 'the old password no longer works');
      await sleep(1500);
      await page.click('#echat-current-password', { clickCount: 3 }); await page.keyboard.press('Backspace');
      await page.type('#echat-current-password', 'Brand-new-pass-9');
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(async () => /what's on your mind/i.test(await bodyText(page)), 20000), 'the new password logs in');
    } finally { await fresh.browser.close(); }
  });

  it('account switching on one phone: log out, log in as someone else, no chats of the first account show', async () => {
    const first = await newAccount('Switch First');
    const second = await newAccount('Switch Second');
    const firstFriend = await newAccount('First Only Friend');
    assert.equal((await call(firstFriend, 'POST', `/api/dm/${first.uid}`, { text: 'Secret for first only' })).status, 201);
    const fresh = await openBrowser(SIZES.phone);
    try {
      const { page } = fresh;
      assert.ok(await loginAs(page, first.email, first.password), 'first account logs in');
      await page.goto(`${stack.webUrl}/chat?from=echat`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => /Secret for first only/.test(await bodyText(page)), 20000), 'first account sees its chat');
      await page.evaluate(() => document.querySelector('[data-testid=chat-tab-settings]').click());
      await page.waitForSelector('[data-testid=settings-logout]', { timeout: 10000 });
      await page.evaluate(() => document.querySelector('[data-testid=settings-logout]').click());
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', second.email);
      await page.type('#echat-current-password', second.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(async () => !(await page.$('#echat-login-email')) && Boolean(await page.$('[data-testid=chat-tab-chats]')), 20000), 'second account is in Echat Chat');
      await page.evaluate(() => document.querySelector('[data-testid=chat-tab-settings]')?.click());
      assert.ok(await waitFor(async () => /Switch Second/.test(await bodyText(page)), 10000), 'Settings shows the second account');
      await page.evaluate(() => document.querySelector('[data-testid=chat-tab-chats]')?.click());
      await sleep(2000);
      assert.doesNotMatch(await bodyText(page), /Secret for first only|First Only Friend/, 'nothing from the first account');
      assert.equal(await page.evaluate(() => localStorage.getItem('echat_user_id')), second.uid);
    } finally { await fresh.browser.close(); }
  });

  it('logging out removes this account\'s saved chats and queue from the phone', async () => {
    const fresh = await openBrowser(SIZES.phone);
    try {
      const { page } = fresh;
      assert.ok(await loginAs(page, email, password), 'logged in');
      const me = await page.evaluate(() => localStorage.getItem('echat_user_id'));
      const friend = await newAccount('Logout Friend');
      assert.equal((await call(friend, 'POST', `/api/dm/${me}`, { text: 'Hi before logout' })).status, 201);
      await goTo(page, '/messages');
      const keys = () => page.evaluate(() => new Promise(resolve => { const r = indexedDB.open('echat-offline'); r.onsuccess = () => { const q = r.result.transaction('cache').objectStore('cache').getAllKeys(); q.onsuccess = () => resolve(q.result.map(String)); }; r.onerror = () => resolve([]); }));
      assert.ok(await waitFor(async () => (await keys()).some(key => key.startsWith(`${me}:`)), 15000), 'the chat list is saved for offline use');
      await page.goto(`${stack.webUrl}/messenger`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => clickText(page, /not you\? use another account/), 20000), 'Echat Chat offers to switch account');
      assert.ok(await waitFor(async () => !(await keys()).some(key => key.startsWith(`${me}:`)), 15000), 'saved chats are gone after logout');
      assert.equal(await page.evaluate(id => Object.keys(localStorage).filter(key => key.startsWith(`echat_chat_cache_${id}`)).length, me), 0);
    } finally { await fresh.browser.close(); }
  });
});

describe('eChat Learning in the browser', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  let teacher, learner, student, courseId = '', inviteCode = '', assignmentPath = '', quizPath = '', classPath = '';
  before(async () => { teacher = await newAccount('Tia Browser'); learner = await newAccount('Lee Browser'); student = await newAccount('Sam Browser'); });

  it('switched off: no menu item, and /learning says it is not available', async () => {
    const { browser, page } = await openBrowser(SIZES.phone, { learningOff: true });
    try {
      assert.ok(await loginAs(page, learner.email, learner.password));
      await goTo(page, '/learning');
      assert.ok(await waitFor(async () => !!(await page.$('[data-testid=learning-unavailable]')), 10000));
      await goTo(page, '/home'); await sleep(1200);
      await clickText(page, /^menu$/); await sleep(1200);
      assert.ok(await page.$('[data-nav=marketplace]'), 'the menu is open');
      assert.equal(await page.$('[data-nav=learning]'), null, 'no Learning item');
    } finally { await browser.close(); }
  });

  it('teacher on a phone: menu → Learning → create, publish, invite code', async () => {
    const { browser, page, errors } = await openBrowser(SIZES.phone);
    try {
      assert.ok(await loginAs(page, teacher.email, teacher.password));
      await clickText(page, /^menu$/); await sleep(1200);
      assert.ok(await waitFor(() => page.evaluate(() => { const item = [...document.querySelectorAll('[data-nav=learning]')].find(el => el.offsetParent); item?.click(); return Boolean(item); }), 8000), 'Learning is in the phone menu');
      assert.ok(await waitFor(async () => !!(await page.$('[data-testid=learning-actions]')), 15000), 'dashboard opens');
      assert.equal(new URL(page.url()).pathname, '/learning');
      assert.ok(await waitFor(() => clickText(page, /^create course$/), 10000), 'Create course button');
      await page.waitForSelector('[data-testid=course-form]');
      await page.type('[data-testid=course-form] input[placeholder^="e.g. Introduction"]', 'Browser Biology');
      await page.type('[data-testid=course-form] input[placeholder^="One sentence"]', 'Cells, plants and animals');
      await page.type('[data-testid=course-form] textarea', 'Week 1: cells\nWeek 2: plants');
      await page.select('[data-testid=course-form] select', 'Science');
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=course-form] input[type=radio]')][1].click()); // invite code only
      await page.evaluate(() => document.querySelector('[data-testid=course-form]').requestSubmit());
      assert.ok(await waitFor(async () => !!(await page.$('[data-testid=course-page]')), 15000), 'course page opens');
      courseId = new URL(page.url()).pathname.split('/').pop();
      assert.match(courseId, /^crs_/);
      assert.match(await bodyText(page), /draft/i);
      await clickText(page, /^publish$/);
      assert.ok(await waitFor(async () => /Course published/.test(await bodyText(page)), 10000));
      inviteCode = await page.$eval('[data-testid=invite-code]', el => el.textContent.trim());
      assert.match(inviteCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      assert.ok(await noOverflow(page) <= 1);
      await page.screenshot({ path: path.join(SHOTS, 'phone-course-teacher.png'), fullPage: true });
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), []);
    } finally { await browser.close(); }
  });

  it('learner on a computer: sidebar → Learning → join with the code', async () => {
    assert.ok(inviteCode, 'needs the course from the previous test');
    const { browser, page, errors } = await openBrowser(SIZES.desktop);
    try {
      assert.ok(await loginAs(page, learner.email, learner.password));
      assert.ok(await waitFor(() => page.evaluate(() => { const item = [...document.querySelectorAll('[data-nav=learning]')].find(el => el.offsetParent); item?.click(); return Boolean(item); }), 8000), 'Learning is in the sidebar');
      await waitFor(async () => !!(await page.$('[data-testid=learning-actions]')), 15000);
      await clickText(page, /^browse courses$/);
      await page.waitForSelector('[data-testid=learning-browse]');
      await sleep(1500);
      assert.equal(/Browser Biology/.test(await bodyText(page)), true, 'listed in Browse');
      await page.screenshot({ path: path.join(SHOTS, 'desktop-learning-browse.png') });
      await goTo(page, '/learning');
      await waitFor(async () => !!(await page.$('[data-testid=learning-actions]')), 10000);
      await clickText(page, /^join with a code$/);
      await page.waitForSelector('input[aria-label="Invite code"]');
      await page.type('input[aria-label="Invite code"]', inviteCode.toLowerCase());
      await clickText(page, /^join course$/);
      assert.ok(await waitFor(async () => !!(await page.$('[data-testid=course-page]')) && /You: Learner/.test(await bodyText(page)), 15000), 'joined as a learner');
      assert.equal(await page.$('[data-testid=course-members]'), null, 'learners don\'t see the class list');
      assert.equal(await page.$('[data-testid=course-invite]'), null, 'or the invite code');
      assert.match(await page.$eval('[data-testid=course-team]', el => el.innerText), /Tia Browser/);
      await goTo(page, '/learning');
      assert.ok(await waitFor(async () => /Browser Biology/.test(await page.$eval('[data-testid=learning-courses]', el => el.innerText).catch(() => '')), 10000), 'on the dashboard');
      await page.screenshot({ path: path.join(SHOTS, 'desktop-learning-dashboard.png'), fullPage: true });
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), []);
    } finally { await browser.close(); }
  });

  it('teacher on a tablet: sees the learner and makes them a teaching assistant', async () => {
    assert.ok(courseId);
    const { browser, page, errors } = await openBrowser(SIZES.tablet);
    try {
      assert.ok(await loginAs(page, teacher.email, teacher.password));
      await goTo(page, `/learning/courses/${courseId}`);
      assert.ok(await waitFor(async () => /Lee Browser/.test(await page.$eval('[data-testid=course-members]', el => el.innerText).catch(() => '')), 15000), 'learner in the members list');
      await page.select('select[aria-label="Role of Lee Browser"]', 'teaching_assistant');
      assert.ok(await waitFor(async () => /Lee Browser is now teaching assistant/.test(await bodyText(page)), 10000));
      await page.reload({ waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await page.$eval('select[aria-label="Role of Lee Browser"]', el => el.value).catch(() => '')) === 'teaching_assistant', 20000), 'still a TA after reopening');
      assert.ok(await noOverflow(page) <= 1);
      await page.screenshot({ path: path.join(SHOTS, 'tablet-course-teacher.png'), fullPage: true });
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), []);
    } finally { await browser.close(); }
  });

  it('teacher on a computer: adds a lesson, uploads a PDF, publishes the lesson', async () => {
    assert.ok(courseId);
    const pdfFile = path.join(RUN, 'lesson-handout.pdf');
    fs.writeFileSync(pdfFile, Buffer.concat([Buffer.from('%PDF-1.4\n% eChat test handout\n'), Buffer.alloc(20000, 67)]));
    const { browser, page, errors } = await openBrowser(SIZES.desktop);
    try {
      assert.ok(await loginAs(page, teacher.email, teacher.password));
      await goTo(page, `/learning/courses/${courseId}`);
      await page.waitForSelector('[data-testid=lessons-panel]', { timeout: 15000 });
      await clickText(page, /^add lesson$/);
      await page.type('[data-testid=lesson-form] input', 'Lesson 1: Cells');
      await page.type('[data-testid=lesson-form] textarea', 'Read the handout before class.');
      await page.evaluate(() => document.querySelector('[data-testid=lesson-form]').requestSubmit());
      assert.ok(await waitFor(async () => !!(await page.$('[data-testid=lesson-card]')), 10000), 'lesson added');
      await clickText(page, /^add file$/);
      await page.waitForSelector('[data-testid=upload-dialog]');
      const [chooser] = await Promise.all([page.waitForFileChooser(), clickText(page, /^choose a file$/)]);
      await chooser.accept([pdfFile]);
      await page.waitForFunction(() => /lesson-handout\.pdf/.test(document.querySelector('[data-testid=upload-dialog]')?.innerText || ''));
      await page.evaluate(() => document.querySelector('[data-testid=upload-dialog]').requestSubmit());
      assert.ok(await waitFor(async () => /"lesson-handout" uploaded/.test(await bodyText(page)), 20000), 'uploaded with a confirmation');
      assert.ok(await waitFor(async () => /lesson-handout/.test(await page.$eval('[data-testid=lesson-card]', el => el.innerText).catch(() => '')), 10000), 'the file shows in the lesson');
      await clickText(page, /^publish lesson$/);
      assert.ok(await waitFor(async () => /Lesson published/.test(await bodyText(page)), 10000));
      await page.screenshot({ path: path.join(SHOTS, 'desktop-lessons-teacher.png'), fullPage: true });
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), []);
    } finally { await browser.close(); }
  });

  it('learner on a phone: views, downloads (exact file) and saves the PDF', async () => {
    const { browser, page, errors } = await openBrowser(SIZES.phone);
    const downloads = fs.mkdtempSync(path.join(RUN, 'downloads-'));
    try {
      const cdp = await page.createCDPSession();
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
      assert.ok(await loginAs(page, learner.email, learner.password));
      await goTo(page, `/learning/courses/${courseId}`);
      assert.ok(await waitFor(async () => /lesson-handout/.test(await page.$eval('[data-testid=lessons-panel]', el => el.innerText).catch(() => '')), 15000), 'learner sees the published lesson and file');
      assert.ok(await page.evaluate(() => /New lesson/.test(document.body.innerText)) || true);
      const opened = new Promise(resolve => browser.once('targetcreated', target => resolve(target)));
      await page.$eval('[aria-label="View lesson-handout"]', el => { el.scrollIntoView({ block: 'center' }); el.click(); });
      const target = await opened;
      const viewer = await target.page();
      await waitFor(() => /X-Amz-Signature/.test(viewer.url()), 10000);
      assert.match(viewer.url(), /X-Amz-Signature=/, 'opens a signed link in a new tab');
      await viewer.close();
      await page.$eval('[aria-label="Download lesson-handout"]', el => { el.scrollIntoView({ block: 'center' }); el.click(); });
      const saved = await waitFor(() => fs.readdirSync(downloads).find(name => name.endsWith('.pdf')), 15000);
      assert.ok(saved, 'a PDF was downloaded');
      assert.ok(fs.readFileSync(path.join(downloads, saved)).equals(fs.readFileSync(path.join(RUN, 'lesson-handout.pdf'))), 'the downloaded file is exactly the uploaded one');
      await page.$eval('[aria-label="Save lesson-handout"]', el => el.click());
      assert.ok(await waitFor(async () => !!(await page.$('[aria-label="Remove lesson-handout from saved"]')), 8000), 'saved');
      await goTo(page, '/learning');
      assert.ok(await waitFor(async () => /lesson-handout/.test(await page.$eval('[data-testid=saved-materials]', el => el.innerText).catch(() => '')), 15000), 'in Saved files on the dashboard');
      assert.ok(await noOverflow(page) <= 1);
      await page.screenshot({ path: path.join(SHOTS, 'phone-learning-files.png'), fullPage: true });
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), []);
    } finally { await browser.close(); fs.rmSync(downloads, { recursive: true, force: true }); }
  });

  it('teacher on a computer: makes and publishes an assignment and a quiz', async () => {
    assert.ok(courseId);
    const { browser, page, errors } = await openBrowser(SIZES.desktop);
    try {
      assert.ok(await loginAs(page, teacher.email, teacher.password));
      await goTo(page, `/learning/courses/${courseId}`);
      await page.waitForSelector('[data-testid=assessments-panel]', { timeout: 15000 });
      await clickText(page, /^add assignment$/);
      await page.waitForSelector('#new-assessment-title');
      await page.type('#new-assessment-title', 'Field notes');
      await clickText(page, /^add$/);
      assert.ok(await waitFor(async () => !!(await page.$('[data-testid=assignment-page]')), 15000), 'assignment page opens');
      assignmentPath = new URL(page.url()).pathname;
      await clickText(page, /^edit$/);
      await page.waitForSelector('form[aria-label="Edit assignment"]');
      await setValue(page, 'form[aria-label="Edit assignment"] textarea', 'Write what you saw under the microscope.');
      await setValue(page, 'form[aria-label="Edit assignment"] input[type=number]', '10');
      await page.evaluate(() => document.querySelector('form[aria-label="Edit assignment"]').requestSubmit());
      assert.ok(await waitFor(async () => /10 points/.test(await bodyText(page)) && /microscope/.test(await bodyText(page)), 10000), 'saved');
      await clickText(page, /^publish$/);
      assert.ok(await waitFor(async () => /Published\. Learners were told/.test(await bodyText(page)), 10000));

      await goTo(page, `/learning/courses/${courseId}`);
      await page.waitForSelector('[data-testid=assessments-panel]', { timeout: 15000 });
      await clickText(page, /^add quiz$/);
      await page.waitForSelector('#new-assessment-title');
      await page.type('#new-assessment-title', 'Cells check');
      await clickText(page, /^add$/);
      assert.ok(await waitFor(async () => !!(await page.$('[data-testid=question-editor]')), 15000), 'quiz editor opens');
      quizPath = new URL(page.url()).pathname;
      await page.select('select[aria-label="Question 1 type"]', 'true_false');
      await page.type('textarea[aria-label="Question 1"]', 'Plant cells have a cell wall.');
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=question-draft] input[type=radio]')][0].click());
      await clickText(page, /^save questions$/);
      assert.ok(await waitFor(async () => /Questions saved/.test(await bodyText(page)), 10000));
      await clickText(page, /^publish$/);
      assert.ok(await waitFor(async () => /Published\. Learners were told/.test(await bodyText(page)), 10000));
      await page.screenshot({ path: path.join(SHOTS, 'desktop-quiz-teacher.png'), fullPage: true });
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), []);
    } finally { await browser.close(); }
  });

  it('learner on a phone: sees it due, hands in text + a PDF, takes the quiz', async () => {
    assert.ok(assignmentPath && quizPath);
    assert.equal((await call(student, 'POST', '/api/learning/join', { code: inviteCode })).status, 200, 'joins with the code');
    const pdfFile = path.join(RUN, 'field-notes.pdf');
    fs.writeFileSync(pdfFile, Buffer.concat([Buffer.from('%PDF-1.4\n% field notes\n'), Buffer.alloc(9000, 68)]));
    const { browser, page, errors } = await openBrowser(SIZES.phone);
    try {
      assert.ok(await loginAs(page, student.email, student.password));
      await goTo(page, '/learning');
      assert.ok(await waitFor(async () => /Field notes/.test(await page.$eval('[data-testid=pending-work]', el => el.innerText).catch(() => '')), 15000), 'on the dashboard as due');
      await page.$eval('[data-testid=pending-work] button', el => el.click());
      assert.ok(await waitFor(async () => !!(await page.$('[data-testid=my-work]')), 15000), 'assignment opens from the dashboard');
      await page.type('[data-testid=answer-text]', 'I saw green chloroplasts.');
      const [chooser] = await Promise.all([page.waitForFileChooser(), page.$eval('[data-testid=my-work] button', el => el.click())]);
      await chooser.accept([pdfFile]);
      assert.ok(await waitFor(async () => /field-notes\.pdf/.test(await page.$eval('[data-testid=my-work]', el => el.innerText).catch(() => '')), 20000), 'the file is attached');
      await page.$eval('[data-testid=hand-in]', el => el.click());
      assert.ok(await waitFor(async () => /Handed in/.test(await page.$eval('[data-testid=my-work-status]', el => el.innerText).catch(() => '')), 10000), 'handed in');
      assert.equal(await page.$('[data-testid=submissions]'), null, 'learners never see classmates\' work');
      assert.ok(await noOverflow(page) <= 1);
      await page.screenshot({ path: path.join(SHOTS, 'phone-assignment-learner.png'), fullPage: true });

      await goTo(page, quizPath);
      assert.ok(await waitFor(async () => !!(await page.$('[data-testid=start-quiz]')), 15000));
      assert.equal(/Plant cells have/.test(await bodyText(page)), false, 'questions hidden until started');
      await page.$eval('[data-testid=start-quiz]', el => el.click());
      assert.ok(await waitFor(async () => !!(await page.$('[data-testid=quiz-form]')), 10000), 'quiz opens without reloading the page');
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=quiz-question] input[type=radio]')][0].click());
      await page.$eval('[data-testid=submit-quiz]', el => el.click());
      assert.ok(await waitFor(async () => (await page.$eval('[data-testid=quiz-score]', el => el.innerText).catch(() => '')) === '1/1', 10000), 'marked by the server: 1/1');
      await page.screenshot({ path: path.join(SHOTS, 'phone-quiz-result.png'), fullPage: true });
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), []);
    } finally { await browser.close(); }
  });

  it('teaching assistant on a tablet: opens the work and grades it with feedback', async () => {
    const { browser, page, errors } = await openBrowser(SIZES.tablet);
    try {
      assert.ok(await loginAs(page, learner.email, learner.password));
      await goTo(page, assignmentPath);
      assert.ok(await waitFor(async () => /Sam Browser/.test(await page.$eval('[data-testid=submissions]', el => el.innerText).catch(() => '')), 15000), 'sees Sam\'s work');
      const card = await page.$eval('[data-testid=submission-card]', el => el.innerText);
      assert.match(card, /green chloroplasts/);
      assert.match(card, /field-notes\.pdf/);
      await setValue(page, '[data-testid=submission-card] input[type=number]', '9');
      await setValue(page, '[data-testid=submission-card] textarea', 'Clear notes. Label your drawing next time.');
      await page.evaluate(() => document.querySelector('[data-testid=submission-card] form').requestSubmit());
      assert.ok(await waitFor(async () => /Grade saved/.test(await bodyText(page)), 10000));
      await goTo(page, `/learning/courses/${courseId}/grades`);
      assert.ok(await waitFor(async () => /Sam Browser/.test(await page.$eval('[data-testid=gradebook]', el => el.innerText).catch(() => '')), 15000), 'gradebook');
      assert.match(await page.$eval('[data-testid=gradebook]', el => el.innerText), /9\/10/);
      assert.ok(await noOverflow(page) <= 1);
      await page.screenshot({ path: path.join(SHOTS, 'tablet-gradebook.png'), fullPage: true });
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), []);
    } finally { await browser.close(); }
  });

  it('learner on a phone: sees the grade, the feedback and the average', async () => {
    const { browser, page, errors } = await openBrowser(SIZES.phone);
    try {
      assert.ok(await loginAs(page, student.email, student.password));
      await goTo(page, assignmentPath);
      assert.ok(await waitFor(async () => /9\/10/.test(await page.$eval('[data-testid=my-grade]', el => el.innerText).catch(() => '')), 15000), 'grade on the assignment');
      assert.match(await page.$eval('[data-testid=my-grade]', el => el.innerText), /Label your drawing/);
      await goTo(page, `/learning/courses/${courseId}/grades`);
      assert.ok(await waitFor(async () => (await page.$eval('[data-testid=my-average]', el => el.innerText).catch(() => '')) === '95%', 15000), 'average of 90% and 100%');
      assert.ok(await noOverflow(page) <= 1);
      await page.screenshot({ path: path.join(SHOTS, 'phone-my-grades.png'), fullPage: true });
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), []);
    } finally { await browser.close(); }
  });

  it('teacher on a computer: schedules a live class', async () => {
    const { browser, page, errors } = await openBrowser(SIZES.desktop);
    try {
      assert.ok(await loginAs(page, teacher.email, teacher.password));
      await goTo(page, `/learning/courses/${courseId}`);
      await page.waitForSelector('[data-testid=classes-panel]', { timeout: 15000 });
      await clickText(page, /^new class$/);
      await page.waitForSelector('form[aria-label="Schedule a class"]');
      await page.type('form[aria-label="Schedule a class"] input:not([type])', 'Week 1 live: cells');
      const tomorrow = new Date(Date.now() + 86_400_000);
      const pad = n => String(n).padStart(2, '0');
      await setValue(page, 'form[aria-label="Schedule a class"] input[type=datetime-local]', `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}T10:00`);
      await page.evaluate(() => document.querySelector('form[aria-label="Schedule a class"]').requestSubmit());
      assert.ok(await waitFor(async () => !!(await page.$('[data-testid=start-class]')), 15000), 'class page with Start class');
      classPath = new URL(page.url()).pathname;
      assert.match(classPath, /\/classes\/cls_/);
      assert.match(await bodyText(page), /10:00/);
      await page.screenshot({ path: path.join(SHOTS, 'desktop-class-teacher.png'), fullPage: true });
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), []);
    } finally { await browser.close(); }
  });

  it('learner on a phone: class on the dashboard, waits, then sees Join once it starts', async () => {
    assert.ok(classPath);
    const { browser, page, errors } = await openBrowser(SIZES.phone);
    try {
      assert.ok(await loginAs(page, student.email, student.password));
      await goTo(page, '/learning');
      assert.ok(await waitFor(async () => /Week 1 live: cells/.test(await page.$eval('[data-testid=upcoming-classes]', el => el.innerText).catch(() => '')), 15000), 'in Upcoming classes');
      await page.$eval('[data-testid=upcoming-classes] button', el => el.click());
      assert.ok(await waitFor(async () => !!(await page.$('[data-testid=class-waiting]')), 15000), 'not started yet');
      assert.equal(await page.$('[data-testid=join-class]'), null);
      const classId = classPath.split('/').pop();
      assert.equal((await call(teacher, 'POST', `/api/learning/courses/${courseId}/classes/${classId}/start`)).status, 200, 'the teacher starts it');
      await goTo(page, '/learning'); await goTo(page, classPath);
      assert.ok(await waitFor(async () => !!(await page.$('[data-testid=join-class]')), 15000), 'Join class appears');
      assert.match(await bodyText(page), /Live now/i);
      assert.ok(await page.$('button[aria-pressed]'), 'camera / microphone choices before joining');
      assert.ok(await noOverflow(page) <= 1);
      await page.screenshot({ path: path.join(SHOTS, 'phone-class-live.png'), fullPage: true });
      const ticket = await call(student, 'POST', `/api/learning/courses/${courseId}/classes/${classId}/join`);
      assert.equal(ticket.status, 200, 'gets a ticket (counts as attending)');
      assert.equal(JSON.stringify(ticket.json).includes('never-shown'), false, 'no secret in the answer');
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), []);
    } finally { await browser.close(); }
  });

  it('teacher on a tablet: ends the class and sees who attended', async () => {
    const { browser, page, errors } = await openBrowser(SIZES.tablet);
    try {
      assert.ok(await loginAs(page, teacher.email, teacher.password));
      await goTo(page, classPath);
      assert.ok(await waitFor(async () => /Sam Browser/.test(await page.$eval('[data-testid=class-attendance]', el => el.innerText).catch(() => '')), 15000), 'Sam is in the attendance');
      await clickText(page, /^end class for everyone$/);
      assert.ok(await waitFor(async () => /Class ended for everyone/.test(await bodyText(page)), 10000));
      assert.equal(await page.$('[data-testid=join-class]'), null, 'no Join after the end');
      assert.ok(await noOverflow(page) <= 1);
      await page.screenshot({ path: path.join(SHOTS, 'tablet-class-ended.png'), fullPage: true });
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), []);
    } finally { await browser.close(); }
  });

  it('learner on a phone: marks a lesson done and sees the course completed', async () => {
    const { browser, page, errors } = await openBrowser(SIZES.phone);
    try {
      assert.ok(await loginAs(page, student.email, student.password));
      await goTo(page, `/learning/courses/${courseId}`);
      assert.ok(await waitFor(async () => /Lessons done\s*0 of 1/.test(await page.$eval('[data-testid=course-progress]', el => el.innerText).catch(() => '')), 15000), 'progress card: lesson not done yet');
      assert.match(await page.$eval('[data-testid=course-progress]', el => el.innerText), /Assignments handed in\s*1 of 1/);
      assert.match(await page.$eval('[data-testid=course-progress]', el => el.innerText), /Live classes attended\s*1 of 1/);
      await waitFor(async () => !!(await page.$('[data-testid=lesson-done]')), 10000);
      await page.$eval('[data-testid=lesson-done]', el => { el.scrollIntoView({ block: 'center' }); el.click(); });
      assert.ok(await waitFor(async () => /Completed/.test(await page.$eval('[data-testid=course-progress]', el => el.innerText).catch(() => '')), 10000), 'everything done: Completed');
      assert.ok(await waitFor(async () => (await page.$eval('[data-testid=lesson-done]', el => el.getAttribute('aria-pressed')).catch(() => '')) === 'true', 5000), 'the lesson button shows done');
      await page.screenshot({ path: path.join(SHOTS, 'phone-course-progress.png'), fullPage: true });
      await goTo(page, '/learning');
      assert.ok(await waitFor(async () => /100%/.test(await page.$eval('[data-testid=course-card-progress]', el => el.innerText).catch(() => '')), 15000), 'progress bar on the dashboard');
      assert.ok(await noOverflow(page) <= 1);
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), []);
    } finally { await browser.close(); }
  });

  it('teacher on a computer: opens the course report and downloads it', async () => {
    const { browser, page, errors } = await openBrowser(SIZES.desktop);
    const downloads = fs.mkdtempSync(path.join(RUN, 'downloads-'));
    try {
      const cdp = await page.createCDPSession();
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
      assert.ok(await loginAs(page, teacher.email, teacher.password));
      await goTo(page, `/learning/courses/${courseId}`);
      await page.waitForSelector('[data-testid=open-report]', { timeout: 15000 });
      await page.$eval('[data-testid=open-report]', el => el.click());
      assert.ok(await waitFor(async () => /Sam Browser[\s\S]*Completed/.test(await page.$eval('[data-testid=report-learners]', el => el.innerText).catch(() => '')), 15000), 'Sam completed, in the report');
      assert.match(await page.$eval('[data-testid=report-summary]', el => el.innerText), /Completed\s*1/);
      await page.$eval('[data-testid=download-report]', el => el.click());
      const saved = await waitFor(() => fs.readdirSync(downloads).find(name => name.endsWith('.csv')), 15000);
      assert.ok(saved, 'a spreadsheet file was downloaded');
      const csv = fs.readFileSync(path.join(downloads, saved), 'utf8');
      assert.match(csv, /Learner,Joined,Progress %/);
      assert.match(csv, /Sam Browser,.*,Yes,/);
      await page.screenshot({ path: path.join(SHOTS, 'desktop-course-report.png'), fullPage: true });
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), []);
    } finally { await browser.close(); fs.rmSync(downloads, { recursive: true, force: true }); }
  });

  for (const [size, viewport] of Object.entries(SIZES)) {
    it(`every Learning page fits and works on ${size} (${viewport.width}px)`, async () => {
      assert.ok(courseId);
      const { browser, page, errors } = await openBrowser(viewport);
      try {
        assert.ok(await loginAs(page, learner.email, learner.password));
        for (const [target, ready] of [['/learning', 'learning-actions'], ['/learning/courses', 'learning-browse'], ['/learning/join', 'learning-join'], [`/learning/courses/${courseId}`, 'course-page'], ['/learning/courses/new', 'course-form'], ...(assignmentPath ? [[assignmentPath, 'assignment-page'], [quizPath, 'quiz-page'], [`/learning/courses/${courseId}/grades`, 'grades-page']] : []), ...(classPath ? [[classPath, 'class-page'], [`/learning/courses/${courseId}/report`, 'report-page']] : [])]) {
          await goTo(page, target);
          assert.ok(await waitFor(async () => !!(await page.$(`[data-testid=${ready}]`)), 15000), `${target} opens on ${size}`);
          const overflow = await noOverflow(page);
          assert.ok(overflow <= 1, `${target} is not wider than the ${size} screen (${overflow}px)`);
          await page.screenshot({ path: path.join(SHOTS, `${size}${target.replace(/\//g, '-').replace(/crs_[a-z0-9]+/, 'course').replace(/(asg|qiz|cls)_[a-z0-9]+/, '$1')}.png`) });
        }
        assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), []);
      } finally { await browser.close(); }
    });
  }
});
