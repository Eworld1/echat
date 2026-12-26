// Test stand-in for Vercel: runs the SAME Go Live functions (api/live/[...route].ts, built by stack.mjs) on a local
// port, so real browsers can go live and watch in tests. Loaded with preload.mjs (test login certificates).
// Nothing here ships to production.
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const [, , bundle, port] = process.argv;
const { default: handler } = await import(pathToFileURL(bundle).href);

http.createServer((req, res) => {
  const chunks = [];
  req.on('data', chunk => chunks.push(chunk));
  req.on('end', async () => {
    const text = Buffer.concat(chunks).toString();
    // Vercel hands functions a parsed JSON body and the query string, like this.
    try { req.body = text && /json/.test(String(req.headers['content-type'] || '')) ? JSON.parse(text) : text || undefined; } catch { req.body = text; }
    req.query = Object.fromEntries(new URL(req.url || '/', 'http://localhost').searchParams);
    try { await handler(req, res); }
    catch (error) {
      console.error('[live functions]', error);
      if (!res.headersSent) { res.statusCode = 500; res.end(JSON.stringify({ error: 'test stand-in failed' })); }
    }
  });
}).listen(Number(port), '127.0.0.1', () => console.log(`[live functions] ready on ${port}`));
