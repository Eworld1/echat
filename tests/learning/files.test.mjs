// Learning file storage (Cloudflare R2, S3-compatible) against a local stand-in for R2.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { L } from './helpers.mjs';

import { startFakeR2, FAKE_R2_KEYS } from '../harness/fakeR2.mjs';

const SECRET = FAKE_R2_KEYS.R2_SECRET_ACCESS_KEY;
const env = FAKE_R2_KEYS;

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
  before(async () => { fake = await startFakeR2(); endpoint = fake.endpoint; });
  after(() => fake?.close());

  it('connection check writes, reads back and deletes a test file', async () => {
    const storage = L.createFileStorage(env, endpoint);
    assert.equal(await storage.recheck(), 'ok');
    assert.equal(storage.status(), 'ok');
    assert.deepEqual(fake.state.requests.map(r => r.method), ['PUT', 'GET', 'DELETE']);
    assert.ok(fake.state.requests[0].auth.startsWith('AWS4-HMAC-SHA256'), 'upload signed with the key');
    assert.equal(fake.state.requests[1].auth, '', 'read back through a signed link, with no key attached (like a browser)');
    assert.match(fake.state.requests[1].query['X-Amz-Signature'] || '', /^[0-9a-f]{64}$/);
    assert.equal(fake.objects.size, 0, 'the test file is removed');
    assert.ok(fake.state.requests.every(r => !r.auth.includes(SECRET) && !JSON.stringify(r.query).includes(SECRET)), 'the secret never travels');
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
