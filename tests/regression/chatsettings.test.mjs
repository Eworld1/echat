// Echat Chat Settings (Stage 6): profile photo / About / Status privacy enforced by the server,
// notification and auto-download settings saved on the account.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, openSocket, waitFor } from '../harness/client.mjs';

const PHOTO = 'https://res.cloudinary.com/demo/image/upload/v1/echat/avatars/privacy-test.jpg';
const befriend = async (a, b) => {
  assert.equal((await call(a, 'POST', '/api/friends/request', { toUserId: b.uid })).status < 300, true);
  assert.equal((await call(b, 'POST', '/api/friends/accept', { fromUserId: a.uid })).status < 300, true);
};
const setPrivacy = async (person, setting, value) => {
  const res = await call(person, 'PATCH', '/api/security/privacy', { setting, value });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return res.json.privacy;
};
const profileAs = async (viewer, person) => (await call(viewer, 'GET', `/api/users/${person.uid}`)).json.user;

describe('Echat Chat settings', () => {
  it('Profile photo and About: Everyone / My friends / Nobody, checked by the server for every viewer', async () => {
    const owner = await newAccount('Photo Owner');
    const friend = await newAccount('Photo Friend');
    const stranger = await newAccount('Photo Stranger');
    await befriend(owner, friend);
    const saved = await call(owner, 'PUT', `/api/users/${owner.uid}`, { name: 'Photo Owner', avatar: PHOTO, bio: 'Hello from Freetown' });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));

    assert.equal((await profileAs(stranger, owner)).avatar, PHOTO, 'default: everyone sees the photo');
    assert.equal((await profileAs(stranger, owner)).bio, 'Hello from Freetown');

    const view = await setPrivacy(owner, 'photo', 'friends');
    assert.equal(view.photo, 'friends');
    assert.equal((await call(owner, 'GET', '/api/security')).json.privacy.photo, 'friends', 'read back after saving');
    assert.equal((await setPrivacy(owner, 'about', 'only_me')).about, 'only_me');
    assert.equal((await profileAs(friend, owner)).avatar, PHOTO, 'a friend still sees it');
    assert.equal((await profileAs(stranger, owner)).avatar, '', 'a stranger gets the grey icon');
    assert.equal((await call(null, 'GET', `/api/users/${owner.uid}`)).json.user?.avatar || '', '', 'logged out: no photo');
    assert.equal((await profileAs(owner, owner)).avatar, PHOTO, 'the owner always sees their own');
    assert.equal((await profileAs(friend, owner)).bio, '', 'About = Nobody: hidden even from friends');
    assert.equal((await profileAs(owner, owner)).bio, 'Hello from Freetown');

    // Lists and lookups follow the same rule.
    const people = (await call(stranger, 'GET', '/api/users')).json;
    const listed = (Array.isArray(people) ? people : people.users || []).find(person => person.id === owner.uid);
    if (listed) assert.equal(listed.avatar, '', 'people list hides it from strangers');
    const cards = (await call(stranger, 'GET', `/api/users-public?ids=${owner.uid}`)).json;
    assert.equal(cards[0].avatar, '', 'post cards (live author info) hide it from strangers');
    assert.equal((await call(friend, 'GET', `/api/users-public?ids=${owner.uid}`)).json[0].avatar, PHOTO);

    // A chat message from the owner: the stranger's chat list shows no photo.
    assert.equal((await call(owner, 'POST', `/api/dm/${stranger.uid}`, { text: 'Hi there' })).status, 201);
    const row = (await call(stranger, 'GET', '/api/dm/conversations')).json.conversations.find(item => item.user.id === owner.uid);
    assert.ok(row, 'the chat is listed');
    assert.equal(row.user.avatar, '', 'chat list: no photo for a stranger');

    // Live connection: a profile change broadcast carries the photo only to people allowed to see it.
    const strangerSocket = await openSocket(stranger);
    const friendSocket = await openSocket(friend);
    try {
      await call(owner, 'PUT', `/api/users/${owner.uid}`, { name: 'Photo Owner Two', avatar: PHOTO });
      const toStranger = await waitFor(() => strangerSocket.received.find(m => m.type === 'user_updated' && m.user?.id === owner.uid && m.user.name === 'Photo Owner Two'));
      assert.equal(toStranger.user.avatar, '', 'stranger: no photo over the live connection');
      const toFriend = await waitFor(() => friendSocket.received.find(m => m.type === 'user_updated' && m.user?.id === owner.uid && m.user.name === 'Photo Owner Two'));
      assert.equal(toFriend.user.avatar, PHOTO, 'friend: the photo');
    } finally { strangerSocket.close(); friendSocket.close(); }

    // Back to Everyone.
    await setPrivacy(owner, 'photo', 'public');
    assert.equal((await profileAs(stranger, owner)).avatar, PHOTO);
    assert.equal((await call(owner, 'PATCH', '/api/security/privacy', { setting: 'photo', value: 'boss' })).status, 400, 'unknown values are refused');
  });

  it('Status: friends only by default, Only Me hides new and old statuses from friends', async () => {
    const owner = await newAccount('Status Owner');
    const friend = await newAccount('Status Friend');
    const stranger = await newAccount('Status Stranger');
    await befriend(owner, friend);
    const made = await call(owner, 'POST', '/api/stories', { type: 'text', text: 'Status privacy test', backgroundGradient: 'plain' });
    assert.ok(made.status < 300, JSON.stringify(made.json));
    const sees = async person => ((await call(person, 'GET', '/api/stories')).json || []).some(story => story.id === made.json.id);
    assert.equal(await sees(owner), true);
    assert.equal(await sees(friend), true, 'friends see it');
    assert.equal(await sees(stranger), false, 'strangers do not');
    assert.equal((await call(owner, 'PATCH', '/api/security/privacy', { setting: 'status', value: 'public' })).status, 400, 'no "everyone" for Status');
    assert.equal((await setPrivacy(owner, 'status', 'only_me')).status, 'only_me');
    assert.equal(await sees(friend), false, 'Only Me: friends no longer see it');
    assert.equal(await sees(owner), true, 'the owner still does');
  });

  it('notification tones, vibration, pop-up and automatic downloads are saved on the account', async () => {
    const person = await newAccount('Settings Saver');
    const before = await call(person, 'GET', '/api/me/chat-settings');
    assert.equal(before.status, 200);
    let res = await call(person, 'PATCH', '/api/me/chat-settings', { notify: { messageTone: 'bell', vibrate: false } });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.json.settings.notify, { messageTone: 'bell', groupTone: 'chime', vibrate: false, popup: true });
    res = await call(person, 'PATCH', '/api/me/chat-settings', { notify: { groupTone: 'none', popup: false } });
    assert.deepEqual(res.json.settings.notify, { messageTone: 'bell', groupTone: 'none', vibrate: false, popup: false }, 'only the parts sent change');
    assert.equal((await call(person, 'PATCH', '/api/me/chat-settings', { notify: { messageTone: 'siren' } })).status, 400);
    assert.equal((await call(person, 'PATCH', '/api/me/chat-settings', { notify: { vibrate: 'yes' } })).status, 400);

    res = await call(person, 'PATCH', '/api/me/chat-settings', { autoDownload: { network: 'mobile', kind: 'photos', on: false } });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.json.settings.autoDownload, { wifi: { photos: true, videos: true }, mobile: { photos: false, videos: false } });
    res = await call(person, 'PATCH', '/api/me/chat-settings', { autoDownload: { network: 'wifi', kind: 'videos', on: false } });
    assert.deepEqual(res.json.settings.autoDownload.wifi, { photos: true, videos: false });
    assert.equal((await call(person, 'PATCH', '/api/me/chat-settings', { autoDownload: { network: 'satellite', kind: 'photos', on: true } })).status, 400);

    const after = (await call(person, 'GET', '/api/me/chat-settings')).json.settings;
    assert.equal(after.notify.messageTone, 'bell', 'kept after reload');
    assert.equal(after.autoDownload.mobile.photos, false);
    const other = await newAccount('Settings Other');
    assert.equal((await call(other, 'GET', `/api/users/${person.uid}`)).json.user.chatSettings, undefined, 'nobody else sees them');
  });

  it('Help > Report a problem and Security notifications save', async () => {
    const person = await newAccount('Help Reporter');
    const sent = await call(person, 'POST', '/api/security/reports', { type: 'A problem with eChat', subject: 'Echat Chat', details: 'The pop-up did not show.' });
    assert.equal(sent.status, 201, JSON.stringify(sent.json));
    assert.ok(sent.json.reports.some(report => report.type === 'A problem with eChat'));
    const off = await call(person, 'PATCH', '/api/security', { loginAlerts: false });
    assert.equal(off.status, 200); assert.equal(off.json.loginAlerts, false);
    assert.equal((await call(person, 'GET', '/api/security')).json.loginAlerts, false, 'kept');
  });
});

