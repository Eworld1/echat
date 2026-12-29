// Echat Live (main Echat): three phones broadcast at the same time, real Chrome + real video (local LiveKit).
// Phone A, B and C go live from the real Go Live screen; one viewer joins each. Checked on the screens AND on the
// LiveKit server itself: three rooms, each with its host publishing a camera + microphone over WebRTC and its
// viewer; no ingress. Each host sees 1 watching; a comment reaches only its own live. B ends: B's viewer is told,
// A and C keep playing with comments working.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { RoomServiceClient } from 'livekit-server-sdk';
import { newAccount, sleep, stack, waitFor } from '../harness/client.mjs';
import { FAKE_LIVEKIT_KEYS } from '../harness/fakeLiveKit.mjs';
import { LIVE_BROWSER_SKIP, PHONE, SHOTS, approveCreator, bodyText, clickText, fsRead, goLiveFromScreen, login, openBrowser, startLocalLiveKit } from '../harness/liveBrowser.mjs';

const hostShows = page => page.evaluate(() => { const el = document.querySelector('[data-testid=live-host-stage] [aria-label$=" watching"]'); return el ? Number(el.getAttribute('aria-label').split(' ')[0]) : null; });
const videoMoving = page => page.evaluate(async () => {
  const video = document.querySelector('[data-testid=live-viewer-video]');
  if (!video || video.readyState < 2 || !video.videoWidth) return false;
  const start = video.currentTime;
  await new Promise(resolve => setTimeout(resolve, 800));
  return video.currentTime > start;
});
// Puts the words in the viewer's comment box and presses Send from inside the page (six Chromes playing real video
// starve Puppeteer's keyboard/mouse pipeline on a small machine; a page script still runs).
const sendViewerComment = (page, words) => page.evaluate(text => {
  const input = document.querySelector('[data-testid=live-viewer-comment-input]');
  if (!input) return 'no comment box';
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return new Promise(resolve => setTimeout(() => {
    const button = document.querySelector('[data-testid=live-video-pane] button[aria-label="Send comment"]');
    if (!button || button.disabled) return resolve('send button not ready');
    button.click(); resolve('sent');
  }, 300));
}, words);
const overlayHas = (page, words) => page.evaluate(text => [...document.querySelectorAll('[data-testid=live-overlay-comment]')].some(el => el.innerText.includes(text)), words);

