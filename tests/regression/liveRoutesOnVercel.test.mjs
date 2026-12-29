// Echat Live (main Echat): every Go Live route reaches the Go Live function on Vercel.
// Vercel's file-based routing hands api/live/[...route].ts only ONE path part (/api/live/heartbeat), so routes with
// two parts (/api/live/viewer/join, /api/live/stream-key/reset) answered Vercel's own 404 in production: viewers
// were never counted and Reset Key never worked. vercel.json rewrites them; this checks every such route, the
// way Vercel applies the rewrite, and that the function then picks the right handler. Nothing leaves this computer.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { RUN } from '../harness/stack.mjs';

const bundle = path.join(RUN, `live-routes-${process.pid}.mjs`);
await build({ entryPoints: ['api/live/[...route].ts'], bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'warning' });
const { liveRouteNames, resolveLiveRoute } = await import(bundle);
const rewrites = JSON.parse(fs.readFileSync('vercel.json', 'utf8')).rewrites;

/** Vercel's rewrite matching (path-to-regexp style: ":name" is one path part). */
function rewrite(pathname) {
  for (const rule of rewrites) {
    const names = [];
    // ":name" right after a slash is one path part; the rest of a source is already a regular expression.
    const pattern = new RegExp(`^${rule.source.replace(/\/:(\w+)/g, (_, name) => { names.push(name); return '/([^/]+)'; })}$`);
    const match = pattern.exec(pathname);
    if (!match) continue;
    let destination = rule.destination;
    names.forEach((name, i) => { destination = destination.replaceAll(`:${name}`, match[i + 1]); });
    return destination;
  }
  return null;
}

describe('Go Live routes on Vercel', () => {
  it('every two-part route is rewritten to the Go Live function and resolves to its own handler', () => {
    const twoPart = liveRouteNames.filter(name => name.includes('/'));
    assert.ok(twoPart.includes('viewer/join') && twoPart.includes('viewer/leave') && twoPart.includes('stream-key/reset'));
    for (const name of twoPart) {
      const destination = rewrite(`/api/live/${name}`);
      assert.ok(destination, `/api/live/${name} has a rewrite (else Vercel answers 404)`);
      const [pathname, search = ''] = destination.split('?');
      assert.match(pathname, /^\/api\/live\/[^/]+$/, 'lands on one path part, which api/live/[...route].ts receives');
      assert.equal(resolveLiveRoute({ url: destination, query: Object.fromEntries(new URLSearchParams(search)) }), name, `the rewritten request runs ${name}`);
      assert.equal(resolveLiveRoute({ url: `/api/live/${name}`, query: {} }), name, `the original address runs ${name}`);
    }
  });

  it('one-part routes are not rewritten (they reach the function as before)', () => {
    for (const name of liveRouteNames.filter(item => !item.includes('/'))) {
      const destination = rewrite(`/api/live/${name}`);
      assert.ok(destination === null || destination.startsWith('/api/live/'), `${name}: ${destination}`);
      assert.equal(resolveLiveRoute({ url: `/api/live/${name}`, query: {} }), name);
    }
  });
});
