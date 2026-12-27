// Echat Chat "You (Message yourself)": my own private chat, built on the normal private chat (sender = receiver = me).
// One chat per person, never readable by anyone else, no alerts, never "unread", forwarded messages say who wrote
// them (looked up by the server), files and links, delete one / clear, and it stays across devices and logins.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, openSocket, sleep, waitFor } from '../harness/client.mjs';

const listOf = json => (Array.isArray(json) ? json : json?.messages || []);
const chatWith = async (who, otherId, device) => listOf((await call(who, 'GET', `/api/dm/${otherId}`, undefined, device ? { device } : undefined)).json);
const conversations = async who => (await call(who, 'GET', '/api/dm/conversations')).json?.conversations || [];
const befriend = async (a, b) => {
  assert.ok((await call(a, 'POST', '/api/friends/request', { toUserId: b.uid })).status < 300);
  assert.ok((await call(b, 'POST', '/api/friends/accept', { fromUserId: a.uid })).status < 300);
};

describe('Message yourself (Echat Chat)', () => {
  it('one private chat per person: texts, links, files, voice; never unread, no alerts, once on my other devices', async () => {
    const me = await newAccount('Self Note Owner');
    const socket = await openSocket(me);
    try {
      const text = await call(me, 'POST', `/api/dm/${me.uid}`, { text: 'Buy rice and oil', clientId: 'self-note-0001' });
      assert.equal(text.status, 201, JSON.stringify(text.json));
      assert.equal(text.json.senderId, me.uid);
      assert.equal(text.json.receiverId, me.uid);
      assert.ok(text.json.readAt, 'saved as already read');
      // The same note sent again (offline queue retry) is not saved twice.
      assert.equal((await call(me, 'POST', `/api/dm/${me.uid}`, { text: 'Buy rice and oil', clientId: 'self-note-0001' })).status, 200);

      const link = await call(me, 'POST', `/api/dm/${me.uid}`, { text: 'Form: https://example.com/form', clientId: 'self-note-0002' });
      assert.equal(link.status, 201);
      const file = await call(me, 'POST', `/api/dm/${me.uid}`, { text: 'Receipt', clientId: 'self-note-0003', attachments: [{ url: 'https://res.cloudinary.com/demo/raw/upload/receipt.pdf', name: 'receipt.pdf', mimeType: 'application/pdf', size: 2048 }] });
      assert.equal(file.status, 201, JSON.stringify(file.json));
      const photo = await call(me, 'POST', `/api/dm/${me.uid}`, { text: '', clientId: 'self-note-0004', attachments: [{ url: 'https://res.cloudinary.com/demo/image/upload/photo.jpg', name: 'photo.jpg', mimeType: 'image/jpeg', size: 4096 }] });
      assert.equal(photo.status, 201, JSON.stringify(photo.json));
      const voice = await call(me, 'POST', `/api/dm/${me.uid}`, { text: 'data:audio/webm;base64,GkXfo0AgQoaBAUL3gQFC8oEEQvOBCEKChHdlYm1Ch4EEQoWBAhhTgGcB', audioDuration: 2, clientId: 'self-note-0005' });
      assert.equal(voice.status, 201, JSON.stringify(voice.json));
      assert.equal(voice.json.mediaType, 'audio');

      // Exactly one chat with myself, marked, nothing unread.
      const mine = (await conversations(me)).filter(row => row.user.id === me.uid);
      assert.equal(mine.length, 1, 'one personal chat');
      assert.equal(mine[0].self, true);
      assert.equal(mine[0].unreadCount, 0);
      const saved = await chatWith(me, me.uid);
      assert.equal(saved.length, 5, 'five things saved, the retry not twice');
      assert.deepEqual(saved.map(m => m.text).slice(0, 2), ['Buy rice and oil', 'Form: https://example.com/form']);
      assert.equal(saved[2].attachments[0].name, 'receipt.pdf');

      // My other device got each one once (live), and no notification or alert.
      await sleep(400);
      const live = socket.received.filter(item => item.type === 'direct_message');
      assert.equal(live.length, 5, `once per note (got ${live.length})`);
      assert.ok(!socket.received.some(item => item.type === 'new_notification'), 'no notification for my own notes');
      const bell = (await call(me, 'GET', '/api/notifications')).json;
      assert.ok(!JSON.stringify(bell || []).includes('Buy rice'), 'nothing in the bell');

      // Another phone / after logging in again: all still there.
      assert.equal((await chatWith(me, me.uid, 'test-other-phone')).length, 5);

      // A live location is for a chat with someone.
      const liveSpot = await call(me, 'POST', `/api/dm/${me.uid}`, { sharedLocation: { lat: 8.48, lng: -13.23, source: 'live', liveMinutes: 15 }, clientId: 'self-note-0006' });
      assert.equal(liveSpot.status, 400);
    } finally { socket.close(); }
  });

  it('nobody else can read, react to, report or delete my notes; my notes never show in their chat with me', async () => {
    const me = await newAccount('Self Private Owner');
    const other = await newAccount('Self Private Other');
    await befriend(me, other);
    const note = (await call(me, 'POST', `/api/dm/${me.uid}`, { text: 'My PIN hint: river', clientId: 'self-private-01' })).json;
    assert.ok(note?._id);
    await call(other, 'POST', `/api/dm/${me.uid}`, { text: 'Hello friend', clientId: 'self-private-02' });

    assert.ok(!(await chatWith(other, me.uid)).some(m => m.text.includes('PIN hint')), 'not in their chat with me');
    assert.equal((await chatWith(other, other.uid)).length, 0, 'their own chat is empty');
    assert.equal((await call(other, 'POST', `/api/dm/message/${note._id}/react`, { emoji: '❤️' })).status, 404);
    assert.equal((await call(other, 'POST', `/api/dm/message/${note._id}/report`, { reason: 'Spam or scam' })).status, 404);
    assert.equal((await call(other, 'POST', `/api/dm/message/${note._id}/delete`, { scope: 'me' })).status, 404);
    assert.equal((await call(other, 'POST', `/api/dm/${other.uid}`, { text: 'not to them', forwarded: true, forwardOf: note._id, clientId: 'self-private-03' })).json?.forwardedFrom, undefined, 'a note they cannot see names nobody');
    assert.ok(!(await conversations(other)).some(row => row.self && row.user.id === me.uid));
    // Still mine, untouched.
    assert.ok((await chatWith(me, me.uid)).some(m => m.text === 'My PIN hint: river' && !m.reactions));
  });

  it('forward into it: marked Forwarded and who wrote it (from the server, never made up); to others it says only Forwarded', async () => {
    const me = await newAccount('Self Fwd Owner');
    const aminata = await newAccount('Self Fwd Aminata');
    const bai = await newAccount('Self Fwd Bai');
    await befriend(me, aminata); await befriend(me, bai);
    const original = (await call(aminata, 'POST', `/api/dm/${me.uid}`, { text: 'Meeting moved to 5 pm', clientId: 'self-fwd-0001' })).json;

    const kept = await call(me, 'POST', `/api/dm/${me.uid}`, { text: original.text, forwarded: true, forwardOf: original._id, clientId: 'self-fwd-0002' });
    assert.equal(kept.status, 201);
    assert.equal(kept.json.forwarded, true);
    assert.deepEqual(kept.json.forwardedFrom, { name: 'Self Fwd Aminata' });
    // My own message forwarded to myself: no "from".
    const mineSent = (await call(me, 'POST', `/api/dm/${aminata.uid}`, { text: 'See you there', clientId: 'self-fwd-0003' })).json;
    assert.equal((await call(me, 'POST', `/api/dm/${me.uid}`, { text: mineSent.text, forwarded: true, forwardOf: mineSent._id, clientId: 'self-fwd-0004' })).json.forwardedFrom, undefined);
    // A message from a chat I'm not in can't be named.
    const elsewhere = (await call(bai, 'POST', `/api/dm/${aminata.uid}`, { text: 'Private between Bai and Aminata', clientId: 'self-fwd-0005' })).json;
    assert.equal((await call(me, 'POST', `/api/dm/${me.uid}`, { text: 'guess', forwarded: true, forwardOf: elsewhere._id, clientId: 'self-fwd-0006' })).json.forwardedFrom, undefined);
    // Forwarding to someone else: only "Forwarded" (the original writer stays private).
    const toBai = await call(me, 'POST', `/api/dm/${bai.uid}`, { text: original.text, forwarded: true, forwardOf: original._id, clientId: 'self-fwd-0007' });
    assert.equal(toBai.json.forwarded, true);
    assert.equal(toBai.json.forwardedFrom, undefined);
    // A group message forwarded into it names its writer too.
    const group = (await call(me, 'POST', '/api/chat-groups', { name: 'Self Fwd Group', memberIds: [aminata.uid] })).json?.group;
    assert.ok(group?.id, 'group made');
    const groupMessage = (await call(aminata, 'POST', `/api/chat-groups/${group.id}/messages`, { text: 'Bring the projector', clientId: 'self-fwd-0008' })).json;
    const fromGroup = await call(me, 'POST', `/api/dm/${me.uid}`, { text: 'Bring the projector', forwarded: true, forwardOf: groupMessage._id, clientId: 'self-fwd-0009' });
    assert.deepEqual(fromGroup.json.forwardedFrom, { name: 'Self Fwd Aminata' });
  });

  it('delete one, clear the chat; my settings timers and view once never touch my notes', async () => {
    const me = await newAccount('Self Clear Owner');
    const a = (await call(me, 'POST', `/api/dm/${me.uid}`, { text: 'Keep this', clientId: 'self-clear-01' })).json;
    const b = (await call(me, 'POST', `/api/dm/${me.uid}`, { text: 'Delete this', clientId: 'self-clear-02' })).json;
    assert.equal((await call(me, 'POST', `/api/dm/message/${b._id}/delete`, { scope: 'me' })).status, 200);
    assert.deepEqual((await chatWith(me, me.uid)).map(m => m._id), [a._id]);
    // Disappearing messages chosen for this chat would delete saved notes: they never apply here.
    const timer = await call(me, 'POST', `/api/dm/${me.uid}/disappearing`, { seconds: 86400 });
    assert.ok(timer.status < 500);
    const after = (await call(me, 'POST', `/api/dm/${me.uid}`, { text: 'Still here tomorrow', clientId: 'self-clear-03' })).json;
    assert.equal(after.expiresAt, undefined, 'no timer on a note');
    assert.equal((await call(me, 'POST', `/api/dm/${me.uid}/clear`)).status, 200);
    assert.equal((await chatWith(me, me.uid)).length, 0, 'cleared');
    assert.ok(await waitFor(async () => !(await conversations(me)).some(row => row.self), 3000), 'an empty chat leaves the list (the app still offers it)');
    const again = await call(me, 'POST', `/api/dm/${me.uid}`, { text: 'New note', clientId: 'self-clear-04' });
    assert.equal(again.status, 201);
    assert.equal((await conversations(me)).filter(row => row.self).length, 1, 'still exactly one');
  });
});
