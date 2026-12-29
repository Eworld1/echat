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
import { DESKTOP, LIVE_BROWSER_SKIP, PHONE, SHOTS, approveCreator, bodyText, goLiveFromScreen, login, openBrowser, startLocalLiveKit } from '../harness/liveBrowser.mjs';

const PHONE_SIDEWAYS = { width: 844, height: 390, isMobile: true, hasTouch: true, isLandscape: true };
// The phone still upright, but the on-screen keyboard is open: the page is wider than tall.
const PHONE_KEYBOARD = { width: 390, height: 300, isMobile: true, hasTouch: true };
const SMALL_ANDROID = { width: 360, height: 640, isMobile: true, hasTouch: true };

/** The host's camera as captured (what is sent to viewers). */
const hostCamera = page => page.evaluate(() => {
  const video = document.querySelector('[data-testid=live-host-video-box] video');
  const track = video?.srcObject?.getVideoTracks?.()[0];
  const settings = track?.getSettings?.() || {};
  return { id: track?.id || '', state: track?.readyState || '', width: settings.width || 0, height: settings.height || 0, shown: video ? `${video.videoWidth}x${video.videoHeight}` : '' };
});
/** A video box and the video in it: the box must have the video's shape, and the video is shown whole (contain). */
const boxOf = (page, boxSelector, videoSelector) => page.evaluate((boxSel, videoSel) => {
  const box = document.querySelector(boxSel);
  const video = videoSel ? document.querySelector(videoSel) : box?.querySelector('video');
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
  return [...pane.querySelectorAll('button, span')].filter(el => el.getClientRects().length && !el.closest('[role=menu]') && !el.closest('[data-testid=live-floating-comments]')).map(el => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.width > 0 && (r.right > edge.right + 1 || r.left < edge.left - 1)).map(({ el }) => (el.getAttribute('aria-label') || el.innerText || el.tagName).slice(0, 30));
});
const viewerBox = page => boxOf(page, '[data-testid=live-video-pane]', '[data-testid=live-viewer-video]');

