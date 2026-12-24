// Echat Conference (Echat Chat group calls on LiveKit, server/conference.ts): only group members can start,
// see or join a group's call; each gets a real signed LiveKit ticket for that one room (checked with the test
// key); one call per group; leaving, ending for everyone (only the starter or an admin), live news to members.
// LiveKit here is the local stand-in (tests/harness/fakeLiveKit.mjs): no real media goes anywhere.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TokenVerifier } from 'livekit-server-sdk';
import { FAKE_LIVEKIT_KEYS } from '../harness/fakeLiveKit.mjs';
import { call, newAccount, openSocket, waitFor } from '../harness/client.mjs';

const verifier = new TokenVerifier(FAKE_LIVEKIT_KEYS.LIVEKIT_API_KEY, FAKE_LIVEKIT_KEYS.LIVEKIT_API_SECRET);

describe('Echat Conference (group calls)', () => {
  it('members only; real tickets; one call per group; join, leave, end; live news', async () => {
    const host = await newAccount('Conf Host');
    const ama = await newAccount('Conf Ama');
    const bai = await newAccount('Conf Bai');
    const outsider = await newAccount('Conf Outsider');
    const made = await call(host, 'POST', '/api/chat-groups', { name: 'Conference crew', memberIds: [ama.uid, bai.uid] });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    const groupId = made.json.group.id;
    const base = `/api/chat-groups/${groupId}/conference`;

    // Nobody else can see, start or join the call.
    assert.equal((await call(outsider, 'GET', base)).status, 404);
    assert.equal((await call(outsider, 'POST', base, { kind: 'video' })).status, 404);
    assert.equal((await call(null, 'POST', base, { kind: 'video' })).status, 401);
    const quiet = await call(ama, 'GET', base);
    assert.equal(quiet.status, 200);
    assert.equal(quiet.json.conference, null, 'no call yet');
    assert.equal(quiet.json.available, true, 'LiveKit is set up');

    const sa = await openSocket(ama);
    const so = await openSocket(outsider);
    try {
      // Start a video call: a real ticket for this one room, and the members are told.
      const started = await call(host, 'POST', base, { kind: 'video' });
      assert.equal(started.status, 200, JSON.stringify(started.json));
      assert.equal(started.json.started, true);
      assert.equal(started.json.conference.kind, 'video');
      assert.deepEqual(started.json.conference.inCall, [host.uid]);
      assert.ok(started.json.url, 'the LiveKit address');
      const grant = await verifier.verify(started.json.ticket);
      assert.equal(grant.sub, host.uid, 'the ticket is for this person');
      assert.equal(grant.name, 'Conf Host');
      assert.match(grant.video.room, new RegExp(`^echat-conf-${groupId}-conf_`), 'for this group\'s call room only');
      assert.equal(grant.video.roomJoin, true);
      assert.equal(grant.video.roomAdmin, undefined, 'never a room admin ticket');
      assert.ok(!JSON.stringify(started.json).includes(FAKE_LIVEKIT_KEYS.LIVEKIT_API_SECRET), 'never the LiveKit secret');
      const rung = await waitFor(() => sa.received.find(m => m.type === 'conference_started' && m.groupId === groupId));
      assert.equal(rung.from.name, 'Conf Host');
      assert.equal(rung.conference.kind, 'video');
      assert.ok(!so.received.some(m => m.type === 'conference_started'), 'outsiders hear nothing');

      // Starting again joins the same call (one call per group).
      const second = await call(ama, 'POST', base, { kind: 'audio' });
      assert.equal(second.json.started, false);
      assert.equal(second.json.conference.id, started.json.conference.id, 'the same call');
      assert.equal((await verifier.verify(second.json.ticket)).video.room, grant.video.room, 'the same room');
      const joined = await call(bai, 'POST', `${base}/join`, {});
      assert.equal(joined.status, 200);
      assert.deepEqual(new Set(joined.json.conference.inCall), new Set([host.uid, ama.uid, bai.uid]));
      assert.equal((await call(outsider, 'POST', `${base}/join`, {})).status, 404);

      // Leave: the others carry on. Only the starter or an admin can end it for everyone.
      assert.equal((await call(bai, 'POST', `${base}/leave`, {})).status, 200);
      assert.deepEqual(new Set((await call(ama, 'GET', base)).json.conference.inCall), new Set([host.uid, ama.uid]));
      assert.equal((await call(ama, 'POST', `${base}/end`, {})).status, 403, 'a member can only leave');
      assert.equal((await call(host, 'POST', `${base}/end`, {})).status, 200);
      const ended = await waitFor(() => sa.received.find(m => m.type === 'conference_ended' && m.groupId === groupId));
      assert.equal(ended.reason, 'ended');
      assert.equal((await call(ama, 'GET', base)).json.conference, null, 'no call now');
      assert.equal((await call(bai, 'POST', `${base}/join`, {})).status, 404, 'can\'t join an ended call');
      assert.equal((await call(host, 'POST', `${base}/end`, {})).status, 200, 'ending twice is fine');
    } finally {
      sa.close();
      so.close();
    }
  });
});

