// Echat Live (main Echat) stage 4 — host control panel and honest analytics.
// 1. The Go Live functions count the live's numbers from the real records: different people who watched, watching now,
//    peak, watch time (time between each viewer's join and leave, or the end of the live), comments, likes, shares,
//    reactions and followers gained during the live. Only the host sees them. Lives from before watch time was
//    recorded say so instead of guessing. The host lists who is watching / banned / timed out, unbans someone, ends a
//    timeout, and edits the title while live.
// 2. In Chrome with a real LiveKit on this computer: the host goes live from the Go Live screen on a computer, then on a
//    phone-sized screen: the numbers, the People list (ban and unban from it), live details and share link, and the
//    summary after the end with the final numbers.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { call, newAccount, sleep, stack, waitFor } from '../harness/client.mjs';
import {
  DESKTOP, LIVE_BROWSER_SKIP, PHONE, SHOTS, approveCreator, bodyText, clickText, fsMerge, fsMergeApp, fsRead, goLive, goLiveFromScreen, liveFn, login, openBrowser, startLocalLiveKit
} from '../harness/liveBrowser.mjs';

const near = (value, expected, slack = 8000) => value >= expected - 500 && value <= expected + slack;

describe('Echat Live stage 4: honest numbers and the host\'s people lists (Go Live functions)', { skip: !stack.webUrl && 'needs --web (the Go Live functions run with the website)' }, () => {
  it('views, watching now, peak, watch time, comments, likes, shares and new followers come from the real records', async () => {
    const host = await newAccount('Stats Host');
    const [ama, kofi, fatu] = await Promise.all(['Stats Ama', 'Stats Kofi', 'Stats Fatu'].map(name => newAccount(name)));
    const streamId = await goLive(host, 'Numbers live');
    const live0 = await fsRead('liveStreams', streamId);
    assert.equal(live0.watchTracked, true, 'new lives record watch time');

    // Two people watch; Ama started 60 s ago, Kofi 30 s ago. Ama refreshes once (not a new view).
    for (const viewer of [ama, kofi, ama]) assert.equal((await liveFn(viewer, 'viewer/join', { streamId })).status, 200);
    await fsMerge(`liveStreams/${streamId}/viewers`, ama.uid, { joinedAt: Date.now() - 60_000 });
    const kofiSince = Date.now() - 30_000;
    await fsMerge(`liveStreams/${streamId}/viewers`, kofi.uid, { joinedAt: kofiSince });
    // Ama leaves: her 60 s are added to her watch time.
    assert.equal((await liveFn(ama, 'viewer/leave', { streamId })).status, 200);
    assert.ok(near((await fsRead(`liveStreams/${streamId}/seen`, ama.uid)).watchMs, 60_000), 'Ama watched about 60 s');
    assert.equal(await fsRead(`liveStreams/${streamId}/viewers`, ama.uid), null, 'Ama is no longer "watching"');

    // Comments (one held by a blocked word), a like, a share, followers (one during the live, one from before).
    assert.equal((await liveFn(host, 'room', { streamId, action: 'chat-settings', blockedWords: ['badword'] })).status, 200);
    await sleep(800); // the chat server's listener sees the new word list
    for (const [who, text] of [[ama, 'Great live 🔥'], [kofi, 'Hello from Bo 🇸🇱'], [kofi, 'this has badword in it']]) {
      const sent = await call(who, 'POST', `/api/live/${streamId}/comments`, { text, clientId: `stats-${who.uid.slice(0, 6)}-${text.length}` });
      assert.equal(sent.status, 200, JSON.stringify(sent.json));
      await sleep(2100); // one comment every 2 s per person
    }
    assert.equal((await liveFn(kofi, 'like', { streamId, value: 1 })).status, 200);
    assert.equal((await liveFn(ama, 'room', { streamId, action: 'share' })).status, 200);
    await fsMergeApp('followers', `${fatu.uid}_${host.uid}`, { followerId: fatu.uid, followingId: host.uid, createdAt: Date.now() });
    await fsMergeApp('followers', `${kofi.uid}_${host.uid}`, { followerId: kofi.uid, followingId: host.uid, createdAt: live0.startedAt - 3_600_000 });

    const { status, json } = await liveFn(host, `stats?streamId=${streamId}`);
    assert.equal(status, 200, JSON.stringify(json));
    const s = json.stats;
    assert.equal(s.isActive, true);
    assert.equal(s.totalViews, 2, 'two different people (a refresh is not a view)');
    assert.equal(s.viewersNow, 1, 'Kofi still watching');
    assert.ok(s.peakViewers >= 2, `peak ${s.peakViewers}`);
    const expected = 60_000 + (s.at - kofiSince); // Ama 60 s + Kofi from his start to the moment of counting
    assert.ok(near(s.watchMs, expected, 1500), `watch time = Ama 60 s + Kofi so far (${s.watchMs} vs ${expected})`);
    assert.ok(near(s.avgWatchMs, expected / 2, 1000), `average per viewer (${s.avgWatchMs})`);
    assert.equal(s.comments, 3);
    assert.equal(s.heldComments, 1, 'the blocked-word comment is counted as held');
    assert.equal(s.likes, 1);
    assert.equal(s.shares, 1);
    assert.equal(s.newFollowers, 1, 'only the follower who followed during the live');
    assert.equal(typeof s.reactions, 'number');

    // Only the host (not a viewer, not signed out).
    assert.equal((await liveFn(kofi, `stats?streamId=${streamId}`)).status, 403);
    assert.equal((await liveFn(null, `stats?streamId=${streamId}`)).status, 401);
    assert.equal((await liveFn(host, 'stats')).status, 400);

    // The end: Kofi's open time is counted up to the end, and the final numbers are kept on the live.
    assert.equal((await liveFn(host, 'end', { streamId })).status, 200);
    const ended = await fsRead('liveStreams', streamId);
    assert.ok(ended.stats, 'final numbers saved');
    const kofiWatched = (await fsRead(`liveStreams/${streamId}/seen`, kofi.uid)).watchMs;
    assert.ok(near(kofiWatched, ended.endedAt - kofiSince, 1000), `Kofi counted to the end (${kofiWatched})`);
    assert.ok(near(ended.stats.watchMs, 60_000 + kofiWatched, 1500), `final watch time ${ended.stats.watchMs}`);
    assert.equal(ended.stats.viewersNow, 0);
    const kofiBefore = (await fsRead(`liveStreams/${streamId}/seen`, kofi.uid)).watchMs;
    await sleep(1200);
    await liveFn(kofi, 'viewer/leave', { streamId }); // a late leave adds nothing
    assert.equal((await fsRead(`liveStreams/${streamId}/seen`, kofi.uid)).watchMs, kofiBefore);
    const after = await liveFn(host, `stats?streamId=${streamId}`);
    assert.equal(after.json.stats.watchMs, ended.stats.watchMs, 'an ended live shows its saved final numbers');
  });

  it('a live from before watch time was recorded says "not recorded" instead of guessing', async () => {
    const host = await newAccount('Old Live Host');
    const streamId = await goLive(host, 'Old live');
    await fsMerge('liveStreams', streamId, { watchTracked: false });
    const viewer = await newAccount('Old Live Viewer');
    await liveFn(viewer, 'viewer/join', { streamId });
    const { json } = await liveFn(host, `stats?streamId=${streamId}`);
    assert.equal(json.stats.watchMs, null);
    assert.equal(json.stats.avgWatchMs, null);
    assert.equal(json.stats.totalViews, 1);
    await liveFn(host, 'end', { streamId });
  });

  it('people lists: watching, banned (unban), timed out (end timeout); edit the title while live', async () => {
    const host = await newAccount('People Host');
    const [watcher, rude, loud, mod] = await Promise.all(['People Watcher', 'People Rude', 'People Loud', 'People Mod'].map(name => newAccount(name)));
    const streamId = await goLive(host, 'People live');
    for (const who of [watcher, rude, loud]) await fsMerge('users', who.uid, { name: who.name });
    assert.equal((await liveFn(watcher, 'viewer/join', { streamId })).status, 200);
    // Rude is banned and Loud is timed out by the host (the Echat chat server's own routes).
    for (const who of [rude, loud]) assert.equal((await call(who, 'POST', `/api/live/${streamId}/comments`, { text: 'hi', clientId: `p-${who.uid.slice(0, 8)}` })).status, 200);
    assert.equal((await call(host, 'POST', `/api/live/${streamId}/block`, { userId: rude.uid })).status, 200);
    assert.equal((await call(host, 'POST', `/api/live/${streamId}/timeout`, { userId: loud.uid, minutes: 5 })).status, 200);
    assert.equal((await liveFn(host, 'room', { streamId, action: 'cohost-add', userId: mod.uid, perms: ['delete'] })).status, 200);

    const listed = await liveFn(host, `stats?streamId=${streamId}&people=1`);
    assert.equal(listed.status, 200, JSON.stringify(listed.json));
    const people = listed.json.people;
    assert.deepEqual(people.watching.map(item => item.name), ['People Watcher']);
    assert.deepEqual(people.banned.map(item => [item.uid, item.name]), [[rude.uid, 'People Rude']]);
    assert.deepEqual(people.timedOut.map(item => [item.uid, item.name]), [[loud.uid, 'People Loud']]);
    assert.ok(people.timedOut[0].until > Date.now());
    assert.deepEqual(people.moderators.map(item => item.uid), [mod.uid]);
    assert.equal((await liveFn(watcher, `stats?streamId=${streamId}&people=1`)).status, 403, 'viewers never see the lists');

    // Blocked from commenting until the host lifts it.
    assert.notEqual((await call(rude, 'POST', `/api/live/${streamId}/comments`, { text: 'again', clientId: 'rude-again-1' })).status, 200);
    assert.equal((await liveFn(watcher, 'room', { streamId, action: 'unban', userId: rude.uid })).status, 403, 'only the host unbans');
    assert.equal((await liveFn(host, 'room', { streamId, action: 'unban', userId: rude.uid })).status, 200);
    assert.equal(await fsRead('blocks', `${host.uid}_${rude.uid}`), null);
    assert.ok(await waitFor(async () => (await call(rude, 'POST', `/api/live/${streamId}/comments`, { text: 'sorry 🙏', clientId: `rude-sorry-${Date.now()}` })).status === 200, 8000), 'can comment again after unban');

    // A moderator without "Time out people" cannot end a timeout; the host can.
    assert.equal((await liveFn(mod, 'room', { streamId, action: 'timeout-clear', userId: loud.uid })).status, 403);
    assert.equal((await liveFn(host, 'room', { streamId, action: 'timeout-clear', userId: loud.uid })).status, 200);
    assert.ok(await waitFor(async () => (await call(loud, 'POST', `/api/live/${streamId}/comments`, { text: 'quiet now', clientId: `loud-${Date.now()}` })).status === 200, 8000), 'can comment again after the timeout ends');
    const emptied = (await liveFn(host, `stats?streamId=${streamId}&people=1`)).json.people;
    assert.equal(emptied.banned.length, 0);
    assert.equal(emptied.timedOut.length, 0);

    // Live details: the host renames the live (the live list shows it at once); nobody else can.
    assert.equal((await liveFn(host, 'room', { streamId, action: 'details', title: 'Renamed live', description: 'Now with Q&A' })).status, 200);
    const record = await fsRead('liveStreams', streamId);
    assert.equal(record.title, 'Renamed live');
    assert.equal(record.description, 'Now with Q&A');
    assert.equal((await fsRead('lives', host.uid)).title, 'Renamed live');
    assert.equal((await liveFn(watcher, 'room', { streamId, action: 'details', title: 'Hijack' })).status, 403);
    assert.equal((await liveFn(host, 'room', { streamId, action: 'details', title: '  ' })).status, 400);
    await liveFn(host, 'end', { streamId });
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('Echat Live stage 4 in Chrome (local LiveKit): host panel on computer and phone, summary after the end', { skip: LIVE_BROWSER_SKIP }, () => {
  let stop;
  before(async () => { stop = await startLocalLiveKit(); });
  after(() => stop?.());

  it('numbers, People (ban + unban), live details and share link, then the final numbers after End Live', async () => {
    const host = await newAccount('Panel Host');
    const [viewer, other] = await Promise.all([newAccount('Panel Viewer'), newAccount('Panel Other')]);
    for (const who of [viewer, other]) await fsMerge('users', who.uid, { name: who.name });
    const H = await openBrowser(PHONE);
    try {
      await login(H.page, host, H.logs);
      await approveCreator(host);
      await H.page.setViewport(DESKTOP);
      const streamId = await goLiveFromScreen(H, host, 'Panel test live', 'live-panel-golive-fail');

      // Two people watch (counted by the Go Live functions as the viewer screen does).
      for (const who of [viewer, other]) assert.equal((await liveFn(who, 'viewer/join', { streamId })).status, 200);
      assert.equal((await call(viewer, 'POST', `/api/live/${streamId}/comments`, { text: 'Hello host 👋', clientId: 'panel-hello' })).status, 200);

      // Computer: the three columns; the numbers are the server's.
      const statValue = label => H.page.$eval(`[data-testid=live-stat][data-label="${label}"] [data-testid=live-stat-value]`, el => el.textContent).catch(() => '');
      // The first count came before the viewers joined; the next one (every 30 s) or a reload shows them.
      assert.ok(await waitFor(async () => (await statValue('Total views')) === '2', 40000), `Total views 2 (got ${await statValue('Total views')})`);
      assert.equal(await statValue('Comments'), '1');
      assert.match(await statValue('Watch time'), /^\d+(s|m \d+s)$/, 'watch time is counted');
      assert.match(await bodyText(H.page), /Engagement: 1 comment, like or share from 2 viewers/);

      // People: both viewers are listed; ban one from the list, then unban from Banned.
      assert.ok(await waitFor(async () => (await H.page.$$('[data-testid=people-list-watching] [data-testid=people-row]')).length === 2, 35000), 'two people watching');
      await H.page.evaluate(() => [...document.querySelectorAll('[data-testid=people-list-watching] [data-testid=people-row] > button')].find(el => /Panel Other/.test(el.innerText))?.click());
      assert.ok(await clickText(H.page, /^Ban$/), 'Ban button');
      assert.ok(await waitFor(async () => Boolean(await fsRead('blocks', `${host.uid}_${other.uid}`)), 8000), 'banned on the server');
      await H.page.$eval('[data-testid=people-tab-banned]', el => el.click());
      assert.ok(await waitFor(async () => /Panel Other/.test(await H.page.$eval('[data-testid=people-list-banned]', el => el.innerText).catch(() => '')), 10000), `listed as banned\n${await H.page.$eval('[data-testid=live-people]', el => el.innerText).catch(() => 'no card')}\n${H.logs.slice(-8).join('\n')}`);
      await H.page.screenshot({ path: path.join(SHOTS, 'live-panel-desktop.png') });
      assert.ok(await clickText(H.page, /^Unban$/), 'Unban');
      assert.ok(await waitFor(async () => !(await fsRead('blocks', `${host.uid}_${other.uid}`)), 8000), 'unbanned on the server');
      assert.ok(await waitFor(async () => /Nobody is banned/.test(await H.page.$eval('[data-testid=people-list-banned]', el => el.innerText).catch(() => '')), 8000));

      // Live details: rename while live; the share link is the live's address.
      await H.page.$eval('[data-testid=live-details-title]', el => { el.focus(); el.select(); });
      await H.page.type('[data-testid=live-details-title]', 'Renamed in the studio');
      await H.page.click('[data-testid=live-details-save]');
      assert.ok(await waitFor(async () => (await fsRead('lives', host.uid))?.title === 'Renamed in the studio', 8000), 'the Live list shows the new title');
      assert.ok(await waitFor(async () => /Renamed in the studio/.test(await H.page.$eval('[aria-label="Live Studio"] header', el => el.innerText)), 8000), 'the studio header too');
      assert.equal(await H.page.$eval('[data-testid=live-share-link]', el => el.textContent), `${stack.webUrl}/live/${encodeURIComponent(host.uid)}`);

      // Phone size: Stream / Comments / Analytics tabs; the numbers on the Analytics tab.
      // Phone width (a mobile-mode switch would reload the page; the studio layout follows the width).
      await H.page.setViewport({ width: PHONE.width, height: PHONE.height });
      await sleep(600);
      // Phones: the live is full screen; the studio (Stream / Comments / Analytics) opens with the Studio button.
      assert.ok(await waitFor(async () => Boolean(await H.page.$('[data-testid=live-host-studio]')), 5000), 'Studio button on the full-screen live');
      await H.page.$eval('[data-testid=live-host-studio]', el => el.click());
      assert.ok(await waitFor(async () => Boolean(await H.page.$('[data-testid=live-host-studio-sheet]')), 5000), 'the studio opens');
      assert.ok(await clickText(H.page, /^Analytics$/), 'Analytics tab');
      assert.ok(await waitFor(async () => (await statValue('Total views')) === '2', 10000), 'numbers on a phone');
      const fits = await H.page.evaluate(() => { const grid = document.querySelector('[data-testid=live-stats]'); return grid ? grid.getBoundingClientRect().right <= window.innerWidth + 1 : false; });
      assert.ok(fits, 'the numbers fit the phone screen');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-panel-phone.png') });
      assert.ok(await clickText(H.page, /^Comments/), 'Comments tab');
      assert.ok(await waitFor(async () => Boolean(await H.page.$('[data-testid=live-people]')) && (await H.page.$eval('[data-testid=live-people]', el => el.getBoundingClientRect().width)) > 0, 5000), 'People on the Comments tab');

      // End Live → the summary shows the server's final numbers.
      await H.page.$eval('[aria-label="Back to live"]', el => el.click());
      await H.page.setViewport(DESKTOP);
      assert.ok(await clickText(H.page, /^End Live$/), 'End Live');
      await sleep(500);
      assert.ok(await H.page.evaluate(() => { const all = [...document.querySelectorAll('button')].filter(b => /^End Live$/.test(b.innerText.trim()) && b.offsetParent); all[all.length - 1]?.click(); return all.length > 0; }), 'confirm End Live');
      assert.ok(await waitFor(async () => (await fsRead('liveStreams', streamId))?.stats, 15000), 'final numbers saved');
      assert.ok(await waitFor(async () => /Live Ended/.test(await bodyText(H.page)) && (await statValue('Total views')) === '2', 20000), `summary with the final numbers\n${(await bodyText(H.page)).slice(0, 500)}`);
      assert.match(await statValue('Watch time'), /^\d+(s|m \d+s)$/);
      assert.equal(await statValue('Comments'), '1');
      await H.page.screenshot({ path: path.join(SHOTS, 'live-panel-summary.png') });
      assert.deepEqual(H.errors, [], 'no page errors');
    } finally {
      await H.browser.close();
    }
  });
});
