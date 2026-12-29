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
  const state = { mode: 'ok', calls: [], ingresses: [], ingressCalls: [] };
  // LiveKit's free Build plan: at most 2 RTMP ingresses may exist in a project (streaming or not).
  const INGRESS_LIMIT = 2;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', async () => {
      const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      // Tests read (GET) or set (POST, e.g. a leftover key, one "streaming") the stand-in's ingresses here.
      if (req.url === '/__ingress') {
        if (req.method === 'POST') { const body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); if (Array.isArray(body.ingresses)) state.ingresses = body.ingresses; if (body.resetCalls) state.ingressCalls = []; }
        return send(200, { ingresses: state.ingresses, calls: state.ingressCalls });
      }
      // The Ingress service (stream keys for OBS): handled here, never forwarded (a local LiveKit has no ingress).
      const ingressMethod = (req.url || '').match(/^\/twirp\/livekit\.Ingress\/(\w+)$/)?.[1];
      if (ingressMethod) {
        const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
        try { await verifier.verify(token); } catch { return send(401, { code: 'unauthenticated', msg: 'invalid token' }); }
        let body = {};
        try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { /* empty */ }
        state.ingressCalls.push(ingressMethod);
        if (ingressMethod === 'ListIngress') {
          const roomName = body.roomName || body.room_name; const ingressId = body.ingressId || body.ingress_id;
          return send(200, { items: state.ingresses.filter(item => (!roomName || item.roomName === roomName) && (!ingressId || item.ingressId === ingressId)) });
        }
        if (ingressMethod === 'CreateIngress') {
          if (state.ingresses.length >= INGRESS_LIMIT) return send(400, { code: 'resource_exhausted', msg: 'total ingress object limit exceeded' });
          const id = `IN_${Math.random().toString(36).slice(2, 14)}`;
          const item = { ingressId: id, name: body.name, streamKey: `sk_${Math.random().toString(36).slice(2, 18)}`, url: 'rtmp://fake-ingress.test/x', inputType: 0, roomName: body.roomName || body.room_name, participantIdentity: body.participantIdentity || body.participant_identity, participantName: body.participantName || body.participant_name, state: { status: 0 } };
          state.ingresses.push(item);
          return send(200, item);
        }
        if (ingressMethod === 'UpdateIngress') return send(200, state.ingresses.find(item => item.ingressId === (body.ingressId || body.ingress_id)) || {});
        if (ingressMethod === 'DeleteIngress') {
          const id = body.ingressId || body.ingress_id;
          const item = state.ingresses.find(entry => entry.ingressId === id);
          if (!item) return send(404, { code: 'not_found', msg: 'ingress not found' });
          state.ingresses = state.ingresses.filter(entry => entry !== item);
          return send(200, item);
        }
        return send(404, { code: 'not_found', msg: 'unknown' });
      }
      const method = (req.url || '').match(/^\/twirp\/livekit\.RoomService\/(\w+)$/)?.[1];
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
