// Echat Chat > Settings home (Stage 1 of the settings + privacy spec), in real Chrome on a phone:
// - Search finds sections and the settings inside them, and opens the right page; no match says so.
// - Sections: Account, Privacy, Security, Chats, Appearance, Notifications, Storage and data, Translation, Quick
//   replies, Help and feedback, About Echat. No Communities anywhere (Echat has Channels).
// - Appearance: theme, font size, wallpaper; the theme is saved on the account (kept after a reload).
//   Chats links to Appearance and keeps Enter is send.
// - Help and feedback: Help Center articles, search, an article opens and Back closes it; feedback reaches the team.
// - About Echat: logo, version, Help Center, feedback, Terms, Privacy Policy and the open-source licences made
//   from the real build (react, firebase…, each with its licence).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { newAccount, stack, waitFor } from '../harness/client.mjs';
import { LIVE_BROWSER_SKIP, PHONE, bodyText, closePrompts, login, openBrowser } from '../harness/liveBrowser.mjs';

const click = (page, selector) => page.evaluate(sel => { const el = document.querySelector(sel); el?.click(); return Boolean(el); }, selector);
const type = (page, selector, text) => page.$eval(selector, (el, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); }, text);
const typeArea = (page, selector, text) => page.$eval(selector, (el, value) => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); }, text);
const shown = (page, testId) => waitFor(async () => Boolean(await page.$(`[data-testid=${testId}]`)), 10000);
const back = async (page, testId) => {
  await click(page, `[data-testid=${testId}] [aria-label=Back]`);
  assert.ok(await waitFor(async () => !(await page.$(`[data-testid=${testId}]`)), 5000), `${testId} closes`);
};

async function openSettings(page) {
  await page.goto(`${stack.webUrl}/chat?from=echat`, { waitUntil: 'domcontentloaded' });
  assert.ok(await waitFor(() => page.$('[data-testid=chat-tab-settings]'), 20000), 'Echat Chat open');
  await closePrompts(page);
  await click(page, '[data-testid=chat-tab-settings]');
  assert.ok(await shown(page, 'settings-sections'), 'Settings open');
}

