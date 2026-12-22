// eChat Learning, Stage 5: live classes. Scheduling, starting, joining tickets (checked with LiveKit's own
// verifier), who may do what, attendance, ending, auto-ending, moderation and the LiveKit setup check.
// LiveKit's room service is the local stand-in; no real video is sent.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TokenVerifier } from 'livekit-server-sdk';
import { L, learningServer, SUITE_TIMEOUT, before, after } from './helpers.mjs';
import { startFakeLiveKit, FAKE_LIVEKIT_KEYS } from '../harness/fakeLiveKit.mjs';

const users = {
  tia: { id: 'tia', name: 'Tia Teacher' }, tom: { id: 'tom', name: 'Tom Assistant' },
  ann: { id: 'ann', name: 'Ann Learner' }, bob: { id: 'bob', name: 'Bob Learner' },
  out: { id: 'out', name: 'Outsider' }, boss: { id: 'boss', name: 'Platform Admin', admin: true }
};
const verifier = new TokenVerifier(FAKE_LIVEKIT_KEYS.LIVEKIT_API_KEY, FAKE_LIVEKIT_KEYS.LIVEKIT_API_SECRET);

describe('live classes', { timeout: SUITE_TIMEOUT }, () => {
  let fake, s, req, courseId, service;
  const C = id => `/courses/${courseId}/classes/${id}`;
  before(async () => {
    fake = await startFakeLiveKit();
    service = L.createClassVideoService(fake.env);
    assert.equal(await service.recheck(), 'ok', 'the setup check passes with the right key');
    s = await learningServer({ users, video: { service: service.video, status: () => service.status() } });
    ({ req } = s);
    courseId = (await req('tia', 'POST', '/courses', { title: 'Physics Live' })).json.course.id;
    await req('tia', 'POST', `/courses/${courseId}/publish`);
    for (const who of ['tom', 'ann', 'bob']) await req(who, 'POST', `/courses/${courseId}/enroll`);
    await req('tia', 'PATCH', `/courses/${courseId}/members/tom`, { role: 'teaching_assistant' });
  });
  after(async () => { await Promise.allSettled([s?.close(), fake?.close()]); });

  it('the setup check reports problems in one word', async () => {
    assert.equal(L.readLiveKitConfig({}).status, 'not-configured');
    assert.deepEqual(L.readLiveKitConfig({ LIVEKIT_URL: 'wss://x.livekit.cloud' }).missing, ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET']);
    assert.equal(L.readLiveKitConfig({ LIVEKIT_URL: 'https://x', LIVEKIT_API_KEY: 'a', LIVEKIT_API_SECRET: 'b' }).status, 'url-invalid');
    const wrong = L.createClassVideoService({ ...fake.env, LIVEKIT_API_SECRET: 'not-the-secret' });
    assert.equal(await wrong.recheck(), 'auth-failed');
    const away = L.createClassVideoService({ ...fake.env, LIVEKIT_URL: 'ws://127.0.0.1:9' });
    assert.equal(await away.recheck(), 'unreachable');
  });

  let lesson;
  it('scheduling: the teaching team only; learners are told', async () => {
    assert.equal((await req('ann', 'POST', `/courses/${courseId}/classes`, { title: 'Mine', startsAt: Date.now() + 3600_000 })).status, 403);
    assert.equal((await req('out', 'GET', `/courses/${courseId}/classes`)).status, 404);
    assert.equal((await req('boss', 'GET', `/courses/${courseId}/classes`)).status, 404, 'platform admins don\'t join classes');
    assert.equal((await req('tia', 'POST', `/courses/${courseId}/classes`, { title: 'Bad', startsAt: Date.now() + 3600_000, durationMinutes: 5 })).status, 400);
    assert.equal((await req('tia', 'POST', `/courses/${courseId}/classes`, { title: 'Bad', startsAt: 'soon' })).status, 400);
    const made = await req('tom', 'POST', `/courses/${courseId}/classes`, { title: 'Forces and motion', startsAt: Date.now() + 2 * 3600_000, durationMinutes: 45 });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    lesson = made.json.class;
    assert.equal(lesson.status, 'scheduled');
    const dash = (await req('ann', 'GET', '/dashboard')).json;
    assert.ok(dash.notifications.some(n => n.kind === 'class' && n.title.includes('Forces and motion')));
    assert.equal(dash.overview.upcomingClasses, 1);
    assert.equal(dash.upcomingClasses[0].id, lesson.id);
    const list = (await req('ann', 'GET', `/courses/${courseId}/classes`)).json;
    assert.equal(list.available, true);
    assert.equal(list.canHost, false);
    assert.equal(list.classes[0].attendeeCount, undefined, 'learners don\'t get counts');
  });

  it('nobody gets a ticket before the class starts; learners can\'t start it', async () => {
    assert.equal((await req('ann', 'POST', `${C(lesson.id)}/join`)).json.code, 'class-not-started');
    assert.equal((await req('tia', 'POST', `${C(lesson.id)}/join`)).json.code, 'class-not-started');
    assert.equal((await req('ann', 'POST', `${C(lesson.id)}/start`)).status, 403);
    assert.equal((await req('out', 'POST', `${C(lesson.id)}/join`)).status, 404);
  });

  let room;
  it('starting tells learners; tickets are for this room only, with the right powers', async () => {
    const started = await req('tia', 'POST', `${C(lesson.id)}/start`);
    assert.equal(started.json.class.status, 'live');
    assert.ok((await req('bob', 'GET', '/dashboard')).json.notifications.some(n => n.kind === 'class-live'));

    const learner = await req('ann', 'POST', `${C(lesson.id)}/join`);
    assert.equal(learner.status, 200);
    assert.equal(learner.json.url, fake.url);
    assert.equal(JSON.stringify(learner.json).includes(FAKE_LIVEKIT_KEYS.LIVEKIT_API_SECRET), false, 'the secret never leaves the server');
    const claims = await verifier.verify(learner.json.token);
    room = claims.video.room;
    assert.match(room, /^lc_[0-9a-f]{32}$/, 'a random room name');
    assert.equal(claims.sub, 'ann');
    assert.equal(claims.name, 'Ann Learner');
    assert.equal(claims.video.roomJoin, true);
    assert.ok(!claims.video.roomAdmin && !claims.video.roomCreate && !claims.video.roomList, 'no admin powers in the app');
    assert.deepEqual(claims.video.canPublishSources.map(String).sort(), ['camera', 'microphone'], 'learners: camera + mic, no screen share');
    assert.ok(claims.exp - claims.nbf <= (45 + 120 + 1) * 60, 'the ticket runs out after the class');

    const teacher = await verifier.verify((await req('tom', 'POST', `${C(lesson.id)}/join`)).json.token);
    assert.ok(teacher.video.canPublishSources.map(String).includes('screen_share'), 'the teaching team can share a screen');
    assert.equal(JSON.parse(teacher.metadata).teacher, true);
    assert.equal((await req('boss', 'POST', `${C(lesson.id)}/join`)).status, 404);
    await req('ann', 'POST', `${C(lesson.id)}/join`); // rejoining isn't counted twice
  });

  it('attendance: the team sees who came; learners see only themselves', async () => {
    const team = (await req('tia', 'GET', C(lesson.id))).json;
    assert.deepEqual(team.attendance.map(p => p.userId), ['ann'], 'learners only, once each');
    assert.equal(team.attendance[0].joins, 2);
    const mine = (await req('ann', 'GET', C(lesson.id))).json;
    assert.equal(mine.attendance, undefined);
    assert.equal((await req('ann', 'GET', `/courses/${courseId}/classes`)).json.classes[0].attended, true);
    assert.equal((await req('bob', 'GET', `/courses/${courseId}/classes`)).json.classes[0].attended, false);
  });

  it('the team can mute or remove a learner, not each other', async () => {
    assert.equal((await req('ann', 'POST', `${C(lesson.id)}/moderate`, { action: 'remove', identity: 'bob' })).status, 403);
    assert.equal((await req('tia', 'POST', `${C(lesson.id)}/moderate`, { action: 'remove', identity: 'tom' })).status, 403);
    assert.equal((await req('tia', 'POST', `${C(lesson.id)}/moderate`, { action: 'mute', identity: 'ann', trackSid: 'bad' })).status, 400);
    assert.equal((await req('tia', 'POST', `${C(lesson.id)}/moderate`, { action: 'mute', identity: 'ann', trackSid: 'TR_abc123' })).status, 200);
    assert.equal((await req('tom', 'POST', `${C(lesson.id)}/moderate`, { action: 'remove', identity: 'bob' })).status, 200);
    const calls = fake.state.calls.map(call => call.method);
    assert.ok(calls.includes('MutePublishedTrack') && calls.includes('RemoveParticipant'));
    const removed = fake.state.calls.find(call => call.method === 'RemoveParticipant');
    assert.equal(removed.body.room, room);
    assert.equal(removed.body.identity, 'bob');
  });

  it('ending closes the room for everyone and stops new tickets', async () => {
    assert.equal((await req('ann', 'POST', `${C(lesson.id)}/end`)).status, 403);
    const ended = await req('tia', 'POST', `${C(lesson.id)}/end`);
    assert.equal(ended.json.class.status, 'ended');
    assert.ok(fake.state.calls.some(call => call.method === 'DeleteRoom' && call.body.room === room), 'the LiveKit room was closed');
    assert.equal((await req('ann', 'POST', `${C(lesson.id)}/join`)).json.code, 'class-over');
    assert.equal((await req('ann', 'GET', '/dashboard')).json.overview.upcomingClasses, 0);
  });

  it('cancelling, and classes left running end by themselves', async () => {
    const later = (await req('tia', 'POST', `/courses/${courseId}/classes`, { title: 'Optional revision', startsAt: Date.now() + 86_400_000 })).json.class;
    assert.equal((await req('tia', 'PATCH', C(later.id), { status: 'cancelled' })).json.class.status, 'cancelled');
    assert.equal((await req('ann', 'GET', C(later.id))).status, 404, 'cancelled classes disappear for learners');
    assert.ok((await req('ann', 'GET', '/dashboard')).json.notifications.some(n => n.title.startsWith('Class cancelled')));

    const forgotten = (await req('tia', 'POST', `/courses/${courseId}/classes`, { title: 'Forgotten', startsAt: Date.now(), durationMinutes: 15, notify: false })).json.class;
    await req('tia', 'POST', `${C(forgotten.id)}/start`);
    const realNow = Date.now;
    Date.now = () => realNow() + (15 + 121) * 60_000;
    try { assert.equal((await req('ann', 'GET', C(forgotten.id))).json.class.status, 'ended', 'closed automatically 2 hours after its planned end'); }
    finally { Date.now = realNow; }
  });

  it('without LiveKit set up, classes say so instead of failing', async () => {
    const off = await learningServer({ users });
    try {
      const id = (await off.req('tia', 'POST', '/courses', { title: 'No video' })).json.course.id;
      assert.equal((await off.req('tia', 'GET', `/courses/${id}/classes`)).json.available, false);
      const made = (await off.req('tia', 'POST', `/courses/${id}/classes`, { title: 'Try', startsAt: Date.now() })).json.class;
      const start = await off.req('tia', 'POST', `/courses/${id}/classes/${made.id}/start`);
      assert.equal(start.status, 503);
      assert.equal(start.json.code, 'classes-unavailable');
    } finally { await off.close(); }
  });
});
