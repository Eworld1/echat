/**
 * Local stand-ins for the translation services, for tests: the real MyMemory / Google are never called.
 *  - MyMemory (POST /get, form body): like the real one (tried by hand 2026-12-19): 500-byte limit, "two distinct
 *    languages" when the text is already in the target, invalid languages (e.g. kri), the daily-quota warning.
 *  - Claude (POST /v1/messages), the backup provider: answers the JSON the server asks for. CLAUDE_DOWN = overloaded.
 *  - Google Cloud Translation (v2 REST), for the optional Google provider.
 * "Translations" are the text with the target in front ("[fr] Hello"). Language guess: "Bonjour…" / "Merci…" is
 * French, "Hola…" Spanish, Arabic letters Arabic, anything else English. In MyMemory: FAIL_QUOTA = daily quota
 * used up, FAIL_BUSY = service down, FLAKY = fails the first time only (for the retry), RATE_LIMIT = HTTP 429.
 * Every call is recorded; tests read them at GET /__calls.
 */
import http from 'node:http';

export const FAKE_TRANSLATE_KEY = 'test-translate-key-never-real';
const LANGS = ['en', 'fr', 'pt', 'es', 'ar', 'de'];
const detect = text => /^\s*(bonjour|merci)/i.test(text) ? 'fr' : /^\s*(hola|gracias)/i.test(text) ? 'es' : /[؀-ۿ]/.test(text) ? 'ar' : 'en';

export async function startFakeTranslate() {
  const state = { calls: [], seen: new Map() };
  const NAME_TO_CODE = { English: 'en', French: 'fr', Portuguese: 'pt', Spanish: 'es', Arabic: 'ar' };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      const url = new URL(req.url || '/', 'http://fake');
      const raw = Buffer.concat(chunks).toString();
      if (url.pathname === '/__calls') return send(200, { calls: state.calls });

      // OpenStreetMap Nominatim stand-in (place search / address lookup for Echat Chat locations).
      // "nowhere…" finds nothing; "placesdown…" fails like an outage.
      if (url.pathname === '/search' || url.pathname === '/reverse') {
        state.calls.push({ kind: 'places', path: url.pathname, q: url.searchParams.get('q') || '', agent: req.headers['user-agent'] || '' });
        if (url.pathname === '/reverse') {
          const lat = Number(url.searchParams.get('lat')), lon = Number(url.searchParams.get('lon'));
          return send(200, { lat: String(lat), lon: String(lon), name: 'Lumley Beach Road', display_name: `Lumley Beach Road, Freetown, Sierra Leone (${lat.toFixed(3)})`, address: { road: 'Lumley Beach Road', city: 'Freetown' } });
        }
        const q = (url.searchParams.get('q') || '').toLowerCase();
        if (q.startsWith('placesdown')) return send(503, { error: 'down' });
        if (q.startsWith('nowhere')) return send(200, []);
        return send(200, [
          { lat: '8.4657', lon: '-13.2317', name: 'National Stadium', display_name: 'National Stadium, Brookfields, Freetown, Sierra Leone', address: { amenity: 'National Stadium' } },
          { lat: '8.4840', lon: '-13.2299', name: 'Cotton Tree', display_name: 'Cotton Tree, Siaka Stevens Street, Freetown, Sierra Leone', address: { amenity: 'Cotton Tree' } }
        ]);
      }

      if (url.pathname === '/v1/messages' && req.method === 'POST') {
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch { /* empty */ }
        const system = typeof body.system === 'string' ? body.system : JSON.stringify(body.system || '');
        const target = NAME_TO_CODE[system.match(/into (\w+)/)?.[1]] || 'en';
        const content = String(body.messages?.[0]?.content || '');
        let items = [];
        try { items = JSON.parse(content.slice(content.indexOf('<items>') + 7, content.lastIndexOf('</items>'))); } catch { /* bad */ }
        const key = req.headers['x-api-key'] || String(req.headers.authorization || '').replace(/^Bearer /, '');
        state.calls.push({ kind: 'claude', texts: items.map(item => item.text), target, model: body.model });
        if (key !== FAKE_TRANSLATE_KEY) return send(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
        if (items.some(item => String(item.text).includes('CLAUDE_DOWN'))) return send(529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
        const out = items.map(item => { const lang = detect(String(item.text)); return { id: item.id, lang, text: lang === target ? item.text : `[${target}] ${item.text}` }; });
        return send(200, { id: 'msg_fake', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: JSON.stringify({ items: out }) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } });
      }

      if (url.pathname === '/get') {
        const form = new URLSearchParams(req.method === 'POST' ? raw : url.search);
        const q = form.get('q') || '';
        const [from, to] = (form.get('langpair') || '').split('|');
        state.calls.push({ kind: 'mymemory', method: req.method, q, from, to, de: form.get('de'), textInAddress: url.search.length > 0 });
        const fail = (message, status = '403') => send(200, { responseData: { translatedText: message }, quotaFinished: null, responseDetails: message, responseStatus: status, matches: '' });
        if (q.includes('FAIL_BUSY')) return send(503, {});
        if (q.includes('RATE_LIMIT')) return send(429, { responseStatus: 429, responseDetails: 'Too Many Requests' });
        if (q.includes('FLAKY')) { const n = (state.seen.get(q) || 0) + 1; state.seen.set(q, n); if (n === 1) return send(502, {}); }
        if (q.includes('FAIL_QUOTA')) {
          // FAIL_QUOTA_HOURS: the warning also says when it is available again (only used by the provider test).
          const warning = `MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY.${q.includes('FAIL_QUOTA_HOURS') ? ' NEXT AVAILABLE IN 3 HOURS' : ''}`;
          return send(200, { responseData: { translatedText: warning }, quotaFinished: true, responseDetails: warning, responseStatus: 429, matches: '' });
        }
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
    // MyMemory first, the fake Claude as the backup; pauses kept short so tests can watch them end.
    env: { TRANSLATE_PROVIDER: 'mymemory', MYMEMORY_ENDPOINT: url, TRANSLATE_FALLBACKS: 'claude', TRANSLATE_ANTHROPIC_API_KEY: FAKE_TRANSLATE_KEY, TRANSLATE_CLAUDE_BASE_URL: url, TRANSLATE_QUOTA_PAUSE_MS: '2500', TRANSLATE_BUSY_PAUSE_MS: '1500', TRANSLATE_RETRY_DELAY_MS: '100', NOMINATIM_URL: url, ECHAT_TEST_LIVE_MINUTE_MS: '400', ECHAT_TEST_EVENT_LEAD_MS: '1500' },
    close: () => new Promise(resolve => server.close(resolve))
  };
}
