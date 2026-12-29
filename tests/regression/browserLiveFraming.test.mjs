// Echat Live camera framing (main platform), real Chrome + real video (local LiveKit):
// - host phone upright: the camera is asked for an upright (9:16) picture, and the host's video box has the video's
//   own shape (no crop of the face, no empty borders, nothing stretched);
// - viewer phone upright: the video box has the host's video shape and uses the screen (not a small video in a wide box);
// - viewer turns the phone sideways: the video fills the screen as much as its shape allows, still whole;
// - host turns the phone sideways: the same camera turns to 16:9 without stopping the live, viewers follow;
// - flip camera keeps the shape; a small Android screen and a computer viewer also get the right shape;
// - comments still work.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { newAccount, sleep, stack, waitFor } from '../harness/client.mjs';
import { DESKTOP, LIVE_BROWSER_SKIP, PHONE, SHOTS, approveCreator, bodyText, fsRead, goLiveFromScreen, login, openBrowser, startLocalLiveKit } from '../harness/liveBrowser.mjs';

const PHONE_SIDEWAYS = { width: 844, height: 390, isMobile: true, hasTouch: true, isLandscape: true };
// The phone still upright, but the on-screen keyboard is open: the page is wider than tall.
const PHONE_KEYBOARD = { width: 390, height: 300, isMobile: true, hasTouch: true };
const SMALL_ANDROID = { width: 360, height: 640, isMobile: true, hasTouch: true };

/** The host's camera as captured (what is sent to viewers). */
const hostCamera = page => page.evaluate(() => {
  const video = document.querySelector('[data-testid=live-host-video-box] video:not([data-testid=live-blur-fill])');
  const track = video?.srcObject?.getVideoTracks?.()[0];
  const settings = track?.getSettings?.() || {};
  return { id: track?.id || '', state: track?.readyState || '', width: settings.width || 0, height: settings.height || 0, shown: video ? `${video.videoWidth}x${video.videoHeight}` : '' };
});
/** A video box and the video in it: the box must have the video's shape, and the video is shown whole (contain). */
const boxOf = (page, boxSelector, videoSelector) => page.evaluate((boxSel, videoSel) => {
  const box = document.querySelector(boxSel);
  const video = videoSel ? document.querySelector(videoSel) : box?.querySelector('video:not([data-testid=live-blur-fill])');
  if (!box || !video) return null;
  const rect = box.getBoundingClientRect();
  return { width: rect.width, height: rect.height, videoAspect: video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 0, fit: getComputedStyle(video).objectFit, screenW: innerWidth, screenH: innerHeight };
}, boxSelector, videoSelector);
/** The empty part of a box (0 = the video fills it all): how much of the box the whole video does not cover. */
const emptyShare = box => {
  const boxAspect = box.width / box.height;
  return boxAspect > box.videoAspect ? 1 - box.videoAspect / boxAspect : 1 - boxAspect / box.videoAspect;
};
const videoMoving = page => page.evaluate(async () => {
  const video = document.querySelector('[data-testid=live-viewer-video]');
  if (!video || video.readyState < 2 || !video.videoWidth) return false;
  const start = video.currentTime;
  await new Promise(resolve => setTimeout(resolve, 800));
  return video.currentTime > start;
});
/** Labels and buttons over the viewer's video that run past its edge (cut off), if any. */
const overflowing = page => page.evaluate(() => {
  const pane = document.querySelector('[data-testid=live-video-pane]');
  if (!pane) return ['no pane'];
  const edge = pane.getBoundingClientRect();
  return [...pane.querySelectorAll('button, span')].filter(el => el.getClientRects().length && !el.closest('[role=menu]') && !el.closest('[data-testid=live-floating-comments]') && !el.closest('[data-testid=live-comment-overlay]')).map(el => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.width > 0 && (r.right > edge.right + 1 || r.left < edge.left - 1)).map(({ el }) => (el.getAttribute('aria-label') || el.innerText || el.tagName).slice(0, 30));
});
/**
 * Framed right: the whole picture (contain), or filling the screen by trimming ONLY the sides and at most 25% of
 * the width (cover of an upright video on an upright phone: no bars above and below, head and feet never cut).
 */
