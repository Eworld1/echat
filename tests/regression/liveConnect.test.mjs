// Echat Live Connect (Echat Chat, server/liveConnect.ts): go live from a 1-to-1 or group chat. Who may watch is
// decided by the server (people in the chat, friends picked, never blocked people, never strangers); viewers get
// watch-only LiveKit tickets (checked with the test key); counts, summary (never more than really joined), live
// ended when the broadcaster's app goes quiet, removed group members lose access. LiveKit is the local stand-in.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TokenVerifier } from 'livekit-server-sdk';
import { FAKE_LIVEKIT_KEYS } from '../harness/fakeLiveKit.mjs';
import { call, newAccount, openSocket, platformAdmin, sleep, waitFor } from '../harness/client.mjs';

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

  it('comments (never twice, catch-up after a drop), pin, delete, reactions in batches, remove + block, report, summary', async () => {
    const admin = await platformAdmin();
    const host = await newAccount('Chat Host');
    const ama = await newAccount('Chat Ama');
    const kofi = await newAccount('Chat Kofi');
    const outsider = await newAccount('Chat Outsider');
    await befriend(host, kofi);
    const live = (await call(host, 'POST', '/api/live-connect', { source: { kind: 'dm', id: ama.uid }, title: 'Q and A', friendIds: [kofi.uid] })).json.live;
    const base = `/api/live-connect/${live.id}`;
    const sh = await openSocket(host);
    const sk = await openSocket(kofi);
    try {
      const join = await call(ama, 'POST', `${base}/join`);
      assert.deepEqual(join.json.comments, [], 'no comments yet');
      assert.equal((await call(kofi, 'POST', `${base}/join`)).status, 200);

      // One comment, sent twice with the same id (a retry after a network drop): kept once.
      const first = await call(ama, 'POST', `${base}/comments`, { clientId: 'ama-comment-1', text: '  Hello   from Freetown  ' });
      assert.equal(first.status, 201, JSON.stringify(first.json));
      assert.equal(first.json.comment.text, 'Hello from Freetown');
      assert.equal(first.json.comment.role, 'viewer');
      assert.equal(first.json.comment.name, 'Chat Ama');
      const again = await call(ama, 'POST', `${base}/comments`, { clientId: 'ama-comment-1', text: 'Hello from Freetown' });
      assert.equal(again.json.comment.id, first.json.comment.id, 'the same comment, not a second one');
      assert.equal(again.json.repeated, true);
      assert.ok(await waitFor(() => sh.received.find(m => m.type === 'live_connect_comment' && m.comment.id === first.json.comment.id)), 'the broadcaster gets it live');
      await sleep(300);
      assert.equal(sh.received.filter(m => m.type === 'live_connect_comment' && m.comment.clientId === 'ama-comment-1').length, 1, 'told once');
      const hostComment = (await call(host, 'POST', `${base}/comments`, { clientId: 'host-comment-1', text: 'Welcome everyone' })).json.comment;
      assert.equal(hostComment.role, 'host', 'the broadcaster is marked');
      assert.equal((await call(outsider, 'POST', `${base}/comments`, { clientId: 'out-comment-1', text: 'let me in' })).status, 404, 'outsiders can\'t comment');
      assert.equal((await call(ama, 'POST', `${base}/comments`, { clientId: 'ama-empty', text: '   ' })).status, 400);
      assert.equal((await call(ama, 'POST', `${base}/comments`, { clientId: 'x', text: 'short id' })).status, 400, 'needs a proper comment id');
      assert.equal((await call(ama, 'POST', `${base}/comments`, { clientId: 'ama-long-1', text: 'a'.repeat(900) })).json.comment.text.length, 300, 'long comments are cut to 300');

      // Catch-up: a phone that missed comments gets exactly the missing ones.
      const all = (await call(kofi, 'GET', `${base}/comments?after=0`)).json;
      assert.deepEqual(all.comments.map(c => c.text.slice(0, 20)), ['Hello from Freetown', 'Welcome everyone', 'aaaaaaaaaaaaaaaaaaaa']);
      const later = (await call(kofi, 'GET', `${base}/comments?after=${all.comments[0].seq}`)).json;
      assert.equal(later.comments.length, 2, 'only what came after');
      assert.equal((await call(kofi, 'GET', `${base}/comments?after=${all.lastSeq}`)).json.comments.length, 0);

      // Too many too fast: slowed down.
      let refused = 0;
      for (let i = 0; i < 8; i++) if ((await call(kofi, 'POST', `${base}/comments`, { clientId: `kofi-fast-${i}`, text: `fast ${i}` })).status === 429) refused += 1;
      assert.ok(refused >= 2, 'flooding is slowed down');

      // Pin (broadcaster only), then delete: the pin goes too.
      assert.equal((await call(ama, 'POST', `${base}/pin`, { commentId: first.json.comment.id })).status, 403);
      const pinned = await call(host, 'POST', `${base}/pin`, { commentId: first.json.comment.id });
      assert.equal(pinned.json.pinned.id, first.json.comment.id);
      assert.ok(await waitFor(() => sk.received.find(m => m.type === 'live_connect_pinned' && m.pinned?.id === first.json.comment.id)), 'viewers see the pin');
      assert.equal((await call(ama, 'DELETE', `${base}/comments/${hostComment.id}`)).status, 403, 'viewers can\'t delete other people\'s comments');
      assert.equal((await call(host, 'DELETE', `${base}/comments/${first.json.comment.id}`)).status, 200, 'the broadcaster deletes a comment');
      const afterDelete = (await call(kofi, 'GET', `${base}/comments?after=0`)).json;
      assert.ok(!afterDelete.comments.some(c => c.id === first.json.comment.id), 'gone');
      assert.ok(afterDelete.deletedIds.includes(first.json.comment.id), 'phones that missed it learn it was deleted');
      assert.equal(afterDelete.pinned, null, 'the pin went with it');

      // Reactions: a burst of taps reaches the others in one or two messages; only the six reactions.
      assert.equal((await call(ama, 'POST', `${base}/reactions`, { emoji: '💩' })).status, 400);
      const before = sk.received.length;
      await Promise.all(Array.from({ length: 5 }, () => call(ama, 'POST', `${base}/reactions`, { emoji: '❤️' })));
      await call(ama, 'POST', `${base}/reactions`, { emoji: '👏' });
      assert.ok(await waitFor(() => sk.received.slice(before).filter(m => m.type === 'live_connect_reactions').reduce((sum, m) => sum + (m.counts['❤️'] || 0), 0) === 5, 5000), '5 hearts arrive');
      const batches = sk.received.slice(before).filter(m => m.type === 'live_connect_reactions');
      assert.ok(batches.length <= 3, `sent together (${batches.length} messages for 6 taps)`);

      // Report a comment: the Echat admins get it.
      assert.equal((await call(kofi, 'POST', `${base}/report`, { commentId: hostComment.id, reason: 'Spam or scam' })).status, 201);
      const notes = (await call(admin, 'GET', '/api/notifications')).json;
      const list = Array.isArray(notes) ? notes : notes.notifications || [];
      assert.ok(list.some(n => /Live Connect report/.test(n.message) && /Welcome everyone/.test(n.message)), 'the admins are told');

      // Remove + block a viewer: out at once, can't come back, blocked like anywhere in Echat.
      const removed = await call(host, 'POST', `${base}/viewers/${kofi.uid}/remove`, { block: true });
      assert.equal(removed.status, 200, JSON.stringify(removed.json));
      assert.ok(await waitFor(() => sk.received.find(m => m.type === 'live_connect_ended' && m.removed && m.live.id === live.id)), 'Kofi is told');
      assert.equal((await call(kofi, 'POST', `${base}/join`)).status, 404, 'Kofi can\'t come back');
      assert.equal((await call(kofi, 'POST', `${base}/comments`, { clientId: 'kofi-after', text: 'still here?' })).status, 404);
      const blocked = await call(host, 'GET', '/api/security/blocked');
      assert.ok((blocked.json.blocked || []).some(p => p.id === kofi.uid), 'in the broadcaster\'s Blocked list');
      assert.equal((await call(ama, 'POST', `${base}/viewers/${host.uid}/remove`)).status, 403, 'only the broadcaster removes people');

      const ended = await call(host, 'POST', `${base}/end`);
      assert.equal(ended.json.summary.reactions, 6, 'real reaction count');
      assert.ok(ended.json.summary.comments >= 4, 'real comment count');
    } finally { sh.close(); sk.close(); }
  });
});
