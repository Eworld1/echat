// Echat Chat > Chats ⋮ > Go live (server/liveConnect.ts, source "menu"): a live not tied to a chat.
// Friends: only accepted friends watch (a stranger with the live's id gets nothing). Link access: friends are
// told; anyone signed in with the link may watch, never blocked or removed people, and a link live is never
// listed for strangers. Watch-only tickets; counts; ended lives can't be watched. LiveKit is the local stand-in.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TokenVerifier } from 'livekit-server-sdk';
import { FAKE_LIVEKIT_KEYS } from '../harness/fakeLiveKit.mjs';
import { call, newAccount, openSocket, sleep, waitFor } from '../harness/client.mjs';

const verifier = new TokenVerifier(FAKE_LIVEKIT_KEYS.LIVEKIT_API_KEY, FAKE_LIVEKIT_KEYS.LIVEKIT_API_SECRET);
const befriend = async (a, b) => {
  assert.ok((await call(a, 'POST', '/api/friends/request', { toUserId: b.uid })).status < 300);
  assert.ok((await call(b, 'POST', '/api/friends/accept', { fromUserId: a.uid })).status < 300);
};
const goLive = (host, audience, title = 'From the menu') => call(host, 'POST', '/api/live-connect', { source: { kind: 'menu', id: '' }, title, includeChat: false, friendIds: [], audience });
const listed = async (who, id) => (await call(who, 'GET', '/api/live-connect')).json.lives.some(item => item.id === id);

