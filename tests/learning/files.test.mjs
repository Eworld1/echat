// Learning file storage (Cloudflare R2, S3-compatible) against a local stand-in for R2.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { L } from './helpers.mjs';

const SECRET = 'test-secret-access-key-never-shown';
const env = { R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef', R2_ACCESS_KEY_ID: 'AKIATESTKEY', R2_SECRET_ACCESS_KEY: SECRET, R2_BUCKET: 'echat-learning' };

/** Minimal S3 stand-in: needs a SigV4 Authorization header for the test key; mode switches its answers. */
function fakeR2() {
  const objects = new Map();
  const state = { mode: 'ok', requests: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      state.requests.push({ method: req.method, url: req.url, auth: req.headers.authorization || '' });
      if (state.mode === 'denied') { res.writeHead(403); return res.end('<Error><Code>AccessDenied</Code></Error>'); }
      if (state.mode === 'nobucket') { res.writeHead(404); return res.end('<Error><Code>NoSuchBucket</Code></Error>'); }
      const auth = req.headers.authorization || '';
      if (!/^AWS4-HMAC-SHA256 Credential=AKIATESTKEY\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=[^,]+, Signature=[0-9a-f]{64}$/.test(auth)) { res.writeHead(403); return res.end('<Error><Code>SignatureDoesNotMatch</Code></Error>'); }
      const key = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (req.method === 'PUT') { objects.set(key, Buffer.concat(chunks)); res.writeHead(200); return res.end(); }
      if (req.method === 'GET') { if (!objects.has(key)) { res.writeHead(404); return res.end('<Error><Code>NoSuchKey</Code></Error>'); } res.writeHead(200); return res.end(objects.get(key)); }
      if (req.method === 'DELETE') { objects.delete(key); res.writeHead(204); return res.end(); }
      res.writeHead(405); res.end();
    });
  });
  return { server, objects, state };
}

describe('file storage settings', () => {
  it('reports which settings are missing (names only)', () => {
    const result = L.readR2Config({ R2_BUCKET: 'echat-learning' });
    assert.equal(result.status, 'not-configured');
    assert.deepEqual(result.missing, ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']);
  });
  it('spots a wrong account id or bucket name without repeating it', () => {
    assert.equal(L.readR2Config({ ...env, R2_ACCOUNT_ID: 'my-email@example.com' }).status, 'account-id-invalid');
    assert.equal(L.readR2Config({ ...env, R2_BUCKET: 'Echat_Learning' }).status, 'bucket-name-invalid');
    assert.equal(L.readR2Config(env).status, 'checking');
  });
});

describe('file storage (R2 stand-in)', () => {
  let fake, endpoint;
  before(async () => { fake = fakeR2(); await new Promise(resolve => fake.server.listen(0, resolve)); endpoint = `http://127.0.0.1:${fake.server.address().port}/echat-learning`; });
  after(() => fake.server.close());

  it('connection check writes, reads back and deletes a test file', async () => {
    const storage = L.createFileStorage(env, endpoint);
    assert.equal(await storage.recheck(), 'ok');
    assert.equal(storage.status(), 'ok');
    assert.deepEqual(fake.state.requests.map(r => r.method), ['PUT', 'GET', 'DELETE']);
    assert.equal(fake.objects.size, 0, 'the test file is removed');
    assert.ok(fake.state.requests.every(r => !r.auth.includes(SECRET) && !r.url.includes(SECRET)), 'the secret never travels');
  });

  it('refused keys, missing bucket and no network each have their own word', async () => {
    fake.state.mode = 'denied';
    assert.equal(await L.createFileStorage(env, endpoint).recheck(), 'auth-failed');
    fake.state.mode = 'nobucket';
    assert.equal(await L.createFileStorage(env, endpoint).recheck(), 'bucket-missing');
    fake.state.mode = 'ok';
    assert.equal(await L.createFileStorage(env, 'http://127.0.0.1:1/echat-learning').recheck(), 'unreachable');
    assert.equal(await L.createFileStorage({ ...env, R2_ACCESS_KEY_ID: 'WRONGKEY' }, endpoint).recheck(), 'auth-failed');
  });

  it('upload, download and delete a file', async () => {
    const r2 = L.createFileStorage(env, endpoint).r2;
    const file = Buffer.from('%PDF-1.7 lesson one');
    await r2.put('courses/c1/materials/m1/lesson.pdf', file, 'application/pdf');
    assert.ok((await r2.get('courses/c1/materials/m1/lesson.pdf')).equals(file));
    await r2.remove('courses/c1/materials/m1/lesson.pdf');
    assert.equal(await r2.get('courses/c1/materials/m1/lesson.pdf'), null);
  });

  it('signed links expire, carry the file name, and never contain the secret', async () => {
    const r2 = L.createFileStorage(env, endpoint).r2;
    const url = new URL(await r2.signedUrl('courses/c1/materials/m1/lesson.pdf', { seconds: 300, filename: 'Lesson "1"\n.pdf', contentType: 'application/pdf' }));
    assert.equal(url.searchParams.get('X-Amz-Expires'), '300');
    assert.match(url.searchParams.get('X-Amz-Signature'), /^[0-9a-f]{64}$/);
    assert.match(url.searchParams.get('X-Amz-Credential'), /^AKIATESTKEY\/\d{8}\/auto\/s3\/aws4_request$/);
    assert.match(url.searchParams.get('response-content-disposition'), /^attachment; filename="Lesson _1__.pdf"/, 'quotes and new lines removed from the name');
    assert.equal(url.toString().includes(SECRET), false);
    assert.equal(new URL(await r2.signedUrl('k', { seconds: 999999, filename: 'a' })).searchParams.get('X-Amz-Expires'), '3600', 'never longer than an hour');
  });
});
