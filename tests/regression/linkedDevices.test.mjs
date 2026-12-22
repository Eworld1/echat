// Echat Chat > Linked devices (server/devicePairing.ts + device sessions in server.ts): QR pairing approved on
// the owner's phone, one-time sign-in for the same account, its own session, messages on every device, and
// unlinking that cuts the device off at once (requests and live connection), even without its device id.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { authEmulator, call, newAccount, resign, sleep, stack, waitFor } from '../harness/client.mjs';

const pair = (path, body) => fetch(`${stack.apiUrl}/api/link-pair/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) })
  .then(async res => ({ status: res.status, json: await res.json().catch(() => null) }));
/** The custom sign-in the new device collects, turned into a login token like the app does (Firebase). */
async function signInWith(customToken) {
  const res = await authEmulator('accounts:signInWithCustomToken', { token: customToken, returnSecureToken: true });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return resign(res.json.idToken);
}
function socketAs(account, token, deviceId) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${stack.apiUrl.replace('http', 'ws')}/ws`);
    const received = [];
    let closed = false;
    const refused = () => { try { ws.close(); } catch { /* closed */ } resolve({ ws, received, ok: false, isClosed: () => true }); };
    const timer = setTimeout(refused, 6000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', userId: account.uid, idToken: token, deviceId })));
    ws.on('message', data => {
      const message = JSON.parse(String(data));
      received.push(message);
      if (message.type === 'online_users_list') { clearTimeout(timer); resolve({ ws, received, ok: true, isClosed: () => closed }); }
      if (message.type === 'auth_failed') { clearTimeout(timer); refused(); }
    });
    ws.on('close', () => { closed = true; });
    ws.on('error', reject);
  });
}
let n = 0;
const newDeviceId = () => `linked-${Date.now().toString(36)}-${n++}`;

