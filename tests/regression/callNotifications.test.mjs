// Call notifications (server/callNotifications.ts + the quiet format in server/push.ts), so a call reaches the
// person when Echat is closed. Nothing is sent anywhere here.
// - New ringing call: "Incoming voice call" with sound; Silence unknown callers: a quiet "Silenced call".
// - Nobody answered after the ringing notification: "Missed call" replaces it (same tag); silenced stay quiet.
// - Only once per call; not for old calls, group calls, answered calls.
// - Quiet notifications: Android's "echat_quiet" channel without sound, a silent web notification.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'esbuild';
import { RUN } from '../harness/stack.mjs';

const bundle = path.join(RUN, `call-notifications-${process.pid}.mjs`);
await build({
  stdin: { contents: "export { callNotification } from './server/callNotifications.ts'; export { pushMessagesFor } from './server/push.ts';", resolveDir: path.resolve('.'), loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'warning'
});
const { callNotification, pushMessagesFor } = await import(bundle);

const now = 1_800_000_000_000;
const ringing = { id: 'c1', callerId: 'ama', receiverId: 'kofi', callType: 'audio', startedAt: now - 2000, status: 'ringing' };
const caller = { name: 'Ama Kamara', icon: 'https://res.cloudinary.com/demo/image/upload/ama.jpg' };

describe('Call notifications', () => {
  it('a new call: Incoming (sound), or a quiet Silenced call', () => {
    const incoming = callNotification(ringing, undefined, caller, false, now);
    assert.deepEqual(incoming, { ringing: true, payload: { kind: 'call', title: 'Incoming voice call', body: 'Ama Kamara is calling you. Open Echat to answer.', url: '/chat', tag: 'call-c1', icon: caller.icon } });
    const video = callNotification({ ...ringing, callType: 'video' }, undefined, caller, false, now);
    assert.equal(video.payload.title, 'Incoming video call');
    const silenced = callNotification({ ...ringing, silenced: true }, undefined, caller, false, now);
    assert.equal(silenced.payload.title, 'Silenced call');
    assert.equal(silenced.payload.quiet, true, 'no sound');
    assert.equal(silenced.payload.url, '/chat?tab=calls', 'opens Calls, where silenced calls are');
  });

  it('only once, never for old or group calls', () => {
    assert.equal(callNotification(ringing, undefined, caller, true, now), null, 'already sent');
    assert.equal(callNotification(ringing, { ...ringing }, caller, false, now), null, 'not the first time the server sees it');
    assert.equal(callNotification({ ...ringing, startedAt: now - 120_000 }, undefined, caller, false, now), null, 'too old to ring');
    assert.equal(callNotification({ ...ringing, group: { participants: [] } }, undefined, caller, false, now), null, 'group calls have their own');
  });

  it('nobody answered: Missed call replaces it; answered or silenced: nothing more', () => {
    const missed = callNotification({ ...ringing, status: 'missed' }, ringing, caller, true, now);
    assert.deepEqual(missed, { ringing: false, payload: { kind: 'call', title: 'Missed voice call', body: 'Ama Kamara called you.', url: '/chat?tab=calls', tag: 'call-c1', icon: caller.icon } }, 'same tag: replaces the ringing one');
    assert.equal(callNotification({ ...ringing, status: 'cancelled' }, ringing, caller, true, now).payload.title, 'Missed voice call', 'caller hung up first');
    assert.equal(callNotification({ ...ringing, status: 'answered' }, ringing, caller, true, now), null, 'answered');
    assert.equal(callNotification({ ...ringing, status: 'missed', silenced: true }, { ...ringing, silenced: true }, caller, true, now), null, 'silenced stays quiet');
    assert.equal(callNotification({ ...ringing, status: 'missed' }, ringing, caller, false, now), null, 'no ringing notification was sent');
  });

  it('quiet format: Android echat_quiet channel without sound, a silent web notification', () => {
    const payload = { kind: 'call', quiet: true, title: 'Silenced call', body: 'Ama called you.', url: '/chat?tab=calls', tag: 'call-c1', badge: 0 };
    const { web, android } = pushMessagesFor([{ token: 'web-token-aaaaaaaaaaaaaaaa', platform: 'browser' }, { token: 'app-token-bbbbbbbbbbbbbbbb', platform: 'android' }], payload);
    assert.equal(web.message.data.quiet, '1', 'the web notification is drawn silent (sw.js)');
    assert.equal(android.message.android.notification.channelId, 'echat_quiet');
    assert.equal(android.message.android.notification.defaultSound, false);
    const loud = pushMessagesFor([{ token: 'app-token-bbbbbbbbbbbbbbbb', platform: 'android' }], { ...payload, quiet: false, title: 'Incoming voice call' });
    assert.equal(loud.android.message.android.notification.channelId, 'echat_messages', 'incoming calls: the normal channel with sound');
    assert.equal(loud.android.message.android.notification.defaultSound, true);
    assert.equal(loud.android.message.data.quiet, undefined);
  });
});
