// Existing eChat: posts, comments, reactions, stories, groups, private messages and notifications.
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, openSocket, sleep, waitFor } from '../harness/client.mjs';

describe('posts, comments and notifications', () => {
  let author, reader;
  before(async () => { author = await newAccount('Post Author'); reader = await newAccount('Post Reader'); });

  it('a public post appears in the feed and opens on its own', async () => {
    const created = await call(author, 'POST', '/api/posts', { content: 'Regression post', privacy: 'public' });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    const id = created.json.id || created.json.post?.id;
    const feed = await call(reader, 'GET', '/api/posts');
    assert.ok(feed.json.posts.some(post => post.id === id), 'in the feed');
    assert.equal((await call(reader, 'GET', `/api/posts/${id}`)).status, 200);
  });

  it('comment + reaction reach the author as notifications', async () => {
    const id = (await call(author, 'POST', '/api/posts', { content: 'Comment on me', privacy: 'public' })).json.id;
    assert.equal((await call(reader, 'POST', `/api/posts/${id}/comment`, { content: 'Nice post' })).status, 200);
    assert.equal((await call(reader, 'POST', `/api/posts/${id}/react`, { type: 'love' })).status, 200);
    const post = (await call(author, 'GET', `/api/posts/${id}`)).json;
    const full = post.post || post;
    assert.ok(full.comments.some(comment => comment.content === 'Nice post'));
    const notes = await waitFor(async () => { const list = (await call(author, 'GET', '/api/notifications')).json; return (Array.isArray(list) ? list : list.notifications || []).filter(item => item.actorId === reader.uid); });
    assert.ok(notes.length >= 1, 'author got a notification');
  });

  it('a "only me" post stays private', async () => {
    const id = (await call(author, 'POST', '/api/posts', { content: 'Secret', privacy: 'only_me' })).json.id;
    assert.equal((await call(reader, 'GET', `/api/posts/${id}`)).status, 404);
    assert.equal((await call(author, 'GET', `/api/posts/${id}`)).status, 200);
  });
});

describe('stories', () => {
  it('a text story is created and listed', async () => {
    const person = await newAccount('Story Maker');
    const created = await call(person, 'POST', '/api/stories', { type: 'text', text: 'Regression story', backgroundGradient: 'plain' });
    assert.equal(created.status, 200);
    const list = await call(person, 'GET', '/api/stories');
    assert.ok((Array.isArray(list.json) ? list.json : list.json.stories || []).some(story => story.id === created.json.id));
  });
});

describe('groups', () => {
  it('create, join, post, approve and comment in a group', async () => {
    const admin = await newAccount('Group Admin');
    const member = await newAccount('Group Member');
    const group = await call(admin, 'POST', '/api/groups', { name: `Regression Group ${Date.now()}`, privacy: 'public', description: 'tests' });
    assert.ok([200, 201].includes(group.status), JSON.stringify(group.json));
    const groupId = group.json.id || group.json.group?.id;
    const joined = await call(member, 'POST', `/api/groups/${groupId}/join`, {});
    assert.ok([200, 201].includes(joined.status), JSON.stringify(joined.json));
    const post = await call(member, 'POST', `/api/groups/${groupId}/posts`, { content: 'Hello group' });
    assert.ok([200, 201].includes(post.status), JSON.stringify(post.json));
    const postId = post.json.id || post.json.post?.id;
    assert.equal(post.json.status, 'pending', 'members\' posts wait for approval (default)');
    const approved = await call(admin, 'POST', `/api/groups/${groupId}/posts/${postId}/approve`, {});
    assert.ok([200, 201].includes(approved.status), JSON.stringify(approved.json));
    const comment = await call(admin, 'POST', `/api/groups/${groupId}/posts/${postId}/comments`, { content: 'Welcome' });
    assert.ok([200, 201].includes(comment.status), JSON.stringify(comment.json));
  });
});