describe('Echat Conference: ringing again, and leaving the group', () => {
  it('only people in the call can ring; only members not in it; at most every 20 s; removed members are out', async () => {
    const host = await newAccount('Ring Host');
    const ama = await newAccount('Ring Ama');
    const bai = await newAccount('Ring Bai');
    const outsider = await newAccount('Ring Outsider');
    const groupId = (await call(host, 'POST', '/api/chat-groups', { name: 'Ring crew', memberIds: [ama.uid, bai.uid] })).json.group.id;
    const base = `/api/chat-groups/${groupId}/conference`;
    assert.equal((await call(host, 'POST', `${base}/ring`, {})).status, 404, 'no call yet');
    await call(host, 'POST', base, { kind: 'audio' });
    assert.equal((await call(ama, 'POST', `${base}/ring`, {})).status, 403, 'join the call first');
    assert.equal((await call(outsider, 'POST', `${base}/ring`, {})).status, 404);

    const sb = await openSocket(bai);
    try {
      const rang = await call(host, 'POST', `${base}/ring`, { userIds: [bai.uid, outsider.uid, host.uid] });
      assert.deepEqual(rang.json.rung, [bai.uid], 'only members who are not in the call');
      const again = await waitFor(() => sb.received.find(m => m.type === 'conference_started' && m.groupId === groupId && m.again));
      assert.equal(again.from.name, 'Ring Host');
      assert.deepEqual((await call(host, 'POST', `${base}/ring`, { userIds: [bai.uid] })).json.rung, [], 'not again within 20 seconds');
      assert.deepEqual((await call(host, 'POST', `${base}/ring`, {})).json.rung, [ama.uid], 'everyone not in the call (Bai was just rung)');
    } finally {
      sb.close();
    }

    // Bai joins, then the admin removes him from the group: he is out of the call too.
    await call(bai, 'POST', `${base}/join`, {});
    assert.ok((await call(host, 'GET', base)).json.conference.inCall.includes(bai.uid));
    assert.equal((await call(host, 'DELETE', `/api/chat-groups/${groupId}/members/${bai.uid}`)).status, 200);
    assert.ok(!(await call(host, 'GET', base)).json.conference.inCall.includes(bai.uid), 'removed from the call');
    assert.equal((await call(bai, 'POST', `${base}/join`, {})).status, 404, 'and can\'t join again');
    // Ama leaves the group while in the call: out of it too.
    await call(ama, 'POST', `${base}/join`, {});
    assert.equal((await call(ama, 'POST', `/api/chat-groups/${groupId}/leave`, {})).status, 200);
    assert.deepEqual((await call(host, 'GET', base)).json.conference.inCall, [host.uid]);
    await call(host, 'POST', `${base}/end`, {});
  });
});
