// Echat Home while Firestore's daily read limit is used up (real browser, phone size). Nothing leaves this computer.
// Posts come from the Echat server, so they still show; Home says plainly that some updates can't load (never
// "No posts yet"); the last profile-picture posts this phone saw stay on screen; the notice goes once it's over.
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

async function openBrowser() {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', error => { if (!/fetchDynamicConfig/.test(error.stack || '')) errors.push(error.stack || error.message); });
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
    if (url.startsWith('https://res.cloudinary.com/')) return request.respond({ status: 200, contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*' }, body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#888"/></svg>' });
    if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  return { browser, page, errors };
}
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
async function login(page, who) {
  await page.goto(`${stack.webUrl}/`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  if (!(await page.$('#echat-login-email'))) await page.evaluate(() => { const el = [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent); el?.click(); });
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await page.waitForSelector('[data-testid=composer-open]', { timeout: 25000 }), `${who.name} sees Home`);
  await closePrompts(page);
}
const bodyText = page => page.evaluate(() => document.body.innerText);

describe('Echat Home when the Firestore daily read limit is used up (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('posts still show, a plain notice instead of an empty Home, saved picture posts stay, notice goes after', async () => {
    const me = await newAccount('Quota Reader');
    const words = `Still here after the limit ${Date.now()}`;
    const saved = await call(me, 'POST', '/api/posts', { content: words, privacy: 'public' });
    assert.ok(saved.status < 300, 'post saved on the server');
    const { browser, page, errors } = await openBrowser();
    try {
      await login(page, me);
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(words), 15000), 'the post shows (normal day)');
      assert.equal(await page.$('[data-testid=feed-quota-notice]'), null, 'no notice on a normal day');

      // The limit is used up (as recorded by the app when Firestore answers resource-exhausted), with a
      // profile-picture post saved on this phone from earlier.
      await page.evaluate(() => {
        localStorage.setItem('echat_firestore_quota_until', String(Date.now() + 6 * 3600_000));
        localStorage.setItem('echat_pp_posts_v1', JSON.stringify([{ id: 'pp_someone_abc', type: 'profile_picture_update', userId: 'someone', userName: 'Saved Picture Person', newPhotoURL: 'https://res.cloudinary.com/demo/image/upload/v1/p.png', oldPhotoURL: '', createdAt: Date.now() - 60_000, likes: [], comments: 0 }]));
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid=composer-open]', { timeout: 25000 });
      await closePrompts(page);
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=feed-quota-notice]')), 10000), 'Home says some updates cannot load');
      const notice = await page.$eval('[data-testid=feed-quota-notice]', el => el.innerText);
      assert.match(notice, /Some updates can't load right now/);
      assert.match(notice, /Your posts are safe/);
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(words), 15000), 'posts from the server still show');
      assert.ok(await waitFor(async () => (await bodyText(page)).includes('Saved Picture Person'), 5000), 'the profile-picture post saved on the phone stays on screen');
      const text = await bodyText(page);
      assert.ok(!/No posts yet/.test(text) && !/No connection/.test(text), 'never "No posts yet" or "No connection"');
      assert.ok(!/RESOURCE_EXHAUSTED|Quota limit|resource-exhausted/i.test(text), 'no technical error text');
      await page.screenshot({ path: path.join(SHOTS, 'home-firestore-quota.png') });

      // Limit over (reset passed): the notice is gone, Home is as usual.
      await page.evaluate(() => localStorage.setItem('echat_firestore_quota_until', String(Date.now() - 1000)));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid=composer-open]', { timeout: 25000 });
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(words), 15000), 'posts show');
      assert.equal(await page.$('[data-testid=feed-quota-notice]'), null, 'notice gone after the reset');
      assert.deepEqual(errors, [], 'no page errors');
    } finally {
      await browser.close();
    }
  });
});
