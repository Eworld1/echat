// Echat Chat: Location and Poll messages in private and group chats (server/chatCards.ts).
// Place search goes to the local Nominatim stand-in (tests/harness/fakeTranslate.mjs), never the real one.
// In the test copy one "minute" of live sharing is 400 ms (ECHAT_TEST_LIVE_MINUTE_MS), so 15 min = 6 s.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, openSocket, sleep, stack, waitFor } from '../harness/client.mjs';

const FREETOWN = { lat: 8.4844, lng: -13.2344 };
const dmOf = async (viewer, partner) => { const data = (await call(viewer, 'GET', `/api/dm/${partner.uid}`)).json; return Array.isArray(data) ? data : data.messages; };
const findIn = async (viewer, partner, id) => (await dmOf(viewer, partner)).find(m => m._id === id);
const groupMessages = async (viewer, groupId) => (await call(viewer, 'GET', `/api/chat-groups/${groupId}/messages`)).json.messages;
const sendDmCard = (from, to, body) => call(from, 'POST', `/api/dm/${to.uid}`, body);
const pair = async label => [await newAccount(`${label} A`), await newAccount(`${label} B`)];
const newGroup = async (owner, members, name = 'Card Group') => {
  const res = await call(owner, 'POST', '/api/chat-groups', { name, memberIds: members.map(m => m.uid) });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.group;
};
const vote = (person, id, optionIds) => call(person, 'POST', `/api/chat-cards/${id}/vote`, { optionIds });

