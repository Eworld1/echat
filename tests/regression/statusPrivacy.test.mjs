// Echat Chat > Updates (Phase 1): Status privacy, close friends, allow sharing (reshare / forward), share to
// EWorld story, feed posts to a status or story, and the all-chats Starred / Events lists.
// server/statusPrivacy.ts, server.ts (/api/stories), server/chatStars.ts, server/chatEvents.ts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, openSocket, sleep, waitFor } from '../harness/client.mjs';

// App data (calls, stories): the app's own database (a named one when ECHAT_TEST_APP_DB is set).
const FS = `http://127.0.0.1:8085/v1/projects/demo-echat/databases/${encodeURIComponent(process.env.ECHAT_TEST_APP_DB || '(default)')}/documents`;
const CDN = 'https://res.cloudinary.com/demo/image/upload/v1/echat/stories';
const befriend = async (a, b) => {
  assert.ok((await call(a, 'POST', '/api/friends/request', { toUserId: b.uid })).status < 300);
  assert.ok((await call(b, 'POST', '/api/friends/accept', { fromUserId: a.uid })).status < 300);
};
const privacy = async (who, patch) => {
  const res = await call(who, 'PUT', '/api/status-privacy', patch);
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return res.json;
};
const status = async (who, text, extra = {}) => {
  const res = await call(who, 'POST', '/api/stories', { type: 'text', text, backgroundGradient: '#0B5C3F', surface: 'chat', ...extra });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return res.json;
};
const stories = async who => (await call(who, 'GET', '/api/stories')).json || [];
const sees = async (who, id) => (await stories(who)).some(story => story.id === id);
let n = 0;
const rid = () => `t${Date.now().toString(36)}${(n++).toString(36)}abcdef`;

