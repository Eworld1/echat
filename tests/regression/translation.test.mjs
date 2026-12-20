// Message translation for Echat Chat (server/translation.ts) against local stand-ins for MyMemory (the default
// provider) and Google (tests/harness/fakeTranslate.mjs). The real services are never called.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount } from '../harness/client.mjs';

const FAKE = process.env.FAKE_TRANSLATE_URL;
const googleCalls = async () => (await (await fetch(`${FAKE}/__calls`)).json()).calls;
const translateCalls = async () => (await googleCalls()).filter(item => item.kind === 'mymemory');
let unique = 0;
const fresh = text => { unique += 1; return `${text} ${Date.now().toString(36)}-${unique}`; };

/** Bundle the server module so its provider can be tested on its own. */
async function loadModule() {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { build } = await import('esbuild');
  const { RUN } = await import('../harness/stack.mjs');
  const bundle = path.join(RUN, `translation-${process.pid}-${Date.now()}.mjs`);
  await build({ stdin: { contents: "export { googleProvider, myMemoryProvider, splitForLimit, TranslateSetupError, TranslateBusyError, TranslateQuotaError } from './server/translation.ts'; export { MongoDriver } from './server/mongoDriver.ts'; export { createStoreFactory } from './server/learning/store.ts';", resolveDir: path.resolve('.'), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'warning' });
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

  it('a message already in my language comes back unchanged (same: true), even when MyMemory refuses it', async () => {
    const person = await newAccount('French Reader');
    const text = fresh('Bonjour mon ami');
    const res = await call(person, 'POST', '/api/translate', { texts: [text], target: 'fr' });
    assert.deepEqual(res.json.translations, [{ text, detected: 'fr', same: true }]);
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

  it('service down: a clear "try again" error, nothing wrong cached', async () => {
    const person = await newAccount('Busy Day');
    const text = fresh('FAIL_BUSY please');
    let res = await call(person, 'POST', '/api/translate', { texts: [text], target: 'es' });
    assert.equal(res.status, 503);
    assert.equal(res.json.code, 'busy');
    assert.match(res.json.error, /try again/i);
    const before = (await translateCalls()).length;
    res = await call(person, 'POST', '/api/translate', { texts: [text], target: 'es' });
    assert.equal(res.status, 503);
    assert.equal((await translateCalls()).length, before + 1, 'asked again: the failure was not cached');
  });

  it('daily quota used up: translation pauses (cached ones still work), then comes back', async () => {
    const person = await newAccount('Quota Day');
    const cached = fresh('Already translated before the quota');
    assert.equal((await call(person, 'POST', '/api/translate', { texts: [cached], target: 'fr' })).status, 200);
    let res = await call(person, 'POST', '/api/translate', { texts: [fresh('FAIL_QUOTA now')], target: 'fr' });
    assert.equal(res.status, 503);
    assert.equal(res.json.code, 'quota', 'the phone shows "reached today\'s free limit" for this code');
    const before = (await translateCalls()).length;
    res = await call(person, 'POST', '/api/translate', { texts: [fresh('New words during the pause')], target: 'fr' });
    assert.equal(res.json.code, 'quota', 'paused: MyMemory is not asked again');
    assert.equal((await translateCalls()).length, before);
    res = await call(person, 'POST', '/api/translate', { texts: [cached], target: 'fr' });
    assert.equal(res.status, 200, 'cached translations still work during the pause');
    await new Promise(resolve => setTimeout(resolve, 1700)); // the test server pauses 1.5 s (1 hour in production)
    res = await call(person, 'POST', '/api/translate', { texts: [fresh('After the pause')], target: 'fr' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
  });

  it('rate limits: requests per minute and characters per hour for one person', async () => {
    const person = await newAccount('Fast Tapper');
    const text = fresh('Hello there');
    let last;
    for (let i = 0; i < 61; i += 1) last = await call(person, 'POST', '/api/translate', { texts: [text], target: 'fr' });
    assert.equal(last.status, 429, 'more than 60 requests a minute');
    assert.equal(last.json.code, 'limit');
    const heavy = await newAccount('Heavy Reader');
    // The test server allows 200,000 characters a day: one person may use 40% an hour.
    let status = 200;
    for (let i = 0; i < 20 && status === 200; i += 1) status = (await call(heavy, 'POST', '/api/translate', { texts: [fresh('Long words. '.repeat(400))], target: 'es' })).status;
    assert.equal(status, 429, 'stopped after the hourly share');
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

  it('providers on their own: MyMemory errors, splitting, Google key in a header', async () => {
    const { googleProvider, myMemoryProvider, splitForLimit, TranslateSetupError, TranslateBusyError, TranslateQuotaError, cleanup } = await loadModule();
    try {
      // Splitting keeps every character, in order, under the limit (also Arabic and one very long word).
      for (const text of ['Short.', 'One. Two! Three? '.repeat(60), 'مرحبا بك. '.repeat(80), 'x'.repeat(1300), 'line\n\n'.repeat(200)]) {
        const pieces = splitForLimit(text, 450);
        assert.equal(pieces.join(''), text);
        assert.ok(pieces.every(piece => Buffer.byteLength(piece) <= 450));
      }
      const mm = myMemoryProvider({ endpoint: FAKE, email: 'ops@example.com' });
      assert.deepEqual(await mm.translate(['Hello', 'Bonjour'], 'en'), [{ text: 'Hello', detected: 'en' }, { text: '[en] Bonjour', detected: 'fr' }], 'already English: kept; French: translated');
      assert.equal((await googleCalls()).filter(item => item.kind === 'mymemory').at(-1).de, 'ops@example.com', 'MYMEMORY_EMAIL goes as "de"');
      await assert.rejects(() => mm.translate(['FAIL_QUOTA'], 'fr'), TranslateQuotaError);
      await assert.rejects(() => mm.translate(['FAIL_BUSY'], 'fr'), TranslateBusyError);
      await assert.rejects(() => myMemoryProvider({ endpoint: 'http://127.0.0.1:9' }).translate(['Hello'], 'fr'), TranslateBusyError, 'cannot reach MyMemory');
      await assert.rejects(() => mm.translate(['Hello'], 'kri'), /not supported/);
      assert.equal(myMemoryProvider({}).dailyChars, 4500, 'anonymous: stays under 5,000 a day');
      assert.equal(mm.dailyChars, 45000, 'with an e-mail: under 50,000');

      const good = googleProvider('test-translate-key-never-real', FAKE);
      assert.deepEqual(await good.translate(['Hello'], 'ar'), [{ text: '[ar] Hello', detected: 'en' }]);
      await assert.rejects(() => googleProvider('wrong-key', FAKE).translate(['Hello'], 'fr'), TranslateSetupError, 'a wrong key is a setup problem');
      await assert.rejects(() => good.translate(['FAIL_BUSY'], 'fr'), TranslateBusyError, 'quota is "busy", not setup');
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
