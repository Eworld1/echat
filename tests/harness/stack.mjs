/**
 * Starts a private copy of eChat for tests:
 *   Firebase Auth + Firestore emulators (ports 9099 / 8085), the eChat server built from this folder with a
 *   fresh test database, and (optionally) the website built to talk to them.
 * Nothing touches production: no real keys, no real database, emails go to a file.
 */
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const RUN = path.join(ROOT, 'tests', '.run');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const log = (...args) => console.log('[stack]', ...args);

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.unref();
  server.on('error', reject);
  server.listen(0, () => { const { port } = server.address(); server.close(() => resolve(port)); });
});
const reachable = async url => { try { await fetch(url, { signal: AbortSignal.timeout(2000) }); return true; } catch { return false; } };

async function ensureEmulators(children) {
  if (await reachable('http://127.0.0.1:9099') && await reachable('http://127.0.0.1:8085')) { log('using running Firebase emulators'); return; }
  log('starting Firebase emulators (needs Java)…');
  // Firebase only accepts a rules file inside the config's own folder: run from a copy with the app's real rules.
  const dir = path.join(RUN, 'emulator');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'firestore.rules'), path.join(dir, 'firestore.rules'));
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'firebase.json'), 'utf8'));
  config.firestore = { ...config.firestore, rules: 'firestore.rules' };
  fs.writeFileSync(path.join(dir, 'firebase.json'), JSON.stringify(config, null, 2));
  const child = spawn('npx', ['-y', 'firebase-tools@13.29.1', 'emulators:start', '--only', 'auth,firestore', '--project', 'demo-echat', '--config', path.join(dir, 'firebase.json')], { cwd: dir, stdio: ['ignore', fs.openSync(path.join(RUN, 'emulators.log'), 'w'), fs.openSync(path.join(RUN, 'emulators.log'), 'a')] });
  children.push(child);
  for (let i = 0; i < 120; i++) {
    if (await reachable('http://127.0.0.1:9099') && await reachable('http://127.0.0.1:8085')) return;
    if (child.exitCode !== null) throw new Error('The Firebase emulators stopped. See tests/.run/emulators.log (if it says Java is missing, set JAVA_HOME to a JDK 11+).');
    await sleep(1000);
  }
  throw new Error('The Firebase emulators did not start in 2 minutes. See tests/.run/emulators.log');
}

function makeKeys() {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const keyFile = path.join(RUN, 'test-key.pem');
  const certFile = path.join(RUN, 'test-cert.pem');
  fs.writeFileSync(keyFile, keyPem);
  execFileSync('openssl', ['req', '-x509', '-new', '-key', keyFile, '-days', '2', '-subj', '/CN=echat-test', '-out', certFile], { stdio: 'ignore' });
  const serviceAccount = { type: 'service_account', project_id: 'demo-echat', private_key_id: 'test', private_key: keyPem, client_email: 'tests@demo-echat.iam.gserviceaccount.com', client_id: '0', token_uri: 'https://oauth2.googleapis.com/token' };
  return { keyFile, certFile, serviceAccount };
}

async function buildServer() {
  const { build } = await import('esbuild');
  const outfile = path.join(RUN, 'server.mjs');
  await build({ entryPoints: [path.join(ROOT, 'server.ts')], bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile, logLevel: 'warning' });
  return outfile;
}

/**
 * The app's database. Production has TWO: the app (and the Echat server) use a named database, the Go Live
 * functions keep lives in (default). ECHAT_TEST_APP_DB=<name> runs the tests the same way (Live tests must
 * pass like that: reading live data from the app's database is what broke comments in production).
 */
const APP_DB = (process.env.ECHAT_TEST_APP_DB || '(default)').trim();

