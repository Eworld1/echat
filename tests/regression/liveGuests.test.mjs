// Echat Chat: watching a Link access live WITHOUT an Echat account (server/liveConnect.ts, /api/live-connect/public).
// Off unless the broadcaster turns it on; only Link access lives; watch-only tickets under a random visitor name;
// comments read only, names only (no account ids); counted as watching and in the summary; removable; the
// broadcaster can switch it off mid-live (everyone out); limits per address and 50 per live; ended = gone.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TokenVerifier } from 'livekit-server-sdk';
import { FAKE_LIVEKIT_KEYS } from '../harness/fakeLiveKit.mjs';
import { call, newAccount, stack } from '../harness/client.mjs';

const verifier = new TokenVerifier(FAKE_LIVEKIT_KEYS.LIVEKIT_API_KEY, FAKE_LIVEKIT_KEYS.LIVEKIT_API_SECRET);
const befriend = async (a, b) => {
  assert.ok((await call(a, 'POST', '/api/friends/request', { toUserId: b.uid })).status < 300);
  assert.ok((await call(b, 'POST', '/api/friends/accept', { fromUserId: a.uid })).status < 300);
};
const goLive = (host, audience, guests) => call(host, 'POST', '/api/live-connect', { source: { kind: 'menu', id: '' }, title: 'Open evening', includeChat: false, friendIds: [], audience, ...(guests ? { guests: true } : {}) });
let address = 0;
/** As someone with no account, from their own internet address. */
const visitor = async (method, pathname, { key, ip = `10.9.${Math.floor(address / 250)}.${(address++ % 250) + 1}` } = {}) => {
  const res = await fetch(`${stack.apiUrl}${pathname}`, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...(key ? { 'x-live-guest-key': key } : {}) }, ...(method === 'POST' ? { body: '{}' } : {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const base = id => `/api/live-connect/public/${id}`;

describe('Echat Chat: watching a live without an account', () => {
  it('off unless allowed: Friends lives and Link access without the switch refuse visitors', async () => {
    const host = await newAccount('Guest Off Host');
    const friendsLive = (await goLive(host, 'friends', true)).json.live;
    assert.equal(friendsLive.guestsAllowed, undefined, 'never for a Friends live, even if asked');
    assert.equal((await visitor('POST', `${base(friendsLive.id)}/watch`)).status, 404);
    await call(host, 'POST', `/api/live-connect/${friendsLive.id}/end`, {});
    const linkLive = (await goLive(host, 'link', false)).json.live;
    assert.equal(linkLive.guestsAllowed, false, 'off by default');
    assert.equal((await visitor('GET', base(linkLive.id))).json.live.guestsAllowed, false);
    const refused = await visitor('POST', `${base(linkLive.id)}/watch`);
    assert.equal(refused.status, 403);
    assert.equal(refused.json.code, 'guests-off');
    await call(host, 'POST', `/api/live-connect/${linkLive.id}/end`, {});
  });

  it('allowed: watch-only ticket under a random name, comments read only without ids, counted, removable, switched off, summary', async () => {
    const host = await newAccount('Guest On Host');
    const friend = await newAccount('Guest On Friend');
    await befriend(host, friend);
    const started = await goLive(host, 'link', true);
    assert.equal(started.status, 200, JSON.stringify(started.json));
    const live = started.json.live;
    assert.equal(live.guestsAllowed, true);
    assert.equal((await call(friend, 'POST', `/api/live-connect/${live.id}/comments`, { clientId: 'guest-on-c1', text: 'Hi everyone 👋' })).status < 300, true);

    const first = await visitor('POST', `${base(live.id)}/watch`);
    assert.equal(first.status, 200, JSON.stringify(first.json));
    const grant = await verifier.verify(first.json.ticket);
    assert.match(grant.sub, /^visitor_[0-9a-f]{16}$/, 'a random visitor name, not an account');
    assert.equal(grant.name, 'Guest');
    assert.equal(grant.video.canPublish, false, 'watch only');
    assert.equal(grant.video.canPublishData, false);
    assert.equal(grant.video.room, `echat-live-${live.id}`);
    const text = JSON.stringify(first.json);
    for (const id of [host.uid, friend.uid]) assert.ok(!text.includes(id), 'no account ids for visitors');
    assert.deepEqual(first.json.comments.map(c => [c.name, c.text]), [['Guest On Friend', 'Hi everyone 👋']]);
    assert.equal(first.json.comments[0].userId, undefined);

    // Counted with everyone watching.
    assert.equal((await call(host, 'GET', `/api/live-connect/${live.id}`)).json.live.watchingCount, 1);
    assert.equal((await call(host, 'GET', `/api/live-connect/${live.id}`)).json.live.guestsWatching, 1);
    // New comments come through; visitors can't comment (no account).
    await call(friend, 'POST', `/api/live-connect/${live.id}/comments`, { clientId: 'guest-on-c2', text: 'Welcome, guests' });
    const poll = await visitor('GET', `${base(live.id)}/comments?after=${first.json.lastSeq}`, { key: first.json.key });
    assert.equal(poll.status, 200);
    assert.deepEqual(poll.json.comments.map(c => c.text), ['Welcome, guests']);
    assert.equal((await visitor('POST', `/api/live-connect/${live.id}/comments`)).status, 401, 'no account: no commenting');
    assert.equal((await visitor('GET', `${base(live.id)}/comments`, { key: '0'.repeat(32) })).status, 403, 'a made-up key gets nothing');

    // The broadcaster removes this visitor: out, their key stops working.
    const second = await visitor('POST', `${base(live.id)}/watch`);
    assert.equal((await call(host, 'POST', `/api/live-connect/${live.id}/viewers/${grant.sub}/remove`, { block: false })).status, 200);
    assert.equal((await visitor('GET', `${base(live.id)}/comments`, { key: first.json.key })).json.code, 'removed');
    // Leaving gives the place back.
    assert.equal((await call(host, 'GET', `/api/live-connect/${live.id}`)).json.live.guestsWatching, 1);
    await visitor('POST', `${base(live.id)}/leave`, { key: second.json.key });
    assert.equal((await call(host, 'GET', `/api/live-connect/${live.id}`)).json.live.guestsWatching, 0);

    // Switched off mid-live: everyone watching that way is out, nobody new gets in; on again works.
    const third = await visitor('POST', `${base(live.id)}/watch`);
    assert.equal((await call(friend, 'POST', `/api/live-connect/${live.id}/guests`, { allowed: false })).status, 403, 'only the broadcaster');
    assert.equal((await call(host, 'POST', `/api/live-connect/${live.id}/guests`, { allowed: false })).status, 200);
    assert.equal((await visitor('GET', `${base(live.id)}/comments`, { key: third.json.key })).json.code, 'removed');
    assert.equal((await visitor('POST', `${base(live.id)}/watch`)).json.code, 'guests-off');
    assert.equal((await call(host, 'POST', `/api/live-connect/${live.id}/guests`, { allowed: true })).status, 200);
    const fourth = await visitor('POST', `${base(live.id)}/watch`);
    assert.equal(fourth.status, 200);

    // The end: visitors are told by the page (gone), and the summary counts them.
    const ended = await call(host, 'POST', `/api/live-connect/${live.id}/end`, {});
    assert.equal(ended.json.summary.guestViewers, 4);
    assert.equal((await visitor('GET', `${base(live.id)}/comments`, { key: fourth.json.key })).status, 404);
    assert.equal((await visitor('POST', `${base(live.id)}/watch`)).status, 404, 'ended: the link is gone');
  });

  it('limits: a few tickets per address, and at most 50 visitors at once per live', async () => {
    const host = await newAccount('Guest Limit Host');
    const live = (await goLive(host, 'link', true)).json.live;
    const sameAddress = '10.77.0.1';
    for (let i = 0; i < 6; i++) assert.equal((await visitor('POST', `${base(live.id)}/watch`, { ip: sameAddress })).status, 200);
    assert.equal((await visitor('POST', `${base(live.id)}/watch`, { ip: sameAddress })).status, 429, 'the 7th from one address waits');
    for (let i = 6; i < 50; i++) assert.equal((await visitor('POST', `${base(live.id)}/watch`)).status, 200, `visitor ${i + 1}`);
    const full = await visitor('POST', `${base(live.id)}/watch`);
    assert.equal(full.status, 429);
    assert.equal(full.json.code, 'full', 'the 51st: full, log in to watch');
    assert.equal((await call(host, 'GET', `/api/live-connect/${live.id}`)).json.live.watchingCount, 50);
    await call(host, 'POST', `/api/live-connect/${live.id}/end`, {});
  });
});
