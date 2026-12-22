// Echat Chat groups: members, admins, messages, privacy and read state (server/chatGroups.ts).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, openSocket, waitFor } from '../harness/client.mjs';

const listOf = async person => (await call(person, 'GET', '/api/chat-groups')).json.groups;
const messagesOf = async (person, id) => (await call(person, 'GET', `/api/chat-groups/${id}/messages`)).json.messages;

describe('group chats', () => {
  it('make a group, send live to members, unread and read ticks', async () => {
    const a = await newAccount('Group A');
    const b = await newAccount('Group B');
    const c = await newAccount('Group C');
    const outsider = await newAccount('Group Outsider');
    const made = await call(a, 'POST', '/api/chat-groups', { name: '  Family   chat ', memberIds: [b.uid, c.uid, a.uid] });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    const group = made.json.group;
    assert.equal(group.name, 'Family chat');
    assert.deepEqual(group.admins, [a.uid], 'the maker is the admin');
    assert.equal(group.members.length, 3);
    assert.ok((await listOf(b)).some(row => row.group.id === group.id), 'B has it in the list');
    assert.equal((await call(outsider, 'GET', `/api/chat-groups/${group.id}`)).status, 404, 'outsiders can\'t open it');
    assert.equal((await call(outsider, 'GET', `/api/chat-groups/${group.id}/messages`)).status, 404);
    assert.equal((await call(outsider, 'POST', `/api/chat-groups/${group.id}/messages`, { text: 'Let me in' })).status, 404);
    assert.equal((await call(null, 'GET', '/api/chat-groups')).status, 401);

    const sb = await openSocket(b);
    const so = await openSocket(outsider);
    try {
      const sent = await call(a, 'POST', `/api/chat-groups/${group.id}/messages`, { text: 'Hello everyone', clientId: 'grouptest-0001' });
      assert.equal(sent.status, 201, JSON.stringify(sent.json));
      assert.equal(sent.json.senderName, 'Group A');
      const live = await waitFor(() => sb.received.find(m => m.type === 'chat_group_message' && m.message?._id === sent.json._id));
      assert.equal(live.message.text, 'Hello everyone');
      assert.ok(!so.received.some(m => m.type === 'chat_group_message' && m.groupId === group.id), 'outsiders get nothing');
      const again = await call(a, 'POST', `/api/chat-groups/${group.id}/messages`, { text: 'Hello everyone', clientId: 'grouptest-0001' });
      assert.equal(again.status, 200, 'a repeat of the same queued message');
      assert.equal(again.json._id, sent.json._id, 'is never saved twice');
      assert.equal((await messagesOf(b, group.id)).filter(m => m.text === 'Hello everyone').length, 1);

      const row = (await listOf(b)).find(item => item.group.id === group.id);
      assert.equal(row.unreadCount, 1, 'one unread for B (group notices don\'t count)');
      assert.equal(row.lastMessage.text, 'Hello everyone');
      assert.ok((await call(b, 'GET', '/api/unread')).json.messages >= 1, 'in the app badge');
      assert.equal((await call(b, 'POST', `/api/chat-groups/${group.id}/read`, {})).status, 200);
      assert.equal((await listOf(b)).find(item => item.group.id === group.id).unreadCount, 0);
      const forA = (await call(a, 'GET', `/api/chat-groups/${group.id}`)).json.group;
      assert.ok(forA.readState[b.uid] >= sent.json.createdAt, 'A can see B read it (both have read receipts on)');
      assert.ok(forA.readState[c.uid] < sent.json.createdAt, 'C has not read it yet');
    } finally { sb.close(); so.close(); }
  });

  it('who can be added: privacy and blocking', async () => {
    const a = await newAccount('Adder A');
    const closed = await newAccount('Closed Person');
    const blocker = await newAccount('Blocker Person');
    const open = await newAccount('Open Person');
    assert.equal((await call(closed, 'PATCH', '/api/security/privacy', { setting: 'messages', value: 'only_me' })).status, 200);
    assert.equal((await call(blocker, 'POST', `/api/users/${a.uid}/block`, { blocked: true })).status, 200);
    const made = await call(a, 'POST', '/api/chat-groups', { name: 'Privacy group', memberIds: [closed.uid, blocker.uid, open.uid] });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    assert.deepEqual(made.json.group.members.map(m => m.id).sort(), [a.uid, open.uid].sort());
    assert.deepEqual(made.json.skipped.map(s => s.id).sort(), [closed.uid, blocker.uid].sort(), 'told who was not added');
    assert.equal((await call(a, 'POST', '/api/chat-groups', { name: 'Nobody', memberIds: [closed.uid] })).status, 400);
    assert.equal((await call(a, 'POST', '/api/chat-groups', { name: '', memberIds: [open.uid] })).status, 400, 'a name is needed');
  });

  it('admins: add, remove, make admin, only admins send / edit, exit group', async () => {
    const a = await newAccount('Admin A');
    const b = await newAccount('Member B');
    const c = await newAccount('Member C');
    const d = await newAccount('Late D');
    const id = (await call(a, 'POST', '/api/chat-groups', { name: 'Team', memberIds: [b.uid, c.uid] })).json.group.id;
    const early = await call(a, 'POST', `/api/chat-groups/${id}/messages`, { text: 'Before D joined' });
    assert.equal((await call(b, 'POST', `/api/chat-groups/${id}/members`, { userIds: [d.uid] })).status, 403, 'members can\'t add');
    const added = await call(a, 'POST', `/api/chat-groups/${id}/members`, { userIds: [d.uid] });
    assert.equal(added.status, 200, JSON.stringify(added.json));
    const dSees = await messagesOf(d, id);
    assert.ok(!dSees.some(m => m._id === early.json._id), 'new members don\'t see older messages');
    assert.ok(dSees.some(m => m.system?.kind === 'added' && m.system.targetIds.includes(d.uid)), 'they see that they were added');

    assert.equal((await call(b, 'DELETE', `/api/chat-groups/${id}/members/${c.uid}`)).status, 403);
    assert.equal((await call(a, 'POST', `/api/chat-groups/${id}/admins/${b.uid}`, { admin: true })).status, 200);
    assert.equal((await call(b, 'DELETE', `/api/chat-groups/${id}/members/${c.uid}`)).status, 200, 'a new admin can remove');
    assert.equal((await call(c, 'GET', `/api/chat-groups/${id}/messages`)).status, 404, 'removed: no access');
    assert.ok(!(await listOf(c)).some(row => row.group.id === id));

    assert.equal((await call(d, 'PATCH', `/api/chat-groups/${id}`, { onlyAdminsSend: true })).status, 403);
    assert.equal((await call(a, 'PATCH', `/api/chat-groups/${id}`, { onlyAdminsSend: true, onlyAdminsEdit: true })).status, 200);
    const blocked = await call(d, 'POST', `/api/chat-groups/${id}/messages`, { text: 'Can I talk?' });
    assert.equal(blocked.status, 403); assert.equal(blocked.json.code, 'admins-only');
    assert.equal((await call(d, 'PATCH', `/api/chat-groups/${id}`, { name: 'Mine now' })).status, 403);
    const renamed = await call(b, 'PATCH', `/api/chat-groups/${id}`, { name: 'Team 2', description: 'Our work chat' });
    assert.equal(renamed.json.group.name, 'Team 2');
    assert.equal(renamed.json.group.description, 'Our work chat');
    assert.ok((await messagesOf(d, id)).some(m => m.system?.kind === 'renamed' && m.system.detail === 'Team 2'));

    // A group always keeps an admin: the last admin leaving makes the longest member one.
    assert.equal((await call(b, 'POST', `/api/chat-groups/${id}/admins/${b.uid}`, { admin: false })).status, 200);
    assert.equal((await call(a, 'POST', `/api/chat-groups/${id}/admins/${a.uid}`, { admin: false })).status, 400, 'not the last admin');
    assert.equal((await call(a, 'POST', `/api/chat-groups/${id}/leave`, {})).status, 200);
    const after = (await call(b, 'GET', `/api/chat-groups/${id}`)).json.group;
    assert.ok(!after.members.some(m => m.id === a.uid));
    assert.deepEqual(after.admins, [b.uid], 'B (in the group longest) became the admin');
  });

  it('edit, delete, react and report in a group', async () => {
    const a = await newAccount('Msg A');
    const b = await newAccount('Msg B');
    const id = (await call(a, 'POST', '/api/chat-groups', { name: 'Talk', memberIds: [b.uid] })).json.group.id;
    const mine = (await call(b, 'POST', `/api/chat-groups/${id}/messages`, { text: 'Helo' })).json;
    assert.equal((await call(a, 'PATCH', `/api/chat-groups/${id}/messages/${mine._id}`, { text: 'Hacked' })).status, 403);
    const edited = await call(b, 'PATCH', `/api/chat-groups/${id}/messages/${mine._id}`, { text: 'Hello' });
    assert.equal(edited.json.text, 'Hello'); assert.ok(edited.json.editedAt);
    const reacted = await call(a, 'POST', `/api/chat-groups/${id}/messages/${mine._id}/react`, { emoji: '👍' });
    assert.equal(reacted.json.reactions[a.uid], '👍');
    assert.equal((await call(a, 'POST', `/api/chat-groups/${id}/messages/${mine._id}/react`, { emoji: '🍕' })).status, 400);
    assert.equal((await call(b, 'POST', `/api/chat-groups/${id}/messages/${mine._id}/report`, { reason: 'Spam' })).status, 400, 'not your own');
    assert.equal((await call(a, 'POST', `/api/chat-groups/${id}/messages/${mine._id}/report`, { reason: 'Spam or scam' })).status, 201);
    const reply = (await call(a, 'POST', `/api/chat-groups/${id}/messages`, { text: 'Hi B', replyToId: mine._id })).json;
    assert.equal(reply.replyTo.id, mine._id);
    // Delete for me hides it only for me; the admin can delete B's message for everyone.
    assert.equal((await call(b, 'POST', `/api/chat-groups/${id}/messages/${reply._id}/delete`, { scope: 'me' })).status, 200);
    assert.ok(!(await messagesOf(b, id)).some(m => m._id === reply._id));
    assert.ok((await messagesOf(a, id)).some(m => m._id === reply._id));
    assert.equal((await call(b, 'POST', `/api/chat-groups/${id}/messages/${reply._id}/delete`, { scope: 'everyone' })).status, 404, 'hidden for B now');
    const wiped = await call(a, 'POST', `/api/chat-groups/${id}/messages/${mine._id}/delete`, { scope: 'everyone' });
    assert.equal(wiped.status, 200);
    const gone = (await messagesOf(b, id)).find(m => m._id === mine._id);
    assert.equal(gone.deletedForEveryone, true); assert.equal(gone.deletedByAdmin, true); assert.equal(gone.text, '');
    assert.equal((await call(a, 'POST', `/api/chat-groups/${id}/messages`, { text: '[LISTING]{"x":1}' })).status, 400, 'no fake Marketplace cards');
    assert.equal((await call(a, 'POST', `/api/chat-groups/${id}/clear`, {})).status, 200);
    assert.equal((await messagesOf(a, id)).length, 0, 'clear chat (only for me)');
    assert.ok((await messagesOf(b, id)).length > 0, 'B keeps theirs');
  });
});

