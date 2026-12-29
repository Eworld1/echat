// Echat Live (main Echat) stage 5 — scheduled lives and "is live" notifications sent once.
// - Followers are told once per broadcast: a host who goes live again within 30 minutes (crash, restart) does not
//   notify them again, in the Live tab (Firestore) or the bell (the Echat server). Blocked people are never told;
//   unlisted lives only tell people who asked.
// - Scheduled lives: viewers tap "Notify me"; the host sees how many; the Live page lists public upcoming lives;
//   when the host goes live the scheduled live becomes that live and the people who asked are told once.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, platformAdmin, stack, waitFor } from '../harness/client.mjs';
import { fsMerge, fsMergeApp, fsRead, fsReadApp, liveFn } from '../harness/liveBrowser.mjs';

/** A follow: saved ONLY where the app's Follow button saves it, the app's database (like production). The Go Live
 * functions (lives in the live database) and the Echat server's bell must both find it there. */
const follow = async (follower, host) => {
  await fsMergeApp('followers', `${follower.uid}_${host.uid}`, { followerId: follower.uid, followingId: host.uid, createdAt: Date.now() - 86_400_000 });
};
const start = async (host, extra = {}) => {
  await fsMerge('users', host.uid, { liveAccess: 'approved', name: host.name, email: host.email });
  const started = await liveFn(host, 'start', { title: `${host.name} live`, category: 'Other', location: 'Freetown', ...extra });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  return started.json.live.id;
};
/** The Live tab notice for this person and live: in the app's database, where the Live tab reads it. */
const liveTabNotice = (streamId, who) => fsReadApp('notifications', `live_${streamId}_${who.uid}`);
/** The bell (Echat server) notices about this live. */
const bell = async (who, streamId) => ((await call(who, 'GET', '/api/notifications')).json || []).filter?.(n => n.type === 'live_stream' && n.targetId === streamId) || [];

