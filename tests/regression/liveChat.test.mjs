// Echat Live chat (main Echat, server.ts + server/liveChat.ts): comments on a live are saved by the Render server in
// Firestore liveStreams/{id}/comments (the Firestore emulator here) and sent to every screen over the socket.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, openSocket, platformAdmin, sleep, waitFor } from '../harness/client.mjs';

const FS = 'http://127.0.0.1:8085/v1/projects/demo-echat/databases/(default)/documents';
const fsValue = v => (Array.isArray(v) ? { arrayValue: { values: v.map(fsValue) } } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { booleanValue: v } : v === null ? { nullValue: null } : typeof v === 'object' ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fsValue(x)])) } } : { stringValue: String(v) });
export const fsWrite = async (collection, id, data) => { const res = await fetch(`${FS}/${collection}/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, fsValue(v)])) }) }); assert.equal(res.status, 200, await res.text()); };
/** A live as the Go Live function (serverless/live-routes/start.ts) saves it. */
export const makeLive = async (host, extra = {}) => {
  const id = `live_test_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await fsWrite('liveStreams', id, { hostId: host.uid, hostName: host.name, hostAvatar: '', title: 'Test live', isActive: true, status: 'live', liveKitRoom: `room-${id}`, startedAt: Date.now(), viewerCount: 0, ...extra });
  return id;
};

describe('Echat Live chat (main Echat)', () => {
  it('a viewer comments: saved, everyone gets it, the list has it once', async () => {
    const host = await newAccount('Chat Host');
    const ama = await newAccount('Chat Ama');
    const kofi = await newAccount('Chat Kofi');
    const streamId = await makeLive(host);
    const sh = await openSocket(host); const sk = await openSocket(kofi);
    try {
      const sent = await call(ama, 'POST', `/api/live/${streamId}/comments`, { text: 'Hello live 👋', clientId: 'ama-first-comment' });
      assert.equal(sent.status, 200, JSON.stringify(sent.json));
      assert.equal(sent.json.comment.text, 'Hello live 👋');
      assert.ok(await waitFor(() => sh.received.find(m => m.type === 'live_comment' && m.comment.id === sent.json.comment.id)), 'the host gets it at once');
      assert.ok(await waitFor(() => sk.received.find(m => m.type === 'live_comment' && m.comment.id === sent.json.comment.id)), 'another viewer gets it');
      const list = await call(kofi, 'GET', `/api/live/${streamId}/comments`);
      assert.equal(list.json.comments.filter(c => c.text === 'Hello live 👋').length, 1);
      // The same send again (a retry after a network drop): the same comment, never a second one.
      const again = await call(ama, 'POST', `/api/live/${streamId}/comments`, { text: 'Hello live 👋', clientId: 'ama-first-comment' });
      assert.equal(again.json.comment.id, sent.json.comment.id);
      assert.equal((await call(kofi, 'GET', `/api/live/${streamId}/comments`)).json.comments.filter(c => c.text === 'Hello live 👋').length, 1, 'never twice');
    } finally { sh.close(); sk.close(); }
  });

  it('many viewers at once, emojis, long comments, limits (2 s apart, 30 a minute), host label, delete by the host', async () => {
    const host = await newAccount('Busy Host');
    const viewers = await Promise.all(Array.from({ length: 6 }, (_, i) => newAccount(`Busy Viewer ${i}`)));
    const streamId = await makeLive(host);
    const base = `/api/live/${streamId}/comments`;
    // Six viewers comment at the same moment: all six saved, in a fixed order.
    const results = await Promise.all(viewers.map((v, i) => call(v, 'POST', base, { text: `Same moment ${i} 🔥🇸🇱`, clientId: `same-moment-${i}-x` })));
    assert.deepEqual(results.map(r => r.status), viewers.map(() => 200));
    const list = (await call(host, 'GET', base)).json.comments;
    assert.equal(list.filter(c => c.text.startsWith('Same moment')).length, 6, 'all six, once each');
    assert.equal(new Set(list.map(c => c.createdAt)).size, list.length, 'no two share a time');
    await new Promise(resolve => setTimeout(resolve, 2100));
    // Long comments: 500 characters is fine, more is refused with a clear message.
    const long = await call(viewers[0], 'POST', base, { text: 'a'.repeat(500), clientId: 'long-ok-0002' });
    assert.equal(long.status, 200);
    assert.equal(long.json.comment.text.length, 500);
    const tooLong = await call(viewers[1], 'POST', base, { text: 'b'.repeat(501), clientId: 'long-no-0001' });
    assert.equal(tooLong.status, 400);
    assert.match(tooLong.json.error, /500 characters/);
    // Too fast: refused with how long to wait (only this person; the others are not slowed down).
    await new Promise(resolve => setTimeout(resolve, 2100));
    assert.equal((await call(viewers[2], 'POST', base, { text: 'first of two', clientId: 'fast-0000000' })).status, 200);
    const fast = await call(viewers[2], 'POST', base, { text: 'again right away', clientId: 'fast-0000001' });
    assert.equal(fast.status, 429);
    assert.equal(fast.json.code, 'rate-limited');
    assert.match(fast.json.error, /Wait \d+s/);
    await new Promise(resolve => setTimeout(resolve, 2100));
    assert.equal((await call(viewers[3], 'POST', base, { text: 'others are fine', clientId: 'others-fine-01' })).status, 200);
    // The host's comments carry the host mark; the host can delete anyone's comment, a viewer can't.
    const hostSays = await call(host, 'POST', base, { text: 'Welcome everyone', clientId: 'host-welcome-1' });
    assert.equal(hostSays.json.comment.isHost, true);
    const target = list.find(c => c.text === 'Same moment 4 🔥🇸🇱');
    assert.equal((await call(viewers[5], 'DELETE', `${base}/${target.id}`)).status, 403, 'a viewer can\'t delete someone else\'s comment');
    assert.equal((await call(host, 'DELETE', `${base}/${target.id}`)).status, 200);
    assert.ok(!(await call(host, 'GET', base)).json.comments.some(c => c.id === target.id), 'gone');
    // Not signed in: refused.
    assert.equal((await call(null, 'POST', base, { text: 'anon', clientId: 'anon-000001' })).status, 401);
  });

  it('stage 2: moderators only do what the host allowed; filtered words held; verified mark; report a comment; hearts over the socket', async () => {
    const host = await newAccount('Mod Host');
    const deleter = await newAccount('Mod Deleter');   // moderator allowed only to delete
    const fullMod = await newAccount('Mod Full');      // moderator added before permissions existed: everything
    const ama = await newAccount('Mod Ama');
    const kofi = await newAccount('Mod Kofi');
    const star = await newAccount('Mod Star');         // verified account
    const admin = await platformAdmin();
    assert.equal((await call(admin, 'POST', `/api/admin/users/${star.uid}/verify`)).status, 200);
    const streamId = await makeLive(host, { room: { cohosts: [deleter.uid, fullMod.uid], modPerms: { [deleter.uid]: ['delete'] }, blockedWords: ['scam'] } });
    const base = `/api/live/${streamId}`;
    const sh = await openSocket(host); const sk = await openSocket(kofi);
    try {
      // Delete: allowed for the deleter. Time out / block: not.
      const amaSays = await call(ama, 'POST', `${base}/comments`, { text: 'Hello all', clientId: 'mod-ama-001' });
      assert.equal((await call(deleter, 'DELETE', `${base}/comments/${amaSays.json.comment.id}`)).status, 200, 'the deleter may delete');
      assert.equal((await call(deleter, 'POST', `${base}/timeout`, { userId: ama.uid, minutes: 10 })).status, 403, 'but not time out');
      assert.equal((await call(deleter, 'POST', `${base}/block`, { userId: ama.uid })).status, 403, 'nor block');
      assert.equal((await call(kofi, 'POST', `${base}/timeout`, { userId: ama.uid, minutes: 10 })).status, 403, 'a viewer can\'t time out anyone');
      // The full moderator times Ama out: refused at once with how long; can't time out the host or another moderator.
      assert.equal((await call(fullMod, 'POST', `${base}/timeout`, { userId: host.uid, minutes: 10 })).status, 400);
      assert.equal((await call(fullMod, 'POST', `${base}/timeout`, { userId: deleter.uid, minutes: 10 })).status, 403);
      const timed = await call(fullMod, 'POST', `${base}/timeout`, { userId: ama.uid, minutes: 5 });
      assert.equal(timed.status, 200, JSON.stringify(timed.json));
      const refused = await call(ama, 'POST', `${base}/comments`, { text: 'still here', clientId: 'mod-ama-002' });
      assert.equal(refused.status, 403);
      assert.equal(refused.json.code, 'timed-out');
      assert.match(refused.json.error, /in 5 min/);

      // The host's word filter: held. Its writer and the moderators see it; other viewers never get it.
      const held = await call(kofi, 'POST', `${base}/comments`, { text: 'Cheap SCAM offer here', clientId: 'held-kofi-01' });
      assert.equal(held.status, 200);
      assert.equal(held.json.comment.held, true);
      assert.ok(await waitFor(() => sh.received.find(m => m.type === 'live_comment' && m.comment.id === held.json.comment.id)), 'the host sees it (marked)');
      const seen = async who => ((await call(who, 'GET', `${base}/comments`)).json.comments || []).some(c => c.id === held.json.comment.id);
      assert.equal(await seen(kofi), true, 'the writer sees it');
      assert.equal(await seen(deleter), true, 'a moderator sees it');
      assert.equal(await seen(star), false, 'another viewer does not');
      assert.equal(await seen(null), false, 'nor anyone not signed in');
      const hostComment = await call(host, 'POST', `${base}/comments`, { text: 'no scam talk please', clientId: 'held-host-01' });
      assert.ok(!hostComment.json.comment.held, 'the host is never filtered');

      // Verified accounts carry the mark.
      const starSays = await call(star, 'POST', `${base}/comments`, { text: 'Great live!', clientId: 'star-says-01' });
      assert.equal(starSays.json.comment.userVerified, true);
      assert.ok(!held.json.comment.userVerified);

      // Report one comment: the Echat admins get it; not your own.
      assert.equal((await call(kofi, 'POST', `${base}/comments/${starSays.json.comment.id}/report`, { reason: 'Spam or scam' })).status, 201);
      assert.equal((await call(star, 'POST', `${base}/comments/${starSays.json.comment.id}/report`, { reason: 'Spam or scam' })).status, 400);
      const notes = (await call(admin, 'GET', '/api/notifications')).json;
      const list = Array.isArray(notes) ? notes : notes.notifications || [];
      assert.ok(list.some(n => /Live comment report/.test(n.message) && /Great live!/.test(n.message)), 'the admins are told');

      // Hearts: sent to screens over the socket, gathered (one message for a burst), very fast tapping limited.
      const before = sk.received.length;
      for (let i = 0; i < 3; i++) assert.equal((await call(star, 'POST', `${base}/reactions`, { emoji: '🔥', count: 5 })).json.counted, 5);
      assert.ok(await waitFor(() => sk.received.slice(before).filter(m => m.type === 'live_stream_reaction').reduce((sum, m) => sum + m.items.filter(i => i.emoji === '🔥').reduce((a, i) => a + i.count, 0), 0) === 15, 5000), '15 hearts reach other screens');
      assert.ok(sk.received.slice(before).filter(m => m.type === 'live_stream_reaction').length <= 2, 'in one or two messages, not fifteen');
      let counted = 0;
      for (let i = 0; i < 4; i++) counted += (await call(star, 'POST', `${base}/reactions`, { emoji: '❤️', count: 20 })).json.counted;
      assert.ok(counted < 80, `very fast tapping is limited (${counted} of 80 counted)`);
      assert.equal((await call(null, 'POST', `${base}/reactions`, { emoji: '❤️' })).status, 401);
    } finally { sh.close(); sk.close(); }
  });
});
