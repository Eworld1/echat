import type { NextFunction, Request, Response } from 'express';

/**
 * Server-wide safety rules for the Echat API (Render):
 * - HTTPS only (http → https redirect + HSTS), safe browser headers, no "X-Powered-By: Express".
 * - Requests that change data must come from the Echat app (Origin check = CSRF protection).
 * - Errors never show server details (stack, file names, database messages) to people.
 * - Strict limits for login / password reset (5 tries per 15 minutes).
 * - Uploaded files are checked by their real first bytes; programs and web pages are refused.
 */

const isProd = process.env.NODE_ENV === 'production' || process.argv.includes('--production');

/** Safe browser headers on every answer + https only in production. */
export function securityHeaders(req: Request, res: Response, next: NextFunction) {
  if (isProd && req.get('x-forwarded-proto') === 'http' && req.method === 'GET') {
    return res.redirect(301, `https://${req.get('host')}${req.originalUrl}`);
  }
  if (isProd) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), payment=()');
  next();
}

/** The Echat app's own addresses (web, Android app, local development). */
/**
 * Secret / server files are never served: any path with a dot-folder or dot-file (/.env, /.env.local,
 * /.git/config, /.htaccess …), database dumps and backups (/backup.sql, *.bak), config / key files
 * (*.pem, *.key, *.yml, credentials.json …) and common attack probes (/wp-config.php, /wp-admin, *.php).
 * Only /.well-known/ (Android app links) is allowed. They all get a plain 404.
 */
const BLOCKED_EXT = /\.(env|sql|sqlite3?|db|bak|backup|old|orig|save|swp|tmp|dump|php\d?|phtml|asp|aspx|jsp|cgi|pem|key|crt|p12|pfx|jks|keystore|ini|conf|cfg|toml|ya?ml|log|tar|gz|tgz|zip|rar|7z)$/;
const BLOCKED_NAME = /^(wp-|backup|dump|credentials|service[-_]?account|secrets?\b|id_rsa|id_ed25519|phpinfo|web\.config|composer\.(json|lock)|package(-lock)?\.json|tsconfig\.json|firebase\.json|firestore\.rules|docker-compose)/;
export function isBlockedPath(rawPath: string): boolean {
  let decoded = rawPath;
  try { decoded = decodeURIComponent(rawPath); } catch { return true; } // broken %-encoding is never a real page
  const parts = decoded.toLowerCase().replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.some((part, index) => part.startsWith('.') && !(index === 0 && part === '.well-known'))) return true;
  if (parts[0] === 'api') return false; // API addresses carry ids / usernames, never files
  if (parts.some(part => /^wp-(admin|content|includes|login)/.test(part))) return true;
  const file = parts[parts.length - 1] || '';
  return BLOCKED_EXT.test(file) || BLOCKED_NAME.test(file);
}
export function blockSensitivePaths(req: Request, res: Response, next: NextFunction) {
  if (!isBlockedPath(req.path)) return next();
  res.set('Cache-Control', 'no-store');
  res.status(404).type('text/plain').send('Not found');
}

export function allowedOrigin(origin: string, extra: string[]): boolean {
  if (extra.includes(origin) || extra.includes('*')) return true;
  if (/^https:\/\/echat-ivory\.vercel\.app$/.test(origin)) return true;
  if (/^https:\/\/echat-[a-z0-9-]+-eworld1s-projects\.vercel\.app$/.test(origin)) return true; // Vercel previews
  if (/^(capacitor|ionic):\/\/localhost$/.test(origin) || /^https?:\/\/localhost(:\d+)?$/.test(origin)) return true; // Android app + dev
  return false;
}

/**
 * CSRF protection: a request that changes data and comes from another website is refused.
 * (Echat sends its login as a header token, not a cookie, so other sites can't use it anyway;
 * this is the second lock.) Requests with no Origin (Android app, server-to-server webhooks) pass.
 */
export function originCheck(extra: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.get('origin');
    if (!origin || allowedOrigin(origin, extra)) return next();
    return res.status(403).json({ error: 'This request did not come from Echat.' });
  };
}

