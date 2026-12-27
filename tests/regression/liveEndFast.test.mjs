// Echat Chat: ending a live is instant even when LiveKit is slow (server/liveConnect.ts finish()).
// A slow stand-in LiveKit (takes 12 seconds to close a room) sits behind the usual local one. The broadcaster ends
// the live: the summary comes back at once with the right numbers; the viewer, the guest on camera and the
// broadcaster are told at once; nobody can watch, comment or rejoin; a visitor without an account is out; and the
// room is still closed in LiveKit, in the background. Nothing leaves this computer.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { FORWARD_FILE } from '../harness/fakeLiveKit.mjs';
import { call, newAccount, openSocket, stack, waitFor } from '../harness/client.mjs';

const SLOW_CLOSE_MS = 12000;
const befriend = async (a, b) => {
  assert.ok((await call(a, 'POST', '/api/friends/request', { toUserId: b.uid })).status < 300);
  assert.ok((await call(b, 'POST', '/api/friends/accept', { fromUserId: a.uid })).status < 300);
};
const visitor = async (method, pathname, key) => {
  const res = await fetch(`${stack.apiUrl}${pathname}`, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.77.0.1', ...(key ? { 'x-live-guest-key': key } : {}) }, ...(method === 'POST' ? { body: '{}' } : {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
};

/** A LiveKit room service that answers at once, except closing a room, which takes 12 seconds. */
async function slowLiveKit() {
  const calls = [];
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const method = (req.url || '').split('/').pop();
      const entry = { method, at: Date.now(), answeredAt: 0 };
      calls.push(entry);
      const answer = body => { entry.answeredAt = Date.now(); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (method === 'DeleteRoom') return void setTimeout(() => answer({}), SLOW_CLOSE_MS);
      answer(method === 'ListRooms' ? { rooms: [] } : {});
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { calls, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

describe('Echat Chat: ending a live does not wait for LiveKit', () => {
  it('summary at once with the right numbers; host, viewer, guest and visitor all see the end; room closed in the background', async () => {
    const host = await newAccount('End Host');
    const ama = await newAccount('End Ama');
    const gina = await newAccount('End Gina');
    await befriend(host, ama); await befriend(host, gina);
    const livekit = await slowLiveKit();
    fs.writeFileSync(FORWARD_FILE, livekit.url);
    const sockets = [];
    try {
      const started = await call(host, 'POST', '/api/live-connect', { source: { kind: 'menu', id: '' }, title: 'Quick end', includeChat: false, friendIds: [], audience: 'link', guests: true });
      assert.equal(started.status, 200, JSON.stringify(started.json));
      const id = started.json.live.id;
      const base = `/api/live-connect/${id}`;
      const [sh, sa, sg] = await Promise.all([openSocket(host), openSocket(ama), openSocket(gina)]);
      sockets.push(sh, sa, sg);
      for (const who of [ama, gina]) assert.equal((await call(who, 'POST', `${base}/join`)).status, 200);
      // Gina on camera (asked, says yes).
      assert.ok((await call(host, 'POST', `${base}/guest/ask`, { userId: gina.uid })).status < 300);
      assert.ok((await call(gina, 'POST', `${base}/guest/answer`, { accept: true })).status < 300);
      // A visitor without an account.
      const seat = await visitor('POST', `/api/live-connect/public/${id}/watch`);
      assert.equal(seat.status, 200, JSON.stringify(seat.json));
      // Comments (host, guest, viewer) and reactions.
      for (const [who, n] of [[host, 1], [gina, 2], [ama, 3]]) assert.equal((await call(who, 'POST', `${base}/comments`, { clientId: `end-fast-${n}`, text: `Comment ${n}` })).status, 201);
      for (const emoji of ['❤️', '❤️', '👏', '😂']) assert.ok((await call(ama, 'POST', `${base}/reactions`, { emoji })).status < 300);

      // End: back at once, although LiveKit takes 12 seconds to close the room.
      const t0 = Date.now();
      const ended = await call(host, 'POST', `${base}/end`, { peakWatching: 3 }); // as the broadcaster's app sends it
      const took = Date.now() - t0;
      assert.equal(ended.status, 200, JSON.stringify(ended.json));
      assert.ok(took < 3000, `the summary came back in ${took} ms (LiveKit needs ${SLOW_CLOSE_MS} ms)`);
      const summary = ended.json.summary;
      assert.equal(summary.comments, 3, 'comments');
      assert.equal(summary.reactions, 4, 'reactions');
      assert.equal(summary.viewersJoined, 2, 'viewers who joined (Ama and Gina)');
      assert.equal(summary.guests, 1, 'people on camera');
      assert.equal(summary.guestViewers, 1, 'watched without an account');
      assert.equal(summary.peakWatching, 3, 'most watching at once');
      assert.equal(summary.gifts, undefined, 'Echat Chat lives have no gifts');

      // Everyone is told at once (well before LiveKit answers).
      for (const [socket, who] of [[sh, 'host'], [sa, 'viewer'], [sg, 'guest on camera']]) {
        assert.ok(await waitFor(() => socket.received.find(m => m.type === 'live_connect_ended' && m.live?.id === id), 3000), `the ${who} is told it ended`);
      }
      const told = sh.received.find(m => m.type === 'live_connect_ended' && m.live?.id === id);
      assert.deepEqual(told.summary, summary, 'the same numbers by socket');
      assert.ok(Date.now() - t0 < SLOW_CLOSE_MS, 'all of this before LiveKit closed the room');

      // Fully over: nobody watches, comments or rejoins; the visitor is out.
      assert.equal((await call(ama, 'POST', `${base}/join`)).status, 404, 'the viewer cannot rejoin');
      assert.equal((await call(gina, 'POST', `${base}/comments`, { clientId: 'end-fast-late', text: 'still on?' })).status, 404, 'the guest cannot comment');
      assert.ok(!(await call(ama, 'GET', '/api/live-connect')).json.lives.some(item => item.id === id), 'no longer listed');
      assert.equal((await visitor('GET', `/api/live-connect/public/${id}/comments?after=0`, seat.json.key)).status, 404, 'the visitor is out');
      assert.equal((await visitor('GET', `/api/live-connect/public/${id}`)).status, 404, 'the link says it ended');

      // The room is still closed in LiveKit, in the background.
      assert.ok(await waitFor(() => livekit.calls.some(c => c.method === 'DeleteRoom'), 3000), 'LiveKit is asked to close the room');
      assert.ok(await waitFor(() => livekit.calls.some(c => c.method === 'DeleteRoom' && c.answeredAt), SLOW_CLOSE_MS + 5000), 'and it closes');
      assert.equal((await call(host, 'GET', '/api/live-connect')).status, 200, 'the server is fine afterwards');
    } finally {
      fs.rmSync(FORWARD_FILE, { force: true });
      for (const socket of sockets) socket.close();
      await livekit.close();
    }
  });
});
