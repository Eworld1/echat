// eChat Learning, Stage 3: courses, joining, members, roles and moderation (permissions enforced on the server).
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { learningServer } from './helpers.mjs';

const users = {
  tia: { id: 'tia', name: 'Tia Teacher' }, ann: { id: 'ann', name: 'Ann Learner' }, bob: { id: 'bob', name: 'Bob Learner' },
  tom: { id: 'tom', name: 'Tom Assistant' }, out: { id: 'out', name: 'Outsider' }, boss: { id: 'boss', name: 'Platform Admin', admin: true }
};

describe('courses', () => {
  let s, req, courseId, code;
  before(async () => { s = await learningServer({ users }); req = s.req; });
  after(() => s.close());

  it('anyone can create a course; it starts as a draft with them as course admin', async () => {
    const res = await req('tia', 'POST', '/courses', { title: 'Intro to Web Design', summary: 'HTML and CSS basics', description: 'Week 1: HTML\nWeek 2: CSS', category: 'Technology', level: 'beginner' });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const course = res.json.course;
    courseId = course.id;
    assert.equal(course.status, 'draft');
    assert.equal(course.myRole, 'course_admin');
    assert.equal(course.memberCount, 1);
    assert.match(course.inviteCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.deepEqual(course.team.map(member => [member.name, member.role]), [['Tia Teacher', 'course_admin']]);
    code = course.inviteCode;
  });

  it('checks the input', async () => {
    assert.equal((await req('tia', 'POST', '/courses', { title: 'ab' })).status, 400);
    assert.equal((await req('tia', 'POST', '/courses', { title: 'Good title', category: 'Cooking 101' })).status, 400);
    assert.equal((await req('tia', 'POST', '/courses', { title: 'Good title', enrollment: 'everyone' })).status, 400);
    assert.equal((await req('tia', 'POST', '/courses', { title: 'x'.repeat(121) })).status, 400);
    assert.equal((await req(null, 'POST', '/courses', { title: 'Not logged in' })).status, 401);
  });

  it('invite codes are kept scrambled, never as plain text', async () => {
    const files = fs.readdirSync(path.join(s.info.dataDir, 'learning')).map(name => fs.readFileSync(path.join(s.info.dataDir, 'learning', name), 'utf8')).join('\n');
    assert.equal(files.includes(code.replace('-', '')), false);
    assert.equal(files.includes(code), false);
  });

  it('a draft is invisible to others and can\'t be joined', async () => {
    assert.equal((await req('ann', 'GET', `/courses/${courseId}`)).status, 404);
    assert.equal((await req('ann', 'POST', '/join', { code })).status, 404);
    assert.ok(!(await req('ann', 'GET', '/courses')).json.courses.some(course => course.id === courseId));
  });

  it('only the course admin can publish; then it shows in Browse and search', async () => {
    assert.equal((await req('ann', 'POST', `/courses/${courseId}/publish`)).status, 404, 'a stranger can\'t even see it');
    const published = await req('tia', 'POST', `/courses/${courseId}/publish`);
    assert.equal(published.json.course.status, 'published');
    assert.ok((await req('ann', 'GET', '/courses')).json.courses.some(course => course.id === courseId));
    assert.ok((await req('ann', 'GET', '/courses?q=web%20des')).json.courses.some(course => course.id === courseId), 'search by part of the title');
    assert.ok(!(await req('ann', 'GET', '/courses?q=cooking')).json.courses.some(course => course.id === courseId));
    assert.ok((await req('ann', 'GET', '/courses?category=Technology')).json.courses.some(course => course.id === courseId));
    assert.ok(!(await req('ann', 'GET', '/courses?category=Health')).json.courses.some(course => course.id === courseId));
    const view = (await req('ann', 'GET', `/courses/${courseId}`)).json.course;
    assert.equal(view.inviteCode, null, 'non-members never see the invite code');
    assert.equal(view.can.enroll, true);
  });

  it('joining: open course with one tap, or with the invite code', async () => {
    const enrolled = await req('ann', 'POST', `/courses/${courseId}/enroll`);
    assert.equal(enrolled.json.course.myRole, 'learner');
    assert.equal((await req('bob', 'POST', '/join', { code: code.toLowerCase().replace('-', ' ') })).json.course.myRole, 'learner', 'code works in any case / spacing');
    assert.equal((await req('bob', 'POST', '/join', { code: 'AAAA-AAAA' })).status, 404);
    const dash = (await req('ann', 'GET', '/dashboard')).json;
    assert.equal(dash.overview.enrolledCourses, 1);
    assert.equal(dash.enrolledCourses[0].title, 'Intro to Web Design');
    assert.equal((await req('tia', 'GET', `/courses/${courseId}`)).json.course.memberCount, 3);
  });

  it('joining twice at the same time: one membership', async () => {
    await req('tom', 'POST', '/join', { code });
    await Promise.all([1, 2, 3].map(() => req('out', 'POST', `/courses/${courseId}/enroll`)));
    assert.equal((await req('tia', 'GET', `/courses/${courseId}`)).json.course.memberCount, 5);
    await req('out', 'POST', `/courses/${courseId}/leave`);
    assert.equal((await req('tia', 'GET', `/courses/${courseId}`)).json.course.memberCount, 4);
  });

  it('learners can\'t see the full member list, edit, invite or manage', async () => {
    assert.equal((await req('ann', 'GET', `/courses/${courseId}/members`)).status, 403);
    assert.equal((await req('ann', 'PATCH', `/courses/${courseId}`, { title: 'Hacked' })).status, 403);
    assert.equal((await req('ann', 'POST', `/courses/${courseId}/invite-code`)).status, 403);
    assert.equal((await req('ann', 'PATCH', `/courses/${courseId}/members/bob`, { role: 'instructor' })).status, 403);
    assert.equal((await req('ann', 'DELETE', `/courses/${courseId}/members/bob`)).status, 403);
    assert.equal((await req('ann', 'DELETE', `/courses/${courseId}`)).status, 403);
    assert.equal((await req('ann', 'GET', `/courses/${courseId}`)).json.course.inviteCode, null);
  });

  it('roles: course admin promotes; each role gets exactly its powers', async () => {
    assert.equal((await req('tia', 'PATCH', `/courses/${courseId}/members/tom`, { role: 'teaching_assistant' })).status, 200);
    assert.equal((await req('tom', 'GET', `/courses/${courseId}/members`)).status, 200, 'a TA sees the class list');
    assert.equal((await req('tom', 'PATCH', `/courses/${courseId}`, { title: 'TA edit' })).status, 403, 'a TA can\'t edit the course');
    assert.equal((await req('tia', 'PATCH', `/courses/${courseId}/members/bob`, { role: 'instructor' })).status, 200);
    assert.equal((await req('bob', 'PATCH', `/courses/${courseId}`, { summary: 'Updated by the instructor' })).status, 200, 'an instructor edits');
    assert.match((await req('bob', 'GET', `/courses/${courseId}`)).json.course.inviteCode, /-/, 'an instructor can share the invite code');
    assert.equal((await req('bob', 'POST', `/courses/${courseId}/unpublish`)).status, 403, 'an instructor can\'t unpublish');
    assert.equal((await req('bob', 'PATCH', `/courses/${courseId}/members/ann`, { role: 'instructor' })).status, 403, 'an instructor can\'t change roles');
    assert.equal((await req('tia', 'PATCH', `/courses/${courseId}/members/ann`, { role: 'owner' })).status, 400);
    const notes = (await req('bob', 'GET', '/dashboard')).json.notifications;
    assert.ok(notes.some(note => /instructor in Intro to Web Design/.test(note.title)), 'Bob is told about his new role');
    const team = (await req('ann', 'GET', `/courses/${courseId}`)).json.course.team.map(member => member.name);
    assert.deepEqual(team, ['Tia Teacher', 'Bob Learner', 'Tom Assistant'], 'learners see the teaching team, in order');
  });

  it('a course always keeps a course admin', async () => {
    assert.equal((await req('tia', 'POST', `/courses/${courseId}/leave`)).json.code, 'last-admin');
    assert.equal((await req('tia', 'PATCH', `/courses/${courseId}/members/tia`, { role: 'learner' })).json.code, 'last-admin');
    await req('tia', 'PATCH', `/courses/${courseId}/members/bob`, { role: 'course_admin' });
    assert.equal((await req('tia', 'PATCH', `/courses/${courseId}/members/tia`, { role: 'instructor' })).status, 200, 'fine once there is another admin');
    await req('bob', 'PATCH', `/courses/${courseId}/members/tia`, { role: 'course_admin' });
  });

  it('removed members can\'t come back with the code; a new code stops the old one', async () => {
    assert.equal((await req('tia', 'DELETE', `/courses/${courseId}/members/ann`)).status, 200);
    assert.equal((await req('ann', 'GET', `/courses/${courseId}/members`)).status, 403);
    assert.equal((await req('ann', 'POST', '/join', { code })).json.code, 'removed');
    const fresh = (await req('tia', 'POST', `/courses/${courseId}/invite-code`)).json.course.inviteCode;
    assert.notEqual(fresh, code);
    assert.equal((await req('out', 'POST', '/join', { code })).status, 404, 'old code no longer works');
    assert.equal((await req('tia', 'POST', `/courses/${courseId}/invite-code`, { disable: true })).json.course.inviteCode, null);
    assert.equal((await req('out', 'POST', '/join', { code: fresh })).status, 404, 'disabled');
  });

  it('too many wrong invite codes: wait', async () => {
    let last;
    for (let i = 0; i < 21; i++) last = await req('out', 'POST', '/join', { code: `ZZZZ${String(i).padStart(4, '2').replace(/[01]/g, '2')}` });
    assert.equal(last.status, 429);
  });

  it('eChat platform admins moderate: suspend, restore, remove (with a reason, audited)', async () => {
    assert.equal((await req('tia', 'POST', `/courses/${courseId}/moderate`, { action: 'suspend', reason: 'test' })).status, 403, 'course admins can\'t moderate');
    assert.equal((await req('boss', 'POST', `/courses/${courseId}/moderate`, { action: 'suspend' })).status, 400, 'reason required');
    assert.equal((await req('boss', 'POST', `/courses/${courseId}/moderate`, { action: 'suspend', reason: 'Copied material reported' })).json.course.status, 'suspended');
    assert.equal((await req('tom', 'GET', `/courses/${courseId}`)).status, 404, 'closed to its members while suspended');
    const adminView = (await req('tia', 'GET', `/courses/${courseId}`)).json.course;
    assert.equal(adminView.moderationReason, 'Copied material reported', 'the course admin sees why');
    assert.equal((await req('tia', 'POST', `/courses/${courseId}/publish`)).json.code, 'suspended');
    assert.ok((await req('tia', 'GET', '/dashboard')).json.notifications.some(note => /suspended by eChat/.test(note.title)));
    assert.ok(!(await req('out', 'GET', '/courses')).json.courses.some(course => course.id === courseId), 'gone from Browse');
    assert.equal((await req('boss', 'POST', `/courses/${courseId}/moderate`, { action: 'restore' })).json.course.status, 'published');
    assert.equal((await req('tom', 'GET', `/courses/${courseId}`)).status, 200);
    assert.equal((await req('boss', 'GET', `/courses/${courseId}/members`)).status, 403, 'platform admins don\'t get the class list');
    const audit = (await req('boss', 'GET', '/admin/audit')).json.entries.map(entry => entry.action);
    for (const action of ['course.create', 'course.publish', 'member.role', 'member.remove', 'course.moderate.suspend', 'course.moderate.restore']) assert.ok(audit.includes(action), `audit has ${action}`);
  });

  it('deleting: course admin only; then gone for everyone', async () => {
    const extra = (await req('ann', 'POST', '/courses', { title: 'Ann\'s Course' })).json.course;
    assert.equal((await req('tia', 'DELETE', `/courses/${extra.id}`)).status, 404, 'others can\'t even find a draft');
    assert.equal((await req('ann', 'DELETE', `/courses/${extra.id}`)).status, 200);
    assert.equal((await req('ann', 'GET', `/courses/${extra.id}`)).status, 404);
    assert.ok(!(await req('ann', 'GET', '/courses/mine')).json.courses.some(course => course.id === extra.id));
  });

  it('strange ids are just "not found"', async () => {
    assert.equal((await req('tia', 'GET', '/courses/..%2F..%2Fetc')).status, 404);
    assert.equal((await req('tia', 'GET', '/courses/crs_nonexistent1')).status, 404);
  });
});
