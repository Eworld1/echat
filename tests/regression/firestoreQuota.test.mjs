// Firestore daily read limit (free tier): background jobs read little, never re-read the same records,
// pause until the daily reset when the limit is used up (no retry storms), and come back by themselves.
// Runs against an in-memory stand-in for Firestore that counts every document read. Nothing leaves this computer.
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'esbuild';
import { RUN } from '../harness/stack.mjs';

const bundle = path.join(RUN, `firestore-quota-${process.pid}.mjs`);
await build({
  stdin: { contents: "export * from './server/firestoreGuard.ts'; export { deleteExpiredStoryViews, resetStoryCleanupMemory } from './server/storyViewCleanup.ts'; export { removeDuplicateProfilePhotoPostsIfDue } from './server/photoCleanup.ts'; export { startLiveNotifier } from './server/liveNotifier.ts'; export { startMarketListingsMirror } from './server/marketListings.ts';", resolveDir: path.resolve('.'), loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'warning'
});
const server = await import(bundle);

const QUOTA = Object.assign(new Error('8 RESOURCE_EXHAUSTED: Quota limit exceeded. Free daily read units per project (free tier database)'), { code: 8 });

/** In-memory Firestore (admin SDK shape) that counts reads like Firestore bills them: each document, min 1 per query. */
function fakeFirestore() {
  const data = new Map(); // collection -> Map(id -> fields)
  const stats = { reads: 0, deletes: 0, writes: 0, queries: [], listens: 0 };
  let exhausted = false;
  const col = name => { if (!data.has(name)) data.set(name, new Map()); return data.get(name); };
  const check = () => { if (exhausted) throw QUOTA; };
  const snapDoc = (name, id, fields) => ({ id, exists: Boolean(fields), ref: docRef(name, id), get: key => fields?.[key], data: () => fields && { ...fields } });
  function docRef(name, id) {
    return {
      id, _name: name,
      async get() { check(); stats.reads += 1; return snapDoc(name, id, col(name).get(id)); },
      async set(fields, options) { check(); stats.writes += 1; col(name).set(id, options?.merge ? { ...(col(name).get(id) || {}), ...fields } : { ...fields }); },
      collection: sub => queryOf(`${name}/${id}/${sub}`, [])
    };
  }
  function queryOf(name, filters, order = null, max = Infinity) {
    return {
      where: (field, op, value) => queryOf(name, [...filters, { field, op, value }], order, max),
      orderBy: (field, dir = 'asc') => queryOf(name, filters, { field, dir }, max),
      select: () => queryOf(name, filters, order, max),
      limit: n => queryOf(name, filters, order, n),
      doc: id => docRef(name, id),
      async get() {
        check();
        stats.queries.push({ name, filters: filters.map(f => `${f.field} ${f.op}`).join(' & ') });
        let docs = [...col(name).entries()].filter(([, fields]) => filters.every(({ field, op, value }) => {
          const v = fields[field];
          if (op === '==') return v === value;
          if (op === '<=') return v !== undefined && v <= value;
          if (op === '>') return v !== undefined && v > value;
          if (op === 'in') return value.includes(v);
          throw new Error(`op ${op}`);
        }));
        if (order) docs.sort((a, b) => (a[1][order.field] - b[1][order.field]) * (order.dir === 'desc' ? -1 : 1));
        docs = docs.slice(0, max);
        stats.reads += Math.max(1, docs.length);
        const list = docs.map(([id, fields]) => snapDoc(name, id, fields));
        return { docs: list, size: list.length, empty: !list.length };
      },
      onSnapshot(onNext, onError) {
        stats.listens += 1;
        let live = true;
        queueMicrotask(() => {
          if (!live) return;
          if (exhausted) return onError(QUOTA);
          stats.reads += Math.max(1, col(name).size);
          onNext({ docChanges: () => [...col(name).entries()].map(([id, fields]) => ({ doc: { id, data: () => fields } })) });
        });
        return () => { live = false; };
      }
    };
  }
  return {
    stats, data, col,
    exhaust(on = true) { exhausted = on; },
    collection: name => queryOf(name, []),
    batch() {
      const ops = [];
      return { delete: ref => ops.push(ref), async commit() { check(); for (const ref of ops) { col(ref._name).delete(ref.id); stats.deletes += 1; } } };
    }
  };
}

const HOUR = 3600_000;
const NOW = Date.UTC(2026, 11, 25, 12, 0, 0); // 25 Dec 2026, 12:00 UTC = 04:00 in California (winter time)

describe('Firestore quota: background jobs', () => {
  it('the daily reset is midnight US Pacific time (winter and summer time)', () => {
    assert.equal(new Date(server.nextQuotaReset(NOW)).toISOString(), '2026-12-26T08:00:00.000Z', 'winter: 00:00 PST = 08:00 UTC');
    assert.equal(new Date(server.nextQuotaReset(Date.UTC(2026, 6, 10, 12))).toISOString(), '2026-07-11T07:00:00.000Z', 'summer: 00:00 PDT = 07:00 UTC');
    assert.equal(new Date(server.nextQuotaReset(Date.UTC(2026, 11, 26, 7, 59))).toISOString(), '2026-12-26T08:00:00.000Z', 'one minute before the reset');
    assert.ok(server.isQuotaError(QUOTA) && server.isQuotaError({ code: 'resource-exhausted' }) && !server.isQuotaError(new Error('deadline exceeded')));
  });

  it('story view cleanup: never re-reads the same expired stories (the old job read 500 of them every 30 minutes)', async () => {
    server.resetStoryCleanupMemory();
    const fs = fakeFirestore();
    // 1000 stories that expired over the last weeks (they stay in Firestore), each with 2 old views without expiresAt.
    for (let i = 0; i < 1000; i++) {
      const expiresAt = NOW - 30 * 24 * HOUR + i * 30 * 60_000; // all expired (the last one ~9 days ago)
      fs.col('stories').set(`old${i}`, { expiresAt, authorId: 'a' });
      fs.col('storyViews').set(`old${i}_v1`, { storyId: `old${i}`, userId: 'v1' });
      fs.col('storyViews').set(`old${i}_v2`, { storyId: `old${i}`, userId: 'v2' });
    }
    // Live story: its views stay. New-style views carry expiresAt.
    fs.col('stories').set('live', { expiresAt: NOW + 5 * HOUR });
    fs.col('storyViews').set('live_v1', { storyId: 'live', expiresAt: NOW + 5 * HOUR });
    fs.col('storyViews').set('gone_v1', { storyId: 'gone', expiresAt: NOW - HOUR });

    // Catching up the old backlog: small batches, each run reads a bounded amount.
    const perRun = [];
    let runs = 0;
    while (fs.col('storyViews').size > 1 && runs < 40) {
      const before = fs.stats.reads;
      await server.deleteExpiredStoryViews(fs, NOW);
      perRun.push(fs.stats.reads - before);
      runs += 1;
    }
    assert.equal(fs.col('storyViews').size, 1, 'every expired view deleted');
    assert.ok(fs.col('storyViews').has('live_v1'), 'views of a story that is still up stay');
    assert.equal(fs.col('stories').size, 1001, 'no story deleted');
    assert.ok(Math.max(...perRun) <= 260, `each run reads at most ~260 documents (was ${Math.max(...perRun)})`);

    // Caught up: a later run reads almost nothing (the old job read 500+ every time).
    let before = fs.stats.reads;
    await server.deleteExpiredStoryViews(fs, NOW + HOUR);
    const caughtUp = fs.stats.reads - before;
    assert.ok(caughtUp <= 3, `a run with nothing new reads ${caughtUp} (at most 3)`);

    // A day of the new schedule (every 3 hours) with no new stories: tiny.
    before = fs.stats.reads;
    for (let h = 3; h <= 24; h += 3) await server.deleteExpiredStoryViews(fs, NOW + h * HOUR);
    const day = fs.stats.reads - before;
    assert.ok(day <= 30, `a quiet day costs ${day} reads (the old job: 48 runs × 500+ = 24,000+)`);

    // After a restart the bookmark is read back from Firestore: still no re-reading.
    server.resetStoryCleanupMemory();
    before = fs.stats.reads;
    await server.deleteExpiredStoryViews(fs, NOW + 25 * HOUR);
    assert.ok(fs.stats.reads - before <= 4, 'restart: bookmark read once, nothing re-read');

    // The live story expires: its views go on the next run.
    await server.deleteExpiredStoryViews(fs, NOW + 26 * HOUR);
    assert.equal(fs.col('storyViews').size, 0, 'views of the story that just expired are deleted');
  });

  it('profile-picture post cleanup: weekly at most, not on every restart', async () => {
    const fs = fakeFirestore();
    for (let i = 0; i < 50; i++) fs.col('posts').set(`pp_u${i % 10}_${i}`, { type: 'profile_picture_update', userId: `u${i % 10}`, createdAt: i });
    assert.equal(await server.removeDuplicateProfilePhotoPostsIfDue(fs, NOW), 40, 'older picture posts removed, newest kept');
    assert.equal(fs.col('posts').size, 10);
    for (let restart = 1; restart <= 5; restart++) {
      const before = fs.stats.reads;
      assert.equal(await server.removeDuplicateProfilePhotoPostsIfDue(fs, NOW + restart * HOUR), null, 'not due again');
      assert.equal(fs.stats.reads - before, 1, 'a restart only reads the one "last run" record');
    }
    assert.equal(await server.removeDuplicateProfilePhotoPostsIfDue(fs, NOW + 8 * 24 * HOUR), 0, 'runs again after a week');
  });

  it('quota used up: jobs pause until the daily reset, no retries meanwhile, one run at a time, then resume', async () => {
    mock.timers.enable({ apis: ['Date'], now: NOW });
    try {
      const guard = new server.QuotaGuard(() => 0.5);
      const log = { warn: () => {} };
      let calls = 0;
      const failing = async () => { calls += 1; throw QUOTA; };
      assert.equal(await guard.run('Stories', failing, log), null);
      assert.ok(guard.isPaused(), 'paused');
      const resumes = guard.resumesAt();
      assert.ok(resumes >= server.nextQuotaReset(NOW) + 2 * 60_000 && resumes <= server.nextQuotaReset(NOW) + 15 * 60_000, 'until the reset + a few minutes');
      // Every timer firing until then: the job isn't even started (no Firestore calls at all).
      for (let i = 0; i < 40; i++) { mock.timers.tick(30 * 60_000); if (Date.now() >= resumes) break; await guard.run('Stories', failing, log); await guard.run('Photos', failing, log); }
      assert.equal(calls, 1, 'no retries before the reset, for any job');

      // After the reset, still refused: back off 15 min, then 30, 60 … (never a tight loop).
      mock.timers.setTime(resumes + 1);
      await guard.run('Stories', failing, log);
      const first = guard.resumesAt() - Date.now();
      mock.timers.setTime(guard.resumesAt() + 1);
      await guard.run('Stories', failing, log);
      const second = guard.resumesAt() - Date.now();
      assert.ok(first >= 15 * 60_000 && second >= 30 * 60_000 && second > first, `backs off (${Math.round(first / 60_000)} min, then ${Math.round(second / 60_000)} min)`);
      assert.equal(calls, 3);

      // Firestore works again: jobs run normally.
      mock.timers.setTime(guard.resumesAt() + 1);
      assert.equal(await guard.run('Stories', async () => 7, log), 7);
      assert.ok(!guard.isPaused());
      // One run at a time: a timer firing while the job is still busy is skipped.
      let release;
      const slow = guard.run('Stories', () => new Promise(resolve => { release = resolve; }), log);
      assert.equal(await guard.run('Stories', async () => 'second', log), null, 'not run twice at once');
      release(1);
      assert.equal(await slow, 1);
    } finally { mock.timers.reset(); }
  });

  it('live notifications listener: quota error → listens again after the reset (not in a loop), then works', async () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW });
    const warn = console.warn; console.warn = () => {};
    try {
      const fs = fakeFirestore();
      fs.exhaust(true);
      const guard = new server.QuotaGuard(() => 0);
      const stop = server.startLiveNotifier({ firestore: fs, lookupUser: () => undefined, isBlockedBetween: () => false, getAllNotifications: () => [], addNotification: n => n, save: () => {}, push: () => {}, guard });
      await new Promise(resolve => queueMicrotask(resolve));
      await Promise.resolve();
      assert.equal(fs.stats.listens, 1);
      assert.ok(guard.isPaused(), 'the quota error pauses background jobs too');
      mock.timers.tick(6 * HOUR);
      assert.equal(fs.stats.listens, 1, 'no new listener before the reset');
      fs.exhaust(false);
      mock.timers.tick(server.nextQuotaReset(NOW) - Date.now() + 20 * 60_000);
      await new Promise(resolve => queueMicrotask(resolve));
      await Promise.resolve();
      assert.equal(fs.stats.listens, 2, 'listening again after the reset');
      assert.ok(!guard.isPaused(), 'working again');
      stop();
    } finally { console.warn = warn; mock.timers.reset(); }
  });
});

