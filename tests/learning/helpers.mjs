// Builds the eChat Learning module (TypeScript) once and runs it in a small Express server for tests.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import express from 'express';
import { before as nodeBefore, after as nodeAfter } from 'node:test';
import { RUN } from '../harness/stack.mjs';

fs.mkdirSync(RUN, { recursive: true });
const bundle = path.join(RUN, `learning-module-${process.pid}.mjs`);
await build({ stdin: { contents: "export * from './server/learning/routes.ts'; export * from './server/learning/permissions.ts'; export * from './server/learning/flags.ts'; export * from './server/learning/store.ts'; export * from './server/learning/courses.ts'; export * from './server/learning/files.ts'; export * from './server/learning/materials.ts'; export * from './server/learning/assessments.ts'; export * from './server/learning/classes.ts'; export * from './server/learning/video.ts';", resolveDir: path.resolve(RUN, '../..'), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'warning' });
export const L = await import(bundle);
process.on('exit', () => { try { fs.unlinkSync(bundle); } catch { /* ignore */ } });

/** A test server with Learning on; people are chosen with the x-test-user header. */
/** Which storage the Learning tests use (shown in the test output). */
export const TEST_STORAGE = process.env.ECHAT_TEST_MONGO_URI ? 'MongoDB' : 'JSON files';

/**
 * Time limits for the test MongoDB. Without them one stalled call on a slow or dropped connection waits
 * forever and the whole test run hangs; with them it fails within a minute with a clear MongoDB error.
 * They're generous: on a slow home connection one call can take over 10 seconds.
 */
export const TEST_MONGO_OPTIONS = { serverSelectionTimeoutMS: 30_000, connectTimeoutMS: 30_000, socketTimeoutMS: 60_000 };

/** Longest a Learning test group may take before it fails instead of hanging (remote test DB). */
export const SUITE_TIMEOUT = 8 * 60_000;
/**
 * before/after with a time limit. A group's timeout doesn't cover its setup step on Node 20, so a setup
 * stuck on the database would otherwise hang the run; with a limit it fails and the cleanup still runs.
 */
export const before = fn => nodeBefore(fn, { timeout: 5 * 60_000 });
export const after = fn => nodeAfter(fn, { timeout: 2 * 60_000 });

export async function learningServer({ users, storage, mode = 'on', files = { r2: null, status: () => 'not-configured' }, video } = {}) {
  process.env.LEARNING_ENABLED = mode;
  // With ECHAT_TEST_MONGO_URI every Learning test runs on a real MongoDB: a brand-new database per test
  // server (echat_learning_test_…), dropped afterwards. Nothing else in that MongoDB is read or touched.
  let mongo = null;
  if (!storage && process.env.ECHAT_TEST_MONGO_URI) {
    const { MongoClient } = await import('mongodb');
    const client = await MongoClient.connect(process.env.ECHAT_TEST_MONGO_URI, TEST_MONGO_OPTIONS);
    const db = client.db(`echat_learning_test_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
    mongo = { client, db };
  }
  const tmp = storage || mongo ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'learning-test-'));
  const info = storage || (mongo ? { mode: 'mongodb', database: () => mongo.db } : { mode: 'local-file', dataDir: tmp });
  const app = express();
  app.use(express.json());
  L.registerLearningRoutes(app, {
    getAuthUser: req => users[req.get('x-test-user') || ''] || null,
    isPlatformAdmin: user => Boolean(user.admin),
    storage: () => info,
    lookupUser: id => users[id] || null,
    inviteSecret: 'test-secret',
    files,
    ...(video ? { video } : {})
  });
  const server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/learning`;
  const req = async (who, method, pathname, body) => {
    const res = await fetch(base + pathname, { method, headers: { 'content-type': 'application/json', ...(who ? { 'x-test-user': who } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  /** Upload raw bytes the way the app does (file in the body, details in the address). */
  const upload = async (who, courseId, bytes, query, contentType = 'application/octet-stream') => {
    const res = await fetch(`${base}/courses/${courseId}/materials?${new URLSearchParams(query)}`, { method: 'POST', headers: { 'content-type': contentType, ...(who ? { 'x-test-user': who } : {}) }, body: bytes });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  /** Raw bytes to any Learning address (submission files). */
  const send = async (who, pathname, bytes, contentType = 'application/octet-stream') => {
    const res = await fetch(base + pathname, { method: 'POST', headers: { 'content-type': contentType, ...(who ? { 'x-test-user': who } : {}) }, body: bytes });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  /** Everything Learning has saved, as one block of text (JSON files or every MongoDB collection). */
  const savedText = async () => {
    if (mongo) {
      const parts = [];
      for (const { name } of await mongo.db.listCollections().toArray()) parts.push(JSON.stringify(await mongo.db.collection(name).find({}).toArray()));
      return parts.join('\n');
    }
    const dir = path.join(info.dataDir, 'learning');
    return fs.readdirSync(dir).map(name => fs.readFileSync(path.join(dir, name), 'utf8')).join('\n');
  };
  return { req, upload, send, info, base, savedText, close: async () => { server.close(); server.closeAllConnections(); if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); if (mongo) { await mongo.db.dropDatabase().catch(() => {}); await mongo.client.close(); } } };
}
