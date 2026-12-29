// Echat Live (main platform): phones whose camera does NOT follow a portrait request.
// Some phones (iPhone Safari in particular) turn the sensor picture themselves: asked for 1080x1920 while held
// upright they send 1920x1080 (a landscape strip in the middle of the screen), and they only send an upright
// picture when asked with the sensor's landscape numbers. This simulates such a phone in real Chrome and checks
// that Go Live measures the real frames, tries the other requests on the same camera, ends with an upright
// picture, and shows the numbers in Live settings → Camera check (what a host can screenshot from a real phone).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { newAccount, waitFor } from '../harness/client.mjs';
import { LIVE_BROWSER_SKIP, PHONE, SHOTS, approveCreator, closePrompts, login, openBrowser } from '../harness/liveBrowser.mjs';

/** In the page: every width/height request comes out turned (like a phone that rotates the sensor picture). */
const turnedCameraPhone = () => {
  const turn = video => {
    if (!video || typeof video !== 'object') return video;
    const value = n => (n && typeof n === 'object' ? n.ideal ?? n.exact ?? n.max ?? n.min : n);
    const width = value(video.width); const height = value(video.height);
    const out = { ...video };
    if (width && height) { out.width = { ideal: height }; out.height = { ideal: width }; }
    if (video.aspectRatio) { const ratio = value(video.aspectRatio); out.aspectRatio = { ideal: 1 / ratio }; }
    return out;
  };
  const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = constraints => getUserMedia({ ...constraints, video: constraints?.video && typeof constraints.video === 'object' ? turn(constraints.video) : constraints?.video });
  const applyConstraints = MediaStreamTrack.prototype.applyConstraints;
  MediaStreamTrack.prototype.applyConstraints = function (constraints) { return applyConstraints.call(this, this.kind === 'video' ? turn(constraints) : constraints); };
};

describe('Echat Live camera: a phone that sends a landscape picture when asked for portrait', { skip: LIVE_BROWSER_SKIP }, () => {
  it('Go Live measures the frames, finds the request this phone follows, and the preview is upright (Camera check shows it)', async () => {
    const host = await newAccount('Turned Camera Host');
    const H = await openBrowser(PHONE);
    try {
      await H.page.evaluateOnNewDocument(turnedCameraPhone);
      await login(H.page, host, H.logs);
      await approveCreator(host);
      await H.page.reload({ waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => Boolean(await H.page.$('[data-testid=composer-live]')), 25000), 'home with Go Live');
      await closePrompts(H.page);
      await H.page.evaluate(() => [...document.querySelectorAll('[data-testid=composer-live]')].find(item => item.offsetParent)?.click());
      assert.ok(await waitFor(async () => Boolean(await H.page.$('[data-testid=live-setup-video]')), 20000), 'setup with the camera');
      // The camera ends upright on this phone too (same track, no restart).
      let shape = null;
      assert.ok(await waitFor(async () => {
        shape = await H.page.$eval('[data-testid=live-setup-video]', el => ({ width: el.videoWidth, height: el.videoHeight, fit: getComputedStyle(el).objectFit }));
        return shape.height > shape.width && shape.fit === 'cover';
      }, 20000), `the preview ends upright and fills the screen: ${JSON.stringify(shape)}`);
      await H.page.$eval('[data-testid=live-setup-settings-open]', el => el.click());
      let check = '';
      assert.ok(await waitFor(async () => { check = await H.page.$eval('[data-testid=live-camera-check]', el => el.innerText).catch(() => ''); return /Matches how the phone is held/.test(check); }, 15000), `Camera check says it matches:\n${check}`);
      assert.match(check, /opened → 1920x1080/, 'it first got the landscape strip (the bug)');
      assert.match(check, /sensor numbers → 1080x1920/, 'then the request this phone follows');
      console.log('[evidence] turned-camera phone', check.replace(/\s+/g, ' '));
      await H.page.screenshot({ path: path.join(SHOTS, 'live-camera-check.png') });
      assert.deepEqual(H.errors, [], 'no app errors');
    } finally {
      await H.browser.close().catch(() => {});
    }
  });
});
