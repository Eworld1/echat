// Echat Live final check (stage 6): the whole journey in real Chrome with real video (local LiveKit), on a phone
// and a computer at once. The host goes live from the Go Live screen on a computer; one viewer watches on a phone,
// one on a computer. Covers the spec's mandatory list in one run:
//   start → join → comment (both at once, emojis) → host and the other viewer get it → counts on screen →
//   too-fast comment refused with the words kept → pin → a moderator removes a comment → full screen on the phone →
//   no internet and back (video and comments carry on) → the numbers match what was saved → End Live for everyone.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { call, newAccount, sleep, stack, waitFor } from '../harness/client.mjs';
import {
  DESKTOP, LIVE_BROWSER_SKIP, PHONE, SHOTS, approveCreator, bodyText, clickText, fsRead, goLiveFromScreen, liveFn, login, openBrowser, startLocalLiveKit
} from '../harness/liveBrowser.mjs';

/** The viewer's live video really moves: it has a size and its time goes on. */
const videoMoving = page => page.evaluate(async () => {
  const video = [...document.querySelectorAll('[data-testid=live-video-pane] video')].find(v => v.videoWidth > 0);
  if (!video || video.readyState < 2) return false;
  const start = video.currentTime;
  await new Promise(resolve => setTimeout(resolve, 800));
  return video.currentTime > start;
});
const pane = '[data-testid=live-chat-pane]';
const lineWith = (page, words) => page.evaluate(text => [...document.querySelectorAll('[data-testid=live-comment]')].some(el => el.innerText.includes(text)), words);
const studioHas = (page, words) => page.evaluate(text => [...document.querySelectorAll('[data-testid=studio-comment]')].some(el => el.innerText.includes(text)), words);
/** "Comments 3" in the chat header (phone sheet or computer side panel). */
const shownCount = page => page.$eval(`${pane} h2`, el => Number((el.innerText.match(/(\d+)/) || [])[1] ?? -1)).catch(() => -1);

