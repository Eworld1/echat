/**
 * Regression tests for existing eChat features, on a private test copy (emulators + test server).
 *   npm run test:regression            server tests
 *   npm run test:regression -- --web   + website tests in Chrome (phone, tablet, desktop)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, startStack } from './harness/stack.mjs';

const web = process.argv.includes('--web');
const stack = await startStack({ web });
const files = fs.readdirSync(path.join(ROOT, 'tests', 'regression')).filter(name => name.endsWith('.test.mjs') && (web || !name.startsWith('browser'))).map(name => path.join('tests', 'regression', name));
const code = await new Promise(resolve => {
  const child = spawn(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=spec', ...files], { cwd: ROOT, stdio: 'inherit' });
  child.on('exit', resolve);
});
await stack.stop();
process.exit(code ?? 1);
