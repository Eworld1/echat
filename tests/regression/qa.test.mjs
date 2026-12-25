// Stage 8 QA (server side): Marketplace listing + offer chat, chat photos stored and downloaded back
// exactly, and notifications for new messages (muted chats stay quiet).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, stack, tokenFor } from '../harness/client.mjs';

// A real 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe('QA: marketplace, chat media, notifications', () => {
  it('Marketplace: a listing is published, found and contacted', async t => {
    const seller = await newAccount('QA Seller');
    const buyer = await newAccount('QA Buyer');
    const made = await call(seller, 'POST', '/api/market/listings', { title: 'QA phone charger', price: 50000, category: 'Electronics', location: 'Freetown', description: 'Works well', photos: ['https://res.cloudinary.com/demo/image/upload/v1/echat/market/qa.jpg'] });
    if (made.status === 503) { t.skip('this test stack has no Firestore admin'); return; }
    assert.equal(made.status, 201, JSON.stringify(made.json));
    assert.equal(made.json.sellerId, seller.uid);
    assert.equal((await call(buyer, 'POST', '/api/market/listings', { title: 'x', price: 1, location: 'Bo', photos: [] })).status, 400, 'checked by the server');
    const contact = await call(buyer, 'POST', `/api/market/listings/${made.json.id}/contact`, {});
    assert.ok(contact.status < 300, JSON.stringify(contact.json));
    const chats = (await call(seller, 'GET', '/api/dm/conversations')).json.conversations;
    assert.ok(chats.some(row => row.user.id === buyer.uid), 'the buyer\'s message reaches the seller\'s chats');
  });

  it('Marketplace list comes from the server\'s one copy: new / hidden / sold / deleted at once, guests too', async t => {
    const seller = await newAccount('Feed Seller');
    const buyer = await newAccount('Feed Buyer');
    const feed = async who => {
      for (let i = 0; i < 30; i++) {
        const res = who ? await call(who, 'GET', '/api/market/feed') : await fetch(`${stack.apiUrl}/api/market/feed`).then(async r => ({ status: r.status, json: await r.json() }));
        if (res.status === 200) return res.json.listings;
        await new Promise(resolve => setTimeout(resolve, 500)); // server copy still loading
      }
      throw new Error('feed never ready');
    };
    const made = await call(seller, 'POST', '/api/market/listings', { title: `Feed lamp ${Date.now()}`, price: 1000, category: 'Home & Garden', location: 'Bo', photos: ['https://res.cloudinary.com/demo/image/upload/v1/echat/market/lamp.jpg'] });
    if (made.status === 503) { t.skip('this test stack has no Firestore admin'); return; }
    const id = made.json.id;
    const has = (list, status) => list.some(item => item.id === id && (!status || item.status === status));
    assert.ok(has(await feed(buyer), 'active'), 'a new listing is in the list straight away');
    assert.ok(has(await feed(null)), 'guests (not signed in) get the list too');
    const first = (await feed(buyer))[0];
    assert.equal(first.id, id, 'newest first');

    assert.equal((await call(seller, 'PATCH', `/api/market/listings/${id}`, { status: 'hidden' })).status, 200);
    assert.ok(!has(await feed(buyer)), 'a hidden listing is not sent to other people');
    assert.ok(!has(await feed(null)), 'nor to guests');
    assert.ok(has(await feed(seller), 'hidden'), 'the seller still sees it (My listings)');

    assert.equal((await call(seller, 'PATCH', `/api/market/listings/${id}`, { status: 'sold' })).status, 200);
    assert.ok(has(await feed(buyer), 'sold'), 'sold: still there, marked sold (saved items, links)');

    assert.equal((await call(seller, 'DELETE', `/api/market/listings/${id}`)).status, 200);
    assert.ok(!has(await feed(seller)), 'deleted: gone at once');
  });

  it('chat photo: uploaded, sent, and downloaded back byte for byte by the other person', async () => {
    const a = await newAccount('QA Photo A');
    const b = await newAccount('QA Photo B');
    const up = await fetch(`${stack.apiUrl}/api/upload-relay?folder=echat/chat`, { method: 'POST', headers: { 'content-type': 'image/png', 'x-user-id': a.uid, 'x-firebase-id-token': tokenFor(a), origin: stack.webUrl }, body: PNG });
    const uploaded = await up.json();
    assert.equal(up.status, 201, JSON.stringify(uploaded));
    // Production answers https://…/uploads/…; the local test server is plain http, so send the /uploads/ path.
    const url = new URL(uploaded.url).pathname;
    assert.match(url, /^\/uploads\/[a-f0-9-]+\.png$/, 'kept on the server when Cloudinary can\'t be used');
    const sent = await call(a, 'POST', `/api/dm/${b.uid}`, { text: '', attachments: [{ url, name: 'qa.png', mimeType: 'image/png', size: PNG.length }] });
    assert.equal(sent.status, 201, JSON.stringify(sent.json));
    const got = (await call(b, 'GET', `/api/dm/${a.uid}?limit=50`)).json.messages.find(m => m._id === sent.json._id);
    assert.ok(got?.attachments?.[0]?.url, 'B gets the attachment');
    const full = got.attachments[0].url.startsWith('http') ? got.attachments[0].url : `${stack.apiUrl}${got.attachments[0].url}`;
    const file = Buffer.from(await (await fetch(full)).arrayBuffer());
    assert.ok(file.equals(PNG), 'the exact same photo comes back');
  });

  it('notifications: a new message counts as unread for the receiver; a muted chat stays quiet', async () => {
    const a = await newAccount('QA Notify A');
    const b = await newAccount('QA Notify B');
    const unread = async () => { const res = await call(b, 'GET', '/api/unread'); return res.status === 200 ? Number(res.json.messages ?? res.json.unread?.messages ?? 0) : null; };
    const before = await unread();
    assert.equal((await call(a, 'POST', `/api/dm/${b.uid}`, { text: 'Are you there?' })).status, 201);
    const rows = (await call(b, 'GET', '/api/dm/conversations')).json.conversations;
    assert.equal(rows.find(row => row.user.id === a.uid)?.unreadCount, 1, 'unread in the chat list');
    if (before !== null) assert.ok((await unread()) >= before + 1, 'the badge count goes up');
    const notes = (await call(b, 'GET', '/api/notifications')).json;
    const list = Array.isArray(notes) ? notes : notes.notifications || [];
    assert.ok(list.some(n => n.type === 'message'), 'a message notification');
    // Muted: the message arrives but makes no new notification.
    assert.equal((await call(b, 'PATCH', '/api/me/chat-settings', { mute: { partnerId: a.uid, until: 'always' } })).status, 200);
    const count = list.filter(n => n.type === 'message').length;
    assert.equal((await call(a, 'POST', `/api/dm/${b.uid}`, { text: 'Muted now' })).status, 201);
    const after = (await call(b, 'GET', '/api/notifications')).json;
    const afterList = Array.isArray(after) ? after : after.notifications || [];
    assert.ok(afterList.filter(n => n.type === 'message').length <= count, 'no new notification for a muted chat');
  });
});
