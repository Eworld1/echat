// Main Echat: Like keeps working through a busy server and a short time offline (real browser).
// Before, any failure undid the like with "Could not save your like. Please try again.". Now the like stays,
// is tried again quietly, and is saved once the server answers; only a real refusal undoes it.
// Nothing leaves this computer.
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
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };

describe('Main Echat: quiet retries (real browser)', { skip: (!CHROME && 'Chrome not found (set CHROME_PATH)') || (!stack.webUrl && 'needs --web') }, () => {
  it('Like through a busy server and offline: stays, saved once the server answers, no error on screen', async () => {
    const me = await newAccount('Kemi Likes');
    const ama = await newAccount('Ama Likes');
    assert.ok((await call(ama, 'POST', '/api/friends/request', { toUserId: me.uid })).status < 300);
    assert.ok((await call(me, 'POST', '/api/friends/accept', { fromUserId: ama.uid })).status < 300);
    const stamp = Date.now().toString(36);
    const made = await call(ama, 'POST', '/api/posts', { content: `Rainy season in Bo ${stamp}`, privacy: 'public' });
    assert.ok(made.status < 300, JSON.stringify(made.json));
    const postId = made.json.id || made.json.post?.id;
    const myReaction = async () => ((await call(me, 'GET', `/api/posts/${postId}`)).json?.reactions || []).find(r => r.userId === me.uid) || null;

    const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
    const api = { failReact: 0, reactPosts: 0, failSave: 0, savePosts: 0 };
    const errors = [];
    try {
      const page = await browser.newPage();
      await page.setViewport(PHONE);
      page.on('pageerror', error => { if (!/fetchDynamicConfig|installations/i.test(`${error.message} ${error.stack || ''}`)) errors.push(error.message); });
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
        if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
        if (request.method() === 'POST' && /\/api\/posts\/[^/]+\/save$/.test(new URL(url).pathname)) {
          api.savePosts += 1;
          if (api.failSave > 0) { api.failSave -= 1; return request.respond({ status: 503, contentType: 'application/json', headers: { 'access-control-allow-origin': stack.webUrl }, body: JSON.stringify({ error: 'Echat is updating. Please wait a moment.' }) }); }
        }
        if (request.method() === 'POST' && /\/api\/posts\/[^/]+\/react$/.test(new URL(url).pathname)) {
          api.reactPosts += 1;
          if (api.failReact > 0) { api.failReact -= 1; return request.respond({ status: 503, contentType: 'application/json', headers: { 'access-control-allow-origin': stack.webUrl }, body: JSON.stringify({ error: 'Echat is updating. Please wait a moment.' }) }); }
        }
        const headers = { ...request.headers() };
        if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
        request.continue({ headers });
      });
      const bodyText = () => page.evaluate(() => document.body.innerText);
      await page.goto(`${stack.webUrl}/`, { waitUntil: 'domcontentloaded' });
      await sleep(2500);
      if (!(await page.$('#echat-login-email'))) await page.evaluate(() => { const el = [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent); el?.click(); });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', me.email);
      await page.type('#echat-current-password', me.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(async () => (await bodyText()).includes(`Rainy season in Bo ${stamp}`), 25000), 'the post shows');
      await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '')).forEach(b => b.click()));
      const postSel = `#post-${postId}`;
      const likeButton = await page.evaluateHandle(sel => [...document.querySelector(sel).querySelectorAll('button')].find(b => /^(Like|Liked)$/.test(b.innerText.trim())), postSel);
      assert.ok(likeButton.asElement(), 'Like button');
      const pressed = () => page.evaluate(el => el.getAttribute('aria-pressed') === 'true' || /^Liked$/.test(el.innerText.trim()) || getComputedStyle(el).color === 'rgb(11, 92, 63)', likeButton);
      const tap = async () => { await page.evaluate(el => el.scrollIntoView({ block: 'center' }), likeButton); await sleep(300); await page.evaluate(el => el.click(), likeButton); };
      const noErrorText = async () => !/could not save your like|not saved|something went wrong/i.test(await bodyText());

      // 1) Busy server (refused twice): the like stays on screen, is saved by itself, and no error shows.
      api.failReact = 2;
      await tap();
      assert.ok(await waitFor(pressed, 4000), 'liked at once');
      assert.ok(await waitFor(async () => Boolean(await myReaction()), 20000), 'saved once the server answers');
      assert.ok(api.reactPosts >= 3, 'it really was refused twice first');
      assert.ok(await pressed(), 'still liked');
      assert.ok(await noErrorText(), 'no error on screen');

      // 2) Offline: Unlike stays, is saved when the internet is back.
      await page.setOfflineMode(true);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await tap();
      assert.ok(await waitFor(async () => !(await pressed()), 4000), 'unliked at once');
      await sleep(3000);
      assert.ok(Boolean(await myReaction()), 'not saved while offline');
      assert.ok(await noErrorText(), 'no error while offline');
      await page.screenshot({ path: path.join(SHOTS, 'main-like-offline.png') });
      await page.setOfflineMode(false);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      assert.ok(await waitFor(async () => !(await myReaction()), 20000), 'saved when back online');
      assert.equal(await pressed(), false, 'still unliked');
      assert.ok(await noErrorText(), 'no error on screen');

      // 3) Save post through a busy server (refused twice): saved once, then Unsave the same way.
      const isSavedOnServer = async () => ((await call(me, 'GET', '/api/auth/me')).json.user.savedPosts || []).includes(postId);
      // On Home, Save is in the post's "…" menu (Save post / Unsave post).
      const tapSave = async () => {
        await page.evaluate(sel => { const card = document.querySelector(sel); card.scrollIntoView({ block: 'center' }); card.querySelector('button[aria-label="Post options"]').click(); }, postSel);
        await page.waitForSelector(`${postSel} [role=menu]`, { timeout: 5000 });
        await page.evaluate(sel => [...document.querySelectorAll(`${sel} [role=menu] [role=menuitem]`)].find(b => /^(Save post|Unsave post)/.test(b.innerText.trim()))?.click(), postSel);
      };
      const menuSays = async () => {
        await page.evaluate(sel => document.querySelector(sel).querySelector('button[aria-label="Post options"]').click(), postSel);
        await page.waitForSelector(`${postSel} [role=menu]`, { timeout: 5000 });
        const label = await page.evaluate(sel => [...document.querySelectorAll(`${sel} [role=menu] [role=menuitem]`)].map(b => b.innerText.trim()).find(text => /^(Save post|Unsave post)/.test(text)) || '', postSel);
        await page.evaluate(() => document.querySelector('button[aria-label="Close menu"]')?.click());
        return label;
      };
      api.failSave = 2;
      await tapSave();
      assert.ok(await waitFor(isSavedOnServer, 20000), 'saved once the server answers');
      assert.ok(api.savePosts >= 3, 'it really was refused twice first');
      assert.match(await menuSays(), /^Unsave post/, 'shown as saved');
      api.failSave = 2;
      await tapSave();
      assert.ok(await waitFor(async () => !(await isSavedOnServer()), 20000), 'unsaved once the server answers (never flipped back)');
      await sleep(1500);
      assert.equal(await isSavedOnServer(), false, 'still unsaved');
      assert.match(await menuSays(), /^Save post/, 'shown as not saved');
      assert.ok(await noErrorText(), 'no error on screen');
      assert.deepEqual(errors, [], 'no app errors');
    } finally {
      await browser.close();
    }
  });

  it('Settings: privacy saves through a busy server with no pop-up; Unblock that really fails puts the person back with a plain note', async () => {
    const me = await newAccount('Kemi Settings');
    const pest = await newAccount('Blocked Person');
    assert.ok((await call(me, 'POST', `/api/users/${pest.uid}/block`, { blocked: true })).status < 300, 'blocked first');
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
    const api = { failProfile: 0, profilePuts: 0 };
    const errors = [];
    try {
      const page = await browser.newPage();
      await page.setViewport(PHONE);
      page.on('pageerror', error => { if (!/fetchDynamicConfig|installations/i.test(`${error.message} ${error.stack || ''}`)) errors.push(error.message); });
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
        if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
        if (request.method() === 'PUT' && new URL(url).pathname === `/api/users/${me.uid}`) {
          api.profilePuts += 1;
          if (api.failProfile > 0) { api.failProfile -= 1; return request.respond({ status: 503, contentType: 'application/json', headers: { 'access-control-allow-origin': stack.webUrl }, body: JSON.stringify({ error: 'Echat is updating. Please wait a moment.' }) }); }
        }
        const headers = { ...request.headers() };
        if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
        request.continue({ headers });
      });
      const bodyText = () => page.evaluate(() => document.body.innerText);
      await page.goto(`${stack.webUrl}/`, { waitUntil: 'domcontentloaded' });
      await sleep(2500);
      if (!(await page.$('#echat-login-email'))) await page.evaluate(() => { const el = [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent); el?.click(); });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', me.email);
      await page.type('#echat-current-password', me.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(async () => /what's on your mind/i.test(await bodyText()), 25000), 'signed in');
      await page.goto(`${stack.webUrl}/settings`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid=settings-tabs]', { timeout: 20000 });
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=settings-tabs] [role=tab]')].find(b => /privacy/i.test(b.textContent))?.click());
      assert.ok(await waitFor(async () => /Save Privacy Settings/.test(await bodyText()), 10000), 'privacy section');
      const dialogOpen = () => page.evaluate(() => Boolean([...document.querySelectorAll('[role=dialog],[role=alertdialog]')].find(el => el.offsetParent)));

      // 1) Busy server twice: saved by itself, "Saved!", no pop-up.
      api.failProfile = 2;
      await page.evaluate(() => [...document.querySelectorAll('button')].find(b => /Save Privacy Settings/.test(b.textContent))?.click());
      assert.ok(await waitFor(async () => /Saved!/.test(await bodyText()), 20000), 'saved after the server came back');
      assert.ok(api.profilePuts >= 3, 'it really was refused twice first');
      assert.equal(await dialogOpen(), false, 'no pop-up');
      assert.ok(!/failed to save|could not save|something went wrong|try again/i.test(await bodyText()), 'no error note on screen');

      // 2) Unblock while the server keeps refusing: the person goes back on the list with a plain note.
      assert.ok(/Blocked Users \(1\)/.test(await bodyText()), 'one blocked person');
      api.failProfile = 100;
      await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Unblock')?.click());
      // The note is the server's own plain words when it gave some (here "Echat is updating…"), else "Could not unblock".
      assert.ok(await waitFor(async () => /Could not unblock|Echat is updating/.test(await bodyText()), 30000), `a plain note after the tries (puts=${api.profilePuts}, screen: ${(await bodyText()).replace(/\s+/g, ' ').slice(-300)})`);
      assert.ok(/Blocked Users \(1\)/.test(await bodyText()), 'still shown as blocked (the truth)');
      api.failProfile = 0;
      const still = (await call(me, 'GET', '/api/auth/me')).json.user;
      assert.ok((still.blockedUsers || []).includes(pest.uid), 'still blocked on the server');
      assert.deepEqual(errors, [], 'no app errors');
    } finally {
      await browser.close();
    }
  });
});
