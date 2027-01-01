// Echat Chat > Settings > Privacy (Stage 2) in real Chrome on a phone:
// - The page: checkup, last seen, profile picture, About, Status, Groups, Calls, blocked, disappearing messages,
//   read receipts, app lock, advanced. No Links (Echat profiles have no links) and no Communities.
// - "My contacts except…" opens the contact picker; the choice is saved on the account, shown as "My contacts
//   except 1", kept after a reload, and the left-out contact really gets the grey icon.
// - Groups -> Nobody; Calls page with its own except list; Privacy checkup's three steps change the same settings.
// - Incoming calls: a call from a left-out contact never rings (turned away, the caller's call shows "privacy"),
//   a call from another contact rings.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, sleep, stack, waitFor } from '../harness/client.mjs';
import { FS_APP, LIVE_BROWSER_SKIP, PHONE, bodyText, closePrompts, login, openBrowser } from '../harness/liveBrowser.mjs';

const PHOTO = 'https://res.cloudinary.com/demo/image/upload/v1/echat/avatars/privacy-ui.jpg';
const click = (page, selector) => page.evaluate(sel => { const el = document.querySelector(sel); el?.click(); return Boolean(el); }, selector);
const shown = (page, testId, ms = 10000) => waitFor(async () => Boolean(await page.$(`[data-testid=${testId}]`)), ms);
const rowText = (page, testId) => page.$eval(`[data-testid=${testId}]`, el => el.innerText);
const choose = async (page, rowId, value) => {
  await click(page, `[data-testid=${rowId}] button`);
  assert.ok(await waitFor(() => page.$(`[data-testid=${rowId}] [data-choice=${value}]`), 5000), `${rowId} opens its choices`);
  await click(page, `[data-testid=${rowId}] [data-choice=${value}]`);
};
const pickPeople = async (page, names) => {
  assert.ok(await shown(page, 'status-contact-picker'), 'contact picker opens');
  assert.ok(await waitFor(() => page.$('[data-testid=picker-person]'), 10000), 'contacts listed');
  for (const name of names) await page.evaluate(n => document.querySelector(`[data-testid=picker-person][data-name="${n}"]`)?.click(), name);
  await click(page, '[data-testid=picker-save]');
  assert.ok(await waitFor(async () => !(await page.$('[data-testid=status-contact-picker]')), 10000), 'picker closes after saving');
};
const befriend = async (a, b) => {
  assert.ok((await call(a, 'POST', '/api/friends/request', { toUserId: b.uid })).status < 300);
  assert.ok((await call(b, 'POST', '/api/friends/accept', { fromUserId: a.uid })).status < 300);
};
const value = v => (typeof v === 'number' ? { integerValue: String(v) } : v && typeof v === 'object' ? { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, value(x)])) } } : { stringValue: String(v) });
const ringFrom = async (caller, receiver, id) => {
  const data = { callerId: caller.uid, callerName: caller.name, callerAvatar: '', receiverId: receiver.uid, receiverName: receiver.name, receiverAvatar: '', type: 'audio', callType: 'audio', status: 'ringing', offer: { type: 'offer', sdp: 'v=0' }, createdAt: Date.now(), duration: 0 };
  const res = await fetch(`${FS_APP}/calls/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, value(v)])) }) });
  assert.equal(res.status, 200, await res.text());
};
const callDoc = async id => (await (await fetch(`${FS_APP}/calls/${id}`, { headers: { authorization: 'Bearer owner' } })).json()).fields || {};

describe('Echat Chat Privacy settings (real browser)', { skip: LIVE_BROWSER_SKIP }, () => {
  it('except lists, Groups, Calls, checkup, and calls from a left-out contact never ring', async () => {
    const stamp = Date.now().toString(36);
    const owner = await newAccount(`Privacy Owner ${stamp}`);
    const left = await newAccount(`Left Out ${stamp}`);
    const kept = await newAccount(`Kept Contact ${stamp}`);
    await befriend(owner, left); await befriend(owner, kept);
    assert.equal((await call(owner, 'PUT', `/api/users/${owner.uid}`, { name: owner.name, avatar: PHOTO })).status, 200);
    const side = await openBrowser(PHONE);
    const { page } = side;
    try {
      await login(page, owner, side.logs);
      await page.goto(`${stack.webUrl}/chat?from=echat`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => page.$('[data-testid=chat-tab-settings]'), 20000));
      await closePrompts(page);
      await click(page, '[data-testid=chat-tab-settings]');
      await shown(page, 'settings-sections');
      await click(page, '[data-testid=settings-open-privacy]');
      assert.ok(await shown(page, 'privacy-photo'), 'Privacy loaded');
      const text = await rowText(page, 'settings-privacy');
      for (const word of ['Privacy checkup', 'Last seen and online', 'Profile picture', 'About', 'Status', 'Groups', 'Calls', 'Blocked contacts', 'Disappearing messages', 'Read receipts', 'App lock', 'Advanced']) assert.match(text, new RegExp(word), word);
      assert.doesNotMatch(text, /\bLinks\b|communit/i, 'no Links, no Communities');

      // Profile picture: My contacts except… -> picker -> the left-out contact.
      await choose(page, 'privacy-photo', 'friends_except');
      await pickPeople(page, [left.name]);
      assert.ok(await waitFor(async () => /My contacts except 1/.test(await rowText(page, 'privacy-photo')), 8000), 'shown as My contacts except 1');
      assert.equal((await call(left, 'GET', `/api/users/${owner.uid}`)).json.user.avatar, '', 'the left-out contact really gets the grey icon');
      assert.equal((await call(kept, 'GET', `/api/users/${owner.uid}`)).json.user.avatar, PHOTO, 'another contact sees it');

      // Groups -> Nobody.
      await choose(page, 'privacy-groups', 'only_me');
      assert.ok(await waitFor(async () => /Nobody/.test(await rowText(page, 'privacy-groups')), 8000), 'Groups: Nobody');

      // Calls page: My contacts except the left-out contact.
      await click(page, '[data-testid=privacy-open-calls]');
      assert.ok(await shown(page, 'privacy-calls'), 'Calls privacy page');
      await choose(page, 'privacy-calls', 'friends_except');
      await pickPeople(page, [left.name]);
      assert.ok(await waitFor(async () => /My contacts except 1/.test(await rowText(page, 'privacy-calls')), 8000), 'calls: except 1');
      await click(page, '[data-testid=settings-privacy-calls] [aria-label=Back]');
      assert.ok(await shown(page, 'privacy-open-calls'), 'back on Privacy');
      assert.ok(await waitFor(async () => /My contacts except 1/.test(await rowText(page, 'privacy-open-calls')), 8000), 'Privacy shows the calls choice');

      // Kept after a reload (saved on the account).
      await page.reload({ waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => page.$('[data-testid=chat-tab-settings]'), 20000));
      await click(page, '[data-testid=chat-tab-settings]');
      await shown(page, 'settings-sections');
      await click(page, '[data-testid=settings-open-privacy]');
      assert.ok(await shown(page, 'privacy-photo'));
      assert.ok(await waitFor(async () => /My contacts except 1/.test(await rowText(page, 'privacy-photo')) && /Nobody/.test(await rowText(page, 'privacy-groups')), 10000), 'kept after a reload');

      // Privacy checkup: three steps with the same real settings.
      await click(page, '[data-testid=privacy-open-checkup]');
      assert.ok(await shown(page, 'checkup-contact'), 'checkup loaded');
      for (const [id, title] of [['checkup-contact', 'Choose who can contact you'], ['checkup-info', 'Control your personal information'], ['checkup-chats', 'Add more privacy to your chats']]) assert.match(await rowText(page, id), new RegExp(title));
      assert.match(await rowText(page, 'checkup-photo'), /My contacts except 1/, 'checkup shows the saved choice');
      await click(page, '[data-testid=checkup-readReceipts]');
      assert.ok(await waitFor(async () => (await page.$eval('[data-testid=checkup-readReceipts]', el => el.getAttribute('aria-checked'))) === 'false', 8000), 'read receipts off from the checkup');
      assert.equal((await call(owner, 'GET', '/api/security')).json.privacy.readReceipts, 'off', 'saved on the account');
      await click(page, '[data-testid=checkup-readReceipts]');
      await waitFor(async () => (await page.$eval('[data-testid=checkup-readReceipts]', el => el.getAttribute('aria-checked'))) === 'true', 8000);
      await click(page, '[data-testid=settings-privacy-checkup] [aria-label=Back]');
      assert.ok(await shown(page, 'privacy-open-advanced'), 'back on Privacy');

      // Advanced: who can message me.
      await click(page, '[data-testid=privacy-open-advanced]');
      assert.ok(await shown(page, 'privacy-messages'), 'who can message me');
      await click(page, '[data-testid=settings-privacy-advanced] [aria-label=Back]');
      assert.ok(await shown(page, 'settings-privacy'));
      await click(page, '[data-testid=settings-privacy] [aria-label=Back]');

      // Incoming calls: the left-out contact's call never rings and is turned away; the other contact's rings.
      const blockedId = `privacy_ui_${stamp}_left`;
      await ringFrom(left, owner, blockedId);
      assert.ok(await waitFor(async () => (await callDoc(blockedId)).reason?.stringValue === 'privacy', 15000), 'the call is turned away (privacy)');
      assert.equal((await callDoc(blockedId)).status?.stringValue, 'declined');
      assert.equal(await page.$('[data-testid=incoming-call]'), null, 'it never rang');
      const okId = `privacy_ui_${stamp}_kept`;
      await ringFrom(kept, owner, okId);
      assert.ok(await shown(page, 'incoming-call', 15000), 'the other contact rings');
      assert.match(await bodyText(page), new RegExp(kept.name));
      await fetch(`${FS_APP}/calls/${okId}?updateMask.fieldPaths=status&updateMask.fieldPaths=reason&updateMask.fieldPaths=endedAt`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: { status: { stringValue: 'missed' }, reason: { stringValue: 'cancelled' }, endedAt: { integerValue: String(Date.now()) } } }) });
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=incoming-call]')), 10000), 'ringing stops when the caller hangs up');
      await sleep(300);
      assert.deepEqual(side.errors, [], 'no page errors');
    } finally { await side.browser.close().catch(() => {}); }
  });
  it('Silence unknown callers: switch and help article; an unknown caller does not ring but shows as Silenced in Calls; contacts ring', async () => {
    const stamp = Date.now().toString(36);
    const owner = await newAccount(`Silence Owner ${stamp}`);
    const contact = await newAccount(`Silence Contact ${stamp}`);
    const unknown = await newAccount(`Silence Stranger ${stamp}`);
    await befriend(owner, contact);
    const side = await openBrowser(PHONE);
    const { page } = side;
    try {
      await login(page, owner, side.logs);
      await page.goto(`${stack.webUrl}/chat?from=echat`, { waitUntil: 'domcontentloaded' });
      assert.ok(await waitFor(() => page.$('[data-testid=chat-tab-settings]'), 20000));
      await closePrompts(page);
      await click(page, '[data-testid=chat-tab-settings]');
      await shown(page, 'settings-sections');
      await click(page, '[data-testid=settings-open-privacy]');
      assert.ok(await shown(page, 'privacy-open-calls'));
      await click(page, '[data-testid=privacy-open-calls]');
      assert.ok(await shown(page, 'privacy-silence-unknown'), 'Calls page with the switch');
      assert.equal(await page.$eval('[data-testid=privacy-silence-unknown]', el => el.getAttribute('aria-checked')), 'false', 'off by default');
      await click(page, '[data-testid=privacy-silence-unknown]');
      assert.ok(await waitFor(async () => (await page.$eval('[data-testid=privacy-silence-unknown]', el => el.getAttribute('aria-checked'))) === 'true', 8000), 'turned on');
      assert.equal((await call(owner, 'GET', '/api/security')).json.privacy.silenceUnknown, 'on', 'saved on the account');
      await click(page, '[data-testid=privacy-silence-help]');
      assert.ok(await shown(page, 'help-article'), 'help article opens');
      const article = await page.$eval('[data-testid=help-article]', el => el.innerText);
      for (const part of ['What it does', 'Turn it on or off', 'When an unknown person calls', 'Where to find silenced calls']) assert.match(article, new RegExp(part), part);
      await click(page, '[data-testid=help-article] [aria-label=Back]');
      assert.ok(await shown(page, 'privacy-silence-unknown'), 'back on Calls');
      await click(page, '[data-testid=settings-privacy-calls] [aria-label=Back]');
      assert.ok(await shown(page, 'settings-privacy'));
      await click(page, '[data-testid=settings-privacy] [aria-label=Back]');

      // An unknown caller: no ringing, no call screen, a short note; the call keeps ringing for the caller.
      const silencedId = `silence_ui_${stamp}_1`;
      await ringFrom(unknown, owner, silencedId);
      assert.ok(await waitFor(async () => /Silenced a call from/.test(await bodyText(page)), 15000), 'a short note instead of ringing');
      assert.equal(await page.$('[data-testid=incoming-call]'), null, 'no call screen');
      assert.ok(await waitFor(async () => Boolean((await callDoc(silencedId)).ringingAt), 8000), 'the caller sees it ringing');
      assert.equal((await callDoc(silencedId)).status?.stringValue, 'ringing', 'not declined: the caller is not told');
      // Nobody answers: it is in Calls as a silenced call (and under Missed).
      await fetch(`${FS_APP}/calls/${silencedId}?updateMask.fieldPaths=status&updateMask.fieldPaths=reason&updateMask.fieldPaths=endedAt`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: { status: { stringValue: 'missed' }, reason: { stringValue: 'no_answer' }, endedAt: { integerValue: String(Date.now()) } } }) });
      await call(unknown, 'POST', '/api/calls/sync', { ids: [silencedId] });
      await click(page, '[data-testid=chat-tab-calls]');
      assert.ok(await waitFor(async () => (await page.$$eval('[data-testid=call-row]', rows => rows.map(row => row.innerText).join('|'))).includes('Silenced voice call'), 15000), `Calls says Silenced voice call\n${await page.$$eval('[data-testid=call-row]', rows => rows.map(row => row.innerText).join(' | ')).catch(() => '')}\n${JSON.stringify((await call(owner, 'GET', '/api/calls')).json.calls?.map(item => [item.id, item.status, item.note]))}`);
      await click(page, '[data-testid=calls-filter-missed]');
      assert.ok(await waitFor(async () => (await page.$$eval('[data-testid=call-row]', rows => rows.map(row => row.innerText).join('|'))).includes('Silenced voice call'), 5000), 'also under Missed');
      await click(page, '[data-testid=calls-filter-all]');

      // A contact still rings.
      const contactId = `silence_ui_${stamp}_2`;
      await ringFrom(contact, owner, contactId);
      assert.ok(await shown(page, 'incoming-call', 15000), 'a contact rings as usual');
      await fetch(`${FS_APP}/calls/${contactId}?updateMask.fieldPaths=status&updateMask.fieldPaths=reason&updateMask.fieldPaths=endedAt`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: { status: { stringValue: 'missed' }, reason: { stringValue: 'cancelled' }, endedAt: { integerValue: String(Date.now()) } } }) });
      assert.ok(await waitFor(async () => !(await page.$('[data-testid=incoming-call]')), 10000));

      // Off again: the unknown person rings.
      assert.equal((await call(owner, 'PATCH', '/api/security/privacy', { setting: 'silenceUnknown', value: 'off' })).status, 200);
      const againId = `silence_ui_${stamp}_3`;
      await ringFrom(unknown, owner, againId);
      assert.ok(await shown(page, 'incoming-call', 15000), 'off: the unknown person rings');
      await fetch(`${FS_APP}/calls/${againId}?updateMask.fieldPaths=status&updateMask.fieldPaths=reason&updateMask.fieldPaths=endedAt`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ fields: { status: { stringValue: 'missed' }, reason: { stringValue: 'cancelled' }, endedAt: { integerValue: String(Date.now()) } } }) });
      assert.deepEqual(side.errors, [], 'no page errors');
    } finally { await side.browser.close().catch(() => {}); }
  });
});
