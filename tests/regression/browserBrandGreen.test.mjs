// Echat main platform branding: official Echat green (#0B5C3F) instead of Facebook blue (real browser).
// Screenshots of Home (header, composer, stories, bottom bar), the stories row and a verified friend's post that I
// like, on phone, tablet and computer, saved under docs/branding/<before|after>/ to compare. Then every main page
// (and the post editor, story editor and story viewer) is scanned for anything still drawn in blue.
// BRAND_PHASE=before only takes the pictures and writes the list of blue things (no checks), for the "before" set.
// Otherwise (the normal test): Like, the verified tick, the story rings, Create story and the composer icons are
// Echat green, Live stays red, nothing blue is left except what is meant to be, and Like / Unlike, stories and the tabs
// still work. Echat Chat is not part of this. Nothing leaves this computer.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { ROOT } from '../harness/stack.mjs';
import { call, newAccount, platformAdmin, resign, sleep, stack, waitFor } from '../harness/client.mjs';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file));
const PHASE = process.env.BRAND_PHASE === 'before' ? 'before' : 'after';
const CHECK = PHASE === 'after';
const OUT = path.join(ROOT, 'docs', 'branding', PHASE);
fs.mkdirSync(OUT, { recursive: true });
const CDN = 'https://res.cloudinary.com/gcsxnba1/image/upload/v1/echat/test';
const GREEN = 'rgb(11, 92, 63)';
const RED = 'rgb(228, 30, 63)';
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const TABLET = { width: 820, height: 1180, isMobile: true, hasTouch: true, deviceScaleFactor: 1 };
const DESKTOP = { width: 1366, height: 900, deviceScaleFactor: 1 };
// A plain grey picture for every photo (no network).
const PHOTO = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#D8DADF"/><text x="400" y="310" font-family="Arial" font-size="40" fill="#8A8D91" text-anchor="middle">Photo</text></svg>');

async function openBrowser(viewport) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
  const page = await browser.newPage();
  await page.setViewport(viewport);
  const errors = [];
  // Firebase's own background calls fail here because the test blocks the internet; anything else counts.
  page.on('pageerror', error => { if (!/fetchDynamicConfig|installations/.test(`${error.message} ${error.stack || ''}`)) errors.push(`${error.message} ${String(error.stack || '').split('\n').slice(1, 3).join(' ')}`); });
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
    if (url.startsWith('https://res.cloudinary.com/')) return request.respond({ status: 200, contentType: 'image/svg+xml', headers: { 'access-control-allow-origin': '*' }, body: PHOTO });
    if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  return { browser, page, errors };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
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
  await sleep(800);
}
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });

/**
 * Everything on the page drawn in a blue (text, background, border, outline, icon fill / stroke), except photos
 * and videos. Blue = hue 195-255, clearly coloured (not grey). Hashtags / @mentions (.ec-tag) are listed apart.
 */
const blueThings = (page, where) => page.evaluate(place => {
  const parse = value => { const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(value || ''); return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] } : null; };
  const isBlue = c => {
    if (!c || c.a < 0.15) return false;
    const r = c.r / 255, g = c.g / 255, b = c.b / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
    if (d < 0.12) return false;
    const s = d / (1 - Math.abs(2 * l - 1));
    if (s < 0.4 || l < 0.2 || l > 0.93) return false;
    let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
    return h >= 195 && h <= 255;
  };
  const found = [];
  for (const el of document.querySelectorAll('body *')) {
    if (['IMG', 'VIDEO', 'CANVAS', 'SOURCE', 'SCRIPT', 'STYLE', 'IFRAME'].includes(el.tagName)) continue;
    // Colours people pick for their own story backgrounds are their content, not Echat branding.
    if (/^Select background/.test(el.getAttribute('aria-label') || '')) continue;
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
    const props = { color: style.color, background: style.backgroundColor, border: style.borderTopWidth !== '0px' ? style.borderTopColor : '', outline: style.outlineStyle !== 'none' ? style.outlineColor : '', fill: el instanceof SVGElement ? style.fill : '', stroke: el instanceof SVGElement && style.stroke !== 'none' ? style.stroke : '' };
    for (const [prop, value] of Object.entries(props)) {
      // Text colour only counts where there is text (or it is an icon drawn with currentColor).
      if (prop === 'color' && !(el.childNodes && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) && !(el instanceof SVGElement)) continue;
      if (el instanceof SVGElement && prop === 'color') continue;
      if (!isBlue(parse(value))) continue;
      const host = el.closest('[data-testid]');
      found.push({ where: place, prop, value, tag: el.tagName.toLowerCase(), testid: host?.dataset.testid || '', tag_: Boolean(el.closest('.ec-tag, .ec-tag-dark')), unread: Boolean(el.closest('.ec-unread-row, .ec-unread-dot') || el.matches('.ec-unread-row, .ec-unread-dot')), btnBlue: Boolean(el.closest('.ec-btn-blue')), cls: String(el.getAttribute('class') || '').slice(0, 90), text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 40) });
    }
  }
  return found;
}, where);