const framedRight = box => box.fit === 'contain' || (box.fit === 'cover' && box.videoAspect > box.width / box.height && 1 - (box.width / box.height) / box.videoAspect <= 0.25);
/** The box covers the whole screen (full-screen live). */
const fillsScreen = box => Math.round(box.width) >= box.screenW - 2 && Math.round(box.height) >= box.screenH - 2;
/** Shown and inside the screen (not pushed off by the keyboard or the video). */
const onScreen = (page, selector) => page.evaluate(sel => { const el = document.querySelector(sel); if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.top >= 0 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1; }, selector);
const viewerBox = page => boxOf(page, '[data-testid=live-video-pane]', '[data-testid=live-viewer-video]');
/** The blurred copy of the video behind a picture that doesn't fill the screen: shown, playing, edge to edge. */
const blurIn = (page, scope) => page.evaluate(sel => {
  const blur = document.querySelector(`${sel} [data-testid=live-blur-fill]`);
  if (!blur || blur.offsetParent === null) return { shown: false };
  const r = blur.getBoundingClientRect();
  return { shown: true, playing: blur.readyState >= 2 && blur.videoWidth > 0, fills: r.width >= innerWidth - 2 && r.height >= innerHeight - 2, blurred: /blur/.test(getComputedStyle(blur).filter) };
}, scope);
const blurFills = blur => blur.shown && blur.playing && blur.fills && blur.blurred;

