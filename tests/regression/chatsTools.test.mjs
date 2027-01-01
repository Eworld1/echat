// Stage 6 on the server:
// - Settings > Chats: Archive / Clear / Delete all chats (only for me, only after confirming), groups cleared not
//   left, the other people keep their messages; Save to Photos saved on the account.
// - Full-screen calls: Decline from the Android app's call notification, with its one-time token only.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { call, newAccount, tokenFor } from '../harness/client.mjs';

const FS_APP = `http://127.0.0.1:8085/v1/projects/demo-echat/databases/${encodeURIComponent(process.env.ECHAT_TEST_APP_DB || '(default)')}/documents`;
const fsValue = v => (typeof v === 'number' ? { integerValue: String(v) } : { stringValue: String(v) });
const listOf = async person => (await call(person, 'GET', '/api/dm/conversations')).json.conversations || [];
const messagesWith = async (person, other) => { const res = await call(person, 'GET', `/api/dm/${other.uid}`); return Array.isArray(res.json) ? res.json : res.json.messages || []; };

describe('Chats tools and call notifications (server)', () => {
  it('Archive / Clear / Delete all chats: only mine, only after confirming; groups are cleared, not left', async () => {
    const me = await newAccount('Tools Owner');
    const ama = await newAccount('Tools Ama');
    const kofi = await newAccount('Tools Kofi');
    for (const other of [ama, kofi]) assert.equal((await call(other, 'POST', `/api/dm/${me.uid}`, { text: `Hello from ${other.name}` })).status, 201);
    const group = (await call(ama, 'POST', '/api/chat-groups', { name: `Tools group ${Date.now()}`, memberIds: [me.uid, kofi.uid] })).json.group;
    assert.ok(group?.id, 'group made');
    assert.ok((await call(ama, 'POST', `/api/chat-groups/${group.id}/messages`, { text: 'Group hello' })).status < 300);

    assert.equal((await call(me, 'POST', '/api/chats/all', { action: 'clear' })).status, 400, 'no confirmation = nothing happens');
    assert.equal((await call(me, 'POST', '/api/chats/all', { action: 'clear', confirm: 'delete' })).status, 400, 'the confirmation must match');
    assert.equal((await call(me, 'POST', '/api/chats/all', { action: 'wipe', confirm: 'wipe' })).status, 400);
    assert.equal((await listOf(me)).length, 2, 'nothing changed');

    // Archive all: every chat and the group in Archived; nothing deleted.
    const archived = await call(me, 'POST', '/api/chats/all', { action: 'archive', confirm: 'archive' });
    assert.equal(archived.status, 200, JSON.stringify(archived.json));
    const settings = (await call(me, 'GET', '/api/me/chat-settings')).json.settings;
    for (const id of [ama.uid, kofi.uid, group.id]) assert.ok(settings.archived.includes(id), `${id} archived`);
    assert.equal((await messagesWith(me, ama)).length, 1, 'archiving deletes nothing');

    // Clear all: my messages gone, the chats stay; the other person keeps theirs.
    assert.equal((await call(me, 'POST', '/api/chats/all', { action: 'clear', confirm: 'clear' })).status, 200);
    assert.equal((await messagesWith(me, ama)).length, 0, 'cleared for me');
    assert.equal((await messagesWith(ama, me)).length, 1, 'Ama keeps her message');
    const groupForMe = (await call(me, 'GET', `/api/chat-groups/${group.id}/messages`)).json.messages.filter(m => !m.system);
    assert.equal(groupForMe.length, 0, 'group cleared for me');
    assert.equal((await call(ama, 'GET', `/api/chat-groups/${group.id}/messages`)).json.messages.filter(m => !m.system).length, 1, 'others keep the group messages');

    // New messages, then Delete all: private chats leave my list; I stay in the group.
    assert.equal((await call(kofi, 'POST', `/api/dm/${me.uid}`, { text: 'Are you there?' })).status, 201);
    assert.ok((await listOf(me)).some(row => row.user.id === kofi.uid));
    assert.equal((await call(me, 'POST', '/api/chats/all', { action: 'delete', confirm: 'delete' })).status, 200);
    assert.equal((await listOf(me)).filter(row => !row.self).length, 0, 'every private chat left my list');
    assert.equal((await messagesWith(kofi, me)).length, 2, 'Kofi keeps his messages');
    assert.ok((await call(me, 'GET', '/api/chat-groups')).json.groups.some(row => row.group.id === group.id), 'still in the group');
    assert.equal((await call(null, 'POST', '/api/chats/all', { action: 'delete', confirm: 'delete' })).status, 401, 'signed in only');
  });

  it('Save to Photos is saved on the account', async () => {
    const me = await newAccount('Photos Owner');
    assert.equal((await call(me, 'PATCH', '/api/me/chat-settings', { saveToPhotos: true })).status, 200);
    assert.equal((await call(me, 'GET', '/api/me/chat-settings')).json.settings.saveToPhotos, true);
    assert.equal((await call(me, 'PATCH', '/api/me/chat-settings', { saveToPhotos: 'yes' })).status, 400);
  });

  it('Decline from the call notification: only with the call\'s own token, only while it rings', async () => {
    const caller = await newAccount('Decline Caller');
    const receiver = await newAccount('Decline Receiver');
    const id = `dp_${Date.now().toString(36)}`;
    const created = await fetch(`${FS_APP}/calls?documentId=${id}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenFor(caller)}` }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries({ callerId: caller.uid, receiverId: receiver.uid, status: 'ringing', type: 'audio', callType: 'audio', createdAt: Date.now() }).map(([k, v]) => [k, fsValue(v)])) }) });
    assert.equal(created.status, 200);
    assert.equal((await call(caller, 'POST', '/api/calls/sync', { ids: [id] })).status, 200);
    const token = crypto.createHmac('sha256', 'echat-test-call-push-secret').update(`${id}:${receiver.uid}`).digest('base64url');
    const decline = body => call(null, 'POST', `/api/calls/${id}/decline-push`, body);
    const wrong = await decline({ token: 'x'.repeat(43) });
    assert.equal(wrong.status, 403, `a wrong token is refused (${wrong.status} ${JSON.stringify(wrong.json)})`);
    assert.equal((await decline({})).status, 400);
    const other = crypto.createHmac('sha256', 'echat-test-call-push-secret').update(`${id}:${caller.uid}`).digest('base64url');
    assert.equal((await decline({ token: other })).status, 403, 'only the receiver\'s token');
    const ok = await decline({ token });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    const doc = (await (await fetch(`${FS_APP}/calls/${id}`, { headers: { authorization: 'Bearer owner' } })).json()).fields;
    assert.equal(doc.status.stringValue, 'declined'); assert.equal(doc.reason.stringValue, 'declined');
    assert.equal(doc.endedBy.stringValue, receiver.uid);
    const row = (await call(caller, 'GET', '/api/calls')).json.calls.find(item => item.id === id);
    assert.equal(row?.status, 'rejected', 'the caller sees it declined');
    assert.equal((await decline({ token })).json.already, true, 'only while it rings');
  });
});
