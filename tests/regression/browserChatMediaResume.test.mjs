// Echat Chat: documents / photos on their way survive closing the app (real browser).
// - an upload cut off half way: the app is closed, opened again: only the file not uploaded yet is uploaded,
//   and the message arrives once with both files,
// - sent with no internet: "Waiting for connection", the app is closed, opened again online: arrives once,
// - logout removes what was kept on the phone.
// Nothing leaves this computer: the media store is answered inside the test, other outside addresses are blocked.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { RUN } from '../harness/stack.mjs';
import { call, newAccount, resign, sleep, stack, waitFor } from '../harness/client.mjs';

const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(file => fs.existsSync(file));
const SHOTS = path.join(RUN, 'screens');
const FILES = path.join(RUN, 'resume-files');
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(FILES, { recursive: true });
for (const name of ['first.pdf', 'second.pdf', 'offline.pdf']) fs.writeFileSync(path.join(FILES, name), Buffer.from(`%PDF-1.4\n% ${name}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`));
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
/** `limit`: uploads after this many are cut off (null: none are). */
const cdn = { uploads: 0, failing: false, limit: null };
const pageErrors = [];

async function openPage(browser) {
  const page = await browser.newPage();
  await page.setViewport(PHONE);
  page.on('pageerror', error => { if (!/fetchDynamicConfig|installations/i.test(error.stack || error.message)) pageErrors.push(error.message); });
  await page.exposeFunction('__resign', token => (token ? resign(token) : token));
  await page.evaluateOnNewDocument(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string' && data.includes('"type":"auth"')) { const message = JSON.parse(data); window.__resign(message.idToken).then(token => { message.idToken = token; send.call(this, JSON.stringify(message)); }); return; }
      return send.call(this, data);
    };
    localStorage.setItem('echat_permissions_intro', 'done');
    localStorage.setItem('echat_push_prompt_snooze', String(Date.now() + 86400000));
    localStorage.setItem('echat_install_dismissed_at', String(Date.now()));
    sessionStorage.setItem('echat_messenger_prompt_dismissed', '1');
  });
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = request.url();
    const cors = { 'access-control-allow-origin': '*' };
    if (url.startsWith('https://api.cloudinary.com/')) {
      if (request.method() === 'OPTIONS') return request.respond({ status: 204, headers: { ...cors, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' } });
      if (cdn.failing || (cdn.limit !== null && cdn.uploads >= cdn.limit)) return request.abort('internetdisconnected');
      cdn.uploads += 1;
      return request.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ secure_url: `https://res.cloudinary.com/gcsxnba1/raw/upload/v1/echat/test/doc-${cdn.uploads}.pdf`, resource_type: 'raw' }) });
    }
    if (/^https?:/.test(url) && !/localhost|127\.0\.0\.1/.test(url)) return request.abort();
    const headers = { ...request.headers() };
    if (headers['x-firebase-id-token']) headers['x-firebase-id-token'] = resign(headers['x-firebase-id-token']);
    request.continue({ headers });
  });
  return { page };
}
const bodyText = page => page.evaluate(() => document.body.innerText);
const closePrompts = page => page.evaluate(() => [...document.querySelectorAll('button')].filter(b => /stay here|not now|remind me later/i.test(b.textContent || '') || /dismiss|close install/i.test(b.getAttribute('aria-label') || '')).forEach(b => b.click()));
const kept = page => page.evaluate(() => new Promise(resolve => { const r = indexedDB.open('echat-chat-media-jobs'); r.onupgradeneeded = () => r.result.createObjectStore('jobs', { keyPath: 'id' }); r.onsuccess = () => { const q = r.result.transaction('jobs').objectStore('jobs').getAll(); q.onsuccess = () => { resolve(q.result.map(job => ({ uid: job.uid, urls: job.items.map(item => Boolean(item.url)), names: job.items.map(item => item.file?.name) }))); r.result.close(); }; }; r.onerror = () => resolve([]); }));
const docsOf = async (viewer, partner) => { const data = (await call(viewer, 'GET', `/api/dm/${partner.uid}`)).json; return (Array.isArray(data) ? data : data.messages).filter(m => m.attachments?.length); };
async function sendDocs(page, names) {
  const input = await page.waitForSelector('[data-testid=document-input]', { timeout: 15000 });
  await input.uploadFile(...names.map(name => path.join(FILES, name)));
  await page.waitForSelector('button[aria-label="Send message"]', { timeout: 5000 });
  await page.evaluate(() => document.querySelector('button[aria-label="Send message"]').click());
}
async function reopen(browser, partner, marker) {
  const opened = await openPage(browser);
  await opened.page.goto(`${stack.webUrl}/chat?chat=${partner.uid}`, { waitUntil: 'domcontentloaded' });
  assert.ok(await waitFor(async () => (await bodyText(opened.page)).includes(marker), 20000), 'the chat opens again (still signed in)');
  await closePrompts(opened.page);
  return opened;
}

