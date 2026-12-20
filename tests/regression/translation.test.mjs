// Message translation for Echat Chat (server/translation.ts) against local stand-ins for MyMemory (first provider),
// Claude (the backup) and Google (tests/harness/fakeTranslate.mjs). The real services are never called.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount } from '../harness/client.mjs';

const FAKE = process.env.FAKE_TRANSLATE_URL;
const googleCalls = async () => (await (await fetch(`${FAKE}/__calls`)).json()).calls;
const translateCalls = async () => (await googleCalls()).filter(item => item.kind === 'mymemory');
const claudeCalls = async () => (await googleCalls()).filter(item => item.kind === 'claude');
const sleepMs = ms => new Promise(resolve => setTimeout(resolve, ms));
let unique = 0;
const fresh = text => { unique += 1; return `${text} ${Date.now().toString(36)}-${unique}`; };

/** Bundle the server module so its provider can be tested on its own. */
async function loadModule() {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { build } = await import('esbuild');
  const { RUN } = await import('../harness/stack.mjs');
  const bundle = path.join(RUN, `translation-${process.pid}-${Date.now()}.mjs`);
  await build({ stdin: { contents: "export { googleProvider, myMemoryProvider, claudeProvider, splitForLimit, clearlyIn, TranslateSetupError, TranslateBusyError, TranslateQuotaError } from './server/translation.ts'; export { MongoDriver } from './server/mongoDriver.ts'; export { createStoreFactory } from './server/learning/store.ts';", resolveDir: path.resolve('.'), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'warning' });
  const mod = await import(bundle);
  return { ...mod, cleanup: () => fs.rmSync(bundle, { force: true }) };
}

describe('translation', () => {
  it('languages: sign-in needed, the five languages; Krio not offered (MyMemory rejects it)', async () => {
    assert.equal((await call(null, 'GET', '/api/translate/languages')).status, 401);
    const person = await newAccount('Lang Reader');
    const res = await call(person, 'GET', '/api/translate/languages');
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.enabled, true);
    assert.equal(res.json.provider, 'mymemory');
    assert.deepEqual(res.json.languages.map(item => item.code), ['en', 'fr', 'pt', 'es', 'ar']);
    assert.equal(res.json.languages.find(item => item.code === 'fr').beta, false);
    assert.equal((await call(person, 'POST', '/api/translate', { texts: ['Good morning'], target: 'kri' })).status, 400, 'Krio is refused, not sent');
  });

  it('translates (language found by itself), sends text only in the request body, never twice (cache)', async () => {
    const person = await newAccount('Translator');
    const other = await newAccount('Second Reader');
    const text = fresh('Good morning, how is the family?');
    const before = (await translateCalls()).length;
    let res = await call(person, 'POST', '/api/translate', { texts: [text], target: 'fr' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.json.translations, [{ text: `[fr] ${text}`, detected: 'en', same: false }]);
    let calls = await translateCalls();
    assert.equal(calls.length, before + 1);
    assert.equal(calls.at(-1).method, 'POST');
    assert.equal(calls.at(-1).from, 'autodetect', 'MyMemory finds the language');
    assert.equal(calls.at(-1).textInAddress, false, 'message text never in the web address');
    assert.equal(calls.at(-1).de, null, 'no e-mail sent unless MYMEMORY_EMAIL is set');

    // The same text again, by the same person or anyone else: from the cache.
    res = await call(person, 'POST', '/api/translate', { texts: [text], target: 'fr' });
    assert.equal(res.json.translations[0].text, `[fr] ${text}`);
    res = await call(other, 'POST', '/api/translate', { texts: [text, text], target: 'fr' });
    assert.deepEqual(res.json.translations.map(item => item.text), [`[fr] ${text}`, `[fr] ${text}`]);
    assert.equal((await translateCalls()).length, before + 1, 'no repeat call to MyMemory');

    // A batch: only the texts not cached are sent, results in order.
    const second = fresh('See you tomorrow');
    res = await call(other, 'POST', '/api/translate', { texts: [text, second], target: 'fr' });
    assert.deepEqual(res.json.translations.map(item => item.text), [`[fr] ${text}`, `[fr] ${second}`], 'order kept');
    calls = await translateCalls();
    assert.equal(calls.length, before + 2);
    assert.equal(calls.at(-1).q, second);
  });

  it('English, French, Spanish, Portuguese and Arabic, both ways', async () => {
    const person = await newAccount('Many Languages');
    const pairs = [
      [fresh('Where is the market?'), 'es', 'en'], [fresh('Where is the market?'), 'pt', 'en'], [fresh('Where is the market?'), 'ar', 'en'],
      [fresh('Bonjour, ça va?'), 'en', 'fr'], [fresh('Hola amigo'), 'en', 'es'], [fresh('Hola amigo'), 'fr', 'es'], [`${fresh('x')} مرحبا`, 'en', 'en']
    ];
    for (const [text, target, from] of pairs) {
      const res = await call(person, 'POST', '/api/translate', { texts: [text], target });
      assert.equal(res.status, 200, `${from} -> ${target}: ${JSON.stringify(res.json)}`);
      assert.equal(res.json.translations[0].text, `[${target}] ${text}`, `${from} -> ${target}`);
    }
  });

  it('long messages are split under 500 bytes and put back together in order', async () => {
    const person = await newAccount('Long Writer');
    const sentence = n => `This is sentence number ${n} of a long message about the market in Freetown today. `;
    const text = fresh(Array.from({ length: 20 }, (_, i) => sentence(i + 1)).join('') + '\n\nLast line with é and ñ and مرحبا.');
    const before = (await translateCalls()).length;
    const res = await call(person, 'POST', '/api/translate', { texts: [text], target: 'es' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const calls = (await translateCalls()).slice(before);
    assert.ok(calls.length >= 4, `split into ${calls.length} pieces`);
    assert.ok(calls.every(item => Buffer.byteLength(item.q) <= 500), 'every piece fits MyMemory\'s limit');
    assert.equal(calls[0].from, 'autodetect');
    assert.ok(calls.slice(1).every(item => item.from === 'en'), 'the language found first is used for the rest');
    const rebuilt = calls.map(item => item.q);
    for (const piece of rebuilt) assert.ok(res.json.translations[0].text.includes(`[es] ${piece}`), 'each piece in its place');
    assert.equal(res.json.translations[0].text.replace(/\[es\] /g, ''), text, 'nothing lost or doubled, spaces and line breaks kept');
  });

  it('already in my language: answered without asking any service (common words / alphabet), or when MyMemory says so', async () => {
    const person = await newAccount('French Reader');
    const before = (await googleCalls()).length;
    const french = fresh('Bonjour mon ami, ça va bien');
    let res = await call(person, 'POST', '/api/translate', { texts: [french], target: 'fr' });
    assert.deepEqual(res.json.translations, [{ text: french, detected: 'fr', same: true }]);
    const english = fresh('Thanks bro, welcome to the family');
    res = await call(person, 'POST', '/api/translate', { texts: [english], target: 'en' });
    assert.equal(res.json.translations[0].same, true);
    const arabic = 'مرحبا بك يا صديقي';
    res = await call(person, 'POST', '/api/translate', { texts: [arabic], target: 'ar' });
    assert.equal(res.json.translations[0].same, true);
    assert.equal((await googleCalls()).length, before, 'no service was asked for any of them');
    // Unknown words: MyMemory is asked, and says it is already English.
    const odd = fresh('Zebra quokka xylophone');
    res = await call(person, 'POST', '/api/translate', { texts: [odd], target: 'en' });
    assert.deepEqual(res.json.translations, [{ text: odd, detected: 'en', same: true }]);
  });

  it('checks what is sent: language, number of messages, length', async () => {
    const person = await newAccount('Careful Sender');
    assert.equal((await call(null, 'POST', '/api/translate', { texts: ['hi'], target: 'fr' })).status, 401);
    assert.equal((await call(person, 'POST', '/api/translate', { texts: ['hi'], target: 'de' })).status, 400, 'German is not offered');
    assert.equal((await call(person, 'POST', '/api/translate', { texts: ['hi'], target: 'fr', source: 'xx' })).status, 400);
    assert.equal((await call(person, 'POST', '/api/translate', { texts: [], target: 'fr' })).status, 400);
    assert.equal((await call(person, 'POST', '/api/translate', { texts: ['  '], target: 'fr' })).status, 400);
    assert.equal((await call(person, 'POST', '/api/translate', { texts: [42], target: 'fr' })).status, 400);
    assert.equal((await call(person, 'POST', '/api/translate', { texts: Array(26).fill('hi'), target: 'fr' })).status, 400, 'at most 25 at a time');
    assert.equal((await call(person, 'POST', '/api/translate', { texts: ['x'.repeat(5001)], target: 'fr' })).status, 400, 'too long');
    assert.equal((await call(person, 'POST', '/api/translate', { texts: ['x'.repeat(4000), 'y'.repeat(4000), 'z'.repeat(4001)], target: 'fr' })).status, 400, 'too much at once');
  });

  it('a temporary failure is retried once, and works (no backup needed)', async () => {
    const person = await newAccount('Flaky Network');
    const text = fresh('FLAKY connection today');
    const [mmBefore, clBefore] = [(await translateCalls()).length, (await claudeCalls()).length];
    const res = await call(person, 'POST', '/api/translate', { texts: [text], target: 'pt' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.translations[0].text, `[pt] ${text}`);
    assert.equal((await translateCalls()).length, mmBefore + 2, 'asked MyMemory twice (failed, then retried)');
    assert.equal((await claudeCalls()).length, clBefore, 'the backup was not needed');
  });

  it('MyMemory busy ("too many requests" now, or down): the backup translates; it is NOT treated as a daily limit', async () => {
    const person = await newAccount('Busy Day');
    const clBefore = (await claudeCalls()).length;
    const text = fresh('RATE_LIMIT right now please');
    let res = await call(person, 'POST', '/api/translate', { texts: [text], target: 'es' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.translations[0].text, `[es] ${text}`, 'translated by the backup');
    assert.equal((await claudeCalls()).length, clBefore + 1);
    // Right after, MyMemory is asked again for new words (a busy moment does not pause it for an hour).
    const mmBefore = (await translateCalls()).length;
    res = await call(person, 'POST', '/api/translate', { texts: [fresh('Next message after the busy moment')], target: 'es' });
    assert.equal(res.status, 200);
    assert.equal((await translateCalls()).length, mmBefore + 1, 'MyMemory used again');
    // Service down: same, the backup answers.
    res = await call(person, 'POST', '/api/translate', { texts: [fresh('FAIL_BUSY server down')], target: 'es' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.match(res.json.translations[0].text, /^\[es\] FAIL_BUSY/);
  });

  it('MyMemory quota used up: the backup takes over, MyMemory is not asked again until it is back', async () => {
    await sleepMs(1600); // earlier failures may have rested MyMemory for a moment (1.5 s on the test server)
    const person = await newAccount('Quota Day');
    const cached = fresh('Already translated before the quota');
    assert.equal((await call(person, 'POST', '/api/translate', { texts: [cached], target: 'fr' })).status, 200);
    let res = await call(person, 'POST', '/api/translate', { texts: [fresh('FAIL_QUOTA now')], target: 'fr' });
    assert.equal(res.status, 200, 'the backup translated it');
    assert.match(res.json.translations[0].text, /^\[fr\] FAIL_QUOTA now/);
    const mmBefore = (await translateCalls()).length;
    const clBefore = (await claudeCalls()).length;
    res = await call(person, 'POST', '/api/translate', { texts: [fresh('New words during the pause')], target: 'fr' });
    assert.equal(res.status, 200);
    assert.equal((await translateCalls()).length, mmBefore, 'MyMemory is not asked while its quota is used up');
    assert.equal((await claudeCalls()).length, clBefore + 1, 'straight to the backup');
    res = await call(person, 'POST', '/api/translate', { texts: [cached], target: 'fr' });
    assert.equal(res.status, 200, 'cached translations still work');
    await sleepMs(2700); // the test server rests MyMemory 2.5 s after a quota answer (1 hour, or what MyMemory says, in production)
    res = await call(person, 'POST', '/api/translate', { texts: [fresh('After the pause')], target: 'fr' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal((await translateCalls()).length, mmBefore + 1, 'MyMemory is used again');
  });

  it('all providers fail: a friendly "unavailable" answer (never a made-up translation), nothing cached, Retry works', async () => {
    await sleepMs(1600);
    const person = await newAccount('Bad Day');
    const text = fresh('FAIL_BUSY and CLAUDE_DOWN together');
    let res = await call(person, 'POST', '/api/translate', { texts: [text], target: 'ar' });
    assert.equal(res.status, 503);
    assert.equal(res.json.code, 'unavailable', 'the phone shows "Translation unavailable right now" with Retry');
    assert.ok(!JSON.stringify(res.json).includes('[ar]'), 'nothing pretended');
    const before = (await googleCalls()).length;
    res = await call(person, 'POST', '/api/translate', { texts: [text], target: 'ar' });
    assert.equal(res.status, 503);
    assert.ok((await googleCalls()).length > before, 'Retry really asks again (the failure was not cached)');
    await sleepMs(1600); // providers that kept failing rest 1.5 s here (1 minute in production)
    res = await call(person, 'POST', '/api/translate', { texts: [fresh('Back to normal')], target: 'ar' });
    assert.equal(res.status, 200, 'works again once a provider answers');
  });

  it('no daily limits of Echat\'s own; abuse protection per minute only', async () => {
    const person = await newAccount('Fast Tapper');
    const text = fresh('Hello there');
    let last;
    for (let i = 0; i < 61; i += 1) last = await call(person, 'POST', '/api/translate', { texts: [text], target: 'fr' });
    assert.equal(last.status, 429, 'more than 60 requests a minute');
    assert.equal(last.json.code, 'limit');
    assert.match(last.json.error, /wait a moment/i);
    const heavy = await newAccount('Heavy Reader');
    let status = 200; let sent = 0;
    for (let i = 0; i < 12 && status === 200; i += 1) { status = (await call(heavy, 'POST', '/api/translate', { texts: [fresh('Long words. '.repeat(400))], target: 'es' })).status; sent += status === 200 ? 1 : 0; }
    assert.equal(status, 429, 'about 30,000 characters a minute at most');
    assert.ok(sent >= 6, `${sent} long messages went through first (no small daily cap)`);
    const neighbour = await newAccount('Neighbour');
    assert.equal((await call(neighbour, 'POST', '/api/translate', { texts: [fresh('Hi neighbour')], target: 'es' })).status, 200, 'other people are not blocked');
  });

  it('my language and auto-translate are saved on the account (chat settings)', async () => {
    const person = await newAccount('Settings Translator');
    let res = await call(person, 'PATCH', '/api/me/chat-settings', { translate: { language: 'pt' } });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.json.settings.translate, { language: 'pt', auto: false });
    res = await call(person, 'PATCH', '/api/me/chat-settings', { translate: { auto: true } });
    assert.deepEqual(res.json.settings.translate, { language: 'pt', auto: true }, 'only the part sent changes');
    assert.equal((await call(person, 'PATCH', '/api/me/chat-settings', { translate: { language: 'xx' } })).status, 400);
    assert.equal((await call(person, 'PATCH', '/api/me/chat-settings', { translate: { auto: 'yes' } })).status, 400);
    assert.equal((await call(person, 'PATCH', '/api/me/chat-settings', { translate: null })).status, 400);
    res = await call(person, 'GET', '/api/me/chat-settings');
    assert.deepEqual(res.json.settings.translate, { language: 'pt', auto: true }, 'still there when the app opens again');
  });

  it('providers on their own: MyMemory, Claude, Google, splitting, "already in my language" check', async () => {
    const { googleProvider, myMemoryProvider, claudeProvider, splitForLimit, clearlyIn, TranslateSetupError, TranslateBusyError, TranslateQuotaError, cleanup } = await loadModule();
    try {
      // Splitting keeps every character, in order, under the limit (also Arabic and one very long word).
      for (const text of ['Short.', 'One. Two! Three? '.repeat(60), 'مرحبا بك. '.repeat(80), 'x'.repeat(1300), 'line\n\n'.repeat(200)]) {
        const pieces = splitForLimit(text, 450);
        assert.equal(pieces.join(''), text);
        assert.ok(pieces.every(piece => Buffer.byteLength(piece) <= 450));
      }
      // The quick check only says "yes" when it is sure.
      assert.equal(clearlyIn('Thanks bro', 'en'), true);
      assert.equal(clearlyIn('Welcome to Echat chat family bro', 'en'), true);
      assert.equal(clearlyIn('Bonjour mon ami', 'en'), false);
      assert.equal(clearlyIn('Bonjour mon ami', 'fr'), true);
      assert.equal(clearlyIn('Hola amigo, ¿cómo estás?', 'es'), true);
      assert.equal(clearlyIn('Hola amigo', 'pt'), false);
      assert.equal(clearlyIn('مرحبا بك', 'ar'), true);
      assert.equal(clearlyIn('مرحبا بك', 'en'), false);
      assert.equal(clearlyIn('下午', 'en'), false, 'Chinese goes to the provider');
      assert.equal(clearlyIn('Zebra quokka', 'en'), false, 'unsure: ask the provider');

      const mm = myMemoryProvider({ endpoint: FAKE, email: 'ops@example.com' });
      assert.deepEqual(await mm.translate(['Hello', 'Bonjour'], 'en'), [{ text: 'Hello', detected: 'en' }, { text: '[en] Bonjour', detected: 'fr' }], 'already English: kept; French: translated');
      assert.equal((await translateCalls()).at(-1).de, 'ops@example.com', 'MYMEMORY_EMAIL goes as "de"');
      await assert.rejects(() => mm.translate(['FAIL_QUOTA'], 'fr'), error => error instanceof TranslateQuotaError && error.retryAfterMs === undefined, 'its daily quota message');
      await assert.rejects(() => mm.translate(['FAIL_QUOTA_HOURS'], 'fr'), error => error instanceof TranslateQuotaError && error.retryAfterMs === 3 * 3600_000, '"next available in 3 hours" is respected');
      await assert.rejects(() => mm.translate(['RATE_LIMIT'], 'fr'), error => error instanceof TranslateBusyError && !(error instanceof TranslateQuotaError), 'HTTP 429 = busy right now, not the daily quota');
      await assert.rejects(() => mm.translate(['FAIL_BUSY'], 'fr'), TranslateBusyError);
      await assert.rejects(() => myMemoryProvider({ endpoint: 'http://127.0.0.1:9' }).translate(['Hello'], 'fr'), TranslateBusyError, 'network down');
      await assert.rejects(() => mm.translate(['Hello'], 'kri'), /not supported/);

      const claude = claudeProvider({ apiKey: 'test-translate-key-never-real', baseURL: FAKE });
      assert.deepEqual(await claude.translate(['Bonjour mon ami', 'Hello friend', 'See you'], 'ar'), [{ text: '[ar] Bonjour mon ami', detected: 'fr' }, { text: '[ar] Hello friend', detected: 'en' }, { text: '[ar] See you', detected: 'en' }]);
      const last = (await claudeCalls()).at(-1);
      assert.equal(last.model, 'claude-haiku-5-5');
      assert.equal(last.target, 'ar');
      await assert.rejects(() => claudeProvider({ apiKey: 'wrong', baseURL: FAKE }).translate(['Hello'], 'fr'), TranslateSetupError, 'wrong key = setup problem');
      await assert.rejects(() => claude.translate(['CLAUDE_DOWN'], 'fr'), TranslateBusyError, 'overloaded = busy');

      const good = googleProvider('test-translate-key-never-real', FAKE);
      assert.deepEqual(await good.translate(['Hello'], 'ar'), [{ text: '[ar] Hello', detected: 'en' }]);
      await assert.rejects(() => googleProvider('wrong-key', FAKE).translate(['Hello'], 'fr'), TranslateSetupError, 'a wrong key is a setup problem');
      await assert.rejects(() => good.translate(['FAIL_BUSY'], 'fr'), TranslateBusyError, 'rate limit is "busy", not setup');
      const entity = googleProvider('k', 'http://unused', async () => new Response(JSON.stringify({ data: { translations: [{ translatedText: 'l&#39;école &amp; Tom', detectedSourceLanguage: 'en' }] } }), { status: 200 }));
      assert.equal((await entity.translate(['x'], 'fr'))[0].text, "l'école & Tom");
    } finally { cleanup(); }
  });
});

// The translation cache on MongoDB: its own collection, removed by MongoDB itself after 30 days (TTL index).
describe('translation cache on MongoDB', () => {
  if (!process.env.ECHAT_TEST_MONGO_URI) { it('needs a test MongoDB', { skip: 'set ECHAT_TEST_MONGO_URI to a throw-away MongoDB to run this' }, () => {}); return; }
  it('own collection with a TTL index', async () => {
    const { MongoDriver, createStoreFactory, cleanup } = await loadModule();
    const url = new URL(process.env.ECHAT_TEST_MONGO_URI);
    url.pathname = `/echat_tr_test_${Date.now().toString(36)}`;
    const driver = new MongoDriver(url.toString());
    await driver.connect();
    try {
      const store = createStoreFactory({ translations: [{ key: { expireAt: 1 }, expireAfterSeconds: 0 }] }, 'echat_', 'translations')({ mode: 'mongodb', database: () => driver.database() });
      const cache = store.collection('translations');
      await cache.insert({ id: 't_1', createdAt: 1, updatedAt: 1, target: 'fr', detected: 'en', text: '[fr] hi', provider: 'google', expireAt: new Date(Date.now() + 1000) });
      assert.equal((await cache.get('t_1')).text, '[fr] hi');
      const indexes = await driver.database().collection('echat_translations').indexes();
      assert.ok(indexes.some(index => index.key.expireAt === 1 && index.expireAfterSeconds === 0), 'TTL index');
    } finally {
      await driver.database().dropDatabase();
      await driver.close();
      cleanup();
    }
  });
});