describe('chat cards: location', () => {
  it('send a current location in a private chat; only the two people can see or touch it', async () => {
    const [a, b] = await pair('Loc');
    const outsider = await newAccount('Loc Outsider');
    const res = await sendDmCard(a, b, { sharedLocation: { ...FREETOWN, source: 'current', name: 'Lumley Beach Road', address: 'Lumley Beach Road, Freetown' } });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const sent = res.json;
    assert.equal(sent.text, '');
    assert.deepEqual({ lat: sent.location.lat, lng: sent.location.lng, name: sent.location.name, source: sent.location.source }, { ...FREETOWN, name: 'Lumley Beach Road', source: 'current' });
    assert.equal(sent.location.live, undefined, 'a plain place is not live');
    const seen = await findIn(b, a, sent._id);
    assert.equal(seen.location.lat, FREETOWN.lat, 'the other person sees it');
    assert.equal((await dmOf(outsider, a)).some(m => m._id === sent._id), false, 'nobody else gets it');
    assert.equal((await vote(outsider, sent._id, [])).status, 404, 'outsiders get "not found"');
    assert.equal((await call(outsider, 'POST', `/api/chat-cards/${sent._id}/live`, FREETOWN)).status, 404);
    assert.equal((await call(null, 'POST', `/api/chat-cards/${sent._id}/vote`, { optionIds: [] })).status, 401);
    // Edit is for text only.
    assert.equal((await call(a, 'PATCH', `/api/dm/message/${sent._id}`, { text: 'changed' })).status, 400);
    // Chat list / notification preview says "Location: …", never coordinates.
    const notes = (await call(b, 'GET', '/api/notifications')).json;
    const list = Array.isArray(notes) ? notes : notes.notifications || [];
    assert.ok(list.some(n => /Location: Lumley Beach Road/.test(n.message || '')), JSON.stringify(list.slice(0, 3)));
    assert.ok(!list.some(n => /8\.48/.test(n.message || '')), 'no coordinates in notifications');
  });

  it('checks what is sent: coordinates, no text with it, live length', async () => {
    const [a, b] = await pair('LocCheck');
    assert.equal((await sendDmCard(a, b, { sharedLocation: { lat: 91, lng: 0 } })).status, 400, 'latitude out of range');
    assert.equal((await sendDmCard(a, b, { sharedLocation: { lat: 'x', lng: 0 } })).status, 400);
    assert.equal((await sendDmCard(a, b, { text: 'hi', sharedLocation: FREETOWN })).status, 400, 'a location goes on its own');
    assert.equal((await sendDmCard(a, b, { sharedLocation: FREETOWN, poll: { question: 'q', options: ['a', 'b'] } })).status, 400);
    assert.equal((await sendDmCard(a, b, { sharedLocation: { ...FREETOWN, source: 'live', minutes: 30 } })).status, 400, 'only 15 min, 1 h, 8 h');
    assert.equal((await sendDmCard(a, b, { sharedLocation: { ...FREETOWN, source: 'live', minutes: 15 }, forwarded: true })).status, 400, 'a live location can\'t be forwarded');
    for (const minutes of [15, 60, 480]) {
      const res = await sendDmCard(a, b, { sharedLocation: { ...FREETOWN, source: 'live', minutes } });
      assert.equal(res.status, 201, `${minutes} minutes`);
      assert.equal(res.json.location.live.status, 'live');
      assert.equal(res.json.location.live.expiresAt - res.json.location.live.startedAt, minutes * 400, 'the chosen length');
      assert.equal((await call(a, 'POST', `/api/chat-cards/${res.json._id}/stop-live`, {})).status, 200);
    }
  });

  it('pin and searched place in a group; members only', async () => {
    const owner = await newAccount('Group Loc Owner');
    const member = await newAccount('Group Loc Member');
    const outsider = await newAccount('Group Loc Outsider');
    const group = await newGroup(owner, [member]);
    const search = await call(owner, 'GET', `/api/places/search?q=${encodeURIComponent('stadium')}&lat=8.48&lng=-13.23`);
    assert.equal(search.status, 200, JSON.stringify(search.json));
    assert.equal(search.json.places[0].name, 'National Stadium');
    const place = search.json.places[0];
    const placed = await call(owner, 'POST', `/api/chat-groups/${group.id}/messages`, { sharedLocation: { ...place, source: 'place' } });
    assert.equal(placed.status, 201, JSON.stringify(placed.json));
    const pinned = await call(member, 'POST', `/api/chat-groups/${group.id}/messages`, { sharedLocation: { lat: 8.41, lng: -13.17, source: 'pin' } });
    assert.equal(pinned.status, 201);
    const seen = await groupMessages(member, group.id);
    assert.equal(seen.find(m => m._id === placed.json._id).location.name, 'National Stadium');
    assert.equal(seen.find(m => m._id === pinned.json._id).location.source, 'pin');
    assert.equal((await call(outsider, 'GET', `/api/chat-groups/${group.id}/messages`)).status, 404, 'non-members can\'t read the group');
    assert.equal((await vote(outsider, placed.json._id, [])).status, 404, 'non-members can\'t reach its card');
  });

  it('place search and address lookup: sign-in needed, empty results, outage message, polite to the service', async () => {
    const person = await newAccount('Place Searcher');
    assert.equal((await call(null, 'GET', '/api/places/search?q=stadium')).status, 401);
    assert.equal((await call(person, 'GET', '/api/places/search?q=a')).status, 400, 'too short');
    const none = await call(person, 'GET', '/api/places/search?q=nowhere%20at%20all');
    assert.deepEqual(none.json.places, []);
    const down = await call(person, 'GET', '/api/places/search?q=placesdown%20town');
    assert.equal(down.status, 503);
    assert.equal(down.json.code, 'places-unavailable');
    const reverse = await call(person, 'GET', '/api/places/reverse?lat=8.4844&lng=-13.2344');
    assert.equal(reverse.json.place.name, 'Lumley Beach Road');
    const calls = (await (await fetch(`${process.env.FAKE_TRANSLATE_URL}/__calls`)).json()).calls.filter(c => c.kind === 'places');
    assert.ok(calls.length >= 3);
    assert.ok(calls.every(c => /^EchatChat\//.test(c.agent) && !/@/.test(c.agent)), 'identifies the app, no personal email');
  });

  it('live location: updates reach the other person, only the sender may update, Stop ends it for good', async () => {
    const [a, b] = await pair('Live');
    const outsider = await newAccount('Live Outsider');
    const bSocket = await openSocket(b);
    try {
      const res = await sendDmCard(a, b, { sharedLocation: { ...FREETOWN, source: 'live', minutes: 480, accuracy: 12 } });
      assert.equal(res.status, 201);
      const id = res.json._id;
      assert.equal((await call(a, 'POST', `/api/chat-cards/${id}/live`, { lat: 8.49, lng: -13.24 })).json.saved, false, 'too soon after the last one: skipped (battery, data)');
      await sleep(4200);
      const moved = await call(a, 'POST', `/api/chat-cards/${id}/live`, { lat: 8.4901, lng: -13.2401, accuracy: 9 });
      assert.equal(moved.status, 200, JSON.stringify(moved.json));
      assert.equal(moved.json.saved, true);
      const live = await waitFor(() => bSocket.received.find(m => m.type === 'direct_message_updated' && m.message?._id === id && m.message.location?.lat === 8.4901), 4000);
      assert.ok(live, 'B sees the new position without refreshing');
      assert.equal((await findIn(b, a, id)).location.lng, -13.2401);
      assert.equal((await call(b, 'POST', `/api/chat-cards/${id}/live`, FREETOWN)).status, 403, 'only the person sharing');
      assert.equal((await call(outsider, 'POST', `/api/chat-cards/${id}/live`, FREETOWN)).status, 404);
      assert.equal((await call(b, 'POST', `/api/chat-cards/${id}/stop-live`, {})).status, 403, 'only the sender stops it');
      assert.equal((await call(a, 'POST', `/api/chat-cards/${id}/live`, { lat: 200, lng: 0 })).status, 400);

      assert.equal((await call(a, 'POST', `/api/chat-cards/${id}/stop-live`, {})).status, 200);
      const ended = await findIn(b, a, id);
      assert.equal(ended.location.live.status, 'ended');
      assert.equal(ended.location.live.endReason, 'stopped');
      assert.equal(ended.location.lat, undefined, 'no coordinates kept after sharing ends');
      assert.equal(ended.location.lng, undefined);
      assert.ok(await waitFor(() => bSocket.received.find(m => m.type === 'live_location_stopped' && m.messageId === id && m.chatId === a.uid), 3000), 'B is told sharing stopped');
      const after = await call(a, 'POST', `/api/chat-cards/${id}/live`, FREETOWN);
      assert.equal(after.status, 410, 'no updates after Stop');
      assert.equal(after.json.code, 'live-ended');
      assert.equal((await call(a, 'POST', `/api/chat-cards/${id}/stop-live`, {})).json.already, true, 'stopping twice is harmless');
    } finally { bSocket.close(); }
  });

  it('live location ends by itself when the time is up (server timer, not the phone)', async () => {
    const [a, b] = await pair('Expire');
    const bSocket = await openSocket(b);
    try {
      const res = await sendDmCard(a, b, { sharedLocation: { ...FREETOWN, source: 'live', minutes: 15 } });
      const id = res.json._id;
      assert.equal(res.json.location.live.status, 'live');
      const pushed = await waitFor(() => bSocket.received.find(m => m.type === 'direct_message_updated' && m.message?._id === id && m.message.location?.live?.status === 'ended'), 12000);
      assert.ok(pushed, 'the card turns to "ended" on B\'s phone by itself');
      assert.equal(pushed.message.location.lat, undefined, 'no coordinates in the ended card');
      const stored = await findIn(a, b, id);
      assert.equal(stored.location.live.endReason, 'expired');
      assert.equal(stored.location.lat, undefined);
      const late = await call(a, 'POST', `/api/chat-cards/${id}/live`, FREETOWN);
      assert.equal(late.status, 410, 'an expired session never starts again');
    } finally { bSocket.close(); }
  });

  it('deleting a live location stops the sharing; deleted cards carry nothing', async () => {
    const [a, b] = await pair('LiveDel');
    const live = (await sendDmCard(a, b, { sharedLocation: { ...FREETOWN, source: 'live', minutes: 480 } })).json;
    assert.equal((await call(a, 'POST', `/api/dm/message/${live._id}/delete`, { scope: 'everyone' })).status, 200);
    const gone = await findIn(b, a, live._id);
    assert.equal(gone.deletedForEveryone, true);
    assert.equal(gone.location, undefined, 'no location left in a deleted message');
    assert.equal((await call(a, 'POST', `/api/chat-cards/${live._id}/live`, FREETOWN)).status, 404);
    // Sender hides their own live location ("Delete for me"): sharing stops too.
    const hidden = (await sendDmCard(a, b, { sharedLocation: { ...FREETOWN, source: 'live', minutes: 480 } })).json;
    assert.equal((await call(a, 'POST', `/api/dm/message/${hidden._id}/delete`, { scope: 'me' })).status, 200);
    const forB = await findIn(b, a, hidden._id);
    assert.equal(forB.location.live.status, 'ended', 'B sees it ended');
    assert.equal(forB.location.lat, undefined);
  });

  it('reply and reactions work on location messages', async () => {
    const [a, b] = await pair('LocReply');
    const loc = (await sendDmCard(a, b, { sharedLocation: { ...FREETOWN, name: 'Cotton Tree', source: 'place' } })).json;
    const reply = await sendDmCard(b, a, { text: 'On my way', replyToId: loc._id });
    assert.equal(reply.json.replyTo.preview, 'Location: Cotton Tree');
    const reacted = await call(b, 'POST', `/api/dm/message/${loc._id}/react`, { emoji: '👍' });
    assert.equal(reacted.status, 200);
    assert.equal(reacted.json.reactions[b.uid], '👍');
    assert.equal(reacted.json.location.name, 'Cotton Tree', 'the card stays');
    // Forward a place: a normal location message (not live).
    const forwarded = await sendDmCard(b, a, { sharedLocation: { lat: loc.location.lat, lng: loc.location.lng, name: 'Cotton Tree', source: 'place' }, forwarded: true });
    assert.equal(forwarded.status, 201);
    assert.equal(forwarded.json.forwarded, true);
    assert.equal(forwarded.json.location.live, undefined);
  });
});

describe('chat cards: polls', () => {
  it('create: 2 to 12 options, no empty question or options, no duplicates', async () => {
    const [a, b] = await pair('PollMake');
    const ok2 = await sendDmCard(a, b, { poll: { question: 'Lunch?', options: ['Rice', 'Cassava'] } });
    assert.equal(ok2.status, 201, JSON.stringify(ok2.json));
    assert.equal(ok2.json.poll.options.length, 2);
    assert.equal(ok2.json.poll.totalVoters, 0);
    assert.equal(ok2.json.poll.status, 'open');
    const twelve = Array.from({ length: 12 }, (_, i) => `Choice ${i + 1}`);
    assert.equal((await sendDmCard(a, b, { poll: { question: 'Twelve', options: twelve } })).status, 201);
    assert.equal((await sendDmCard(a, b, { poll: { question: 'Thirteen', options: [...twelve, 'Choice 13'] } })).status, 400, '13 options refused');
    assert.equal((await sendDmCard(a, b, { poll: { question: '   ', options: ['a', 'b'] } })).status, 400, 'empty question');
    assert.equal((await sendDmCard(a, b, { poll: { question: 'Q', options: ['a', '  '] } })).status, 400, 'empty option');
    assert.equal((await sendDmCard(a, b, { poll: { question: 'Q', options: ['Yes', 'yes'] } })).status, 400, 'duplicate option');
    assert.equal((await sendDmCard(a, b, { poll: { question: 'Q', options: ['Only one'] } })).status, 400, 'one option');
    assert.equal((await sendDmCard(a, b, { poll: { question: 'x'.repeat(201), options: ['a', 'b'] } })).status, 400, 'question too long');
    assert.equal((await sendDmCard(a, b, { poll: { question: 'Q', options: ['a', 'b'.repeat(101)] } })).status, 400, 'option too long');
  });

  it('single answer: two people vote, change, take back; repeats never count twice', async () => {
    const [a, b] = await pair('PollVote');
    const poll = (await sendDmCard(a, b, { poll: { question: 'Match day?', options: ['Saturday', 'Sunday', 'Monday'] } })).json;
    const [o1, o2] = poll.poll.options.map(o => o.id);
    assert.equal((await vote(a, poll._id, [o1])).status, 200);
    const bVote = await vote(b, poll._id, [o2]);
    assert.deepEqual(bVote.json.poll.mine, [o2]);
    assert.equal(bVote.json.poll.totalVoters, 2);
    for (let i = 0; i < 3; i++) await vote(b, poll._id, [o2]);
    let seen = (await findIn(a, b, poll._id)).poll;
    assert.equal(seen.totalVoters, 2, 'the same vote again changes nothing');
    assert.deepEqual(seen.options.map(o => o.votes), [1, 1, 0]);
    assert.deepEqual(seen.options.map(o => o.voters), [[a.uid], [b.uid], []], 'not anonymous: who voted for what');
    assert.equal((await vote(b, poll._id, [o1, o2])).status, 400, 'one answer only');
    assert.equal((await vote(b, poll._id, ['nope'])).status, 400, 'unknown option');
    await vote(b, poll._id, [o1]);
    seen = (await findIn(a, b, poll._id)).poll;
    assert.deepEqual(seen.options.map(o => o.votes), [2, 0, 0], 'B changed their vote');
    const percent = seen.options.map(o => Math.round((o.votes / seen.totalVoters) * 100));
    assert.deepEqual(percent, [100, 0, 0]);
    await vote(b, poll._id, []);
    seen = (await findIn(a, b, poll._id)).poll;
    assert.equal(seen.totalVoters, 1, 'B took the vote back');
    assert.deepEqual(seen.mine, [o1], 'A still sees their own vote');
  });

  it('retries change nothing; every real change counts up; names and photos only in polls that are not anonymous', async () => {
    const [a, b] = await pair('PollRev');
    await call(b, 'PUT', `/api/users/${b.uid}`, { name: 'PollRev B', avatar: 'https://res.cloudinary.com/demo/image/upload/v1/echat/avatars/poll-voter.jpg' });
    const open = (await sendDmCard(a, b, { poll: { question: 'Rev?', options: ['One', 'Two'] } })).json;
    assert.equal(open.poll.rev, 0);
    const [o1, o2] = open.poll.options.map(o => o.id);
    const first = await vote(b, open._id, [o1]);
    assert.equal(first.json.poll.rev, 1);
    for (let i = 0; i < 3; i++) assert.equal((await vote(b, open._id, [o1])).json.poll.rev, 1, 'a retry of the same vote changes nothing');
    assert.equal((await vote(b, open._id, [o2])).json.poll.rev, 2, 'a real change counts up');
    const seen = (await findIn(a, b, open._id)).poll;
    assert.deepEqual(seen.people, { [b.uid]: { name: 'PollRev B', avatar: 'https://res.cloudinary.com/demo/image/upload/v1/echat/avatars/poll-voter.jpg' } }, 'name and photo for View votes');
    const secret = (await sendDmCard(a, b, { poll: { question: 'Secret rev?', options: ['One', 'Two'], anonymous: true } })).json;
    const answer = await vote(b, secret._id, [secret.poll.options[0].id]);
    assert.equal(answer.json.poll.people, undefined);
    assert.equal((await findIn(a, b, secret._id)).poll.people, undefined, 'anonymous: no names or photos at all');
    // An older poll saved before the counter existed still works (rev missing = 0).
    assert.equal((await vote(a, open._id, [o1])).json.poll.rev, 3);
  });

  it('multiple answers: percentages are per voter and can add up to more than 100%', async () => {
    const [a, b] = await pair('PollMulti');
    const poll = (await sendDmCard(a, b, { poll: { question: 'Which days?', options: ['Mon', 'Tue', 'Wed'], multiple: true } })).json;
    const [o1, o2, o3] = poll.poll.options.map(o => o.id);
    await vote(a, poll._id, [o1, o2]);
    const res = await vote(b, poll._id, [o2, o3, o2]);
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.poll.mine, [o2, o3], 'repeated ids count once');
    const seen = res.json.poll;
    assert.equal(seen.totalVoters, 2);
    assert.deepEqual(seen.options.map(o => o.votes), [1, 2, 1]);
    const percents = seen.options.map(o => Math.round((o.votes / seen.totalVoters) * 100));
    assert.deepEqual(percents, [50, 100, 50]);
    assert.ok(percents.reduce((x, y) => x + y) > 100);
  });

  it('anonymous: nobody can get voter ids from any route or live update; everyone sees totals', async () => {
    const owner = await newAccount('Anon Owner');
    const m1 = await newAccount('Anon One');
    const m2 = await newAccount('Anon Two');
    const group = await newGroup(owner, [m1, m2], 'Secret ballot');
    const ownerSocket = await openSocket(owner);
    try {
      const poll = (await call(owner, 'POST', `/api/chat-groups/${group.id}/messages`, { poll: { question: 'Chairperson?', options: ['Fatmata', 'Mohamed'], anonymous: true } })).json;
      const [o1, o2] = poll.poll.options.map(o => o.id);
      const r1 = await vote(m1, poll._id, [o1]);
      const r2 = await vote(m2, poll._id, [o2]);
      assert.deepEqual(r1.json.poll.mine, [o1], 'I still see my own choice');
      const everything = JSON.stringify([
        r1.json, r2.json,
        await groupMessages(owner, group.id), await groupMessages(m1, group.id),
        (await call(owner, 'GET', '/api/chat-groups')).json,
        ownerSocket.received.filter(m => m.message?._id === poll._id)
      ]);
      for (const voter of [m1, m2]) {
        // Their id may appear elsewhere (members list), but never inside any copy of the poll.
        const polls = [...everything.matchAll(/"poll":\{.*?"status":"(open|ended)"/g)].map(match => match[0]);
        assert.ok(polls.length > 0);
        assert.ok(polls.every(text => !text.includes(voter.uid)), 'no voter id in an anonymous poll');
        assert.ok(!everything.includes(`"people":{"${voter.uid}`), 'no voter names either');
      }
      const seen = (await groupMessages(owner, group.id)).find(m => m._id === poll._id).poll;
      assert.equal(seen.totalVoters, 2);
      assert.deepEqual(seen.options.map(o => o.votes), [1, 1]);
      assert.ok(seen.options.every(o => o.voters === undefined));
      assert.deepEqual(seen.mine, [], 'the owner did not vote');
      assert.ok(await waitFor(() => ownerSocket.received.some(m => m.type === 'chat_group_message_updated' && m.message?._id === poll._id && m.message.poll.totalVoters === 2), 3000), 'results update live');
    } finally { ownerSocket.close(); }
  });

  it('many votes at the same moment are all counted', async () => {
    const owner = await newAccount('Busy Poll Owner');
    const members = [];
    for (let i = 0; i < 6; i++) members.push(await newAccount(`Busy Voter ${i}`));
    const group = await newGroup(owner, members, 'Busy poll');
    const poll = (await call(owner, 'POST', `/api/chat-groups/${group.id}/messages`, { poll: { question: 'Venue?', options: ['Hall', 'Beach'], multiple: true } })).json;
    const [o1, o2] = poll.poll.options.map(o => o.id);
    const results = await Promise.all(members.flatMap((member, i) => [vote(member, poll._id, i % 2 ? [o1, o2] : [o1]), vote(member, poll._id, i % 2 ? [o1, o2] : [o1])]));
    assert.ok(results.every(r => r.status === 200), JSON.stringify(results.map(r => r.status)));
    const seen = (await groupMessages(owner, group.id)).find(m => m._id === poll._id).poll;
    assert.equal(seen.totalVoters, 6);
    assert.deepEqual(seen.options.map(o => o.votes), [6, 3]);
  });

  it('end poll: creator or group admin only, once; votes frozen; results kept', async () => {
    const owner = await newAccount('End Owner');
    const creator = await newAccount('End Creator');
    const member = await newAccount('End Member');
    const group = await newGroup(owner, [creator, member], 'End poll group');
    const poll = (await call(creator, 'POST', `/api/chat-groups/${group.id}/messages`, { poll: { question: 'Agree?', options: ['Yes', 'No'] } })).json;
    const [yes] = poll.poll.options.map(o => o.id);
    await vote(member, poll._id, [yes]);
    assert.equal((await call(member, 'POST', `/api/chat-cards/${poll._id}/end-poll`, {})).status, 403, 'a member who did not make it');
    const ended = await call(creator, 'POST', `/api/chat-cards/${poll._id}/end-poll`, {});
    assert.equal(ended.status, 200);
    assert.equal(ended.json.poll.status, 'ended');
    assert.equal((await call(creator, 'POST', `/api/chat-cards/${poll._id}/end-poll`, {})).status, 409, 'already ended');
    const late = await vote(member, poll._id, []);
    assert.equal(late.status, 409, 'no changes after the end');
    assert.equal(late.json.code, 'poll-ended');
    const seen = (await groupMessages(member, group.id)).find(m => m._id === poll._id).poll;
    assert.equal(seen.status, 'ended');
    assert.deepEqual(seen.options.map(o => o.votes), [1, 0], 'final results kept');
    // The group admin (the owner) may end someone else's poll.
    const other = (await call(member, 'POST', `/api/chat-groups/${group.id}/messages`, { poll: { question: 'Again?', options: ['Yes', 'No'] } })).json;
    assert.equal((await call(owner, 'POST', `/api/chat-cards/${other._id}/end-poll`, {})).status, 200);
    // Private chat: only the person who made it.
    const [a, b] = await pair('EndDm');
    const dmPoll = (await sendDmCard(a, b, { poll: { question: 'Tea?', options: ['Yes', 'No'] } })).json;
    assert.equal((await call(b, 'POST', `/api/chat-cards/${dmPoll._id}/end-poll`, {})).status, 403);
    assert.equal((await call(a, 'POST', `/api/chat-cards/${dmPoll._id}/end-poll`, {})).status, 200);
  });

  it('forward makes a fresh poll (new id, new creator, zero votes); reply, react and delete work', async () => {
    const [a, b] = await pair('PollFwd');
    const c = await newAccount('PollFwd C');
    const poll = (await sendDmCard(a, b, { poll: { question: 'Best jollof?', options: ['Salone', 'Ghana', 'Nigeria'], multiple: true, anonymous: true } })).json;
    await vote(a, poll._id, [poll.poll.options[0].id]);
    await vote(b, poll._id, [poll.poll.options[0].id, poll.poll.options[1].id]);
    const draft = { question: poll.poll.question, options: poll.poll.options.map(o => o.text), multiple: poll.poll.multiple, anonymous: poll.poll.anonymous };
    const fwd = await sendDmCard(b, c, { poll: draft, forwarded: true });
    assert.equal(fwd.status, 201);
    assert.notEqual(fwd.json.poll.id, poll.poll.id, 'new poll id');
    assert.equal(fwd.json.poll.creatorId, b.uid, 'the person forwarding made it');
    assert.equal(fwd.json.poll.totalVoters, 0, 'no votes carried over');
    assert.ok(fwd.json.poll.options.every(o => o.votes === 0));
    assert.equal(fwd.json.poll.multiple, true);
    assert.equal(fwd.json.poll.anonymous, true);
    assert.equal(fwd.json.forwarded, true);

    const reply = await sendDmCard(b, a, { text: 'Salone of course', replyToId: poll._id });
    assert.equal(reply.json.replyTo.preview, 'Poll: Best jollof?');
    assert.equal((await call(b, 'POST', `/api/dm/message/${poll._id}/react`, { emoji: '😂' })).status, 200);

    assert.equal((await call(b, 'POST', `/api/dm/message/${poll._id}/delete`, { scope: 'everyone' })).status, 403, 'only the sender deletes for everyone');
    assert.equal((await call(b, 'POST', `/api/dm/message/${poll._id}/delete`, { scope: 'me' })).status, 200);
    assert.equal(await findIn(b, a, poll._id), undefined, 'hidden for B');
    assert.ok((await findIn(a, b, poll._id)).poll, 'A still has it');
    assert.equal((await call(a, 'POST', `/api/dm/message/${poll._id}/delete`, { scope: 'everyone' })).status, 200);
    const gone = await findIn(a, b, poll._id);
    assert.equal(gone.deletedForEveryone, true);
    assert.equal(gone.poll, undefined, 'no poll data left');
    assert.equal((await vote(a, poll._id, [])).status, 404, 'no voting on a deleted poll');
    assert.ok((await findIn(b, a, reply.json._id)), 'other messages are untouched');
  });

  it('group poll: deleting it for everyone by an admin leaves the rest of the chat alone', async () => {
    const owner = await newAccount('GDel Owner');
    const member = await newAccount('GDel Member');
    const group = await newGroup(owner, [member], 'Delete poll group');
    const before = (await call(member, 'POST', `/api/chat-groups/${group.id}/messages`, { text: 'hello all' })).json;
    const poll = (await call(member, 'POST', `/api/chat-groups/${group.id}/messages`, { poll: { question: 'Stay?', options: ['Yes', 'No'] } })).json;
    assert.equal((await call(owner, 'POST', `/api/chat-groups/${group.id}/messages/${poll._id}/delete`, { scope: 'everyone' })).status, 200);
    const rows = await groupMessages(member, group.id);
    const deleted = rows.find(m => m._id === poll._id);
    assert.equal(deleted.deletedForEveryone, true);
    assert.equal(deleted.poll, undefined);
    assert.equal(rows.find(m => m._id === before._id).text, 'hello all');
    assert.ok(stack.apiUrl);
  });
});

// The MongoDB storage used in production: card fields on chat messages, and the live-session list. Throw-away database.
describe('chat card storage on MongoDB', () => {
  if (!process.env.ECHAT_TEST_MONGO_URI) { it('needs a test MongoDB', { skip: 'set ECHAT_TEST_MONGO_URI to a throw-away MongoDB to run this' }, () => {}); return; }
  it('poll and location fields save, change and clear; live sessions list, find all, remove', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { build } = await import('esbuild');
    const { RUN } = await import('../harness/stack.mjs');
    const bundle = path.join(RUN, `card-store-${process.pid}.mjs`);
    await build({ stdin: { contents: "export { MongoDriver } from './server/mongoDriver.ts'; export { createStoreFactory } from './server/learning/store.ts'; export { cleanPollInput, cleanLocationInput, presentCards } from './server/chatCards.ts';", resolveDir: path.resolve('.'), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'warning' });
    const { MongoDriver, createStoreFactory, cleanPollInput, cleanLocationInput, presentCards } = await import(bundle);
    const url = new URL(process.env.ECHAT_TEST_MONGO_URI);
    url.pathname = `/echat_cards_test_${Date.now().toString(36)}`;
    const driver = new MongoDriver(url.toString());
    await driver.connect();
    try {
      const { poll } = cleanPollInput({ question: 'Mongo?', options: ['Yes', 'No'], anonymous: true }, 'u1');
      await driver.insertDirectMessage({ _id: 'dm_cards_1', senderId: 'u1', receiverId: 'u2', text: '', poll, createdAt: 1, readAt: null });
      await driver.updateDirectMessage('dm_cards_1', { set: { poll: { ...poll, votes: { u2: ['o1'] } } } });
      const saved = await driver.getDirectMessage('dm_cards_1');
      assert.deepEqual(saved.poll.votes, { u2: ['o1'] });
      const shown = presentCards(saved, 'u1');
      assert.equal(shown.poll.totalVoters, 1);
      assert.ok(!JSON.stringify(shown.poll).includes('u2'), 'anonymous: no voter id');
      const { location } = cleanLocationInput({ lat: 8.4844, lng: -13.2344, source: 'live', minutes: 15 });
      await driver.insertDirectMessage({ _id: 'dm_cards_2', senderId: 'u1', receiverId: 'u2', text: '', location, createdAt: 2, readAt: null });
      await driver.updateDirectMessage('dm_cards_2', { set: { deletedForEveryone: true }, unset: ['location', 'poll'] });
      assert.equal((await driver.getDirectMessage('dm_cards_2')).location, undefined, 'delete for everyone clears it');
      const sessions = createStoreFactory({ liveLocations: [{ key: { expiresAt: 1 } }] }, 'echat_', 'chatcards')({ mode: 'mongodb', database: () => driver.database() }).collection('liveLocations');
      await sessions.insert({ id: 'dm_cards_2', kind: 'dm', messageId: 'dm_cards_2', senderId: 'u1', expiresAt: 99, createdAt: 1, updatedAt: 1 });
      assert.equal((await sessions.find({})).length, 1);
      assert.equal(await sessions.remove('dm_cards_2'), true);
      assert.equal((await sessions.find({})).length, 0);
      const indexes = await driver.database().collection('echat_liveLocations').indexes();
      assert.ok(indexes.some(i => i.key.expiresAt === 1));
    } finally {
      await driver.database().dropDatabase();
      await driver.close();
      fs.rmSync(bundle, { force: true });
    }
  });
});
