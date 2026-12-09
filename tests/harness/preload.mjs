// Loaded into the TEST server only (node --import). Nothing here ships to production.
// - Firebase login certificates come from the test key (tests sign their own login tokens).
// - Emails go to a local file instead of Brevo, so tests can read the codes.
import fs from 'node:fs';

const cert = fs.readFileSync(process.env.ECHAT_TEST_CERT, 'utf8');
const mailFile = process.env.ECHAT_TEST_MAIL;
const realFetch = globalThis.fetch;
globalThis.fetch = (url, options) => {
  const target = String(url);
  if (target.includes('securetoken@system')) {
    return Promise.resolve(new Response(JSON.stringify({ k1: cert }), { headers: { 'cache-control': 'max-age=3600', 'content-type': 'application/json' } }));
  }
  if (target.startsWith('https://api.brevo.com/')) {
    const body = String(options?.body || '');
    if (body.includes('bounce')) return Promise.resolve(new Response('{"message":"rejected"}', { status: 500, headers: { 'content-type': 'application/json' } }));
    fs.appendFileSync(mailFile, body.replace(/\n/g, ' ') + '\n');
    return Promise.resolve(new Response('{"messageId":"test"}', { status: 201, headers: { 'content-type': 'application/json' } }));
  }
  if (/^https:\/\/(api\.cloudinary\.com|res\.cloudinary\.com|api\.resend\.com|fcm\.googleapis\.com)/.test(target)) {
    return Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
  }
  return realFetch(url, options);
};
