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
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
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
  // net.blockFeed: the Echat server's listing list can't be reached. net.firestoreBodies: what the page asked Firestore for.
  const net = { blockFeed: false, feedCalls: 0, firestoreBodies: [] };
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = request.url();
    if (url.includes(':8085/') && request.postData()) net.firestoreBodies.push(decodeURIComponent(request.postData()));
    if (new URL(url).pathname === '/api/market/feed') { net.feedCalls += 1; if (net.blockFeed) return request.abort('internetdisconnected'); }
    if (url.startsWith('https://res.cloudinary.com/')) return request.respond({ status: 200, contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*' }, body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#888"/></svg>' });
    if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  return { browser, page, errors, net };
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

// Reels page (main Echat) with the daily read limit used up: the Reels this phone already got stay on screen
// (even with Firestore unreachable for them), a plain note says new ones can't load, never "No Reels yet".
const FS = 'http://127.0.0.1:8085/v1/projects/demo-echat/databases/(default)/documents';
const fsValue = v => (Array.isArray(v) ? { arrayValue: { values: v.map(fsValue) } } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { booleanValue: v } : v === null ? { nullValue: null } : typeof v === 'object' ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fsValue(x)])) } } : { stringValue: String(v) });
const fsWrite = async (collection, id, data) => { const res = await fetch(`${FS}/${collection}/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, fsValue(v)])) }) }); assert.equal(res.status, 200, await res.text()); };
const fsDelete = async (collection, id) => { const res = await fetch(`${FS}/${collection}/${id}`, { method: 'DELETE', headers: { authorization: 'Bearer owner' } }); assert.equal(res.status, 200); };

describe('Echat Reels page when the Firestore daily read limit is used up (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('reels already seen stay, plain note, no "No Reels yet", back to normal after the reset', async () => {
    const me = await newAccount('Quota Reels');
    const creator = await newAccount('Reel Maker');
    const caption = `Seen before the limit ${Date.now()}`;
    const reelId = `quota_reel_${Date.now()}`;
    await fsWrite('reels', reelId, { trimStart: 0, trimEnd: 0, speed: 1, filter: 'normal', overlays: [], musicVolume: 0.8, originalVolume: 1, soundId: '', soundName: '', soundArtist: '', soundUrl: '', effects: [], mediaType: 'image', mediaUrl: 'https://res.cloudinary.com/demo/image/upload/v1/quota-reel.jpg', coverUrl: '', caption, hashtags: [], location: '', taggedUserIds: [], taggedNames: [], audience: 'public', allowedViewers: [], duration: 5, views: 3, likesCount: 0, commentsCount: 0, creatorId: creator.uid, creatorName: creator.name, creatorAvatar: '', createdAt: Date.now(), isStoryAlso: false, duetOf: null, remixOf: '' });
    const { browser, page, errors } = await openBrowser();
    const openReels = async () => { await page.goto(`${stack.webUrl}/reels`, { waitUntil: 'domcontentloaded' }); await sleep(1500); await closePrompts(page); };
    const reelsText = () => page.evaluate(() => document.body.innerText);
    try {
      await login(page, me);
      // Normal day: the reel comes from Firestore and is saved on the phone.
      await openReels();
      assert.ok(await waitFor(async () => (await reelsText()).includes(caption), 20000), 'the reel shows (normal day)');
      assert.equal(await page.$('[data-testid=reels-quota-notice]'), null, 'no note on a normal day');
      assert.ok(await waitFor(() => page.evaluate(id => Object.keys(localStorage).some(key => key.startsWith('echat_reels_cache_v1_') && localStorage.getItem(key).includes(id)), reelId), 5000), 'saved on the phone');

      // Limit used up. The reel is even gone from Firestore now, so what shows can only be the phone's copy.
      // Set on a plain page with no live Firestore connection: on the Reels page, the update caused by the
      // delete would (rightly) tell the app Firestore is answering again and clear the mark.
      await fsDelete('reels', reelId);
      await page.goto(`${stack.webUrl}/offline.html`, { waitUntil: 'domcontentloaded' });
      await page.evaluate(() => localStorage.setItem('echat_firestore_quota_until', String(Date.now() + 6 * 3600_000)));
      await openReels();
      assert.ok(await waitFor(async () => (await reelsText()).includes(caption), 10000), 'the reel already seen stays on screen');
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=reels-quota-notice]')), 5000), 'plain note shown');
      assert.match(await page.$eval('[data-testid=reels-quota-notice]', el => el.innerText), /can't load right now/);
      assert.ok(!/Loading Reels/.test(await reelsText()), 'not stuck on "Loading Reels…"');
      await page.screenshot({ path: path.join(SHOTS, 'reels-firestore-quota.png') });

      // Nothing saved on the phone: an honest message, not "No Reels yet".
      await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('echat_reels_cache_v1_')).forEach(key => localStorage.removeItem(key)));
      await openReels();
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=reels-quota-empty]')), 10000), '"Reels can\'t load right now"');
      const text = await reelsText();
      assert.ok(!/No Reels yet/.test(text) && !/Loading Reels/.test(text), 'never "No Reels yet", not stuck loading');
      assert.ok(!/RESOURCE_EXHAUSTED|Quota limit|resource-exhausted/i.test(text), 'no technical error text');

      // Reset passed: back to normal (the reel was deleted, so now the usual empty Reels page).
      await page.evaluate(() => localStorage.setItem('echat_firestore_quota_until', String(Date.now() - 1000)));
      await openReels();
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=reels-quota-empty]')) && !(await page.$('[data-testid=reels-quota-notice]')), 10000), 'notes gone after the reset');
      assert.ok(await waitFor(async () => !(await reelsText()).includes(caption), 10000), 'deleted reel not shown once Firestore answers');
      assert.deepEqual(errors, [], 'no page errors');
    } finally {
      await browser.close();
    }
  });
});

// Marketplace (main Echat): listings come from the Echat server's one copy, not a Firestore listener on every
// phone. New listings still appear without a refresh; the list stays on the phone when the server can't answer.
describe('Echat Marketplace listings from the server (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('shows listings without reading them from Firestore, live new listing, kept when the server is unreachable', async () => {
    const me = await newAccount('Market Browser');
    const seller = await newAccount('Market Seller');
    const photo = 'https://res.cloudinary.com/demo/image/upload/v1/echat/market/feed.jpg';
    const first = `Feed radio ${Date.now()}`;
    const made = await call(seller, 'POST', '/api/market/listings', { title: first, price: 25000, category: 'Electronics', location: 'Freetown', photos: [photo] });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    const { browser, page, errors, net } = await openBrowser();
    const text = () => page.evaluate(() => document.body.innerText);
    try {
      await login(page, me);
      net.firestoreBodies.length = 0;
      await page.goto(`${stack.webUrl}/marketplace`, { waitUntil: 'domcontentloaded' });
      await closePrompts(page);
      assert.ok(await waitFor(async () => (await text()).includes(first), 20000), 'the listing shows');
      assert.ok(net.feedCalls >= 1, 'loaded from the Echat server');
      await sleep(1500);
      assert.ok(net.firestoreBodies.some(body => body.includes('marketFavorites')), 'the test sees the page\'s Firestore requests (saved items still come from there)');
      assert.ok(!net.firestoreBodies.some(body => body.includes('echat_v2_market_listings')), 'the phone did not ask Firestore for the listings');

      // Someone lists something while the page is open: it appears without a refresh.
      const second = `Feed fan ${Date.now()}`;
      assert.equal((await call(seller, 'POST', '/api/market/listings', { title: second, price: 9000, category: 'Electronics', location: 'Bo', photos: [photo] })).status, 201);
      assert.ok(await waitFor(async () => (await text()).includes(second), 15000), 'the new listing appears by itself');
      await page.screenshot({ path: path.join(SHOTS, 'marketplace-server-feed.png') });

      // The server can't be reached: the listings already seen stay (saved on the phone), no empty page.
      net.blockFeed = true;
      await page.reload({ waitUntil: 'domcontentloaded' });
      await closePrompts(page);
      assert.ok(await waitFor(async () => (await text()).includes(first) && (await text()).includes(second), 15000), 'kept on the phone');
      assert.deepEqual(errors, [], 'no page errors');
    } finally {
      await browser.close();
    }
  });
});