describe('Echat Live camera framing: upright and sideways, host and viewers (real video, local LiveKit)', { skip: LIVE_BROWSER_SKIP }, () => {
  let stop;
  before(async () => { stop = await startLocalLiveKit(); });
  after(() => stop?.());

  it('upright 9:16 and sideways 16:9 for the host, viewers get the host shape without crop, stretch or big borders', async () => {
    const host = await newAccount('Framing Host');
    const viewer = await newAccount('Framing Viewer');
    const H = await openBrowser(PHONE); const V = await openBrowser(PHONE); const D = await openBrowser(DESKTOP);
    try {
      // 1. The host goes live holding the phone upright.
      await login(H.page, host, H.logs);
      await approveCreator(host);
      assert.equal(await H.page.evaluate(() => matchMedia('(orientation: portrait) and (pointer: coarse)').matches), true, 'an upright phone');
      // Setup step 2 (camera preview): the same upright framing as the live screen, as big as the screen allows.
      let setupBox = null;
      await goLiveFromScreen(H, host, 'Framing live', 'live-framing-golive-fail', async step => {
        if (step === 1) {
          // Typing the title: the keyboard makes the page wide and short. The camera must stay upright.
          await H.page.setViewport(PHONE_KEYBOARD);
          await sleep(1500);
          await H.page.setViewport(PHONE);
          await sleep(500);
          return;
        }
        if (step !== 2) return;
        assert.ok(await waitFor(async () => { setupBox = await boxOf(H.page, '[data-testid=live-setup-video-box]'); return setupBox?.videoAspect > 0 && setupBox.videoAspect < 1 && emptyShare(setupBox) < 0.04; }, 10000), `setup preview has the upright shape: ${JSON.stringify(setupBox)}`);
        assert.equal(setupBox.fit, 'contain');
        assert.ok(setupBox.height >= setupBox.screenH * 0.5, `setup preview uses the screen: ${Math.round(setupBox.height)} of ${setupBox.screenH}`);
        await H.page.screenshot({ path: path.join(SHOTS, 'live-framing-setup-upright.png') });
      });
      assert.ok(await waitFor(async () => { const cam = await hostCamera(H.page); return cam.width > 0 && cam.height > cam.width; }, 15000), `the camera is upright (${JSON.stringify(await hostCamera(H.page))})`);
      const firstCamera = await hostCamera(H.page);
      let hostBox = null;
      assert.ok(await waitFor(async () => { hostBox = await boxOf(H.page, '[data-testid=live-host-video-box]'); return hostBox?.videoAspect > 0 && hostBox.videoAspect < 1 && emptyShare(hostBox) < 0.04; }, 10000), `the host's box has the upright shape: ${JSON.stringify(hostBox)}`);
      assert.equal(hostBox.fit, 'contain', 'the whole picture: never cropped');
      assert.ok(hostBox.height > hostBox.width, 'an upright box on the upright phone');
      assert.ok(await H.page.$eval('[aria-label="Flip camera"]', el => el.getBoundingClientRect().bottom <= innerHeight), 'the host\'s camera buttons stay on screen under the video');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-framing-host-upright.png') });

      // 1b. The host types with the keyboard open during the live: the camera stays upright (it used to turn sideways
      // and crop the face for viewers), the same camera, the live goes on.
      await H.page.setViewport(PHONE_KEYBOARD);
      await sleep(2500);
      const typing = await hostCamera(H.page);
      assert.ok(typing.height > typing.width, `still upright with the keyboard open (${JSON.stringify(typing)})`);
      assert.equal(typing.id, firstCamera.id, 'the same camera');
      await H.page.setViewport(PHONE);

      // 2. A viewer on an upright phone: the host's upright video uses the screen.
      await login(V.page, viewer, V.logs);
      await V.page.goto(`${stack.webUrl}/live/${host.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => videoMoving(V.page), 45000), `the viewer sees moving video\n${(await bodyText(V.page)).slice(0, 300)}\n${V.logs.slice(-8).join('\n')}`);
      let box = null;
      assert.ok(await waitFor(async () => { box = await viewerBox(V.page); return box && box.videoAspect < 1 && emptyShare(box) < 0.04; }, 10000), `the viewer's box takes the upright shape: ${JSON.stringify(box)}`);
      assert.equal(box.fit, 'contain', 'never cropped, never stretched');
      assert.ok(box.height >= box.screenH * 0.6, `uses the screen: ${Math.round(box.height)} of ${box.screenH} px high`);
      await V.page.screenshot({ path: path.join(SHOTS, 'live-framing-viewer-upright.png') });

      // 2b. The viewer types a comment (keyboard open): still the upright screen, not the sideways one.
      await V.page.setViewport(PHONE_KEYBOARD);
      await sleep(1500);
      assert.equal(await V.page.$('[aria-label="Show chat"], [aria-label="Hide chat"]'), null, 'stays in the upright layout with the keyboard open');
      await V.page.setViewport(PHONE);
      await sleep(800);

      // 3. The viewer turns the phone sideways: as big as the screen allows, the whole picture, still moving.
      await V.page.setViewport(PHONE_SIDEWAYS);
      assert.ok(await waitFor(async () => { box = await viewerBox(V.page); return box && Math.round(box.height) >= box.screenH - 2 && Math.round(box.width) >= box.screenW - 2; }, 8000), `fills the sideways screen: ${JSON.stringify(box)}`);
      assert.equal(box.fit, 'contain');
      assert.ok(await waitFor(() => videoMoving(V.page), 10000), 'still playing after turning');
      await V.page.screenshot({ path: path.join(SHOTS, 'live-framing-viewer-sideways-host-upright.png') });

      // 4. The host turns the phone sideways: the same camera turns to 16:9, the live goes on, viewers follow.
      await H.page.setViewport(PHONE_SIDEWAYS);
      assert.ok(await waitFor(async () => { const cam = await hostCamera(H.page); return cam.width > cam.height; }, 15000), `the camera turned (${JSON.stringify(await hostCamera(H.page))})`);
      const turned = await hostCamera(H.page);
      assert.equal(turned.id, firstCamera.id, 'the same camera: the live was not interrupted');
      assert.equal(turned.state, 'live');
      assert.ok(await waitFor(async () => { hostBox = await boxOf(H.page, '[data-testid=live-host-video-box]'); return hostBox?.videoAspect > 1 && emptyShare(hostBox) < 0.04; }, 10000), `the host's box turns too: ${JSON.stringify(hostBox)}`);
      await H.page.screenshot({ path: path.join(SHOTS, 'live-framing-host-sideways.png') });
      assert.ok(await waitFor(async () => { box = await viewerBox(V.page); return box?.videoAspect > 1; }, 20000), `the viewer gets the sideways picture: ${JSON.stringify(box)}`);
      assert.ok(await waitFor(() => videoMoving(V.page), 10000), 'still playing');
      // A 16:9 picture on a wider phone: thin bars at the sides are the only way to keep it whole; no more than that.
      const needed = 1 - Math.min(box.videoAspect, box.screenW / box.screenH) / Math.max(box.videoAspect, box.screenW / box.screenH);
      assert.ok(emptyShare(box) <= needed + 0.02, `no more empty space than the shapes require (${emptyShare(box).toFixed(2)}, needed ${needed.toFixed(2)})`);
      await V.page.screenshot({ path: path.join(SHOTS, 'live-framing-viewer-sideways.png') });

      // 5. Different orientations: host sideways, viewer back upright: a 16:9 box across the screen, no crop.
      await V.page.setViewport(PHONE);
      assert.ok(await waitFor(async () => { box = await viewerBox(V.page); return box && box.videoAspect > 1 && emptyShare(box) < 0.04 && box.width >= box.screenW - 2; }, 8000), `16:9 box on the upright phone: ${JSON.stringify(box)}`);

      // 6. The host goes back upright and flips the camera: upright again, still the live.
      await H.page.setViewport(PHONE);
      assert.ok(await waitFor(async () => { const cam = await hostCamera(H.page); return cam.height > cam.width; }, 15000), 'upright again');
      await H.page.evaluate(() => document.querySelector('[aria-label="Flip camera"]')?.click());
      await sleep(2500);
      assert.ok(await waitFor(async () => { const cam = await hostCamera(H.page); return cam.state === 'live' && cam.height > cam.width; }, 15000), `after Flip the camera is still upright (${JSON.stringify(await hostCamera(H.page))})`);
      assert.ok(await waitFor(async () => { box = await viewerBox(V.page); return box?.videoAspect < 1 && emptyShare(box) < 0.04; }, 20000), `the viewer gets the upright picture again: ${JSON.stringify(box)}`);
      assert.ok(await waitFor(() => videoMoving(V.page), 10000), 'still playing after Flip');

      // 7. A small Android screen and a computer.
      await V.page.setViewport(SMALL_ANDROID);
      assert.ok(await waitFor(async () => { box = await viewerBox(V.page); return box && emptyShare(box) < 0.04 && box.height >= box.screenH * 0.6; }, 8000), `small screen: ${JSON.stringify(box)}`);
      await V.page.evaluate(() => document.querySelector('[data-testid=live-video-pane]').click()); // the player controls
      await sleep(600);
      assert.deepEqual(await overflowing(V.page), [], 'nothing over the video is cut off on a small screen');
      await V.page.screenshot({ path: path.join(SHOTS, 'live-framing-viewer-small-android.png') });
      await login(D.page, await newAccount('Framing Desk'), D.logs);
      await D.page.goto(`${stack.webUrl}/live/${host.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => videoMoving(D.page), 45000), 'the computer viewer sees moving video');
      assert.ok(await waitFor(async () => { box = await viewerBox(D.page); return box && box.videoAspect < 1 && emptyShare(box) < 0.04 && box.height <= box.screenH * 0.8; }, 10000), `computer: upright box that fits the window: ${JSON.stringify(box)}`);
      assert.deepEqual(await overflowing(D.page), [], 'nothing over the video is cut off on a computer');
      await D.page.screenshot({ path: path.join(SHOTS, 'live-framing-viewer-desktop.png') });

      // 8. Comments still work for the viewer, and the host gets them.
      await V.page.setViewport(PHONE);
      await V.page.click('button[aria-label="Open comments"]');
      await V.page.waitForSelector('[data-testid=live-chat-pane] input[aria-label="Add a comment"]', { timeout: 10000 });
      await V.page.type('[data-testid=live-chat-pane] input[aria-label="Add a comment"]', 'Framing looks right');
      await V.page.click('[data-testid=live-chat-pane] button[aria-label="Send comment"]');
      assert.ok(await waitFor(() => H.page.evaluate(() => [...document.querySelectorAll('[data-testid=studio-comment]')].some(el => el.innerText.includes('Framing looks right'))), 15000), 'the host gets the comment');
      for (const side of [H, V, D]) assert.deepEqual(side.errors, [], 'no app errors');
    } finally {
      for (const side of [H, V, D]) await side.browser.close().catch(() => {});
    }
  });
});
