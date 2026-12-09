/**
 * A local stand-in for Cloudflare R2 (S3 API) for tests. It requires AWS Signature V4 from the test key:
 * a signed Authorization header (server uploads) or a signed link with X-Amz-Signature (browser downloads,
 * which must not be expired). `state.mode` switches it to "denied" / "nobucket" to test failures.
 */
import http from 'node:http';

export const FAKE_R2_KEYS = { R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef', R2_ACCESS_KEY_ID: 'AKIATESTKEY', R2_SECRET_ACCESS_KEY: 'test-secret-access-key-never-shown', R2_BUCKET: 'echat-learning' };

export async function startFakeR2() {
  const objects = new Map();
  const state = { mode: 'ok', requests: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url, 'http://fake');
      const auth = req.headers.authorization || '';
      state.requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), auth, bytes: Buffer.concat(chunks).length });
      const cors = { 'access-control-allow-origin': '*' };
      if (state.mode === 'denied') { res.writeHead(403, cors); return res.end('<Error><Code>AccessDenied</Code></Error>'); }
      if (state.mode === 'nobucket') { res.writeHead(404, cors); return res.end('<Error><Code>NoSuchBucket</Code></Error>'); }
      const headerSigned = /^AWS4-HMAC-SHA256 Credential=AKIATESTKEY\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=[^,]+, Signature=[0-9a-f]{64}$/.test(auth);
      const credential = url.searchParams.get('X-Amz-Credential') || '';
      const signedAt = url.searchParams.get('X-Amz-Date') || '';
      const expires = Number(url.searchParams.get('X-Amz-Expires') || 0);
      const signedTime = signedAt ? Date.UTC(+signedAt.slice(0, 4), +signedAt.slice(4, 6) - 1, +signedAt.slice(6, 8), +signedAt.slice(9, 11), +signedAt.slice(11, 13), +signedAt.slice(13, 15)) : 0;
      const linkSigned = /^AKIATESTKEY\/\d{8}\/auto\/s3\/aws4_request$/.test(credential) && /^[0-9a-f]{64}$/.test(url.searchParams.get('X-Amz-Signature') || '');
      if (linkSigned && Date.now() > signedTime + expires * 1000) { res.writeHead(403, cors); return res.end('<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>'); }
      if (!headerSigned && !linkSigned) { res.writeHead(403, cors); return res.end('<Error><Code>AccessDenied</Code></Error>'); }
      const key = decodeURIComponent(url.pathname);
      if (req.method === 'PUT') { objects.set(key, { body: Buffer.concat(chunks), type: req.headers['content-type'] || '' }); res.writeHead(200, cors); return res.end(); }
      if (req.method === 'GET') {
        const object = objects.get(key);
        if (!object) { res.writeHead(404, cors); return res.end('<Error><Code>NoSuchKey</Code></Error>'); }
        res.writeHead(200, { ...cors, 'content-type': url.searchParams.get('response-content-type') || object.type, ...(url.searchParams.get('response-content-disposition') ? { 'content-disposition': url.searchParams.get('response-content-disposition') } : {}) });
        return res.end(object.body);
      }
      if (req.method === 'DELETE') { objects.delete(key); res.writeHead(204, cors); return res.end(); }
      res.writeHead(405, cors); res.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/echat-learning`;
  return { server, objects, state, endpoint, env: { ...FAKE_R2_KEYS, R2_ENDPOINT: endpoint }, close: () => new Promise(resolve => server.close(resolve)) };
}