describe('Echat Chat: Go live from the Chats menu', () => {
  it('Friends: friends are told and watch (watch-only); strangers with the id get nothing; Private is never accepted', async () => {
    const host = await newAccount('Menu Live Host');
    const [ama, kofi] = await Promise.all([newAccount('Menu Live Ama'), newAccount('Menu Live Kofi')]);
    const stranger = await newAccount('Menu Live Stranger');
    await befriend(host, ama); await befriend(host, kofi);
    const sa = await openSocket(ama); const ss = await openSocket(stranger);
    try {
      assert.equal((await goLive(host, 'private')).status, 400, 'Private never reaches the server');
      assert.equal((await goLive(host, undefined)).status, 400, 'who can watch must be chosen');
      const started = await goLive(host, 'friends', 'Morning walk');
      assert.equal(started.status, 200, JSON.stringify(started.json));
      const live = started.json.live;
      assert.match(live.id, /^live_[0-9a-f]{20}$/, 'an id nobody can guess');
      assert.deepEqual(live.source, { kind: 'menu' });
      assert.equal(live.audience, 'friends');
      assert.equal(started.json.allowedViewers, 2, 'my two friends');
      assert.equal((await verifier.verify(started.json.ticket)).video.canPublish, true);

      assert.ok(await waitFor(() => sa.received.find(m => m.type === 'live_connect_started' && m.live.id === live.id)), 'a friend is told');
      await sleep(300);
      assert.ok(!ss.received.some(m => String(m.type).startsWith('live_connect')), 'a stranger is told nothing');
      assert.ok(await listed(ama, live.id));
      assert.ok(!(await listed(stranger, live.id)));
      // Having the id (a link) gives nothing for a Friends live.
      assert.equal((await call(stranger, 'POST', `/api/live-connect/${live.id}/join`)).status, 404);
      assert.equal((await call(stranger, 'GET', `/api/live-connect/${live.id}/comments`)).status, 404);

      const watch = await call(ama, 'POST', `/api/live-connect/${live.id}/join`);
      assert.equal(watch.status, 200);
      const grant = await verifier.verify(watch.json.ticket);
      assert.equal(grant.video.canPublish, false, 'watch only');
      assert.equal(watch.json.live.watchingCount, 1);
      assert.equal((await call(kofi, 'POST', `/api/live-connect/${live.id}/join`)).json.live.watchingCount, 2);
      assert.equal((await call(kofi, 'POST', `/api/live-connect/${live.id}/comments`, { clientId: 'menu-live-c1', text: 'Hello 👋' })).status < 300, true, 'friends comment');

      const ended = await call(host, 'POST', `/api/live-connect/${live.id}/end`, { peakWatching: 2 });
      assert.equal(ended.status, 200);
      assert.equal(ended.json.summary.viewersJoined, 2);
      assert.equal((await call(ama, 'POST', `/api/live-connect/${live.id}/join`)).status, 404, 'ended: can\'t be watched');
    } finally { sa.close(); ss.close(); }
  });

  it('Link access: anyone signed in with the link watches and is kept up to date; never listed for strangers; blocked and removed people never', async () => {
    const host = await newAccount('Link Live Host');
    const friend = await newAccount('Link Live Friend');
    const [guest, blocked] = await Promise.all([newAccount('Link Live Guest'), newAccount('Link Live Blocked')]);
    await befriend(host, friend);
    assert.ok((await call(host, 'POST', `/api/users/${blocked.uid}/block`, { blocked: true })).status < 300);
    const sf = await openSocket(friend); const sg = await openSocket(guest);
    try {
      const started = await goLive(host, 'link', 'Open rehearsal');
      assert.equal(started.status, 200, JSON.stringify(started.json));
      const live = started.json.live;
      assert.equal(live.audience, 'link');
      assert.ok(await waitFor(() => sf.received.find(m => m.type === 'live_connect_started' && m.live.id === live.id)), 'friends are told');
      await sleep(300);
      assert.ok(!sg.received.some(m => m.type === 'live_connect_started'), 'people without the link are not told');
      assert.ok(!(await listed(guest, live.id)), 'never listed for strangers');

      // With the link: open it, watch only, comment.
      assert.equal((await call(guest, 'GET', `/api/live-connect/${live.id}`)).status, 200);
      const watch = await call(guest, 'POST', `/api/live-connect/${live.id}/join`);
      assert.equal(watch.status, 200, JSON.stringify(watch.json));
      assert.equal((await verifier.verify(watch.json.ticket)).video.canPublish, false, 'watch only');
      assert.ok((await call(guest, 'POST', `/api/live-connect/${live.id}/comments`, { clientId: 'link-live-c1', text: 'Found it from the link' })).status < 300);
      // Blocked: nothing, as if it had ended.
      assert.equal((await call(blocked, 'POST', `/api/live-connect/${live.id}/join`)).status, 404);
      // A link viewer hears about changes and the end like everyone else.
      assert.equal((await call(host, 'POST', `/api/live-connect/${live.id}/pause`, { paused: true })).status, 200);
      assert.ok(await waitFor(() => sg.received.find(m => m.type === 'live_connect_updated' && m.live.id === live.id && m.live.paused)), 'the link viewer is told about the pause');
      // Removed: out, and the link no longer works for them.
      assert.equal((await call(host, 'POST', `/api/live-connect/${live.id}/viewers/${guest.uid}/remove`, { block: false })).status, 200);
      assert.equal((await call(guest, 'POST', `/api/live-connect/${live.id}/join`)).status, 404, 'removed: the link stops working for them');
      assert.equal((await call(friend, 'POST', `/api/live-connect/${live.id}/join`)).status, 200);
      assert.equal((await call(host, 'POST', `/api/live-connect/${live.id}/end`, {})).status, 200);
      assert.ok(await waitFor(() => sf.received.find(m => m.type === 'live_connect_ended' && m.live.id === live.id)), 'told it ended');
      assert.equal((await call(friend, 'POST', `/api/live-connect/${live.id}/join`)).status, 404, 'ended: the link stops working');
    } finally { sf.close(); sg.close(); }
  });

  it('the share link page: who is live (no account ids) for Link access, signed out too; Friends lives never confirmed to outsiders or to a faked sign-in; ended = not available', async () => {
    const host = await newAccount('Share Page Host');
    const friend = await newAccount('Share Page Friend');
    const stranger = await newAccount('Share Page Stranger');
    await befriend(host, friend);
    const linkLive = (await goLive(host, 'link', 'Choir practice')).json.live;
    const page = id => `/api/live-connect/public/${id}`;

    const signedOut = await call(null, 'GET', page(linkLive.id));
    assert.equal(signedOut.status, 200, JSON.stringify(signedOut.json));
    assert.equal(signedOut.json.live.title, 'Choir practice');
    assert.equal(signedOut.json.live.host.name, 'Share Page Host');
    assert.equal(signedOut.json.live.audience, 'link');
    assert.equal(signedOut.json.signedIn, false);
    assert.ok(!JSON.stringify(signedOut.json).includes(host.uid), 'no account ids on the page');
    assert.equal((await call(stranger, 'GET', page(linkLive.id))).json.signedIn, true);
    assert.equal((await call(null, 'GET', page('live_00000000000000000000'))).status, 404, 'a made-up id: nothing');
    assert.equal((await call(null, 'GET', page('not-a-live'))).status, 404);

    // A Friends live: the same "not available" for signed-out people, strangers, and a faked sign-in; a friend sees it.
    assert.equal((await call(host, 'POST', `/api/live-connect/${linkLive.id}/end`, {})).status, 200);
    assert.equal((await call(null, 'GET', page(linkLive.id))).status, 404, 'ended: not available');
    const friendsLive = (await goLive(host, 'friends', 'Family only')).json.live;
    assert.equal((await call(null, 'GET', page(friendsLive.id))).status, 404, 'signed out: not confirmed');
    assert.equal((await call(stranger, 'GET', page(friendsLive.id))).status, 404, 'a stranger: not confirmed');
    assert.equal((await call(friend, 'GET', page(friendsLive.id), undefined, { token: 'faked' })).status, 404, 'a faked sign-in counts as signed out');
    const forFriend = await call(friend, 'GET', page(friendsLive.id));
    assert.equal(forFriend.status, 200);
    assert.equal(forFriend.json.live.title, 'Family only');
    assert.equal((await call(host, 'POST', `/api/live-connect/${friendsLive.id}/end`, {})).status, 200);
  });
});
