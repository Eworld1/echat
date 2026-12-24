// One tap = one post: the app's own post id (a UUID) makes every retry the same post, on Home, in Groups and on Pages.
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { call, newAccount } from '../harness/client.mjs';

const hex = uuid => uuid.replace(/-/g, '');

describe('posts are saved once, whatever the network does', () => {
  let author, other;
  before(async () => { author = await newAccount('Once Author'); other = await newAccount('Once Other'); });

  it('the same post sent 5 times (slow network, taps, refresh) is saved once, under its own id', async () => {
    const clientPostId = randomUUID();
    const body = { content: `Only once ${clientPostId}`, privacy: 'public', clientPostId };
    const answers = await Promise.all([1, 2, 3, 4, 5].map(() => call(author, 'POST', '/api/posts', body)));
    answers.forEach(answer => assert.equal(answer.status, 200, JSON.stringify(answer.json)));
    const ids = new Set(answers.map(answer => answer.json.id));
    assert.deepEqual([...ids], [`post_${hex(clientPostId)}`], 'every answer is the same post');
    const again = await call(author, 'POST', '/api/posts', body);
    assert.equal(again.json.id, `post_${hex(clientPostId)}`, 'a retry later confirms the same post');
    const feed = (await call(author, 'GET', '/api/posts')).json.posts;
    assert.equal(feed.filter(post => post.content === body.content).length, 1, 'one post in the feed');
  });

  it('someone else can never take over or overwrite that post', async () => {
    const clientPostId = randomUUID();
    const mine = await call(author, 'POST', '/api/posts', { content: 'Mine only', clientPostId });
    assert.equal(mine.status, 200);
    const theirs = await call(other, 'POST', '/api/posts', { content: 'Hijack', clientPostId });
    assert.equal(theirs.status, 409);
    assert.equal((await call(author, 'GET', `/api/posts/${mine.json.id}`)).json.content ?? (await call(author, 'GET', `/api/posts/${mine.json.id}`)).json.post?.content, 'Mine only');
  });

  it('a deleted post does not come back when a late retry arrives', async () => {
    const clientPostId = randomUUID();
    const made = await call(author, 'POST', '/api/posts', { content: 'Delete me', clientPostId });
    assert.equal((await call(author, 'DELETE', `/api/posts/${made.json.id}`)).status, 200);
    const late = await call(author, 'POST', '/api/posts', { content: 'Delete me', clientPostId });
    assert.equal(late.status, 410);
    assert.equal(late.json.code, 'deleted');
    assert.equal((await call(author, 'GET', `/api/posts/${made.json.id}`)).status, 404);
  });

  it('posts without an id (older app versions) still work as before', async () => {
    const first = await call(author, 'POST', '/api/posts', { content: 'Old app post' });
    const second = await call(author, 'POST', '/api/posts', { content: 'Old app post' });
    assert.equal(first.status, 200);
    assert.notEqual(first.json.id, second.json.id);
  });

  it('a bad id is ignored (a new id is made), never trusted', async () => {
    const answer = await call(author, 'POST', '/api/posts', { content: 'Odd id', clientPostId: '../../etc' });
    assert.equal(answer.status, 200);
    assert.match(answer.json.id, /^post_[0-9a-f]{12}$/);
  });

  it('group and Page posts: the same id twice is one post', async () => {
    const group = (await call(author, 'POST', '/api/groups', { name: `Once Group ${Date.now()}`, privacy: 'public', description: 'tests' })).json;
    const groupId = group.id || group.group?.id;
    const groupPostId = randomUUID();
    const g1 = await call(author, 'POST', `/api/groups/${groupId}/posts`, { content: 'Group once', clientPostId: groupPostId });
    const g2 = await call(author, 'POST', `/api/groups/${groupId}/posts`, { content: 'Group once', clientPostId: groupPostId });
    assert.equal(g1.status, 201, JSON.stringify(g1.json));
    assert.equal(g2.status, 201);
    assert.equal(g1.json.id, `gpost_${hex(groupPostId)}`);
    assert.equal(g2.json.id, g1.json.id);
    const groupNow = (await call(author, 'GET', `/api/groups/${groupId}`)).json;
    assert.equal((groupNow.posts || groupNow.group?.posts || []).filter(post => post.content === 'Group once').length, 1);

    const page = (await call(author, 'POST', '/api/pages', { name: `Once Page ${Date.now()}`, category: 'Community', description: 'tests' })).json;
    const pageId = page.id || page.page?.id;
    const pagePostId = randomUUID();
    const p1 = await call(author, 'POST', `/api/pages/${pageId}/posts`, { content: 'Page once', clientPostId: pagePostId });
    const p2 = await call(author, 'POST', `/api/pages/${pageId}/posts`, { content: 'Page once', clientPostId: pagePostId });
    assert.equal(p1.status, 201, JSON.stringify(p1.json));
    assert.equal(p2.json.id, p1.json.id);
    assert.equal(p1.json.id, `ppost_${hex(pagePostId)}`);
    // Deleted, then a late retry: stays deleted.
    assert.equal((await call(author, 'DELETE', `/api/pages/${pageId}/posts/${p1.json.id}`)).status, 200);
    assert.equal((await call(author, 'POST', `/api/pages/${pageId}/posts`, { content: 'Page once', clientPostId: pagePostId })).status, 410);
  });
});

describe('deleting is safe to repeat (the phone retries deletes until the server confirms)', () => {
  it('deleting twice is fine; someone else still can\'t delete your post', async () => {
    const owner = await newAccount('Delete Owner');
    const stranger = await newAccount('Delete Stranger');
    const post = (await call(owner, 'POST', '/api/posts', { content: 'Delete me twice', privacy: 'public', clientPostId: randomUUID() })).json;
    assert.equal((await call(stranger, 'DELETE', `/api/posts/${post.id}`)).status, 403, 'not yours: refused');
    assert.equal((await call(owner, 'GET', `/api/posts/${post.id}`)).status, 200, 'still there');
    assert.equal((await call(owner, 'DELETE', `/api/posts/${post.id}`)).status, 200);
    const again = await call(owner, 'DELETE', `/api/posts/${post.id}`);
    assert.equal(again.status, 200, 'a repeat is done, not an error');
    assert.equal(again.json.alreadyDeleted, true);
    const other = (await call(owner, 'POST', '/api/posts', { content: 'Keep me', privacy: 'public' })).json;
    assert.equal((await call(owner, 'GET', `/api/posts/${other.id}`)).status, 200, 'nothing else was touched');
  });
});