describe('Echat Live camera framing: upright and sideways, host and viewers (real video, local LiveKit)', { skip: LIVE_BROWSER_SKIP }, () => {
  let stop;
  before(async () => { stop = await startLocalLiveKit(); });
  after(() => stop?.());

  it('full screen: setup, host and viewer upright and sideways, whole picture (never cropped), comments viewer → host at once, flip, laptop page', async () => {
    const host = await newAccount('Framing Host');
    const viewer = await newAccount('Framing Viewer');
    const H = await openBrowser(PHONE); const V = await openBrowser(PHONE); const D = await openBrowser(DESKTOP);
    try {
      // 1. Setup, phone upright: the camera preview fills the screen, upright, whole.
      await login(H.page, host, H.logs);
      await approveCreator(host);
      assert.equal(await H.page.evaluate(() => matchMedia('(orientation: portrait) and (pointer: coarse)').matches), true, 'an upright phone');
      let setupBox = null;
      await goLiveFromScreen(H, host, 'Framing live', 'live-framing-golive-fail', async step => {
        if (step === 1) {
          // Typing the title: the keyboard makes the page wide and short. The camera must stay upright.
          await H.page.setViewport(PHONE_KEYBOARD);
          await sleep(1500);
          await H.page.setViewport(PHONE);
          await sleep(500);
          assert.ok(await waitFor(async () => { setupBox = await boxOf(H.page, '[data-testid=live-setup-video-box]'); return setupBox?.videoAspect > 0 && setupBox.videoAspect < 1 && fillsScreen(setupBox); }, 10000), `setup preview: full screen, upright camera: ${JSON.stringify(setupBox)}`);
          assert.equal(setupBox.fit, 'cover', 'upright picture fills the upright screen (no bars above and below)');
          assert.ok(framedRight(setupBox), `only the sides trimmed: ${JSON.stringify(setupBox)}`);
          await H.page.screenshot({ path: path.join(SHOTS, 'live-framing-setup-upright.png') });
          // Stream from Laptop: a private page with the Server URL, the key (hidden), Copy, Show, Reset and the OBS steps.
          await H.page.$eval('[data-testid=live-setup-laptop]', el => el.click());
          assert.ok(await waitFor(async () => Boolean(await H.page.$('[data-testid=live-laptop]')), 5000), 'the laptop page opens');
          // No key yet: opening the page makes none (each key is a LiveKit ingress; the free plan allows 2).
          assert.ok(await waitFor(async () => (await H.page.$eval('[data-testid=live-laptop]', el => el.innerText)).includes('Create my stream key'), 10000), 'offers "Create my stream key"');
          const laptopText = await H.page.$eval('[data-testid=live-laptop]', el => el.innerText);
          for (const words of ['Server URL', 'Stream Key', 'Create my stream key', 'Use this key in OBS', 'Start Streaming', 'Keep your stream key private']) assert.ok(laptopText.includes(words), `laptop page shows "${words}"`);
          if (process.env.FAKE_LIVEKIT_URL) {
            const keys = (await (await fetch(`${process.env.FAKE_LIVEKIT_URL}/__ingress`)).json()).ingresses;
            assert.ok(!keys.some(item => String(item.roomName).endsWith(host.uid)), 'opening the laptop page made no stream key');
          }
          assert.ok(await H.page.$('[aria-label="Show stream key"], [aria-label="Hide stream key"]'), 'Show / Hide key');
          await H.page.screenshot({ path: path.join(SHOTS, 'live-framing-laptop-page.png') });
          await H.page.$eval('[data-testid=live-laptop] button[aria-label="Back"]', el => el.click());
          // Back to the phone camera: the preview comes back.
          assert.ok(await waitFor(async () => { setupBox = await boxOf(H.page, '[data-testid=live-setup-video-box]'); return setupBox?.videoAspect > 0 && setupBox.videoAspect < 1; }, 15000), `camera preview back after the laptop page: ${JSON.stringify(setupBox)}`);
        }
      });
      assert.ok(await waitFor(async () => { const cam = await hostCamera(H.page); return cam.width > 0 && cam.height > cam.width; }, 15000), `the camera is upright (${JSON.stringify(await hostCamera(H.page))})`);
      const firstCamera = await hostCamera(H.page);

      // 2. Host live, upright: full screen, LIVE, viewers, Flip / Mute / Camera / Comments / End Live on screen.
      let hostBox = null;
      assert.ok(await waitFor(async () => { hostBox = await boxOf(H.page, '[data-testid=live-host-video-box]'); return hostBox?.videoAspect > 0 && hostBox.videoAspect < 1 && fillsScreen(hostBox); }, 10000), `host: full screen, upright: ${JSON.stringify(hostBox)}`);
      assert.equal(hostBox.fit, 'cover', 'fills the upright screen');
      assert.ok(framedRight(hostBox), `only the sides trimmed: ${JSON.stringify(hostBox)}`);
      for (const label of ['Flip camera', 'Mute microphone', 'Turn camera off', 'Open comments']) assert.ok(await onScreen(H.page, `[data-testid=live-host-stage] [aria-label="${label}"]`), `${label} on screen`);
      assert.ok(await onScreen(H.page, '[data-testid=live-host-end]'), 'End Live on screen');
      assert.match(await H.page.$eval('[data-testid=live-host-stage] header', el => el.innerText), /Live/i, 'LIVE badge');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-framing-host-upright.png') });

      // 2b. The host types with the keyboard open: the camera stays upright, the same camera.
      await H.page.setViewport(PHONE_KEYBOARD);
      await sleep(2500);
      const typing = await hostCamera(H.page);
      assert.ok(typing.height > typing.width, `still upright with the keyboard open (${JSON.stringify(typing)})`);
      assert.equal(typing.id, firstCamera.id, 'the same camera');
      await H.page.setViewport(PHONE);

      // 3. Viewer upright: full screen, whole person, comment box at the bottom, like / gift / share / subscribe.
      await login(V.page, viewer, V.logs);
      await V.page.goto(`${stack.webUrl}/live/${host.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => videoMoving(V.page), 45000), `the viewer sees moving video\n${(await bodyText(V.page)).slice(0, 300)}\n${V.logs.slice(-8).join('\n')}`);
      let box = null;
      assert.ok(await waitFor(async () => { box = await viewerBox(V.page); return box && box.videoAspect < 1 && fillsScreen(box); }, 10000), `viewer: full screen, upright picture: ${JSON.stringify(box)}`);
      assert.equal(box.fit, 'cover', 'fills the upright screen');
      assert.ok(framedRight(box), `only the sides trimmed: ${JSON.stringify(box)}`);
      for (const selector of ['[data-testid=live-viewer-comment-input]', '[data-testid=live-viewer-rail] [aria-label="Like"]', '[data-testid=live-viewer-rail] [aria-label="Send a gift"]', '[data-testid=live-viewer-rail] [aria-label="Share"]']) assert.ok(await onScreen(V.page, selector), `${selector} on screen`);
      assert.match(await bodyText(V.page), /Subscribe/, 'Subscribe');
      await V.page.screenshot({ path: path.join(SHOTS, 'live-framing-viewer-upright.png') });

      // 4. ONE live id everywhere: host screen, the live's record, the viewer, and the comment request.
      const hostScreenId = await H.page.$eval('[data-testid=live-host-stage]', el => el.dataset.liveId);
      const recordId = (await fsRead('lives', host.uid))?.streamId;
      const liveRecord = await fsRead('liveStreams', recordId);
      assert.ok(liveRecord?.isActive, 'the live record exists in the live database');
      const viewerId = await V.page.$eval('[data-live-layout], [data-layout]', el => el.dataset.liveId);
      const commentUrls = [];
      V.page.on('request', request => { const m = /\/api\/live\/([^/]+)\/comments$/.exec(new URL(request.url()).pathname); if (m && request.method() === 'POST') commentUrls.push(decodeURIComponent(m[1])); });
      // The viewer comments from the box at the bottom: it shows at once for the host and the viewer.
      await V.page.type('[data-testid=live-viewer-comment-input]', 'Hello from viewer');
      await V.page.click('[data-testid=live-video-pane] button[aria-label="Send comment"]');
      const sentAt = Date.now();
      assert.ok(await waitFor(() => H.page.evaluate(() => [...document.querySelectorAll('[data-testid=live-overlay-comment]')].some(el => el.innerText.includes('Hello from viewer'))), 15000), 'the host gets the comment over the video');
      const hostGotIt = Date.now() - sentAt;
      assert.ok(await waitFor(() => V.page.evaluate(() => [...document.querySelectorAll('[data-testid=live-overlay-comment]')].some(el => el.innerText.includes('Hello from viewer') && !el.innerText.includes('Sending'))), 10000), 'the viewer sees it too');
      assert.ok(hostGotIt < 5000, `at once (${hostGotIt} ms)`);
      assert.equal(await V.page.$eval('[data-testid=live-viewer-comment-input]', el => el.value), '', 'the box is empty after sending');
      const ids = { hostScreen: hostScreenId, liveRecord: recordId, viewer: viewerId, commentRequest: commentUrls[0] };
      console.log('[evidence] live ids', JSON.stringify(ids));
      assert.ok(recordId && Object.values(ids).every(id => id === recordId), `one live id everywhere: ${JSON.stringify(ids)}`);
      assert.doesNotMatch(await bodyText(V.page), /live was not found/i, 'never "This live was not found"');
      // The host replies from the live screen: the viewer gets it at once.
      await H.page.type('[aria-label="Say something to your viewers"]', 'Thanks, welcome!');
      await H.page.click('[data-testid=live-host-stage] button[aria-label="Send comment"]');
      assert.ok(await waitFor(() => V.page.evaluate(() => [...document.querySelectorAll('[data-testid=live-overlay-comment]')].some(el => el.innerText.includes('Thanks, welcome!'))), 10000), 'the viewer gets the host reply');
      // Comment count: 2 everywhere (viewer's Comments button, host's Comments button).
      assert.ok(await waitFor(async () => (await V.page.$eval('[data-testid=live-viewer-rail] [aria-label="Open comments"]', el => el.innerText.trim())) === '2', 8000), 'viewer count 2');
      assert.ok(await waitFor(async () => (await H.page.$eval('[data-testid=live-host-comments]', el => el.innerText.replace(/\D/g, ''))).startsWith('2'), 8000), 'host count 2');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-framing-host-comments.png') });
      await V.page.screenshot({ path: path.join(SHOTS, 'live-framing-viewer-comments.png') });
      // The host's studio has them too (with Reply / Pin / Hide…), and the Camera check with the real numbers.
      await H.page.$eval('[data-testid=live-host-comments]', el => el.click());
      assert.ok(await waitFor(() => H.page.evaluate(() => [...document.querySelectorAll('[data-testid=studio-comment]')].some(el => el.innerText.includes('Hello from viewer'))), 8000), 'in the studio comments');
      await H.page.evaluate(() => [...document.querySelectorAll('[role=tab]')].find(el => el.innerText.trim() === 'Stream')?.click());
      assert.ok(await waitFor(async () => /Matches how the phone is held/.test(await H.page.$eval('[data-testid=live-camera-check]', el => el.innerText).catch(() => '')), 8000), 'camera check: frames match the upright phone');
      console.log('[evidence] host camera check', (await H.page.$eval('[data-testid=live-camera-check]', el => el.innerText)).replace(/\s+/g, ' '));
      await H.page.$eval('[aria-label="Back to live"]', el => el.click());

      // 2c (after a comment). The viewer types with the keyboard open: still the upright screen.
      await V.page.setViewport(PHONE_KEYBOARD);
      await sleep(1500);
      assert.equal(await V.page.$('[aria-label="Show chat"], [aria-label="Hide chat"]'), null, 'stays in the upright layout with the keyboard open');
      await V.page.setViewport(PHONE);
      await sleep(800);

      // 5. The viewer turns the phone sideways: fills the screen, the whole picture, still moving.
      await V.page.setViewport(PHONE_SIDEWAYS);
      assert.ok(await waitFor(async () => { box = await viewerBox(V.page); return box && fillsScreen(box); }, 8000), `fills the sideways screen: ${JSON.stringify(box)}`);
      assert.equal(box.fit, 'contain');
      assert.ok(await waitFor(() => videoMoving(V.page), 10000), 'still playing after turning');
      // The upright picture stays whole and centred; the sides are the same video blurred, not black bars.
      let blur = null;
      assert.ok(await waitFor(async () => blurFills(blur = await blurIn(V.page, '[data-testid=live-video-pane]')), 8000), `blurred sides behind the upright picture: ${JSON.stringify(blur)}`);
      await V.page.screenshot({ path: path.join(SHOTS, 'live-framing-viewer-sideways-host-upright.png') });
      // The viewer turns back upright: full-screen portrait again, no blur, no reload, still the same video.
      await V.page.setViewport(PHONE);
      assert.ok(await waitFor(async () => { box = await viewerBox(V.page); return box && box.videoAspect < 1 && fillsScreen(box) && box.fit === 'cover'; }, 8000), `upright again: ${JSON.stringify(box)}`);
      assert.equal((await blurIn(V.page, '[data-testid=live-video-pane]')).shown, false, 'no blur when the picture fills the screen');
      assert.ok(await waitFor(() => videoMoving(V.page), 10000), 'still playing (no reconnect)');
      await V.page.setViewport(PHONE_SIDEWAYS);
      assert.ok(await waitFor(async () => { box = await viewerBox(V.page); return box && fillsScreen(box) && box.fit === 'contain'; }, 8000), 'sideways again');

      // 6. The host turns the phone sideways: the same camera turns to 16:9, full screen, the live goes on, viewers follow.
      await H.page.setViewport(PHONE_SIDEWAYS);
      assert.ok(await waitFor(async () => { const cam = await hostCamera(H.page); return cam.width > cam.height; }, 15000), `the camera turned (${JSON.stringify(await hostCamera(H.page))})`);
      const turned = await hostCamera(H.page);
      assert.equal(turned.id, firstCamera.id, 'the same camera: the live was not interrupted');
      assert.equal(turned.state, 'live');
      assert.ok(await waitFor(async () => { hostBox = await boxOf(H.page, '[data-testid=live-host-video-box]'); return hostBox?.videoAspect > 1 && fillsScreen(hostBox); }, 10000), `host sideways: full screen 16:9: ${JSON.stringify(hostBox)}`);
      assert.equal(hostBox.fit, 'contain', 'sideways: the whole 16:9 picture (covering would cut the head)');
      assert.ok(await waitFor(async () => blurFills(blur = await blurIn(H.page, '[data-testid=live-host-video-box]')), 8000), `host sideways: the narrow side strips are blurred video, not black: ${JSON.stringify(blur)}`);
      assert.ok(await onScreen(H.page, '[data-testid=live-host-end]'), 'End Live on screen sideways');
      assert.ok(await onScreen(H.page, '[data-testid=live-host-stage] [aria-label="Flip camera"]'), 'Flip on screen sideways');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-framing-host-sideways.png') });
      assert.ok(await waitFor(async () => { box = await viewerBox(V.page); return box?.videoAspect > 1 && fillsScreen(box); }, 20000), `the viewer gets the sideways picture, full screen: ${JSON.stringify(box)}`);
      assert.ok(await waitFor(() => videoMoving(V.page), 10000), 'still playing');
      // 16:9 on a wider phone: thin bars at the sides are the only way to keep it whole; no more than that.
      const needed = 1 - Math.min(box.videoAspect, box.screenW / box.screenH) / Math.max(box.videoAspect, box.screenW / box.screenH);
      assert.ok(needed < 0.2 && box.fit === 'contain', `only the side strips a 16:9 picture needs on a 19.5:9 phone (${needed.toFixed(2)}), never cropped`);
      assert.ok(await waitFor(async () => blurFills(blur = await blurIn(V.page, '[data-testid=live-video-pane]')), 8000), `those strips are blurred video, not black: ${JSON.stringify(blur)}`);
      await V.page.screenshot({ path: path.join(SHOTS, 'live-framing-viewer-sideways.png') });

      // 7. Host sideways, viewer upright: full screen, the whole sideways picture (no crop).
      await V.page.setViewport(PHONE);
      assert.ok(await waitFor(async () => { box = await viewerBox(V.page); return box && box.videoAspect > 1 && fillsScreen(box) && box.fit === 'contain'; }, 8000), `sideways picture on the upright phone: ${JSON.stringify(box)}`);

      // 8. The host goes back upright and flips the camera: upright again, still the live.
      await H.page.setViewport(PHONE);
      assert.ok(await waitFor(async () => { const cam = await hostCamera(H.page); return cam.height > cam.width; }, 15000), 'upright again');
      assert.ok(await waitFor(async () => { hostBox = await boxOf(H.page, '[data-testid=live-host-video-box]'); return hostBox?.videoAspect < 1 && fillsScreen(hostBox) && hostBox.fit === 'cover'; }, 10000), `host upright again: full-screen portrait: ${JSON.stringify(hostBox)}`);
      assert.equal((await blurIn(H.page, '[data-testid=live-host-video-box]')).shown, false, 'host upright: no blur');
      await H.page.evaluate(() => document.querySelector('[data-testid=live-host-stage] [aria-label="Flip camera"]')?.click());
      await sleep(2500);
      assert.ok(await waitFor(async () => { const cam = await hostCamera(H.page); return cam.state === 'live' && cam.height > cam.width; }, 15000), `after Flip the camera is still upright (${JSON.stringify(await hostCamera(H.page))})`);
      assert.ok(await waitFor(async () => { box = await viewerBox(V.page); return box?.videoAspect < 1 && fillsScreen(box) && box.fit === 'cover' && framedRight(box); }, 20000), `the viewer gets the upright picture again: ${JSON.stringify(box)}`);
      assert.equal((await blurIn(V.page, '[data-testid=live-video-pane]')).shown, false, 'viewer upright, host upright: no blur');
      assert.ok(await waitFor(() => videoMoving(V.page), 10000), 'still playing after Flip');

      // 9. A small Android screen and a computer.
      await V.page.setViewport(SMALL_ANDROID);
      assert.ok(await waitFor(async () => { box = await viewerBox(V.page); return box && fillsScreen(box); }, 8000), `small screen: ${JSON.stringify(box)}`);
      await V.page.evaluate(() => document.querySelector('[data-testid=live-video-pane]').click()); // the player controls
      await sleep(600);
      assert.deepEqual(await overflowing(V.page), [], 'nothing over the video is cut off on a small screen');
      assert.ok(await onScreen(V.page, '[data-testid=live-viewer-comment-input]'), 'comment box on screen');
      await V.page.screenshot({ path: path.join(SHOTS, 'live-framing-viewer-small-android.png') });
      await login(D.page, await newAccount('Framing Desk'), D.logs);
      await D.page.goto(`${stack.webUrl}/live/${host.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => videoMoving(D.page), 45000), 'the computer viewer sees moving video');
      assert.ok(await waitFor(async () => { box = await viewerBox(D.page); return box && box.videoAspect < 1 && emptyShare(box) < 0.04 && box.height <= box.screenH * 0.8; }, 10000), `computer: upright box that fits the window: ${JSON.stringify(box)}`);
      assert.deepEqual(await overflowing(D.page), [], 'nothing over the video is cut off on a computer');
      await D.page.screenshot({ path: path.join(SHOTS, 'live-framing-viewer-desktop.png') });
      for (const side of [H, V, D]) assert.deepEqual(side.errors, [], 'no app errors');
    } finally {
      for (const side of [H, V, D]) await side.browser.close().catch(() => {});
    }
  });
});
