import crypto from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { AwsClient } from 'aws4fetch';

/**
 * eChat Learning private file storage: Cloudflare R2 (S3-compatible), bucket kept private.
 * - Keys come only from the server environment (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY,
 *   R2_BUCKET). They are never logged, never returned to the app, never put in a URL except inside the
 *   short-lived signed links R2 itself checks.
 * - People never get a permanent link: after the permission check the server hands out a signed link that
 *   works for a few minutes.
 */
export type FileStorageStatus = 'ok' | 'not-configured' | 'account-id-invalid' | 'bucket-name-invalid' | 'auth-failed' | 'bucket-missing' | 'signed-links-failed' | 'unreachable' | 'error' | 'checking';

export interface R2Config { accountId: string; accessKeyId: string; secretAccessKey: string; bucket: string }

/** Which settings are present (names only, never values) and whether they look right. */
export function readR2Config(env: Record<string, string | undefined> = process.env): { config: R2Config | null; status: FileStorageStatus; missing: string[] } {
  const value = (name: string) => String(env[name] || '').trim();
  const config = { accountId: value('R2_ACCOUNT_ID'), accessKeyId: value('R2_ACCESS_KEY_ID'), secretAccessKey: value('R2_SECRET_ACCESS_KEY'), bucket: value('R2_BUCKET') };
  const missing = (['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'] as const).filter(name => !value(name));
  if (missing.length) return { config: null, status: 'not-configured', missing };
  if (!/^[a-f0-9]{32}$/i.test(config.accountId)) return { config: null, status: 'account-id-invalid', missing: [] };
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(config.bucket)) return { config: null, status: 'bucket-name-invalid', missing: [] };
  return { config, status: 'checking', missing: [] };
}

export class FileStorageError extends Error {
  constructor(public status: FileStorageStatus, message: string) { super(message); }
}

const statusOf = (httpStatus: number, body: string): FileStorageStatus =>
  httpStatus === 404 && /NoSuchBucket/i.test(body) ? 'bucket-missing'
    : httpStatus === 401 || httpStatus === 403 ? 'auth-failed'
      : 'error';

