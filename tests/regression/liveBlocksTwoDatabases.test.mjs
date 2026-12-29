// Echat Live (main Echat): blocks and bans work across production's two databases.
// - Watching: a ban made in a live (live database), a block from Settings either way round, or an admin's account
//   block (both in the app's database) all refuse the live video.
// - An admin's "Block" on a live report (or in Go Live access) blocks Go Live on the Go Live functions too: the
//   decision is copied to the profile in the live database they check, and works with the Firebase id a report has.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, platformAdmin, stack, tokenFor } from '../harness/client.mjs';
import { approveCreator, fsMerge, fsMergeApp, fsRead, liveFn } from '../harness/liveBrowser.mjs';

/** A call to the Echat server's Go Live admin routes (they need the live sign-in). */
const liveCall = async (account, method, pathname, body) => {
  const session = await call(account, 'POST', '/api/live/auth');
  assert.equal(session.status, 200, JSON.stringify(session.json));
  const res = await fetch(`${stack.apiUrl}${pathname}`, { method, headers: { 'content-type': 'application/json', 'x-user-id': session.json.userId, 'x-firebase-id-token': tokenFor(account), 'x-device-id': `test-${account.uid.slice(0, 12)}`, 'x-live-auth-token': session.json.liveAuthToken }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
};

describe('Echat Live: blocks and bans across the two databases', { skip: !stack.webUrl && 'needs --web (the Go Live functions run with the website)' }, () => {
  it('watching: live bans, Settings blocks (both ways) and account blocks all refuse the video; others watch', async () => {
    const host = await newAccount('Gate Host');
    const [fan, blockedBySettings, blockerOfHost, accountBlocked, bannedInLive] = await Promise.all(
      ['Gate Fan', 'Gate Blocked', 'Gate Blocker', 'Gate Account', 'Gate Banned'].map(name => newAccount(name)));
    await fsMergeApp('blocks', `${host.uid}_${blockedBySettings.uid}`, { blockerId: host.uid, blockedId: blockedBySettings.uid, createdAt: Date.now() });
    await fsMergeApp('blocks', `${blockerOfHost.uid}_${host.uid}`, { blockerId: blockerOfHost.uid, blockedId: host.uid, createdAt: Date.now() });
    await fsMergeApp('users', accountBlocked.uid, { isBlocked: true });
    await fsMerge('blocks', `${host.uid}_${bannedInLive.uid}`, { blockerId: host.uid, blockedId: bannedInLive.uid, createdAt: Date.now(), source: 'live' });

    await fsMerge('users', host.uid, { liveAccess: 'approved', name: host.name, email: host.email });
    const started = await liveFn(host, 'start', { title: 'Gate live', category: 'Other', location: 'Freetown' });
    assert.equal(started.status, 200, JSON.stringify(started.json));
    const streamId = started.json.live.id;

    const watch = who => liveFn(who, `watch?hostId=${host.uid}`);
    const ok = await watch(fan);
    assert.equal(ok.status, 200, `a follower-free viewer watches: ${JSON.stringify(ok.json)}`);
    assert.equal(ok.json.streamId, streamId, 'the same live id');
    for (const [who, why] of [[blockedBySettings, 'blocked by the host in Settings'], [blockerOfHost, 'blocked the host in Settings'], [accountBlocked, 'account blocked by an admin'], [bannedInLive, 'banned in a live']]) {
      const refused = await watch(who);
      assert.equal(refused.status, 403, `${why}: ${JSON.stringify(refused.json)}`);
      assert.equal(refused.json.code, 'live-view-blocked');
    }
    assert.equal((await liveFn(host, 'end', { streamId })).status, 200);
  });

  it('an admin blocks Go Live (by the Firebase id a report gives): Go Live refuses at once; unblock lifts it', async () => {
    const host = await newAccount('Banned Creator');
    await approveCreator(host);
    const first = await liveFn(host, 'start', { title: 'Before the ban', category: 'Other', location: 'Freetown' });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal((await liveFn(host, 'end', { streamId: first.json.live.id })).status, 200);

    const admin = await platformAdmin();
    const blocked = await liveCall(admin, 'POST', `/api/admin/live-access/users/${host.uid}`, { action: 'block' });
    assert.equal(blocked.status, 200, JSON.stringify(blocked.json));
    assert.equal((await fsRead('users', host.uid)).liveAccess, 'blocked', 'copied to the live database profile');
    const refused = await liveFn(host, 'start', { title: 'After the ban', category: 'Other', location: 'Freetown' });
    assert.equal(refused.status, 403, JSON.stringify(refused.json));
    assert.equal(refused.json.code, 'live-access-denied');
    assert.match(refused.json.error, /blocked/i);

    // Not an admin: refused.
    const other = await newAccount('Not Admin');
    assert.equal((await liveCall(other, 'POST', `/api/admin/live-access/users/${host.uid}`, { action: 'unblock' })).status, 403);

    // Unblock, then grant: live again.
    assert.equal((await liveCall(admin, 'POST', `/api/admin/live-access/users/${host.uid}`, { action: 'unblock' })).status, 200);
    assert.equal((await liveCall(admin, 'POST', `/api/admin/live-access/users/${host.uid}`, { action: 'grant' })).status, 200);
    assert.equal((await fsRead('users', host.uid)).liveAccess, 'approved');
    const again = await liveFn(host, 'start', { title: 'Back', category: 'Other', location: 'Freetown' });
    assert.equal(again.status, 200, JSON.stringify(again.json));
    await liveFn(host, 'end', { streamId: again.json.live.id });
  });
});