describe('Echat Live final check: phone + computer, real video (local LiveKit)', { skip: LIVE_BROWSER_SKIP }, () => {
  let stop;
  before(async () => { stop = await startLocalLiveKit(); });
  after(() => stop?.());

  it('start, join, comment together with emojis, counts, too fast, pin, moderator removes, full screen on a phone, offline and back, true numbers, end', async () => {
    const host = await newAccount('Final Host');
    const [phone, desk] = await Promise.all([newAccount('Final Phone'), newAccount('Final Desk')]);
    const H = await openBrowser(PHONE); const P = await openBrowser(PHONE); const D = await openBrowser(PHONE);
    const sides = [H, P, D];
    const saved = async () => ((await call(phone, 'GET', `/api/live/${streamId}/comments`)).json?.comments || []).map(c => c.text);
    const say = async (side, text) => {
      await side.page.$eval(`${pane} input[aria-label="Add a comment"]`, el => el.focus());
      await side.page.keyboard.type(text);
      await side.page.click(`${pane} button[aria-label="Send comment"]`);
    };
    let streamId = '';
    try {
      // 1 + 15. The host goes live from the real Go Live screen (computer).
      await login(H.page, host, H.logs);
      await approveCreator(host);
      await H.page.setViewport(DESKTOP);
      streamId = await goLiveFromScreen(H, host, 'Final check live', 'live-final-golive-fail');

      // 2. Viewers join: phone and computer, real moving video.
      await login(P.page, phone, P.logs);
      await login(D.page, desk, D.logs);
      await D.page.setViewport(DESKTOP);
      for (const side of [P, D]) await side.page.goto(`${stack.webUrl}/live/${host.uid}`, { waitUntil: 'domcontentloaded' });
      for (const side of [P, D]) assert.ok(await waitFor(() => videoMoving(side.page), 45000), `viewer sees moving video\n${(await bodyText(side.page)).slice(0, 300)}\n${side.logs.slice(-8).join('\n')}`);
      // Phone: open the comments sheet. Computer: the chat is at the side already.
      await P.page.click('button[aria-label="Open comments"]');
      for (const side of [P, D]) await side.page.waitForSelector(`${pane} input[aria-label="Add a comment"]`, { timeout: 10000 });
      assert.equal(await shownCount(P.page), 0);
      // The "Turn on notifications?" card (4 s after login) waits until the live is closed: never over the chat.
      for (const side of [H, P, D]) assert.equal(await side.page.$('#push-prompt-title'), null, 'no notifications card over the live');

      // 3, 7, 8. Both viewers comment at the same moment, emojis from the emoji row and typed.
      const boxValue = side => side.page.$eval(`${pane} input[aria-label="Add a comment"]`, el => el.value);
      // (the phone sheet slides up first: tap the emoji once it has stopped moving)
      for (const [side, emoji] of [[P, '🔥'], [D, '🇸🇱']]) {
        const underFinger = () => side.page.$eval(`${pane} button[aria-label="Add ${emoji}"]`, el => { const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return `button at ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}; window ${innerWidth}x${innerHeight}; on top: ${top ? `${top.tagName} ${top.getAttribute('aria-label') || ''} ${String(top.className).slice(0, 80)}` : 'nothing'}`; });
        assert.ok(await waitFor(async () => { if (!(await boxValue(side))) await side.page.click(`${pane} button[aria-label="Add ${emoji}"]`); await sleep(300); return (await boxValue(side)) === emoji; }, 8000), `the ${emoji} from the emoji row is in the box (box: "${await boxValue(side)}")\n${await underFinger()}`);
      }
      await Promise.all([say(P, ' Hello from my phone 👋'), say(D, ' Hello from my computer 😂')]);
      const phoneText = '🔥 Hello from my phone 👋'; const deskText = '🇸🇱 Hello from my computer 😂';
      assert.ok(await waitFor(async () => { const all = await saved(); return all.includes(phoneText) && all.includes(deskText); }, 12000), `both saved, emojis intact\n${(await saved()).join('\n')}`);
      // 4 + 5. The host's studio and the other viewer get them without refreshing.
      assert.ok(await waitFor(async () => (await studioHas(H.page, phoneText)) && (await studioHas(H.page, deskText)), 10000), 'the host sees both');
      assert.ok(await waitFor(() => lineWith(D.page, phoneText), 10000), 'the computer viewer sees the phone comment');
      assert.ok(await waitFor(() => lineWith(P.page, deskText), 10000), 'the phone viewer sees the computer comment');
      // 6. The count on both screens.
      for (const side of [P, D]) assert.ok(await waitFor(async () => (await shownCount(side.page)) === 2, 8000), `count 2 (got ${await shownCount(side.page)})`);
      assert.equal((await saved()).filter(text => text === phoneText).length, 1, 'saved once');

      // 11. Too fast (under 2 s): two comments back to back. The first goes; the second is refused by the server,
      // told why, words kept; a little later it goes once. (Back to back, so a slow computer can't make it "not fast".)
      await sleep(2300);
      await say(D, 'Burst one');
      assert.ok(await waitFor(async () => (await D.page.$eval(`${pane} input[aria-label="Add a comment"]`, el => el.value)) === '', 8000), 'the first one is sent');
      await say(D, 'Second one quickly');
      assert.ok(await waitFor(async () => /too fast|wait \d+s/i.test(await bodyText(D.page)), 8000), `told it was too fast\n${(await bodyText(D.page)).slice(-300)}`);
      assert.equal(await D.page.$eval(`${pane} input[aria-label="Add a comment"]`, el => el.value), 'Second one quickly', 'the words stay in the box');
      assert.ok(!(await saved()).includes('Second one quickly'), 'not saved');
      await sleep(2300);
      await D.page.click(`${pane} button[aria-label="Send comment"]`);
      assert.ok(await waitFor(async () => (await saved()).filter(text => text === 'Second one quickly').length === 1, 10000), 'sent once after waiting');
      for (const side of [P, D]) assert.ok(await waitFor(async () => (await shownCount(side.page)) === 4, 8000), 'count 4');

      // 9. The host pins the phone viewer's comment from the studio; both viewers see it pinned.
      assert.ok(await H.page.evaluate(text => { const line = [...document.querySelectorAll('[data-testid=studio-comment]')].find(el => el.innerText.includes(text)); line?.closest('button')?.click(); return Boolean(line); }, phoneText), 'open the comment in the studio');
      assert.ok(await waitFor(() => clickText(H.page, /^Pin$/), 5000), 'Pin');
      for (const side of [P, D]) assert.ok(await waitFor(async () => (await side.page.$eval('[aria-label="Pinned message"]', el => el.innerText).catch(() => '')).includes('Hello from my phone'), 10000), 'pinned on the viewer screen');
      await D.page.screenshot({ path: path.join(SHOTS, 'live-final-desktop.png') });

      // 10. The host makes the computer viewer a moderator; the moderator removes the phone viewer's comment for everyone.
      assert.ok(await H.page.evaluate(text => { const line = [...document.querySelectorAll('[data-testid=studio-comment]')].find(el => el.innerText.includes(text)); line?.closest('button')?.click(); return Boolean(line); }, deskText), 'open the computer viewer\'s comment');
      assert.ok(await waitFor(() => clickText(H.page, /^Make moderator$/), 5000), 'Make moderator');
      const menuOn = (side, words) => side.page.evaluate(text => { const line = [...document.querySelectorAll('[data-testid=live-comment]')].find(el => el.innerText.includes(text)); const button = line?.parentElement.querySelector('[data-testid=live-mod-menu]'); button?.click(); return Boolean(button); }, words);
      assert.ok(await waitFor(() => menuOn(D, phoneText), 10000), 'the moderator gets the ⋮ menu');
      await D.page.waitForSelector('[data-testid=live-mod-delete]', { timeout: 5000 });
      await D.page.click('[data-testid=live-mod-delete]');
      assert.ok(await waitFor(async () => !(await saved()).includes(phoneText), 10000), 'removed on the server');
      assert.ok(await waitFor(async () => !(await lineWith(P.page, phoneText)), 10000), 'gone from the phone');
      assert.ok(await waitFor(async () => !(await studioHas(H.page, phoneText)), 10000), 'gone from the host studio');
      for (const side of [P, D]) assert.ok(await waitFor(async () => (await shownCount(side.page)) === 3, 8000), 'count back to 3');

      // 14. Full screen on the phone: tap the video for the controls, Full screen, then back.
      await P.page.click('button[aria-label="Close comments"]');
      await P.page.evaluate(() => document.querySelector('[data-testid=live-video-pane]').click());
      await P.page.waitForSelector('button[aria-label="Full screen"]', { timeout: 5000 });
      await P.page.click('button[aria-label="Full screen"]');
      assert.ok(await waitFor(() => P.page.evaluate(() => Boolean(document.fullscreenElement)), 5000), 'the player fills the screen');
      assert.ok(await waitFor(async () => Boolean(await P.page.$('button[aria-label="Exit full screen"]')), 5000), 'Exit full screen button');
      assert.ok(await videoMoving(P.page), 'video still moving in full screen');
      await P.page.screenshot({ path: path.join(SHOTS, 'live-final-phone-fullscreen.png') });
      await P.page.evaluate(() => document.exitFullscreen());
      assert.ok(await waitFor(() => P.page.evaluate(() => !document.fullscreenElement), 5000), 'back from full screen');

      // 12 + 13. The phone loses the internet: clear message; back online: video and comments carry on.
      await P.page.setOfflineMode(true);
      assert.ok(await waitFor(async () => Boolean(await P.page.$('[data-testid=live-viewer-offline]')), 6000), '"No internet" message');
      await sleep(3000);
      await P.page.setOfflineMode(false);
      assert.ok(await waitFor(async () => !(await P.page.$('[data-testid=live-viewer-offline]')), 8000), 'message goes when back');
      assert.ok(await waitFor(() => videoMoving(P.page), 30000), `video moving again\n${P.logs.slice(-8).join('\n')}`);
      await P.page.click('button[aria-label="Open comments"]');
      await P.page.waitForSelector(`${pane} input[aria-label="Add a comment"]`, { timeout: 8000 });
      await say(P, 'Back online 🙌');
      assert.ok(await waitFor(async () => (await saved()).filter(text => text === 'Back online 🙌').length === 1, 15000), 'comment after reconnecting saved once');
      assert.ok(await waitFor(() => lineWith(D.page, 'Back online 🙌'), 10000), 'the other viewer gets it');
      assert.ok(await waitFor(() => studioHas(H.page, 'Back online 🙌'), 10000), 'the host gets it');
      await P.page.screenshot({ path: path.join(SHOTS, 'live-final-phone.png') });

      // 16. The host's numbers are the saved ones: 2 people watched, comments = what is saved now.
      const statValue = label => H.page.$eval(`[data-testid=live-stat][data-label="${label}"] [data-testid=live-stat-value]`, el => el.textContent).catch(() => '');
      const savedCount = (await saved()).length;
      assert.equal(savedCount, 4);
      const server = (await liveFn(host, `stats?streamId=${streamId}`)).json?.stats;
      assert.equal(server?.totalViews, 2, `server: 2 viewers (${JSON.stringify(server)})`);
      assert.equal(server?.comments, savedCount, 'server comment count = saved comments');
      assert.ok(await waitFor(async () => (await statValue('Total views')) === '2' && (await statValue('Comments')) === String(savedCount), 45000), `screen: views 2, comments ${savedCount} (got ${await statValue('Total views')}, ${await statValue('Comments')})`);

      // 17. End Live: the summary on the host's screen, "Live Ended" for both viewers, the live is over everywhere.
      assert.ok(await clickText(H.page, /^End Live$/), 'End Live');
      await sleep(500);
      assert.ok(await H.page.evaluate(() => { const all = [...document.querySelectorAll('button')].filter(b => /^End Live$/.test(b.innerText.trim()) && b.offsetParent); all[all.length - 1]?.click(); return all.length > 0; }), 'confirm End Live');
      assert.ok(await waitFor(async () => /Live Ended/.test(await bodyText(H.page)), 20000), 'host summary');
      for (const side of [P, D]) assert.ok(await waitFor(async () => /Live Ended/.test(await bodyText(side.page)), 20000), 'viewer told the live ended');
      assert.ok(await waitFor(async () => { const live = await fsRead('liveStreams', streamId); return live?.isActive === false && live.endedAt > 0 && Boolean(live.stats); }, 10000), 'saved as ended, with the final numbers');
      assert.notEqual((await fsRead('lives', host.uid))?.status, 'live', 'no longer listed as live');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-final-summary.png') });
      for (const side of sides) assert.deepEqual(side.errors, [], 'no page errors');
    } finally {
      for (const side of sides) await side.browser.close();
    }
  });
});
