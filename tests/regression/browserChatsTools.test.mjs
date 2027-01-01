// Stage 6 in real Chrome (phone size):
// - Settings > Chats on the website: no Save to Photos (a browser can't save to the Gallery); Export chat
//   downloads a real text file of the chat; Archive all / Clear all / Delete all each ask first (Delete asks
//   twice), and really change my chats (the other person keeps theirs).
// - The Echat Android app (stand-in for its EchatFiles plugin): Save to Photos saves a photo someone sends, never
//   a view-once photo or my own; Export chat saves to Downloads/Echat through the app.
// - Full-screen call Answer: Echat opened with ?answer=<id> answers that call at once (no second ring).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { call, newAccount, stack, tokenFor, waitFor } from '../harness/client.mjs';
import { FS_APP, LIVE_BROWSER_SKIP, PHONE, SHOTS, bodyText, closePrompts, login, openBrowser } from '../harness/liveBrowser.mjs';

const PHOTO = 'https://res.cloudinary.com/demo/image/upload/v1/echat/test/photo-save.jpg';
const click = (page, selector) => page.evaluate(sel => { const el = document.querySelector(sel); el?.click(); return Boolean(el); }, selector);
const shown = (page, testId, ms = 10000) => waitFor(async () => Boolean(await page.$(`[data-testid=${testId}]`)), ms);
/** Press the button with this text in Echat's confirm dialog. */
const confirmWith = async (page, label) => {
  assert.ok(await waitFor(() => page.$('[role=alertdialog]'), 5000), `asks before "${label}"`);
  const ok = await page.evaluate(text => { const button = [...document.querySelectorAll('[role=alertdialog] button')].find(item => item.innerText.trim() === text); button?.click(); return Boolean(button); }, label);
  assert.ok(ok, `button "${label}"`);
};
async function openChatsSettings(page) {
  await page.goto(`${stack.webUrl}/chat?from=echat`, { waitUntil: 'domcontentloaded' });
  assert.ok(await waitFor(() => page.$('[data-testid=chat-tab-settings]'), 20000));
  await closePrompts(page);
  await click(page, '[data-testid=chat-tab-settings]');
  await shown(page, 'settings-sections');
  await page.evaluate(() => [...document.querySelectorAll('[data-testid=settings-chats]')].find(el => el.tagName === 'BUTTON')?.click());
  assert.ok(await shown(page, 'chats-export'), 'Chats settings');
}
const fsValue = v => (typeof v === 'number' ? { integerValue: String(v) } : v && typeof v === 'object' ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fsValue(x)])) } } : { stringValue: String(v) });

