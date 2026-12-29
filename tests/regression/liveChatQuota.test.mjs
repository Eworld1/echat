// Echat Live chat (main Echat, server/liveChat.ts) when the Firestore free daily READ limit is used up (it ran out
// in production on 2026-12-07 and 2026-12-25). Writes still work then; reads are refused with RESOURCE_EXHAUSTED.
// Viewers must still be able to comment on a live that is on, and blocked / timed-out people must still be refused.
// Runs against an in-memory stand-in for Firestore that counts reads. Nothing leaves this computer.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'esbuild';
import { RUN } from '../harness/stack.mjs';

const bundle = path.join(RUN, `live-chat-${process.pid}.mjs`);
await build({ entryPoints: [path.resolve('server/liveChat.ts')], bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'warning' });
const { createLiveChat } = await import(bundle);
const reactionsBundle = path.join(RUN, `live-reactions-${process.pid}.mjs`);
await build({ entryPoints: [path.resolve('server/liveReactions.ts')], bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: reactionsBundle, logLevel: 'warning' });
const { createLiveReactions } = await import(reactionsBundle);

const QUOTA = Object.assign(new Error('8 RESOURCE_EXHAUSTED: Quota limit exceeded. Free daily read units per project (free tier database)'), { code: 8 });

/** In-memory Firestore (admin SDK shape, only what live chat uses). `readsRefused` = the daily read limit is used up. */
function fakeFirestore() {
  const data = new Map();
  const stats = { reads: 0, writes: 0 };
  const state = { readsRefused: false };
  const listeners = new Set(); // { name, push }
  const col = name => { if (!data.has(name)) data.set(name, new Map()); return data.get(name); };
  const read = n => { if (state.readsRefused) throw QUOTA; stats.reads += Math.max(1, n); };
  const snapDoc = (name, id) => { const fields = col(name).get(id); return { id, exists: Boolean(fields), get: key => fields?.[key], data: () => fields && { ...fields }, ref: docRef(name, id) }; };
  // Like Firestore: only listeners on the collection that changed hear about it.
  const notify = name => { for (const item of [...listeners]) if (item.name === name) item.push(); };
  function docRef(name, id) {
    return {
      id, _name: name,
      async get() { read(1); return snapDoc(name, id); },
      async create(fields) { if (col(name).has(id)) throw Object.assign(new Error('exists'), { code: 6 }); stats.writes += 1; col(name).set(id, { ...fields }); notify(name); },
      async set(fields) { stats.writes += 1; col(name).set(id, { ...fields }); notify(name); },
      async delete() { stats.writes += 1; col(name).delete(id); notify(name); },
      collection: sub => queryOf(`${name}/${id}/${sub}`, []),
      onSnapshot(next, fail) {
                const item = { name, push: () => { try { read(1); } catch (error) { listeners.delete(item); fail(error); return; } next(snapDoc(name, id)); } };
        listeners.add(item); queueMicrotask(item.push);
        return () => listeners.delete(item);
      }
    };
  }
  function queryOf(name, filters, order = null, max = Infinity) {
    const run = () => {
      let docs = [...col(name).entries()].filter(([, f]) => filters.every(({ field, value }) => f[field] === value));
      if (order) docs.sort((a, b) => (a[1][order.field] - b[1][order.field]) * (order.dir === 'desc' ? -1 : 1));
      return docs.slice(0, max).map(([id]) => snapDoc(name, id));
    };
    return {
      where: (field, op, value) => queryOf(name, [...filters, { field, op, value }], order, max),
      orderBy: (field, dir = 'asc') => queryOf(name, filters, { field, dir }, max),
      limit: n => queryOf(name, filters, order, n),
      doc: id => docRef(name, id),
      async get() { const docs = run(); read(docs.length); return { docs, size: docs.length, empty: !docs.length }; },
      onSnapshot(next, fail) {
        let seen = 0;
        const item = { name, push: () => {
          const docs = run();
          try { read(seen ? 1 : docs.length); } catch (error) { listeners.delete(item); fail(error); return; }
          seen += 1;
          next({ docs, size: docs.length, empty: !docs.length });
        } };
        listeners.add(item); queueMicrotask(item.push);
        return () => listeners.delete(item);
      }
    };
  }
  return {
    stats, state,
    collection: name => queryOf(name, []),
    async getAll(...refs) { read(refs.length); return refs.map(ref => snapDoc(ref._name, ref.id)); },
    put(name, id, fields) { col(name).set(id, { ...fields }); notify(name); }
  };
}

