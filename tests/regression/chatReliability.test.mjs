// Echat Chat reliability, server side: voice notes whose type has a space (Firefox: "audio/ogg; codecs=opus"),
// the 3 MB request limit that long inline voice notes used to hit, and the private developer log (/api/diag):
// notes are cleaned again on the server, written to the server log only, and never carry personal details.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RUN } from '../harness/stack.mjs';
import { call, newAccount, openSocket, sleep, stack, tokenFor, waitFor } from '../harness/client.mjs';

const LOG = path.join(RUN, 'server.log');
const serverLog = () => fs.readFileSync(LOG, 'utf8');

describe('Echat Chat reliability (server)', () => {
  it('a voice note whose type has a space is a recording, not a long text (Firefox)', async () => {
    const ama = await newAccount('Ama Voice');
    const kofi = await newAccount('Kofi Voice');
    const data = 'T2dnUw'.repeat(2000); // 12 000 letters of base64: far over the 5 000-letter text limit
    const spaced = await call(ama, 'POST', `/api/dm/${kofi.uid}`, { text: `[VOICE]data:audio/ogg; codecs=opus;base64,${data}`, clientId: `voice-space-${Date.now()}` });
    assert.equal(spaced.status, 201, JSON.stringify(spaced.json).slice(0, 200));
    const plain = await call(ama, 'POST', `/api/dm/${kofi.uid}`, { text: `[VOICE]data:audio/ogg;codecs=opus;base64,${data}`, clientId: `voice-plain-${Date.now()}` });
    assert.equal(plain.status, 201);
    // Real long text is still refused (the exception is only for recordings).
    const words = await call(ama, 'POST', `/api/dm/${kofi.uid}`, { text: 'word '.repeat(1200) });
    assert.equal(words.status, 400);
  });

  it('a voice note bigger than the request limit is refused (why the app uploads long notes first)', async () => {
    const ama = await newAccount('Ama Big Voice');
    const kofi = await newAccount('Kofi Big Voice');
    const res = await fetch(`${stack.apiUrl}/api/dm/${kofi.uid}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': ama.uid, 'x-firebase-id-token': tokenFor(ama) },
      body: JSON.stringify({ text: `[VOICE]data:audio/webm;base64,${'A'.repeat(3_300_000)}` })
    });
    assert.equal(res.status, 413);
    // A voice note sent as a link (what the app does now for long notes) is fine.
    const link = await call(ama, 'POST', `/api/dm/${kofi.uid}`, { text: '[VOICE]https://res.cloudinary.com/demo/video/upload/v1/echat/chat/voice/long.webm', clientId: `voice-link-${Date.now()}` });
    assert.equal(link.status, 201);
    assert.equal(link.json.text, '[VOICE]https://res.cloudinary.com/demo/video/upload/v1/echat/chat/voice/long.webm');
  });

  it('developer log: notes are cleaned and written to the server log only (no personal details)', async () => {
    const marker = `diagtest${Date.now()}`;
    const body = JSON.stringify({
      app: 'chat', session: 'abc123',
      notes: [
        { feature: 'chat-queue', op: 'send-dm', outcome: 'retrying', status: 503, attempts: 2, opId: marker, category: 'server', online: true,
          detail: 'failed for ama@example.com token=eyJhbGciOiJSUzI1NiJ9.secretpart with data:audio/webm;base64,AAAA call +232 76 123 456' },
        { feature: '<script>', op: 'x', outcome: 'not-a-real-outcome' }
      ]
    });
    const res = await fetch(`${stack.apiUrl}/api/diag`, { method: 'POST', headers: { 'content-type': 'text/plain', origin: stack.webUrl }, body });
    assert.equal(res.status, 204);
    const line = await waitFor(() => serverLog().split('\n').find(row => row.includes(marker)), 5000);
    assert.ok(line, 'one log line');
    assert.match(line, /^\[diag\] /);
    const note = JSON.parse(line.slice(7));
    assert.equal(note.app, 'chat');
    assert.equal(note.feature, 'chat-queue');
    assert.equal(note.status, 503);
    assert.equal(note.attempts, 2);
    for (const secret of ['ama@example.com', 'eyJhbGciOiJSUzI1NiJ9', 'secretpart', 'AAAA', '76 123 456']) assert.ok(!line.includes(secret), `"${secret}" is not in the log`);
    assert.equal(serverLog().split('\n').filter(row => row.includes('not-a-real-outcome') || row.includes('<script>')).length, 0, 'bad notes are dropped');
    // Rubbish bodies are ignored without an error.
    const junk = await fetch(`${stack.apiUrl}/api/diag`, { method: 'POST', headers: { 'content-type': 'text/plain', origin: stack.webUrl }, body: 'not json' });
    assert.equal(junk.status, 204);
    // Another site can't write in the log.
    const foreign = await fetch(`${stack.apiUrl}/api/diag`, { method: 'POST', headers: { 'content-type': 'text/plain', origin: 'https://evil.example' }, body });
    assert.equal(foreign.status, 403);
  });

  it('developer log cleaning keeps at most 20 notes and only known fields', async () => {
    const { build } = await import('esbuild');
    const bundle = path.join(RUN, `diag-log-${process.pid}.mjs`);
    await build({ entryPoints: [path.resolve('server/diagLog.ts')], bundle: true, platform: 'node', format: 'esm', outfile: bundle, logLevel: 'warning' });
    const { cleanDiagNotes } = await import(bundle);
    const many = { notes: Array.from({ length: 30 }, (_, i) => ({ feature: 'f', op: `o${i}`, outcome: 'failed', password: 'hunter2', status: 999 })) };
    const { notes } = cleanDiagNotes(JSON.stringify(many));
    assert.equal(notes.length, 20);
    assert.ok(notes.every(note => !('password' in note) && !('status' in note)));
  });
  it('event photo kept by the Echat server (upload relay fallback) is accepted and stored as /uploads/…; strangers\' links are still refused', async () => {
    const ama = await newAccount('Ama Event Relay');
    const kofi = await newAccount('Kofi Event Relay');
    // A real PNG through the relay; in tests Cloudinary can't be reached, so the server keeps it itself.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const relay = await fetch(`${stack.apiUrl}/api/upload-relay?folder=echat/chat`, { method: 'POST', headers: { 'content-type': 'image/png', 'x-user-id': ama.uid, 'x-firebase-id-token': tokenFor(ama) }, body: png });
    const relayed = await relay.json();
    assert.equal(relay.status, 201, JSON.stringify(relayed));
    assert.equal(relayed.via, 'server', 'kept by the Echat server (the fallback)');
    assert.match(relayed.url, /^https?:\/\/[^/]+\/uploads\/[A-Za-z0-9._-]+$/);
    const event = imageUrl => ({ title: `Relay picnic ${Date.now()}`, startAt: Date.now() + 24 * 60 * 60_000, imageUrl });
    const made = await call(ama, 'POST', `/api/dm/${kofi.uid}`, { event: event(relayed.url), clientId: `evt-relay-${Date.now()}` });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    const path = new URL(relayed.url).pathname;
    assert.equal(made.json.event.imageUrl, path, 'stored as /uploads/<name>');
    assert.equal((await fetch(`${stack.apiUrl}${path}`)).status, 200, 'the photo loads from the Echat server');
    // Still refused: a stranger's address, our address with extra query text, a path outside /uploads.
    for (const bad of [`https://evil.example${path}`, `${relayed.url}?track=1`, relayed.url.replace('/uploads/', '/api/')]) {
      const refused = await call(ama, 'POST', `/api/dm/${kofi.uid}`, { event: event(bad), clientId: `evt-bad-${Math.random().toString(36).slice(2)}` });
      assert.equal(refused.status, 400, `refused: ${bad}`);
    }
    // Cloudinary photos work as before.
    const cdn = await call(ama, 'POST', `/api/dm/${kofi.uid}`, { event: event('https://res.cloudinary.com/demo/image/upload/v1/echat/chat/picnic.jpg'), clientId: `evt-cdn-${Date.now()}` });
    assert.equal(cdn.status, 201);
  });
  it('the same event change sent twice (a retry) is saved once and tells the chat once; a change to a cancelled event is refused', async () => {
    const ama = await newAccount('Ama Event Edit');
    const kofi = await newAccount('Kofi Event Edit');
    const start = Date.now() + 2 * 24 * 60 * 60_000;
    const made = await call(ama, 'POST', `/api/dm/${kofi.uid}`, { event: { title: 'Family lunch', startAt: start }, clientId: `evt-edit-${Date.now()}` });
    assert.equal(made.status, 201);
    const socket = await openSocket(kofi);
    try {
      const change = { title: 'Family lunch at noon', startAt: start, location: 'Lumley' };
      const first = await call(ama, 'PATCH', `/api/chat-cards/${made.json._id}/event`, { event: change });
      assert.equal(first.status, 200, JSON.stringify(first.json));
      const again = await call(ama, 'PATCH', `/api/chat-cards/${made.json._id}/event`, { event: change });
      assert.equal(again.status, 200, 'a repeat is fine');
      assert.equal(again.json.event.title, 'Family lunch at noon');
      assert.equal(again.json.event.rev, first.json.event.rev, 'not saved a second time');
      await sleep(1500);
      const notices = socket.received.filter(message => message.type === 'chat_event_notice' && /Family lunch at noon/.test(message.text || ''));
      assert.equal(notices.length, 1, 'Kofi is told once');
    } finally { socket.close(); }
    assert.equal((await call(ama, 'POST', `/api/chat-cards/${made.json._id}/cancel-event`, {})).status, 200);
    const late = await call(ama, 'PATCH', `/api/chat-cards/${made.json._id}/event`, { event: { title: 'Too late', startAt: start } });
    assert.equal(late.status, 409);
    assert.equal(late.json.code, 'event-cancelled', 'refused for good (the app does not retry it)');
  });
});
