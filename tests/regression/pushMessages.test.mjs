// Push messages per device type (server/push.ts). Browsers / the PWA keep the exact data-only web push they had
// (public/sw.js draws it). The Echat Android app (platform "android") gets a real Android notification
// (title + body, high priority, channel echat_messages) with the same data, so it shows when the app is in the
// foreground, the background or closed, and a tap opens the right chat. Nothing is sent anywhere here.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'esbuild';
import { RUN } from '../harness/stack.mjs';

const bundle = path.join(RUN, `push-messages-${process.pid}.mjs`);
await build({
  stdin: { contents: "export { pushMessagesFor } from './server/push.ts';", resolveDir: path.resolve('.'), loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: bundle, logLevel: 'warning'
});
const { pushMessagesFor } = await import(bundle);

const payload = { kind: 'message', title: 'Ama', body: 'Hello Kofi', url: '/messages?chat=ama123', tag: 'dm-ama123', badge: 3 };
const WEB_DATA = { kind: 'message', title: 'Ama', body: 'Hello Kofi', url: '/messages?chat=ama123', tag: 'dm-ama123', icon: '/logo-192.png', badge: '3' };

describe('Push messages per device type', () => {
  it('browsers and the PWA: the same data-only web push as before', () => {
    const { web, android } = pushMessagesFor([{ token: 'web-token-aaaaaaaaaaaaaaaa', platform: 'browser' }, { token: 'pwa-token-bbbbbbbbbbbbbbbb', platform: 'pwa' }, { token: 'old-token-cccccccccccccccc' }], payload);
    assert.equal(android, null, 'no Android message');
    assert.deepEqual(web.message, {
      tokens: ['web-token-aaaaaaaaaaaaaaaa', 'pwa-token-bbbbbbbbbbbbbbbb', 'old-token-cccccccccccccccc'],
      data: WEB_DATA,
      webpush: { headers: { Urgency: 'high', TTL: '86400' } }
    }, 'unchanged web format (no notification block: sw.js draws it)');
  });

  it('the Echat Android app: a real Android notification, high priority, Echat channel, with the tap data', () => {
    const { web, android } = pushMessagesFor([{ token: 'android-token-dddddddddddd', platform: 'android' }], payload);
    assert.equal(web, null, 'no web push to the app');
    assert.deepEqual(android.message.tokens, ['android-token-dddddddddddd']);
    assert.deepEqual(android.message.notification, { title: 'Ama', body: 'Hello Kofi' }, 'shown by Android itself (closed / background)');
    assert.deepEqual(android.message.data, WEB_DATA, 'tap data: url opens the chat');
    assert.equal(android.message.android.priority, 'high');
    assert.equal(android.message.android.notification.channelId, 'echat_messages', 'the channel the app creates');
    assert.equal(android.message.android.notification.tag, 'dm-ama123', 'one notification per chat');
    assert.equal(android.message.android.notification.notificationCount, 3);
    assert.equal(android.message.android.ttl, 86400000);
  });

  it('a person with a browser AND the app: each device gets its own kind, once', () => {
    const { web, android } = pushMessagesFor([{ token: 'web-token-aaaaaaaaaaaaaaaa', platform: 'browser' }, { token: 'android-token-dddddddddddd', platform: 'android' }], { ...payload, badge: undefined });
    assert.deepEqual(web.message.tokens, ['web-token-aaaaaaaaaaaaaaaa']);
    assert.deepEqual(android.message.tokens, ['android-token-dddddddddddd']);
    assert.equal('badge' in web.message.data, false);
    assert.equal('notificationCount' in android.message.android.notification, false);
  });
});
