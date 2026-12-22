// Members never see raw technical errors: a request that took too long ("signal timed out", TimeoutError)
// becomes a plain "could not connect" sentence (src/services/friendlyError.ts).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('friendly errors', () => {
  it('time-outs and other technical errors become plain sentences; plain messages stay', async () => {
    const { build } = await import('esbuild');
    const { RUN } = await import('../harness/stack.mjs');
    const bundle = path.join(RUN, `friendly-error-${process.pid}.mjs`);
    await build({ entryPoints: [path.resolve('src/services/friendlyError.ts')], bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'warning' });
    try {
      const { friendlyError, cleanMessage } = await import(bundle);
      const connect = /Could not connect|No internet connection/;
      // What AbortSignal.timeout() throws in browsers.
      const timeout = new DOMException('signal timed out', 'TimeoutError');
      assert.match(friendlyError(timeout, 'Could not mark your chats as read.'), connect);
      assert.match(friendlyError(new Error('signal timed out')), connect);
      assert.match(friendlyError(Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' })), connect);
      assert.match(cleanMessage('Request timed out. Check your connection and retry.'), connect);
      assert.match(friendlyError(new TypeError('Failed to fetch')), connect);
      assert.equal(friendlyError(new Error('MongoServerError: E11000 duplicate key'), 'Could not save.'), 'Could not save.');
      // Ordinary messages are left alone (including ones that mention a signal).
      assert.equal(friendlyError(new Error('That PIN is not right.')), 'That PIN is not right.');
      assert.equal(cleanMessage('Weak signal: the call may be choppy.'), 'Weak signal: the call may be choppy.');
      // A user who closed something on purpose sees the friendly fallback, not "aborted".
      assert.equal(friendlyError(new DOMException('The user aborted a request.', 'AbortError'), 'Cancelled.'), 'Cancelled.');
    } finally { fs.rmSync(bundle, { force: true }); }
  });
});
