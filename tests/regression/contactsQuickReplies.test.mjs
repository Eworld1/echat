// Echat Chat: Share Contact (contact cards in private and group chats) and Quick Replies (server/chatCards.ts,
// server/quickReplies.ts).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, openSocket, waitFor } from '../harness/client.mjs';

const PHOTO = 'https://res.cloudinary.com/demo/image/upload/v1/echat/avatars/contact-card.jpg';
const dmOf = async (viewer, partner) => { const data = (await call(viewer, 'GET', `/api/dm/${partner.uid}`)).json; return Array.isArray(data) ? data : data.messages; };
const findIn = async (viewer, partner, id) => (await dmOf(viewer, partner)).find(m => m._id === id);
const send = (from, to, body) => call(from, 'POST', `/api/dm/${to.uid}`, body);
const befriend = async (a, b) => {
  assert.ok((await call(a, 'POST', '/api/friends/request', { toUserId: b.uid })).status < 300);
  assert.ok((await call(b, 'POST', '/api/friends/accept', { fromUserId: a.uid })).status < 300);
};

describe('share contact', () => {
  it('an Echat contact: name, photo and account; never their phone or email; only people in the chat see it', async () => {
    const a = await newAccount('Contact Sender');
    const b = await newAccount('Contact Receiver');
    const shared = await newAccount('Fatmata Kamara');
    const outsider = await newAccount('Contact Outsider');
    await call(shared, 'PUT', `/api/users/${shared.uid}`, { name: 'Fatmata Kamara', avatar: PHOTO });
    const res = await send(a, b, { contact: { kind: 'echat', userId: shared.uid, name: 'Fake Name', phones: ['+23276000000'] } });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const card = (await findIn(b, a, res.json._id)).contact;
    assert.equal(card.kind, 'echat');
    assert.equal(card.userId, shared.uid);
    assert.equal(card.name, 'Fatmata Kamara', 'the real account name, not what the sender typed');
    assert.equal(card.avatar, PHOTO);
    assert.equal(card.phones, undefined, 'no phone number for Echat accounts');
    const raw = JSON.stringify(await dmOf(b, a));
    assert.ok(!raw.includes(shared.email) && !raw.includes('+23276000000'), 'no email or made-up phone');
    assert.equal((await dmOf(outsider, a)).some(m => m._id === res.json._id), false, 'outsiders never get it');
    assert.equal(res.json.text, '');
    assert.equal((await call(a, 'PATCH', `/api/dm/message/${res.json._id}`, { text: 'x' })).status, 400, 'not editable');
    // Notification / chat list preview.
    const notes = (await call(b, 'GET', '/api/notifications')).json;
    assert.ok((Array.isArray(notes) ? notes : notes.notifications || []).some(n => /Contact: Fatmata Kamara/.test(n.message || '')));
  });

  it('follows the contact\'s photo privacy for each person who sees the card', async () => {
    const a = await newAccount('Privacy Sender');
    const b = await newAccount('Privacy Stranger');
    const shared = await newAccount('Private Photo');
    await call(shared, 'PUT', `/api/users/${shared.uid}`, { name: 'Private Photo', avatar: PHOTO });
    await befriend(shared, a);
    assert.equal((await call(shared, 'PATCH', '/api/security/privacy', { setting: 'photo', value: 'friends' })).status, 200);
    const res = await send(a, b, { contact: { kind: 'echat', userId: shared.uid } });
    assert.equal(res.json.contact.avatar, PHOTO, 'A (a friend) sees the photo');
    assert.equal((await findIn(b, a, res.json._id)).contact.avatar, '', 'B (not a friend) gets the grey icon');
  });

  it('a phone contact: only what was picked, checked; Invite (not on Echat); cards in groups for members only', async () => {
    const owner = await newAccount('Phone Contact Owner');
    const member = await newAccount('Phone Contact Member');
    const outsider = await newAccount('Phone Contact Outsider');
    const group = (await call(owner, 'POST', '/api/chat-groups', { name: 'Contacts group', memberIds: [member.uid] })).json.group;
    const res = await call(owner, 'POST', `/api/chat-groups/${group.id}/messages`, { contact: { kind: 'phone', name: '  Mohamed   Bangura ', phones: ['+232 76 123-456', '+232 76 123-456', '076 999 888'], email: 'mo@example.com' } });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const seen = (await call(member, 'GET', `/api/chat-groups/${group.id}/messages`)).json.messages.find(m => m._id === res.json._id).contact;
    assert.deepEqual(seen, { kind: 'phone', name: 'Mohamed Bangura', phones: ['+232 76 123-456', '076 999 888'], email: 'mo@example.com' });
    assert.equal((await call(outsider, 'GET', `/api/chat-groups/${group.id}/messages`)).status, 404, 'non-members can\'t read it');
    const bad = async (contact, why) => assert.equal((await call(owner, 'POST', `/api/chat-groups/${group.id}/messages`, { contact })).status, 400, why);
    await bad({ kind: 'phone', name: 'No Number', phones: [] }, 'no number');
    await bad({ kind: 'phone', name: 'Bad Number', phones: ['12'] }, 'too short');
    await bad({ kind: 'phone', name: '', phones: ['+23276123456'] }, 'no name');
    await bad({ kind: 'phone', name: 'Too many', phones: ['1111111', '2222222', '3333333', '4444444'] }, 'max 3 numbers');
    await bad({ kind: 'alien', name: 'x' }, 'unknown kind');
    assert.equal((await call(owner, 'POST', `/api/chat-groups/${group.id}/messages`, { text: 'hi', contact: { kind: 'phone', name: 'A', phones: ['+23276123456'] } })).status, 400, 'a contact goes on its own');
    assert.equal((await call(owner, 'POST', `/api/chat-groups/${group.id}/messages`, { contact: { kind: 'echat', userId: 'no-such-user' } })).status, 404);
  });

  it('blocked people can\'t be shared; reply, react, forward (privacy kept) and delete work', async () => {
    const a = await newAccount('Fwd Sender');
    const b = await newAccount('Fwd Receiver');
    const c = await newAccount('Fwd Third');
    const shared = await newAccount('Fwd Shared');
    const blocker = await newAccount('Fwd Blocker');
    assert.equal((await call(blocker, 'POST', `/api/users/${a.uid}/block`, { blocked: true })).status, 200);
    assert.equal((await send(a, b, { contact: { kind: 'echat', userId: blocker.uid } })).status, 403, 'someone who blocked you can\'t be shared by you');
    const card = (await send(a, b, { contact: { kind: 'echat', userId: shared.uid } })).json;
    const reply = await send(b, a, { text: 'Thanks', replyToId: card._id });
    assert.equal(reply.json.replyTo.preview, 'Contact: Fwd Shared');
    assert.equal((await call(b, 'POST', `/api/dm/message/${card._id}/react`, { emoji: '👍' })).status, 200);
    // Forward: B passes it to C by account id; the server fills it in again.
    const fwd = await send(b, c, { contact: { kind: 'echat', userId: shared.uid }, forwarded: true });
    assert.equal(fwd.status, 201);
    assert.equal(fwd.json.forwarded, true);
    assert.equal((await findIn(c, b, fwd.json._id)).contact.userId, shared.uid);
    const phoneCard = (await send(a, b, { contact: { kind: 'phone', name: 'Aminata', phones: ['+23230111222'] } })).json;
    assert.equal((await send(b, c, { contact: { kind: 'phone', name: 'Aminata', phones: ['+23230111222'] }, forwarded: true })).status, 201);
    // Delete for me / for everyone.
    assert.equal((await call(b, 'POST', `/api/dm/message/${phoneCard._id}/delete`, { scope: 'everyone' })).status, 403, 'only the sender');
    assert.equal((await call(a, 'POST', `/api/dm/message/${phoneCard._id}/delete`, { scope: 'everyone' })).status, 200);
    const gone = await findIn(b, a, phoneCard._id);
    assert.equal(gone.deletedForEveryone, true);
    assert.equal(gone.contact, undefined, 'nothing of the contact is left');
    assert.equal((await call(b, 'POST', `/api/dm/message/${card._id}/delete`, { scope: 'me' })).status, 200);
    assert.equal(await findIn(b, a, card._id), undefined);
    assert.ok(await findIn(a, b, card._id), 'A still has it');
  });

  it('the card follows the account: a renamed account shows its new name', async () => {
    const a = await newAccount('Rename Sender');
    const b = await newAccount('Rename Receiver');
    const shared = await newAccount('Old Name');
    const card = (await send(a, b, { contact: { kind: 'echat', userId: shared.uid } })).json;
    await call(shared, 'PUT', `/api/users/${shared.uid}`, { name: 'New Name' });
    assert.equal((await findIn(b, a, card._id)).contact.name, 'New Name');
  });
});

