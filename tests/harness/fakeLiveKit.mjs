/**
 * A local stand-in for LiveKit's room service (the server-to-server API) for tests. It only accepts calls
 * signed with the test key, and records what was asked (end a class room, remove or mute someone).
 * `state.mode = 'denied'` makes every call fail like a wrong key. Real video isn't sent through it.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TokenVerifier } from 'livekit-server-sdk';

/** Write a local LiveKit's http address here to pass the room calls on to it (tests/.run/livekit-forward.txt). */
export const FORWARD_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.run', 'livekit-forward.txt');

export const FAKE_LIVEKIT_KEYS = { LIVEKIT_API_KEY: 'APItestclasses', LIVEKIT_API_SECRET: 'test-livekit-secret-never-shown-0123456789' };

export async function startFakeLiveKit() {
  fs.rmSync(FORWARD_FILE, { force: true }); // never left on from an earlier run
  const verifier = new TokenVerifier(FAKE_LIVEKIT_KEYS.LIVEKIT_API_KEY, FAKE_LIVEKIT_KEYS.LIVEKIT_API_SECRET);
  const state = { mode: 'ok', calls: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', async () => {
      const method = (req.url || '').match(/^\/twirp\/livekit\.RoomService\/(\w+)$/)?.[1];
      const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (!method) return send(404, { code: 'not_found', msg: 'unknown' });
      const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
      let grants;
      try { grants = await verifier.verify(token); } catch { return send(401, { code: 'unauthenticated', msg: 'invalid token' }); }
      if (state.mode === 'denied') return send(401, { code: 'unauthenticated', msg: 'invalid API key' });
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { /* empty */ }
      state.calls.push({ method, body, admin: Boolean(grants.video?.roomAdmin || grants.video?.roomList || grants.video?.roomCreate) });
      // Real-video tests: while FORWARD_FILE names a local LiveKit (same test key), the call really goes to it,
      // so the server's room changes (a guest allowed on camera, someone removed) happen in the real rooms.
      const forwardTo = fs.existsSync(FORWARD_FILE) ? fs.readFileSync(FORWARD_FILE, 'utf8').trim() : '';
      if (forwardTo) {
        try {
          const answer = await fetch(`${forwardTo}${req.url}`, { method: 'POST', headers: { authorization: req.headers.authorization, 'content-type': req.headers['content-type'] || 'application/json' }, body: Buffer.concat(chunks) });
          res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') || 'application/json' });
          return res.end(Buffer.from(await answer.arrayBuffer()));
        } catch { return send(503, { code: 'unavailable', msg: 'local LiveKit not reachable' }); }
      }
      if (method === 'ListRooms') return send(200, { rooms: [] });
      if (method === 'MutePublishedTrack') return send(200, { track: { sid: body.trackSid || body.track_sid, muted: true } });
      return send(200, {});
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `ws://127.0.0.1:${server.address().port}`;
  return { url, state, env: { LIVEKIT_URL: url, ...FAKE_LIVEKIT_KEYS }, close: () => new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}