export function createR2(config: R2Config, endpointOverride?: string) {
  const client = new AwsClient({ accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, service: 's3', region: 'auto' });
  const base = endpointOverride || `https://${config.accountId}.r2.cloudflarestorage.com/${encodeURIComponent(config.bucket)}`;
  const urlFor = (key: string) => `${base}/${key.split('/').map(encodeURIComponent).join('/')}`;
  const send = async (method: string, key: string, init: { body?: BodyInit; headers?: Record<string, string> } = {}) => {
    let res: Response;
    try { res = await client.fetch(urlFor(key), { method, ...init, signal: AbortSignal.timeout(120_000) } as RequestInit); }
    catch (error) { throw new FileStorageError('unreachable', `file storage unreachable: ${(error as Error).name}`); }
    return res;
  };
  return {
    async put(key: string, body: Buffer | Uint8Array, contentType: string) {
      const res = await send('PUT', key, { body: new Uint8Array(body), headers: { 'content-type': contentType, 'content-length': String(body.byteLength) } });
      if (!res.ok) { const text = await res.text().catch(() => ''); throw new FileStorageError(statusOf(res.status, text), `file storage refused the upload (${res.status})`); }
    },
    /** Upload a file from disk without loading it into memory (big videos). */
    async putFile(key: string, filePath: string, size: number, contentType: string) {
      const body = Readable.toWeb(fs.createReadStream(filePath)) as unknown as ReadableStream;
      let res: Response;
      try {
        // A streamed body can't be hashed in advance: R2 accepts UNSIGNED-PAYLOAD for signed requests over HTTPS.
        res = await client.fetch(urlFor(key), { method: 'PUT', body, headers: { 'content-type': contentType, 'content-length': String(size), 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' }, duplex: 'half', signal: AbortSignal.timeout(15 * 60_000) } as RequestInit);
      } catch (error) { throw new FileStorageError('unreachable', `file storage unreachable: ${(error as Error).name}`); }
      if (!res.ok) { const text = await res.text().catch(() => ''); throw new FileStorageError(statusOf(res.status, text), `file storage refused the upload (${res.status})`); }
    },
    async get(key: string): Promise<Buffer | null> {
      const res = await send('GET', key);
      if (res.status === 404) { const text = await res.text().catch(() => ''); if (/NoSuchBucket/i.test(text)) throw new FileStorageError('bucket-missing', 'bucket missing'); return null; }
      if (!res.ok) { const text = await res.text().catch(() => ''); throw new FileStorageError(statusOf(res.status, text), `file storage refused the download (${res.status})`); }
      return Buffer.from(await res.arrayBuffer());
    },
    async remove(key: string) {
      const res = await send('DELETE', key);
      if (!res.ok && res.status !== 404) { const text = await res.text().catch(() => ''); throw new FileStorageError(statusOf(res.status, text), `file storage refused the delete (${res.status})`); }
    },
    /** A link R2 accepts for `seconds` (download or view in the browser). */
    async signedUrl(key: string, { seconds = 300, filename, inline = false, contentType }: { seconds?: number; filename: string; inline?: boolean; contentType?: string }) {
      const url = new URL(urlFor(key));
      url.searchParams.set('X-Amz-Expires', String(Math.max(30, Math.min(seconds, 3600))));
      const safeName = filename.replace(/[\r\n"\\]/g, '_');
      url.searchParams.set('response-content-disposition', `${inline ? 'inline' : 'attachment'}; filename="${safeName.replace(/[^\x20-\x7E]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(safeName)}`);
      if (contentType) url.searchParams.set('response-content-type', contentType);
      const signed = await client.sign(url.toString(), { method: 'GET', aws: { signQuery: true } });
      return signed.url;
    }
  };
}
export type R2 = ReturnType<typeof createR2>;

/**
 * Check the connection for real, the same way Learning uses it: stream a small test file up (as uploads
 * do), fetch it back through a short-lived signed link with no keys attached (as browsers do), compare the
 * bytes, delete it. Answers one word (FileStorageStatus); never includes keys or values.
 */
export async function checkR2(r2: R2): Promise<FileStorageStatus> {
  const key = `_healthcheck/${crypto.randomUUID()}.txt`;
  const body = Buffer.from(`eChat Learning storage check ${new Date().toISOString()}`);
  const tmp = `${process.env.TMPDIR || '/tmp'}/learning-check-${crypto.randomUUID()}.txt`;
  try {
    fs.writeFileSync(tmp, body);
    await r2.putFile(key, tmp, body.length, 'text/plain');
    const url = await r2.signedUrl(key, { seconds: 60, filename: 'check.txt' });
    let res: Response;
    try { res = await fetch(url, { signal: AbortSignal.timeout(30_000) }); }
    catch { await r2.remove(key).catch(() => {}); return 'unreachable'; }
    const back = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
    await r2.remove(key);
    if (!res.ok) return res.status === 403 ? 'signed-links-failed' : 'error';
    return back && back.equals(body) ? 'ok' : 'error';
  } catch (error) {
    return error instanceof FileStorageError ? error.status : 'error';
  } finally { fs.rm(tmp, { force: true }, () => {}); }
}

/** The server's view of Learning file storage: checked at start and every 15 minutes. */
export function createFileStorage(env: Record<string, string | undefined> = process.env, endpointOverride?: string) {
  const read = readR2Config(env);
  // R2_ENDPOINT: optional custom address (e.g. an EU-jurisdiction bucket: https://<account>.eu.r2.cloudflarestorage.com/<bucket>).
  const endpoint = endpointOverride || (env.R2_ENDPOINT ? String(env.R2_ENDPOINT).replace(/\/+$/, '') : undefined);
  const r2 = read.config ? createR2(read.config, endpoint) : null;
  let status: FileStorageStatus = read.status;
  let checkedAt = 0;
  const recheck = async () => {
    if (!r2) return status;
    status = await checkR2(r2);
    checkedAt = Date.now();
    if (status !== 'ok') console.warn(`[Learning] file storage check: ${status}`); // one word: never keys or values
    return status;
  };
  return {
    r2,
    status: () => status,
    checkedAt: () => checkedAt,
    missing: read.missing,
    recheck,
    start() {
      if (!r2) { console.warn(`[Learning] file storage: ${status}${read.missing.length ? ` (missing: ${read.missing.join(', ')})` : ''}`); return; }
      setTimeout(() => void recheck(), 3000).unref?.();
      setInterval(() => void recheck(), 15 * 60_000).unref?.();
    }
  };
}
