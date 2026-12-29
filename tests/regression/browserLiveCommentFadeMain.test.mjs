// Echat Live (MAIN Echat, not Echat Chat): comments over the video fade after 7 s, at most 5 at once.
// Real Chrome + real video (local LiveKit); a host and two viewers on phones. Checked on the host's screen and on
// a viewer's screen:
//  1. one comment shows, still there at 6 s, gone by 7.5 s;
//  2. two comments 3 s apart: each has its own 7 s (the newer one does not keep the older one up);
//  3. six comments quickly: only the newest 5 show, newest at the bottom;
//  4. nobody writing: the video is clean again; the comment box, LIVE and the viewer count stay;
//  5. the comments panel (viewer) and the studio list (host) still have every comment; the server has them all.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { call, newAccount, sleep, stack, waitFor } from '../harness/client.mjs';
import { LIVE_BROWSER_SKIP, PHONE, SHOTS, approveCreator, bodyText, goLiveFromScreen, login, openBrowser, startLocalLiveKit } from '../harness/liveBrowser.mjs';

/** The comments over the video right now (fading ones left out), top to bottom. */
const overVideo = page => page.evaluate(() => [...document.querySelectorAll('[data-testid=live-overlay-comment]')].filter(el => !el.dataset.fading).map(el => el.innerText.replace(/\s+/g, ' ').trim()));
const has = (list, words) => list.some(line => line.includes(words));
const videoMoving = page => page.evaluate(async () => {
  const video = document.querySelector('[data-testid=live-viewer-video]');
  if (!video || video.readyState < 2 || !video.videoWidth) return false;
  const start = video.currentTime;
  await new Promise(resolve => setTimeout(resolve, 800));
  return video.currentTime > start;
});

