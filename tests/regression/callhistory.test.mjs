/**
 * Call history (Echat Chat > Calls) from the calls the phones really make: Firestore calls/{id} documents.
 * The test writes those documents in the Firestore emulator exactly as the app does, then checks what the
 * server saves and shows to each person.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, openSocket, waitFor } from '../harness/client.mjs';

// App data (calls, stories): the app's own database (a named one when ECHAT_TEST_APP_DB is set).
const FS = `http://127.0.0.1:8085/v1/projects/demo-echat/databases/${encodeURIComponent(process.env.ECHAT_TEST_APP_DB || '(default)')}/documents`;
const value = v => (typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { booleanValue: v } : v === null ? { nullValue: null } : { stringValue: String(v) });
const fields = data => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, value(v)]));

/** Write calls/{id} the way the phones do (emulator admin access, so no rules in the way). */
async function writeCall(id, data) {
  const res = await fetch(`${FS}/calls/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: fields(data) }) });
  assert.equal(res.status, 200, await res.text());
}
let n = 0;
const newId = () => `testcall${Date.now().toString(36)}${(n++).toString(36)}`;
const MIN = 60_000;

describe('call history', () => {
  it('every kind of call: saved once, shown to both people with direction, type, status and real duration', async () => {
    const a = await newAccount('History Caller');
    const b = await newAccount('History Receiver');
    const outsider = await newAccount('History Outsider');
    const now = Date.now();
    const base = (minutesAgo, extra) => ({ callerId: a.uid, callerName: 'History Caller', receiverId: b.uid, receiverName: 'History Receiver', type: 'audio', callType: 'audio', createdAt: now - minutesAgo * MIN, duration: 0, ...extra });
    // Calls made BEFORE call history saved anything (the old missed calls): copied in on the first visit.
    const past = {
      answeredVideo: [newId(), base(60, { type: 'video', callType: 'video', status: 'answered', answeredAt: now - 60 * MIN + 5000, endedAt: now - 58 * MIN, duration: 115, endedBy: a.uid })],
      missedVideo: [newId(), base(50, { type: 'video', callType: 'video', status: 'missed', reason: 'no_answer', endedAt: now - 49 * MIN, endedBy: a.uid })],
      rejected: [newId(), base(40, { status: 'declined', reason: 'declined', endedAt: now - 40 * MIN, endedBy: b.uid })],
      cancelled: [newId(), base(30, { status: 'missed', reason: 'cancelled', endedAt: now - 30 * MIN, endedBy: a.uid })],
      failedSetup: [newId(), base(25, { status: 'missed', reason: 'failed', endedAt: now - 25 * MIN, endedBy: a.uid })],
      neverConnected: [newId(), base(20, { status: 'answered', answeredAt: now - 20 * MIN, endedAt: now - 20 * MIN + 9000, duration: 0, endedBy: b.uid })],
      noMic: [newId(), base(15, { status: 'declined', reason: 'no_permission', endedAt: now - 15 * MIN, endedBy: b.uid })],
      callerVanished: [newId(), base(10, { status: 'ringing' })],
      unavailable: [newId(), base(8, { status: 'missed', reason: 'unavailable', endedAt: now - 8 * MIN, endedBy: a.uid })]
    };
    past.recentMissed = [newId(), base(1, { type: 'video', callType: 'video', status: 'missed', reason: 'no_answer', endedAt: now, endedBy: a.uid })];
    for (const [id, data] of Object.values(past)) await writeCall(id, data);
    // The "Missed … call" chat items the caller's phone added: one for a saved call (must not count twice),
    // one with no saved call behind it (recovered as a missed call at the chat item's time).
    assert.ok([200, 201].includes((await call(a, 'POST', '/api/messages', { receiverId: b.uid, text: '__echat_missed_call__:video' })).status));
    const orphan = await call(a, 'POST', '/api/messages', { receiverId: b.uid, text: '__echat_missed_call__:audio' });
    assert.ok([200, 201].includes(orphan.status), JSON.stringify(orphan.json));
    // Someone else's call: never shown to A or B.
    await writeCall(newId(), { ...base(5, { status: 'missed', reason: 'no_answer', endedAt: now - 5 * MIN }), callerId: outsider.uid, receiverId: (await newAccount('Other Receiver')).uid });

    const forB = await call(b, 'GET', '/api/calls');
    assert.equal(forB.status, 200, JSON.stringify(forB.json));
    const byId = Object.fromEntries(forB.json.calls.map(c => [c.id, c]));
    assert.equal(forB.json.calls.length, Object.keys(past).length + 1, 'all past calls (+1 from the chat), no one else\'s');
    const recovered = byId[`chatmissed_${orphan.json.id}`];
    assert.ok(recovered, 'the chat-only missed call is recovered');
    assert.equal(recovered.status, 'missed'); assert.equal(recovered.callType, 'audio'); assert.equal(recovered.direction, 'incoming');
    assert.equal(recovered.duration, null); assert.equal(recovered.startedAt, orphan.json.createdAt, 'at the chat item\'s own time');
    assert.equal(forB.json.calls.filter(c => c.callType === 'video' && c.status === 'missed' && Math.abs(c.startedAt - now) < 5 * MIN).length, 1, 'the saved missed video call is not doubled by its chat item');
    const expect = (key, status, extra = {}) => {
      const row = byId[past[key][0]];
      assert.ok(row, `${key} is listed`);
      assert.equal(row.status, status, key);
      assert.equal(row.direction, 'incoming', key);
      assert.equal(row.partner.id, a.uid, key);
      for (const [k, v] of Object.entries(extra)) assert.equal(row[k], v, `${key}.${k}`);
    };
    expect('answeredVideo', 'answered', { callType: 'video', duration: 115 });
    expect('missedVideo', 'missed', { callType: 'video', duration: null });
    expect('rejected', 'rejected', { callType: 'audio' });
    expect('cancelled', 'cancelled');
    expect('failedSetup', 'failed');
    expect('neverConnected', 'failed', { duration: null });
    expect('noMic', 'failed');
    expect('callerVanished', 'missed', { duration: null, endedAt: null });
    expect('unavailable', 'missed');
    const times = forB.json.calls.map(c => c.startedAt);
    assert.deepEqual(times, [...times].sort((x, y) => y - x), 'newest first');

    const forA = await call(a, 'GET', '/api/calls');
    assert.equal(forA.json.calls.length, Object.keys(past).length + 1);
    assert.ok(forA.json.calls.every(c => c.direction === 'outgoing' && c.partner.id === b.uid), 'A sees them as outgoing to B');
    assert.equal((await call(outsider, 'GET', '/api/calls')).json.calls.filter(c => Object.values(past).some(([id]) => id === c.id)).length, 0, 'the outsider sees none of them');
    assert.equal((await call(null, 'GET', '/api/calls')).status, 401);

    // Paging: 4 at a time, older pages with ?before=.
    const page1 = await call(b, 'GET', '/api/calls?limit=4');
    assert.equal(page1.json.calls.length, 4); assert.equal(page1.json.hasMore, true);
    const page2 = await call(b, 'GET', `/api/calls?limit=4&before=${page1.json.calls.at(-1).startedAt}`);
    assert.equal(page2.json.calls.length, 4);
    assert.ok(page2.json.calls.every(c => !page1.json.calls.some(p => p.id === c.id)), 'no repeats across pages');
  });

  it('a live call: recorded when it starts, updated when answered and ended, once, and both people\'s phones are told', async () => {
    const a = await newAccount('Live Caller');
    const b = await newAccount('Live Receiver');
    const outsider = await newAccount('Live Outsider');
    // First visit done (nothing to import yet), so from now on only the phones' reports add calls.
    assert.equal((await call(a, 'GET', '/api/calls')).json.calls.length, 0);
    assert.equal((await call(b, 'GET', '/api/calls')).json.calls.length, 0);
    const sb = await openSocket(b);
    try {
      const id = newId();
      const startedAt = Date.now();
      const doc = { callerId: a.uid, callerName: 'Live Caller', receiverId: b.uid, receiverName: 'Live Receiver', type: 'video', callType: 'video', status: 'ringing', createdAt: startedAt, duration: 0 };
      await writeCall(id, doc);
      // Not reported yet: not listed (the server never guesses).
      assert.equal((await call(a, 'GET', '/api/calls')).json.calls.length, 0);

      // The caller's phone reports it: ringing for both.
      const first = await call(a, 'POST', '/api/calls/sync', { ids: [id] });
      assert.equal(first.status, 200, JSON.stringify(first.json));
      assert.equal(first.json.results[id], 'saved');
      assert.ok(await waitFor(() => sb.received.find(m => m.type === 'call_history_changed' && m.callId === id), 5000), 'B\'s phones are told');
      assert.equal((await call(b, 'GET', '/api/calls')).json.calls[0].status, 'ringing');

      // Answered, then ended 2 min 5 s later: duration as the phones measured it.
      await writeCall(id, { ...doc, status: 'answered', answeredAt: startedAt + 4000 });
      assert.equal((await call(b, 'POST', '/api/calls/sync', { ids: [id] })).json.results[id], 'saved');
      const ongoing = (await call(a, 'GET', '/api/calls')).json.calls[0];
      assert.equal(ongoing.status, 'answered'); assert.equal(ongoing.duration, null, 'no length until it ends');
      await writeCall(id, { ...doc, status: 'answered', answeredAt: startedAt + 4000, endedAt: startedAt + 129_000, endedBy: b.uid, duration: 125 });
      // Both phones report the end, and one reports twice: still one row.
      await call(a, 'POST', '/api/calls/sync', { ids: [id] });
      assert.equal((await call(b, 'POST', '/api/calls/sync', { ids: [id, id] })).json.results[id], 'unchanged');
      for (const person of [a, b]) {
        const list = (await call(person, 'GET', '/api/calls')).json.calls;
        assert.equal(list.length, 1, 'one row for one call');
        assert.equal(list[0].status, 'answered'); assert.equal(list[0].duration, 125); assert.equal(list[0].callType, 'video');
      }

      // Nobody else can save it or see it; bad ids are refused.
      assert.equal((await call(outsider, 'POST', '/api/calls/sync', { ids: [id] })).json.results[id], 'not_yours');
      assert.equal((await call(outsider, 'GET', '/api/calls')).json.calls.length, 0);
      assert.equal((await call(a, 'POST', '/api/calls/sync', { ids: ['../x'] })).status, 400);
      assert.equal((await call(a, 'POST', '/api/calls/sync', { ids: ['doesnotexist123'] })).json.results.doesnotexist123, 'not_found');
      assert.equal((await call(null, 'POST', '/api/calls/sync', { ids: [id] })).status, 401);

      // A call whose end was never reported (network dropped): the list reads it again and shows the end.
      const lost = newId();
      const lostDoc = { ...doc, type: 'audio', callType: 'audio', createdAt: Date.now() };
      await writeCall(lost, lostDoc);
      await call(a, 'POST', '/api/calls/sync', { ids: [lost] });
      await writeCall(lost, { ...lostDoc, status: 'declined', reason: 'declined', endedAt: Date.now(), endedBy: b.uid });
      const healed = (await call(a, 'GET', '/api/calls')).json.calls.find(c => c.id === lost);
      assert.equal(healed.status, 'rejected', 'brought up to date without a new report');
    } finally { sb.close(); }
  });

  it('group calls: one row for everyone in it, joined with their own time, declined, no answer; nobody else sees it', async () => {
    const host = await newAccount('Group Host');
    const partner = await newAccount('Group Partner');
    const joiner = await newAccount('Group Joiner');
    const decliner = await newAccount('Group Decliner');
    const ringer = await newAccount('Group Ringer');
    const outsider = await newAccount('Group Outsider');
    const sockets = {};
    for (const [key, account] of Object.entries({ host, partner, joiner, decliner, ringer })) sockets[key] = await openSocket(account);
    const send = (key, data) => sockets[key].ws.send(JSON.stringify(data));
    const seen = (key, test) => waitFor(() => sockets[key].received.find(test), 5000);
    try {
      const roomId = `gc_test_${Date.now().toString(36)}`;
      // A 1-to-1 video call between host and partner becomes a group call; the host invites three people.
      send('host', { type: 'conf_create', roomId, partnerId: partner.uid, video: true });
      assert.ok(await seen('host', m => m.type === 'conf_joined'));
      send('partner', { type: 'conf_join', roomId });
      assert.ok(await seen('partner', m => m.type === 'conf_joined'));
      send('host', { type: 'conf_invite', roomId, userIds: [joiner.uid, decliner.uid, ringer.uid] });
      for (const key of ['joiner', 'decliner', 'ringer']) assert.ok(await seen(key, m => m.type === 'conf_invite' && m.roomId === roomId), `${key} rings`);
      send('decliner', { type: 'conf_decline', roomId });
      send('joiner', { type: 'conf_join', roomId });
      assert.ok(await seen('joiner', m => m.type === 'conf_joined'));
      // While it is on, the person still ringing sees it as ringing.
      const during = (await call(ringer, 'GET', '/api/calls')).json.calls;
      assert.equal(during.length, 1); assert.equal(during[0].status, 'ringing'); assert.ok(during[0].group);
      await new Promise(resolve => setTimeout(resolve, 2100));
      send('joiner', { type: 'conf_leave', roomId });
      assert.ok(await seen('host', m => m.type === 'conf_room' && m.event === 'left'));
      await new Promise(resolve => setTimeout(resolve, 1100));
      send('host', { type: 'conf_end', roomId });
      assert.ok(await seen('partner', m => m.type === 'conf_ended'));
      // Everyone's phones are told to refresh Calls.
      for (const key of ['host', 'partner', 'joiner', 'decliner', 'ringer']) assert.ok(await seen(key, m => m.type === 'call_history_changed'), `${key} told`);

      const rowFor = async account => {
        const list = (await call(account, 'GET', '/api/calls')).json.calls.filter(c => c.group);
        assert.equal(list.length, 1, `one group row for ${account.name || account.uid}`);
        return list[0];
      };
      const forHost = await rowFor(host);
      assert.equal(forHost.direction, 'outgoing'); assert.equal(forHost.status, 'answered'); assert.equal(forHost.callType, 'video');
      assert.ok(forHost.duration >= 3, `host's own time (${forHost.duration})`);
      const outcomes = Object.fromEntries(forHost.group.people.map(p => [p.user.id, p.outcome]));
      assert.deepEqual(outcomes, { [partner.uid]: 'joined', [joiner.uid]: 'joined', [decliner.uid]: 'declined', [ringer.uid]: 'no_answer' });
      assert.equal(forHost.group.people.some(p => p.user.id === host.uid), false, 'not listed as one of the others');

      const forJoiner = await rowFor(joiner);
      assert.equal(forJoiner.direction, 'incoming'); assert.equal(forJoiner.status, 'answered');
      assert.ok(forJoiner.duration >= 2 && forJoiner.duration < forHost.duration, `joiner's own time (${forJoiner.duration} < ${forHost.duration})`);
      assert.equal(forJoiner.partner.id, host.uid, 'who started it');
      assert.equal(forJoiner.group.people.find(p => p.user.id === host.uid).started, true);
      assert.equal((await rowFor(decliner)).status, 'rejected');
      const forRinger = await rowFor(ringer);
      assert.equal(forRinger.status, 'missed'); assert.equal(forRinger.duration, null);
      assert.equal((await rowFor(partner)).status, 'answered');
      assert.equal((await call(outsider, 'GET', '/api/calls')).json.calls.filter(c => c.group).length, 0, 'nobody else sees it');
      // Its id was made by the server, never the room name a phone chose.
      assert.match(forHost.id, /^group_[0-9a-f]{18}$/);
    } finally { for (const socket of Object.values(sockets)) socket.close(); }
  });
});