describe('Echat Chat Settings home: search, Appearance, Help Center, About Echat', { skip: LIVE_BROWSER_SKIP }, () => {
  it('search, sections, Appearance saved, Help Center articles, feedback, About and licences; no Communities', async () => {
    const me = await newAccount('Settings Home');
    const side = await openBrowser(PHONE);
    const { page } = side;
    try {
      await login(page, me, side.logs);
      await openSettings(page);

      // Sections, in order, and no Communities.
      const titles = await page.$$eval('[data-testid=settings-sections] > button', items => items.map(item => item.querySelector('span span')?.textContent || ''));
      assert.deepEqual(titles, ['Account', 'Privacy', 'Security', 'Chats', 'Appearance', 'Notifications', 'Storage and data', 'Translation', 'Quick replies', 'Help and feedback', 'About Echat']);
      assert.doesNotMatch(await bodyText(page), /communit/i, 'no Communities');

      // Search: "blue ticks" finds Read receipts, which opens Privacy.
      await type(page, '[data-testid=settings-search]', 'blue ticks');
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=settings-search-result]')).length === 1, 5000), 'one result');
      assert.match(await page.$eval('[data-testid=settings-search-result]', el => el.innerText), /Read receipts[\s\S]*Settings › Privacy/);
      await click(page, '[data-testid=settings-search-result]');
      assert.ok(await shown(page, 'settings-privacy'), 'the result opens Privacy');
      await back(page, 'settings-privacy');
      assert.equal(await page.$eval('[data-testid=settings-search]', el => el.value), '', 'search cleared after opening a result');
      await type(page, '[data-testid=settings-search]', 'zzqq nothing');
      assert.ok(await waitFor(async () => /No settings match/.test(await bodyText(page)), 5000), 'no match says so');
      await click(page, '[aria-label="Clear search"]');
      assert.ok(await waitFor(async () => Boolean(await page.$('[data-testid=settings-open-about]')), 5000), 'sections back');

      // Chats: Enter is send stays, display settings are in Appearance.
      await click(page, '[data-testid=settings-chats]');
      assert.ok(await shown(page, 'settings-chats-page'));
      const chatsText = await page.$eval('[data-testid=settings-chats-page]', el => el.innerText);
      assert.match(chatsText, /Enter is send/); assert.match(chatsText, /Chat backup and restore/);
      assert.doesNotMatch(chatsText, /Font size/, 'font size moved to Appearance');
      await click(page, '[data-testid=chats-open-appearance]');
      assert.ok(await shown(page, 'settings-appearance'), 'Chats links to Appearance');

      // Appearance: theme Dark, saved on the account (kept after a reload), font size and wallpaper there too.
      const appearance = await page.$eval('[data-testid=settings-appearance]', el => el.innerText);
      for (const word of ['Theme', 'Font size', 'Chat wallpaper']) assert.match(appearance, new RegExp(word));
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=settings-appearance] [role=radio]')].find(el => el.innerText.trim() === 'Dark').click());
      assert.ok(await waitFor(() => page.evaluate(() => document.documentElement.classList.contains('dark')), 8000), 'dark theme on');
      await page.evaluate(() => localStorage.removeItem('echat_color_theme'));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid=chat-tab-settings]', { timeout: 20000 });
      assert.ok(await waitFor(() => page.evaluate(() => document.documentElement.classList.contains('dark')), 15000), 'dark theme kept from the account after a reload');
      await click(page, '[data-testid=chat-tab-settings]');
      await shown(page, 'settings-sections');
      await click(page, '[data-testid=settings-open-appearance]');
      assert.ok(await shown(page, 'settings-appearance'));
      await page.evaluate(() => [...document.querySelectorAll('[data-testid=settings-appearance] [role=radio]')].find(el => el.innerText.trim() === 'Light').click());
      assert.ok(await waitFor(() => page.evaluate(() => !document.documentElement.classList.contains('dark')), 8000), 'back to light');
      await back(page, 'settings-appearance');

      // Help and feedback: articles, search, open one, Back; feedback reaches the team.
      await click(page, '[data-testid=settings-open-help]');
      assert.ok(await shown(page, 'settings-help'));
      assert.ok((await page.$$('[data-testid=help-article-link]')).length >= 7, 'Help Center articles');
      await type(page, '[data-testid=help-search]', 'restore');
      assert.ok(await waitFor(async () => (await page.$$eval('[data-testid=help-article-link]', items => items.map(item => item.dataset.article))).join() === 'backup', 5000), 'search finds the backup article');
      await click(page, '[data-testid=help-article-link]');
      assert.ok(await shown(page, 'help-article'), 'article opens');
      assert.match(await page.$eval('[data-testid=help-article]', el => el.innerText), /Back up and restore your chats[\s\S]*Back up to a file/);
      await page.goBack();
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=help-article]')) && Boolean(await page.$('[data-testid=settings-help]')), 5000), 'phone Back closes the article, Help stays');
      await typeArea(page, '[data-testid=problem-details]', 'Stage 1 test: the new settings look good.');
      await click(page, '[data-testid=problem-send]');
      assert.ok(await waitFor(async () => /got your report/i.test(await bodyText(page)), 10000), 'feedback sent');
      await back(page, 'settings-help');

      // About Echat: logo, version, links, licences from the build.
      await click(page, '[data-testid=settings-open-about]');
      assert.ok(await shown(page, 'settings-about'));
      assert.match(await page.$eval('[data-testid=about-version]', el => el.innerText), /^Version \d+\.\d+\.\d+/);
      assert.ok(await page.$eval('[data-testid=settings-about] img[alt="Echat Chat"]', img => img.complete && img.naturalWidth > 0), 'official logo shown');
      for (const id of ['about-help', 'about-feedback', 'about-terms', 'about-privacy', 'about-licences']) assert.ok(await page.$(`[data-testid=${id}]`), id);
      await click(page, '[data-testid=about-licences]');
      assert.ok(await shown(page, 'settings-licences'));
      assert.ok(await waitFor(async () => (await page.$$('[data-testid=licence-item]')).length >= 10, 10000), 'licences listed');
      const licences = await page.$$eval('[data-testid=licence-item]', items => items.map(item => item.innerText));
      assert.ok(licences.some(text => /^react\n[\d.]+ · MIT/.test(text)), `react with its licence\n${licences.slice(0, 5).join(' | ')}`);
      assert.ok(licences.some(text => /firebase/.test(text)), 'firebase packages');
      await back(page, 'settings-licences');
      assert.ok(await shown(page, 'settings-about'), 'Back from licences returns to About');
      await click(page, '[data-testid=about-feedback]');
      assert.ok(await shown(page, 'settings-feedback'), 'Send feedback page');
      await back(page, 'settings-feedback');
      await back(page, 'settings-about');
      assert.deepEqual(side.errors, [], 'no page errors');
    } finally { await side.browser.close().catch(() => {}); }
  });
});