describe('Linked devices', () => {
  it('QR pairing: only the owner approves, one-time sign-in, same account, own session, messages on both devices, unlink cuts it off', { timeout: 120_000 }, async () => {
    const owner = await newAccount('Link Owner');
    const friend = await newAccount('Link Friend');
    const stranger = await newAccount('Link Stranger');
    const deviceId = newDeviceId();

    // 1. The new device asks for a QR code: a random id + an 8-letter code; the secret stays on that device.
    const start = await pair('start', { deviceId });
    assert.equal(start.status, 200, JSON.stringify(start.json));
    const { pairingId, code, secret, expiresAt } = start.json;
    assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.ok(expiresAt - Date.now() <= 60_000 && expiresAt - Date.now() > 50_000, 'expires in 60 seconds');
    assert.ok(!JSON.stringify(start.json).includes(owner.uid), 'nothing about any account');
    assert.equal((await pair('start', { deviceId: 'x' })).status, 400, 'needs a device id');
    assert.equal((await pair('status', { pairingId, secret: 'wrong' })).status, 404, 'status needs the secret');
    assert.equal((await pair('status', { pairingId, secret })).json.status, 'waiting');
    assert.equal((await pair('claim', { pairingId, secret, deviceId })).status, 404, 'nothing to collect before approval');

    // 2. Only a logged-in person can look at / approve it, and only the one who scanned it.
    assert.equal((await call(null, 'POST', '/api/link-device/inspect', { pairingId })).status, 401);
    const seen = await call(owner, 'POST', '/api/link-device/inspect', { code: code.replace('-', '').toLowerCase() });
    assert.equal(seen.status, 200, JSON.stringify(seen.json));
    assert.equal(seen.json.pairingId, pairingId, 'the typed code finds it too');
    assert.ok(seen.json.device.name, 'device name shown before approving');
    assert.equal((await pair('status', { pairingId, secret })).json.scanned, true);
    assert.equal((await call(stranger, 'POST', '/api/link-device/inspect', { pairingId })).status, 409, 'someone else can\'t take over');
    assert.equal((await call(stranger, 'POST', '/api/link-device/approve', { pairingId })).status, 404, 'nor approve it');
    const approved = await call(owner, 'POST', '/api/link-device/approve', { pairingId });
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    assert.equal((await pair('status', { pairingId, secret })).json.status, 'approved');

    // 3. The new device collects its one-time sign-in: only with its secret and its own device id, only once.
    assert.equal((await pair('claim', { pairingId, secret: 'wrong', deviceId })).status, 404);
    assert.equal((await pair('claim', { pairingId, secret, deviceId: 'another-device-1' })).status, 403, 'tied to the device that asked');
    const claim = await pair('claim', { pairingId, secret, deviceId });
    assert.equal(claim.status, 200, JSON.stringify(claim.json));
    assert.equal(claim.json.userId, owner.uid, 'the same account (no new account)');
    assert.equal((await pair('claim', { pairingId, secret, deviceId })).status, 404, 'single use');
    assert.equal((await call(owner, 'POST', '/api/link-device/inspect', { pairingId })).status, 404, 'a used code is dead');
    const linkedToken = await signInWith(claim.json.token);
    const asLinked = (method, path, body, opts = {}) => call(owner, method, path, body, { token: linkedToken, device: deviceId, ...opts });

    // Its own session in the list, marked linked; the owner got told.
    const sessions = (await call(owner, 'GET', '/api/security')).json.sessions;
    assert.ok(sessions.some(item => item.id === deviceId), 'listed in Linked devices');
    assert.ok(await waitFor(async () => ((await call(owner, 'GET', '/api/notifications')).json?.notifications || (await call(owner, 'GET', '/api/notifications')).json || []).some(item => /New device linked/.test(item.message)), 5000), 'owner notified');

    // 4. Same chats on both devices: a message sent from the linked device, a reply on the phone, both live.
    const linkedSocket = await socketAs(owner, linkedToken, deviceId);
    try {
    assert.ok(linkedSocket.ok, 'the linked device\'s live connection signs in');
    const sent = await asLinked('POST', `/api/dm/${friend.uid}`, { text: 'From my linked device' });
    assert.ok(sent.status < 300, JSON.stringify(sent.json));
    await call(friend, 'POST', `/api/dm/${owner.uid}`, { text: 'Reply to both devices' });
    assert.ok(await waitFor(async () => linkedSocket.received.some(m => m.type === 'direct_message' && m.message?.text === 'Reply to both devices'), 5000), 'the reply arrives live on the linked device');
    const onPhone = (await call(owner, 'GET', `/api/dm/${friend.uid}`)).json;
    assert.deepEqual((Array.isArray(onPhone) ? onPhone : onPhone.messages).map(m => m.text).filter(t => /linked device|both devices/.test(t)), ['From my linked device', 'Reply to both devices'], 'the phone has the same chat, once each');

    // 5. Unlink from the phone: the linked device's live connection closes and every request is refused,
    //    with or without its device id.
    await sleep(1100);
    const unlinked = await call(owner, 'POST', `/api/security/sessions/${encodeURIComponent(deviceId)}/logout`);
    assert.equal(unlinked.status, 200, JSON.stringify(unlinked.json));
    assert.ok(await waitFor(async () => linkedSocket.isClosed(), 5000), 'live connection closed at once');
    assert.equal((await asLinked('GET', '/api/dm/conversations')).json.code, 'session-revoked');
    assert.equal((await asLinked('GET', '/api/dm/conversations', undefined, { device: '' })).json.code, 'session-revoked', 'no way around it by leaving out the device id');
    assert.equal((await asLinked('GET', '/api/dm/conversations', undefined, { device: 'some-other-id-9' })).json.code, 'session-revoked', 'nor by pretending to be another device');
    assert.equal((await socketAs(owner, linkedToken, deviceId)).ok, false, 'and it can\'t reconnect');
    assert.equal((await socketAs(owner, linkedToken, '')).ok, false, 'not even without a device id');
    assert.equal((await call(owner, 'GET', '/api/dm/conversations')).status, 200, 'the phone itself keeps working');
    assert.equal((await call(owner, 'GET', '/api/security')).json.sessions.some(item => item.id === deviceId), false, 'gone from the list');

    // 6. It can be linked again (a new pairing = a new login on that device).
    const again = (await pair('start', { deviceId })).json;
    await call(owner, 'POST', '/api/link-device/inspect', { pairingId: again.pairingId });
    await call(owner, 'POST', '/api/link-device/approve', { pairingId: again.pairingId });
    await sleep(1100); // a new login time
    const relinked = await signInWith((await pair('claim', { pairingId: again.pairingId, secret: again.secret, deviceId })).json.token);
    assert.equal((await call(owner, 'GET', '/api/dm/conversations', undefined, { token: relinked, device: deviceId })).status, 200, 'works again after a new pairing');
    } finally { linkedSocket.ws.close(); }
  });

  it('"Log out of this device" logs out only that device; the phone and other linked devices keep working', { timeout: 120_000 }, async () => {
    const owner = await newAccount('Link Self Logout');
    const linkOne = async () => {
      const deviceId = newDeviceId();
      const start = (await pair('start', { deviceId })).json;
      await call(owner, 'POST', '/api/link-device/inspect', { pairingId: start.pairingId });
      await call(owner, 'POST', '/api/link-device/approve', { pairingId: start.pairingId });
      const token = await signInWith((await pair('claim', { pairingId: start.pairingId, secret: start.secret, deviceId })).json.token);
      await sleep(1100); // each device gets its own login time
      return { deviceId, token };
    };
    const laptop = await linkOne();
    const tablet = await linkOne();
    const as = (device, path) => call(owner, 'GET', path, undefined, { token: device.token, device: device.deviceId });
    assert.equal((await as(laptop, '/api/dm/conversations')).status, 200);
    assert.equal((await as(tablet, '/api/dm/conversations')).status, 200);
    const tabletSocket = await socketAs(owner, tablet.token, tablet.deviceId);
    try {
      assert.ok(tabletSocket.ok);
      // The laptop taps "Log out of this device".
      const out = await call(owner, 'POST', '/api/security/sessions/current/logout', undefined, { token: laptop.token, device: laptop.deviceId });
      assert.equal(out.status, 200, JSON.stringify(out.json));
      assert.equal((await as(laptop, '/api/dm/conversations')).json.code, 'session-revoked', 'the laptop is logged out');
      assert.equal((await as(tablet, '/api/dm/conversations')).status, 200, 'the tablet keeps working');
      assert.equal(tabletSocket.isClosed(), false, 'the tablet stays connected');
      assert.equal((await call(owner, 'GET', '/api/dm/conversations')).status, 200, 'the phone keeps working');
      const left = (await call(owner, 'GET', '/api/security')).json.sessions.map(item => item.id);
      assert.ok(left.includes(tablet.deviceId) && !left.includes(laptop.deviceId), 'only the laptop left the list');
    } finally { tabletSocket.ws.close(); }
  });

  it('a pairing expires after 60 seconds and can be cancelled from either side', { timeout: 120_000 }, async () => {
    const owner = await newAccount('Link Expire');
    const deviceId = newDeviceId();
    const cancelled = (await pair('start', { deviceId })).json;
    await call(owner, 'POST', '/api/link-device/inspect', { pairingId: cancelled.pairingId });
    assert.equal((await call(owner, 'POST', '/api/link-device/cancel', { pairingId: cancelled.pairingId })).status, 200);
    assert.equal((await call(owner, 'POST', '/api/link-device/approve', { pairingId: cancelled.pairingId })).status, 404, 'cancelled on the phone');
    const cancelledThere = (await pair('start', { deviceId })).json;
    await pair('cancel', { pairingId: cancelledThere.pairingId, secret: cancelledThere.secret });
    assert.equal((await call(owner, 'POST', '/api/link-device/inspect', { pairingId: cancelledThere.pairingId })).status, 404, 'cancelled on the new device');
    const old = (await pair('start', { deviceId })).json;
    await sleep(61_000);
    assert.equal((await pair('status', { pairingId: old.pairingId, secret: old.secret })).json.status, 'expired');
    assert.equal((await call(owner, 'POST', '/api/link-device/inspect', { pairingId: old.pairingId })).status, 404, 'an expired QR code can\'t be used');
  });
});
