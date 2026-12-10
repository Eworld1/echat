// Builds the eChat Learning module (TypeScript) once and runs it in a small Express server for tests.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import express from 'express';
import { RUN } from '../harness/stack.mjs';

fs.mkdirSync(RUN, { recursive: true });
const bundle = path.join(RUN, `learning-module-${process.pid}.mjs`);
await build({ stdin: { contents: "export * from './server/learning/routes.ts'; export * from './server/learning/permissions.ts'; export * from './server/learning/flags.ts'; export * from './server/learning/store.ts'; export * from './server/learning/courses.ts'; export * from './server/learning/files.ts'; export * from './server/learning/materials.ts'; export * from './server/learning/assessments.ts'; export * from './server/learning/classes.ts'; export * from './server/learning/video.ts';", resolveDir: path.resolve(RUN, '../..'), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'warning' });
export const L = await import(bundle);
process.on('exit', () => { try { fs.unlinkSync(bundle); } catch { /* ignore */ } });

/** A test server with Learning on; people are chosen with the x-test-user header. */
export async function learningServer({ users, storage, mode = 'on', files = { r2: null, status: () => 'not-configured' }, video } = {}) {
  process.env.LEARNING_ENABLED = mode;
  const tmp = storage ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'learning-test-'));
  const info = storage || { mode: 'local-file', dataDir: tmp };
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
  return { req, upload, send, info, base, close: () => { server.close(); if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); } };
}
