// Echat Chat: media sending rules, the "Media, links and docs" library, and chat Events
// (server/chatAttachments.ts, server/chatMedia.ts, server/chatEvents.ts).
// In the test copy the event reminder goes 1.5 s before the start (ECHAT_TEST_EVENT_LEAD_MS), not 1 hour.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, openSocket, sleep, stack, tokenFor, waitFor } from '../harness/client.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const CDN = 'https://res.cloudinary.com/demo/image/upload/v1/echat/chat';
const pair = async label => [await newAccount(`${label} A`), await newAccount(`${label} B`)];
const dm = (from, to, body) => call(from, 'POST', `/api/dm/${to.uid}`, body);
const library = (viewer, chat, type, extra = '') => call(viewer, 'GET', `/api/chat-media?chat=${chat}&type=${type}${extra}`);
const newGroup = async (owner, members, name = 'Media Group') => {
  const res = await call(owner, 'POST', '/api/chat-groups', { name, memberIds: members.map(m => m.uid) });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.group;
};
const inline = (viewer, id) => fetch(`${stack.apiUrl}/api/chat-media/inline/${id}`, { headers: viewer ? { 'x-user-id': viewer.uid, 'x-firebase-id-token': tokenFor(viewer) } : {} });
const rsvp = (person, id, response) => call(person, 'POST', `/api/chat-cards/${id}/rsvp`, { response });
const soon = (minutes = 60) => Date.now() + minutes * 60_000;

describe('chat media: what can be sent', () => {
  it('keeps captions and video length; refuses unsafe or broken files in private and group chats', async () => {
    const [a, b] = await pair('Files');
    const ok = await dm(a, b, { text: '', attachments: [
      { url: `${CDN}/one.jpg`, name: 'one.jpg', mimeType: 'image/jpeg', size: 2048, caption: '  Sunset at Lumley  ', width: 1600, height: 1200 },
      { url: 'https://res.cloudinary.com/demo/video/upload/v1/echat/videos/clip.mp4', name: 'clip.mp4', mimeType: 'video/mp4', size: 900000, duration: 12.345, caption: '' }
    ] });
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    assert.equal(ok.json.attachments[0].caption, 'Sunset at Lumley');
    assert.equal(ok.json.attachments[0].width, 1600);
    assert.equal(ok.json.attachments[1].duration, 12.3);
    assert.equal(ok.json.attachments[1].caption, undefined, 'an empty caption is not kept');
    const bad = [
      { url: 'data:image/png;base64,AAAA', name: 'x.png', mimeType: 'image/png', size: 4 },
      { url: 'http://res.cloudinary.com/x.png', name: 'x.png', mimeType: 'image/png', size: 4 },
      { url: 'javascript:alert(1)', name: 'x.png', mimeType: 'image/png', size: 4 },
      { url: `${CDN}/page.html`, name: 'page.html', mimeType: 'text/html', size: 40 },
      { url: `${CDN}/logo.svg`, name: 'logo.svg', mimeType: 'image/svg+xml', size: 40 },
      { url: `${CDN}/trick.png`, name: 'trick.html', mimeType: 'image/png', size: 40 },
      { url: `${CDN}/huge.mp4`, name: 'huge.mp4', mimeType: 'video/mp4', size: 101 * 1024 * 1024 },
      { url: `${CDN}/neg.png`, name: 'neg.png', mimeType: 'image/png', size: -1 },
      { url: `${CDN}/type.png`, name: 'type.png', mimeType: 'not a type', size: 4 }
    ];
    const group = await newGroup(a, [b]);
    for (const file of bad) {
      assert.equal((await dm(a, b, { text: '', attachments: [file] })).status, 400, `private chat refuses ${file.name} ${file.url.slice(0, 30)}`);
      assert.equal((await call(a, 'POST', `/api/chat-groups/${group.id}/messages`, { text: '', attachments: [file] })).status, 400, `group refuses ${file.name}`);
    }
    const eleven = Array.from({ length: 11 }, (_, i) => ({ url: `${CDN}/${i}.jpg`, name: `${i}.jpg`, mimeType: 'image/jpeg', size: 10 }));
    assert.equal((await dm(a, b, { text: '', attachments: eleven })).status, 400, 'at most 10 files in one message');
    const grouped = await call(a, 'POST', `/api/chat-groups/${group.id}/messages`, { text: '', attachments: [{ url: `${CDN}/g.jpg`, name: 'g.jpg', mimeType: 'image/jpeg', size: 10, caption: 'Group photo' }] });
    assert.equal(grouped.status, 201);
    assert.equal(grouped.json.attachments[0].caption, 'Group photo');
  });
});