describe('Echat Chat sends survive closing the app (real browser)', { skip: (!CHROME && 'Chrome not found (set CHROME_PATH)') || (!stack.webUrl && 'needs --web') }, () => {
  it('cut-off upload and offline send: carried on after a restart, each file uploaded once, each message once; logout clears', async () => {
    const ama = await newAccount('Ama Resume');
    const kofi = await newAccount('Kofi Resume');
    const marker = `Resume test ${Date.now().toString(36)}`;
    await call(kofi, 'POST', `/api/dm/${ama.uid}`, { text: marker });
    const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
    try {
      let { page } = await openPage(browser);
      await page.goto(`${stack.webUrl}/chat?from=echat&chat=${kofi.uid}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      await page.type('#echat-login-email', ama.email);
      await page.type('#echat-current-password', ama.password);
      await page.evaluate(() => document.querySelector('#echat-current-password').closest('form').requestSubmit());
      assert.ok(await waitFor(async () => (await bodyText(page)).includes(marker), 20000), 'Ama sees the chat');
      await closePrompts(page);

      // 1) Two documents; the second upload is cut off. The first file's link is kept on the phone.
      const before = cdn.uploads;
      cdn.limit = before + 1;
      await sendDocs(page, ['first.pdf', 'second.pdf']);
      assert.ok(await waitFor(() => page.$('[data-testid=upload-job][data-status=waiting]'), 15000), 'waits quietly (no "failed")');
      assert.ok(await waitFor(async () => { const jobs = await kept(page); return jobs.length === 1 && jobs[0].urls[0] && !jobs[0].urls[1]; }, 8000), 'kept on the phone with the first file uploaded');
      assert.equal(cdn.uploads - before, 1, 'one file uploaded so far');
      await page.screenshot({ path: path.join(SHOTS, 'media-waiting-before-restart.png') });
      await page.close();
      cdn.limit = null;
      ({ page } = await reopen(browser, kofi, marker));
      assert.ok(await waitFor(async () => (await docsOf(kofi, ama)).length === 1, 30000), 'the message arrives after the restart');
      await sleep(1500);
      const docs = await docsOf(kofi, ama);
      assert.equal(docs.length, 1, 'exactly once');
      assert.deepEqual(docs[0].attachments.map(a => a.name), ['first.pdf', 'second.pdf'], 'with both files');
      assert.equal(cdn.uploads - before, 2, 'the first file was not uploaded again');
      assert.ok(await waitFor(async () => (await kept(page)).length === 0, 8000), 'nothing left on the phone');

      // 2) Offline: waits ("Waiting for connection"), the app is closed, opened again online: arrives once.
      await page.setOfflineMode(true);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await sendDocs(page, ['offline.pdf']);
      assert.ok(await waitFor(async () => /waiting for connection/i.test(await page.$eval('[data-testid=upload-job]', el => el.innerText).catch(() => '')), 8000), 'shows "Waiting for connection"');
      await page.screenshot({ path: path.join(SHOTS, 'media-waiting-offline.png') });
      assert.equal((await kept(page)).length, 1, 'kept on the phone');
      await page.close();
      ({ page } = await reopen(browser, kofi, marker));
      assert.ok(await waitFor(async () => (await docsOf(kofi, ama)).length === 2, 30000), 'the offline document arrives after the restart');
      await sleep(1500);
      assert.equal((await docsOf(kofi, ama)).filter(m => m.attachments[0].name === 'offline.pdf').length, 1, 'exactly once');

      // 3) Logout removes what is kept: an unsent document from this account is not left on a shared phone.
      cdn.failing = true;
      await sendDocs(page, ['offline.pdf']);
      assert.ok(await waitFor(async () => (await kept(page)).length === 1, 8000), 'kept while waiting');
      await page.goto(`${stack.webUrl}/chat`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid=chat-tab-settings]', { timeout: 20000 });
      await page.evaluate(() => document.querySelector('[data-testid=chat-tab-settings]').click());
      await page.waitForSelector('[data-testid=settings-logout]', { timeout: 10000 });
      await page.evaluate(() => document.querySelector('[data-testid=settings-logout]').click());
      await page.waitForSelector('#echat-login-email', { timeout: 20000 });
      assert.ok(await waitFor(async () => (await kept(page)).length === 0, 8000), 'logout removed the kept document');
      assert.deepEqual(pageErrors, [], 'no app errors');
      cdn.failing = false;
    } finally {
      await browser.close();
    }
  });
});