async function buildWeb(apiUrl) {
  const outDir = path.join(RUN, 'web');
  const { build } = await import('vite');
  const react = (await import('@vitejs/plugin-react')).default;
  const tailwind = (await import('@tailwindcss/vite')).default;
  const { openSourceLicences } = await import('../../scripts/vite-open-source-licences.mjs');
  process.env.VITE_API_URL = apiUrl;
  process.env.VITE_SOCKET_URL = apiUrl;
  // The same Firebase project and database as the test server (as in production, where both use the real
  // project): what the app writes in Firestore (calls, profiles) is what the server reads.
  process.env.VITE_FIREBASE_PROJECT_ID = 'demo-echat';
  process.env.VITE_FIREBASE_DATABASE_ID = APP_DB;
  // Echat Live's data is where the Go Live functions write: (default), as in production.
  process.env.VITE_LIVE_FIREBASE_DATABASE_ID = '(default)';
  await build({
    root: ROOT, configFile: false, logLevel: 'warn', cacheDir: path.join(RUN, 'vite-cache'),
    build: { outDir, emptyOutDir: true, minify: false, rollupOptions: { input: { main: path.join(ROOT, 'index.html'), messenger: path.join(ROOT, 'messenger.html'), chat: path.join(ROOT, 'chat.html') } } },
    plugins: [react(), tailwind(), openSourceLicences(), {
      name: 'echat-test-emulators', enforce: 'pre',
      // The test website signs in to the emulators, never to the real Firebase project.
      transform(code, id) {
        if (!id.endsWith('src/services/firebase.ts')) return null;
        return `${code}\nimport { connectAuthEmulator } from 'firebase/auth';\nimport { connectFirestoreEmulator } from 'firebase/firestore';\nconnectAuthEmulator(auth, 'http://localhost:9099', { disableWarnings: true });\nconnectFirestoreEmulator(firestoreInstance, 'localhost', 8085);\nif (liveFirestoreInstance !== firestoreInstance) connectFirestoreEmulator(liveFirestoreInstance, 'localhost', 8085);`;
      }
    }]
  });
  return outDir;
}

/** The Go Live functions Vercel runs in production (api/live/[...route].ts), built for the test stand-in. */
async function buildLiveFunctions() {
  const { build } = await import('esbuild');
  const outfile = path.join(RUN, 'live-functions.mjs');
  await build({ entryPoints: [path.join(ROOT, 'api', 'live', '[...route].ts')], bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile, logLevel: 'warning' });
  return outfile;
}

/** Production sends these /api/live/* calls to Vercel on the website's own address (src/services/apiBase.ts). */
const VERCEL_LIVE = /^\/api\/live\/(auth|start|end|heartbeat|like|current|watch|publish|stream-keys?|stream-key\/reset|viewer\/(?:join|leave)|react|status|rtmp-details|rtmp-status|schedule|room|rejoin|stats|webhook)(?:\?|$)/;

function serveStatic(dir, port, livePort = 0) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
  const server = http.createServer((req, res) => {
    if (livePort && VERCEL_LIVE.test(req.url || '')) {
      const forward = http.request({ host: '127.0.0.1', port: livePort, path: req.url, method: req.method, headers: req.headers }, answer => { res.writeHead(answer.statusCode || 502, answer.headers); answer.pipe(res); });
      forward.on('error', () => { res.writeHead(502, { 'content-type': 'application/json' }); res.end('{"error":"live functions not running"}'); });
      req.pipe(forward);
      return;
    }
    const clean = decodeURIComponent((req.url || '/').split('?')[0]);
    let file = path.join(dir, clean);
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dir, clean === '/chat' || clean.startsWith('/chat/') ? 'chat.html' : clean.startsWith('/messenger') ? 'messenger.html' : 'index.html');
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => server.listen(port, () => resolve(server)));
}

