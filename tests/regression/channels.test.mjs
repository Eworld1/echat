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

  it('insights: followers and activity, for the owner and admins only', async () => {
    const owner = await newAccount('Insight Owner');
    const fan = await newAccount('Insight Fan');
    const fan2 = await newAccount('Insight Fan Two');
    const channel = await newChannel(owner);
    for (const person of [fan, fan2]) assert.equal((await call(person, 'POST', `/api/channels/${channel.id}/follow`)).status, 200);
    const post = (await call(owner, 'POST', `/api/channels/${channel.id}/posts`, { text: 'First update', media: [], clientId: `ins${Date.now().toString(36)}aa` })).json.post;
    assert.ok(post?.id);
    assert.ok((await call(fan, 'POST', `/api/channels/${channel.id}/posts/${post.id}/react`, { emoji: '👍' })).status < 300);
    const insights = await call(owner, 'GET', `/api/channels/${channel.id}/insights`);
    assert.equal(insights.status, 200, JSON.stringify(insights.json));
    assert.equal(insights.json.newFollowers7, insights.json.newFollowers30);
    assert.ok(insights.json.newFollowers7 >= 2, 'the two new followers');
    assert.equal(insights.json.updates7, 1);
    assert.equal(insights.json.reactions7, 1);
    assert.equal(insights.json.followers, (await call(owner, 'GET', `/api/channels/${channel.id}`)).json.channel.followerCount);
    assert.equal((await call(fan, 'GET', `/api/channels/${channel.id}/insights`)).status, 403, 'followers can\'t see insights');
    assert.equal((await call(null, 'GET', `/api/channels/${channel.id}/insights`)).status, 401);
  });

  it('the live connection answers pings (so phones can replace a dead connection)', async () => {
    const person = await newAccount('Ping Person');
    const socket = await openSocket(person);
    try {
      socket.ws.send(JSON.stringify({ type: 'ping' }));
      assert.ok(await waitFor(async () => socket.received.some(message => message.type === 'pong'), 5000), 'pong');
    } finally { socket.close(); }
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

  it('channel statuses: only owner / admins share, followers see them for 24 hours, separate from personal statuses', async () => {
    const owner = await newAccount('Status Owner');
    const helper = await newAccount('Status Admin');
    const fan = await newAccount('Status Fan');
    const stranger = await newAccount('Status Stranger');
    const channel = await newChannel(owner);
    const at = `/api/channels/${channel.id}/statuses`;
    for (const person of [helper, fan]) assert.ok((await call(person, 'POST', `/api/channels/${channel.id}/follow`)).status < 300);
    assert.equal((await call(owner, 'POST', `/api/channels/${channel.id}/admins`, { userId: helper.uid })).status, 200);

    // Only the owner and admins share; every input is checked.
    assert.equal((await call(fan, 'POST', at, { kind: 'text', text: 'I only follow' })).status, 403, 'followers can\'t');
    assert.equal((await call(stranger, 'POST', at, { kind: 'text', text: 'Not mine' })).status, 403, 'strangers can\'t');
    assert.equal((await call(null, 'POST', at, { kind: 'text', text: 'No login' })).status, 401);
    assert.equal((await call(owner, 'POST', at, { kind: 'audio', text: 'x' })).status, 400, 'photo, video or text only');
    assert.equal((await call(owner, 'POST', at, { kind: 'text', text: '   ' })).status, 400, 'empty text');
    assert.equal((await call(owner, 'POST', at, { kind: 'image', media: { url: 'http://insecure/x.jpg', kind: 'image' } })).status, 400, 'https uploads only');
    assert.equal((await call(owner, 'POST', at, { kind: 'video', media: photo })).status, 400, 'the file must be the kind chosen');
    assert.equal((await call(owner, 'POST', `/api/channels/nope-${Date.now()}/statuses`, { kind: 'text', text: 'x' })).status, 404);

    const socket = await openSocket(fan);
    const outsiderSocket = await openSocket(stranger);
    let textStatus;
    try {
      const sent = await call(owner, 'POST', at, { kind: 'text', text: 'Market opens at 9', background: '#1D4ED8', clientId: 'chanstatus-0001' });
      assert.equal(sent.status, 201, JSON.stringify(sent.json));
      textStatus = sent.json.status;
      assert.equal(textStatus.background, '#1D4ED8');
      assert.equal(textStatus.expiresAt - textStatus.createdAt, 24 * 3600_000, 'ends after 24 hours');
      assert.equal(textStatus.canDelete, true);
      await waitFor(() => socket.received.find(m => m.type === 'channel_status' && m.channelId === channel.id));
      assert.ok(!outsiderSocket.received.some(m => m.type === 'channel_status' && m.channelId === channel.id), 'people who don\'t follow get nothing');
      const again = await call(owner, 'POST', at, { kind: 'text', text: 'Market opens at 9', background: '#1D4ED8', clientId: 'chanstatus-0001' });
      assert.equal(again.status, 200, 'the same status sent twice');
      assert.equal(again.json.status.id, textStatus.id, 'is saved once');
    } finally { socket.close(); outsiderSocket.close(); }
    assert.equal((await call(owner, 'POST', at, { kind: 'text', text: 'Bad colour', background: 'red; drop' })).json.status.background, '#0B5C3F', 'unknown colours fall back to green');
    const picture = await call(helper, 'POST', at, { kind: 'image', text: 'New stock', media: photo });
    assert.equal(picture.status, 201, JSON.stringify(picture.json));

    // Followers see the channel's active statuses (oldest first, like a status row); strangers see nothing.
    const fanView = (await call(fan, 'GET', '/api/channels/statuses')).json.channels.find(group => group.channel.id === channel.id);
    assert.ok(fanView, 'the follower sees the channel');
    assert.deepEqual(fanView.statuses.map(status => status.text), ['Market opens at 9', 'Bad colour', 'New stock']);
    assert.equal(fanView.statuses[2].media.url, photo.url);
    assert.equal(fanView.statuses[0].canDelete, undefined, 'followers can\'t delete');
    assert.equal((await call(stranger, 'GET', '/api/channels/statuses')).json.channels.some(group => group.channel.id === channel.id), false, 'not followed: not shown');
    // Personal statuses are separate: nothing of this is a personal status.
    assert.equal(((await call(fan, 'GET', '/api/stories')).json || []).some(story => /Market opens|New stock/.test(story.text || '')), false);

    // Delete: an admin can't delete the owner's; the owner deletes anyone's; followers can't.
    assert.equal((await call(helper, 'DELETE', `${at}/${textStatus.id}`)).status, 403);
    assert.equal((await call(fan, 'DELETE', `${at}/${picture.json.status.id}`)).status, 403);
    assert.equal((await call(owner, 'DELETE', `${at}/${picture.json.status.id}`)).status, 200);
    assert.equal((await call(owner, 'DELETE', `${at}/${picture.json.status.id}`)).status, 404, 'already gone');
    const after = (await call(fan, 'GET', '/api/channels/statuses')).json.channels.find(group => group.channel.id === channel.id);
    assert.deepEqual(after.statuses.map(status => status.text), ['Market opens at 9', 'Bad colour']);

    // Unfollow: no more channel statuses from it.
    await call(fan, 'DELETE', `/api/channels/${channel.id}/follow`);
    assert.equal((await call(fan, 'GET', '/api/channels/statuses')).json.channels.some(group => group.channel.id === channel.id), false);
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

// Echat Chat > Settings > Channel reports: the Echat team reviews reports and decides (server/channels.ts).
describe('channel report management (Echat team)', () => {
  const notesOf = async person => { const list = (await call(person, 'GET', '/api/notifications')).json; return Array.isArray(list) ? list : list.notifications || []; };
  const reviewedNotes = async person => (await notesOf(person)).filter(n => /has reviewed it/.test(n.message || ''));
  const reportsFor = async (team, filter) => (await call(team, 'GET', `/api/admin/channels/reports?filter=${filter}`)).json;
  const act = (team, reportId, action, note) => call(team, 'POST', `/api/admin/channels/reports/${encodeURIComponent(reportId)}/action`, { action, ...(note ? { note } : {}) });

  it('only the Echat team can see or act on reports (checked on the server)', async () => {
    const normal = await newAccount('Normal Person');
    assert.equal((await call(normal, 'GET', '/api/admin/channels/reports?filter=all')).status, 403);
    assert.equal((await call(normal, 'GET', '/api/admin/channels/reports/count')).status, 403);
    assert.equal((await call(normal, 'POST', '/api/admin/channels/reports/rep_x/action', { action: 'dismiss' })).status, 403);
    assert.equal((await call(null, 'GET', '/api/admin/channels/reports/count')).status, 401);
  });

  it('a channel report and an update report show with everything the team needs; filters; badge count; no duplicates', async () => {
    const owner = await newAccount('Report Owner');
    const fan1 = await newAccount('Reporter One');
    const fan2 = await newAccount('Reporter Two');
    const channel = await newChannel(owner, { name: `Shady Deals ${Date.now().toString(36)}` });
    const post = (await call(owner, 'POST', `/api/channels/${channel.id}/posts`, { text: 'Send me Le 500 to win a phone' })).json.post;
    const team = await platformAdmin();
    const countBefore = (await call(team, 'GET', '/api/admin/channels/reports/count')).json.new;
    assert.equal((await call(fan1, 'POST', `/api/channels/${channel.id}/report`, { reason: 'impersonation', note: 'Pretends to be Orange' })).status, 201);
    assert.equal((await call(fan2, 'POST', `/api/channels/${channel.id}/report`, { reason: 'scam', postId: post.id, note: 'Asks for money' })).status, 201);
    assert.equal((await call(fan2, 'POST', `/api/channels/${channel.id}/report`, { reason: 'spam', postId: post.id })).json.already, true, 'no duplicate while it is open');
    assert.equal((await call(team, 'GET', '/api/admin/channels/reports/count')).json.new, countBefore + 2, 'badge count');

    const fresh = await reportsFor(team, 'new');
    const ours = fresh.reports.filter(r => r.channel.id === channel.id);
    assert.equal(ours.length, 2);
    assert.ok(fresh.reports.every((r, i, list) => i === 0 || list[i - 1].createdAt >= r.createdAt), 'newest first');
    const channelReport = ours.find(r => r.kind === 'channel');
    const postReport = ours.find(r => r.kind === 'post');
    assert.equal(channelReport.channel.name, channel.name);
    assert.equal(channelReport.channel.owner.name, 'Report Owner');
    assert.equal(channelReport.reporter.name, 'Reporter One');
    assert.equal(channelReport.reason, 'impersonation');
    assert.equal(channelReport.note, 'Pretends to be Orange');
    assert.equal(channelReport.status, 'new');
    assert.ok(channelReport.createdAt > 0);
    assert.equal(postReport.snapshot, 'Send me Le 500 to win a phone', 'the reported update');
    assert.equal(postReport.postState, 'live');
    assert.equal(fresh.counts.new >= 2, true);

    // Dismiss the channel report: handled, reporter told once, never again.
    let res = await act(team, channelReport.id, 'dismiss');
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.report.status, 'handled');
    assert.equal(res.json.report.outcome, 'dismiss');
    assert.equal(res.json.report.handledBy.id, team.uid);
    assert.equal(res.json.report.history[0].action, 'dismiss');
    assert.equal(res.json.report.history[0].admin.id, team.uid, 'who did it is recorded');
    assert.equal((await act(team, channelReport.id, 'dismiss')).status, 400, 'already handled');
    await reportsFor(team, 'handled'); // the admin comes back to it
    assert.equal((await reviewedNotes(fan1)).length, 1, 'reporter told "reviewed" exactly once');
    assert.ok(!(await reviewedNotes(fan1))[0].message.match(/dismiss|warn|suspend|remov|delet/i), 'never what was decided');

    // Filters.
    const handled = await reportsFor(team, 'handled');
    assert.ok(handled.reports.some(r => r.id === channelReport.id) && !handled.reports.some(r => r.id === postReport.id));
    const newOnes = await reportsFor(team, 'new');
    assert.ok(!newOnes.reports.some(r => r.id === channelReport.id) && newOnes.reports.some(r => r.id === postReport.id));
    const all = await reportsFor(team, 'all');
    assert.ok(all.reports.some(r => r.id === channelReport.id) && all.reports.some(r => r.id === postReport.id));

    // Delete the reported update: gone for everyone, owner told why, reporter told "reviewed".
    res = await act(team, postReport.id, 'delete_post');
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.report.postState, 'deleted');
    assert.equal(res.json.report.snapshot, 'Send me Le 500 to win a phone', 'the record keeps what it said');
    assert.equal((await postsOf(fan1, channel.id)).posts.length, 0, 'deleted for everyone');
    assert.ok((await notesOf(owner)).some(n => /removed an update/.test(n.message)), 'owner told');
    assert.equal((await reviewedNotes(fan2)).length, 1);
    assert.equal((await act(team, postReport.id, 'delete_post')).status, 400, 'already deleted');

    // After it was handled, reporting again is a new report (the old one stays in the history).
    assert.equal((await call(fan1, 'POST', `/api/channels/${channel.id}/report`, { reason: 'spam' })).status, 201);
    const again = (await reportsFor(team, 'all')).reports.filter(r => r.channel.id === channel.id && r.kind === 'channel');
    assert.equal(again.length, 2, 'both reports kept');
  });

  it('warn the owner (official warning with a note), suspend, and remove a channel', async () => {
    const owner = await newAccount('Warned Owner');
    const fan = await newAccount('Careful Fan');
    const other = await newAccount('Second Fan');
    const channel = await newChannel(owner, { name: `Warn Me ${Date.now().toString(36)}` });
    const team = await platformAdmin();
    await call(fan, 'POST', `/api/channels/${channel.id}/follow`);
    await call(fan, 'POST', `/api/channels/${channel.id}/report`, { reason: 'false_information' });
    let report = (await reportsFor(team, 'new')).reports.find(r => r.channel.id === channel.id);
    let res = await act(team, report.id, 'warn', 'Stop posting fake exam results');
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.report.outcome, 'warn');
    assert.equal(res.json.report.channel.warnings, 1);
    const warning = (await notesOf(owner)).find(n => /Official warning/.test(n.message));
    assert.ok(warning, 'owner warned');
    assert.match(warning.message, /false information/);
    assert.match(warning.message, /Stop posting fake exam results/);
    assert.ok(!(await reviewedNotes(fan))[0].message.includes('warning'), 'reporter not told the punishment');

    // Suspend: every open report about the channel is answered; followers can't see updates.
    await call(fan, 'POST', `/api/channels/${channel.id}/report`, { reason: 'scam' });
    await call(other, 'POST', `/api/channels/${channel.id}/report`, { reason: 'scam' });
    report = (await reportsFor(team, 'new')).reports.find(r => r.channel.id === channel.id);
    res = await act(team, report.id, 'suspend');
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.report.channel.status, 'suspended');
    assert.ok(!(await reportsFor(team, 'new')).reports.some(r => r.channel.id === channel.id), 'all its open reports handled');
    assert.equal((await reviewedNotes(other)).length, 1, 'the other reporter told too');
    assert.equal((await call(owner, 'POST', `/api/channels/${channel.id}/posts`, { text: 'Still here?' })).status, 423, 'suspended channels cannot post');
    assert.ok((await notesOf(owner)).some(n => /was suspended/.test(n.message)));
    assert.equal((await act(team, report.id, 'suspend')).status, 400, 'already suspended');

    // Remove for good (allowed on a handled report too); nobody can open it; the history stays.
    res = await act(team, report.id, 'remove');
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.report.channel.status, 'deleted');
    assert.equal((await call(owner, 'GET', `/api/channels/${channel.id}`)).status, 404);
    assert.equal((await call(fan, 'GET', `/api/channels/${channel.id}`)).status, 404);
    assert.ok((await notesOf(owner)).some(n => /was removed/.test(n.message)));
    assert.equal((await reviewedNotes(fan)).filter(n => n.message.includes(channel.name)).length, 2, 'one "reviewed" per report, no repeats');
    const history = (await reportsFor(team, 'all')).reports.find(r => r.id === report.id).history.map(h => h.action);
    assert.deepEqual(history, ['remove', 'suspend'], 'every decision recorded, newest first');
    assert.equal((await act(team, report.id, 'warn')).status, 400, 'nothing more on a removed channel');
    assert.equal((await act(team, report.id, 'explode')).status, 400, 'unknown action');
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
