/** Helpers for regression tests: test accounts, signed-in requests, the live socket, the test inbox. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { RUN } from './stack.mjs';

export const stack = JSON.parse(fs.readFileSync(path.join(RUN, 'stack.json'), 'utf8'));
const key = fs.readFileSync(stack.keyFile, 'utf8');
const AUTH = 'http://127.0.0.1:9099';
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const b64 = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

/** A Firebase-style login token for this account, signed with the test key the test server trusts. */
export function signToken(claims) {
  const header = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
  const body = b64(claims);
  return `${header}.${body}.${crypto.sign('RSA-SHA256', Buffer.from(`${header}.${body}`), key).toString('base64url')}`;
}
export function tokenFor(account, { loggedInSecondsAgo = 0, expired = false } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return signToken({ iss: 'https://securetoken.google.com/demo-echat', aud: 'demo-echat', sub: account.uid, user_id: account.uid, email: account.email, email_verified: true, iat: now - (expired ? 7200 : 0), exp: expired ? now - 3600 : now + 3600, auth_time: now - loggedInSecondsAgo - (expired ? 7200 : 0), firebase: { sign_in_provider: 'password' } });
}
/** A token the Firebase emulator really issued for a login, re-signed so the test server accepts it. */
export function resign(emulatorToken) {
  return signToken(JSON.parse(Buffer.from(emulatorToken.split('.')[1], 'base64url').toString('utf8')));
}

export async function authEmulator(pathname, body) {
  const res = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/${pathname}?key=test-key`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
/** Make the emulator account's email verified (as clicking the emailed link would). */
export async function markEmailVerified(uid) {
  const res = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/demo-echat/accounts:update`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ localId: uid, emailVerified: true }) });
  if (!res.ok) throw new Error(`could not verify ${uid}: ${res.status}`);
}

/** A signed-in request to the test server. */
export async function call(account, method, pathname, body, { device = account ? `test-${account.uid.slice(0, 12)}` : '', token } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (account) Object.assign(headers, { 'x-user-id': account.id || account.uid, 'x-firebase-id-token': token ?? tokenFor(account), 'x-device-id': device });
  const res = await fetch(`${stack.apiUrl}${pathname}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
}

let counter = 0;
/**
 * A new eChat account made the way the app makes one: the Firebase account first (emulator), then the
 * eChat profile through /api/auth/register.
 */
export async function newAccount(name = 'Test Person', { email: chosenEmail, password: chosenPassword } = {}) {
  counter += 1;
  const email = chosenEmail || `regression.${Date.now()}.${counter}@gmail.com`;
  const password = chosenPassword || 'Regress1on!';
  const signUp = await authEmulator('accounts:signUp', { email, password, returnSecureToken: true });
  if (signUp.status !== 200) throw new Error(`emulator sign-up failed: ${JSON.stringify(signUp.json)}`);
  const account = { uid: signUp.json.localId, id: signUp.json.localId, email, password, name };
  await markEmailVerified(account.uid);
  const registered = await call(account, 'POST', '/api/auth/register', { name, email, password, dob: '1990-01-01', id: account.uid, termsAccepted: true });
  if (registered.status !== 200) throw new Error(`register failed: ${registered.status} ${JSON.stringify(registered.json)}`);
  return account;
}

/** The live socket, signed in as this account. Collects every message it receives. */
export function openSocket(account) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${stack.apiUrl.replace('http', 'ws')}/ws`);
    const received = [];
    const timer = setTimeout(() => reject(new Error('socket did not sign in')), 8000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', userId: account.uid, idToken: tokenFor(account) })));
    ws.on('message', data => {
      const message = JSON.parse(String(data));
      received.push(message);
      if (message.type === 'online_users_list') { clearTimeout(timer); resolve({ ws, received, close: () => ws.close() }); }
      if (message.type === 'auth_failed') { clearTimeout(timer); reject(new Error('socket auth failed')); }
    });
    ws.on('error', reject);
  });
}

/** Emails the test server "sent". */
export function mails() {
  return fs.readFileSync(stack.mailFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}
export function lastCodeFor(email) {
  const mail = mails().filter(item => item.to?.[0]?.email === email && /code is/.test(item.textContent || '')).pop();
  return mail?.textContent.match(/code is: (\d{6})/)?.[1] || '';
}
export async function waitFor(check, ms = 5000) {
  const until = Date.now() + ms;
  while (Date.now() < until) { const value = await check(); if (value) return value; await sleep(150); }
  return check();
}

/** The test copy's platform admin (tests/run.mjs registers it with the test bootstrap password). */
export const TEST_ADMIN = { email: 'learning.admin@gmail.com', password: 'Test-Admin-Only-2026' };
let adminAccount = null;
export async function platformAdmin() {
  if (adminAccount) return adminAccount;
  const login = await authEmulator('accounts:signInWithPassword', { email: TEST_ADMIN.email, password: TEST_ADMIN.password, returnSecureToken: true });
  if (login.status === 200) {
    // The login service keeps accounts between runs, but each run has a fresh eChat database:
    // register the admin on this run's server before anything else uses it.
    const account = { uid: login.json.localId, id: login.json.localId, email: TEST_ADMIN.email, password: TEST_ADMIN.password, name: 'Learning Admin' };
    const known = await call(account, 'GET', '/api/auth/me');
    // 'super_admin' too: the Echat server promotes the configured developer when they use Go Live (live sign-in).
    if (!['developer', 'super_admin'].includes(known.json?.user?.role)) {
      const registered = await call(account, 'POST', '/api/auth/register', { name: account.name, email: account.email, password: account.password, dob: '1990-01-01', id: account.uid, termsAccepted: true });
      if (registered.status !== 200 || registered.json?.user?.role !== 'developer') throw new Error(`test admin not registered as admin: ${registered.status} ${JSON.stringify(registered.json)}`);
    }
    adminAccount = account;
    return adminAccount;
  }
  adminAccount = await newAccount('Learning Admin', TEST_ADMIN);
  return adminAccount;
}
