// eChat Home Stories + Reels, Facebook style, in a real browser with real data: the Stories section (header with
// +, more, hide for this visit; ~110x200 cards, 12px corners, 40px photo in an Echat-green ring, name bottom-left, sideways
// scroll, Create story, opening a friend's story), the Reels section (header; 160x280 cards with only a play sign
// and the real view count), and the full-screen player (vertical swipe, one video playing and looping, mute,
// like / unlike with the real count, comments, share, follow, search, camera, caption "more", no music line
// without audio) and Back restoring the exact feed place without reloading it. Echat Chat's Updates row is checked
// to be unchanged. Phone, small phone and tablet. Nothing leaves this computer.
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
const VCDN = 'https://res.cloudinary.com/gcsxnba1/video/upload/v1/echat/test';
// Stories and reels are app data: the app's own database (a named one when ECHAT_TEST_APP_DB is set).
const FS = `http://127.0.0.1:8085/v1/projects/demo-echat/databases/${encodeURIComponent(process.env.ECHAT_TEST_APP_DB || '(default)')}/documents`;
/** A real 2-second video, recorded in Chrome (canvas + MediaRecorder) before the test. */
const VIDEO = { bytes: null };

const value = v => (Array.isArray(v) ? { arrayValue: { values: v.map(value) } } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { booleanValue: v } : v === null ? { nullValue: null } : typeof v === 'object' ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, value(x)])) } } : { stringValue: String(v) });
const writeDoc = async (collection, id, data) => {
  const res = await fetch(`${FS}/${collection}/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, value(v)])) }) });
  assert.equal(res.status, 200, await res.text());
};
const readCount = async (id, field) => { const res = await fetch(`${FS}/reels/${id}`, { headers: { authorization: 'Bearer owner' } }); const doc = await res.json(); return Number(doc.fields?.[field]?.integerValue ?? doc.fields?.[field]?.doubleValue ?? 0); };
const EDIT = { trimStart: 0, trimEnd: 0, speed: 1, filter: 'normal', overlays: [], musicVolume: 0.8, originalVolume: 1, soundId: '', soundName: '', soundArtist: '', soundUrl: '', effects: [] };
const reelDoc = (creator, extra) => ({ ...EDIT, mediaType: 'video', mediaUrl: `${VCDN}/clip.webm`, coverUrl: '', caption: '', hashtags: [], location: '', taggedUserIds: [], taggedNames: [], audience: 'public', allowedViewers: [], duration: 2, views: 0, likesCount: 0, commentsCount: 0, creatorId: creator.uid, creatorName: creator.name, creatorAvatar: '', createdAt: Date.now(), isStoryAlso: false, duetOf: null, remixOf: '', ...extra });
const storyDoc = (owner, viewers, extra) => ({ ...EDIT, userId: owner.uid, userName: owner.name, userAvatar: '', mediaUrl: `${CDN}/${owner.uid}.jpg`, mediaType: 'image', coverUrl: `${CDN}/${owner.uid}.jpg`, stickers: [], allowedViewers: viewers.map(p => p.uid), views: 0, createdAt: Date.now(), expiresAt: Date.now() + 3600_000, fromReelId: '', caption: '', ...extra });

async function recordVideo() {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const page = await browser.newPage();
    const b64 = await page.evaluate(() => new Promise((resolve, reject) => {
      const canvas = document.createElement('canvas'); canvas.width = 180; canvas.height = 320;
      const ctx = canvas.getContext('2d'); let frame = 0;
      const draw = window.setInterval(() => { ctx.fillStyle = `hsl(${(frame++ * 9) % 360},70%,45%)`; ctx.fillRect(0, 0, 180, 320); }, 40);
      const recorder = new MediaRecorder(canvas.captureStream(25), { mimeType: 'video/webm' });
      const chunks = [];
      recorder.ondataavailable = event => chunks.push(event.data);
      recorder.onstop = () => { window.clearInterval(draw); const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(new Blob(chunks, { type: 'video/webm' })); };
      recorder.start(); window.setTimeout(() => recorder.stop(), 2000);
    }));
    return Buffer.from(b64, 'base64');
  } finally { await browser.close(); }
}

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
    if (url.startsWith('https://res.cloudinary.com/') && /\/video\/upload\//.test(url) && !/\.(jpg|png)(\?|$)/.test(url) && VIDEO.bytes) return request.respond({ status: 200, contentType: 'video/webm', headers: { 'access-control-allow-origin': '*', 'accept-ranges': 'none' }, body: VIDEO.bytes });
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
async function login(page, who, target, marker) {
  if (marker === undefined) { marker = target; target = '/'; }
  await page.goto(`${stack.webUrl}${target}`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  if (!(await page.$('#echat-login-email'))) await page.evaluate(() => { const el = [...document.querySelectorAll('button,a')].find(item => /^log ?in$/i.test(item.innerText.trim()) && item.offsetParent); el?.click(); });
  await page.waitForSelector('#echat-login-email', { timeout: 20000 });
  await page.type('#echat-login-email', who.email);
  await page.type('#echat-current-password', who.password);
  await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
  assert.ok(await waitFor(async () => (await bodyText(page)).includes(marker), 25000), `${who.name} sees "${marker}"`);
  await closePrompts(page);
}
const box = (page, selector) => page.$eval(selector, el => { const b = el.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), left: Math.round(b.left), right: Math.round(b.right), radius: getComputedStyle(el).borderTopLeftRadius }; });
const clickSel = (page, selector) => page.evaluate(sel => { const el = [...document.querySelectorAll(sel)].filter(item => item.getClientRects().length).pop(); el?.click(); return Boolean(el); }, selector);
/** Click inside the reel that is on screen now (the next reel is already loaded below it). */
const clickCurrent = (page, selector) => page.evaluate(sel => {
  const feed = document.querySelector('[aria-label="Reels feed"]').getBoundingClientRect();
  const shown = s => { const b = s.getBoundingClientRect(); return Math.max(0, Math.min(b.bottom, feed.bottom) - Math.max(b.top, feed.top)); };
  const slide = [...document.querySelectorAll('[aria-label="Reels feed"] [data-reel-slide]')].sort((a, b) => shown(b) - shown(a))[0];
  const el = slide?.querySelector(sel);
  el?.click();
  return Boolean(el);
}, selector);
/** Text of the reel covering most of the screen. */
const currentSlide = page => page.evaluate(() => {
  const feed = document.querySelector('[aria-label="Reels feed"]').getBoundingClientRect();
  const shown = s => { const b = s.getBoundingClientRect(); return Math.max(0, Math.min(b.bottom, feed.bottom) - Math.max(b.top, feed.top)); };
  return [...document.querySelectorAll('[aria-label="Reels feed"] [data-reel-slide]')].sort((a, b) => shown(b) - shown(a))[0]?.innerText || '';
});
/** The full-screen player's videos: which are playing, their time, muted, loop. */
const videos = page => page.$$eval('[aria-label="Reels feed"] video', els => els.map(v => ({ playing: !v.paused && !v.ended, time: v.currentTime, muted: v.muted })));
const activeVideo = async page => (await videos(page)).filter(v => v.playing);

describe('eChat Home Stories + Reels, Facebook style (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it('stories, feed reels, full-screen player and Back to the same feed place; Echat Chat unchanged', async () => {
    VIDEO.bytes = await recordVideo();
    assert.ok(VIDEO.bytes.length > 1000, 'a real test video was recorded');
    const me = await newAccount('Ola Reels');
    const friends = [];
    for (const name of ['Ama Story', 'Bai Story', 'Kofi Story with a very long name indeed']) {
      const friend = await newAccount(name);
      assert.ok((await call(friend, 'POST', '/api/friends/request', { toUserId: me.uid })).status < 300);
      assert.ok((await call(me, 'POST', '/api/friends/accept', { fromUserId: friend.uid })).status < 300);
      friends.push(friend);
    }
    const stamp = Date.now().toString(36);
    for (const [i, friend] of friends.entries()) await writeDoc('stories', `st_${stamp}_${i}`, storyDoc(friend, [me, friend], { createdAt: Date.now() - i * 1000 }));
    for (let i = 1; i <= 8; i++) assert.ok((await call(friends[0], 'POST', '/api/posts', { content: `Feed post ${i} ${stamp}\n${'Words to make the post tall. '.repeat(8)}`, privacy: 'public' })).status < 300);
    const creator = friends[1];
    const longCaption = `Reel one ${stamp} good vibes only. ${'This caption keeps going so it needs the more button to read all of it. '.repeat(4)}`;
    const reelIds = [`r1_${stamp}`, `r2_${stamp}`, `r3_${stamp}`];
    await writeDoc('reels', reelIds[0], reelDoc(creator, { caption: longCaption, views: 12345, createdAt: Date.now() }));
    await writeDoc('reels', reelIds[1], reelDoc(creator, { caption: `Reel two ${stamp}`, views: 45000, createdAt: Date.now() - 1000 }));
    await writeDoc('reels', reelIds[2], reelDoc(creator, { caption: `Photo reel ${stamp}`, mediaType: 'image', mediaUrl: `${CDN}/photo-reel.jpg`, views: 7, createdAt: Date.now() - 2000 }));

    const phone = await openBrowser({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    try {
      const { page, errors } = phone;
      await login(page, me, `Feed post 8 ${stamp}`);
      const cdp = await page.createCDPSession();

      // ---------- Stories ----------
      await page.waitForSelector('[data-testid=feed-stories] [data-testid=story-card]', { timeout: 20000 });
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=feed-stories] [data-testid=story-card]')).length >= 3, 15000), 'friends\' stories');
      const section = await page.$eval('[data-testid=feed-stories]', el => { const s = getComputedStyle(el); return { bg: s.backgroundColor, blur: s.backdropFilter, header: el.querySelector('[data-testid=stories-header]').innerText }; });
      assert.equal(section.bg, 'rgb(255, 255, 255)', 'plain white');
      assert.equal(section.blur, 'none', 'no glass');
      assert.match(section.header, /Stories/);
      for (const id of ['stories-header-create', 'stories-more', 'stories-hide']) assert.ok(await page.$(`[data-testid=${id}]`), id);
      assert.equal(await page.$eval('[data-testid=stories-header-create]', el => getComputedStyle(el).backgroundColor), 'rgb(11, 92, 63)', 'Echat-green + (branding 2026-12-27)');
      const card = await box(page, '[data-testid=feed-stories] [data-testid=story-card]');
      assert.ok(card.w >= 96 && card.w <= 110 && Math.abs(card.h - card.w * 20 / 11) <= 2, `story card ~110x200 (${JSON.stringify(card)})`);
      assert.equal(card.radius, '12px');
      const ring = await page.$eval('[data-testid=feed-stories] [data-testid=story-card][data-seen=false] [data-testid=story-ring]', el => ({ size: el.getBoundingClientRect().width, bg: getComputedStyle(el).backgroundColor, inner: getComputedStyle(el.firstElementChild).borderTopColor }));
      assert.equal(Math.round(ring.size), 40);
      assert.equal(ring.bg, 'rgb(11, 92, 63)', 'Echat-green ring (branding 2026-12-27)');
      assert.equal(ring.inner, 'rgb(255, 255, 255)', 'thin white separation');
      const names = await page.$$eval('[data-testid=feed-stories] [data-testid=story-name]', els => els.map(el => ({ text: el.innerText, size: getComputedStyle(el).fontSize, clamp: getComputedStyle(el).webkitLineClamp, h: el.getBoundingClientRect().height })));
      assert.ok(names.every(n => n.size === '13px' && n.clamp === '2'), 'names 13px bold, max two lines');
      // Three full cards and part of the next one; the row scrolls sideways, the page doesn't.
      const row = await page.$eval('[data-testid=feed-stories] [data-testid=story-cards]', el => { const r = el.getBoundingClientRect(); const cards = [...el.children].map(c => c.getBoundingClientRect()); return { full: cards.filter(c => c.left >= r.left - 1 && c.right <= r.right + 1).length, partial: cards.some(c => c.left < r.right - 4 && c.right > r.right + 1), scrolls: el.scrollWidth > el.clientWidth, scrollbar: getComputedStyle(el).scrollbarWidth }; });
      assert.ok(row.full >= 3 && row.partial, `three cards and part of the next ${JSON.stringify(row)}`);
      assert.ok(row.scrolls && row.scrollbar === 'none');
      await page.$eval('[data-testid=feed-stories] [data-testid=story-cards]', el => { el.scrollLeft = 200; });
      assert.ok(await waitFor(() => page.$eval('[data-testid=feed-stories] [data-testid=story-cards]', el => el.scrollLeft > 0), 3000), 'stories scroll sideways');
      await page.$eval('[data-testid=feed-stories] [data-testid=story-cards]', el => { el.scrollLeft = 0; });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no sideways page scroll');
      await page.screenshot({ path: path.join(SHOTS, 'fb-stories-iphone.png'), clip: { x: 0, y: 0, width: 390, height: 700 } });
      // Create story (card and header +), the more menu, opening a friend's story.
      for (const sel of ['[data-testid=feed-stories] [data-testid=create-story-card]', '[data-testid=stories-header-create]']) {
        await clickSel(page, sel);
        assert.ok(await waitFor(async () => Boolean(await page.$('[role=dialog][aria-label="Add to story"]')), 5000), `Create story from ${sel}`);
        await clickSel(page, '[role=dialog][aria-label="Add to story"] button[aria-label="Close"]');
        await waitFor(async () => !(await page.$('[role=dialog][aria-label="Add to story"]')), 5000);
      }
      await clickSel(page, '[data-testid=stories-more]');
      assert.ok(await waitFor(async () => /Create story[\s\S]*Hide stories for now/.test(await page.$eval('[data-testid=stories-options]', el => el.innerText).catch(() => '')), 5000), 'stories options');
      await clickSel(page, '[role=dialog][aria-label="Stories options"] button[aria-label="Close"]');
      await clickSel(page, '[data-testid=feed-stories] [data-testid=story-card]');
      assert.ok(await waitFor(async () => Boolean(await page.$('button[aria-label="Close stories"]')), 8000), 'a friend\'s story opens');
      await clickSel(page, 'button[aria-label="Close stories"]');
      assert.ok(await waitFor(async () => !(await page.$('button[aria-label="Close stories"]')), 5000), 'story viewer closes');

      // ---------- Reels section in the feed ----------
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=feed-reel-card]')).length >= 3, 20000), 'feed reels');
      const reelsSection = await page.$eval('[data-testid=feed-reels]', el => ({ bg: getComputedStyle(el).backgroundColor, header: el.querySelector('[data-testid=reels-header]').innerText }));
      assert.equal(reelsSection.bg, 'rgb(255, 255, 255)');
      assert.match(reelsSection.header, /Reels/);
      const reelCard = await box(page, '[data-testid=feed-reel-card]');
      assert.deepEqual([reelCard.w, reelCard.h, reelCard.radius], [160, 280, '12px'], 'reel card 160x280');
      const overlays = await page.$$eval('[data-testid=feed-reel-views]', els => els.map(el => el.innerText.trim()));
      assert.deepEqual(overlays.slice(0, 3), ['12.3K', '45.0K', '7'], 'real view counts, nothing else on the cards');
      assert.ok(!(await page.$eval('[data-testid=feed-reels-row]', el => el.innerText)).includes('Reel one'), 'no titles on the cards');
      assert.equal(await page.$$eval('[data-testid=feed-reels-row] [data-testid=feed-reel-card] [role=button], [data-testid=feed-reels-row] [data-testid=feed-reel-card] button', els => els.length), 0, 'no sound button on the cards');
      assert.ok(await page.$$eval('[data-testid=feed-reels-row] video', els => els.every(v => v.muted)), 'card previews play silently');
      const reelRow = await page.$eval('[data-testid=feed-reels-row]', el => { const r = el.getBoundingClientRect(); const cards = [...el.children].map(c => c.getBoundingClientRect()); return { full: cards.filter(c => c.left >= r.left - 1 && c.right <= r.right + 1).length, partial: cards.some(c => c.left < r.right - 4 && c.right > r.right + 1) }; });
      assert.ok(reelRow.full === 2 && reelRow.partial, `two cards and part of the next ${JSON.stringify(reelRow)}`);
      await clickSel(page, '[data-testid=feed-reels-more]');
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=feed-reels-see-all]')), 5000), 'reels options');
      await clickSel(page, '[role=dialog][aria-label="Reels options"] button[aria-label="Close"]');
      await page.evaluate(() => document.querySelector('[data-testid=feed-reels]').scrollIntoView({ block: 'center' }));
      await sleep(800);
      await page.screenshot({ path: path.join(SHOTS, 'fb-feed-reels-iphone.png') });

      // ---------- Full-screen player, then Back to the same place ----------
      await page.evaluate(() => { document.querySelector('.ec-home-feed > [id^="post-"]').__keep = 'same-node'; });
      const feedY = await page.evaluate(() => Math.round(window.scrollY));
      assert.ok(feedY > 100, 'scrolled down the feed');
      await clickSel(page, '[data-testid=feed-reel-card]');
      assert.ok(await waitFor(async () => new URL(page.url()).pathname === '/reels', 5000));
      assert.ok(await waitFor(async () => (await page.$eval('[aria-label="Reels feed"]', el => el.innerText).catch(() => '')).includes(`Reel one ${stamp}`), 15000), 'opens at the tapped reel');
      // Top: Reels, search, camera, sound.
      for (const sel of ['[data-testid=reels-search]', '[data-testid=reels-camera]', '[data-testid=reels-sound]']) assert.ok(await page.$(sel), sel);
      // Mark the reel on screen (another reel is loaded above it) so the checks below read that one.
      await sleep(800);
      assert.ok(await page.evaluate(() => {
        const feed = document.querySelector('[aria-label="Reels feed"]').getBoundingClientRect();
        const shown = s => { const b = s.getBoundingClientRect(); return Math.max(0, Math.min(b.bottom, feed.bottom) - Math.max(b.top, feed.top)); };
        const slide = [...document.querySelectorAll('[aria-label="Reels feed"] [data-reel-slide]')].sort((a, b) => shown(b) - shown(a))[0];
        slide?.setAttribute('data-current', '1');
        return Boolean(slide);
      }));
      assert.match(await currentSlide(page), new RegExp(`Reel one ${stamp}`), 'the tapped reel is the one on screen');
      // Creator, Follow, caption two lines + more, real audio line; rail: Like, Comments, Share, More.
      const info = await page.$eval('[data-current] [data-testid=reel-info]', el => el.innerText);
      assert.match(info, /Bai Story/);
      assert.match(info, /Follow/);
      assert.match(info, /Original audio/, 'a video has its own audio');
      assert.deepEqual(await page.$eval('[data-current] [data-testid=reel-actions]', el => [...el.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))), ['Like', 'Comments', 'Share', 'More']);
      assert.equal(await page.$eval('[data-current] [data-testid=reel-caption]', el => getComputedStyle(el).webkitLineClamp), '2');
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-current] [data-testid=reel-caption-more]')), 5000), '"more" shown for a long caption');
      // Tap "more" (again if the reel was just re-drawn while loading) until the whole caption shows.
      assert.ok(await waitFor(async () => {
        const clamp = await page.$eval('[data-current] [data-testid=reel-caption]', el => getComputedStyle(el).webkitLineClamp);
        if (clamp !== 'none') await clickCurrent(page, '[data-testid=reel-caption-more]');
        return clamp === 'none';
      }, 5000), 'more shows the whole caption');
      assert.equal(await page.$eval('[data-current] [data-testid=reel-caption-more]', el => el.innerText), 'less');
      // One video plays (muted to start), loops.
      assert.ok(await waitFor(async () => (await activeVideo(page)).length === 1, 10000), 'the reel plays');
      const t1 = (await activeVideo(page))[0].time;
      await sleep(2600);
      const playingNow = await activeVideo(page);
      assert.equal(playingNow.length, 1, 'only one video plays');
      assert.ok(playingNow[0].time < 2.2 && (playingNow[0].time !== t1), `it loops (${t1} -> ${playingNow[0].time})`);
      await page.screenshot({ path: path.join(SHOTS, 'fb-reels-player-iphone.png') });
      // Mute / unmute.
      const mutedBefore = (await activeVideo(page))[0].muted;
      await clickSel(page, '[data-testid=reels-sound]');
      assert.ok(await waitFor(async () => (await activeVideo(page))[0]?.muted === !mutedBefore, 3000), 'sound toggles');
      await clickSel(page, '[data-testid=reels-sound]');
      // Like / unlike with the real count.
      await clickCurrent(page, '[data-testid=reel-actions] button[aria-label="Like"]');
      assert.ok(await waitFor(async () => (await readCount(reelIds[0], 'likesCount')) === 1, 8000), 'like saved');
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-current] [data-testid=reel-actions] button[aria-label="Unlike"]')), 5000));
      await clickCurrent(page, '[data-testid=reel-actions] button[aria-label="Unlike"]');
      assert.ok(await waitFor(async () => (await readCount(reelIds[0], 'likesCount')) === 0, 8000), 'unlike saved');
      // Follow.
      await page.evaluate(() => [...document.querySelectorAll('[data-current] [data-testid=reel-info] button')].find(b => b.innerText.trim() === 'Follow')?.click());
      assert.ok(await waitFor(async () => (await page.$eval('[data-current] [data-testid=reel-info]', el => el.innerText)).includes('Following'), 8000), 'follow works');
      // Comments: open, write one, it shows.
      await clickCurrent(page, '[data-testid=reel-actions] button[aria-label="Comments"]');
      assert.ok(await waitFor(async () => Boolean(await page.$('[role=dialog] input[placeholder^="Add a comment"]')), 8000), 'comments open');
      await page.type('[role=dialog] input[placeholder^="Add a comment"]', `Nice one ${stamp}`);
      await clickSel(page, '[role=dialog] button[aria-label="Post comment"]');
      assert.ok(await waitFor(async () => (await page.$eval('[role=dialog]', el => el.innerText)).includes(`Nice one ${stamp}`), 10000), 'comment posted');
      assert.ok(await waitFor(async () => (await readCount(reelIds[0], 'commentsCount')) === 1, 8000), 'real comment count');
      await clickSel(page, '[role=dialog] button[aria-label="Close"]');
      await waitFor(async () => !(await page.$('[role=dialog]')), 5000);
      // Share opens the share sheet.
      await clickCurrent(page, '[data-testid=reel-actions] button[aria-label="Share"]');
      assert.ok(await waitFor(async () => Boolean(await page.$('[role=dialog]')), 5000), 'share sheet');
      await page.evaluate(() => document.querySelector('[role=dialog] button[aria-label="Close"]')?.click());
      await waitFor(async () => !(await page.$('[role=dialog]')), 5000);
      // Swipe up: the next reel plays, the first stops.
      await cdp.send('Input.synthesizeScrollGesture', { x: 195, y: 500, yDistance: -500, speed: 2500, gestureSourceType: 'touch' });
      assert.ok(await waitFor(async () => { const all = await videos(page); return all.filter(v => v.playing).length === 1 && all[0] && !all[0].playing; }, 8000), 'next reel plays, previous paused');
      assert.ok(await waitFor(async () => (await page.$eval('[aria-label="Reels feed"]', el => { const r = el.getBoundingClientRect(); return [...el.querySelectorAll('[data-reel-slide]')].find(s => Math.abs(s.getBoundingClientRect().top - r.top) < 4)?.innerText || ''; })).includes(`Reel two ${stamp}`), 5000), 'snapped to reel two');
      // The photo reel has no audio info: no music line.
      const photoSlide = await page.$$eval('[aria-label="Reels feed"] [data-reel-slide]', (els, words) => els.find(el => el.innerText.includes(words))?.innerText || null, `Photo reel ${stamp}`);
      assert.ok(photoSlide, 'the photo reel is in the player');
      assert.ok(!photoSlide.includes('Original audio'), 'no made-up audio line on a photo reel');
      assert.match(await currentSlide(page), /Original audio/, 'a video reel keeps its real audio line');
      // Back: Home exactly where it was, same posts (not reloaded).
      await clickSel(page, 'button[aria-label="Back"]');
      assert.ok(await waitFor(async () => ['/home', '/', '/feed'].includes(new URL(page.url()).pathname), 5000));
      await sleep(500);
      assert.ok(Math.abs((await page.evaluate(() => Math.round(window.scrollY))) - feedY) <= 2, `same feed place (${feedY})`);
      assert.equal(await page.evaluate(() => document.querySelector('.ec-home-feed > [id^="post-"]').__keep), 'same-node', 'the feed was not reloaded');
      assert.equal((await videos(page)).length, 0, 'no reel video left playing');
      // Phone Back from Reels (the Reels tab) also returns to the same place.
      await page.evaluate(() => [...document.querySelectorAll('nav[aria-label="Mobile navigation"] button')].find(b => b.innerText.trim().split('\n').pop() === 'Reels')?.click());
      assert.ok(await waitFor(async () => new URL(page.url()).pathname === '/reels', 5000));
      await sleep(600);
      await page.goBack();
      assert.ok(await waitFor(async () => new URL(page.url()).pathname !== '/reels', 5000));
      await sleep(500);
      assert.ok(Math.abs((await page.evaluate(() => Math.round(window.scrollY))) - feedY) <= 2, 'phone Back: same feed place');
      // Search and camera are real.
      await page.evaluate(() => [...document.querySelectorAll('nav[aria-label="Mobile navigation"] button')].find(b => b.innerText.trim().split('\n').pop() === 'Reels')?.click());
      await page.waitForSelector('[data-testid=reels-camera]', { timeout: 8000 });
      await clickSel(page, '[data-testid=reels-camera]');
      assert.ok(await waitFor(async () => /reel/i.test(await page.evaluate(() => [...document.querySelectorAll('[role=dialog], header, h1, h2')].map(e => e.innerText).join(' '))) && (await page.$$('[role=dialog]')).length > 0, 8000), 'camera opens Create reel');
      await page.keyboard.press('Escape');
      await page.goto(`${stack.webUrl}/reels`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid=reels-search]', { timeout: 15000 });
      await clickSel(page, '[data-testid=reels-search]');
      assert.ok(await waitFor(async () => new URL(page.url()).pathname === '/search', 5000), 'search opens eChat search');

      // X hides Stories and Reels for this visit only.
      await page.goto(`${stack.webUrl}/home`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid=stories-hide]', { timeout: 20000 });
      await clickSel(page, '[data-testid=stories-hide]');
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=feed-stories]')), 3000), 'stories hidden');
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=feed-reels-hide]')), 15000));
      await clickSel(page, '[data-testid=feed-reels-hide]');
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=feed-reels]')), 3000), 'reels hidden');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid=feed-composer]', { timeout: 20000 });
      await sleep(2500);
      assert.ok(!(await page.$('[data-testid=feed-stories]')) && !(await page.$('[data-testid=feed-reels]')), 'still hidden after a reload (same visit)');
      assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), [], 'no page errors');
    } finally { await phone.browser.close(); }

    // A new visit shows them again; small phone and tablet fit.
    for (const [name, viewport] of [['small-phone', { width: 320, height: 640, isMobile: true, hasTouch: true }], ['tablet', { width: 820, height: 1180, isMobile: true, hasTouch: true }]]) {
      const run = await openBrowser(viewport);
      try {
        const { page, errors } = run;
        await login(page, me, `Feed post 8 ${stamp}`);
        await page.waitForSelector('[data-testid=feed-stories] [data-testid=story-card]', { timeout: 20000 });
        assert.ok(await waitFor(async () => (await page.$$('[data-testid=feed-reel-card]')).length >= 2, 20000), `${name}: reels back on a new visit`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${name}: no sideways page scroll`);
        const s = await box(page, '[data-testid=feed-stories] [data-testid=story-card]');
        const r = await box(page, '[data-testid=feed-reel-card]');
        assert.ok(s.w >= 96 && s.w <= 110, `${name}: story card ${s.w}`);
        assert.ok(r.w >= 132 && r.w <= 160 && Math.abs(r.h - r.w * 7 / 4) <= 2, `${name}: reel card ${r.w}x${r.h}`);
        await page.evaluate(() => document.querySelector('[data-testid=feed-reels]').scrollIntoView({ block: 'center' }));
        await sleep(500);
        await page.screenshot({ path: path.join(SHOTS, `fb-home-${name}.png`) });
        assert.deepEqual(errors.filter(message => !/^Failed to fetch$/.test(message)), [], 'no page errors');
      } finally { await run.browser.close(); }
    }

    // Echat Chat's Updates keeps its own WhatsApp-style list (green +, no Facebook header, no Facebook blue).
    const chat = await openBrowser({ width: 390, height: 844, isMobile: true, hasTouch: true });
    try {
      const { page } = chat;
      await login(page, me, '/chat?from=echat', 'Chats');
      await page.evaluate(() => document.querySelector('[data-testid=chat-tab-updates]')?.click());
      await page.waitForSelector('[data-testid=status-tab] [data-testid=updates-my-status]', { timeout: 15000 });
      assert.equal(await page.$('[data-testid=status-tab] [data-testid=stories-header]'), null, 'no Facebook header in Echat Chat');
      assert.equal(await page.$('[data-testid=status-tab] [data-testid=create-story-card]'), null, 'no Facebook cards in Echat Chat');
      const plus = await page.$eval('[data-testid=updates-my-status] span[aria-hidden=true]', el => getComputedStyle(el).backgroundColor);
      assert.equal(plus, 'rgb(11, 92, 63)', 'Echat green +');
    } finally { await chat.browser.close(); }
  });
});
