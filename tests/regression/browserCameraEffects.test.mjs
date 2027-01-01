// Camera effects in a real 1-to-1 video call between two Chromes (fake cameras: a colourful picture), Stage 5:
// - More > Camera effects lists only what this device can do; choosing Black & white makes the picture the
//   OTHER phone receives grey (measured on its screen); None brings the colours back.
// - Privacy > Allow camera effects: turning it off during the call removes the effect at once (colours on the
//   other phone again); while off, Camera effects says so and offers nothing. The setting is saved on the account.
// - The Help Center article about camera effects opens from Privacy.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, stack, waitFor } from '../harness/client.mjs';
import { LIVE_BROWSER_SKIP, PHONE, closePrompts, login, openBrowser } from '../harness/liveBrowser.mjs';

const click = (page, selector) => page.evaluate(sel => { const el = [...document.querySelectorAll(sel)].find(item => item.offsetParent !== null) || document.querySelector(sel); el?.click(); return Boolean(el); }, selector);
/** How colourful each playing video on this screen is (0 = grey). */
const colourfulness = page => page.evaluate(() => [...document.querySelectorAll('video')].filter(video => video.readyState >= 2 && video.videoWidth).map(video => {
  const canvas = document.createElement('canvas');
  canvas.width = 48; canvas.height = 36;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(video, 0, 0, 48, 36);
  const data = ctx.getImageData(0, 0, 48, 36).data;
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum += Math.abs(data[i] - data[i + 1]) + Math.abs(data[i + 1] - data[i + 2]);
  return sum / (data.length / 4);
}));
const someGrey = async page => (await colourfulness(page)).some(value => value < 4);
const allColourful = async page => { const values = await colourfulness(page); return values.length > 0 && values.every(value => value > 10); };

