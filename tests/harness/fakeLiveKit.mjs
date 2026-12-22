/**
 * A local stand-in for LiveKit's room service (the server-to-server API) for tests. It only accepts calls
 * signed with the test key, and records what was asked (end a class room, remove or mute someone).
 * `state.mode = 'denied'` makes every call fail like a wrong key. Real video isn't sent through it.
 */
import http from 'node:http';
import { TokenVerifier } from 'livekit-server-sdk';

export const FAKE_LIVEKIT_KEYS = { LIVEKIT_API_KEY: 'APItestclasses', LIVEKIT_API_SECRET: 'test-livekit-secret-never-shown-0123456789' };

export async function startFakeLiveKit() {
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
      if (method === 'ListRooms') return send(200, { rooms: [] });
      if (method === 'MutePublishedTrack') return send(200, { track: { sid: body.trackSid || body.track_sid, muted: true } });
      return send(200, {});
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `ws://127.0.0.1:${server.address().port}`;
  return { url, state, env: { LIVEKIT_URL: url, ...FAKE_LIVEKIT_KEYS }, close: () => new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}