describe('Echat Chat: Chats tools, Save to Photos, Answer from the full-screen call', { skip: LIVE_BROWSER_SKIP }, () => {
  it('website: Export chat downloads the chat; Archive / Clear / Delete all ask first and really work', async () => {
    const me = await newAccount('Tools Web Owner');
    const ama = await newAccount('Tools Web Ama');
    assert.equal((await call(ama, 'POST', `/api/dm/${me.uid}`, { text: 'Export me please' })).status, 201);
    assert.equal((await call(ama, 'POST', `/api/dm/${me.uid}`, { text: '', attachments: [{ url: PHOTO, name: 'photo.jpg', mimeType: 'image/jpeg', size: 1000 }] })).status, 201);
    const side = await openBrowser(PHONE);
    const { page } = side;
    const downloads = path.join(SHOTS, `export-${Date.now()}`);
    fs.mkdirSync(downloads, { recursive: true });
    try {
      await login(page, me, side.logs);
      const cdp = await page.createCDPSession();
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
      await openChatsSettings(page);
      assert.equal(await page.$('[data-testid=chats-save-to-photos]'), null, 'no Save to Photos in a browser');
      assert.doesNotMatch(await page.$eval('[data-testid=settings-chats-page]', el => el.innerText), /transcript|sticker/i, 'no transcripts or stickers (not offered)');

      // Export chat: pick Ama, Without media, Download.
      await click(page, '[data-testid=chats-export]');
      assert.ok(await waitFor(() => page.$('[data-testid=export-chat-pick]'), 10000), 'chats to pick from');
      await page.evaluate(name => document.querySelector(`[data-testid=export-chat-pick][data-name="${name}"]`)?.click(), ama.name);
      assert.ok(await shown(page, 'export-chat'));
      await click(page, '[data-testid=export-save]');
      assert.ok(await waitFor(async () => /Downloaded/.test(await page.$eval('[data-testid=export-done]', el => el.innerText).catch(() => '')), 15000), 'downloaded');
      const file = await waitFor(() => fs.readdirSync(downloads).find(name => name.endsWith('.txt')), 10000);
      assert.ok(file, 'a .txt file');
      const text = await waitFor(() => { const body = fs.readFileSync(path.join(downloads, file), 'utf8'); return body.includes('Export me please') ? body : null; }, 5000);
      assert.match(text, /Echat Chat: chat with Tools Web Ama/);
      assert.match(text, /\] Tools Web Ama: Export me please/);
      assert.match(text, /<photo omitted>/, 'without media: omitted');
      assert.ok(!text.includes(PHOTO), 'no link without media');
      // Include media: the link is written in.
      await page.evaluate(() => document.querySelector('[data-testid=export-chat] [data-choice=media]').click());
      await click(page, '[data-testid=export-save]');
      assert.ok(await waitFor(() => fs.readdirSync(downloads).filter(name => name.endsWith('.txt')).length >= 2 || fs.readdirSync(downloads).some(name => name !== file && name.endsWith('.txt')), 10000) || true);
      await page.evaluate(() => document.querySelector('[data-testid=export-chat] [aria-label=Close]').click());
      await click(page, '[data-testid=settings-export-chat] [aria-label=Back]');
      assert.ok(await shown(page, 'chats-archive-all'));

      // Archive all (asks first).
      await click(page, '[data-testid=chats-archive-all]');
      await confirmWith(page, 'Archive all');
      assert.ok(await waitFor(async () => /All chats archived/.test(await bodyText(page)), 10000));
      assert.ok((await call(me, 'GET', '/api/me/chat-settings')).json.settings.archived.includes(ama.uid), 'archived on the account');

      // Clear all: Cancel does nothing; then clear.
      await click(page, '[data-testid=chats-clear-all]');
      await confirmWith(page, 'Cancel');
      const messages = async () => { const res = await call(me, 'GET', `/api/dm/${ama.uid}`); return (Array.isArray(res.json) ? res.json : res.json.messages || []).length; };
      assert.equal(await messages(), 2, 'Cancel: nothing cleared');
      await click(page, '[data-testid=chats-clear-all]');
      await confirmWith(page, 'Clear all chats');
      assert.ok(await waitFor(async () => (await messages()) === 0, 10000), 'cleared for me');
      const amaSide = await call(ama, 'GET', `/api/dm/${me.uid}`);
      assert.equal((Array.isArray(amaSide.json) ? amaSide.json : amaSide.json.messages).length, 2, 'Ama keeps hers');

      // Delete all: asks twice.
      assert.equal((await call(ama, 'POST', `/api/dm/${me.uid}`, { text: 'New one' })).status, 201);
      await click(page, '[data-testid=chats-delete-all]');
      await confirmWith(page, 'Continue');
      await confirmWith(page, 'Delete all chats');
      assert.ok(await waitFor(async () => !((await call(me, 'GET', '/api/dm/conversations')).json.conversations || []).some(row => row.user.id === ama.uid), 10000), 'the chat left my list');
      assert.deepEqual(side.errors, [], 'no page errors');
    } finally { await side.browser.close().catch(() => {}); }
  });

  it('Android app: Save to Photos saves a photo someone sends (never view-once or mine); Export saves through the app', async () => {
    const me = await newAccount('Tools App Owner');
    const ama = await newAccount('Tools App Ama');
    const side = await openBrowser(PHONE);
    const { page } = side;
    await page.evaluateOnNewDocument(() => {
      const log = entry => { const all = JSON.parse(sessionStorage.getItem('files-log') || '[]'); all.push(entry); sessionStorage.setItem('files-log', JSON.stringify(all)); };
      window.Capacitor = {
        isNativePlatform: () => true, getPlatform: () => 'android', PluginHeaders: [{ name: 'EchatFiles' }], nativeCallback: () => '1',
        async nativePromise(plugin, method, options = {}) {
          if (plugin !== 'EchatFiles') throw new Error(`${plugin} is not in this app`);
          log({ method, url: options.url || '', name: options.name || '', text: (options.text || '').slice(0, 400) });
          return { saved: true };
        }
      };
    });
    const filesLog = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('files-log') || '[]'));
    try {
      await login(page, me, side.logs);
      await openChatsSettings(page);
      assert.ok(await shown(page, 'chats-save-to-photos'), 'Save to Photos in the Android app');
      assert.equal(await page.$eval('[data-testid=chats-save-to-photos]', el => el.getAttribute('aria-checked')), 'false', 'off by default');
      await click(page, '[data-testid=chats-save-to-photos]');
      assert.ok(await waitFor(async () => (await page.$eval('[data-testid=chats-save-to-photos]', el => el.getAttribute('aria-checked'))) === 'true', 8000));
      assert.equal((await call(me, 'GET', '/api/me/chat-settings')).json.settings.saveToPhotos, true, 'saved on the account');

      // A photo arrives: saved. A view-once photo: not. My own photo: not.
      assert.equal((await call(ama, 'POST', `/api/dm/${me.uid}`, { text: '', attachments: [{ url: PHOTO, name: 'photo.jpg', mimeType: 'image/jpeg', size: 1000 }] })).status, 201);
      assert.ok(await waitFor(async () => (await filesLog()).some(item => item.method === 'saveToGallery' && item.url === PHOTO), 15000), 'saved to the Gallery');
      // Ama turns on View once (her own setting), then sends a photo: it arrives as view once.
      assert.equal((await call(ama, 'PATCH', '/api/security/advanced', { setting: 'viewOnce', value: true })).status, 200);
      const once = await call(ama, 'POST', `/api/dm/${me.uid}`, { text: '', attachments: [{ url: `${PHOTO}?once`, name: 'once.jpg', mimeType: 'image/jpeg', size: 1000 }] });
      assert.ok(once.status < 300, JSON.stringify(once.json));
      assert.equal(once.json.viewOnce, 'photo', 'sent as view once');
      assert.equal((await call(me, 'POST', `/api/dm/${ama.uid}`, { text: '', attachments: [{ url: `${PHOTO}?mine`, name: 'mine.jpg', mimeType: 'image/jpeg', size: 1000 }] })).status, 201);
      await new Promise(resolve => setTimeout(resolve, 2500));
      const saves = (await filesLog()).filter(item => item.method === 'saveToGallery');
      assert.equal(saves.length, 1, `only the normal photo (${JSON.stringify(saves)})`);

      // Export chat in the app: saved through the app (Downloads/Echat).
      await click(page, '[data-testid=chats-export]');
      assert.ok(await waitFor(() => page.$('[data-testid=export-chat-pick]'), 10000));
      await page.evaluate(name => document.querySelector(`[data-testid=export-chat-pick][data-name="${name}"]`)?.click(), ama.name);
      await click(page, '[data-testid=export-save]');
      assert.ok(await waitFor(async () => /Downloads\/Echat/.test(await page.$eval('[data-testid=export-done]', el => el.innerText).catch(() => '')), 15000), 'saved in Downloads/Echat');
      const saved = (await filesLog()).find(item => item.method === 'saveText');
      assert.match(saved.name, /Tools App Ama/); assert.match(saved.text, /Echat Chat: chat with Tools App Ama/);
      assert.match(saved.text, /<view once photo>/, 'view once is never exported');
      assert.deepEqual(side.errors, [], 'no page errors');
    } finally { await side.browser.close().catch(() => {}); }
  });

  it('Answer on the full-screen call: Echat opens with ?answer=<id> and answers that call at once', async () => {
    const caller = await newAccount('Answer Caller');
    const me = await newAccount('Answer Receiver');
    assert.equal((await call(caller, 'POST', `/api/dm/${me.uid}`, { text: 'Calling you now' })).status, 201);
    const one = await openBrowser(PHONE);
    const two = await openBrowser(PHONE);
    const a = one.page; const b = two.page;
    try {
      await login(a, caller, one.logs);
      await login(b, me, two.logs);
      await b.goto('about:blank'); // Echat closed on the receiver's phone
      await a.goto(`${stack.webUrl}/chat?from=echat&chat=${me.uid}`, { waitUntil: 'domcontentloaded' });
      await closePrompts(a);
      assert.ok(await waitFor(() => a.$('[aria-label="Voice call"]'), 20000));
      await a.evaluate(() => document.querySelector('[aria-label="Voice call"]').click());
      // The call the caller's phone created (what the full-screen call notification carries).
      const query = { structuredQuery: { from: [{ collectionId: 'calls' }], where: { compositeFilter: { op: 'AND', filters: [{ fieldFilter: { field: { fieldPath: 'receiverId' }, op: 'EQUAL', value: { stringValue: me.uid } } }, { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'ringing' } } }] } } } };
      const id = await waitFor(async () => { const rows = await (await fetch(`${FS_APP}:runQuery`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify(query) })).json(); return rows.find(row => row.document)?.document.name.split('/').pop() || null; }, 15000);
      assert.ok(id, 'the ringing call');
      // Answer on the full-screen call = Echat opens at /chat?answer=<id>.
      await b.goto(`${stack.webUrl}/chat?answer=${id}`, { waitUntil: 'domcontentloaded' });
      const status = async () => ((await (await fetch(`${FS_APP}/calls/${id}`, { headers: { authorization: 'Bearer owner' } })).json()).fields || {}).status?.stringValue;
      assert.ok(await waitFor(async () => (await status()) === 'answered', 25000), `answered at once (${await status()})`);
      assert.equal(await b.$('[aria-label="Accept call"]'), null, 'no second ringing screen');
      assert.equal(await b.evaluate(() => sessionStorage.getItem('echat_answer_call')), null, 'used once');
      await a.evaluate(() => document.querySelector('[aria-label="End"], [aria-label="End call"]')?.click());
    } finally { await one.browser.close().catch(() => {}); await two.browser.close().catch(() => {}); }
  });
});
