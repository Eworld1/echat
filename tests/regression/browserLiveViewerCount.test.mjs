// Echat Live (main Echat): the "watching" number, real Chrome + real video (local LiveKit).
// One host and two viewers on phones. The number on the host's screen AND on every viewer's screen:
//   live starts: 0 (the host is never counted) → first viewer: 1 → second viewer: 2 → a viewer refreshes: still 2
//   (never 3) → a viewer's phone dies without saying goodbye: 1 → the last viewer closes the live: 0.
// The number is the server's presence records (one per person), never a number made up on the phone.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { newAccount, sleep, stack, waitFor } from '../harness/client.mjs';
import { FS, LIVE_BROWSER_SKIP, PHONE, SHOTS, approveCreator, bodyText, goLiveFromScreen, login, openBrowser, startLocalLiveKit } from '../harness/liveBrowser.mjs';

/** The number next to the eye on the host's live screen. */
const hostShows = page => page.evaluate(() => {
  const el = document.querySelector('[data-testid=live-host-stage] [aria-label$=" watching"]');
  return el ? Number(el.getAttribute('aria-label').split(' ')[0]) : null;
});
/** The number a viewer sees at the top of the live. */
const viewerShows = page => page.evaluate(() => {
  const el = document.querySelector('[data-testid=live-video-pane] [aria-label$=" watching"]');
  return el ? Number(el.getAttribute('aria-label').split(' ')[0]) : null;
});
/** The presence records on the server (one per person watching). */
const records = async streamId => {
  const res = await fetch(`${FS}/liveStreams/${streamId}/viewers`, { headers: { authorization: 'Bearer owner' } });
  return ((await res.json()).documents || []).map(doc => doc.name.split('/').pop());
};
const videoMoving = page => page.evaluate(async () => {
  const video = document.querySelector('[data-testid=live-viewer-video]');
  if (!video || video.readyState < 2 || !video.videoWidth) return false;
  const start = video.currentTime;
  await new Promise(resolve => setTimeout(resolve, 800));
  return video.currentTime > start;
});

describe('Echat Live: the viewer count (real video, local LiveKit)', { skip: LIVE_BROWSER_SKIP }, () => {
  let stop;
  before(async () => { stop = await startLocalLiveKit(); });
  after(() => stop?.());

  it('0 → 1 → 2, a refresh never counts twice, a dead phone is removed, the last one leaves → 0; host and viewers agree', async () => {
    const host = await newAccount('Count Host');
    const [one, two] = await Promise.all([newAccount('Count One'), newAccount('Count Two')]);
    const H = await openBrowser(PHONE); const A = await openBrowser(PHONE); const B = await openBrowser(PHONE);
    const everyone = () => Promise.all([hostShows(H.page), viewerShows(A.page), viewerShows(B.page)]);
    try {
      await login(H.page, host, H.logs);
      await approveCreator(host);
      const streamId = await goLiveFromScreen(H, host, 'Count live', 'live-count-golive-fail');

      // 1. Live, nobody watching: 0. The host is in the video room but is not a viewer (checked after a room check ran).
      assert.ok(await waitFor(async () => (await hostShows(H.page)) === 0, 15000), `host sees 0 (got ${await hostShows(H.page)})`);
      await sleep(16000);
      assert.equal(await hostShows(H.page), 0, 'still 0: the host is never counted');
      assert.deepEqual(await records(streamId), []);

      // 2. The first viewer: 1 on both screens.
      await login(A.page, one, A.logs);
      await A.page.goto(`${stack.webUrl}/live/${host.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => videoMoving(A.page), 45000), `viewer one sees the video\n${(await bodyText(A.page)).slice(0, 300)}\n${A.logs.slice(-8).join('\n')}`);
      assert.ok(await waitFor(async () => (await hostShows(H.page)) === 1 && (await viewerShows(A.page)) === 1, 30000), `1 everywhere (host, one): ${await hostShows(H.page)}, ${await viewerShows(A.page)}`);
      const oneAt = Date.now();

      // 3. The second viewer: 2 on all three screens, without refreshing anything.
      await login(B.page, two, B.logs);
      await B.page.goto(`${stack.webUrl}/live/${host.uid}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => videoMoving(B.page), 45000), 'viewer two sees the video');
      assert.ok(await waitFor(async () => (await everyone()).every(n => n === 2), 30000), `2 everywhere (host, one, two): ${await everyone()}`);
      assert.deepEqual((await records(streamId)).sort(), [one.uid, two.uid].sort(), 'one record per person');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-count-host-2.png') });
      await B.page.screenshot({ path: path.join(SHOTS, 'live-count-viewer-2.png') });

      // 4. Viewer two refreshes the page (a reconnect): never counted twice.
      const seen = new Set();
      const watch = setInterval(async () => { for (const n of await everyone().catch(() => [])) if (typeof n === 'number') seen.add(n); }, 500);
      await B.page.reload({ waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => videoMoving(B.page), 45000), 'viewer two back after the refresh');
      assert.ok(await waitFor(async () => (await everyone()).every(n => n === 2), 30000), `2 again everywhere: ${await everyone()}`);
      await sleep(12000);
      clearInterval(watch);
      assert.ok(!seen.has(3), `never 3 during the refresh (saw ${[...seen].join(', ')})`);
      assert.equal((await records(streamId)).length, 2, 'still one record per person');

      // 5. Viewer one's phone dies (browser killed: no "leave" is ever sent). LiveKit sees them gone; the host's
      //    heartbeat removes the record (once they have been in more than 45 s). Host and viewer two show 1.
      await sleep(Math.max(0, 46000 - (Date.now() - oneAt)));
      A.browser.process()?.kill('SIGKILL');
      const killedAt = Date.now();
      assert.ok(await waitFor(async () => (await hostShows(H.page)) === 1 && (await viewerShows(B.page)) === 1, 150000), `1 after the dead phone (host, two): ${await hostShows(H.page)}, ${await viewerShows(B.page)}`);
      console.log(`[evidence] a dead phone was removed from the count after ${Math.round((Date.now() - killedAt) / 1000)} s`);
      assert.deepEqual(await records(streamId), [two.uid], 'only viewer two is still recorded');

      // 6. Viewer two closes the live: 0 on the host's screen, no records left.
      await B.page.goto(`${stack.webUrl}/`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(async () => (await hostShows(H.page)) === 0, 30000), `0 after the last viewer left (got ${await hostShows(H.page)})`);
      assert.deepEqual(await records(streamId), [], 'no records left');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-count-host-0.png') });
      for (const side of [H, B]) assert.deepEqual(side.errors, [], 'no app errors');
    } finally {
      for (const side of [H, A, B]) await side.browser.close().catch(() => {});
    }
  });
});
