// Save a chat photo to the Gallery in the Echat Android app (stand-in for its EchatFiles plugin), real Chrome:
// Open chat -> tap the photo -> Save: "Saving…", then "Saved to Gallery"; Android's MediaStore save is asked once
// even when Save is tapped twice; if saving fails, a clear message (never silence).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, stack, waitFor } from '../harness/client.mjs';
import { LIVE_BROWSER_SKIP, PHONE, closePrompts, login, openBrowser } from '../harness/liveBrowser.mjs';

const PHOTO = 'https://res.cloudinary.com/demo/image/upload/v1/echat/test/gallery-save.jpg';

describe('Save chat photos to the Gallery (Android app)', { skip: LIVE_BROWSER_SKIP }, () => {
  it('tap photo, Save: Saving…, Saved to Gallery, once; a failure says so', async () => {
    const me = await newAccount('Gallery Owner');
    const ama = await newAccount('Gallery Ama');
    assert.equal((await call(ama, 'POST', `/api/dm/${me.uid}`, { text: '', attachments: [{ url: PHOTO, name: 'gallery-save.jpg', mimeType: 'image/jpeg', size: 2000 }] })).status, 201);
    const side = await openBrowser(PHONE);
    const { page } = side;
    await page.evaluateOnNewDocument(() => {
      const log = entry => { const all = JSON.parse(sessionStorage.getItem('gallery-log') || '[]'); all.push(entry); sessionStorage.setItem('gallery-log', JSON.stringify(all)); };
      window.Capacitor = {
        isNativePlatform: () => true, getPlatform: () => 'android', PluginHeaders: [{ name: 'EchatFiles' }], nativeCallback: () => '1',
        async nativePromise(plugin, method, options = {}) {
          if (plugin !== 'EchatFiles') throw new Error(`${plugin} is not in this app`);
          log({ method, url: options.url || '', mimeType: options.mimeType || '', name: options.name || '' });
          await new Promise(resolve => setTimeout(resolve, 800)); // Android downloading and saving
          if (method === 'saveToGallery' && sessionStorage.getItem('gallery-mode') === 'fail') throw new Error('Download failed (403).');
          return { saved: true };
        }
      };
    });
    const galleryLog = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('gallery-log') || '[]'));
    try {
      await login(page, me, side.logs);
      await page.goto(`${stack.webUrl}/chat?from=echat&chat=${ama.uid}`, { waitUntil: 'domcontentloaded' });
      await closePrompts(page);
      assert.ok(await waitFor(() => page.$('button[aria-label="Open photo full screen"]'), 20000), 'the photo in the chat');
      await page.evaluate(() => document.querySelector('button[aria-label="Open photo full screen"]').click());
      assert.ok(await waitFor(() => page.$('[data-testid=media-save]'), 8000), 'full screen with Save');
      // Two quick taps: one save.
      await page.evaluate(() => { const button = document.querySelector('[data-testid=media-save]'); button.click(); button.click(); });
      assert.ok(await waitFor(() => page.evaluate(() => /Saving…/.test(document.body.innerText)), 3000), 'Saving…');
      assert.ok(await waitFor(() => page.evaluate(() => /Saved to Gallery/.test(document.body.innerText)), 8000), 'Saved to Gallery');
      const saves = (await galleryLog()).filter(item => item.method === 'saveToGallery');
      assert.equal(saves.length, 1, 'saved once');
      assert.equal(saves[0].url, PHOTO); assert.equal(saves[0].mimeType, 'image/jpeg', 'the right type');
      assert.match(saves[0].name, /^eChat_\d{8}_\d{6}\.jpg$/, 'a photo file name');
      // It fails (e.g. the photo host is blocked and Echat can't fetch it either): a clear message, no silence.
      await page.evaluate(() => sessionStorage.setItem('gallery-mode', 'fail'));
      await new Promise(resolve => setTimeout(resolve, 3200));
      await page.evaluate(() => document.querySelector('[data-testid=media-save]').click());
      assert.ok(await waitFor(() => page.evaluate(() => /Could not download the photo|Could not save/.test(document.body.innerText)), 15000), `a clear error (${await page.evaluate(() => document.body.innerText.slice(0, 200))})`);
      assert.equal(await page.$eval('[data-testid=media-save]', el => el.disabled), false, 'Save can be tapped again');
      assert.deepEqual(side.errors, [], 'no page errors');
    } finally { await side.browser.close().catch(() => {}); }
  });
});