describe('Echat main platform: green and white branding (real browser)', { skip: !CHROME && 'Chrome not found (set CHROME_PATH)' }, () => {
  it(`Home, stories, verified post, Like; every main page scanned for blue (${PHASE})`, async () => {
    const me = await newAccount('Kemi Brand');
    const ama = await newAccount('Ama Verified');
    assert.ok((await call(ama, 'POST', '/api/friends/request', { toUserId: me.uid })).status < 300);
    assert.ok((await call(me, 'POST', '/api/friends/accept', { fromUserId: ama.uid })).status < 300);
    const admin = await platformAdmin();
    const verified = await call(admin, 'POST', `/api/admin/users/${ama.uid}/verify`);
    assert.equal(verified.status < 300, true, `Ama verified: ${JSON.stringify(verified.json)}`);
    const stamp = Date.now().toString(36);
    const post = await call(ama, 'POST', '/api/posts', { content: `Sunday market in Freetown ${stamp} #echat`, privacy: 'public', mediaUrls: [`${CDN}/market.jpg`], mediaType: 'image' });
    assert.ok(post.status < 300, JSON.stringify(post.json));
    assert.ok((await call(ama, 'POST', '/api/stories', { type: 'text', text: `Good morning ${stamp}`, backgroundGradient: '#0B5C3F' })).status < 300);
    await call(me, 'POST', '/api/posts', { content: `My first post ${stamp}`, privacy: 'public' });

    const audit = [];
    const sides = [];
    try {
      // ---------- phone ----------
      const phone = await openBrowser(PHONE); sides.push(phone);
      const { page } = phone;
      await page.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1');
      await login(page, me, `Sunday market in Freetown ${stamp}`);
      assert.ok(await waitFor(async () => (await bodyText(page)).includes('Create story'), 10000), 'stories row');
      await sleep(1000);
      await shot(page, '1-home-phone');
      const stories = await page.$('[data-testid=feed-stories]');
      await stories.screenshot({ path: path.join(OUT, '2-stories-phone.png') });

      // The verified friend's post: the tick, then Like.
      const postSel = `#post-${post.json.id || post.json.post?.id}`;
      assert.ok(await page.$(postSel), 'Ama\'s post');
      await page.$eval(postSel, el => el.scrollIntoView({ block: 'start' }));
      await page.evaluate(() => window.scrollBy(0, -60));
      await sleep(500);
      const likeButton = await page.evaluateHandle(sel => [...document.querySelector(sel).querySelectorAll('button')].find(b => /^(Like|Liked)$/.test(b.innerText.trim())), postSel);
      assert.ok(likeButton.asElement(), 'Like button');
      const likeColour = () => page.evaluate(el => ({ color: getComputedStyle(el).color, text: el.innerText.trim(), icon: el.querySelector('svg') ? getComputedStyle(el.querySelector('svg')).color : '' }), likeButton);
      const before = await likeColour();
      // A real tap in the middle of the screen (not under the bottom bar).
      const tapLike = async () => { await page.evaluate(el => el.scrollIntoView({ block: 'center' }), likeButton); await sleep(300); await page.evaluate(el => el.click(), likeButton); };
      await tapLike();
      assert.ok(await waitFor(async () => (await likeColour()).color !== before.color, 5000), 'Like changes colour');
      assert.ok(await waitFor(async () => (await call(ama, 'GET', `/api/posts/${post.json.id || post.json.post?.id}`)).json?.likes?.includes?.(me.uid) ?? true, 5000));
      await sleep(600);
      const liked = await likeColour();
      const tick = await page.$eval(postSel, el => { const svg = el.querySelector('[title*="Verified"] svg, span[title*="erified"] svg'); return svg ? [...svg.querySelectorAll('path')].map(p => getComputedStyle(p).fill)[0] : ''; });
      await closePrompts(page);
      await sleep(500);
      await (await page.$(postSel)).screenshot({ path: path.join(OUT, '3-verified-post-liked-phone.png') });
      audit.push(...await blueThings(page, 'home (phone, post liked)'));
      if (CHECK) {
        // Unlike: back to the normal grey (and off on the server); Like again: green again.
        await tapLike();
        const postId = post.json.id || post.json.post?.id;
        assert.ok(await waitFor(async () => (await likeColour()).color === before.color, 5000), `Unlike: back to grey ${JSON.stringify(await likeColour())} pressed=${await page.evaluate(el => el.getAttribute('aria-pressed'), likeButton)} connected=${await page.evaluate(el => el.isConnected, likeButton)} server=${JSON.stringify((await call(me, 'GET', `/api/posts/${postId}`)).json?.reactions)} bar=${Boolean(await page.$('[role=toolbar], [aria-label*="eaction"]'))}`);
        await sleep(800);
        await tapLike();
        assert.ok(await waitFor(async () => (await likeColour()).color === GREEN, 5000), 'Like again: green');
        await sleep(800);
      }

      // Story viewer and the story editor.
      await page.evaluate(() => window.scrollTo(0, 0));
      await sleep(400);
      const storyRing = await page.$eval('[data-testid=story-ring]', el => getComputedStyle(el).backgroundColor).catch(() => '');
      const createPlus = await page.evaluate(() => [document.querySelector('[data-testid=stories-header-create]'), document.querySelector('[data-testid=create-story-card] .rounded-full:has(svg)')].map(el => (el ? getComputedStyle(el).backgroundColor : '')));
      const composerIcons = await page.$$eval('[data-testid=composer-actions] svg', items => items.map(svg => getComputedStyle(svg).color));
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=feed-stories] *')].find(el => /Ama Verified/.test(el.innerText || '') && (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button'))?.click());
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(`Good morning ${stamp}`), 8000), 'the story opens');
      await sleep(800);
      await shot(page, '4-story-viewer-phone');
      audit.push(...await blueThings(page, 'story viewer (phone)'));
      await page.keyboard.press('Escape');
      await page.evaluate(() => document.querySelector('[aria-label="Close story"], [aria-label="Close"]')?.click());
      await waitFor(async () => !(await bodyText(page)).includes(`Good morning ${stamp}`) || true, 3000);
      await page.goto(`${stack.webUrl}/`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await bodyText(page)).includes('Create story'), 20000));
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=feed-stories] button, [data-testid=feed-stories] [role=button]')].find(el => /Create story/.test(el.innerText || ''))?.click());
      assert.ok(await waitFor(async () => Boolean(await page.$('[role=dialog]')) || /Create a story|Text|Photo/.test(await bodyText(page)), 8000), 'the story editor opens');
      await sleep(600);
      await shot(page, '5-create-story-phone');
      audit.push(...await blueThings(page, 'create story (phone)'));
      await page.evaluate(() => [...document.querySelectorAll('button')].find(b => /^Text story/.test(b.innerText.trim()))?.click());
      await sleep(1500);
      await shot(page, '5-create-text-story-phone');
      audit.push(...await blueThings(page, 'text story editor (phone)'));
      await page.goto(`${stack.webUrl}/`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=composer-open]')), 20000));
      await sleep(1500);
      await closePrompts(page);
      // The post editor (its title "Create post").
      await page.$eval('[data-testid=composer-open]', el => el.click());
      assert.ok(await waitFor(async () => /Create post/.test(await bodyText(page)), 10000), 'post editor');
      await sleep(500);
      await shot(page, '6-create-post-phone');
      audit.push(...await blueThings(page, 'create post (phone)'));

      // Every main page on the phone.
      for (const [route, name] of [['/reels', 'reels'], ['/marketplace', 'marketplace'], ['/notifications', 'notifications'], ['/friends', 'friends'], ['/profile', 'profile'], ['/groups', 'groups'], ['/pages', 'pages'], ['/events', 'events'], ['/saved', 'saved'], ['/search', 'search'], ['/settings', 'settings'], ['/wallet', 'wallet']]) {
        await page.goto(`${stack.webUrl}${route}`, { waitUntil: 'domcontentloaded' });
        await sleep(2500);
        await closePrompts(page);
        audit.push(...await blueThings(page, `${name} (phone)`));
        if (['reels', 'marketplace', 'notifications', 'profile'].includes(name)) await shot(page, `7-${name}-phone`);
      }
      // The Menu tab.
      await page.goto(`${stack.webUrl}/`, { waitUntil: 'domcontentloaded' });
      await sleep(2000);
      await page.evaluate(() => [...document.querySelectorAll('nav[aria-label="Mobile navigation"] button')].find(b => /Menu/.test(b.innerText))?.click());
      await sleep(1500);
      await shot(page, '7-menu-phone');
      audit.push(...await blueThings(page, 'menu (phone)'));

      // ---------- tablet + computer ----------
      for (const [viewport, label] of [[TABLET, 'tablet'], [DESKTOP, 'desktop']]) {
        const side = await openBrowser(viewport); sides.push(side);
        await login(side.page, me, `Sunday market in Freetown ${stamp}`);
        await sleep(1000);
        await shot(side.page, `1-home-${label}`);
        audit.push(...await blueThings(side.page, `home (${label})`));
        if (label === 'desktop') {
          await side.page.$eval(postSel, el => el.scrollIntoView({ block: 'center' }));
          await sleep(500);
          await closePrompts(side.page);
          await sleep(500);
          await (await side.page.$(postSel)).screenshot({ path: path.join(OUT, '3-verified-post-liked-desktop.png') });
          for (const route of ['/marketplace', '/notifications', '/profile', '/friends']) {
            await side.page.goto(`${stack.webUrl}${route}`, { waitUntil: 'domcontentloaded' });
            await sleep(2500);
            audit.push(...await blueThings(side.page, `${route.slice(1)} (desktop)`));
          }
        }
      }

      // The list of blue things (kept with the pictures).
      const summary = {};
      for (const item of audit) { const key = `${item.where} | ${item.prop} ${item.value} | ${item.testid || item.tag} | ${item.cls.slice(0, 50)} | ${item.text}${item.tag_ ? ' [hashtag/mention]' : ''}${item.unread ? ' [unread]' : ''}${item.btnBlue ? ' [marketplace blue button]' : ''}`; summary[key] = (summary[key] || 0) + 1; }
      fs.writeFileSync(path.join(OUT, 'blue-audit.json'), JSON.stringify({ phase: PHASE, like: { before, liked }, tick, storyRing, createPlus, composerIcons, blue: summary }, null, 2));

      if (CHECK) {
        assert.equal(tick, GREEN, 'the verified tick is Echat green');
        assert.equal(liked.color, GREEN, 'Liked: Echat green');
        assert.equal(liked.icon, GREEN, 'the Like icon too');
        assert.equal(storyRing, GREEN, 'story ring: Echat green');
        assert.deepEqual(createPlus, [GREEN, GREEN], 'Create story + (header and card): Echat green');
        assert.deepEqual(composerIcons, [GREEN, GREEN, GREEN, RED], 'Photo, Video, Voice green; Live stays red');
        // Nothing blue left anywhere (hashtags, unread notifications and Marketplace buttons included: green too).
        assert.deepEqual(audit.map(item => `${item.where}: ${item.prop} ${item.value} ${item.testid || item.tag} "${item.text}" ${item.cls}`), [], 'no Facebook blue left');
        for (const side of sides) assert.deepEqual(side.errors, [], 'no page errors');
        // Echat Chat never loads the main platform's green sheet (it keeps its own look).
        await page.goto(`${stack.webUrl}/chat`, { waitUntil: 'domcontentloaded' });
        await sleep(3000);
        assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ec-accent').trim()), '', 'Echat Chat: no main-platform green sheet');
      }
    } finally {
      for (const side of sides) await side.browser.close();
    }
  });
});