/** Firestore value <-> plain value (emulator REST). */
const value = v => (Array.isArray(v) ? { arrayValue: { values: v.map(value) } } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { booleanValue: v } : v === null ? { nullValue: null } : typeof v === 'object' ? { mapValue: { fields: fields(v) } } : { stringValue: String(v) });
const fields = data => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, value(v)]));
const plain = f => {
  if (!f) return undefined;
  if ('stringValue' in f) return f.stringValue;
  if ('integerValue' in f) return Number(f.integerValue);
  if ('doubleValue' in f) return f.doubleValue;
  if ('booleanValue' in f) return f.booleanValue;
  if ('nullValue' in f) return null;
  if ('arrayValue' in f) return (f.arrayValue.values || []).map(plain);
  if ('mapValue' in f) return Object.fromEntries(Object.entries(f.mapValue.fields || {}).map(([k, v]) => [k, plain(v)]));
  return undefined;
};
const writeStory = async (id, data) => {
  const res = await fetch(`${FS}/stories/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: fields(data) }) });
  assert.equal(res.status, 200, await res.text());
};
const readStory = async id => {
  const res = await fetch(`${FS}/stories/${id}`, { headers: { authorization: 'Bearer owner' } });
  if (res.status !== 200) return null;
  const doc = await res.json();
  return Object.fromEntries(Object.entries(doc.fields || {}).map(([k, v]) => [k, plain(v)]));
};
const fireStory = (owner, viewers, extra = {}) => ({
  userId: owner.uid, userName: owner.name || 'Owner', userAvatar: '', mediaUrl: `${CDN}/one.jpg`, mediaType: 'image', coverUrl: `${CDN}/one.jpg`,
  stickers: [], allowedViewers: viewers.map(person => person.uid), views: 0, createdAt: Date.now(), expiresAt: Date.now() + 60 * 60_000, fromReelId: '',
  caption: 'Fire status', trimStart: 0, trimEnd: 0, speed: 1, filter: 'normal', overlays: [], effects: [], musicVolume: 0.8, originalVolume: 1, ...extra
});
const dmTexts = async (who, other) => ((await call(who, 'GET', `/api/dm/${other.uid}`)).json?.messages || (await call(who, 'GET', `/api/dm/${other.uid}`)).json || []);

describe('Updates: status privacy (Phase 1)', () => {
  it('My contacts, My contacts except, Only share with and Close friends decide who sees each NEW status; old ones keep their audience', async () => {
    const owner = await newAccount('Priv Owner');
    const a = await newAccount('Priv Ama');
    const b = await newAccount('Priv Bai');
    const c = await newAccount('Priv Chernor');
    const stranger = await newAccount('Priv Stranger');
    for (const friend of [a, b, c]) await befriend(owner, friend);

    // Defaults, saved on the account; only the owner gets the lists.
    const start = (await call(owner, 'GET', '/api/status-privacy')).json;
    assert.equal(start.audience, 'contacts');
    assert.equal(start.allowSharing, true);
    assert.equal(start.toEworld, true);
    assert.deepEqual(start.contacts.map(person => person.id).sort(), [a.uid, b.uid, c.uid].sort(), 'contacts = friends both ways (no strangers)');
    assert.equal((await call(null, 'GET', '/api/status-privacy')).status, 401);
    assert.equal((await call(null, 'PUT', '/api/status-privacy', { audience: 'only' })).status, 401);

    // Bad input is refused (only my contacts, real choices, at least one person for "Only share with").
    assert.equal((await call(owner, 'PUT', '/api/status-privacy', { except: [stranger.uid] })).status, 400, 'strangers can\'t be in a list');
    assert.equal((await call(owner, 'PUT', '/api/status-privacy', { audience: 'everyone' })).status, 400);
    assert.equal((await call(owner, 'PUT', '/api/status-privacy', { audience: 'only', only: [] })).status, 400, 'Only share with needs someone');
    assert.equal((await call(owner, 'PUT', '/api/status-privacy', { allowSharing: 'yes' })).status, 400);

    // My contacts.
    const s1 = await status(owner, 'For all my contacts');
    for (const friend of [a, b, c]) assert.equal(await sees(friend, s1.id), true);
    assert.equal(await sees(stranger, s1.id), false, 'not strangers');
    assert.equal(s1.allowedViewers, undefined, 'the audience list is never sent back');
    assert.ok(!(await stories(a)).some(story => 'allowedViewers' in story), 'nor to viewers');

    // My contacts except Bai.
    const saved = await privacy(owner, { audience: 'except', except: [b.uid] });
    assert.deepEqual(saved.except, [b.uid]);
    const s2 = await status(owner, 'Not for Bai');
    assert.equal(await sees(a, s2.id), true);
    assert.equal(await sees(c, s2.id), true);
    assert.equal(await sees(b, s2.id), false, 'excluded contact never sees it');
    assert.equal(await sees(b, s1.id), true, 'statuses shared before keep their audience');
    // ...even through the API directly.
    assert.equal((await call(b, 'POST', `/api/stories/${s2.id}/view`)).status, 404, 'excluded contact can\'t open it by id');
    assert.equal((await call(stranger, 'POST', `/api/stories/${s1.id}/view`)).status, 404, 'a stranger can\'t open it by id');
    assert.equal((await call(a, 'POST', `/api/stories/${s2.id}/view`)).status, 200);

    // Only share with Chernor.
    await privacy(owner, { audience: 'only', only: [c.uid] });
    const s3 = await status(owner, 'Only Chernor');
    assert.equal(await sees(c, s3.id), true);
    assert.equal(await sees(a, s3.id), false);
    assert.equal(await sees(b, s3.id), false);

    // Close friends: Ama only, marked as close friends.
    await privacy(owner, { closeFriends: [a.uid] });
    const s4 = await status(owner, 'Close friends only', { closeFriends: true });
    assert.equal(s4.closeFriends, true);
    const asAma = (await stories(a)).find(story => story.id === s4.id);
    assert.equal(asAma?.closeFriends, true, 'close-friends statuses are marked');
    assert.equal(await sees(c, s4.id), false);
    assert.equal(await sees(b, s4.id), false);

    // The audience the composer saves on Firestore statuses, worked out by the server.
    const aud = (await call(owner, 'GET', '/api/status-audience?surface=chat&closeFriends=1')).json;
    assert.equal(aud.audience, 'close_friends');
    assert.deepEqual(aud.viewers.sort(), [owner.uid, a.uid].sort());
    assert.deepEqual(aud.placements, ['chat', 'eworld'], 'EWorld story switch on: shows in both places');
    const plainAud = (await call(owner, 'GET', '/api/status-audience?surface=chat')).json;
    assert.deepEqual(plainAud.viewers.sort(), [owner.uid, c.uid].sort(), 'only share with Chernor');
    assert.equal((await call(owner, 'GET', '/api/status-audience?surface=eworld')).json.placements, null, 'EWorld stories show everywhere, as before');

    // Lists are private: other people never get them with the owner's profile.
    const profile = (await call(a, 'GET', `/api/users/${owner.uid}`)).json;
    assert.equal(JSON.stringify(profile).includes('closeFriends'), false, 'close friends list is private');
    assert.equal(JSON.stringify(profile).includes(c.uid) && JSON.stringify(profile).includes('"only"'), false);

    // Saved on the account: another device / a new login gets the same choices.
    const otherDevice = (await call(owner, 'GET', '/api/status-privacy', undefined, { device: 'second-phone-1' })).json;
    assert.equal(otherDevice.audience, 'only');
    assert.deepEqual(otherDevice.only, [c.uid]);
    assert.deepEqual(otherDevice.closeFriends, [a.uid]);

    // EWorld story switch off: Echat Chat only.
    await privacy(owner, { toEworld: false, audience: 'contacts' });
    const s5 = await status(owner, 'Chat only');
    assert.deepEqual(s5.placements, ['chat']);
    assert.deepEqual((await call(owner, 'GET', '/api/status-audience?surface=chat')).json.placements, ['chat']);

    // Security & Privacy > Status: Only Me still wins, and choosing here turns it off.
    assert.equal((await call(owner, 'PATCH', '/api/security/privacy', { setting: 'status', value: 'only_me' })).status, 200);
    assert.equal((await call(owner, 'GET', '/api/status-privacy')).json.onlyMe, true);
    const s6 = await status(owner, 'Only me now');
    assert.equal(await sees(a, s6.id), false);
    assert.equal(await sees(a, s1.id), false, 'Only Me is the off switch: older statuses are hidden too (as before)');
    assert.equal((await privacy(owner, { audience: 'contacts' })).onlyMe, false);
    assert.equal(await sees(a, s1.id), true, 'turning it off shows them again with their own audience');
  });

  it('Allow sharing: reshare and forward work when ON, are refused by the server when OFF (each status keeps its own choice)', async () => {
    const owner = await newAccount('Share Owner');
    const a = await newAccount('Share Ama');
    const b = await newAccount('Share Bai');
    const stranger = await newAccount('Share Stranger');
    await befriend(owner, a); await befriend(owner, b); await befriend(a, b);
    await privacy(owner, { audience: 'except', except: [b.uid] });
    const open = await status(owner, 'Share me');
    assert.equal(open.allowSharing, true);

    // Reshare (server status): Ama can; once per request id; Bai (excluded) and strangers can't.
    const req = rid();
    const first = await call(a, 'POST', '/api/statuses/reshare', { source: 'server', id: open.id, requestId: req });
    assert.equal(first.status, 201, JSON.stringify(first.json));
    const again = await call(a, 'POST', '/api/statuses/reshare', { source: 'server', id: open.id, requestId: req });
    assert.equal(again.json.id, first.json.id, 'a retry never makes a second status');
    const reshared = (await stories(b)).find(story => story.id === first.json.id);
    assert.ok(reshared, 'Ama\'s contacts see her reshare');
    assert.equal(reshared.resharedFrom.userId, owner.uid, 'the original owner is named');
    assert.equal((await call(b, 'POST', '/api/statuses/reshare', { source: 'server', id: open.id, requestId: rid() })).status, 404, 'excluded contact can\'t reshare');
    assert.equal((await call(stranger, 'POST', '/api/statuses/reshare', { source: 'server', id: open.id, requestId: rid() })).status, 404);
    assert.equal((await call(owner, 'POST', '/api/statuses/reshare', { source: 'server', id: open.id, requestId: rid() })).status, 400, 'not my own');
    assert.equal((await call(a, 'POST', '/api/statuses/reshare', { source: 'server', id: open.id })).status, 400, 'needs a request id');

    // Forward to a chat: goes through the normal send rules, says whose status it is.
    const fwd = await call(a, 'POST', '/api/statuses/forward', { source: 'server', id: open.id, requestId: rid(), to: [{ kind: 'dm', id: b.uid }] });
    assert.equal(fwd.status, 200, JSON.stringify(fwd.json));
    assert.equal(fwd.json.sent, 1);
    const inChat = await dmTexts(b, a);
    assert.ok(inChat.some(message => /Status from Share Owner/.test(message.text || '') && /Share me/.test(message.text || '')), 'Bai gets it as a message');
    assert.equal((await call(stranger, 'POST', '/api/statuses/forward', { source: 'server', id: open.id, requestId: rid(), to: [{ kind: 'dm', id: a.uid }] })).status, 404);
    assert.equal((await call(a, 'POST', '/api/statuses/forward', { source: 'server', id: open.id, to: [] })).status, 400);
    assert.equal((await call(a, 'POST', '/api/statuses/forward', { source: 'server', id: open.id, to: Array.from({ length: 6 }, () => ({ kind: 'dm', id: b.uid })) })).status, 400, 'up to 5 chats');

    // Sharing OFF: new statuses can't be reshared or forwarded by others (the server says no).
    await privacy(owner, { allowSharing: false });
    const closed = await status(owner, 'Do not share');
    assert.equal(closed.allowSharing, false);
    assert.equal((await call(a, 'POST', '/api/statuses/reshare', { source: 'server', id: closed.id, requestId: rid() })).status, 403);
    assert.equal((await call(a, 'POST', '/api/statuses/forward', { source: 'server', id: closed.id, requestId: rid(), to: [{ kind: 'dm', id: b.uid }] })).status, 403);
    assert.equal((await stories(a)).find(story => story.id === closed.id)?.allowSharing, false, 'the app hides the buttons');
    assert.equal((await call(a, 'POST', '/api/statuses/reshare', { source: 'server', id: open.id, requestId: rid() })).status, 201, 'the older status keeps sharing ON');
    // The owner can still forward their own.
    assert.equal((await call(owner, 'POST', '/api/statuses/forward', { source: 'server', id: closed.id, requestId: rid(), to: [{ kind: 'dm', id: a.uid }] })).json.sent, 1);
  });

  it('Firestore statuses (photos, videos, voice): reshare and forward are checked on the status itself', async () => {
    const owner = await newAccount('Fire Owner');
    const a = await newAccount('Fire Ama');
    const stranger = await newAccount('Fire Stranger');
    await befriend(owner, a);
    const id = `fs${Date.now().toString(36)}`;
    await writeStory(id, fireStory(owner, [owner, a], { allowSharing: true, placements: ['chat', 'eworld'] }));
    const res = await call(a, 'POST', '/api/statuses/reshare', { source: 'firestore', id, requestId: rid() });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const copy = await readStory(res.json.id);
    assert.equal(copy.userId, a.uid);
    assert.equal(copy.mediaUrl, `${CDN}/one.jpg`, 'same photo');
    assert.equal(copy.caption, 'Fire status', 'same caption');
    assert.equal(copy.resharedFrom.storyId, id);
    assert.ok(copy.allowedViewers.includes(owner.uid) && !copy.allowedViewers.includes(stranger.uid), 'Ama\'s own audience');
    assert.equal((await call(stranger, 'POST', '/api/statuses/reshare', { source: 'firestore', id, requestId: rid() })).status, 404, 'not in the audience');
    const fwd = await call(a, 'POST', '/api/statuses/forward', { source: 'firestore', id, requestId: rid(), to: [{ kind: 'dm', id: owner.uid }] });
    assert.equal(fwd.json.sent, 1, JSON.stringify(fwd.json));
    const got = (await dmTexts(owner, a)).find(message => /Status from Fire Owner/.test(message.text || ''));
    assert.equal(got?.attachments?.[0]?.url, `${CDN}/one.jpg`, 'the photo itself is forwarded');

    const closedId = `fsc${Date.now().toString(36)}`;
    await writeStory(closedId, fireStory(owner, [owner, a], { allowSharing: false }));
    assert.equal((await call(a, 'POST', '/api/statuses/reshare', { source: 'firestore', id: closedId, requestId: rid() })).status, 403);
    assert.equal((await call(a, 'POST', '/api/statuses/forward', { source: 'firestore', id: closedId, requestId: rid(), to: [{ kind: 'dm', id: owner.uid }] })).status, 403);
    const expiredId = `fse${Date.now().toString(36)}`;
    await writeStory(expiredId, fireStory(owner, [owner, a], { expiresAt: Date.now() - 1000 }));
    assert.equal((await call(a, 'POST', '/api/statuses/reshare', { source: 'firestore', id: expiredId, requestId: rid() })).status, 404, 'expired');
  });

  it('feed posts: share to EChat Chat status and to EWorld story, once, only when the post may be shared', async () => {
    const author = await newAccount('Post Author S');
    const sharer = await newAccount('Post Sharer S');
    const friend = await newAccount('Post Friend S');
    await befriend(author, sharer); await befriend(sharer, friend);
    const photo = (await call(author, 'POST', '/api/posts', { content: 'Sunset at Lumley', privacy: 'public', mediaUrls: [`${CDN}/sunset.jpg`], mediaType: 'image' })).json;
    const photoId = photo.id || photo.post?.id;
    const req = rid();
    const shared = await call(sharer, 'POST', '/api/statuses/share-post', { postId: photoId, target: 'chat', caption: 'Look!', requestId: req });
    assert.equal(shared.status, 201, JSON.stringify(shared.json));
    assert.equal(shared.json.source, 'firestore');
    const again = await call(sharer, 'POST', '/api/statuses/share-post', { postId: photoId, target: 'chat', caption: 'Look!', requestId: req });
    assert.equal(again.json.id, shared.json.id, 'tapping again after a lost answer makes no duplicate');
    const doc = await readStory(shared.json.id);
    assert.equal(doc.mediaUrl, `${CDN}/sunset.jpg`);
    assert.equal(doc.sharedPost.authorId, author.uid, 'original post attribution');
    assert.match(doc.caption, /Look!/);
    assert.match(doc.caption, /Sunset at Lumley/);
    assert.deepEqual(doc.placements, ['chat', 'eworld']);
    assert.ok(doc.allowedViewers.includes(friend.uid));
    // Share to EWorld story: its own status, EWorld only.
    const story = await call(sharer, 'POST', '/api/statuses/share-post', { postId: photoId, target: 'eworld', caption: '', requestId: rid() });
    assert.equal(story.status, 201);
    assert.notEqual(story.json.id, shared.json.id, 'the two options are separate');
    assert.deepEqual((await readStory(story.json.id)).placements, ['eworld']);
    // A text-only post becomes a text status.
    const words = (await call(author, 'POST', '/api/posts', { content: 'Words only post', privacy: 'public' })).json;
    const text = await call(sharer, 'POST', '/api/statuses/share-post', { postId: words.id || words.post?.id, target: 'chat', caption: '', requestId: rid() });
    assert.equal(text.json.source, 'server');
    const seen = (await stories(friend)).find(item => item.id === text.json.id);
    assert.equal(seen?.sharedPost?.authorId, author.uid);
    // Not shareable: friends-only posts of someone else, my own Only Me posts, unknown posts, no login.
    const friendsOnly = (await call(author, 'POST', '/api/posts', { content: 'Friends only', privacy: 'friends' })).json;
    assert.equal((await call(sharer, 'POST', '/api/statuses/share-post', { postId: friendsOnly.id || friendsOnly.post?.id, target: 'chat', requestId: rid() })).status, 403);
    const mine = (await call(sharer, 'POST', '/api/posts', { content: 'Secret', privacy: 'only_me' })).json;
    assert.equal((await call(sharer, 'POST', '/api/statuses/share-post', { postId: mine.id || mine.post?.id, target: 'chat', requestId: rid() })).status, 403);
    assert.equal((await call(sharer, 'POST', '/api/statuses/share-post', { postId: 'nope', target: 'chat', requestId: rid() })).status, 404);
    assert.equal((await call(null, 'POST', '/api/statuses/share-post', { postId: photoId, target: 'chat', requestId: rid() })).status, 401);
    assert.equal((await call(sharer, 'POST', '/api/statuses/share-post', { postId: photoId, target: 'facebook', requestId: rid() })).status, 400);
  });

  it('Starred (all chats) and Events (all chats): only my own, only chats I am in', async () => {
    const a = await newAccount('Menu Ama');
    const b = await newAccount('Menu Bai');
    const outsider = await newAccount('Menu Outsider');
    const one = (await call(a, 'POST', `/api/dm/${b.uid}`, { text: 'star me' })).json;
    const group = (await call(a, 'POST', '/api/chat-groups', { name: 'Menu Group', memberIds: [b.uid] })).json.group;
    await sleep(5);
    const two = (await call(b, 'POST', `/api/chat-groups/${group.id}/messages`, { text: 'group star' })).json;
    await call(a, 'PUT', `/api/chat-stars/${one._id}`, { on: true });
    await sleep(5);
    await call(a, 'PUT', `/api/chat-stars/${two._id}`, { on: true });
    const all = (await call(a, 'GET', '/api/chat-stars?all=1')).json;
    assert.deepEqual(all.items.map(item => item.message.text), ['group star', 'star me'], 'newest first, every chat');
    assert.deepEqual(all.items.map(item => item.chatName), ['Menu Group', 'Menu Bai']);
    assert.equal(all.items[0].chat, `group:${group.id}`);
    assert.equal((await call(b, 'GET', '/api/chat-stars?all=1')).json.items.length, 0, 'private to each person');
    assert.equal((await call(null, 'GET', '/api/chat-stars?all=1')).status, 401);

    const startAt = Date.now() + 2 * 24 * 60 * 60_000;
    const ev = (await call(a, 'POST', `/api/chat-groups/${group.id}/messages`, { event: { title: 'Menu Meetup', startAt } })).json;
    assert.ok(ev._id, JSON.stringify(ev));
    const dmEv = (await call(b, 'POST', `/api/dm/${a.uid}`, { event: { title: 'Menu Lunch', startAt: startAt + 60_000 } })).json;
    assert.ok(dmEv._id, JSON.stringify(dmEv));
    const list = (await call(a, 'GET', '/api/chat-events')).json;
    assert.deepEqual(list.items.map(item => item.event.title), ['Menu Meetup', 'Menu Lunch'], 'soonest first, groups and private chats');
    assert.equal(list.items[0].chat, `group:${group.id}`);
    assert.equal(list.items[1].chat, `dm:${b.uid}`);
    assert.equal((await call(b, 'GET', '/api/chat-events')).json.items.length, 2);
    assert.equal((await call(outsider, 'GET', '/api/chat-events')).json.items.length, 0, 'nobody else sees them');
    // Leaving the group: its event leaves my list.
    assert.ok((await call(b, 'POST', `/api/chat-groups/${group.id}/leave`)).status < 300);
    assert.deepEqual((await call(b, 'GET', '/api/chat-events')).json.items.map(item => item.event.title), ['Menu Lunch']);
  });

  it('Read all: every unread private chat and group is read, badges go to 0 on every device, nothing is deleted', async () => {
    const me = await newAccount('ReadAll Me');
    const b = await newAccount('ReadAll Bai');
    const c = await newAccount('ReadAll Chernor');
    const other = await newAccount('ReadAll Other');
    for (let i = 0; i < 3; i++) await call(b, 'POST', `/api/dm/${me.uid}`, { text: `From Bai ${i}` });
    await call(c, 'POST', `/api/dm/${me.uid}`, { text: 'From Chernor' });
    await call(b, 'POST', `/api/dm/${c.uid}`, { text: 'Bai to Chernor (not mine)' });
    const group = (await call(b, 'POST', '/api/chat-groups', { name: 'ReadAll Group', memberIds: [me.uid, c.uid] })).json.group;
    for (let i = 0; i < 2; i++) await call(c, 'POST', `/api/chat-groups/${group.id}/messages`, { text: `Group ${i}` });
    // Chernor turns read receipts off: he never learns his message was read.
    assert.equal((await call(c, 'PATCH', '/api/security/privacy', { setting: 'readReceipts', value: 'off' })).status, 200);
    const before = (await call(me, 'GET', '/api/unread')).json.messages;
    assert.ok(before >= 6, `unread before: ${before}`);
    const countMessages = async () => ((await call(me, 'GET', `/api/dm/${b.uid}`)).json.messages || (await call(me, 'GET', `/api/dm/${b.uid}`)).json).length;
    const bMessagesBefore = await countMessages();

    // Another of my devices is open (socket), and Bai is watching for blue ticks.
    const myOtherDevice = await openSocket(me);
    const baiSocket = await openSocket(b);
    const chernorSocket = await openSocket(c);
    try {
      assert.equal((await call(null, 'POST', '/api/chats/read-all', {})).status, 401);
      const res = await call(me, 'POST', '/api/chats/read-all', {});
      assert.equal(res.status, 200, JSON.stringify(res.json));
      assert.deepEqual(res.json, { chats: 2, groups: 1 }, 'Bai, Chernor and the group');
      assert.equal((await call(me, 'GET', '/api/unread')).json.messages, 0, 'badge is 0');
      const list = (await call(me, 'GET', '/api/dm/conversations')).json;
      const rows = Array.isArray(list) ? list : list.conversations || [];
      assert.ok(rows.length >= 2 && rows.every(row => row.unreadCount === 0), 'every private chat shows 0');
      assert.ok((await call(me, 'GET', '/api/chat-groups')).json.groups.every(row => row.unreadCount === 0), 'every group shows 0');
      assert.equal(await countMessages(), bMessagesBefore, 'no message was deleted');
      assert.ok(await waitFor(async () => myOtherDevice.received.some(m => m.type === 'chats_read_all') && myOtherDevice.received.some(m => m.type === 'unread_counts' && m.messages === 0), 5000), 'my other device clears its list and badge');
      assert.ok(await waitFor(async () => baiSocket.received.some(m => m.type === 'direct_messages_read' && m.readerId === me.uid), 5000), 'Bai sees blue ticks (receipts on)');
      // Read receipts off for Chernor: his messages are read for me, but he is not told.
      await sleep(800);
      assert.equal(chernorSocket.received.some(m => m.type === 'direct_messages_read' && m.readerId === me.uid), false, 'Chernor (receipts off) gets no blue ticks');
      // Nothing else changed: Bai's chat with Chernor is still unread for Chernor.
      assert.ok((await call(c, 'GET', '/api/unread')).json.messages >= 1, 'other people\'s unread messages are untouched');
      assert.equal((await call(other, 'POST', '/api/chats/read-all', {})).json.chats, 0, 'nothing to read: fine');
      // Again: nothing left.
      assert.deepEqual((await call(me, 'POST', '/api/chats/read-all', {})).json, { chats: 0, groups: 0 });
    } finally { myOtherDevice.close(); baiSocket.close(); chernorSocket.close(); }
  });
});