describe('Firestore quota: on the phone (services/firestoreQuota)', () => {
  it('a listener that hits the limit is not restarted until the reset, then backs off; working again clears the notice', async () => {
    const store = new Map();
    const events = [];
    globalThis.localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
    globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW });
    globalThis.window = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id), dispatchEvent: e => events.push(e.type), addEventListener() {}, removeEventListener() {} };
    try {
      const file = path.join(RUN, `firestore-quota-app-${process.pid}.mjs`);
      await build({ entryPoints: ['src/services/firestoreQuota.ts'], bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: file, logLevel: 'warning' });
      const app = await import(file);
      let starts = 0; let fail; let live;
      const stop = app.keepListening((onFail, onLive) => { starts += 1; fail = onFail; live = onLive; return () => {}; });
      assert.equal(starts, 1);
      fail({ code: 'resource-exhausted', message: 'Quota limit exceeded' });
      assert.ok(app.firestoreQuotaPaused(), 'the phone remembers the limit is used up');
      mock.timers.tick(6 * HOUR);
      assert.equal(starts, 1, 'no restart before the reset');
      mock.timers.tick(app.nextQuotaReset(NOW) - Date.now() + 16 * 60_000);
      assert.equal(starts, 2, 'started again after the reset');
      fail({ code: 'resource-exhausted' });
      mock.timers.tick(14 * 60_000);
      assert.equal(starts, 2, 'still refused: waits at least 15 minutes');
      mock.timers.tick(6 * 60_000);
      assert.equal(starts, 3, 'then tries again');
      live();
      assert.ok(!app.firestoreQuotaPaused(), 'a real answer from Firestore clears it');
      // Another error (not the limit): left to the caller, no automatic restart.
      fail({ code: 'permission-denied' });
      mock.timers.tick(24 * HOUR);
      assert.equal(starts, 3);
      stop();

      // App opened while the phone already knows the limit is used up: the listener waits for the reset.
      app.reportFirestoreQuota();
      let later = 0;
      const stop2 = app.keepListening(() => { later += 1; return () => {}; });
      assert.equal(later, 0, 'not started while the limit is known to be used up');
      mock.timers.tick(app.nextQuotaReset(Date.now()) - Date.now() + 16 * 60_000);
      assert.equal(later, 1, 'started after the reset');
      stop2();
      assert.ok(events.includes('echat:firestore-quota'), 'Home is told (notice on / off)');
    } finally {
      mock.timers.reset();
      delete globalThis.window; delete globalThis.document; delete globalThis.localStorage;
    }
  });
});