describe('chat media library', () => {
  it('private chat: media, links and docs from the real messages, newest first, in pages; members only', async () => {
    const [a, b] = await pair('Library');
    const outsider = await newAccount('Library Outsider');
    const photo = await dm(a, b, { text: '', attachments: [{ url: `${CDN}/p1.jpg`, name: 'p1.jpg', mimeType: 'image/jpeg', size: 100, caption: 'First' }, { url: `${CDN}/p2.jpg`, name: 'p2.jpg', mimeType: 'image/jpeg', size: 200 }] });
    assert.equal(photo.status, 201);
    await sleep(5);
    const camera = await dm(b, a, { text: `[IMAGE]data:image/png;base64,${PNG.toString('base64')}` });
    assert.equal(camera.status, 201);
    await sleep(5);
    const video = await dm(a, b, { text: 'Look', attachments: [{ url: 'https://res.cloudinary.com/demo/video/upload/v1/echat/videos/v.mp4', name: 'v.mp4', mimeType: 'video/mp4', size: 5000, duration: 8 }] });
    await sleep(5);
    const docs = await dm(b, a, { text: '', attachments: [
      { url: 'https://res.cloudinary.com/demo/raw/upload/v1/echat/docs/plan.pdf', name: 'plan.pdf', mimeType: 'application/pdf', size: 120000 },
      { url: 'https://res.cloudinary.com/demo/raw/upload/v1/echat/docs/budget.xlsx', name: 'budget.xlsx', mimeType: 'application/octet-stream', size: 3000 }
    ] });
    await sleep(5);
    const linkText = await dm(a, b, { text: 'Read https://docs.echat.test/guide?x=1, and www.example.test/page. Not a link: hello.' });
    await sleep(5);
    const plain = await dm(b, a, { text: 'no files here' });
    for (const res of [video, docs, linkText, plain]) assert.equal(res.status, 201);

    const media = await library(b, `dm:${a.uid}`, 'media');
    assert.equal(media.status, 200, JSON.stringify(media.json));
    assert.deepEqual(media.json.items.map(item => item.kind), ['video', 'image', 'image', 'image'], 'newest first: video, camera photo, then the two photos');
    assert.equal(media.json.items[0].duration, 8);
    const cam = media.json.items[1];
    assert.equal(cam.inline, true, 'a camera photo kept in the message has no public link');
    assert.equal(cam.url, '');
    assert.equal(media.json.items.find(item => item.name === 'p1.jpg').caption, 'First');
    assert.equal(media.json.items[0].senderName, 'Library A');
    assert.equal(media.json.nextBefore, null);

    const links = (await library(a, `dm:${b.uid}`, 'links')).json.items;
    assert.deepEqual(links.map(item => item.url), ['https://docs.echat.test/guide?x=1', 'https://www.example.test/page']);
    assert.equal(links[0].domain, 'docs.echat.test');
    const docItems = (await library(a, `dm:${b.uid}`, 'docs')).json.items;
    assert.deepEqual(docItems.map(item => item.name), ['plan.pdf', 'budget.xlsx']);
    assert.equal(docItems[1].mimeType, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'the type is worked out from the name');
    assert.equal(docItems[0].size, 120000);

    // Pages: 2 at a time, no item twice, none missed.
    const first = (await library(b, `dm:${a.uid}`, 'media', '&limit=2')).json;
    assert.equal(first.items.length, 2);
    assert.ok(first.nextBefore, 'there is more');
    const second = (await library(b, `dm:${a.uid}`, 'media', `&limit=2&before=${first.nextBefore}`)).json;
    assert.deepEqual([...first.items, ...second.items].map(item => item.id), media.json.items.map(item => item.id));

    // The camera photo: members only, through the private route.
    const got = await inline(b, camera.json._id);
    assert.equal(got.status, 200);
    assert.ok(Buffer.from(await got.arrayBuffer()).equals(PNG), 'the same photo comes back');
    assert.equal(got.headers.get('cache-control'), 'private, max-age=86400');
    assert.equal((await inline(outsider, camera.json._id)).status, 404, 'another person can\'t open it by changing the address');
    assert.equal((await inline(null, camera.json._id)).status, 401);
    assert.equal((await library(outsider, `dm:${a.uid}`, 'media')).json.items.length, 0, 'an outsider\'s own chat with A has nothing of theirs');
    assert.equal((await library(null, `dm:${a.uid}`, 'media')).status, 401);
    assert.equal((await library(a, 'dm:nobody-here', 'media')).status, 404);
    assert.equal((await library(a, `dm:${b.uid}`, 'everything')).status, 400);

    // Delete for everyone: gone from both libraries. Delete for me: gone only for me.
    assert.equal((await call(a, 'POST', `/api/dm/message/${video.json._id}/delete`, { scope: 'everyone' })).status, 200);
    assert.equal((await library(b, `dm:${a.uid}`, 'media')).json.items.some(item => item.messageId === video.json._id), false);
    assert.equal((await call(b, 'POST', `/api/dm/message/${photo.json._id}/delete`, { scope: 'me' })).status, 200);
    assert.equal((await library(b, `dm:${a.uid}`, 'media')).json.items.some(item => item.messageId === photo.json._id), false, 'hidden for B');
    assert.equal((await library(a, `dm:${b.uid}`, 'media')).json.items.some(item => item.messageId === photo.json._id), true, 'A still has it');
  });

  it('group: members only, and nothing from before someone joined', async () => {
    const owner = await newAccount('GLib Owner');
    const early = await newAccount('GLib Early');
    const late = await newAccount('GLib Late');
    const outsider = await newAccount('GLib Outsider');
    const group = await newGroup(owner, [early]);
    const before = await call(owner, 'POST', `/api/chat-groups/${group.id}/messages`, { text: 'old https://old.echat.test/a', attachments: [{ url: `${CDN}/old.jpg`, name: 'old.jpg', mimeType: 'image/jpeg', size: 10 }] });
    assert.equal(before.status, 201);
    await sleep(10);
    assert.equal((await call(owner, 'POST', `/api/chat-groups/${group.id}/members`, { userIds: [late.uid] })).status, 200);
    await sleep(10);
    const after = await call(early, 'POST', `/api/chat-groups/${group.id}/messages`, { text: '', attachments: [{ url: `${CDN}/new.jpg`, name: 'new.jpg', mimeType: 'image/jpeg', size: 10 }] });
    assert.equal(after.status, 201);
    assert.deepEqual((await library(early, `group:${group.id}`, 'media')).json.items.map(i => i.name), ['new.jpg', 'old.jpg']);
    assert.deepEqual((await library(late, `group:${group.id}`, 'media')).json.items.map(i => i.name), ['new.jpg'], 'joined later: older media stays hidden');
    assert.equal((await library(late, `group:${group.id}`, 'links')).json.items.length, 0);
    assert.equal((await library(outsider, `group:${group.id}`, 'media')).status, 404);
  });
});

