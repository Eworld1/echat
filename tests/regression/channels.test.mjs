// Echat Channels (Echat Chat > Updates): create, follow, updates, reactions, admins, reports, moderation (server/channels.ts).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, openSocket, platformAdmin, waitFor } from '../harness/client.mjs';

let made = 0;
const newChannel = async (owner, extra = {}) => {
  made += 1;
  const res = await call(owner, 'POST', '/api/channels', { name: `Freetown News ${made}`, description: 'Daily news', ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.channel;
};
const postsOf = async (person, id, query = '') => (await call(person, 'GET', `/api/channels/${id}/posts${query}`)).json;
const photo = { url: 'https://res.cloudinary.com/demo/image/upload/sample.jpg', kind: 'image' };

describe('channels', () => {
  it('create: owner, clean name, rules for names and photos, sign-in needed', async () => {
    const owner = await newAccount('Channel Owner');
    const res = await call(owner, 'POST', '/api/channels', { name: '  Salone   Music\u0007 ', description: 'Line one\r\n\r\n\r\n\r\nLine two', photo: photo.url });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const channel = res.json.channel;
    assert.equal(channel.name, 'Salone Music', 'spaces and control characters cleaned');
    assert.equal(channel.description, 'Line one\n\nLine two', 'at most one empty line');
    assert.equal(channel.role, 'owner');
    assert.equal(channel.following, true, 'the owner follows their own channel');
    assert.equal(channel.followerCount, 1);
    assert.deepEqual(channel.admins, []);

    assert.equal((await call(owner, 'POST', '/api/channels', { name: 'ab' })).status, 400, 'too short');
    assert.equal((await call(owner, 'POST', '/api/channels', { name: 'Visit www.spam.com' })).status, 400, 'no links in names');
    assert.equal((await call(owner, 'POST', '/api/channels', { name: 'Official Echat News' })).status, 400, 'only the team may use Echat');
    assert.equal((await call(owner, 'POST', '/api/channels', { name: 'Good name', photo: 'javascript:alert(1)' })).status, 400, 'bad photo link');
    assert.equal((await call(null, 'POST', '/api/channels', { name: 'No login' })).status, 401);
    assert.equal((await call(null, 'GET', '/api/channels/mine')).status, 401);
    const team = await platformAdmin();
    assert.equal((await call(team, 'POST', '/api/channels', { name: 'Echat Updates' })).status, 201, 'the Echat team may');
  });

  it('only 3 new channels a day per person', async () => {
    const owner = await newAccount('Busy Owner');
    for (let i = 0; i < 3; i++) await newChannel(owner);
    const fourth = await call(owner, 'POST', '/api/channels', { name: 'One too many' });
    assert.equal(fourth.status, 429, JSON.stringify(fourth.json));
  });

  it('discover, search, follow, unfollow, counts, notifications, unread', async () => {
    const owner = await newAccount('Discover Owner');
    const fan = await newAccount('Discover Fan');
    const channel = await newChannel(owner, { name: 'Kenema Football Live' });
    const found = (await call(fan, 'GET', '/api/channels/discover?q=football')).json.channels;
    assert.ok(found.some(c => c.id === channel.id), 'found by search');
    assert.ok(!(await call(fan, 'GET', '/api/channels/discover?q=zzzznotthere')).json.channels.length);
    const regexSafe = await call(fan, 'GET', '/api/channels/discover?q=' + encodeURIComponent('(.*'));
    assert.equal(regexSafe.status, 200, 'search text is not a pattern');

    const seen = (await call(fan, 'GET', `/api/channels/${channel.id}`)).json.channel;
    assert.equal(seen.role, null);
    assert.equal(seen.following, false);
    assert.equal(seen.admins, undefined, 'followers don\'t see the admin list');

    const followed = await call(fan, 'POST', `/api/channels/${channel.id}/follow`);
    assert.equal(followed.status, 200, JSON.stringify(followed.json));
    assert.equal(followed.json.channel.followerCount, 2);
    assert.equal((await call(fan, 'POST', `/api/channels/${channel.id}/follow`)).json.channel.followerCount, 2, 'following twice counts once');
    assert.ok((await call(fan, 'GET', '/api/channels/mine')).json.channels.some(c => c.id === channel.id));

    assert.equal((await call(fan, 'PATCH', `/api/channels/${channel.id}/notifications`, { notify: 'loud' })).status, 400);
    assert.equal((await call(fan, 'PATCH', `/api/channels/${channel.id}/notifications`, { notify: 'muted' })).json.channel.notify, 'muted');

    await call(owner, 'POST', `/api/channels/${channel.id}/posts`, { text: 'Kick-off at 4' });
    await call(owner, 'POST', `/api/channels/${channel.id}/posts`, { text: 'Goal!' });
    const mine = (await call(fan, 'GET', '/api/channels/mine')).json.channels.find(c => c.id === channel.id);
    assert.equal(mine.unread, 2);
    assert.equal(mine.lastPostPreview, 'Goal!');
    await call(fan, 'POST', `/api/channels/${channel.id}/seen`);
    assert.equal((await call(fan, 'GET', '/api/channels/mine')).json.channels.find(c => c.id === channel.id).unread, 0);

    assert.equal((await call(owner, 'DELETE', `/api/channels/${channel.id}/follow`)).status, 400, 'the owner can\'t unfollow');
    const left = await call(fan, 'DELETE', `/api/channels/${channel.id}/follow`);
    assert.equal(left.json.channel.followerCount, 1);
    assert.ok(!(await call(fan, 'GET', '/api/channels/mine')).json.channels.some(c => c.id === channel.id));
  });

  it('updates: only owner / admins post, media checks, no doubles, live to followers, pages', async () => {
    const owner = await newAccount('Post Owner');
    const fan = await newAccount('Post Fan');
    const stranger = await newAccount('Post Stranger');
    const channel = await newChannel(owner);
    await call(fan, 'POST', `/api/channels/${channel.id}/follow`);

    assert.equal((await call(fan, 'POST', `/api/channels/${channel.id}/posts`, { text: 'I am not admin' })).status, 403);
    assert.equal((await call(owner, 'POST', `/api/channels/${channel.id}/posts`, {})).status, 400, 'empty update');
    assert.equal((await call(owner, 'POST', `/api/channels/${channel.id}/posts`, { media: [{ url: 'http://insecure/x.jpg', kind: 'image' }] })).status, 400);
    assert.equal((await call(owner, 'POST', `/api/channels/${channel.id}/posts`, { media: [{ url: 'https://x.test/a.pdf', kind: 'document' }] })).status, 400, 'documents need a name');
    assert.equal((await call(owner, 'POST', `/api/channels/${channel.id}/posts`, { media: [{ url: 'https://x.test/a.exe', kind: 'program' }] })).status, 400);

    const socket = await openSocket(fan);
    const outsiderSocket = await openSocket(stranger);
    try {
      const sent = await call(owner, 'POST', `/api/channels/${channel.id}/posts`, {
        text: 'Hello followers', clientId: 'chantest-0001',
        media: [photo, { url: 'https://x.test/v.mp4', kind: 'video' }, { url: '/uploads/plan.pdf', kind: 'document', name: 'Plan.pdf', mimeType: 'application/pdf', size: 2048 }]
      });
      assert.equal(sent.status, 201, JSON.stringify(sent.json));
      assert.equal(sent.json.post.media.length, 3);
      assert.equal(sent.json.post.canEdit, true);
      const live = await waitFor(() => socket.received.find(m => m.type === 'channel_post' && m.post?.id === sent.json.post.id));
      assert.equal(live.post.text, 'Hello followers');
      assert.equal(live.post.author, undefined, 'followers don\'t see which admin posted');
      assert.ok(!outsiderSocket.received.some(m => m.type === 'channel_post' && m.channelId === channel.id), 'people who don\'t follow get nothing');

      const again = await call(owner, 'POST', `/api/channels/${channel.id}/posts`, { text: 'Hello followers', clientId: 'chantest-0001' });
      assert.equal(again.status, 200, 'the same queued update');
      assert.equal(again.json.post.id, sent.json.post.id, 'is saved once');
      assert.equal((await call(owner, 'POST', `/api/channels/${channel.id}/posts`, { text: 'Hello followers' })).status, 409, 'same words twice in a row');
    } finally { socket.close(); outsiderSocket.close(); }

    // Anyone signed in can read a public channel before following.
    const read = await postsOf(stranger, channel.id);
    assert.equal(read.posts.length, 1);
    assert.equal(read.posts[0].canEdit, undefined);

    // Owner and an admin share the 32 updates (one person can post 20 a minute).
    const helper = await newAccount('Post Admin');
    await call(helper, 'POST', `/api/channels/${channel.id}/follow`);
    assert.equal((await call(owner, 'POST', `/api/channels/${channel.id}/admins`, { userId: helper.uid })).status, 200);
    for (let i = 0; i < 32; i++) {
      const res = await call(i % 2 ? owner : helper, 'POST', `/api/channels/${channel.id}/posts`, { text: `Update number ${i}` });
      assert.equal(res.status, 201, JSON.stringify(res.json));
    }
    const first = await postsOf(fan, channel.id);
    assert.equal(first.posts.length, 30);
    assert.equal(first.hasMore, true);
    assert.equal(first.posts[0].text, 'Update number 31', 'newest first');
    const older = await postsOf(fan, channel.id, `?before=${first.posts[29].createdAt}`);
    assert.equal(older.posts.length, 3);
    assert.equal(older.hasMore, false);
    assert.equal((await call(fan, 'GET', `/api/channels/${channel.id}`)).json.channel.postCount, 33);
  });

  it('edit and delete: author edits, owner deletes anyone\'s, admins can\'t delete the owner\'s', async () => {
    const owner = await newAccount('Edit Owner');
    const helper = await newAccount('Edit Admin');
    const channel = await newChannel(owner);
    assert.equal((await call(owner, 'POST', `/api/channels/${channel.id}/admins`, { userId: helper.uid })).status, 400, 'must follow first');
    await call(helper, 'POST', `/api/channels/${channel.id}/follow`);
    const search = await call(owner, 'GET', `/api/channels/${channel.id}/followers?q=edit adm`);
    assert.deepEqual(search.json.people.map(p => p.id), [helper.uid], 'the owner finds a follower by name');
    assert.equal((await call(helper, 'GET', `/api/channels/${channel.id}/followers`)).status, 403, 'nobody else sees followers');
    const promoted = await call(owner, 'POST', `/api/channels/${channel.id}/admins`, { userId: helper.uid });
    assert.equal(promoted.status, 200, JSON.stringify(promoted.json));
    assert.deepEqual(promoted.json.channel.admins.map(a => a.id), [helper.uid]);
    assert.equal((await call(helper, 'POST', `/api/channels/${channel.id}/admins`, { userId: owner.uid })).status, 403, 'only the owner adds admins');

    const ownerPost = (await call(owner, 'POST', `/api/channels/${channel.id}/posts`, { text: 'From the owner' })).json.post;
    const helperPost = (await call(helper, 'POST', `/api/channels/${channel.id}/posts`, { text: 'From the admin' })).json.post;
    assert.equal(helperPost.author.id, helper.uid, 'admins see who posted');

    assert.equal((await call(owner, 'PATCH', `/api/channels/${channel.id}/posts/${helperPost.id}`, { text: 'Changed by owner' })).status, 403, 'only the author edits');
    const edited = await call(helper, 'PATCH', `/api/channels/${channel.id}/posts/${helperPost.id}`, { text: 'From the admin (fixed)' });
    assert.equal(edited.status, 200);
    assert.ok(edited.json.post.editedAt);
    assert.equal((await call(helper, 'DELETE', `/api/channels/${channel.id}/posts/${ownerPost.id}`)).status, 403);
    assert.equal((await call(owner, 'DELETE', `/api/channels/${channel.id}/posts/${helperPost.id}`)).status, 200);
    const left = (await postsOf(owner, channel.id)).posts;
    assert.deepEqual(left.map(p => p.id), [ownerPost.id]);
    assert.equal((await call(owner, 'GET', `/api/channels/${channel.id}`)).json.channel.lastPostPreview, 'From the owner');

    // Admins can change channel info; followers can't.
    assert.equal((await call(helper, 'PATCH', `/api/channels/${channel.id}`, { description: 'New description' })).json.channel.description, 'New description');
    const fan = await newAccount('Edit Fan');
    await call(fan, 'POST', `/api/channels/${channel.id}/follow`);
    assert.equal((await call(fan, 'PATCH', `/api/channels/${channel.id}`, { name: 'Taken over' })).status, 403);
    assert.equal((await call(helper, 'DELETE', `/api/channels/${channel.id}`)).status, 403, 'only the owner deletes the channel');

    // An admin can step down; then they can't post.
    assert.equal((await call(helper, 'DELETE', `/api/channels/${channel.id}/admins/${helper.uid}`)).status, 200);
    assert.equal((await call(helper, 'POST', `/api/channels/${channel.id}/posts`, { text: 'Still here?' })).status, 403);

    assert.equal((await call(owner, 'DELETE', `/api/channels/${channel.id}`)).status, 200);
    assert.equal((await call(fan, 'GET', `/api/channels/${channel.id}`)).status, 404, 'a deleted channel is gone');
    assert.ok(!(await call(fan, 'GET', '/api/channels/mine')).json.channels.some(c => c.id === channel.id));
  });

  it('reactions: followers only, one each, change and remove', async () => {
    const owner = await newAccount('React Owner');
    const fan = await newAccount('React Fan');
    const other = await newAccount('React Other');
    const channel = await newChannel(owner);
    const post = (await call(owner, 'POST', `/api/channels/${channel.id}/posts`, { text: 'React to this' })).json.post;
    assert.equal((await call(fan, 'POST', `/api/channels/${channel.id}/posts/${post.id}/react`, { emoji: '❤️' })).status, 403, 'follow first');
    await call(fan, 'POST', `/api/channels/${channel.id}/follow`);
    await call(other, 'POST', `/api/channels/${channel.id}/follow`);
    assert.equal((await call(fan, 'POST', `/api/channels/${channel.id}/posts/${post.id}/react`, { emoji: '<script>' })).status, 400);
    assert.deepEqual((await call(fan, 'POST', `/api/channels/${channel.id}/posts/${post.id}/react`, { emoji: '❤️' })).json, { reactions: { '❤️': 1 }, myReaction: '❤️' });
    assert.deepEqual((await call(other, 'POST', `/api/channels/${channel.id}/posts/${post.id}/react`, { emoji: '❤️' })).json.reactions, { '❤️': 2 });
    assert.deepEqual((await call(fan, 'POST', `/api/channels/${channel.id}/posts/${post.id}/react`, { emoji: '👍' })).json.reactions, { '❤️': 1, '👍': 1 }, 'changing keeps one reaction each');
    const listed = (await postsOf(fan, channel.id)).posts[0];
    assert.equal(listed.myReaction, '👍');
    assert.deepEqual(listed.reactions, { '❤️': 1, '👍': 1 });
    assert.deepEqual((await call(fan, 'POST', `/api/channels/${channel.id}/posts/${post.id}/react`, { emoji: '👍' })).json, { reactions: { '❤️': 1 }, myReaction: null }, 'same one again removes it');
  });

  it('blocking: a blocked person can\'t find or open the channel', async () => {
    const owner = await newAccount('Block Owner');
    const blocked = await newAccount('Blocked Person');
    const channel = await newChannel(owner, { name: 'Private Thoughts Daily' });
    assert.equal((await call(owner, 'POST', `/api/users/${blocked.uid}/block`, { blocked: true })).status, 200);
    assert.equal((await call(blocked, 'GET', `/api/channels/${channel.id}`)).status, 404);
    assert.equal((await call(blocked, 'POST', `/api/channels/${channel.id}/follow`)).status, 404);
    assert.ok(!(await call(blocked, 'GET', '/api/channels/discover?q=private thoughts')).json.channels.some(c => c.id === channel.id));
  });

  it('reports and Echat team moderation: hide an update, suspend and restore a channel', async () => {
    const owner = await newAccount('Mod Owner');
    const fan = await newAccount('Mod Fan');
    const channel = await newChannel(owner, { name: 'Moderated Channel' });
    await call(fan, 'POST', `/api/channels/${channel.id}/follow`);
    const post = (await call(owner, 'POST', `/api/channels/${channel.id}/posts`, { text: 'Bad update' })).json.post;

    assert.equal((await call(owner, 'POST', `/api/channels/${channel.id}/report`, { reason: 'spam' })).status, 400, 'not your own channel');
    assert.equal((await call(fan, 'POST', `/api/channels/${channel.id}/report`, { reason: 'because' })).status, 400);
    assert.equal((await call(fan, 'POST', `/api/channels/${channel.id}/report`, { reason: 'scam', postId: post.id, note: 'Asks for money' })).status, 201);
    assert.equal((await call(fan, 'POST', `/api/channels/${channel.id}/report`, { reason: 'scam', postId: post.id })).json.already, true, 'one report per person');

    assert.equal((await call(fan, 'GET', '/api/admin/channels/reports')).status, 403);
    const team = await platformAdmin();
    const open = (await call(team, 'GET', '/api/admin/channels/reports')).json.reports;
    const report = open.find(r => r.channelId === channel.id && r.postId === post.id);
    assert.ok(report, 'the team sees the report');
    assert.equal(report.snapshot, 'Bad update', 'with what it said');

    assert.equal((await call(fan, 'POST', `/api/admin/channels/${channel.id}/posts/${post.id}/moderate`, { action: 'hide' })).status, 403);
    assert.equal((await call(team, 'POST', `/api/admin/channels/${channel.id}/posts/${post.id}/moderate`, { action: 'hide' })).status, 200);
    assert.equal((await postsOf(fan, channel.id)).posts.length, 0, 'hidden for everyone');
    assert.equal((await call(team, 'POST', `/api/admin/channels/${channel.id}/posts/${post.id}/moderate`, { action: 'restore' })).status, 200);
    assert.equal((await postsOf(fan, channel.id)).posts.length, 1, 'the team can bring it back');

    assert.equal((await call(team, 'POST', `/api/admin/channels/${channel.id}/moderate`, { action: 'suspend', reason: 'Scams' })).status, 200);
    assert.ok(!(await call(fan, 'GET', '/api/channels/discover?q=moderated channel')).json.channels.some(c => c.id === channel.id), 'not in search');
    const suspended = await postsOf(fan, channel.id);
    assert.equal(suspended.suspended, true);
    assert.equal(suspended.posts.length, 0, 'followers see no updates');
    assert.equal((await call(owner, 'POST', `/api/channels/${channel.id}/posts`, { text: 'Can I still post?' })).status, 423);
    assert.equal((await call(team, 'POST', `/api/admin/channels/${channel.id}/moderate`, { action: 'restore' })).status, 200);
    assert.equal((await postsOf(fan, channel.id)).posts.length, 1);

    assert.equal((await call(team, 'POST', `/api/admin/channels/reports/${report.id}/close`)).status, 200);
    assert.ok(!(await call(team, 'GET', '/api/admin/channels/reports')).json.reports.some(r => r.id === report.id));
  });
});

// The MongoDB store Channels uses in production (own collections + indexes). Brand-new database, dropped after.
describe('channel storage on MongoDB', () => {
  if (!process.env.ECHAT_TEST_MONGO_URI) { it('needs a test MongoDB', { skip: 'set ECHAT_TEST_MONGO_URI to a throw-away MongoDB to run this' }, () => {}); return; }
  it('own collections, indexes, ranges, search, counts', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { build } = await import('esbuild');
    const { RUN } = await import('../harness/stack.mjs');
    const bundle = path.join(RUN, `channel-store-${process.pid}.mjs`);
    await build({ stdin: { contents: "export { MongoDriver } from './server/mongoDriver.ts'; export { createStoreFactory, LearningConflictError } from './server/learning/store.ts';", resolveDir: path.resolve('.'), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'warning' });
    const { MongoDriver, createStoreFactory, LearningConflictError } = await import(bundle);
    const url = new URL(process.env.ECHAT_TEST_MONGO_URI);
    url.pathname = `/echat_chan_test_${Date.now().toString(36)}`;
    const driver = new MongoDriver(url.toString());
    await driver.connect();
    try {
      const store = createStoreFactory({ channelPosts: [{ key: { channelId: 1, state: 1, createdAt: -1 } }], channels: [{ key: { status: 1, followerCount: -1 } }] }, 'echat_', 'channels')({ mode: 'mongodb', database: () => driver.database() });
      const posts = store.collection('channelPosts');
      for (let i = 1; i <= 5; i++) await posts.insert({ id: `p${i}`, createdAt: 1000 + i, updatedAt: 0, channelId: 'c1', state: i === 3 ? 'deleted' : 'live', text: `t${i}` });
      await posts.insert({ id: 'px', createdAt: 1002, updatedAt: 0, channelId: 'c2', state: 'live', text: 'other' });
      await assert.rejects(() => posts.insert({ id: 'p1', createdAt: 1, updatedAt: 0, channelId: 'c1', state: 'live' }), LearningConflictError);
      const page = await posts.find({ channelId: 'c1', state: 'live' }, { sort: { field: 'createdAt', direction: -1 }, limit: 2, range: { field: 'createdAt', lt: 1005 } });
      assert.deepEqual(page.map(p => p.id), ['p4', 'p2'], 'older than a time, newest first, live only');
      assert.equal(await posts.count({ channelId: 'c1', state: 'live' }, { field: 'createdAt', gt: 1001 }), 3);
      const channels = store.collection('channels');
      await channels.insert({ id: 'c1', createdAt: 1, updatedAt: 1, status: 'active', followerCount: 3, nameLower: 'salone (music)' });
      assert.equal((await channels.find({ status: 'active' }, { contains: { field: 'nameLower', text: '(music' } })).length, 1, 'search text is literal');
      const names = (await driver.database().listCollections().toArray()).map(c => c.name).sort();
      assert.deepEqual(names, ['echat_channelPosts', 'echat_channels'], 'its own collections');
      const indexes = await driver.database().collection('echat_channelPosts').indexes();
      assert.ok(indexes.some(i => i.key.channelId === 1 && i.key.createdAt === -1), 'with the index');
    } finally {
      await driver.database().dropDatabase();
      await driver.close();
      fs.rmSync(bundle, { force: true });
    }
  });
});