describe('private messages', () => {
  it('send, live delivery, conversation list, read receipt', async () => {
    const a = await newAccount('Chat A');
    const b = await newAccount('Chat B');
    const socket = await openSocket(b);
    try {
      const sent = await call(a, 'POST', `/api/dm/${b.uid}`, { text: 'Hello B' });
      assert.equal(sent.status, 201, JSON.stringify(sent.json));
      const live = await waitFor(() => socket.received.find(m => m.type === 'direct_message' && m.message?._id === sent.json._id));
      assert.ok(live, 'arrived over the live socket');
      const thread = await call(b, 'GET', `/api/dm/${a.uid}`);
      assert.ok(thread.json.some(m => m._id === sent.json._id && m.text === 'Hello B'));
      const list = await call(b, 'GET', '/api/dm/conversations');
      assert.ok(list.json.conversations.some(c => c.user.id === a.uid && c.unreadCount === 1));
      assert.equal((await call(b, 'POST', `/api/dm/${a.uid}/read`, {})).status, 200);
      const after = await call(b, 'GET', '/api/dm/conversations');
      assert.equal(after.json.conversations.find(c => c.user.id === a.uid).unreadCount, 0);
    } finally { socket.close(); }
  });

  it('offline queue: the same message sent twice (same clientId) is saved once', async () => {
    const a = await newAccount('Queue A');
    const b = await newAccount('Queue B');
    const c = await newAccount('Queue C');
    const clientId = `test-${Date.now()}-abc`;
    const first = await call(a, 'POST', `/api/dm/${b.uid}`, { text: 'Sent once', clientId });
    assert.equal(first.status, 201, JSON.stringify(first.json));
    const again = await call(a, 'POST', `/api/dm/${b.uid}`, { text: 'Sent once', clientId });
    assert.equal(again.status, 200, 'a repeat answers with the message already saved');
    assert.equal(again.json._id, first.json._id);
    const thread = await call(b, 'GET', `/api/dm/${a.uid}`);
    assert.equal(thread.json.filter(m => m.text === 'Sent once').length, 1, 'only one copy in the chat');
    // Another person using the same clientId gets their own message (ids never collide between people).
    const other = await call(c, 'POST', `/api/dm/${b.uid}`, { text: 'Sent once', clientId });
    assert.equal(other.status, 201);
    assert.notEqual(other.json._id, first.json._id);
    // A bad clientId is ignored (normal send), never an error.
    assert.equal((await call(a, 'POST', `/api/dm/${b.uid}`, { text: 'Bad id', clientId: 'x' })).status, 201);
  });

  it('call history: answered, missed and declined calls show for both people, nobody else', async () => {
    const a = await newAccount('Caller A');
    const b = await newAccount('Callee B');
    const outsider = await newAccount('Call Outsider');
    const sa = await openSocket(a);
    const sb = await openSocket(b);
    try {
      // 1) Answered video call, then hung up.
      sa.ws.send(JSON.stringify({ type: 'call_initiate', callerId: a.uid, receiverId: b.uid, callType: 'video' }));
      assert.ok(await waitFor(() => sb.received.find(m => m.type === 'call:initiate'), 5000), 'B is rung');
      sb.ws.send(JSON.stringify({ type: 'call_answer', callerId: a.uid, receiverId: b.uid, answer: {} }));
      await sleep(1200);
      sa.ws.send(JSON.stringify({ type: 'call_end', targetUserId: b.uid }));
      // 2) Declined voice call.
      await sleep(300);
      sa.ws.send(JSON.stringify({ type: 'call_initiate', callerId: a.uid, receiverId: b.uid, callType: 'audio' }));
      await sleep(300);
      sb.ws.send(JSON.stringify({ type: 'call_reject', callerId: a.uid, receiverId: b.uid }));
      // 3) Caller hangs up before an answer: missed for B.
      await sleep(300);
      sa.ws.send(JSON.stringify({ type: 'call_initiate', callerId: a.uid, receiverId: b.uid, callType: 'audio' }));
      await sleep(300);
      sa.ws.send(JSON.stringify({ type: 'call_end', targetUserId: b.uid }));
      const calls = await waitFor(async () => { const res = await call(b, 'GET', '/api/calls'); return res.json?.calls?.length === 3 ? res.json.calls : null; }, 5000);
      assert.ok(calls, 'B sees 3 calls');
      const [missed, declined, answered] = calls; // newest first
      assert.equal(missed.status, 'missed'); assert.equal(missed.direction, 'incoming');
      assert.equal(declined.status, 'rejected'); assert.equal(declined.callType, 'audio');
      assert.equal(answered.status, 'answered'); assert.equal(answered.callType, 'video'); assert.equal(answered.partner.id, a.uid);
      assert.ok(answered.duration >= 1, 'answered call has its length');
      const mine = (await call(a, 'GET', '/api/calls')).json.calls;
      assert.equal(mine.length, 3); assert.ok(mine.every(c => c.direction === 'outgoing' && c.partner.id === b.uid));
      assert.equal((await call(outsider, 'GET', '/api/calls')).json.calls.length, 0, 'nobody else sees them');
      assert.equal((await call(null, 'GET', '/api/calls')).status, 401);
      // Someone else can't log calls in another person's name.
      sb.ws.send(JSON.stringify({ type: 'call_initiate', callerId: outsider.uid, receiverId: a.uid, callType: 'audio' }));
      await sleep(500);
      assert.equal((await call(outsider, 'GET', '/api/calls')).json.calls.length, 0);
    } finally { sa.close(); sb.close(); }
  });

  it('reactions, forward label and report: only people in the chat', async () => {
    const a = await newAccount('React A');
    const b = await newAccount('React B');
    const outsider = await newAccount('React Outsider');
    const sent = await call(a, 'POST', `/api/dm/${b.uid}`, { text: 'React to me' });
    const id = sent.json._id;
    const reacted = await call(b, 'POST', `/api/dm/message/${id}/react`, { emoji: '❤️' });
    assert.equal(reacted.status, 200, JSON.stringify(reacted.json));
    assert.equal(reacted.json.reactions[b.uid], '❤️');
    assert.equal((await call(b, 'POST', `/api/dm/message/${id}/react`, { emoji: '🍕' })).status, 400, 'only the allowed reactions');
    assert.equal((await call(outsider, 'POST', `/api/dm/message/${id}/react`, { emoji: '👍' })).status, 404, 'outsiders can\'t react');
    const thread = await call(a, 'GET', `/api/dm/${b.uid}`);
    assert.equal(thread.json.find(m => m._id === id).reactions[b.uid], '❤️', 'the sender sees it');
    const removed = await call(b, 'POST', `/api/dm/message/${id}/react`, { emoji: null });
    assert.equal(removed.json.reactions, undefined, 'removed');
    const forwarded = await call(b, 'POST', `/api/dm/${outsider.uid}`, { text: 'React to me', forwarded: true });
    assert.equal(forwarded.json.forwarded, true);
    assert.equal((await call(a, 'POST', `/api/dm/message/${id}/report`, { reason: 'Spam' })).status, 400, 'not your own message');
    assert.equal((await call(outsider, 'POST', `/api/dm/message/${id}/report`, { reason: 'Spam' })).status, 404);
    assert.equal((await call(b, 'POST', `/api/dm/message/${id}/report`, { reason: 'Spam or scam' })).status, 201);
  });

  it('pin and archive chats (saved on the account, max 3 pinned)', async () => {
    const me = await newAccount('Pin Me');
    const ids = ['p1x', 'p2x', 'p3x', 'p4x'].map(n => `${n}${Date.now()}`);
    for (const id of ids.slice(0, 3)) assert.equal((await call(me, 'PATCH', '/api/me/chat-settings', { pin: { partnerId: id, on: true } })).status, 200);
    const full = await call(me, 'PATCH', '/api/me/chat-settings', { pin: { partnerId: ids[3], on: true } });
    assert.equal(full.status, 400); assert.match(full.json.error, /up to 3/);
    const archived = await call(me, 'PATCH', '/api/me/chat-settings', { archive: { partnerId: ids[0], on: true } });
    assert.ok(archived.json.settings.archived.includes(ids[0]));
    assert.ok(!archived.json.settings.pinned.includes(ids[0]), 'archiving unpins');
    const saved = await call(me, 'GET', '/api/me/chat-settings');
    assert.deepEqual(saved.json.settings.archived, [ids[0]]);
    assert.equal(saved.json.settings.pinned.length, 2);
  });

  it('Echat Chat Favorites (saved on the account, add and remove, newest first)', async () => {
    const me = await newAccount('Favorite Me');
    const [a, b] = ['fa', 'fb'].map(n => `${n}${Date.now()}`);
    assert.equal((await call(me, 'PATCH', '/api/me/chat-settings', { favorite: { partnerId: a, on: true } })).status, 200);
    const both = await call(me, 'PATCH', '/api/me/chat-settings', { favorite: { partnerId: b, on: true } });
    assert.deepEqual(both.json.settings.favorites, [b, a]);
    const again = await call(me, 'PATCH', '/api/me/chat-settings', { favorite: { partnerId: a, on: true } });
    assert.deepEqual(again.json.settings.favorites, [a, b], 'no doubles');
    assert.equal((await call(me, 'PATCH', '/api/me/chat-settings', { favorite: { partnerId: 'bad id!', on: true } })).status, 400);
    assert.equal((await call(me, 'PATCH', '/api/me/chat-settings', { favorite: { partnerId: a } })).status, 400, 'on/off needed');
    await call(me, 'PATCH', '/api/me/chat-settings', { favorite: { partnerId: b, on: false } });
    assert.deepEqual((await call(me, 'GET', '/api/me/chat-settings')).json.settings.favorites, [a], 'kept on the account');
  });

  it('read receipts off: the sender never sees "read" (both ways, like WhatsApp)', async () => {
    const a = await newAccount('Receipt A');
    const b = await newAccount('Receipt B');
    await call(a, 'POST', `/api/friends/request/${b.uid}`, {}).catch(() => {});
    const first = await call(a, 'POST', `/api/dm/${b.uid}`, { text: 'Did you read?' });
    assert.equal((await call(b, 'POST', `/api/dm/${a.uid}/read`, {})).status, 200);
    let seen = (await call(a, 'GET', `/api/dm/${b.uid}`)).json.find(m => m._id === first.json._id);
    assert.ok(seen.readAt, 'receipts on: the sender sees it was read');
    const off = await call(b, 'PATCH', '/api/security/privacy', { setting: 'readReceipts', value: 'off' });
    assert.equal(off.status, 200, JSON.stringify(off.json)); assert.equal(off.json.privacy.readReceipts, 'off');
    const second = await call(a, 'POST', `/api/dm/${b.uid}`, { text: 'And now?' });
    await call(b, 'POST', `/api/dm/${a.uid}/read`, {});
    seen = (await call(a, 'GET', `/api/dm/${b.uid}`)).json;
    assert.equal(seen.find(m => m._id === second.json._id).readAt, null, 'B has receipts off: A is not told');
    assert.equal(seen.find(m => m._id === first.json._id).readAt, null, 'older ones too');
    const list = (await call(b, 'GET', '/api/dm/conversations')).json.conversations;
    assert.equal(list.find(c => c.user.id === a.uid).unreadCount, 0, 'B\'s own unread count still works');
  });

  it('last seen and online: Nobody hides it, and hides others\' from you too', async () => {
    const a = await newAccount('Seen A');
    const b = await newAccount('Seen B');
    const sa = await openSocket(a);
    try {
      let profile = (await call(b, 'GET', `/api/users/${a.uid}`)).json;
      profile = profile.user || profile;
      assert.equal(profile.isOnline, true, 'visible by default');
      assert.equal((await call(a, 'PATCH', '/api/security/privacy', { setting: 'lastSeen', value: 'only_me' })).status, 200);
      profile = (await call(b, 'GET', `/api/users/${a.uid}`)).json;
      profile = profile.user || profile;
      assert.equal(profile.isOnline, undefined, 'hidden from others');
      assert.equal(profile.lastSeen, undefined);
      const sb = await openSocket(b);
      try {
        const list = sb.received.find(m => m.type === 'online_users_list');
        assert.ok(!list.userIds.includes(a.uid), 'not in B\'s "online now" list');
        let bFromA = (await call(a, 'GET', `/api/users/${b.uid}`)).json;
        bFromA = bFromA.user || bFromA;
        assert.equal(bFromA.isOnline, undefined, 'A hid theirs, so A can\'t see B\'s');
        const own = (await call(a, 'GET', `/api/users/${a.uid}`)).json;
        assert.equal((own.user || own).isOnline, true, 'you always see your own');
      } finally { sb.close(); }
    } finally { sa.close(); }
  });

  it('nobody else can read the chat', async () => {
    const a = await newAccount('Private A');
    const b = await newAccount('Private B');
    const outsider = await newAccount('Outsider');
    const sent = await call(a, 'POST', `/api/dm/${b.uid}`, { text: 'Only for B' });
    const peek = await call(outsider, 'GET', `/api/dm/${a.uid}`);
    assert.ok(!JSON.stringify(peek.json).includes(sent.json._id));
    assert.equal((await call(null, 'GET', `/api/dm/${a.uid}`)).status, 401);
  });
});
