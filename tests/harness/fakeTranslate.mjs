/**
 * Local stand-ins for the translation services, for tests: the real MyMemory / Google are never called.
 *  - MyMemory (POST /get, form body): like the real one (tried by hand 2026-12-19): 500-byte limit, "two distinct
 *    languages" when the text is already in the target, invalid languages (e.g. kri), the daily-quota warning.
 *  - Google Cloud Translation (v2 REST), for the optional Google provider.
 * "Translations" are the text with the target in front ("[fr] Hello"). Language guess: "Bonjour…" / "Merci…" is
 * French, "Hola…" Spanish, Arabic letters Arabic, anything else English. FAIL_QUOTA = daily quota used up,
 * FAIL_BUSY = service down. Every call is recorded; tests read them at GET /__calls.
 */
import http from 'node:http';

export const FAKE_TRANSLATE_KEY = 'test-translate-key-never-real';
const LANGS = ['en', 'fr', 'pt', 'es', 'ar', 'de'];
const detect = text => /^\s*(bonjour|merci)/i.test(text) ? 'fr' : /^\s*(hola|gracias)/i.test(text) ? 'es' : /[؀-ۿ]/.test(text) ? 'ar' : 'en';

export async function startFakeTranslate() {
  const state = { calls: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      const url = new URL(req.url || '/', 'http://fake');
      const raw = Buffer.concat(chunks).toString();
      if (url.pathname === '/__calls') return send(200, { calls: state.calls });

      if (url.pathname === '/get') {
        const form = new URLSearchParams(req.method === 'POST' ? raw : url.search);
        const q = form.get('q') || '';
        const [from, to] = (form.get('langpair') || '').split('|');
        state.calls.push({ kind: 'mymemory', method: req.method, q, from, to, de: form.get('de'), textInAddress: url.search.length > 0 });
        const fail = (message, status = '403') => send(200, { responseData: { translatedText: message }, quotaFinished: null, responseDetails: message, responseStatus: status, matches: '' });
        if (q.includes('FAIL_BUSY')) return send(503, {});
        if (q.includes('FAIL_QUOTA')) return send(200, { responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY. NEXT AVAILABLE IN 10 HOURS' }, quotaFinished: true, responseDetails: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY', responseStatus: 429, matches: '' });
        if (Buffer.byteLength(q) > 500) return fail('QUERY LENGTH LIMIT EXCEEDED. MAX ALLOWED QUERY : 500 CHARS');
        if (!LANGS.includes(to)) return fail(`'${String(to).toUpperCase()}' IS AN INVALID TARGET LANGUAGE . EXAMPLE: LANGPAIR=EN|IT`);
        const source = from === 'autodetect' ? detect(q) : from;
        if (source === to) return fail('PLEASE SELECT TWO DISTINCT LANGUAGES');
        return send(200, { responseData: { translatedText: `[${to}] ${q}`, match: 0.85, ...(from === 'autodetect' ? { detectedLanguage: source } : {}) }, quotaFinished: false, responseDetails: '', responseStatus: 200, matches: [] });
      }

      // Google Cloud Translation v2
      if (req.headers['x-goog-api-key'] !== FAKE_TRANSLATE_KEY || url.searchParams.has('key')) {
        return send(400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', errors: [{ reason: 'badRequest' }] } });
      }
      if (req.method === 'GET' && url.pathname === '/language/translate/v2/languages') {
        state.calls.push({ kind: 'languages' });
        return send(200, { data: { languages: ['en', 'fr', 'pt', 'es', 'ar', 'kri', 'de'].map(language => ({ language })) } });
      }
      if (req.method === 'POST' && url.pathname === '/language/translate/v2') {
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch { /* empty */ }
        const q = Array.isArray(body.q) ? body.q : [body.q];
        state.calls.push({ kind: 'google', q, target: body.target });
        if (q.some(text => String(text).includes('FAIL_BUSY'))) return send(403, { error: { code: 403, message: 'User Rate Limit Exceeded', status: 'PERMISSION_DENIED', errors: [{ reason: 'userRateLimitExceeded' }] } });
        return send(200, { data: { translations: q.map(text => ({ translatedText: `[${body.target}] ${text}`, ...(body.source ? {} : { detectedSourceLanguage: detect(String(text)) }) })) } });
      }
      send(404, { error: { code: 404, message: 'not found' } });
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url, state,
    // The test server uses MyMemory (the default provider) through this stand-in; quota pause kept short.
    env: { TRANSLATE_PROVIDER: 'mymemory', MYMEMORY_ENDPOINT: url, TRANSLATE_DAILY_CHAR_LIMIT: '200000', TRANSLATE_QUOTA_PAUSE_MS: '1500' },
    close: () => new Promise(resolve => server.close(resolve))
  };
}
