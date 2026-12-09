// eChat Learning module on its own: the on/off switch, permissions, input checks, limits, storage.
// Runs against JSON-file storage always, and against a real MongoDB too when ECHAT_TEST_MONGO_URI is set.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import express from 'express';
import { RUN } from '../harness/stack.mjs';

fs.mkdirSync(RUN, { recursive: true });
const bundle = path.join(RUN, 'learning-module.mjs');
await build({ stdin: { contents: "export * from './server/learning/routes.ts'; export * from './server/learning/permissions.ts'; export * from './server/learning/flags.ts'; export * from './server/learning/store.ts';", resolveDir: path.resolve(RUN, '../..'), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'warning' });
const L = await import(bundle);

describe('permissions', () => {
  const learner = { userId: 'u1', isPlatformAdmin: false };
  const admin = { userId: 'a1', isPlatformAdmin: true };
  it('roles are per course and only allow their own actions', () => {
    const published = role => ({ role, status: 'published' });
    assert.equal(L.can(learner, 'submission.create', published('learner')), true);
    assert.equal(L.can(learner, 'submissions.view_all', published('learner')), false, 'a learner never sees others\' work');
    assert.equal(L.can(learner, 'submissions.grade', published('teaching_assistant')), true);
    assert.equal(L.can(learner, 'materials.manage', published('teaching_assistant')), false);
    assert.equal(L.can(learner, 'course.edit', published('instructor')), true);
    assert.equal(L.can(learner, 'course.members.manage', published('instructor')), false);
    assert.equal(L.can(learner, 'course.delete', published('course_admin')), true);
    assert.equal(L.can(learner, 'course.view', { role: null, status: 'published' }), false, 'not a member');
  });
  it('drafts and suspended courses', () => {
    assert.equal(L.can(learner, 'course.view', { role: 'learner', status: 'draft' }), false, 'learners wait for publishing');
    assert.equal(L.can(learner, 'course.edit', { role: 'instructor', status: 'draft' }), true);
    assert.equal(L.can(learner, 'class.join', { role: 'learner', status: 'suspended' }), false);
    assert.equal(L.can(learner, 'course.view', { role: 'course_admin', status: 'suspended' }), true);
  });
  it('eChat platform admins moderate but can\'t open student work', () => {
    assert.equal(L.can(admin, 'course.moderate'), true);
    assert.equal(L.can(learner, 'course.moderate'), false);
    assert.equal(L.can(admin, 'submissions.view_all', { role: null, status: 'published' }), false);
    assert.equal(L.can(admin, 'grades.view_own', { role: null, status: 'published' }), false);
    assert.equal(L.can(admin, 'audit.view'), true);
    assert.equal(L.can(learner, 'audit.view'), false);
    assert.equal(L.can(null, 'learning.use'), false);
  });
  it('switch values', () => {
    assert.equal(L.learningMode(undefined), 'off');
    assert.equal(L.learningMode('nonsense'), 'off');
    assert.equal(L.learningMode('admins'), 'admins');
    assert.equal(L.learningMode('ON'), 'on');
    assert.equal(L.learningOpenFor('admins', { isPlatformAdmin: false }), false);
    assert.equal(L.learningOpenFor('admins', { isPlatformAdmin: true }), true);
    assert.equal(L.learningOpenFor('on', null), false, 'never for people who are not logged in');
  });
});

async function routeSuite(label, storageFor) {
  describe(`routes (${label})`, () => {
    let server, base, storage;
    const users = { ann: { id: 'ann', name: 'Ann Learner' }, bob: { id: 'bob', name: 'Bob Learner' }, boss: { id: 'boss', name: 'Platform Admin', admin: true } };
    before(async () => {
      storage = await storageFor();
      const app = express();
      app.use(express.json());
      L.registerLearningRoutes(app, {
        getAuthUser: req => users[req.get('x-test-user') || ''] || null,
        isPlatformAdmin: user => Boolean(user.admin),
        storage: () => storage.info
      });
      await new Promise(resolve => { server = app.listen(0, resolve); });
      base = `http://127.0.0.1:${server.address().port}/api/learning`;
    });
    after(async () => { server?.close(); await storage?.close?.(); delete process.env.LEARNING_ENABLED; });
    const req = async (who, method, pathname, body) => {
      const res = await fetch(base + pathname, { method, headers: { 'content-type': 'application/json', ...(who ? { 'x-test-user': who } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      return { status: res.status, json: await res.json().catch(() => null) };
    };

    it('off: hidden from everyone, including admins', async () => {
      process.env.LEARNING_ENABLED = 'off';
      assert.equal((await req('boss', 'GET', '/status')).json.enabled, false);
      const res = await req('boss', 'GET', '/dashboard');
      assert.equal(res.status, 404);
      assert.equal(res.json.code, 'learning-disabled');
    });
    it('admins: only platform admins', async () => {
      process.env.LEARNING_ENABLED = 'admins';
      assert.equal((await req('ann', 'GET', '/status')).json.enabled, false);
      assert.equal((await req('ann', 'GET', '/dashboard')).status, 404);
      assert.equal((await req('boss', 'GET', '/status')).json.enabled, true);
      assert.equal((await req('boss', 'GET', '/dashboard')).status, 200);
    });
    it('on: every signed-in person; not logged in = 401', async () => {
      process.env.LEARNING_ENABLED = 'on';
      assert.equal((await req('ann', 'GET', '/status')).json.enabled, true);
      assert.equal((await req(null, 'GET', '/status')).json.enabled, false);
      assert.equal((await req(null, 'GET', '/dashboard')).status, 401);
    });
    it('dashboard: real, empty sections and the person\'s own profile', async () => {
      const res = await req('ann', 'GET', '/dashboard');
      assert.equal(res.status, 200);
      assert.deepEqual(res.json.overview, { enrolledCourses: 0, upcomingClasses: 0, pendingAssignments: 0, completedCourses: 0 });
      assert.equal(res.json.profile.name, 'Ann Learner');
      assert.equal(res.json.profile.saved, false);
      assert.equal(res.json.isPlatformAdmin, false);
    });
    it('profile: saved, cleaned, validated, private to its owner', async () => {
      const saved = await req('ann', 'PUT', '/me', { headline: '  Learning‮ web\tdesign  ', bio: 'Line one\nLine two' });
      assert.equal(saved.status, 200);
      assert.equal(saved.json.profile.headline, 'Learning web design', 'hidden characters and extra spaces removed');
      assert.equal(saved.json.profile.bio, 'Line one\nLine two');
      assert.equal((await req('ann', 'GET', '/me')).json.profile.headline, 'Learning web design', 'still there when read again');
      assert.equal((await req('bob', 'GET', '/me')).json.profile.headline, '', 'Bob gets his own profile, not Ann\'s');
      assert.equal((await req('ann', 'PUT', '/me', { headline: 'x'.repeat(81) })).status, 400);
      assert.equal((await req('ann', 'PUT', '/me', { headline: { $gt: '' } })).status, 400, 'objects are refused (no database tricks)');
      assert.equal((await req('ann', 'PUT', '/me', {})).status, 400);
      assert.equal((await req('ann', 'PUT', '/me', { headline: '<script>alert(1)</script>' })).json.profile.headline, '<script>alert(1)</script>', 'stored as plain text (the app never renders it as HTML)');
    });
    it('notifications: only your own, mark read', async () => {
      const store = L.createStoreFactory()(storage.info).collection('notifications');
      const now = Date.now();
      for (const [id, userId] of [['n1', 'ann'], ['n2', 'ann'], ['n3', 'bob']]) await store.insert({ id: `${id}-${label}`, userId, kind: 'test', title: `Hello ${userId}`, body: '', link: '', read: false, createdAt: now, updatedAt: now });
      const dash = (await req('ann', 'GET', '/dashboard')).json;
      assert.equal(dash.notifications.length, 2);
      assert.equal(dash.unreadNotifications, 2);
      assert.ok(dash.notifications.every(item => item.title === 'Hello ann'));
      assert.equal((await req('ann', 'POST', '/notifications/read', { ids: [`n3-${label}`] })).json.changed, 0, 'can\'t touch Bob\'s');
      assert.equal((await req('ann', 'POST', '/notifications/read', {})).json.changed, 2);
      assert.equal((await req('ann', 'GET', '/dashboard')).json.unreadNotifications, 0);
      assert.equal((await req('bob', 'GET', '/dashboard')).json.unreadNotifications, 1);
    });
    it('audit log: platform admins only', async () => {
      assert.equal((await req('ann', 'GET', '/admin/audit')).status, 403);
      assert.equal((await req('boss', 'GET', '/admin/audit')).status, 200);
    });
    it('too many changes: 429', async () => {
      let last;
      for (let i = 0; i < 31; i++) last = await req('bob', 'PUT', '/me', { headline: `try ${i}` });
      assert.equal(last.status, 429);
      assert.ok(last.json.retryAfter > 0);
      assert.equal((await req('bob', 'GET', '/dashboard')).status, 200, 'reading still works');
    });
    it('unknown Learning address: 404', async () => {
      assert.equal((await req('ann', 'GET', '/nothing-here')).status, 404);
    });
  });
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'learning-test-'));
await routeSuite('JSON files', async () => ({ info: { mode: 'local-file', dataDir: tmp }, close: () => fs.rmSync(tmp, { recursive: true, force: true }) }));

describe('storage down', () => {
  it('MongoDB configured but down: 503, nothing saved elsewhere', async () => {
    process.env.LEARNING_ENABLED = 'on';
    const app = express();
    app.use(express.json());
    L.registerLearningRoutes(app, { getAuthUser: () => ({ id: 'x', name: 'X' }), isPlatformAdmin: () => false, storage: () => ({ mode: 'unavailable' }) });
    const server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/learning/dashboard`);
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, 'learning-storage-unavailable');
    server.close();
    delete process.env.LEARNING_ENABLED;
  });
});

if (process.env.ECHAT_TEST_MONGO_URI) {
  const { MongoClient } = await import('mongodb');
  await routeSuite('MongoDB', async () => {
    const client = await MongoClient.connect(process.env.ECHAT_TEST_MONGO_URI);
    const db = client.db(`echat_learning_test_${Date.now()}`);
    return { info: { mode: 'mongodb', database: () => db }, close: async () => { await db.dropDatabase(); await client.close(); } };
  });
} else {
  describe('routes (MongoDB)', () => { it('needs a test MongoDB', { skip: 'set ECHAT_TEST_MONGO_URI to a throw-away MongoDB to run this' }, () => {}); });
}
