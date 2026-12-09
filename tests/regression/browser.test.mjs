// Existing eChat in a real browser: sign-up, email verification, login, staying logged in, and the main
// pages on phone, tablet and computer screens (no crashes, nothing wider than the screen).
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { RUN } from '../harness/stack.mjs';
import { call, platformAdmin, resign, sleep, stack, waitFor } from '../harness/client.mjs';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file));
const SHOTS = path.join(RUN, 'screens');
fs.mkdirSync(SHOTS, { recursive: true });
const SIZES = { phone: { width: 390, height: 844, isMobile: true, hasTouch: true }, tablet: { width: 820, height: 1180, isMobile: true, hasTouch: true }, desktop: { width: 1366, height: 900 } };

async function openBrowser(viewport) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run'] });
  const page = await browser.newPage();
  await page.setViewport(viewport);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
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
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  return { browser, page, errors };
}
const clickText = (page, pattern) => page.evaluate(source => { const re = new RegExp(source, 'i'); const el = [...document.querySelectorAll('button,a')].find(item => re.test(item.innerText.trim()) && item.offsetParent); el?.click(); return Boolean(el); }, pattern.source);
const setValue = (page, selector, value) => page.$eval(selector, (input, v) => { const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, v); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); }, value);
const bodyText = page => page.evaluate(() => document.body.innerText);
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
    if (!(await page.$('input[type=date]'))) { await clickText(page, /^log ?in$/); await sleep(800); await clickText(page, /^create new account$/); await sleep(800); }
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

  it('Learning is hidden for a regular person (switch: admins only)', async () => {
    const { page } = phone;
    await page.evaluate(() => { window.history.pushState({ echatApp: true }, '', '/learning'); window.dispatchEvent(new Event('echat:navigate')); });
    assert.ok(await waitFor(async () => !!(await page.$('[data-testid=learning-unavailable]')), 10000), '/learning says it is not available');
    await page.evaluate(() => { window.history.pushState({ echatApp: true }, '', '/home'); window.dispatchEvent(new Event('echat:navigate')); });
    await sleep(1500);
    await clickText(page, /^menu$/);
    await sleep(1200);
    assert.equal(await page.$('[data-nav=learning]'), null, 'no Learning item in the menu');
    assert.ok(await page.$('[data-nav=marketplace]'), 'the menu itself is open');
    await page.keyboard.press('Escape');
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
});

describe('eChat Learning in the browser (platform admin)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  for (const [size, viewport] of Object.entries(SIZES)) {
    it(`menu item and dashboard on ${size} (${viewport.width}px)`, async () => {
      const admin = await platformAdmin();
      const { browser, page, errors } = await openBrowser(viewport);
      const statusAnswers = [];
      page.on('response', async response => { if (response.url().includes('/api/learning/status')) statusAnswers.push(`${Math.round(performance.now())}ms ${response.status()} ${await response.text().catch(() => '')} token=${Boolean(response.request().headers()['x-firebase-id-token'])} user=${response.request().headers()['x-user-id'] || '-'}`); });
      try {
        await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
        await sleep(2500);
        if (!(await page.$('#echat-login-email'))) await clickText(page, /^log ?in$/);
        await page.waitForSelector('#echat-login-email', { timeout: 20000 });
        await page.type('#echat-login-email', admin.email);
        await page.type('#echat-current-password', admin.password);
        await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
        await waitFor(async () => /what's on your mind/i.test(await bodyText(page)), 20000);
        await closePrompts(page);
        if (size !== 'desktop') { await clickText(page, /^menu$/) || await page.evaluate(() => document.querySelector('button[aria-label*="menu" i]')?.click()); await sleep(1200); }
        const found = await waitFor(() => page.evaluate(() => { const item = [...document.querySelectorAll('[data-nav=learning]')].find(el => el.offsetParent); item?.click(); return Boolean(item); }), 8000);
        if (!found) await page.screenshot({ path: path.join(SHOTS, `${size}-menu-failed.png`) });
        const serverView = found ? '' : JSON.stringify((await call(admin, 'GET', '/api/auth/me')).json?.user?.role) + ' ' + JSON.stringify((await call(admin, 'GET', '/api/learning/status')).json);
        assert.ok(found, `Learning is in the ${size === 'desktop' ? 'sidebar' : 'menu'} (server now: ${serverView}) (status answers: ${statusAnswers.join(' | ')}) (navs: ${await page.evaluate(() => [...document.querySelectorAll('[data-nav]')].map(el => el.getAttribute('data-nav') + (el.offsetParent ? '' : '(hidden)')).join(','))})`);
        const opened = await waitFor(async () => !!(await page.$('[data-testid=learning-overview]')), 15000);
        if (!opened) await page.screenshot({ path: path.join(SHOTS, `${size}-learning-failed.png`) });
        assert.ok(opened, `dashboard opens (url ${page.url()}, screen: ${(await bodyText(page)).replace(/\s+/g, ' ').slice(0, 200)})`);
        assert.equal(new URL(page.url()).pathname, '/learning');
        for (const id of ['learning-courses', 'learning-classes', 'learning-assignments', 'learning-materials', 'learning-progress', 'learning-notifications', 'learning-profile']) assert.ok(await page.$(`[data-testid=${id}]`), `${id} section shows`);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(overflow <= 1, `not wider than the ${size} screen (${overflow}px)`);
        await page.screenshot({ path: path.join(SHOTS, `${size}-learning.png`), fullPage: true });
        // Edit the learning profile and see it saved after reopening
        await page.click('[aria-label="Edit learning profile"]');
        await page.waitForSelector('[data-testid=learning-profile] input');
        await page.click('[data-testid=learning-profile] input', { clickCount: 3 });
        await page.keyboard.press('Backspace');
        await page.type('[data-testid=learning-profile] input', `Teaching on ${size}`);
        await page.evaluate(() => document.querySelector('[data-testid=learning-profile] form').requestSubmit());
        assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Teaching on ${size}`), 8000), 'saved headline shows');
        await page.reload({ waitUntil: 'domcontentloaded' });
        assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Teaching on ${size}`), 20000), 'still saved after reopening /learning');
        const crashes = errors.filter(message => !/^Failed to fetch$/.test(message));
        assert.deepEqual(crashes, [], `no crashes: ${crashes.slice(0, 3).join(' | ')}`);
      } finally { await browser.close(); }
    });
  }
});
