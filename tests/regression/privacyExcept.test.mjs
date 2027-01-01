// Echat Chat > Settings > Privacy (Stage 2): Everyone / My contacts / My contacts except… / Nobody, checked by the
// server between real accounts.
// - Profile picture, About, Last seen: a left-out contact gets nothing, another contact sees it, a stranger not.
// - The left-out lists are private: nobody else ever receives them.
// - Only contacts can be left out; a list only goes with My contacts.
// - Groups: who can add me (left-out contact refused, other contact allowed, Nobody, Everyone).
// - Calls: the phone being called asks /api/calls/allowed (Everyone / My contacts / except / Nobody);
//   the live connection refuses a call that pretends to come from someone else.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, openSocket, sleep, tokenFor, waitFor } from '../harness/client.mjs';

const FS_APP = `http://127.0.0.1:8085/v1/projects/demo-echat/databases/${encodeURIComponent(process.env.ECHAT_TEST_APP_DB || '(default)')}/documents`;
const fsValue = v => (typeof v === 'number' ? { integerValue: String(v) } : { stringValue: String(v) });
/** The caller's phone creating calls/{id} in Firestore, as that person (the real Firestore rules decide). */
const createCallDoc = (caller, receiver, id) => fetch(`${FS_APP}/calls?documentId=${id}`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenFor(caller)}` },
  body: JSON.stringify({ fields: Object.fromEntries(Object.entries({ callerId: caller.uid, receiverId: receiver.uid, status: 'ringing', type: 'audio', callType: 'audio', createdAt: Date.now() }).map(([k, v]) => [k, fsValue(v)])) })
});
const rulesCopy = async person => (await fetch(`${FS_APP}/callPrivacy/${person.uid}`, { headers: { authorization: 'Bearer owner' } })).status;

const PHOTO = 'https://res.cloudinary.com/demo/image/upload/v1/echat/avatars/except-test.jpg';
const befriend = async (a, b) => {
  assert.ok((await call(a, 'POST', '/api/friends/request', { toUserId: b.uid })).status < 300);
  assert.ok((await call(b, 'POST', '/api/friends/accept', { fromUserId: a.uid })).status < 300);
};
const privacy = (person, body) => call(person, 'PATCH', '/api/security/privacy', body);
const profileAs = async (viewer, person) => (await call(viewer, 'GET', `/api/users/${person.uid}`)).json.user;

describe('Privacy: My contacts except…, Groups and Calls (server)', () => {
  it('profile picture, About and last seen: left-out contact, other contact, stranger; lists stay private', async () => {
    const owner = await newAccount('Except Owner');
    const left = await newAccount('Except Left Out');
    const kept = await newAccount('Except Kept');
    const stranger = await newAccount('Except Stranger');
    await befriend(owner, left); await befriend(owner, kept);
    assert.equal((await call(owner, 'PUT', `/api/users/${owner.uid}`, { name: 'Except Owner', avatar: PHOTO, bio: 'Hello from Bo' })).status, 200);

    for (const setting of ['photo', 'about', 'lastSeen']) {
      const res = await privacy(owner, { setting, value: 'friends', except: [left.uid, stranger.uid, 'no-such-person'] });
      assert.equal(res.status, 200, JSON.stringify(res.json));
      assert.deepEqual(res.json.privacy.except[setting], [left.uid], `${setting}: only contacts can be left out`);
    }
    const view = (await call(owner, 'GET', '/api/security')).json.privacy;
    assert.equal(view.photo, 'friends'); assert.deepEqual(view.except.photo, [left.uid], 'read back after saving');

    const seenBy = async viewer => profileAs(viewer, owner);
    const asLeft = await seenBy(left); const asKept = await seenBy(kept); const asStranger = await seenBy(stranger);
    assert.equal(asLeft.avatar, '', 'left-out contact: grey icon'); assert.equal(asLeft.bio, '', 'left-out contact: no About');
    assert.equal(asLeft.lastSeen, undefined, 'left-out contact: no last seen');
    assert.equal(asKept.avatar, PHOTO, 'other contact sees the picture'); assert.equal(asKept.bio, 'Hello from Bo');
    assert.ok(asKept.lastSeen > 0, 'other contact sees last seen');
    assert.equal(asStranger.avatar, '', 'stranger: grey icon'); assert.equal(asStranger.bio, '');
    assert.equal((await seenBy(owner)).avatar, PHOTO, 'the owner always sees their own');

    // Nobody else ever gets the left-out lists.
    for (const viewer of [left, kept, stranger]) assert.equal((await seenBy(viewer)).privacySettings?.except, undefined, 'lists are private');
    assert.deepEqual((await seenBy(owner)).privacySettings?.except?.photo, [left.uid], 'the owner gets their own lists');

    // Live connection: presence is not sent to the left-out contact.
    const leftSocket = await openSocket(left);
    const keptSocket = await openSocket(kept);
    const ownerSocket = await openSocket(owner);
    try {
      assert.ok(await waitFor(() => keptSocket.received.some(m => m.type === 'user_status' && m.userId === owner.uid && m.isOnline), 5000), 'other contact sees them come online');
      await sleep(500);
      assert.ok(!leftSocket.received.some(m => m.type === 'user_status' && m.userId === owner.uid), 'left-out contact is not told');
    } finally { leftSocket.close(); keptSocket.close(); ownerSocket.close(); }

    // A list only goes with My contacts; plain My contacts clears it; another choice keeps it for later.
    assert.equal((await privacy(owner, { setting: 'photo', value: 'public', except: [left.uid] })).status, 400);
    assert.equal((await privacy(owner, { setting: 'status', value: 'friends', except: [left.uid] })).status, 400, 'Status has its own screen');
    assert.deepEqual((await privacy(owner, { setting: 'photo', value: 'public' })).json.privacy.except.photo, [left.uid], 'kept while Everyone');
    assert.equal((await seenBy(left)).avatar, PHOTO, 'Everyone: the left-out contact sees it again');
    assert.deepEqual((await privacy(owner, { setting: 'photo', value: 'friends', except: [] })).json.privacy.except.photo, [], 'plain My contacts');
    assert.equal((await seenBy(left)).avatar, PHOTO);
  });

  it('Groups: who can add me to groups', async () => {
    const owner = await newAccount('Group Owner');
    const left = await newAccount('Group Left Out');
    const kept = await newAccount('Group Kept');
    const stranger = await newAccount('Group Stranger');
    await befriend(owner, left); await befriend(owner, kept);
    const add = (adder, name) => call(adder, 'POST', '/api/chat-groups', { name: `${name} ${Date.now()}`, memberIds: [owner.uid] });

    assert.equal((await add(stranger, 'Before')).status, 201, 'default: the old rule (anyone who may message)');
    const res = await privacy(owner, { setting: 'groups', value: 'friends', except: [left.uid] });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.privacy.groups, 'friends');
    const refused = await add(left, 'Left');
    assert.equal(refused.status, 400, 'left-out contact cannot add me');
    assert.equal(refused.json.skipped?.[0]?.id, owner.uid);
    assert.equal((await add(stranger, 'Stranger')).status, 400, 'a stranger cannot');
    assert.equal((await add(kept, 'Kept')).status, 201, 'another contact can');
    await privacy(owner, { setting: 'groups', value: 'only_me' });
    assert.equal((await add(kept, 'Nobody')).status, 400, 'Nobody: not even contacts');
    await privacy(owner, { setting: 'groups', value: 'public' });
    assert.equal((await add(stranger, 'Everyone')).status, 201, 'Everyone: anyone');
  });

  it('Calls: who can call me, asked by the phone being called; no pretending to be someone else', async () => {
    const owner = await newAccount('Call Owner');
    const left = await newAccount('Call Left Out');
    const kept = await newAccount('Call Kept');
    const stranger = await newAccount('Call Stranger');
    await befriend(owner, left); await befriend(owner, kept);
    const allowed = async caller => (await call(owner, 'GET', `/api/calls/allowed/${caller.uid}`)).json.allowed;
    assert.equal(await allowed(stranger), true, 'default: everyone');
    assert.equal((await call(null, 'GET', `/api/calls/allowed/${kept.uid}`)).status, 401, 'signed in only');

    await privacy(owner, { setting: 'calls', value: 'friends', except: [left.uid] });
    assert.equal(await allowed(left), false, 'left-out contact');
    assert.equal(await allowed(kept), true, 'other contact');
    assert.equal(await allowed(stranger), false, 'stranger');
    await privacy(owner, { setting: 'calls', value: 'only_me' });
    assert.equal(await allowed(kept), false, 'Nobody');
    await privacy(owner, { setting: 'calls', value: 'friends', except: [left.uid] });

    // Live connection: the stranger pretends to be the kept contact -> refused; the kept contact rings.
    const ownerSocket = await openSocket(owner);
    const strangerSocket = await openSocket(stranger);
    const keptSocket = await openSocket(kept);
    try {
      strangerSocket.ws.send(JSON.stringify({ type: 'call_initiate', callerId: kept.uid, receiverId: owner.uid, callType: 'audio' }));
      assert.ok(await waitFor(() => strangerSocket.received.find(m => m.type === 'call:rejected' && m.reason === 'not_allowed'), 5000), 'pretending is refused');
      keptSocket.ws.send(JSON.stringify({ type: 'call_initiate', callerId: kept.uid, receiverId: owner.uid, callType: 'audio' }));
      assert.ok(await waitFor(() => ownerSocket.received.find(m => m.type === 'call:initiate' && m.callerId === kept.uid), 5000), 'the real contact rings');
      assert.equal(ownerSocket.received.filter(m => m.type === 'call:initiate').length, 1, 'the pretend call never rang');
      keptSocket.ws.send(JSON.stringify({ type: 'call_end', targetUserId: owner.uid }));
    } finally { ownerSocket.close(); strangerSocket.close(); keptSocket.close(); }
  });

  it('Silence unknown callers: saved, asked by the phone being called, silenced calls kept as Silenced in Calls', async () => {
    const owner = await newAccount('Silence Owner');
    const contact = await newAccount('Silence Contact');
    const unknown = await newAccount('Silence Unknown');
    await befriend(owner, contact);
    const verdict = async caller => (await call(owner, 'GET', `/api/calls/allowed/${caller.uid}`)).json;
    assert.deepEqual(await verdict(unknown), { allowed: true, silence: false }, 'off by default: everyone rings');
    const saved = await privacy(owner, { setting: 'silenceUnknown', value: 'on' });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.equal(saved.json.privacy.silenceUnknown, 'on');
    assert.equal((await call(owner, 'GET', '/api/security')).json.privacy.silenceUnknown, 'on', 'read back');
    assert.deepEqual(await verdict(unknown), { allowed: true, silence: true }, 'unknown caller: silenced');
    assert.deepEqual(await verdict(contact), { allowed: true, silence: false }, 'contact: rings');
    assert.equal((await privacy(owner, { setting: 'silenceUnknown', value: 'maybe' })).status, 400);

    // The unknown person calls (Firestore, as themself); the phones report it; it is kept as silenced.
    const stamp = Date.now().toString(36);
    assert.equal((await createCallDoc(unknown, owner, `s_${stamp}_1`)).status, 200, 'silenced is not refused: the call is allowed');
    assert.equal((await call(unknown, 'POST', '/api/calls/sync', { ids: [`s_${stamp}_1`] })).status, 200);
    assert.equal((await createCallDoc(contact, owner, `s_${stamp}_2`)).status, 200);
    assert.equal((await call(contact, 'POST', '/api/calls/sync', { ids: [`s_${stamp}_2`] })).status, 200);
    const listed = async () => (await call(owner, 'GET', '/api/calls')).json.calls;
    const silencedRow = (await listed()).find(item => item.id === `s_${stamp}_1`);
    assert.equal(silencedRow?.note, 'silenced', 'shown as silenced in my Calls');
    assert.equal((await listed()).find(item => item.id === `s_${stamp}_2`)?.note, undefined, 'the contact call is normal');
    assert.equal((await call(unknown, 'GET', '/api/calls')).json.calls.find(item => item.id === `s_${stamp}_1`)?.note, undefined, 'the caller is not told');
    // Still silenced after it ends, and after I turn the setting off (decided when it rang).
    await fetch(`${FS_APP}/calls/s_${stamp}_1?updateMask.fieldPaths=status&updateMask.fieldPaths=reason&updateMask.fieldPaths=endedAt`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: { status: { stringValue: 'missed' }, reason: { stringValue: 'no_answer' }, endedAt: { integerValue: String(Date.now()) } } }) });
    await call(unknown, 'POST', '/api/calls/sync', { ids: [`s_${stamp}_1`] });
    await privacy(owner, { setting: 'silenceUnknown', value: 'off' });
    const ended = (await listed()).find(item => item.id === `s_${stamp}_1`);
    assert.equal(ended.status, 'missed'); assert.equal(ended.note, 'silenced', 'kept as silenced');
    assert.deepEqual(await verdict(unknown), { allowed: true, silence: false }, 'off again: rings');
  });

  it('Calls in the Firestore rules: the server keeps callPrivacy/{uid}; a refused caller cannot even create the call', async () => {
    const owner = await newAccount('Rules Owner');
    const left = await newAccount('Rules Left Out');
    const kept = await newAccount('Rules Kept');
    const stranger = await newAccount('Rules Stranger');
    await befriend(owner, left); await befriend(owner, kept);
    const stamp = Date.now().toString(36);
    assert.equal((await createCallDoc(stranger, owner, `r_${stamp}_0`)).status, 200, 'default: everyone may call (no copy)');
    assert.equal(await rulesCopy(owner), 404, 'no copy while calls are open to everyone');

    await privacy(owner, { setting: 'calls', value: 'friends', except: [left.uid] });
    assert.ok(await waitFor(async () => (await rulesCopy(owner)) === 200, 10000), 'the server wrote the rules copy');
    assert.equal((await createCallDoc(left, owner, `r_${stamp}_1`)).status, 403, 'left-out contact: refused by the rules');
    assert.equal((await createCallDoc(stranger, owner, `r_${stamp}_2`)).status, 403, 'stranger: refused');
    assert.equal((await createCallDoc(kept, owner, `r_${stamp}_3`)).status, 200, 'other contact: allowed');
    assert.equal((await fetch(`${FS_APP}/callPrivacy/${owner.uid}`, { headers: { authorization: `Bearer ${tokenFor(owner)}` } })).status, 403, 'nobody can read the copy, not even its owner');

    // A new contact can call at once (the copy follows friendships).
    const newFriend = await newAccount('Rules New Friend');
    assert.equal((await createCallDoc(newFriend, owner, `r_${stamp}_4`)).status, 403);
    await befriend(owner, newFriend);
    assert.ok(await waitFor(async () => (await createCallDoc(newFriend, owner, `r_${stamp}_5_${Date.now()}`)).status === 200, 10000), 'new contact allowed after the copy updates');

    await privacy(owner, { setting: 'calls', value: 'public' });
    assert.ok(await waitFor(async () => (await rulesCopy(owner)) === 404, 10000), 'Everyone again: copy removed');
    assert.equal((await createCallDoc(stranger, owner, `r_${stamp}_6`)).status, 200, 'Everyone: stranger allowed again');
  });
});