/** 500 answers never show the real server error to people (it goes to the server log only). */
export function hideServerErrors(req: Request, res: Response, next: NextFunction) {
  const json = res.json.bind(res);
  res.json = (body?: unknown) => {
    if (res.statusCode >= 500 && body && typeof body === 'object' && !Array.isArray(body)) {
      const { error, detail, stack, ...rest } = body as Record<string, unknown>;
      if (error || detail || stack) console.error(`[Echat] ${req.method} ${req.path} failed:`, detail || error, stack || '');
      return json({ ...rest, error: 'Something went wrong on Echat. Please try again in 1 minute.' });
    }
    return json(body);
  };
  next();
}

/**
 * Simple per-IP limiter: `max` tries per `windowMs`. With `failuresOnly`, only wrong tries count
 * (a correct login never uses up a try).
 */
export function rateLimit(name: string, max: number, windowMs: number, message: string, keyOf: (req: Request) => string = () => '', failuresOnly = false) {
  const hits = new Map<string, { count: number; reset: number }>();
  setInterval(() => {
    const now = Date.now();
    for (const [key, value] of hits) if (value.reset < now) hits.delete(key);
  }, 10 * 60 * 1000).unref();
  const add = (key: string) => {
    const now = Date.now();
    const record = hits.get(key);
    if (!record || record.reset < now) hits.set(key, { count: 1, reset: now + windowMs });
    else record.count += 1;
  };
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS') return next();
    const key = `${name}:${req.ip || 'unknown'}:${keyOf(req)}`;
    const now = Date.now();
    const record = hits.get(key);
    if (record && record.reset >= now && record.count >= max) {
      res.setHeader('Retry-After', String(Math.ceil((record.reset - now) / 1000)));
      return res.status(429).json({ error: message, retryAfter: Math.ceil((record.reset - now) / 1000) });
    }
    if (failuresOnly) res.on('finish', () => { if (res.statusCode >= 400 && res.statusCode < 500) add(key); });
    else add(key);
    next();
  };
}

// ----------------- FILE CHECKS -----------------

const ascii = (buffer: Buffer, start: number, end: number) => buffer.subarray(start, end).toString('latin1');

/** Programs, scripts and web pages (exe, elf, sh, php, html, js, svg) — never stored. */
export function isDangerousFile(buffer: Buffer): boolean {
  if (buffer.length < 2) return true;
  if (ascii(buffer, 0, 2) === 'MZ') return true; // Windows .exe / .dll
  if (buffer[0] === 0x7f && ascii(buffer, 1, 4) === 'ELF') return true; // Linux program
  if (ascii(buffer, 0, 2) === '#!') return true; // shell / node script
  const head = ascii(buffer, 0, 512).replace(/^\u00ef\u00bb\u00bf/, '').trimStart().toLowerCase();
  if (head.startsWith('<')) return true; // HTML, XML, SVG, <?php
  return /<\?php|<script|<html|javascript:/.test(head);
}