describe('Echat Live stage 5: notifications once, scheduled lives with "Notify me"', { skip: !stack.webUrl && 'needs --web (the Go Live functions run with the website)' }, () => {
  it('followers are told once per broadcast (not again after a quick restart), never blocked people', async () => {
    const host = await newAccount('Notify Host');
    const [fan, friend, blockedFan] = await Promise.all(['Notify Fan', 'Notify Friend', 'Notify Blocked'].map(name => newAccount(name)));
    for (const who of [fan, friend, blockedFan]) await follow(who, host);
    const banned = await newAccount('Notify Banned');
    await follow(banned, host);
    // An account block (Settings, the app's database) and a ban made in an earlier live (the live database).
    await fsMergeApp('blocks', `${host.uid}_${blockedFan.uid}`, { blockerId: host.uid, blockedId: blockedFan.uid, createdAt: Date.now() });
    await fsMerge('blocks', `${host.uid}_${banned.uid}`, { blockerId: host.uid, blockedId: banned.uid, createdAt: Date.now(), source: 'live' });

    const first = await start(host);
    assert.ok(await liveTabNotice(first, fan), 'fan told in the Live tab');
    assert.ok(await liveTabNotice(first, friend));
    assert.equal(await liveTabNotice(first, blockedFan), null, 'a blocked person is never told');
    assert.equal(await liveTabNotice(first, banned), null, 'a person banned in a live is never told');
    assert.ok(await waitFor(async () => (await bell(fan, first)).length === 1, 15000), 'one bell notice');

    // The phone crashed: the host goes live again 1 minute later. Nobody is told a second time.
    assert.equal((await liveFn(host, 'end', { streamId: first })).status, 200);
    const second = await start(host);
    assert.notEqual(second, first);
    assert.equal(await liveTabNotice(second, fan), null, 'not again in the Live tab');
    await new Promise(resolve => setTimeout(resolve, 3000)); // give the bell notifier time to (not) act
    assert.equal((await bell(fan, second)).length, 0, 'not again in the bell');
    assert.equal((await bell(fan, first)).length, 1, 'still exactly one');

    // A new live 31 minutes after the last notice: told again (a new broadcast).
    assert.equal((await liveFn(host, 'end', { streamId: second })).status, 200);
    await fsMerge('liveNotices', host.uid, { at: Date.now() - 31 * 60_000 });
    const third = await start(host);
    assert.ok(await liveTabNotice(third, fan), 'a new broadcast later is announced');
    await liveFn(host, 'end', { streamId: third });
  });

  it('an unlisted live tells no followers', async () => {
    const host = await newAccount('Unlisted Host');
    const fan = await newAccount('Unlisted Fan');
    await follow(fan, host);
    const streamId = await start(host, { visibility: 'unlisted' });
    assert.equal(await liveTabNotice(streamId, fan), null);
    await new Promise(resolve => setTimeout(resolve, 3000));
    assert.equal((await bell(fan, streamId)).length, 0, 'no bell notice either');
    await liveFn(host, 'end', { streamId });
  });

  it('schedule → "Notify me" → the Live page lists it → going live tells the people who asked, once', async () => {
    const host = await newAccount('Sched Host');
    const [viewer, other] = await Promise.all([newAccount('Sched Viewer'), newAccount('Sched Other')]);
    await fsMerge('users', host.uid, { liveAccess: 'approved', name: host.name, email: host.email });
    const when = Date.now() + 10 * 60_000;
    const made = await liveFn(host, 'schedule', { title: 'Friday music night', description: 'Songs from Freetown', category: 'Music', location: 'Freetown', scheduledFor: when, visibility: 'public' });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    const id = made.json.scheduled.id;
    const hidden = await liveFn(host, 'schedule', { title: 'Private rehearsal', category: 'Music', location: 'Freetown', scheduledFor: when + 60_000, visibility: 'private' });
    assert.equal(hidden.status, 201);

    // Notify me (a viewer), not for the host's own live, and it can be turned off and on.
    assert.equal((await liveFn(viewer, 'schedule', { action: 'remind', id })).status, 200);
    assert.equal((await liveFn(other, 'schedule', { action: 'remind', id })).status, 200);
    assert.equal((await liveFn(other, 'schedule', { action: 'unremind', id })).status, 200);
    assert.equal((await liveFn(host, 'schedule', { action: 'remind', id })).status, 400, 'not your own live');
    assert.equal((await liveFn(viewer, 'schedule', { action: 'remind', id: hidden.json.scheduled.id })).status, 404, 'a private live is not offered');
    assert.equal((await liveFn(null, 'schedule', { action: 'remind', id })).status, 401);
    const asViewer = (await liveFn(viewer, `schedule?hostId=${host.uid}`)).json.scheduled;
    assert.deepEqual(asViewer.map(item => [item.title, item.reminded]), [['Friday music night', true]], 'the viewer sees only the public one, marked');
    assert.equal((await liveFn(other, `schedule?hostId=${host.uid}`)).json.scheduled[0].reminded, false);
    const asHost = (await liveFn(host, `schedule?hostId=${host.uid}`)).json.scheduled;
    assert.equal(asHost.find(item => item.id === id).reminders, 1, 'the host sees 1 person asked');

    // The Live page's upcoming list: public only, nothing private, no reminder lists.
    const upcoming = (await liveFn(null, `schedule?upcoming=1&_=${Date.now()}`)).json.scheduled;
    const mine = upcoming.filter(item => item.hostId === host.uid);
    assert.deepEqual(mine.map(item => item.title), ['Friday music night']);
    assert.equal(mine[0].description, 'Songs from Freetown');
    assert.equal('reminders' in mine[0], false);

    // The host goes live 5 minutes early: the scheduled live becomes this live; the viewer who asked is told once.
    const streamId = await start(host);
    const scheduled = await fsRead('scheduledLives', id);
    assert.equal(scheduled.status, 'started');
    assert.equal(scheduled.streamId, streamId);
    assert.ok(await liveTabNotice(streamId, viewer), 'told in the Live tab (not a follower: asked)');
    assert.equal(await liveTabNotice(streamId, other), null, 'turned it off: not told');
    assert.ok(await waitFor(async () => (await bell(viewer, streamId)).length === 1, 15000), 'one bell notice for the person who asked');
    assert.equal((await liveFn(host, `schedule?hostId=${host.uid}`)).json.scheduled.some(item => item.id === id), false, 'no countdown any more');
    assert.equal((await liveFn(viewer, 'schedule', { action: 'remind', id })).status, 404, 'started: no more reminders');
    assert.equal((await fsRead('scheduledLives', hidden.json.scheduled.id)).status, 'scheduled', 'the later private one is untouched');
    await liveFn(host, 'end', { streamId });
  });

  it('report a live: saved for the admins, once per person, 3 reports put it under review, an admin dismisses', async () => {
    const host = await newAccount('Report Host');
    const viewers = await Promise.all(['Report One', 'Report Two', 'Report Three'].map(name => newAccount(name)));
    const streamId = await start(host);
    const report = (who, body) => call(who, 'POST', `/api/live/${streamId}/report`, { targetUserId: host.uid, reason: 'Spam', ...body });

    assert.equal((await report(viewers[0])).status, 201);
    const saved = await fsReadApp('reports', `${streamId}_${viewers[0].uid}`);
    assert.deepEqual([saved?.reporterId, saved?.targetUserId, saved?.streamId, saved?.status], [viewers[0].uid, host.uid, streamId, 'pending'], 'in the admins\' list (app database)');
    assert.equal((await fsRead('liveStreams', streamId)).reportCount, 1, 'counted on the live (live database)');
    assert.equal((await report(viewers[0])).status, 409, 'only once per person');
    assert.equal((await report(host)).status, 400, 'not your own live');
    assert.equal((await report(viewers[1], { reason: 'Because' })).status, 400, 'a known reason only');
    assert.equal((await call(viewers[1], 'POST', '/api/live/live_not-a-live/report', { reason: 'Spam' })).status, 404);
    assert.equal((await call(null, 'POST', `/api/live/${streamId}/report`, { reason: 'Spam' })).status, 401);

    assert.equal((await report(viewers[1])).status, 201);
    assert.equal((await report(viewers[2])).status, 201);
    const live = await fsRead('liveStreams', streamId);
    assert.deepEqual([live.reportCount, live.underReview], [3, true], '3 reports: under review');

    // Only admins resolve; dismissing the last open report takes the live off review.
    const ids = viewers.map(who => `${streamId}_${who.uid}`);
    assert.equal((await call(viewers[0], 'POST', `/api/live/reports/${ids[0]}/resolve`, { status: 'dismissed' })).status, 403);
    const admin = await platformAdmin();
    assert.equal((await call(admin, 'POST', `/api/live/reports/${ids[0]}/resolve`, { status: 'dismissed' })).status, 200);
    assert.equal((await call(admin, 'POST', `/api/live/reports/${ids[1]}/resolve`, { status: 'reviewed' })).status, 200);
    assert.equal((await fsRead('liveStreams', streamId)).underReview, true, 'one still open');
    assert.equal((await call(admin, 'POST', `/api/live/reports/${ids[2]}/resolve`, { status: 'dismissed' })).status, 200);
    assert.equal((await fsRead('liveStreams', streamId)).underReview, false, 'none open: off review');
    assert.equal((await fsReadApp('reports', ids[0])).status, 'dismissed');
    await liveFn(host, 'end', { streamId });
  });
});
