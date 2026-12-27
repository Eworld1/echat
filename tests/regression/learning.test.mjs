// eChat Learning through the real eChat server and login (the test copy runs it switched on).
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { call, newAccount, platformAdmin, stack, tokenFor } from '../harness/client.mjs';

describe('eChat Learning (through the real server)', () => {
  let admin, teacher, learner, outsider;
  before(async () => { admin = await platformAdmin(); teacher = await newAccount('Tia Teacher'); learner = await newAccount('Lee Learner'); outsider = await newAccount('Olu Outsider'); });

  it('the test admin really is a platform admin', async () => {
    // developer, or super_admin once the developer has used Go Live (the server promotes them then)
    assert.ok(['developer', 'super_admin'].includes((await call(admin, 'GET', '/api/auth/me')).json.user.role));
  });

  it('open to signed-in people, not to visitors', async () => {
    assert.deepEqual((await call(learner, 'GET', '/api/learning/status')).json, { enabled: true, signedIn: true });
    assert.equal((await call(null, 'GET', '/api/learning/status')).json.enabled, false);
    assert.equal((await call(null, 'GET', '/api/learning/dashboard')).status, 401);
  });

  it('uses eChat\'s own login checks', async () => {
    assert.equal((await call(teacher, 'POST', '/api/learning/courses', { title: 'Expired' }, { token: tokenFor(teacher, { expired: true }) })).status, 401);
    const forged = tokenFor(teacher).replace(/\.[^.]+$/, '.AAAA');
    assert.equal((await call(teacher, 'POST', '/api/learning/courses', { title: 'Forged' }, { token: forged })).status, 401);
    // Someone else's id with my login: the server refuses it.
    assert.equal((await call({ ...learner, id: teacher.uid }, 'POST', '/api/learning/courses', { title: 'Pretending' }, { token: tokenFor(learner) })).status, 401);
  });

  it('a course from creation to joining with the invite code', async () => {
    const created = await call(teacher, 'POST', '/api/learning/courses', { title: 'Mathematics for Beginners', summary: 'Numbers made easy', category: 'Mathematics', enrollment: 'code' });
    assert.equal(created.status, 201);
    const id = created.json.course.id;
    const code = created.json.course.inviteCode;
    assert.equal((await call(learner, 'POST', '/api/learning/join', { code })).status, 404, 'drafts can\'t be joined');
    assert.equal((await call(teacher, 'POST', `/api/learning/courses/${id}/publish`)).status, 200);
    assert.equal((await call(learner, 'POST', `/api/learning/courses/${id}/enroll`)).json.code, 'code-required', 'invite-code courses need the code');
    assert.equal((await call(learner, 'POST', '/api/learning/join', { code })).json.course.myRole, 'learner');
    const dash = (await call(learner, 'GET', '/api/learning/dashboard')).json;
    assert.ok(dash.enrolledCourses.some(course => course.id === id));
    const list = (await call(teacher, 'GET', `/api/learning/courses/${id}/members`)).json.members;
    assert.deepEqual(list.map(member => [member.name, member.role]).sort(), [['Lee Learner', 'learner'], ['Tia Teacher', 'course_admin']]);
    assert.equal((await call(learner, 'GET', `/api/learning/courses/${id}/members`)).status, 403, 'learners don\'t get the class list');
    assert.equal((await call(outsider, 'GET', `/api/learning/courses/${id}`)).status, 200, 'listed + published: others can read the description');
    assert.equal((await call(outsider, 'GET', `/api/learning/courses/${id}`)).json.course.inviteCode, null);
  });

  it('eChat moderation through the real server, recorded in the audit log', async () => {
    const id = (await call(teacher, 'POST', '/api/learning/courses', { title: 'Course To Moderate' })).json.course.id;
    await call(teacher, 'POST', `/api/learning/courses/${id}/publish`);
    assert.equal((await call(teacher, 'POST', `/api/learning/courses/${id}/moderate`, { action: 'suspend', reason: 'testing' })).status, 403);
    assert.equal((await call(admin, 'POST', `/api/learning/courses/${id}/moderate`, { action: 'suspend', reason: 'Testing moderation' })).json.course.status, 'suspended');
    const audit = (await call(admin, 'GET', '/api/learning/admin/audit')).json.entries;
    assert.ok(audit.some(entry => entry.action === 'course.moderate.suspend' && entry.courseId === id && entry.actorId === admin.uid));
    assert.equal((await call(teacher, 'GET', '/api/learning/admin/audit')).status, 403);
  });

  it('live classes through the real server: LiveKit check, start, ticket, end', async () => {
    const health = await (await fetch(`${stack.apiUrl}/api/health`)).json();
    assert.equal(health.learningClasses, 'ok', 'the server\'s own LiveKit check passed');
    assert.equal(JSON.stringify(health).includes('never-shown'), false, 'no key or secret in the health report');
    const id = (await call(teacher, 'POST', '/api/learning/courses', { title: 'Classes Through The Server' })).json.course.id;
    await call(teacher, 'POST', `/api/learning/courses/${id}/publish`);
    await call(learner, 'POST', `/api/learning/courses/${id}/enroll`);
    const made = await call(teacher, 'POST', `/api/learning/courses/${id}/classes`, { title: 'Live one', startsAt: Date.now() });
    assert.equal(made.status, 201);
    const C = `/api/learning/courses/${id}/classes/${made.json.class.id}`;
    assert.equal((await call(teacher, 'POST', `${C}/start`)).json.class.status, 'live');
    const ticket = await call(learner, 'POST', `${C}/join`);
    assert.equal(ticket.status, 200);
    assert.match(ticket.json.token, /^[\w-]+\.[\w-]+\.[\w-]+$/, 'a signed ticket');
    assert.equal((await call(teacher, 'POST', `${C}/end`)).json.class.status, 'ended');
    assert.equal((await call(learner, 'POST', `${C}/join`)).json.code, 'class-over');
  });

  it('lesson files through the real server: R2 check, upload, signed link, the exact file back', async () => {
    const health = await (await fetch(`${stack.apiUrl}/api/health`)).json();
    assert.equal(health.learningFiles, 'ok', 'the server\'s own storage check passed');
    const id = (await call(teacher, 'POST', '/api/learning/courses', { title: 'Files Through The Server' })).json.course.id;
    await call(teacher, 'POST', `/api/learning/courses/${id}/publish`);
    await call(learner, 'POST', `/api/learning/courses/${id}/enroll`);
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(30000, 66)]);
    const send = (who, bytes, name) => fetch(`${stack.apiUrl}/api/learning/courses/${id}/materials?fileName=${encodeURIComponent(name)}&title=Handout`, { method: 'POST', headers: { 'content-type': 'application/pdf', 'x-user-id': who.uid, 'x-firebase-id-token': tokenFor(who), 'x-device-id': `test-${who.uid.slice(0, 12)}` }, body: bytes });
    const uploaded = await send(teacher, pdf, 'handout.pdf');
    assert.equal(uploaded.status, 201);
    const material = (await uploaded.json()).material;
    assert.equal((await send(learner, pdf, 'mine.pdf')).status, 403, 'learners can\'t upload');
    assert.equal((await send(outsider, pdf, 'mine.pdf')).status, 404);
    const link = await call(learner, 'GET', `/api/learning/courses/${id}/materials/${material.id}/link?mode=download`);
    assert.equal(link.status, 200);
    assert.equal(link.json.url.includes('test-secret-access-key'), false, 'no secret in the link');
    const file = await fetch(link.json.url);
    assert.ok(Buffer.from(await file.arrayBuffer()).equals(pdf), 'the learner downloads the exact file');
    assert.equal((await call(outsider, 'GET', `/api/learning/courses/${id}/materials/${material.id}/link?mode=view`)).status, 404);
  });

  it('Learning data lives in its own collections, not in eChat\'s user records', async () => {
    await call(learner, 'PUT', '/api/learning/me', { headline: 'Learning maths' });
    const me = await call(learner, 'GET', '/api/auth/me');
    assert.equal(JSON.stringify(me.json).includes('Learning maths'), false);
  });
});