const limits = { minGapMs: 0, perMinute: 1000, hostMinGapMs: 0, hostPerMinute: 1000 };
const author = id => ({ ids: [id], name: `Person ${id}`, avatar: '', isAdmin: false });
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

describe('Echat Live chat when the Firestore daily read limit is used up', () => {
  it('viewers who never commented before can still comment on a live that is on; blocked and timed-out people are still refused', async () => {
    const fs = fakeFirestore();
    const told = [];
    const chat = createLiveChat({ firestore: fs, limits, isBlockedBetween: () => false, broadcast: message => told.push(message) });
    try {
      fs.put('liveStreams', 'live1', { hostId: 'host', isActive: true });
      fs.put('blocks', 'host_bad', { blockerId: 'host', blockedId: 'bad', createdAt: 1 });
      fs.put('liveTimeouts', 'live1_late', { streamId: 'live1', hostId: 'host', userId: 'late', expiresAt: Date.now() + 10 * 60_000 });
      // The live is being watched (the chat is open on the server) before the limit runs out.
      assert.equal((await chat.post('live1', author('early'), { text: 'Before the limit', clientId: 'early-comment-1' })).text, 'Before the limit');
      await settle();

      // The free daily reads are used up.
      fs.state.readsRefused = true;
      // A viewer commenting for the first time: saved, sent to everyone.
      const saved = await chat.post('live1', author('newcomer'), { text: 'Hello 👋 from a new viewer', clientId: 'newcomer-comment-1' });
      assert.equal(saved.text, 'Hello 👋 from a new viewer');
      assert.ok(told.some(m => m.type === 'live_comment' && m.comment.id === saved.id), 'sent to every screen');
      assert.ok((await chat.list('live1')).some(c => c.id === saved.id), 'in the list');
      // Blocked and timed-out people are still refused, from what the server already knows.
      await assert.rejects(chat.post('live1', author('bad'), { text: 'let me in', clientId: 'bad-comment-01' }), error => error.status === 403);
      await assert.rejects(chat.post('live1', author('late'), { text: 'me too', clientId: 'late-comment-01' }), error => error.status === 403 && error.code === 'timed-out');
    } finally { chat.close(); }
  });

  it('server restarted (or never opened this live) after the limit ran out: the chat carries on from the backup, and bans still apply', async () => {
    const fs = fakeFirestore();
    // The backup (MongoDB on the real server), in memory here.
    const lives = new Map(); const kept = new Map();
    const backup = {
      async saveLive(id, live) { lives.set(id, JSON.parse(JSON.stringify(live))); },
      async loadLive(id) { return lives.get(id) || null; },
      async saveComment(id, comment) { const list = kept.get(id) || []; if (!list.some(c => c.id === comment.id)) list.push(comment); kept.set(id, list); },
      async loadComments(id, max) { return (kept.get(id) || []).slice(-max).reverse(); }
    };
    const first = createLiveChat({ firestore: fs, limits, isBlockedBetween: () => false, broadcast: () => {}, backup });
    try {
      fs.put('liveStreams', 'live9', { hostId: 'host', isActive: true, room: { slowMode: 0 }, secretField: 'not copied' });
      fs.put('blocks', 'host_bad', { blockerId: 'host', blockedId: 'bad', createdAt: 1 });
      // The host opens the chat while Firestore still reads (the start of the live).
      await first.post('live9', { ...author('host') }, { text: 'Welcome everyone', clientId: 'host-welcome-01' });
      await settle();
      assert.equal(lives.get('live9')?.data.hostId, 'host', 'the live is copied to the backup');
      assert.equal(lives.get('live9')?.data.secretField, undefined, 'only what the chat needs is copied');
      assert.deepEqual(lives.get('live9')?.blocked, ['bad'], 'bans are copied too');
    } finally { first.close(); }

    // Reads used up, and the server restarted (nothing in memory).
    fs.state.readsRefused = true;
    const told = [];
    const second = createLiveChat({ firestore: fs, limits, isBlockedBetween: () => false, broadcast: message => told.push(message), backup });
    try {
      const listed = await second.list('live9');
      assert.ok(listed.some(c => c.text === 'Welcome everyone'), 'earlier comments come back from the backup');
      const saved = await second.post('live9', author('viewer'), { text: 'Hi from the iPhone', clientId: 'iphone-hello-01' });
      assert.ok(told.some(m => m.type === 'live_comment' && m.comment.id === saved.id), 'sent to the host and every viewer at once');
      await assert.rejects(second.post('live9', author('bad'), { text: 'let me in', clientId: 'bad-again-001' }), error => error.status === 403, 'a banned person is still refused');
    } finally { second.close(); }

    // A live the backup never saw: still a clear "unavailable" (never a guess).
    const third = createLiveChat({ firestore: fs, limits, isBlockedBetween: () => false, broadcast: () => {}, backup });
    try { await assert.rejects(third.post('unknown-live', author('v'), { text: 'hi', clientId: 'unknown-live-01' }), error => error.status === 503 && error.code === 'chat-unavailable'); }
    finally { third.close(); }
  });

  it('when Firestore also refuses to save a comment, the backup keeps it and it still reaches everyone', async () => {
    const fs = fakeFirestore();
    const kept = [];
    const backup = { async saveLive() {}, async loadLive() { return null; }, async saveComment(id, comment) { kept.push(comment); }, async loadComments() { return []; } };
    const told = [];
    const chat = createLiveChat({ firestore: fs, limits, isBlockedBetween: () => false, broadcast: message => told.push(message), backup });
    try {
      fs.put('liveStreams', 'liveW', { hostId: 'host', isActive: true });
      await chat.post('liveW', author('a'), { text: 'warm up', clientId: 'warm-up-00001' });
      await settle();
      // Writes refused from now on.
      const original = fs.collection;
      fs.collection = name => { const query = original(name); return { ...query, doc: id => { const ref = query.doc(id); return { ...ref, collection: sub => { const inner = ref.collection(sub); return { ...inner, doc: cid => ({ ...inner.doc(cid), create: async () => { throw Object.assign(new Error('8 RESOURCE_EXHAUSTED: write quota'), { code: 8 }); } }) }; } }; } }; };
      const saved = await chat.post('liveW', author('b'), { text: 'still works', clientId: 'write-refused-1' });
      assert.equal(saved.text, 'still works');
      assert.ok(kept.some(c => c.id === saved.id), 'kept in the backup');
      assert.ok(told.some(m => m.comment?.id === saved.id), 'sent to every screen');
      assert.ok((await chat.list('liveW')).some(c => c.id === saved.id), 'in the list');
    } finally { chat.close(); }
  });

  it('checking who may comment costs no reads per comment (one set of listeners per live)', async () => {
    const fs = fakeFirestore();
    const chat = createLiveChat({ firestore: fs, limits, isBlockedBetween: () => false, broadcast: () => {} });
    try {
      fs.put('liveStreams', 'live2', { hostId: 'host', isActive: true });
      await chat.post('live2', author('v0'), { text: 'first', clientId: 'reads-first-00' });
      await settle();
      const before = fs.stats.reads;
      for (let i = 1; i <= 20; i++) await chat.post('live2', author(`v${i}`), { text: `comment ${i}`, clientId: `reads-comment-${String(i).padStart(2, '0')}` });
      await settle();
      const used = fs.stats.reads - before;
      // Each new comment is read once by the server's one comments listener (Firestore bills that); nothing per viewer.
      assert.ok(used <= 22, `20 comments from 20 new viewers used ${used} reads`);
    } finally { chat.close(); }
  });

  it('limits: 2 s between comments and 30 a minute per viewer; one fast viewer never slows the others', async () => {
    let clock = 1_000_000;
    const fs = fakeFirestore();
    const chat = createLiveChat({ firestore: fs, limits: { minGapMs: 2000, perMinute: 30, hostMinGapMs: 500, hostPerMinute: 90 }, isBlockedBetween: () => false, broadcast: () => {}, now: () => clock });
    try {
      fs.put('liveStreams', 'live3', { hostId: 'host', isActive: true });
      await chat.post('live3', author('fan'), { text: 'one', clientId: 'limit-fan-0000' });
      await assert.rejects(chat.post('live3', author('fan'), { text: 'two', clientId: 'limit-fan-0001' }), error => error.status === 429 && /Wait 2s/.test(error.message));
      await chat.post('live3', author('other'), { text: 'not slowed', clientId: 'limit-other-00' });
    } finally { chat.close(); }
    // The 30-a-minute rule on its own (with 2 s between comments nobody can pass 30 anyway; checked with 1 s here).
    const fs2 = fakeFirestore();
    const quick = createLiveChat({ firestore: fs2, limits: { minGapMs: 1000, perMinute: 30, hostMinGapMs: 500, hostPerMinute: 90 }, isBlockedBetween: () => false, broadcast: () => {}, now: () => clock });
    try {
      fs2.put('liveStreams', 'live4', { hostId: 'host', isActive: true });
      for (let i = 0; i < 30; i++) { clock += 1000; await quick.post('live4', author('fan'), { text: `n${i}`, clientId: `minute-fan-${String(i).padStart(4, '0')}` }); }
      clock += 1000;
      await assert.rejects(quick.post('live4', author('fan'), { text: 'n30', clientId: 'minute-fan-0099' }), error => error.status === 429 && /30 comments this minute/.test(error.message));
      clock += 30_000;
      assert.equal((await quick.post('live4', author('fan'), { text: 'later', clientId: 'minute-fan-0100' })).text, 'later', 'fine once the minute moves on');
    } finally { chat.close(); }
  });

  it('hearts: one socket message per burst, never a database write per tap; the total is saved (and saved again after a failure)', async () => {
    const sent = []; const saved = []; let failNext = true;
    const reactions = createLiveReactions({
      broadcast: message => sent.push(message), batchMs: 30, persistMs: 60_000,
      persist: async (streamId, add) => { if (failNext) { failNext = false; throw new Error('quota'); } saved.push([streamId, add]); }
    });
    try {
      for (let i = 0; i < 10; i++) reactions.add('liveR', `u${i % 3}`, '❤️', 2);
      reactions.add('liveR', 'u0', 'not-an-emoji', 1);
      await settle(); await new Promise(resolve => setTimeout(resolve, 50));
      assert.equal(sent.length, 1, 'one message for the burst');
      assert.equal(sent[0].items.reduce((sum, item) => sum + item.count, 0), 21);
      assert.ok(sent[0].items.every(item => ['❤️'].includes(item.emoji)), 'unknown emoji becomes a heart');
      await reactions.saveNow();
      assert.deepEqual(saved, [], 'the first save failed');
      await reactions.saveNow();
      assert.deepEqual(saved, [['liveR', 21]], 'saved on the next try, nothing lost or doubled');
    } finally { reactions.close(); }
  });
});
