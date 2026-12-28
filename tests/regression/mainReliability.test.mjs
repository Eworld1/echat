// Main Echat reliability, server side: actions that the app now tries again by itself are safe to repeat.
// - a friend request / accept sent twice (a lost answer, a retry) is confirmed once: one notification,
// - only a friend request that was really received can be accepted,
// - the desktop chat window's message with the same clientId is saved once,
// - a Marketplace listing published twice with the same clientId is one listing.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount } from '../harness/client.mjs';

const notesOf = async (who, type) => {
  const list = (await call(who, 'GET', '/api/notifications')).json;
  return (Array.isArray(list) ? list : list.notifications || []).filter(n => n.type === type);
};
const me = async who => (await call(who, 'GET', '/api/auth/me')).json.user;

describe('Main Echat reliability (server)', () => {
  it('a friend request and its accept, each sent twice, notify once', async () => {
    const ama = await newAccount('Ama Friends');
    const kofi = await newAccount('Kofi Friends');
    const first = await call(ama, 'POST', '/api/friends/request', { toUserId: kofi.uid });
    assert.equal(first.status, 200);
    const again = await call(ama, 'POST', '/api/friends/request', { toUserId: kofi.uid });
    assert.equal(again.status, 200, 'a repeat is fine');
    assert.equal(again.json.already, true);
    assert.equal((await notesOf(kofi, 'friend_request')).filter(n => n.actorId === ama.uid || n.actor?.id === ama.uid).length, 1, 'Kofi is told once');

    assert.equal((await call(kofi, 'POST', '/api/friends/accept', { fromUserId: ama.uid })).status, 200);
    const acceptAgain = await call(kofi, 'POST', '/api/friends/accept', { fromUserId: ama.uid });
    assert.equal(acceptAgain.status, 200, 'a repeat is fine');
    assert.equal(acceptAgain.json.already, true);
    assert.equal((await notesOf(ama, 'friend_accept')).length, 1, 'Ama is told once');
    const amaNow = await me(ama);
    assert.ok((amaNow.friends || []).includes(kofi.uid), 'friends');
  });

  it('nobody can accept a friend request that was never sent', async () => {
    const ama = await newAccount('Ama NoRequest');
    const kofi = await newAccount('Kofi NoRequest');
    const forced = await call(kofi, 'POST', '/api/friends/accept', { fromUserId: ama.uid });
    assert.equal(forced.status, 400);
    assert.ok(!((await me(kofi)).friends || []).includes(ama.uid), 'not friends');
    assert.equal((await notesOf(ama, 'friend_accept')).length, 0, 'nobody told');
  });

  it('desktop chat window: the same message sent twice (same clientId) is saved once', async () => {
    const ama = await newAccount('Ama Window');
    const kofi = await newAccount('Kofi Window');
    const clientId = `window-${Date.now()}`;
    const one = await call(ama, 'POST', '/api/messages', { receiverId: kofi.uid, text: 'Hello once', clientId });
    const two = await call(ama, 'POST', '/api/messages', { receiverId: kofi.uid, text: 'Hello once', clientId });
    assert.equal(one.status, 200);
    assert.equal(two.status, 200);
    assert.equal(two.json.id, one.json.id, 'the same message comes back');
    const thread = (await call(kofi, 'GET', `/api/messages/${ama.uid}`)).json;
    const list = Array.isArray(thread) ? thread : thread.messages || [];
    assert.equal(list.filter(m => m.text === 'Hello once').length, 1, 'saved once');
    // Without a clientId nothing changes (older app versions).
    assert.equal((await call(ama, 'POST', '/api/messages', { receiverId: kofi.uid, text: 'No id' })).status, 200);
  });

  it('Marketplace: a listing published twice with the same clientId is one listing', async t => {
    const seller = await newAccount('Seller Once');
    const clientId = `listing-${Date.now()}`;
    const body = { title: 'Solar lamp once', price: 75000, category: 'Electronics', location: 'Freetown', description: 'New', photos: ['https://res.cloudinary.com/demo/image/upload/v1/echat/market/lamp.jpg'], clientId };
    const one = await call(seller, 'POST', '/api/market/listings', body);
    if (one.status === 503) { t.skip('this test stack has no Firestore admin'); return; }
    assert.equal(one.status, 201, JSON.stringify(one.json));
    const two = await call(seller, 'POST', '/api/market/listings', body);
    assert.equal(two.status, 200, 'the repeat finds it');
    assert.equal(two.json.id, one.json.id, 'same listing');
    assert.equal(two.json.title, 'Solar lamp once');
    // Someone else using the same clientId gets their own listing (ids are per seller).
    const other = await newAccount('Other Seller');
    const theirs = await call(other, 'POST', '/api/market/listings', body);
    assert.equal(theirs.status, 201);
    assert.notEqual(theirs.json.id, one.json.id);
    assert.ok(!('clientId' in one.json), 'the clientId is not stored on the listing');
  });
  it('a group and a page created twice with the same clientId are one each; Save post with a state is safe to repeat', async () => {
    const ama = await newAccount('Ama Creates');
    const stamp = Date.now().toString(36);
    for (const [kind, body] of [['groups', { name: `Farmers ${stamp}`, privacy: 'public', description: 'Rice farmers', cover: '' }], ['pages', { name: `Ama Shop ${stamp}`, category: 'Shopping', bio: 'Shoes', cover: '' }]]) {
      const clientId = `create-${kind}-${Date.now()}`;
      const one = await call(ama, 'POST', `/api/${kind}`, { ...body, clientId });
      const two = await call(ama, 'POST', `/api/${kind}`, { ...body, clientId });
      assert.equal(one.status, 201, JSON.stringify(one.json));
      assert.equal(two.status, 200, `${kind}: the repeat finds it`);
      assert.equal(two.json.id, one.json.id, `${kind}: the same one comes back`);
      const list = (await call(ama, 'GET', `/api/${kind}`)).json;
      const rows = Array.isArray(list) ? list : list[kind] || [];
      assert.equal(rows.filter(row => row.name === body.name).length, 1, `${kind}: made once`);
      // Without a clientId (older apps) nothing changes: a second one is made.
      assert.equal((await call(ama, 'POST', `/api/${kind}`, { ...body, name: `${body.name} b` })).status, 201);
    }
    const post = (await call(ama, 'POST', '/api/posts', { content: `Save me ${stamp}`, privacy: 'public' })).json;
    const postId = post.id || post.post?.id;
    const saved = async () => ((await call(ama, 'GET', '/api/auth/me')).json.user.savedPosts || []).filter(id => id === postId).length;
    assert.equal((await call(ama, 'POST', `/api/posts/${postId}/save`, { saved: true })).json.saved, true);
    assert.equal((await call(ama, 'POST', `/api/posts/${postId}/save`, { saved: true })).json.saved, true, 'a repeat keeps it saved');
    assert.equal(await saved(), 1, 'saved once');
    assert.equal((await call(ama, 'POST', `/api/posts/${postId}/save`, { saved: false })).json.saved, false);
    assert.equal((await call(ama, 'POST', `/api/posts/${postId}/save`, { saved: false })).json.saved, false, 'a repeat keeps it unsaved');
    assert.equal(await saved(), 0);
    // Older apps send no state: it flips, as before.
    assert.equal((await call(ama, 'POST', `/api/posts/${postId}/save`)).json.saved, true);
    assert.equal((await call(ama, 'POST', `/api/posts/${postId}/save`)).json.saved, false);
  });
});