describe('Echat Live: three phones live at the same time (real video, local LiveKit)', { skip: LIVE_BROWSER_SKIP || (!process.env.FAKE_LIVEKIT_URL && 'needs the LiveKit stand-in') }, () => {
  let stop;
  before(async () => { stop = await startLocalLiveKit(); });
  after(() => stop?.());

  it('A, B and C live at once: own rooms on LiveKit (WebRTC, no ingress), own viewers and comments; ending B leaves A and C on', { timeout: 600000 }, async () => {
    const step = text => console.log('[step]', text);
    const names = ['A', 'B', 'C'];
    const hosts = await Promise.all(names.map(n => newAccount(`Phone ${n}`)));
    const viewers = await Promise.all(names.map(n => newAccount(`Watcher ${n}`)));
    const H = [], V = [];
    for (let i = 0; i < 3; i++) { H.push(await openBrowser(PHONE)); V.push(await openBrowser(PHONE)); }
    const rooms = new RoomServiceClient(process.env.FAKE_LIVEKIT_URL, FAKE_LIVEKIT_KEYS.LIVEKIT_API_KEY, FAKE_LIVEKIT_KEYS.LIVEKIT_API_SECRET);
    try {
      // 1. Three phones go live from the Go Live screen; all three stay live together.
      const ids = [];
      for (let i = 0; i < 3; i++) {
        await login(H[i].page, hosts[i], H[i].logs);
        await approveCreator(hosts[i]);
        ids.push(await goLiveFromScreen(H[i], hosts[i], `Phone ${names[i]} live`, `live-three-golive-fail-${names[i]}`));
      }
      const records = await Promise.all(ids.map(id => fsRead('liveStreams', id)));
      assert.ok(records.every(live => live?.isActive), 'three lives active at once');
      const roomNames = records.map(live => live.liveKitRoom);
      assert.equal(new Set(roomNames).size, 3, 'three separate rooms');

      // 2. One viewer each: real moving video of the right host.
      for (let i = 0; i < 3; i++) {
        await login(V[i].page, viewers[i], V[i].logs);
        await V[i].page.goto(`${stack.webUrl}/live/${hosts[i].uid}`, { waitUntil: 'domcontentloaded' });
      }
      for (let i = 0; i < 3; i++) {
        assert.ok(await waitFor(() => videoMoving(V[i].page), 45000), `watcher ${names[i]} sees moving video\n${(await bodyText(V[i].page)).slice(0, 200)}\n${V[i].logs.slice(-6).join('\n')}`);
        assert.equal(await V[i].page.$eval('[data-layout]', el => el.dataset.liveId), ids[i], `watcher ${names[i]} is on Phone ${names[i]}'s live`);
      }

      // 3. The LiveKit server itself: each room has its host publishing camera + microphone (WebRTC) and its viewer.
      const onServer = {};
      for (let i = 0; i < 3; i++) {
        const people = await rooms.listParticipants(roomNames[i]);
        const host = people.find(person => person.identity === hosts[i].uid);
        onServer[names[i]] = { people: people.map(person => person.identity === hosts[i].uid ? 'host' : person.identity === viewers[i].uid ? 'viewer' : person.identity), hostTracks: (host?.tracks || []).map(track => track.type === 1 ? 'video' : track.type === 0 ? 'audio' : String(track.type)).sort() };
        assert.deepEqual(onServer[names[i]].people.sort(), ['host', 'viewer'], `room ${names[i]}: exactly its host and its viewer (${JSON.stringify(onServer[names[i]])})`);
        assert.deepEqual(onServer[names[i]].hostTracks, ['audio', 'video'], `room ${names[i]}: the phone publishes camera + microphone itself`);
        assert.ok(!people.some(person => person.identity.startsWith('obs-')), 'no ingress (streaming software) participant');
      }
      console.log('[evidence] LiveKit rooms', JSON.stringify(onServer));
      const ingressCalls = (await (await fetch(`${process.env.FAKE_LIVEKIT_URL}/__ingress`)).json()).calls;
      assert.ok(!ingressCalls.includes('CreateIngress'), 'no ingress created for phone lives');

      step('rooms checked');
      // 4. Each host sees exactly 1 watching.
      for (let i = 0; i < 3; i++) assert.ok(await waitFor(async () => (await hostShows(H[i].page)) === 1, 30000), `Phone ${names[i]} shows 1 watching (got ${await hostShows(H[i].page)})`);

      step('counts checked');
      // 5. Comments stay in their own live.
      for (let i = 0; i < 3; i++) {
        assert.equal(await sendViewerComment(V[i].page, `Hi Phone ${names[i]}`), 'sent', `watcher ${names[i]} sends a comment`);
        step(`watcher ${names[i]} commented`);
      }
      for (let i = 0; i < 3; i++) assert.ok(await waitFor(() => overlayHas(H[i].page, `Hi Phone ${names[i]}`), 15000), `Phone ${names[i]} gets its comment`);
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) if (i !== j) assert.equal(await overlayHas(H[i].page, `Hi Phone ${names[j]}`), false, `Phone ${names[i]} does not get Phone ${names[j]}'s comment`);
      await Promise.all(H.map((side, i) => side.page.screenshot({ path: path.join(SHOTS, `live-three-host-${names[i]}.png`) })));

      step('comments checked');
      // 6. Phone B ends: B's watcher is told; A and C keep playing, their rooms are intact, comments still work.
      assert.ok(await clickText(H[1].page, /^End Live$/), 'End Live on B');
      step('End Live pressed on B');
      await sleep(500);
      await H[1].page.evaluate(() => { const all = [...document.querySelectorAll('button')].filter(b => /^End Live$/.test(b.innerText.trim()) && b.offsetParent); all[all.length - 1]?.click(); });
      assert.ok(await waitFor(async () => /Live Ended/.test(await bodyText(V[1].page)), 20000), 'B\'s watcher sees Live Ended');
      assert.ok(await waitFor(async () => (await fsRead('liveStreams', ids[1]))?.isActive === false, 10000), 'B ended on the server');
      for (const i of [0, 2]) {
        const playing = await waitFor(() => videoMoving(V[i].page), 20000);
        const people = (await rooms.listParticipants(roomNames[i])).map(person => person.identity === hosts[i].uid ? 'host' : person.identity === viewers[i].uid ? 'viewer' : person.identity).sort();
        const videoState = await V[i].page.evaluate(() => { const v = document.querySelector('[data-testid=live-viewer-video]'); return v ? { readyState: v.readyState, width: v.videoWidth, paused: v.paused, time: v.currentTime } : null; });
        console.log('[evidence] after B ended', names[i], JSON.stringify({ playing, people, videoState }));
        assert.ok(playing, `watcher ${names[i]} still playing\n${(await bodyText(V[i].page)).slice(0, 200)}\n${V[i].logs.slice(-8).join('\n')}`);
        assert.equal((await fsRead('liveStreams', ids[i])).isActive, true, `Phone ${names[i]} still live`);
        assert.deepEqual(people, ['host', 'viewer'], `room ${names[i]} intact`);
      }
      step('B ended, A and C intact');
      await sleep(2100);
      assert.equal(await sendViewerComment(V[2].page, 'Still here C'), 'sent', 'watcher C comments again');
      assert.ok(await waitFor(() => overlayHas(H[2].page, 'Still here C'), 15000), 'comments on C still work after B ended');
      for (const side of [...H, ...V]) assert.deepEqual(side.errors, [], 'no page errors');
    } finally {
      for (const side of [...H, ...V]) await side.browser.close().catch(() => {});
    }
  });
});
