// Echat Live Connect (Echat Chat, server/liveConnect.ts): go live from a 1-to-1 or group chat. Who may watch is
// decided by the server (people in the chat, friends picked, never blocked people, never strangers); viewers get
// watch-only LiveKit tickets (checked with the test key); counts, summary (never more than really joined), live
// ended when the broadcaster's app goes quiet, removed group members lose access. LiveKit is the local stand-in.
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

describe('Echat Live Connect (go live from a chat)', () => {
  it('1-to-1 live: only the chat partner + picked friends; watch-only tickets; counts; honest summary', async () => {
    const host = await newAccount('Live Host');
    const ama = await newAccount('Live Ama');        // the chat partner
    const kofi = await newAccount('Live Kofi');      // a friend the host picks
    const stranger = await newAccount('Live Stranger'); // not a friend: can't be added by id
    const outsider = await newAccount('Live Outsider');
    await befriend(host, kofi);

    const sa = await openSocket(ama);
    const so = await openSocket(outsider);
    try {
      assert.equal((await call(null, 'POST', '/api/live-connect', { source: { kind: 'dm', id: ama.uid } })).status, 401);
      assert.equal((await call(host, 'POST', '/api/live-connect', { source: { kind: 'dm', id: ama.uid }, includeChat: false, friendIds: [] })).status, 400, 'someone must be able to watch');
      const started = await call(host, 'POST', '/api/live-connect', { source: { kind: 'dm', id: ama.uid }, title: 'Sunset at Lumley', includeChat: true, friendIds: [kofi.uid, stranger.uid] });
      assert.equal(started.status, 200, JSON.stringify(started.json));
      const live = started.json.live;
      assert.equal(started.json.role, 'host');
      assert.equal(started.json.allowedViewers, 2, 'Ama + Kofi; the stranger was dropped');
      assert.equal(live.title, 'Sunset at Lumley');
      assert.ok(!JSON.stringify(started.json).includes(FAKE_LIVEKIT_KEYS.LIVEKIT_API_SECRET), 'never the LiveKit secret');

      const hostGrant = await verifier.verify(started.json.ticket);
      assert.equal(hostGrant.sub, host.uid);
      assert.match(hostGrant.video.room, /^echat-live-live_/);
      assert.equal(hostGrant.video.canPublish, true, 'the broadcaster can send camera + microphone');

      // The chat partner is told at once (LIVE bar); an outsider hears nothing.
      assert.ok(await waitFor(() => sa.received.find(m => m.type === 'live_connect_started' && m.live.id === live.id)), 'Ama told');
      await sleep(300);
      assert.ok(!so.received.some(m => String(m.type).startsWith('live_connect')), 'outsider told nothing');

      // Who sees it in their list, and who can open it.
      assert.ok((await call(ama, 'GET', '/api/live-connect')).json.lives.some(item => item.id === live.id));
      assert.ok((await call(kofi, 'GET', '/api/live-connect')).json.lives.some(item => item.id === live.id));
      for (const who of [stranger, outsider]) {
        assert.ok(!(await call(who, 'GET', '/api/live-connect')).json.lives.some(item => item.id === live.id), `${who.name}: not listed`);
        assert.equal((await call(who, 'POST', `/api/live-connect/${live.id}/join`)).status, 404, `${who.name}: can't join (looks ended)`);
        assert.equal((await call(who, 'GET', `/api/live-connect/${live.id}`)).status, 404);
      }

      // Watching: a watch-only ticket for the same room.
      const watch = await call(ama, 'POST', `/api/live-connect/${live.id}/join`);
      assert.equal(watch.status, 200, JSON.stringify(watch.json));
      assert.equal(watch.json.role, 'viewer');
      const viewerGrant = await verifier.verify(watch.json.ticket);
      assert.equal(viewerGrant.video.room, hostGrant.video.room, 'same room');
      assert.equal(viewerGrant.video.canSubscribe, true, 'can watch');
      assert.equal(viewerGrant.video.canPublish, false, 'cannot send camera or microphone');
      assert.equal(viewerGrant.video.canPublishData, false);
      assert.equal(watch.json.live.watchingCount, 1);
      assert.equal((await call(kofi, 'POST', `/api/live-connect/${live.id}/join`)).json.live.watchingCount, 2);
      assert.equal((await call(ama, 'POST', `/api/live-connect/${live.id}/end`)).status, 403, 'only the broadcaster ends it');
      assert.equal((await call(kofi, 'POST', `/api/live-connect/${live.id}/leave`)).status, 200);
      assert.equal((await call(host, 'GET', `/api/live-connect/${live.id}`)).json.live.watchingCount, 1);

      // End: the summary counts only real joins (a too-big "peak" from the app is capped).
      const ended = await call(host, 'POST', `/api/live-connect/${live.id}/end`, { peakWatching: 50 });
      assert.equal(ended.status, 200, JSON.stringify(ended.json));
      assert.equal(ended.json.summary.viewersJoined, 2);
      assert.equal(ended.json.summary.peakWatching, 2, 'never more than really joined');
      assert.equal(ended.json.summary.allowedViewers, 2);
      assert.ok(ended.json.summary.durationMs >= 0);
      assert.ok(await waitFor(() => sa.received.find(m => m.type === 'live_connect_ended' && m.live.id === live.id)), 'viewers told it ended');
      assert.equal((await call(ama, 'POST', `/api/live-connect/${live.id}/join`)).status, 404, 'ended: can\'t join');
    } finally { sa.close(); so.close(); }
  });

  it('blocked people can never watch; one live at a time', async () => {
    const host = await newAccount('Block Host');
    const ama = await newAccount('Block Ama');
    const kofi = await newAccount('Block Kofi');
    await befriend(host, kofi);
    assert.ok((await call(ama, 'POST', `/api/users/${host.uid}/block`, { blocked: true })).status < 300, 'Ama blocks the host');
    assert.equal((await call(host, 'POST', '/api/live-connect', { source: { kind: 'dm', id: ama.uid } })).status, 403, 'no live in a chat with someone who blocked you');
    const first = (await call(host, 'POST', '/api/live-connect', { source: { kind: 'dm', id: kofi.uid } })).json.live;
    const second = (await call(host, 'POST', '/api/live-connect', { source: { kind: 'dm', id: kofi.uid }, title: 'Again' })).json.live;
    assert.notEqual(first.id, second.id);
    assert.equal((await call(kofi, 'POST', `/api/live-connect/${first.id}/join`)).status, 404, 'the first one ended when the second started');
    assert.equal((await call(host, 'POST', `/api/live-connect/${second.id}/end`)).status, 200);
  });

  it('group live: members watch; removed member loses access; ends when the broadcaster\'s app goes quiet', async () => {
    const host = await newAccount('Group Live Host');
    const ama = await newAccount('Group Live Ama');
    const bai = await newAccount('Group Live Bai');
    const outsider = await newAccount('Group Live Out');
    const made = await call(host, 'POST', '/api/chat-groups', { name: 'Live crew', memberIds: [ama.uid, bai.uid] });
    assert.equal(made.status, 201);
    const groupId = made.json.group.id;
    assert.equal((await call(outsider, 'POST', '/api/live-connect', { source: { kind: 'group', id: groupId } })).status, 404, 'only members can go live in a group');
    const started = await call(host, 'POST', '/api/live-connect', { source: { kind: 'group', id: groupId }, title: 'Family meeting' });
    assert.equal(started.status, 200, JSON.stringify(started.json));
    const live = started.json.live;
    assert.equal(live.source.kind, 'group');
    assert.equal(live.source.groupId, groupId);
    assert.equal(started.json.allowedViewers, 2);
    assert.ok(started.json.aliveEveryMs >= 1000, 'the app is told how often to check in');
    const sb = await openSocket(bai);
    try {
      assert.equal((await call(ama, 'POST', `/api/live-connect/${live.id}/join`)).status, 200);
      assert.equal((await call(bai, 'POST', `/api/live-connect/${live.id}/join`)).status, 200);
      assert.equal((await call(outsider, 'POST', `/api/live-connect/${live.id}/join`)).status, 404);

      // Bai is removed from the group: out of the live too, and told.
      const removed = await call(host, 'DELETE', `/api/chat-groups/${groupId}/members/${bai.uid}`);
      assert.ok(removed.status < 300, JSON.stringify(removed.json));
      assert.ok(await waitFor(() => sb.received.find(m => m.type === 'live_connect_ended' && m.live.id === live.id && m.removed)), 'Bai told');
      assert.equal((await call(bai, 'POST', `/api/live-connect/${live.id}/join`)).status, 404, 'Bai can no longer watch');

      // The broadcaster's app keeps checking in: still live.
      for (let i = 0; i < 4; i++) { await sleep(1500); assert.equal((await call(host, 'POST', `/api/live-connect/${live.id}/alive`, { peakWatching: 2 })).status, 200); }
      assert.equal((await call(ama, 'GET', `/api/live-connect/${live.id}`)).status, 200, 'still live while the app checks in');
      // Then it goes quiet (phone off): the live ends by itself.
      assert.ok(await waitFor(async () => (await call(ama, 'GET', `/api/live-connect/${live.id}`)).status === 404, 20000), 'ended by itself');
      assert.equal((await call(host, 'POST', `/api/live-connect/${live.id}/alive`)).json?.code, 'ended');
    } finally { sb.close(); }
  });
});
