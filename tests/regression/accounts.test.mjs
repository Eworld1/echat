// Existing eChat: registration, login, sessions, accounts and profiles keep working.
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { authEmulator, call, lastCodeFor, newAccount, resign, tokenFor } from '../harness/client.mjs';

describe('registration', () => {
  it('signs up with an emailed code (server sign-up flow)', async () => {
    const email = `signup.${Date.now()}@gmail.com`;
    const sent = await call(null, 'POST', '/api/verify/signup/send', { email });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    const code = lastCodeFor(email);
    assert.match(code, /^\d{6}$/);
    const done = await call(null, 'POST', '/api/verify/signup/confirm', { email, code, password: 'Regress1on!', name: 'Code Signup' });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.ok(done.json.uid);
    const login = await authEmulator('accounts:signInWithPassword', { email, password: 'Regress1on!', returnSecureToken: true });
    assert.equal(login.status, 200);
    assert.equal(JSON.parse(Buffer.from(login.json.idToken.split('.')[1], 'base64url')).email_verified, true);
  });

  it('creates the eChat profile for a new Firebase account (app sign-up flow)', async () => {
    const account = await newAccount('App Signup');
    const me = await call(account, 'GET', '/api/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.json.user.id, account.uid);
    assert.equal(me.json.user.name, 'App Signup');
    assert.equal(me.json.user.passwordHash, undefined, 'password hash never leaves the server');
  });

  it('refuses a duplicate account and someone else\'s id', async () => {
    const account = await newAccount('Original');
    const other = await newAccount('Other');
    const dup = await call(other, 'POST', '/api/auth/register', { name: 'Thief', email: other.email, password: 'x123456', dob: '1990-01-01', id: account.uid, termsAccepted: true });
    assert.equal(dup.status, 403);
  });
});

describe('login and sessions', () => {
  let account;
  before(async () => { account = await newAccount('Login Person'); });

  it('logs in with the right password, not with a wrong one', async () => {
    const good = await authEmulator('accounts:signInWithPassword', { email: account.email, password: account.password, returnSecureToken: true });
    assert.equal(good.status, 200);
    const me = await call(account, 'GET', '/api/auth/me', undefined, { token: resign(good.json.idToken) });
    assert.equal(me.status, 200, 'a real login token is accepted by the server');
    const bad = await authEmulator('accounts:signInWithPassword', { email: account.email, password: 'wrong-password', returnSecureToken: true });
    assert.equal(bad.status, 400);
  });

  it('keeps the session across many requests and lists this device', async () => {
    for (let i = 0; i < 3; i++) assert.equal((await call(account, 'GET', '/api/auth/me', undefined, { device: 'phone-one' })).status, 200);
    const security = await call(account, 'GET', '/api/security', undefined, { device: 'phone-one' });
    assert.equal(security.status, 200);
    assert.ok(security.json.sessions.some(item => item.current));
  });

  it('refuses expired, forged and missing logins for changes', async () => {
    assert.equal((await call(account, 'PUT', `/api/users/${account.uid}`, { bio: 'x' }, { token: tokenFor(account, { expired: true }) })).status, 401);
    const forged = tokenFor(account).replace(/\.[^.]+$/, '.AAAA');
    assert.equal((await call(account, 'PUT', `/api/users/${account.uid}`, { bio: 'x' }, { token: forged })).status, 401);
    assert.equal((await call(account, 'PUT', `/api/users/${account.uid}`, { bio: 'x' }, { token: '' })).status, 401);
  });

  it('"log out of all other devices" really logs the other device out', async () => {
    const person = await newAccount('Two Phones');
    const oldLogin = { loggedInSecondsAgo: 600 };
    assert.equal((await call(person, 'GET', '/api/auth/me', undefined, { device: 'phone-a', token: tokenFor(person, oldLogin) })).status, 200);
    assert.equal((await call(person, 'POST', '/api/security/sessions/logout-others', {}, { device: 'phone-b' })).status, 200);
    const after = await call(person, 'GET', '/api/auth/me', undefined, { device: 'phone-a', token: tokenFor(person, oldLogin) });
    assert.equal(after.status, 401);
    assert.equal(after.json.code, 'session-revoked');
  });
});

describe('accounts and profiles', () => {
  it('shows a profile to others and lets only the owner edit it', async () => {
    const owner = await newAccount('Profile Owner');
    const visitor = await newAccount('Visitor');
    assert.equal((await call(owner, 'PUT', `/api/users/${owner.uid}`, { bio: 'Hello from tests', location: 'Freetown' })).status, 200);
    const seen = await call(visitor, 'GET', `/api/users/${owner.uid}`);
    assert.equal(seen.status, 200);
    assert.equal(seen.json.user.bio, 'Hello from tests');
    assert.equal(seen.json.user.email, undefined, 'email is private');
    assert.equal((await call(visitor, 'PUT', `/api/users/${owner.uid}`, { bio: 'hacked' })).status, 403);
  });

  it('friend request and accept', async () => {
    const a = await newAccount('Friend A');
    const b = await newAccount('Friend B');
    assert.equal((await call(a, 'POST', '/api/friends/request', { toUserId: b.uid })).status, 200);
    assert.equal((await call(b, 'POST', '/api/friends/accept', { fromUserId: a.uid })).status, 200);
    const profile = await call(a, 'GET', `/api/users/${b.uid}`);
    assert.ok(profile.json.user.friends.includes(a.uid));
  });
});