// The MongoDB store for group messages (production uses it). Runs on a brand-new database, dropped after.
describe('group chat messages on MongoDB', () => {
  if (!process.env.ECHAT_TEST_MONGO_URI) { it('needs a test MongoDB', { skip: 'set ECHAT_TEST_MONGO_URI to a throw-away MongoDB to run this' }, () => {}); return; }
  it('save, list newest, update, count unread and delete', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { build } = await import('esbuild');
    const { RUN } = await import('../harness/stack.mjs');
    const bundle = path.join(RUN, `mongo-driver-${process.pid}.mjs`);
    await build({ entryPoints: [path.resolve('server/mongoDriver.ts')], bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'warning' });
    const { MongoDriver } = await import(bundle);
    const url = new URL(process.env.ECHAT_TEST_MONGO_URI);
    url.pathname = `/echat_grp_test_${Date.now().toString(36)}`;
    const driver = new MongoDriver(url.toString());
    await driver.connect();
    try {
      const g = 'grp_test1';
      for (let i = 1; i <= 5; i += 1) await driver.insertGroupMessage({ _id: `gm_${i}`, groupId: g, senderId: i === 5 ? 'me' : 'them', text: `m${i}`, createdAt: 1000 + i });
      await driver.insertGroupMessage({ _id: 'gs_1', groupId: g, senderId: 'them', text: 'them added me', createdAt: 1010, system: { kind: 'added', actorId: 'them' } });
      await driver.insertGroupMessage({ _id: 'gm_other', groupId: 'grp_other', senderId: 'them', text: 'elsewhere', createdAt: 1003 });
      await assert.rejects(() => driver.insertGroupMessage({ _id: 'gm_1', groupId: g, senderId: 'them', text: 'twice', createdAt: 1 }), 'the same id is never saved twice');
      const newest = await driver.listGroupMessages(g, 0, 3);
      assert.deepEqual(newest.map(m => m._id), ['gm_4', 'gm_5', 'gs_1'], 'the newest 3, oldest first');
      assert.deepEqual((await driver.listGroupMessages(g, 1003, 50)).map(m => m._id), ['gm_4', 'gm_5', 'gs_1']);
      assert.deepEqual((await driver.listGroupMessages(g, 0, 2, 1004)).map(m => m._id), ['gm_2', 'gm_3'], 'a page before a time (Load earlier messages)');
      // Private chats, one page at a time (slow networks).
      for (let i = 1; i <= 4; i += 1) await driver.insertDirectMessage({ _id: `dm_page_${i}`, senderId: i % 2 ? 'pa' : 'pb', receiverId: i % 2 ? 'pb' : 'pa', text: `d${i}`, createdAt: 2000 + i, readAt: null });
      await driver.insertDirectMessage({ _id: 'dm_page_x', senderId: 'pa', receiverId: 'pc', text: 'other chat', createdAt: 2003, readAt: null });
      assert.deepEqual((await driver.listDirectMessagesPage('pa', 'pb', 3, 0)).map(m => m._id), ['dm_page_4', 'dm_page_3', 'dm_page_2'], 'newest first, only this chat');
      assert.deepEqual((await driver.listDirectMessagesPage('pb', 'pa', 3, 2003)).map(m => m._id), ['dm_page_2', 'dm_page_1'], 'older than a time');
      // Chat list / unread / Read all: light copies (no big bodies), except Marketplace cards and old story replies.
      const bigVoice = `[VOICE]data:audio/webm;base64,${'A'.repeat(200000)}`;
      await driver.insertDirectMessage({ _id: 'dm_head_voice', senderId: 'pb', receiverId: 'pa', text: bigVoice, createdAt: 2010, readAt: null });
      await driver.insertDirectMessage({ _id: 'dm_head_card', senderId: 'pb', receiverId: 'pa', text: '[LISTING]{"listingId":"l1"}', createdAt: 2011, readAt: 2012 });
      await driver.insertDirectMessage({ _id: 'msg_old_story', senderId: 'pb', receiverId: 'pa', text: 'Replied to your story', createdAt: 2013, readAt: null });
      const heads = await driver.listDirectMessageHeadsForUser('pa');
      assert.deepEqual(heads.map(m => m._id).sort(), ['dm_head_card', 'dm_head_voice', 'dm_page_1', 'dm_page_2', 'dm_page_3', 'dm_page_4', 'dm_page_x', 'msg_old_story'], 'all my messages');
      assert.ok(heads.every((m, i) => i === 0 || heads[i - 1].createdAt >= m.createdAt), 'newest first');
      const byId = Object.fromEntries(heads.map(m => [m._id, m]));
      assert.equal(byId.dm_head_voice.text, undefined, 'no voice note body');
      assert.equal(byId.dm_page_4.text, undefined, 'no ordinary text either');
      assert.equal(byId.dm_head_card.text, '[LISTING]{"listingId":"l1"}', 'Marketplace cards keep their text');
      assert.equal(byId.msg_old_story.text, 'Replied to your story', 'old story replies keep their text');
      assert.equal(byId.dm_head_voice.readAt, null);
      assert.equal(byId.dm_head_card.readAt, 2012);
      const unread = await driver.listUnreadDirectHeadsFor('pa');
      assert.deepEqual(unread.map(m => m._id).sort(), ['dm_head_voice', 'dm_page_2', 'dm_page_4', 'msg_old_story'], 'only unread messages sent to me');
      assert.equal(unread.find(m => m._id === 'dm_head_voice').text, undefined);
      const full = await driver.getDirectMessagesByIds(['dm_head_voice', 'missing']);
      assert.equal(full.length, 1);
      assert.equal(full[0].text, bigVoice, 'the full message when it is the one shown');
      assert.deepEqual(await driver.getDirectMessagesByIds([]), []);
      assert.equal(await driver.countGroupUnread(g, 1001, 'me'), 3, 'others\' messages after 1001, no notices, not my own');
      await driver.updateGroupMessage('gm_3', { addDeletedFor: 'me' });
      await driver.updateGroupMessage('gm_4', { set: { deletedForEveryone: true, text: '' }, unset: ['reactions'] });
      assert.equal(await driver.countGroupUnread(g, 1001, 'me'), 1);
      assert.deepEqual((await driver.getGroupMessage('gm_3')).deletedFor, ['me']);
      await driver.deleteGroupMessages(g);
      assert.equal((await driver.listGroupMessages(g, 0, 50)).length, 0);
      assert.equal((await driver.listGroupMessages('grp_other', 0, 50)).length, 1, 'other groups untouched');
    } finally {
      await driver.database().dropDatabase();
      await driver.close();
      fs.rmSync(bundle, { force: true });
    }
  });
});