/** Start everything. `web: true` also builds and serves the website (slower). */
export async function startStack({ web = false, env = {} } = {}) {
  // firebase-admin needs @google-cloud/firestore, which npm only installs on Node 22+ (what Render uses).
  try { await import('@google-cloud/firestore'); }
  catch { throw new Error('@google-cloud/firestore is not installed (it needs Node 22, like Render). Use Node 22, or run once: npm install --no-save --legacy-peer-deps @google-cloud/firestore@9.4.0'); }
  fs.rmSync(path.join(RUN, 'app'), { recursive: true, force: true });
  fs.mkdirSync(path.join(RUN, 'app', 'data'), { recursive: true });
  const children = [];
  await ensureEmulators(children);
  const keys = makeKeys();
  const apiPort = await freePort();
  const webPort = web ? await freePort() : 0;
  const apiUrl = `http://localhost:${apiPort}`;
  const webUrl = web ? `http://localhost:${webPort}` : '';
  const mailFile = path.join(RUN, 'mails.jsonl');
  fs.writeFileSync(mailFile, '');
  // A fresh database for every run (the server reads data/ in its working folder first).
  fs.writeFileSync(path.join(RUN, 'app', 'data', 'echat_db.json'), JSON.stringify({ users: [{ id: 'test-seed', name: 'Test Seed', email: 'test-seed@echat.local', role: 'user', friends: [], friendRequestsSent: [], friendRequestsReceived: [], createdAt: Date.now() }] }));
  log('building server…');
  const serverFile = await buildServer();
  let staticServer = null;
  const livePort = web ? await freePort() : 0;
  if (web) { log('building website (about a minute)…'); await buildWeb(apiUrl); staticServer = await serveStatic(path.join(RUN, 'web'), webPort, livePort); }
  const testEnv = {
    FIREBASE_PROJECT_ID: 'demo-echat', FIREBASE_DATABASE_ID: '(default)',
    FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8085',
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(keys.serviceAccount),
    MONGO_URI: '', ECHAT_TEST_CERT: keys.certFile, ECHAT_TEST_MAIL: mailFile
  };
  if (web) {
    // The Go Live functions (Vercel in production), on the website's address like in production.
    const liveFile = await buildLiveFunctions();
    const liveLog = fs.openSync(path.join(RUN, 'live-functions.log'), 'w');
    const liveFunctions = spawn(process.execPath, ['--import', path.join(ROOT, 'tests', 'harness', 'preload.mjs'), path.join(ROOT, 'tests', 'harness', 'liveFunctions.mjs'), liveFile, String(livePort)], {
      cwd: path.join(RUN, 'app'), stdio: ['ignore', liveLog, liveLog],
      // Lives in (default) like production's Vercel; follows, account blocks and Live-tab notices in the app's database.
      env: { ...process.env, NODE_ENV: 'production', CORS_ORIGIN: webUrl, ...testEnv, APP_FIREBASE_DATABASE_ID: APP_DB, ...env }
    });
    children.push(liveFunctions);
  }
  const serverLog = fs.openSync(path.join(RUN, 'server.log'), 'w');
  const server = spawn(process.execPath, ['--import', path.join(ROOT, 'tests', 'harness', 'preload.mjs'), serverFile], {
    cwd: path.join(RUN, 'app'),
    stdio: ['ignore', serverLog, serverLog],
    env: {
      ...process.env,
      NODE_ENV: 'production', PORT: String(apiPort), CORS_ORIGIN: webUrl || 'http://localhost', ECHAT_OWN_HOSTS: `localhost:${apiPort},127.0.0.1:${apiPort}`,
      FIREBASE_PROJECT_ID: 'demo-echat', FIREBASE_DATABASE_ID: APP_DB, LIVE_FIREBASE_DATABASE_ID: '(default)',
      FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8085',
      FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(keys.serviceAccount),
      BREVO_API_KEY: 'test-only', EMAIL_FROM: 'eChat Tests <tests@echat.test>',
      MONGO_URI: '', ECHAT_TEST_CERT: keys.certFile, ECHAT_TEST_MAIL: mailFile,
      // Known in tests only, so a test can make the one-time Decline token of a call notification.
      CALL_PUSH_SECRET: 'echat-test-call-push-secret',
      ...env
    }
  });
  children.push(server);
  for (let i = 0; i < 90; i++) {
    try { if ((await fetch(`${apiUrl}/api/health`)).ok) break; } catch { /* starting */ }
    if (server.exitCode !== null) throw new Error('The test server stopped. See tests/.run/server.log');
    await sleep(1000);
    if (i === 89) throw new Error('The test server did not start. See tests/.run/server.log');
  }
  log(`server ${apiUrl}${web ? ` · website ${webUrl}` : ''}`);
  const info = { apiUrl, webUrl, mailFile, keyFile: keys.keyFile };
  fs.writeFileSync(path.join(RUN, 'stack.json'), JSON.stringify(info));
  return { ...info, async stop() { staticServer?.close(); for (const child of children.reverse()) child.kill('SIGTERM'); } };
}