describe('Echat Live (main): comments over the video fade after 7 s, at most 5 (real video, local LiveKit)', { skip: LIVE_BROWSER_SKIP }, () => {
  let stop;
  before(async () => { stop = await startLocalLiveKit(); });
  after(() => stop?.());

  it('7 s each with its own timer, 5 at most, clean screen, full history kept; host and viewer', async () => {
    const host = await newAccount('Fade Host');
    const [ama, kofi] = await Promise.all([newAccount('Fade Ama'), newAccount('Fade Kofi')]);
    const H = await openBrowser(PHONE); const A = await openBrowser(PHONE); const K = await openBrowser(PHONE);
    const viewerSay = async (side, text) => {
      await side.page.type('[data-testid=live-viewer-comment-input]', text);
      await side.page.click('[data-testid=live-video-pane] button[aria-label="Send comment"]');
    };
    const hostSay = async text => {
      await H.page.type('[aria-label="Say something to your viewers"]', text);
      await H.page.click('[data-testid=live-host-stage] button[aria-label="Send comment"]');
    };
    /** Wait until it shows on this screen; returns when (ms). */
    const appears = async (page, words) => { assert.ok(await waitFor(async () => has(await overVideo(page), words), 15000), `"${words}" shows over the video`); return Date.now(); };
    try {
      await login(H.page, host, H.logs);
      await approveCreator(host);
      const streamId = await goLiveFromScreen(H, host, 'Fade live', 'live-fade-golive-fail');
      for (const [side, who] of [[A, ama], [K, kofi]]) {
        await login(side.page, who, side.logs);
        await side.page.goto(`${stack.webUrl}/live/${host.uid}`, { waitUntil: 'domcontentloaded' });
        assert.ok(await waitFor(() => videoMoving(side.page), 45000), `${who.name} sees the video\n${(await bodyText(side.page)).slice(0, 300)}`);
      }
      const screens = [['host', H.page], ['viewer', K.page]];

      // 1. One comment: there at 6 s, gone by 7.5 s (on the host's screen and another viewer's screen).
      await viewerSay(A, 'First one');
      const firstAt = await Promise.all(screens.map(([, page]) => appears(page, 'First one')));
      await sleep(Math.max(0, Math.max(...firstAt) + 6000 - Date.now()));
      for (const [name, page] of screens) assert.ok(has(await overVideo(page), 'First one'), `${name}: still showing at 6 s`);
      for (const [name, page] of screens) assert.ok(await waitFor(async () => !has(await overVideo(page), 'First one'), 3000), `${name}: gone after 7 s`);
      const goneAfter = Date.now() - Math.max(...firstAt);
      assert.ok(goneAfter < 9000, `gone about 7 s after it appeared (${goneAfter} ms)`);

      // 2. Two comments 3 s apart: each keeps its own 7 s.
      await viewerSay(A, 'Older one');
      const olderAt = await appears(K.page, 'Older one');
      await sleep(3000);
      await viewerSay(K, 'Newer one');
      const newerAt = await appears(K.page, 'Newer one');
      await sleep(Math.max(0, olderAt + 7800 - Date.now()));
      const mid = await overVideo(K.page);
      assert.ok(!has(mid, 'Older one'), `the older one went at its own 7 s (the newer one did not keep it up): ${JSON.stringify(mid)}`);
      assert.ok(has(mid, 'Newer one'), 'the newer one is still showing');
      await sleep(Math.max(0, newerAt + 7800 - Date.now()));
      assert.ok(!has(await overVideo(K.page), 'Newer one'), 'then the newer one goes at its own 7 s');

      // 3. Six comments quickly (three people, two each; one person may write every 2 s): only the newest 5.
      const six = ['Quick 1', 'Quick 2', 'Quick 3', 'Quick 4', 'Quick 5', 'Quick 6'];
      await Promise.all([viewerSay(A, six[0]), viewerSay(K, six[1]), hostSay(six[2])]);
      await sleep(2300);
      await Promise.all([viewerSay(A, six[3]), viewerSay(K, six[4]), hostSay(six[5])]);
      for (const [name, page] of screens) {
        let list = [];
        assert.ok(await waitFor(async () => { list = await overVideo(page); return six.slice(3).every(words => has(list, words)); }, 10000), `${name}: the newest arrive: ${JSON.stringify(list)}`);
        list = await overVideo(page);
        assert.ok(list.length <= 5, `${name}: at most 5 at once: ${JSON.stringify(list)}`);
        const quick = list.filter(line => /Quick \d/.test(line));
        assert.equal(quick.length, 5, `${name}: the newest 5 of the 6: ${JSON.stringify(list)}`);
        assert.ok(/Quick [456]/.test(list[list.length - 1]), `${name}: newest at the bottom: ${JSON.stringify(list)}`);
      }
      await K.page.screenshot({ path: path.join(SHOTS, 'live-fade-viewer-5.png') });
      await H.page.screenshot({ path: path.join(SHOTS, 'live-fade-host-5.png') });

      // 4. Nobody writes: the video is clean again; the comment box, LIVE and the viewer count are still there.
      for (const [name, page] of screens) assert.ok(await waitFor(async () => (await page.$$('[data-testid=live-overlay-comment]')).length === 0, 12000), `${name}: no comments left over the video`);
      assert.ok(await K.page.$('[data-testid=live-viewer-comment-input]'), 'viewer: comment box still there');
      assert.ok(await K.page.$('[data-testid=live-video-pane] [aria-label$=" watching"]'), 'viewer: viewer count still there');
      assert.match(await K.page.$eval('[data-testid=live-video-pane]', el => el.innerText), /LIVE/i, 'viewer: LIVE still there');
      assert.ok(await H.page.$('[aria-label="Say something to your viewers"]'), 'host: comment box still there');
      assert.ok(await H.page.$('[data-testid=live-host-stage] [aria-label$=" watching"]'), 'host: viewer count still there');
      await K.page.screenshot({ path: path.join(SHOTS, 'live-fade-viewer-clean.png') });

      // 5. Every comment is still in the comments panel (viewer), the studio list (host) and on the server.
      const all = ['First one', 'Older one', 'Newer one', ...six];
      const saved = ((await call(ama, 'GET', `/api/live/${streamId}/comments`)).json?.comments || []).map(c => c.text);
      for (const words of all) assert.ok(saved.includes(words), `saved on the server: ${words}`);
      await K.page.click('button[aria-label="Open comments"]');
      assert.ok(await waitFor(async () => { const text = await K.page.evaluate(() => [...document.querySelectorAll('[data-testid=live-comment]')].map(el => el.innerText).join('\n')); return all.every(words => text.includes(words)); }, 10000), 'viewer: every comment in the comments panel');
      await K.page.screenshot({ path: path.join(SHOTS, 'live-fade-viewer-history.png') });
      await H.page.$eval('[data-testid=live-host-comments]', el => el.click());
      assert.ok(await waitFor(async () => { const text = await H.page.evaluate(() => [...document.querySelectorAll('[data-testid=studio-comment]')].map(el => el.innerText).join('\n')); return all.every(words => text.includes(words)); }, 10000), 'host: every comment in the studio list');
      // And new comments still arrive at once while the panel is open.
      await H.page.$eval('[aria-label="Back to live"]', el => el.click());
      await viewerSay(A, 'Still working');
      await appears(H.page, 'Still working');
      assert.ok(await waitFor(async () => (await K.page.evaluate(() => [...document.querySelectorAll('[data-testid=live-comment]')].some(el => el.innerText.includes('Still working')))), 10000), 'viewer panel gets the new one live');
      for (const side of [H, A, K]) assert.deepEqual(side.errors, [], 'no page errors');
    } finally {
      for (const side of [H, A, K]) await side.browser.close().catch(() => {});
    }
  });
});
