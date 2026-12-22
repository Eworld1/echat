// Echat Chat > Chats ⋮ > Broadcast lists (server/broadcasts.ts): private lists, one message sent privately to
// each person as a normal 1-to-1 chat, skipped people named, sent / read counts, edit and delete.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount } from '../harness/client.mjs';

const befriend = async (a, b) => {
  assert.ok((await call(a, 'POST', '/api/friends/request', { toUserId: b.uid })).status < 300);
  assert.ok((await call(b, 'POST', '/api/friends/accept', { fromUserId: a.uid })).status < 300);
};
const dmWith = async (who, other) => { const json = (await call(who, 'GET', `/api/dm/${other.uid}`)).json; return Array.isArray(json) ? json : json.messages || []; };
let n = 0;
const cid = () => `bc${Date.now().toString(36)}${(n++).toString(36)}xx`;

describe('Broadcast lists', () => {
  it('create, send privately to each person, skipped people, sent / read, retry once, edit, delete, private to the owner', async () => {
    const me = await newAccount('Bcast Owner');
    const ama = await newAccount('Bcast Ama');
    const bai = await newAccount('Bcast Bai');
    const chernor = await newAccount('Bcast Chernor');
    const stranger = await newAccount('Bcast Stranger');
    for (const friend of [ama, bai, chernor]) await befriend(me, friend);

    // My contacts to pick from; strangers can't be added.
    const start = (await call(me, 'GET', '/api/broadcasts')).json;
    assert.deepEqual(start.lists, []);
    assert.deepEqual(start.contacts.map(p => p.name), ['Bcast Ama', 'Bcast Bai', 'Bcast Chernor']);
    assert.equal((await call(null, 'GET', '/api/broadcasts')).status, 401);
    assert.equal((await call(me, 'POST', '/api/broadcasts', { name: 'Bad', recipients: [ama.uid, stranger.uid] })).status, 400, 'only contacts');
    assert.equal((await call(me, 'POST', '/api/broadcasts', { name: 'Empty', recipients: [] })).status, 400);

    const made = await call(me, 'POST', '/api/broadcasts', { name: 'Family', recipients: [ama.uid, bai.uid, chernor.uid] });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    const list = made.json.list;
    assert.equal(list.name, 'Family');
    assert.equal(list.recipients.length, 3);
    // Nobody else can see, change, send to or delete it.
    assert.equal((await call(ama, 'GET', '/api/broadcasts')).json.lists.length, 0);
    assert.equal((await call(ama, 'PATCH', `/api/broadcasts/${list.id}`, { name: 'Hacked' })).status, 404);
    assert.equal((await call(ama, 'POST', `/api/broadcasts/${list.id}/send`, { text: 'x', clientId: cid() })).status, 404);
    assert.equal((await call(ama, 'DELETE', `/api/broadcasts/${list.id}`)).status, 404);

    // Chernor blocks me: he is skipped and named.
    assert.ok((await call(chernor, 'POST', `/api/users/${me.uid}/block`, { blocked: true })).status < 300);
    const clientId = cid();
    const sent = await call(me, 'POST', `/api/broadcasts/${list.id}/send`, { text: 'Hello family', clientId });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    assert.equal(sent.json.sent, 2);
    assert.equal(sent.json.total, 3);
    assert.deepEqual(sent.json.skipped.map(p => p.name), ['Bcast Chernor']);
    // Each person gets a normal private message from me, and can't see the others.
    for (const friend of [ama, bai]) {
      const got = (await dmWith(friend, me)).filter(m => m.text === 'Hello family');
      assert.equal(got.length, 1, `${friend.name} got it once in our private chat`);
      assert.equal(JSON.stringify(got[0]).includes(bai.uid) && friend === ama, false, 'no other recipients in the message');
    }
    // Retrying the same send never sends twice.
    const again = await call(me, 'POST', `/api/broadcasts/${list.id}/send`, { text: 'Hello family', clientId });
    assert.equal(again.json.sent, 2);
    assert.equal((await dmWith(ama, me)).filter(m => m.text === 'Hello family').length, 1, 'still once');

    // A photo with a caption.
    const photo = { url: 'https://res.cloudinary.com/demo/image/upload/v1/echat/chat/b.jpg', name: 'b.jpg', mimeType: 'image/jpeg', size: 10 };
    assert.equal((await call(me, 'POST', `/api/broadcasts/${list.id}/send`, { text: 'Look', attachments: [photo], clientId: cid() })).json.sent, 2);
    assert.equal((await dmWith(bai, me)).find(m => m.text === 'Look')?.attachments?.[0]?.url, photo.url);

    // Sent / read: Ama opens our chat.
    assert.equal((await call(ama, 'POST', `/api/dm/${me.uid}/read`)).status, 200);
    const history = (await call(me, 'GET', `/api/broadcasts/${list.id}/messages`)).json.items;
    assert.equal(history.length, 2);
    assert.equal(history[0].preview, 'Hello family');
    assert.equal(history[0].sent, 2);
    assert.equal(history[0].read, 1, 'Ama read it');
    assert.equal(history[1].preview, 'Look');
    assert.equal(history[0].people.find(p => p.name === 'Bcast Chernor').sent, false);

    // Edit: rename, take Bai off, refuse strangers.
    const edited = await call(me, 'PATCH', `/api/broadcasts/${list.id}`, { name: 'Family (close)', recipients: [ama.uid, chernor.uid] });
    assert.equal(edited.status, 200, JSON.stringify(edited.json));
    assert.equal(edited.json.list.name, 'Family (close)');
    assert.deepEqual(edited.json.list.recipients.map(p => p.name), ['Bcast Ama', 'Bcast Chernor']);
    assert.equal((await call(me, 'PATCH', `/api/broadcasts/${list.id}`, { recipients: [stranger.uid] })).status, 400);
    assert.equal((await call(me, 'PATCH', `/api/broadcasts/${list.id}`, { name: '   ' })).status, 400);
    await call(me, 'POST', `/api/broadcasts/${list.id}/send`, { text: 'Only close family', clientId: cid() });
    assert.equal((await dmWith(bai, me)).some(m => m.text === 'Only close family'), false, 'Bai is off the list');

    // Delete: the list goes, the messages stay in each private chat.
    assert.equal((await call(me, 'DELETE', `/api/broadcasts/${list.id}`)).status, 200);
    assert.equal((await call(me, 'GET', '/api/broadcasts')).json.lists.length, 0);
    assert.equal((await call(me, 'GET', `/api/broadcasts/${list.id}/messages`)).status, 404);
    assert.ok((await dmWith(ama, me)).some(m => m.text === 'Hello family'), 'sent messages stay');
  });
});