describe('chat events', () => {
  it('create, answer, change, edit and cancel in a private chat, live on both phones', async () => {
    const [a, b] = await pair('Event');
    const outsider = await newAccount('Event Outsider');
    const bad = [
      [{ title: '', startAt: soon() }, /name/],
      [{ title: 'Party' }, /date and start/],
      [{ title: 'Party', startAt: Date.now() - 60 * 60_000 }, /already passed/],
      [{ title: 'Party', startAt: soon(), endAt: soon() - 30 * 60_000 }, /after the start/],
      [{ title: 'Party', startAt: soon(), link: 'javascript:alert(1)' }, /not a valid/],
      [{ title: 'Party', startAt: soon(), imageUrl: 'https://tracker.example.test/pixel.png' }, /photo/],
      [{ title: 'x'.repeat(121), startAt: soon() }, /120/]
    ];
    for (const [event, message] of bad) {
      const res = await dm(a, b, { event });
      assert.equal(res.status, 400, JSON.stringify(event));
      assert.match(res.json.error, message);
    }
    assert.equal((await dm(a, b, { text: 'hi', event: { title: 'Party', startAt: soon() } })).status, 400, 'an event goes on its own');

    const sockA = await openSocket(a);
    const sockB = await openSocket(b);
    try {
      const startAt = soon(24 * 60);
      const created = await dm(a, b, { event: { title: 'Team dinner', description: 'Bring a friend', startAt, endAt: startAt + 2 * 60 * 60_000, location: 'Lumley Beach', link: 'meet.echat.test/dinner', extra: 'Dress code: casual' } });
      assert.equal(created.status, 201, JSON.stringify(created.json));
      const id = created.json._id;
      const event = created.json.event;
      assert.equal(event.title, 'Team dinner');
      assert.equal(event.link, 'https://meet.echat.test/dinner', 'a link without https:// gets it');
      assert.equal(event.status, 'upcoming');
      assert.equal(event.mine, 'going', 'the creator is going');
      assert.deepEqual(event.counts, { going: 1, maybe: 0, no: 0 });
      assert.equal(event.people[a.uid].name, 'Event A');
      // B sees it live, with B's own (empty) answer.
      const live = await waitFor(() => sockB.received.find(m => m.type === 'direct_message' && m.message?._id === id));
      assert.equal(live.message.event.mine, null);
      const notes = (await call(b, 'GET', '/api/notifications')).json;
      assert.ok((Array.isArray(notes) ? notes : notes.notifications || []).some(n => /Event: Team dinner/.test(n.message || '')), 'the notification says it is an event');

      // Answers: only for yourself, changeable, take back.
      const going = await call(b, 'POST', `/api/chat-cards/${id}/rsvp`, { response: 'going', userId: a.uid });
      assert.equal(going.status, 200);
      assert.equal(going.json.event.mine, 'going');
      assert.deepEqual(going.json.event.counts, { going: 2, maybe: 0, no: 0 });
      assert.deepEqual(going.json.event.responses.going.sort(), [a.uid, b.uid].sort());
      const update = await waitFor(() => sockA.received.find(m => m.type === 'direct_message_updated' && m.message?._id === id && m.message.event.counts.going === 2));
      assert.equal(update.message.event.mine, 'going', 'A\'s own answer is unchanged');
      const told = await waitFor(() => sockA.received.find(m => m.type === 'chat_event_notice' && /Event B is going to "Team dinner"/.test(m.text)));
      assert.ok(told, 'the creator hears about the answer');
      const maybe = await rsvp(b, id, 'maybe');
      assert.deepEqual(maybe.json.event.counts, { going: 1, maybe: 1, no: 0 });
      assert.equal((await rsvp(b, id, 'maybe')).status, 200, 'the same answer again is fine');
      assert.deepEqual((await rsvp(b, id, 'no')).json.event.counts, { going: 1, maybe: 0, no: 1 });
      assert.deepEqual((await rsvp(b, id, null)).json.event.counts, { going: 1, maybe: 0, no: 0 });
      assert.equal((await rsvp(b, id, 'definitely')).status, 400);
      assert.equal((await rsvp(outsider, id, 'going')).status, 404, 'outsiders can\'t answer');
      assert.equal((await rsvp(null, id, 'going')).status, 401);

      // Only the creator edits.
      assert.equal((await call(b, 'PATCH', `/api/chat-cards/${id}/event`, { event: { title: 'Hacked', startAt } })).status, 403);
      assert.equal((await call(b, 'POST', `/api/chat-cards/${id}/cancel-event`, {})).status, 403);
      const moved = startAt + 60 * 60_000;
      const edited = await call(a, 'PATCH', `/api/chat-cards/${id}/event`, { event: { title: 'Team dinner', startAt: moved, location: 'Aberdeen', description: 'Bring a friend' } });
      assert.equal(edited.status, 200, JSON.stringify(edited.json));
      assert.equal(edited.json.event.startAt, moved);
      assert.equal(edited.json.event.location, 'Aberdeen');
      assert.equal(edited.json.event.endAt, undefined, 'the end time was removed');
      assert.ok(edited.json.event.editedAt);
      assert.deepEqual(edited.json.event.counts, { going: 1, maybe: 0, no: 0 }, 'answers are kept');
      const changed = await waitFor(() => sockB.received.find(m => m.type === 'chat_event_notice' && /changed the time and place of the event "Team dinner"/.test(m.text)));
      assert.ok(changed, 'B is told about the change');
      assert.ok(await waitFor(() => sockB.received.find(m => m.type === 'direct_message_updated' && m.message?.event?.location === 'Aberdeen')));
      assert.equal((await call(a, 'PATCH', `/api/chat-cards/${id}/event`, { event: { title: 'Team dinner', startAt: Date.now() - 2 * 60 * 60_000 } })).status, 400, 'a new start time can\'t be in the past');

      const cancelled = await call(a, 'POST', `/api/chat-cards/${id}/cancel-event`, {});
      assert.equal(cancelled.status, 200);
      assert.equal(cancelled.json.event.status, 'cancelled');
      assert.ok(await waitFor(() => sockB.received.find(m => m.type === 'chat_event_notice' && /cancelled the event "Team dinner"/.test(m.text))));
      assert.equal((await rsvp(b, id, 'going')).status, 409, 'no answers after it is cancelled');
      assert.equal((await call(a, 'POST', `/api/chat-cards/${id}/cancel-event`, {})).status, 409);
      assert.equal((await call(a, 'PATCH', `/api/chat-cards/${id}/event`, { event: { title: 'Again', startAt: moved } })).status, 409);

      // Delete for everyone: the event is gone too.
      assert.equal((await call(a, 'POST', `/api/dm/message/${id}/delete`, { scope: 'everyone' })).status, 200);
      assert.equal((await rsvp(b, id, 'going')).status, 404);
    } finally { sockA.close(); sockB.close(); }
  });

  it('group: members answer, an admin can cancel, the reminder goes once to the people coming', async () => {
    const owner = await newAccount('GEvent Owner');
    const maker = await newAccount('GEvent Maker');
    const yes = await newAccount('GEvent Yes');
    const no = await newAccount('GEvent No');
    const outsider = await newAccount('GEvent Outsider');
    const group = await newGroup(owner, [maker, yes, no]);
    const sockets = Object.fromEntries(await Promise.all([['maker', maker], ['yes', yes], ['no', no], ['owner', owner]].map(async ([key, person]) => [key, await openSocket(person)])));
    try {
      const startAt = Date.now() + 4000;
      const sent = await call(maker, 'POST', `/api/chat-groups/${group.id}/messages`, { event: { title: 'Quick call', startAt, link: 'https://meet.echat.test/q' } });
      assert.equal(sent.status, 201, JSON.stringify(sent.json));
      const id = sent.json._id;
      assert.equal((await rsvp(yes, id, 'going')).status, 200);
      assert.equal((await rsvp(no, id, 'no')).status, 200);
      assert.equal((await rsvp(outsider, id, 'going')).status, 404, 'not in the group');
      assert.equal((await call(outsider, 'GET', `/api/chat-groups/${group.id}/messages`)).status, 404);
      // Reminder 1.5 s before the start (test timing): maker and "going" get it, "can't go" and silent members don't.
      const reminded = person => sockets[person].received.filter(m => m.type === 'chat_event_notice' && /^Reminder: "Quick call" starts/.test(m.text));
      assert.ok(await waitFor(() => reminded('yes').length, 6000), 'the person going is reminded');
      assert.equal(reminded('maker').length, 1, 'the creator is reminded');
      await sleep(1500);
      assert.equal(reminded('yes').length, 1, 'only once');
      assert.equal(reminded('no').length, 0, 'not the person who can\'t go');
      assert.equal(reminded('owner').length, 0, 'not someone who never answered');
      // Links library has the meeting link.
      const links = (await library(yes, `group:${group.id}`, 'links')).json.items;
      assert.deepEqual(links.map(item => [item.url, item.caption]), [['https://meet.echat.test/q', 'Quick call']]);

      // A group admin may cancel someone else's event; a plain member may not.
      const later = await call(maker, 'POST', `/api/chat-groups/${group.id}/messages`, { event: { title: 'Later', startAt: Date.now() + 60 * 60_000 } });
      assert.equal((await call(yes, 'POST', `/api/chat-cards/${later.json._id}/cancel-event`, {})).status, 403);
      assert.equal((await call(owner, 'POST', `/api/chat-cards/${later.json._id}/cancel-event`, {})).status, 200);
      const preview = (await call(no, 'GET', '/api/chat-groups')).json;
      assert.ok(JSON.stringify(preview).includes('Later'), 'the chat list knows the event');
    } finally { Object.values(sockets).forEach(s => s.close()); }
  });

  it('moving the time sets a new reminder (still only one each time)', async () => {
    const [a, b] = await pair('Remind');
    const sockB = await openSocket(b);
    try {
      const startAt = Date.now() + 60 * 60_000;
      const sent = await dm(a, b, { event: { title: 'Moved', startAt } });
      assert.equal((await rsvp(b, sent.json._id, 'maybe')).status, 200);
      const soonStart = Date.now() + 3500;
      assert.equal((await call(a, 'PATCH', `/api/chat-cards/${sent.json._id}/event`, { event: { title: 'Moved', startAt: soonStart } })).status, 200);
      const reminders = () => sockB.received.filter(m => m.type === 'chat_event_notice' && /^Reminder: "Moved"/.test(m.text));
      assert.ok(await waitFor(() => reminders().length, 6000), 'the interested person is reminded at the new time');
      await sleep(1200);
      assert.equal(reminders().length, 1);
    } finally { sockB.close(); }
  });
});