describe('quick replies', () => {
  const put = (person, id, body) => call(person, 'PUT', `/api/me/quick-replies/${id}`, body);
  const list = async person => (await call(person, 'GET', '/api/me/quick-replies')).json.items;

  it('five starters once; add, edit, delete; deleted starters never come back', async () => {
    const person = await newAccount('Quick Starter');
    const first = await list(person);
    assert.deepEqual(first.map(item => item.shortcut).sort(), ['/delivery', '/hello', '/hours', '/price', '/thanks']);
    assert.equal(first.find(item => item.shortcut === '/hello').message, 'Hello! Welcome to Echat. How can I help you today?');
    assert.equal(first.find(item => item.shortcut === '/price').message, 'Hello! Please let me know which product or service you are interested in so I can share the price with you.');
    assert.equal(first.find(item => item.shortcut === '/hours').message, 'We are located in Freetown. Please contact us for our current location and opening hours.');
    assert.equal(first.find(item => item.shortcut === '/thanks').message, 'Thank you for contacting us. We appreciate your support!');
    assert.equal(first.find(item => item.shortcut === '/delivery').message, 'Yes, delivery is available. Please share your location so we can confirm the delivery arrangements.');
    const hello = first.find(item => item.shortcut === '/hello');
    assert.equal((await put(person, hello.id, { shortcut: '/hello', message: 'Hello {{name}}, welcome to Echat. How can I help you today?' })).status, 200, 'edit a starter');
    const created = await put(person, 'qr_test_price_le150', { shortcut: 'Price2', message: 'Hello, the price is Le 150. Delivery is available in Freetown.' });
    assert.equal(created.status, 201);
    assert.equal(created.json.item.shortcut, '/price2', 'slash added, lower case');
    assert.equal((await put(person, 'qr_test_price_le150', { shortcut: '/price2', message: 'Le 175 now' })).status, 200, 'same id = change, not a copy');
    for (const item of first.filter(item => item.shortcut !== '/hello')) assert.equal((await call(person, 'DELETE', `/api/me/quick-replies/${item.id}`)).status, 200);
    assert.equal((await call(person, 'DELETE', `/api/me/quick-replies/${first.find(item => item.shortcut === '/thanks').id}`)).json.removed, false, 'deleting twice is fine');
    const after = await list(person);
    assert.deepEqual(after.map(item => [item.shortcut, item.message]), [['/hello', 'Hello {{name}}, welcome to Echat. How can I help you today?'], ['/price2', 'Le 175 now']]);
    assert.deepEqual((await list(person)).length, 2, 'starters are not made again');
  });

  it('checks: duplicate shortcuts, empty shortcut or message, too long, bad ids', async () => {
    const person = await newAccount('Quick Checks');
    await list(person);
    const dup = await put(person, 'qr_test_dup_one', { shortcut: '/HELLO', message: 'Another hello' });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.code, 'duplicate-shortcut');
    assert.equal((await put(person, 'qr_test_empty1', { shortcut: '/', message: 'x' })).status, 400, 'empty shortcut');
    assert.equal((await put(person, 'qr_test_empty2', { shortcut: '/ok', message: '   ' })).status, 400, 'empty message');
    assert.equal((await put(person, 'qr_test_space', { shortcut: '/two words', message: 'x' })).status, 400, 'no spaces');
    assert.equal((await put(person, 'qr_test_long', { shortcut: '/long', message: 'x'.repeat(1001) })).status, 400, 'too long');
    assert.equal((await put(person, 'not-an-id', { shortcut: '/ok', message: 'x' })).status, 400);
    assert.equal((await call(null, 'GET', '/api/me/quick-replies')).status, 401);
  });

  it('private to each account, and live on the person\'s other devices', async () => {
    const owner = await newAccount('Quick Owner');
    const other = await newAccount('Quick Other');
    await list(owner);
    await put(owner, 'qr_test_secret_1', { shortcut: '/secret', message: 'My private words' });
    assert.ok(!(await list(other)).some(item => item.shortcut === '/secret'), 'another account never sees them');
    // Another account can't change or delete them by id either (it only touches its own list).
    await put(other, 'qr_test_secret_1', { shortcut: '/mine', message: 'Hijack' });
    await call(other, 'DELETE', '/api/me/quick-replies/qr_test_secret_1');
    assert.equal((await list(owner)).find(item => item.id === 'qr_test_secret_1').message, 'My private words');
    const secondDevice = await openSocket(owner);
    try {
      await put(owner, 'qr_test_live_1', { shortcut: '/live', message: 'From the phone' });
      assert.ok(await waitFor(() => secondDevice.received.some(m => m.type === 'quick_replies_changed'), 3000), 'other devices are told');
    } finally { secondDevice.close(); }
  });
});
