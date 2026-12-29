// Echat Live (main Echat): phone lives never use a LiveKit ingress; stream keys (OBS) are the only ingresses.
// LiveKit's free Build plan allows 2 ingresses to EXIST in the project (streaming or not), so:
//  1. three phones go live at the same time: three separate rooms, no ingress made or even asked for; viewers,
//     counts and comments are separate per live; ending one leaves the other two on;
//  2. opening the laptop page never makes a key; "Create my stream key" does; when the 2 are used up the third
//     person is told plainly, and going live from the phone still works;
//  3. admins see every key and remove ONLY orphans (no account uses it, not streaming, Echat's own).
// LiveKit here is the local stand-in (tests/harness/fakeLiveKit.mjs); nothing leaves this computer.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, platformAdmin, stack } from '../harness/client.mjs';
import { fsMerge, fsRead, liveFn } from '../harness/liveBrowser.mjs';

const FAKE = process.env.FAKE_LIVEKIT_URL;
const ingress = async (body) => (await fetch(`${FAKE}/__ingress`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
const approve = host => fsMerge('users', host.uid, { liveAccess: 'approved', name: host.name, email: host.email });
const start = async host => {
  const started = await liveFn(host, 'start', { title: `${host.name} live`, category: 'Other', location: 'Freetown' });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  return started.json.live;
};

describe('Echat Live: phone lives use no ingress; stream keys only on request; orphan clean-up', { skip: (!stack.webUrl || !FAKE) && 'needs --web (the Go Live functions run with the website)' }, () => {
  it('three phones live at once: own rooms, own viewers, own comments; ending one leaves two on; no ingress', async () => {
    await ingress({ ingresses: [], resetCalls: true });
    const hosts = await Promise.all(['Phone A', 'Phone B', 'Phone C'].map(name => newAccount(name)));
    const viewers = await Promise.all(['Viewer A', 'Viewer B1', 'Viewer B2', 'Viewer C'].map(name => newAccount(name)));
    await Promise.all(hosts.map(approve));
    const lives = await Promise.all(hosts.map(start));
    assert.equal(new Set(lives.map(live => live.liveKitRoom)).size, 3, 'three separate video rooms');
    assert.equal(new Set(lives.map(live => live.id)).size, 3);
    for (const live of lives) assert.match(live.liveKitRoom, /^echat-/, 'a WebRTC room of its own (not a streaming-software room)');
    assert.deepEqual((await ingress()).calls, [], 'no ingress made or even asked about for phone lives');

    // Viewers: one on A, two on B, one on C. Each live counts only its own.
    const join = (who, live) => liveFn(who, 'viewer/join', { streamId: live.id });
    const counts = [];
    for (const [who, live] of [[viewers[0], lives[0]], [viewers[1], lives[1]], [viewers[2], lives[1]], [viewers[3], lives[2]]]) {
      const joined = await join(who, live);
      assert.equal(joined.status, 200, JSON.stringify(joined.json));
      counts.push(joined.json.viewersCount);
    }
    assert.deepEqual(counts, [1, 1, 2, 1], 'A 1, B 1 then 2, C 1');

    // Comments: each live has its own list.
    for (const [index, live] of lives.entries()) {
      const posted = await call(viewers[index === 1 ? 1 : index === 0 ? 0 : 3], 'POST', `/api/live/${live.id}/comments`, { text: `Hello ${hosts[index].name}`, clientId: `ingress-test-${index}-${Date.now()}` });
      assert.ok([200, 201].includes(posted.status), JSON.stringify(posted.json));
    }
    const listOf = async live => ((await call(viewers[0], 'GET', `/api/live/${live.id}/comments`)).json?.comments || []).map(c => c.text);
    for (const [index, live] of lives.entries()) assert.deepEqual(await listOf(live), [`Hello ${hosts[index].name}`], `live ${index + 1} has only its own comment`);

    // Phone B ends: A and C stay live, their comments keep working; B is over. (One person may comment every 2 s.)
    await new Promise(resolve => setTimeout(resolve, 2100));
    assert.equal((await liveFn(hosts[1], 'end', { streamId: lives[1].id })).status, 200);
    assert.equal((await fsRead('liveStreams', lives[1].id)).isActive, false, 'B ended');
    for (const index of [0, 2]) {
      assert.equal((await fsRead('liveStreams', lives[index].id)).isActive, true, `${hosts[index].name} still live`);
      assert.equal((await fsRead('lives', hosts[index].uid)).status, 'live');
      const beat = await liveFn(hosts[index], 'heartbeat', { streamId: lives[index].id });
      assert.equal(beat.status, 200, `${hosts[index].name}'s live goes on: ${JSON.stringify(beat.json)}`);
      const more = await call(viewers[index === 0 ? 0 : 3], 'POST', `/api/live/${lives[index].id}/comments`, { text: `Still here ${index}`, clientId: `ingress-test-more-${index}-${Date.now()}` });
      assert.ok([200, 201].includes(more.status), `comments still work: ${more.status} ${JSON.stringify(more.json)}`);
    }
    assert.deepEqual((await ingress()).calls, [], 'still no ingress calls');
    for (const index of [0, 2]) await liveFn(hosts[index], 'end', { streamId: lives[index].id });
  });

  it('stream keys: opening the laptop page makes none; asking makes one; when the 2 are used, a plain message and phone lives still work', async () => {
    await ingress({ ingresses: [], resetCalls: true });
    const [first, second, third] = await Promise.all(['Key One', 'Key Two', 'Key Three'].map(name => newAccount(name)));
    await Promise.all([first, second, third].map(approve));

    const look = await liveFn(first, 'stream-key?create=0');
    assert.equal(look.status, 200, JSON.stringify(look.json));
    assert.deepEqual([look.json.streamKey, look.json.ingestConfigured], ['', false], 'no key yet, none made');
    assert.equal((await ingress()).ingresses.length, 0, 'opening the laptop page made no ingress');

    const made = await liveFn(first, 'stream-key');
    assert.equal(made.status, 200, JSON.stringify(made.json));
    assert.ok(made.json.streamKey && made.json.serverUrl, 'a key when asked');
    const again = await liveFn(first, 'stream-key?create=0');
    assert.equal(again.json.streamKey, made.json.streamKey, 'the same key shown next time (no new one)');
    assert.equal((await liveFn(second, 'stream-key')).status, 200);
    assert.equal((await ingress()).ingresses.length, 2, 'two keys = the free plan limit');

    const full = await liveFn(third, 'stream-key');
    assert.equal(full.status, 503, JSON.stringify(full.json));
    assert.equal(full.json.code, 'ingress-limit');
    assert.match(full.json.error, /phone still works/i, 'told plainly, phone lives still work');
    const phone = await start(third);
    assert.ok(phone.liveKitRoom, 'the third person goes live from the phone anyway');
    await liveFn(third, 'end', { streamId: phone.id });
  });

  it('admins: see every key; remove only orphans (no account uses it, not streaming, Echat\'s own)', async () => {
    await ingress({ ingresses: [], resetCalls: true });
    const owner = await newAccount('Key Owner');
    await approve(owner);
    const made = await liveFn(owner, 'stream-key');
    assert.equal(made.status, 200);
    const current = (await ingress()).ingresses;
    // Left behind: an old key of the owner (a Reset Key that was interrupted), another person's old key that is
    // streaming right now (never touched), and a key that is not Echat's (never touched).
    const orphan = { ingressId: 'IN_orphan000001', name: `Echat RTMP ${owner.uid}`, streamKey: 'sk_old', url: 'rtmp://x', roomName: `echat-obs-${owner.uid}`, participantIdentity: `obs-${owner.uid}`, state: { status: 0 } };
    const streaming = { ingressId: 'IN_streaming0002', name: 'Echat RTMP someone', streamKey: 'sk_live', url: 'rtmp://x', roomName: 'echat-obs-someone-else', participantIdentity: 'obs-someone-else', state: { status: 2 } };
    const foreign = { ingressId: 'IN_otherapp00003', name: 'Another app', streamKey: 'sk_other', url: 'rtmp://x', roomName: 'studio-room', participantIdentity: 'camera-1', state: { status: 0 } };
    await ingress({ ingresses: [...current, orphan, streaming, foreign] });

    assert.equal((await liveFn(owner, 'stream-keys')).status, 403, 'not for ordinary accounts');
    const admin = await platformAdmin();
    await fsMerge('users', admin.uid, { role: 'admin', name: 'Key Admin', email: admin.email });
    const seen = await liveFn(admin, 'stream-keys');
    assert.equal(seen.status, 200, JSON.stringify(seen.json));
    const byId = Object.fromEntries(seen.json.items.map(item => [item.id, item]));
    assert.equal(seen.json.items.length, 4);
    assert.ok(!JSON.stringify(seen.json).includes('sk_'), 'stream keys are never sent');
    assert.ok(byId[current[0].ingressId.slice(-6)].inUse && !byId[current[0].ingressId.slice(-6)].orphan, 'the owner\'s current key: in use');
    assert.ok(byId['000001'].orphan, 'the old key: orphan');
    assert.ok(!byId[streaming.ingressId.slice(-6)].orphan && byId[streaming.ingressId.slice(-6)].streaming, 'streaming: never an orphan');
    assert.ok(!byId[foreign.ingressId.slice(-6)].orphan && !byId[foreign.ingressId.slice(-6)].echat, 'not Echat\'s: never an orphan');

    const removed = await liveFn(admin, 'stream-keys', { action: 'remove-orphans' });
    assert.equal(removed.status, 200, JSON.stringify(removed.json));
    assert.equal(removed.json.removed, 1, 'exactly one removed');
    assert.deepEqual((await ingress()).ingresses.map(item => item.ingressId).sort(), [current[0].ingressId, streaming.ingressId, foreign.ingressId].sort(), 'only the orphan is gone');
    const shown = await liveFn(owner, 'stream-key?create=0');
    assert.equal(shown.json.streamKey, made.json.streamKey, 'the owner\'s key still works');
    await ingress({ ingresses: [], resetCalls: true });
  });
});