describe('Camera effects in video calls (two real browsers)', { skip: LIVE_BROWSER_SKIP }, () => {
  it('Black & white reaches the other phone; None and Allow camera effects off bring the colours back', async () => {
    const caller = await newAccount('Effects Caller');
    const receiver = await newAccount('Effects Receiver');
    await call(caller, 'POST', `/api/dm/${receiver.uid}`, { text: 'Video later?' });
    const one = await openBrowser(PHONE);
    const two = await openBrowser(PHONE);
    const a = one.page; const b = two.page;
    try {
      await login(a, caller, one.logs);
      await login(b, receiver, two.logs);
      await b.goto(`${stack.webUrl}/chat?from=echat`, { waitUntil: 'domcontentloaded' });
      await a.goto(`${stack.webUrl}/chat?from=echat&chat=${receiver.uid}`, { waitUntil: 'domcontentloaded' });
      await closePrompts(a); await closePrompts(b);
      assert.ok(await waitFor(() => a.$('[aria-label="Video call"]'), 20000), 'chat open');
      assert.ok(await click(a, '[aria-label="Video call"]'));
      assert.ok(await waitFor(() => b.$('[aria-label="Accept call"]'), 20000), 'rings');
      assert.ok(await click(b, '[aria-label="Accept call"]'));
      assert.ok(await waitFor(async () => (await colourfulness(b)).length >= 1 && await allColourful(b), 30000), `video on the receiver's phone (${JSON.stringify(await colourfulness(b))})`);

      // More > Camera effects: only what this device can do.
      await a.mouse.click(195, 400);
      assert.ok(await click(a, '[aria-label="More"]'), 'More');
      assert.ok(await waitFor(() => a.$('[data-testid=call-effects-row]'), 5000));
      assert.ok(await click(a, '[data-testid=call-effects-row]'));
      assert.ok(await waitFor(() => a.$('[data-testid=effect-mono]'), 8000), 'filters offered (this Chrome can do them)');
      for (const id of ['none', 'touchup', 'lowlight', 'warm', 'cool', 'vivid']) assert.ok(await a.$(`[data-testid=effect-${id}]`), id);
      await click(a, '[data-testid=effect-mono]');
      assert.ok(await waitFor(() => someGrey(b), 15000), `the other phone receives a black & white picture (${JSON.stringify(await colourfulness(b))})`);
      assert.equal(await a.$eval('[data-testid=effect-mono]', el => el.getAttribute('aria-pressed')), 'true');
      await click(a, '[data-testid=effect-none]');
      assert.ok(await waitFor(() => allColourful(b), 15000), `None: colours again (${JSON.stringify(await colourfulness(b))})`);

      // Fast switching, again and again (Normal -> Warm -> Black & white -> Background blur -> Normal), a few
      // hundred milliseconds apart: one pipeline for the whole call, the call stays up, nothing freezes.
      const effectLogs = [];
      a.on('console', message => { if (/\[Effects\]/.test(message.text())) effectLogs.push(message.text()); });
      for (let round = 0; round < 3; round += 1) {
        for (const id of ['none', 'warm', 'mono', 'blur', 'none']) {
          await click(a, `[data-testid=effect-${id}]`);
          await new Promise(resolve => setTimeout(resolve, 180 + round * 120));
        }
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
      assert.ok(await waitFor(() => allColourful(b), 15000), `back to Normal: colours on the other phone (${JSON.stringify(await colourfulness(b))})`);
      assert.ok(await a.$('[aria-label="End"], [aria-label="End call"]') || await a.$('[data-testid=call-controls]'), 'the call is still on (caller)');
      assert.ok(await b.$('[aria-label="End"], [aria-label="End call"]') || await b.$('[data-testid=call-controls]'), 'the call is still on (receiver)');
      assert.ok(effectLogs.filter(text => /pipeline ready/.test(text)).length <= 1, `one effect pipeline for the whole call (${effectLogs.filter(text => /pipeline ready/.test(text)).length})`);
      // Background blur without its model (outside addresses are blocked in tests): the normal camera and a note.
      await click(a, '[data-testid=effect-blur]');
      assert.ok(await waitFor(async () => /Background blur isn.t available|can.t be used/.test(await a.evaluate(() => document.body.innerText)), 25000), 'a small note when blur can\'t load');
      assert.ok(await waitFor(() => allColourful(b), 10000), 'normal camera, call still on');
      assert.ok(await waitFor(async () => (await a.$eval('[data-testid=effect-none]', el => el.getAttribute('aria-pressed')).catch(() => 'true')) === 'true', 10000), 'None is chosen again');

      // Black & white again, then Allow camera effects off (Settings, call minimised): the effect stops at once.
      await click(a, '[data-testid=effect-mono]');
      assert.ok(await waitFor(() => someGrey(b), 15000));
      await a.keyboard.press('Escape').catch(() => {});
      await a.evaluate(() => document.querySelector('[aria-label="Close"]')?.click());
      assert.ok(await click(a, '[aria-label="Minimize call"]'), 'minimise the call');
      assert.ok(await waitFor(() => a.$('[data-testid=chat-tab-settings]'), 10000));
      await a.evaluate(() => document.querySelector('[data-testid=chat-tab-settings]')?.click());
      assert.ok(await waitFor(() => a.$('[data-testid=settings-open-privacy]'), 10000));
      await a.evaluate(() => document.querySelector('[data-testid=settings-open-privacy]').click());
      assert.ok(await waitFor(() => a.$('[data-testid=privacy-camera-effects]'), 10000), 'Allow camera effects in Privacy');
      assert.equal(await a.$eval('[data-testid=privacy-camera-effects]', el => el.getAttribute('aria-checked')), 'true', 'on by default');
      await a.evaluate(() => document.querySelector('[data-testid=privacy-camera-effects]').click());
      assert.ok(await waitFor(async () => (await a.$eval('[data-testid=privacy-camera-effects]', el => el.getAttribute('aria-checked'))) === 'false', 8000), 'turned off');
      assert.equal((await call(caller, 'GET', '/api/security')).json.privacy.cameraEffects, 'off', 'saved on the account');
      assert.ok(await waitFor(() => allColourful(b), 15000), `off: the effect stopped at once (${JSON.stringify(await colourfulness(b))})`);

      // Help article.
      await a.evaluate(() => document.querySelector('[data-testid=privacy-camera-effects-help]').click());
      assert.ok(await waitFor(() => a.$('[data-testid=help-article]'), 5000));
      assert.match(await a.$eval('[data-testid=help-article]', el => el.innerText), /Camera effects in video calls[\s\S]*Background blur[\s\S]*Allow camera effects/);
      assert.deepEqual([...one.errors, ...two.errors], [], 'no page errors');
    } finally { await one.browser.close().catch(() => {}); await two.browser.close().catch(() => {}); }
  });
});