describe('Marketplace listings: one server copy instead of a Firestore listener per phone', () => {
  it('reads each listing once, serves any number of phones, announces real changes only, survives the daily limit', async () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW });
    try {
      // Stand-in for the admin SDK listener: we push snapshots / errors by hand and count documents read.
      let listeners = 0; let push; let fail; let reads = 0;
      const firestore = { collection: () => ({ onSnapshot(next, error) { listeners += 1; push = changes => { reads += changes.length; next({ docChanges: () => changes }); }; fail = error; return () => {}; } }) };
      const change = (type, id, data) => ({ type, doc: { id, data: () => data } });
      const announced = [];
      const guard = new server.QuotaGuard(() => 0);
      const mirror = server.startMarketListingsMirror({ firestore, guard, announce: v => announced.push(v), log: { info() {}, warn() {} }, announceDelayMs: 1000 });
      assert.equal(mirror.ready(), false);
      push([
        change('added', 'a', { title: 'Old chair', sellerId: 's1', status: 'active', createdAt: 1 }),
        change('added', 'b', { title: 'Boosted bike', sellerId: 's2', status: 'active', createdAt: 2, bumpedAt: 50 }),
        change('added', 'c', { title: 'Hidden lamp', sellerId: 's3', status: 'hidden', createdAt: 3 }),
        change('added', 'd', { title: 'Sold phone', sellerId: 's1', status: 'sold', createdAt: 4 })
      ]);
      assert.ok(mirror.ready());
      for (let phone = 0; phone < 1000; phone++) mirror.list([`viewer${phone}`]);
      assert.equal(reads, 4, '1000 phones opening Marketplace: still 4 Firestore reads in total');
      assert.deepEqual(mirror.list(['someone']).map(item => item.id), ['b', 'd', 'a'], 'boosted first, others\' hidden left out, sold kept');
      assert.deepEqual(mirror.list(['s3']).map(item => item.id), ['b', 'd', 'c', 'a'], 'the seller sees their hidden listing');

      // A view counter going up: kept, but nobody is told to reload.
      push([change('modified', 'a', { title: 'Old chair', sellerId: 's1', status: 'active', createdAt: 1, views: 9, updatedAt: 5 })]);
      mock.timers.tick(5000);
      assert.equal(announced.length, 0, 'views alone: no reload for everyone');
      assert.equal(mirror.list(['x']).find(item => item.id === 'a').views, 9);
      // A real change (sold): open apps are told, once, a moment later (several changes = one message).
      push([change('modified', 'b', { title: 'Boosted bike', sellerId: 's2', status: 'sold', createdAt: 2, bumpedAt: 50 })]);
      push([change('removed', 'd', {})]);
      mock.timers.tick(1500);
      assert.equal(announced.length, 1, 'one message for two changes');
      // A write the server made itself is in the list at once.
      mirror.apply('e', { title: 'New table', sellerId: 's4', status: 'active', createdAt: 60 });
      assert.equal(mirror.list(['x'])[0].id, 'e', 'new listing at the top straight away');

      // Daily limit used up: the list stays, the listener waits for the reset, then comes back.
      fail(Object.assign(new Error('RESOURCE_EXHAUSTED: Quota limit exceeded'), { code: 8 }));
      assert.ok(guard.isPaused());
      assert.ok(mirror.ready() && mirror.list(['x']).length === 3, 'the last list is still served');
      mock.timers.tick(6 * HOUR);
      assert.equal(listeners, 1, 'no new listener before the reset');
      mock.timers.tick(server.nextQuotaReset(NOW) - Date.now() + 20 * 60_000);
      assert.equal(listeners, 2, 'listening again after the reset');
      mirror.stop();
    } finally { mock.timers.reset(); }
  });
});