/** The real type from the first bytes, or '' when unknown. */
export function sniffType(buffer: Buffer): string {
  if (buffer.length < 12) return '';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (ascii(buffer, 0, 4) === 'GIF8') return 'image/gif';
  if (ascii(buffer, 0, 4) === 'RIFF' && ascii(buffer, 8, 12) === 'WEBP') return 'image/webp';
  if (ascii(buffer, 4, 8) === 'ftyp') {
    const brand = ascii(buffer, 8, 12);
    if (/^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(brand)) return 'image/heic';
    if (brand === 'avif') return 'image/avif';
    if (brand === 'qt  ') return 'video/quicktime';
    if (/^M4A /.test(brand)) return 'audio/mp4';
    return 'video/mp4';
  }
  if (buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return 'video/webm';
  if (ascii(buffer, 0, 4) === 'OggS') return 'audio/ogg';
  if (ascii(buffer, 0, 3) === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (ascii(buffer, 0, 5) === '%PDF-') return 'application/pdf';
  if (ascii(buffer, 0, 4) === 'PK\u0003\u0004') return 'application/zip'; // also docx / xlsx
  if (buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return 'application/msword'; // old doc / xls
  return '';
}

const FAMILY = (mime: string) => mime.split('/')[0];
const OFFICE_ZIP = /officedocument|zip/;
const OFFICE_OLD = /msword|ms-excel/;

/** True when the file's real bytes match the type the phone said (same family is enough). */
export function fileMatchesType(buffer: Buffer, declared: string): boolean {
  if (isDangerousFile(buffer)) return false;
  const real = sniffType(buffer);
  if (!real) return false;
  if (real === declared) return true;
  if (OFFICE_ZIP.test(declared)) return real === 'application/zip';
  if (OFFICE_OLD.test(declared)) return real === 'application/msword';
  if (declared === 'application/pdf') return real === 'application/pdf';
  // image/jpeg vs image/png etc. (phones mislabel) — same family is fine, never across families.
  if (['image', 'video', 'audio'].includes(FAMILY(declared))) {
    if (FAMILY(real) === FAMILY(declared)) return true;
    // WebM / MP4 voice notes are labelled audio/* but the container looks like video.
    return FAMILY(declared) === 'audio' && FAMILY(real) === 'video';
  }
  return false;
}

// ----------------- TEXT CHECKS -----------------

/** Plain text from the app: trimmed, no control characters, at most `max` letters. '' when not text. */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
}

/** A whole number between min and max, or null. */
export function cleanInt(value: unknown, min: number, max: number): number | null {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof number === 'number' && Number.isInteger(number) && number >= min && number <= max ? number : null;
}

// ----------------- FORM CHECKS (every POST / PUT / PATCH) -----------------

/** Longest allowed text per form field, in letters. */
const TEXT_LIMITS: Record<string, number> = {
  content: 10000, text: 5000, caption: 2200, comment: 2000, message: 5000, reply: 2000,
  title: 200, description: 10000, bio: 500, name: 100, note: 1000, location: 300, reason: 1000
};
/** A media file sent as text: optional [VOICE] / [IMAGE] tag, then a base64 data URL of audio, image or video. */
// Some browsers write the type with a space ("audio/ogg; codecs=opus"): still a recording, not words.
const MEDIA_PAYLOAD = /^(\[(VOICE|AUDIO|IMAGE|VIDEO)\])?data:(audio|image|video)\/[a-z0-9.+-]+(; ?[a-z0-9=.+-]+)*;base64,[A-Za-z0-9+/=]+$/i;
const MONEY_FIELDS = ['price', 'amount', 'total', 'unitPrice', 'totalPrice'];
const COUNT_FIELDS = ['quantity', 'qty'];

/**
 * Server-side form check for the whole API: text fields must be text and not too long, money must
 * be a real number from 0 to 1 billion, quantities whole numbers from 1 to 1,000. Each route still
 * does its own checks; this stops bad data even where a route forgot.
 */
export function validateForms(req: Request, res: Response, next: NextFunction) {
  if (!['POST', 'PUT', 'PATCH'].includes(req.method) || !req.body || typeof req.body !== 'object' || Buffer.isBuffer(req.body)) return next();
  const body = req.body as Record<string, unknown>;
  for (const [field, max] of Object.entries(TEXT_LIMITS)) {
    const value = body[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') return res.status(400).json({ error: `Please check the ${field} and try again.` });
    // Voice notes and camera photos travel inside the text as "[VOICE]data:audio/…;base64,…". They are
    // files, not words: their size is capped by the request limit (3 MB) and by each route.
    if (MEDIA_PAYLOAD.test(value)) continue;
    if (value.length > max) return res.status(400).json({ error: `Your ${field} is too long (max ${max} letters).` });
  }
  for (const field of MONEY_FIELDS) {
    const value = body[field];
    if (value === undefined || value === null || value === '') continue;
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || number > 1_000_000_000) return res.status(400).json({ error: 'Please enter a real amount.' });
  }
  for (const field of COUNT_FIELDS) {
    const value = body[field];
    if (value === undefined || value === null || value === '') continue;
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > 1000) return res.status(400).json({ error: 'Please enter a real quantity.' });
  }
  next();
}
