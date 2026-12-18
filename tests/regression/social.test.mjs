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
      assert.equal(declined.status, 'declined'); assert.equal(declined.callType, 'audio');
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
