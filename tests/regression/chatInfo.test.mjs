// Echat Chat Contact info / Group info: starred messages, media summary, groups in common, reporting
// a person or a group (server/chatStars.ts, server/chatMedia.ts, server/chatGroups.ts, server.ts).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, sleep } from '../harness/client.mjs';

const CDN = 'https://res.cloudinary.com/demo/image/upload/v1/echat/chat';
const dm = (from, to, body) => call(from, 'POST', `/api/dm/${to.uid}`, body);
const star = (who, id, on = true) => call(who, 'PUT', `/api/chat-stars/${id}`, { on });
const starred = async (who, chat) => (await call(who, 'GET', `/api/chat-stars?chat=${chat}`)).json;
const newGroup = async (owner, members, name) => (await call(owner, 'POST', '/api/chat-groups', { name, memberIds: members.map(m => m.uid) })).json.group;

describe('contact and group info', () => {
  it('starred messages: private to me, per chat, only messages I can see, gone when deleted', async () => {
    const a = await newAccount('Star A');
    const b = await newAccount('Star B');
    const outsider = await newAccount('Star Outsider');
    const one = (await dm(a, b, { text: 'first star' })).json;
    await sleep(5);
    const two = (await dm(b, a, { text: 'second star' })).json;
    assert.equal((await star(a, one._id)).json.chat, `dm:${b.uid}`);
    await sleep(5);
    assert.equal((await star(a, two._id)).status, 200);
    assert.equal((await star(a, two._id)).status, 200, 'starring twice is fine');
    const list = await starred(a, `dm:${b.uid}`);
    assert.deepEqual(list.items.map(item => item.message.text), ['second star', 'first star'], 'newest star first, full messages');
    assert.equal((await starred(b, `dm:${a.uid}`)).items.length, 0, 'B never sees what A starred');
    assert.equal((await star(outsider, one._id)).status, 404, 'nobody outside the chat can star it');
    assert.equal((await call(null, 'PUT', `/api/chat-stars/${one._id}`, { on: true })).status, 401);
    assert.equal((await call(a, 'GET', '/api/chat-stars?chat=bad')).status, 400);
    // Unstar, and a message deleted for everyone drops out.
    assert.equal((await star(a, two._id, false)).json.starred, false);
    assert.deepEqual((await starred(a, `dm:${b.uid}`)).items.map(item => item.messageId), [one._id]);
    assert.equal((await call(a, 'POST', `/api/dm/message/${one._id}/delete`, { scope: 'everyone' })).status, 200);
    assert.equal((await starred(a, `dm:${b.uid}`)).items.length, 0);
    // Groups: stars are per group.
    const group = await newGroup(a, [b], 'Star Group');
    const g = (await call(b, 'POST', `/api/chat-groups/${group.id}/messages`, { text: 'group star' })).json;
    assert.equal((await star(a, g._id)).json.chat, `group:${group.id}`);
    assert.deepEqual((await starred(a, `group:${group.id}`)).items.map(item => item.message.text), ['group star']);
    assert.equal((await star(outsider, g._id)).status, 404);
  });

  it('media summary counts only this chat, for its members', async () => {
    const a = await newAccount('Sum A');
    const b = await newAccount('Sum B');
    const c = await newAccount('Sum C');
    await dm(a, b, { text: '', attachments: [{ url: `${CDN}/1.jpg`, name: '1.jpg', mimeType: 'image/jpeg', size: 10 }, { url: `${CDN}/2.jpg`, name: '2.jpg', mimeType: 'image/jpeg', size: 10 }] });
    await dm(b, a, { text: 'see https://a.echat.test/x and https://b.echat.test/y' });
    await dm(b, a, { text: '', attachments: [{ url: 'https://res.cloudinary.com/demo/raw/upload/v1/d.pdf', name: 'd.pdf', mimeType: 'application/pdf', size: 10 }] });
    await dm(a, c, { text: '', attachments: [{ url: `${CDN}/other.jpg`, name: 'other.jpg', mimeType: 'image/jpeg', size: 10 }] });
    const summary = (await call(b, 'GET', `/api/chat-media/summary?chat=dm:${a.uid}`)).json;
    assert.deepEqual(summary.counts, { media: 2, links: 2, docs: 1 });
    assert.deepEqual(summary.recent.map(item => item.name), ['1.jpg', '2.jpg']);
    assert.equal(summary.capped, false);
    assert.deepEqual((await call(c, 'GET', `/api/chat-media/summary?chat=dm:${a.uid}`)).json.counts, { media: 1, links: 0, docs: 0 }, 'C\'s chat with A has only its own photo');
    assert.equal((await call(null, 'GET', `/api/chat-media/summary?chat=dm:${a.uid}`)).status, 401);
  });

  it('groups in common, and reporting a person or a group', async () => {
    const a = await newAccount('Common A');
    const b = await newAccount('Common B');
    const c = await newAccount('Common C');
    const both = await newGroup(a, [b], 'Both of us');
    await newGroup(a, [c], 'Not B');
    const hidden = await newGroup(b, [c], 'B and C only');
    const common = (await call(a, 'GET', `/api/chat-groups/in-common/${b.uid}`)).json.groups;
    assert.deepEqual(common.map(group => group.name), ['Both of us']);
    assert.equal(common[0].memberCount, 2);
    assert.ok(!JSON.stringify(common).includes(hidden.id), 'groups I am not in never show');
    assert.deepEqual((await call(a, 'GET', `/api/chat-groups/in-common/${a.uid}`)).json.groups, []);
    // Report a person / a group: reaches the team, needs a reason, members only for groups.
    assert.equal((await call(a, 'POST', `/api/dm/report-user/${b.uid}`, { reason: '' })).status, 400);
    assert.equal((await call(a, 'POST', `/api/dm/report-user/${b.uid}`, { reason: 'Spam or scam' })).status, 201);
    assert.equal((await call(a, 'POST', `/api/dm/report-user/${a.uid}`, { reason: 'Spam or scam' })).status, 404, 'not yourself');
    assert.equal((await call(a, 'POST', `/api/chat-groups/${both.id}/report`, { reason: 'Hate speech' })).status, 201);
    assert.equal((await call(c, 'POST', `/api/chat-groups/${both.id}/report`, { reason: 'Hate speech' })).status, 404, 'only members can report a group');
  });
});
