/**
 * Regression tests for existing eChat features, on a private test copy (emulators + test server).
 *   npm run test:regression            server tests
 *   npm run test:regression -- --web   + website tests in Chrome (phone, tablet, desktop)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, startStack } from './harness/stack.mjs';
import { startFakeR2 } from './harness/fakeR2.mjs';
import { startFakeLiveKit } from './harness/fakeLiveKit.mjs';
import { startFakeTranslate } from './harness/fakeTranslate.mjs';

const web = process.argv.includes('--web');
// One run at a time: two runs would share tests/.run and the emulators and spoil each other's results.
const lock = path.join(ROOT, 'tests', '.run', 'run.lock');
fs.mkdirSync(path.dirname(lock), { recursive: true });
try {
  const other = Number(fs.readFileSync(lock, 'utf8'));
  if (other && other !== process.pid) { try { process.kill(other, 0); console.error(`Another test run (pid ${other}) is still going. Wait for it to finish.`); process.exit(2); } catch { /* stale lock */ } }
} catch { /* no lock */ }
fs.writeFileSync(lock, String(process.pid));
process.on('exit', () => { try { if (fs.readFileSync(lock, 'utf8') === String(process.pid)) fs.unlinkSync(lock); } catch { /* ignore */ } });
// The test copy runs eChat Learning switched on (off / admins-only are covered by tests/learning), with a
// test platform admin for moderation.
const TEST_ADMIN = { email: 'learning.admin@gmail.com', password: 'Test-Admin-Only-2026' };
// Lesson files go to a local stand-in for Cloudflare R2 (never the real bucket).
const fakeR2 = await startFakeR2();
const fakeLiveKit = await startFakeLiveKit();
// Tests read the stand-in's stream keys (ingresses) at FAKE_LIVEKIT_URL/__ingress.
process.env.FAKE_LIVEKIT_URL = fakeLiveKit.url.replace(/^ws:/, 'http:');
// Translation goes to a local stand-in for Google Cloud Translation (never the real one); tests read its calls.
const fakeTranslate = await startFakeTranslate();
process.env.FAKE_TRANSLATE_URL = fakeTranslate.url;
const stack = await startStack({ web, env: { LEARNING_ENABLED: 'on', ADMIN_EMAIL: TEST_ADMIN.email, ADMIN_BOOTSTRAP_PASSWORD: TEST_ADMIN.password, LIVE_CONNECT_SILENCE_MS: '6000', ...fakeR2.env, ...fakeLiveKit.env, ...fakeTranslate.env } });
const files = ['regression', 'learning'].flatMap(folder => fs.readdirSync(path.join(ROOT, 'tests', folder))
  .filter(name => name.endsWith('.test.mjs') && (web || !name.startsWith('browser')))
  // TEST_ONLY=browser (part of a file name): run just those files, for quick checks while fixing something.
  // Several: TEST_ONLY=chatReliability,browserChatVoice
  .filter(name => !process.env.TEST_ONLY || process.env.TEST_ONLY.split(',').some(part => part && name.includes(part)))
  .map(name => path.join('tests', folder, name)));
const code = await new Promise(resolve => {
  const child = spawn(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=spec', ...(process.env.TEST_NAME ? [`--test-name-pattern=${process.env.TEST_NAME}`] : []), ...files], { cwd: ROOT, stdio: 'inherit' });
  child.on('exit', resolve);
});
await stack.stop();
await fakeR2.close();
await fakeLiveKit.close();
await fakeTranslate.close();
process.exit(code ?? 1);
