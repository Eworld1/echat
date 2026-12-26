// Echat Live Connect (Echat Chat, server/liveConnect.ts): go live from a 1-to-1 or group chat. Who may watch is
// decided by the server (people in the chat, friends picked, never blocked people, never strangers); viewers get
// watch-only LiveKit tickets (checked with the test key); counts, summary (never more than really joined), live
// ended when the broadcaster's app goes quiet, removed group members lose access. LiveKit is the local stand-in.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RUN } from '../harness/stack.mjs';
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

  it('stage 3: told once, muted chats get no phone alert, invitations (broadcaster; viewers only when allowed; friends only)', async () => {
    const host = await newAccount('Notify Host');
    const ama = await newAccount('Notify Ama');     // chat partner who muted the chat with the host
    const kofi = await newAccount('Notify Kofi');   // friend picked at the start
    const yaw = await newAccount('Notify Yaw');     // friend invited later by the host
    const zainab = await newAccount('Notify Zainab'); // Kofi's friend (not the host's)
    const stranger = await newAccount('Notify Stranger');
    await befriend(host, kofi); await befriend(host, yaw); await befriend(kofi, zainab);
    assert.equal((await call(ama, 'PATCH', '/api/me/chat-settings', { mute: { partnerId: host.uid, until: 'always' } })).status, 200);
    const log = path.join(RUN, 'server.log');
    const linesFor = id => fs.readFileSync(log, 'utf8').split('\n').filter(line => line.includes(`[Live Connect] ${id}:`));
    const sy = await openSocket(yaw);
    const sz = await openSocket(zainab);
    try {
      // Start: Ama (muted) and Kofi are told; only Kofi gets a phone alert.
      const first = (await call(host, 'POST', '/api/live-connect', { source: { kind: 'dm', id: ama.uid }, title: 'Told once', friendIds: [kofi.uid] })).json.live;
      assert.equal(first.allowShare, false, 'viewers can\'t invite unless the broadcaster allows it');
      assert.ok(await waitFor(() => linesFor(first.id).length === 1, 5000), 'announced');
      assert.match(linesFor(first.id)[0], /told 2, phone alerts 1/, 'the muted chat gets no phone alert');

      // Viewers can't invite here; the broadcaster can add a friend (told once), never a stranger.
      assert.equal((await call(kofi, 'POST', `/api/live-connect/${first.id}/invite`, { userIds: [zainab.uid] })).status, 403);
      const added = await call(host, 'POST', `/api/live-connect/${first.id}/invite`, { userIds: [yaw.uid, stranger.uid, kofi.uid] });
      assert.deepEqual(added.json.invited, [yaw.uid], 'only the new friend (stranger dropped, Kofi already in)');
      const told = await waitFor(() => sy.received.find(m => m.type === 'live_connect_started' && m.live.id === first.id));
      assert.equal(told.invitedBy.id, host.uid);
      assert.equal((await call(yaw, 'POST', `/api/live-connect/${first.id}/join`)).status, 200, 'Yaw can watch now');
      assert.deepEqual((await call(host, 'POST', `/api/live-connect/${first.id}/invite`, { userIds: [yaw.uid] })).json.invited, [], 'invited again: nothing new');
      await sleep(300);
      assert.equal(sy.received.filter(m => m.type === 'live_connect_started' && m.live.id === first.id).length, 1, 'Yaw told once');
      assert.equal(linesFor(first.id).length, 2, 'two announcements: the start, and Yaw');
      // Someone removed can't be invited back.
      assert.equal((await call(host, 'POST', `/api/live-connect/${first.id}/viewers/${yaw.uid}/remove`)).status, 200);
      assert.deepEqual((await call(host, 'POST', `/api/live-connect/${first.id}/invite`, { userIds: [yaw.uid] })).json.invited, []);
      await call(host, 'POST', `/api/live-connect/${first.id}/end`);

      // A live where viewers may invite: Kofi invites his own friend Zainab (not a stranger).
      const second = (await call(host, 'POST', '/api/live-connect', { source: { kind: 'dm', id: kofi.uid }, title: 'Bring friends', allowShare: true })).json.live;
      assert.equal(second.allowShare, true);
      assert.equal((await call(zainab, 'POST', `/api/live-connect/${second.id}/join`)).status, 404, 'Zainab can\'t watch before being invited');
      const byKofi = await call(kofi, 'POST', `/api/live-connect/${second.id}/invite`, { userIds: [zainab.uid, stranger.uid] });
      assert.deepEqual(byKofi.json.invited, [zainab.uid], 'only Kofi\'s friend');
      const zTold = await waitFor(() => sz.received.find(m => m.type === 'live_connect_started' && m.live.id === second.id));
      assert.equal(zTold.invitedBy.name, 'Notify Kofi', 'Zainab sees who invited her');
      assert.equal((await call(zainab, 'POST', `/api/live-connect/${second.id}/join`)).status, 200, 'Zainab can watch');
      assert.equal((await call(stranger, 'POST', `/api/live-connect/${second.id}/join`)).status, 404, 'the stranger still can\'t');
      await call(host, 'POST', `/api/live-connect/${second.id}/end`);
    } finally { sy.close(); sz.close(); }
  });

  it('stage 4: a viewer on camera only after saying yes (one at a time), back to watching, taken off; pause + continue; honest summary', async () => {
    const host = await newAccount('Guest Host');
    const ama = await newAccount('Guest Ama');     // chat partner, watching
    const kofi = await newAccount('Guest Kofi');   // friend, watching
    const yaw = await newAccount('Guest Yaw');     // friend, allowed but not watching
    await befriend(host, kofi); await befriend(host, yaw);
    const sa = await openSocket(ama);
    const sh = await openSocket(host);
    const sk = await openSocket(kofi);
    try {
      const live = (await call(host, 'POST', '/api/live-connect', { source: { kind: 'dm', id: ama.uid }, title: 'With guests', friendIds: [kofi.uid, yaw.uid] })).json.live;
      assert.equal(live.guest, null);
      assert.equal(live.paused, false);
      const base = `/api/live-connect/${live.id}`;
      for (const who of [ama, kofi]) {
        const joined = await call(who, 'POST', `${base}/join`);
        assert.equal(joined.status, 200);
        assert.equal((await verifier.verify(joined.json.ticket)).video.canPublish, false, 'viewers always start watch-only');
      }

      // Only the broadcaster asks, only people watching now.
      assert.equal((await call(ama, 'POST', `${base}/guest/ask`, { userId: kofi.uid })).status, 403, 'a viewer can\'t ask');
      assert.equal((await call(host, 'POST', `${base}/guest/ask`, { userId: yaw.uid })).status, 400, 'Yaw is not watching');
      assert.equal((await call(ama, 'POST', `${base}/guest/answer`, { accept: true })).status, 410, 'nobody asked Ama yet');

      // Ask Ama: she says no. The broadcaster is told; nobody is on camera.
      assert.equal((await call(host, 'POST', `${base}/guest/ask`, { userId: ama.uid })).status, 200);
      assert.ok(await waitFor(() => sa.received.find(m => m.type === 'live_connect_guest' && m.status === 'asked' && m.liveId === live.id)), 'Ama is asked');
      assert.equal((await call(kofi, 'POST', `${base}/guest/answer`, { accept: true })).status, 410, 'Kofi can\'t answer for Ama');
      assert.equal((await call(ama, 'POST', `${base}/guest/answer`, { accept: false })).status, 200);
      assert.ok(await waitFor(() => sh.received.find(m => m.type === 'live_connect_guest' && m.status === 'declined' && m.guest.id === ama.uid)), 'the broadcaster hears "no"');
      assert.equal((await call(ama, 'POST', `${base}/guest/answer`, { accept: true })).status, 410, 'a "no" can\'t be turned into a yes later');
      assert.equal((await call(host, 'GET', base)).json.live.guest, null);

      // Ask again: yes. Everyone sees Ama on camera; comments show "guest".
      await call(host, 'POST', `${base}/guest/ask`, { userId: ama.uid });
      const yes = await call(ama, 'POST', `${base}/guest/answer`, { accept: true });
      assert.equal(yes.status, 200, JSON.stringify(yes.json));
      assert.equal(yes.json.live.guest.id, ama.uid);
      assert.ok(await waitFor(() => sk.received.find(m => m.type === 'live_connect_updated' && m.live.guest?.id === ama.uid)), 'Kofi sees Ama on camera');
      assert.ok(await waitFor(() => sh.received.find(m => m.type === 'live_connect_guest' && m.status === 'joined')), 'the broadcaster is told');
      assert.equal((await call(ama, 'POST', `${base}/comments`, { clientId: 'ama-guest-1', text: 'Hello from the stage' })).json.comment.role, 'guest');
      // One guest at a time; a reconnecting guest gets back on camera, nobody else can.
      assert.equal((await call(host, 'POST', `${base}/guest/ask`, { userId: kofi.uid })).status, 409);
      assert.equal((await call(ama, 'POST', `${base}/guest/restore`)).status, 200);
      assert.equal((await call(kofi, 'POST', `${base}/guest/restore`)).status, 403);
      // A new ticket (rejoin) is still watch-only: being on camera is given by LiveKit, not by the ticket.
      assert.equal((await verifier.verify((await call(ama, 'POST', `${base}/join`)).json.ticket)).video.canPublish, false);

      // Back to watching: off camera for everyone.
      assert.equal((await call(ama, 'POST', `${base}/guest/leave`)).status, 200);
      assert.equal((await call(host, 'GET', base)).json.live.guest, null);
      assert.ok(await waitFor(() => sa.received.find(m => m.type === 'live_connect_guest' && m.status === 'off')));
      assert.equal((await call(ama, 'POST', `${base}/guest/restore`)).status, 403, 'no way back on camera without being asked again');

      // Kofi on camera, then taken off by the broadcaster (he keeps watching).
      await call(host, 'POST', `${base}/guest/ask`, { userId: kofi.uid });
      assert.equal((await call(kofi, 'POST', `${base}/guest/answer`, { accept: true })).status, 200);
      assert.equal((await call(ama, 'POST', `${base}/guest/remove`)).status, 403, 'only the broadcaster takes someone off');
      assert.equal((await call(host, 'POST', `${base}/guest/remove`)).status, 200);
      assert.ok(await waitFor(() => sk.received.find(m => m.type === 'live_connect_guest' && m.status === 'removed')), 'Kofi is told');
      assert.equal((await call(kofi, 'GET', base)).status, 200, 'Kofi still watching');
      // A guest who leaves the live is off camera too.
      await call(host, 'POST', `${base}/guest/ask`, { userId: kofi.uid });
      await call(kofi, 'POST', `${base}/guest/answer`, { accept: true });
      await call(kofi, 'POST', `${base}/leave`);
      assert.equal((await call(host, 'GET', base)).json.live.guest, null, 'left the live: off camera');

      // Pause + continue: everyone is told; only the broadcaster can.
      assert.equal((await call(ama, 'POST', `${base}/pause`, { paused: true })).status, 403);
      assert.equal((await call(host, 'POST', `${base}/pause`, { paused: true })).json.live.paused, true);
      assert.ok(await waitFor(() => sa.received.find(m => m.type === 'live_connect_updated' && m.live.paused === true)), 'Ama sees "paused"');
      await sleep(1100);
      assert.equal((await call(host, 'POST', `${base}/pause`, { paused: false })).json.live.paused, false);
      assert.ok(await waitFor(() => sa.received.find(m => m.type === 'live_connect_updated' && m.live.paused === false)), 'Ama sees it continue');

      const ended = await call(host, 'POST', `${base}/end`);
      assert.equal(ended.json.summary.guests, 2, 'Ama and Kofi were on camera');
      assert.ok(ended.json.summary.pausedMs >= 1000 && ended.json.summary.pausedMs < 5000, `paused about a second (${ended.json.summary.pausedMs} ms)`);
    } finally { sa.close(); sh.close(); sk.close(); }
  });
});
