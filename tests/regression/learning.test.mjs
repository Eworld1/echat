// eChat Learning through the real eChat server and login (the test copy runs it in "admins only" mode).
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, platformAdmin, tokenFor } from '../harness/client.mjs';

describe('eChat Learning (admins only)', () => {
  let admin, person;
  before(async () => { admin = await platformAdmin(); person = await newAccount('Regular Person'); });

  it('the test admin really is a platform admin', async () => {
    assert.equal((await call(admin, 'GET', '/api/auth/me')).json.user.role, 'developer');
  });

  it('hidden from regular people', async () => {
    assert.equal((await call(person, 'GET', '/api/learning/status')).json.enabled, false);
    const res = await call(person, 'GET', '/api/learning/dashboard');
    assert.equal(res.status, 404);
    assert.equal(res.json.code, 'learning-disabled');
    assert.equal((await call(null, 'GET', '/api/learning/status')).json.enabled, false);
  });

  it('open for the platform admin: dashboard and profile', async () => {
    assert.equal((await call(admin, 'GET', '/api/learning/status')).json.enabled, true);
    const dash = await call(admin, 'GET', '/api/learning/dashboard');
    assert.equal(dash.status, 200);
    assert.equal(dash.json.isPlatformAdmin, true);
    const saved = await call(admin, 'PUT', '/api/learning/me', { headline: 'Teaching tests' });
    assert.equal(saved.status, 200);
    assert.equal((await call(admin, 'GET', '/api/learning/me')).json.profile.headline, 'Teaching tests');
  });

  it('uses eChat\'s own login checks', async () => {
    assert.equal((await call(admin, 'PUT', '/api/learning/me', { headline: 'x' }, { token: tokenFor(admin, { expired: true }) })).status, 401);
    const forged = tokenFor(admin).replace(/\.[^.]+$/, '.AAAA');
    assert.equal((await call(admin, 'PUT', '/api/learning/me', { headline: 'x' }, { token: forged })).status, 401);
    // Pretending to be the admin with a regular person's login
    assert.equal((await call({ ...person, id: admin.uid }, 'GET', '/api/learning/dashboard', undefined, { token: tokenFor(person) })).json?.isPlatformAdmin, undefined);
  });

  it('Learning data lives in its own files, not in eChat\'s user records', async () => {
    const me = await call(admin, 'GET', '/api/auth/me');
    assert.equal(JSON.stringify(me.json).includes('Teaching tests'), false);
  });
});