describe('slow networks: chats load in pages', () => {
  it('a chat sends its newest 50 messages, then older pages; the old full list still works', async () => {
    const a = await newAccount('Pager A');
    const b = await newAccount('Pager B');
    for (let i = 1; i <= 60; i++) {
      const sent = await call(i % 2 ? a : b, 'POST', `/api/dm/${i % 2 ? b.uid : a.uid}`, { text: `Page message ${i}` });
      assert.equal(sent.status, 201, JSON.stringify(sent.json));
    }
    const first = await call(a, 'GET', `/api/dm/${b.uid}?limit=50`);
    assert.equal(first.status, 200);
    assert.equal(first.json.messages.length, 50, 'one page');
    assert.equal(first.json.hasMore, true);
    assert.equal(first.json.messages.at(-1).text, 'Page message 60', 'newest last');
    assert.equal(first.json.messages[0].text, 'Page message 11');
    const older = await call(a, 'GET', `/api/dm/${b.uid}?limit=50&before=${first.json.messages[0].createdAt}`);
    assert.deepEqual(older.json.messages.map(m => m.text), Array.from({ length: 10 }, (_, i) => `Page message ${i + 1}`), 'the 10 older ones');
    assert.equal(older.json.hasMore, false);
    const all = await call(a, 'GET', `/api/dm/${b.uid}`);
    assert.ok(Array.isArray(all.json) && all.json.length === 60, 'without ?limit: the whole chat (older app versions)');
    const stranger = await newAccount('Pager Stranger');
    const theirs = await call(stranger, 'GET', `/api/dm/${b.uid}?limit=50`);
    assert.equal(theirs.json.messages.length, 0, 'never someone else\'s chat');
  });

  it('a group chat sends pages too', async () => {
    const a = await newAccount('Group Pager A');
    const b = await newAccount('Group Pager B');
    const group = (await call(a, 'POST', '/api/chat-groups', { name: 'Pages', memberIds: [b.uid] })).json.group;
    for (let i = 1; i <= 55; i++) assert.equal((await call(a, 'POST', `/api/chat-groups/${group.id}/messages`, { text: `Group page ${i}` })).status, 201);
    const first = (await call(b, 'GET', `/api/chat-groups/${group.id}/messages?limit=50`)).json;
    assert.equal(first.messages.length, 50);
    assert.equal(first.hasMore, true);
    assert.equal(first.messages.at(-1).text, 'Group page 55');
    const older = (await call(b, 'GET', `/api/chat-groups/${group.id}/messages?limit=50&before=${first.messages[0].createdAt}`)).json;
    assert.equal(older.hasMore, false);
    assert.ok(older.messages.some(m => m.text === 'Group page 1') && older.messages.every(m => m.createdAt < first.messages[0].createdAt), 'the older ones, incl. the "created" notice');
  });
});
