// eChat Learning, Stage 6: progress (lessons done, work handed in, quizzes taken, classes attended,
// grades), the dashboard totals, and the teaching team's course report + spreadsheet download.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { L, learningServer, SUITE_TIMEOUT, before, after } from './helpers.mjs';
import { startFakeLiveKit } from '../harness/fakeLiveKit.mjs';

const users = {
  tia: { id: 'tia', name: 'Tia Teacher' }, tom: { id: 'tom', name: 'Tom Assistant' },
  ann: { id: 'ann', name: 'Ann Learner' }, bob: { id: 'bob', name: '=HYPERLINK("http://bad")' },
  cat: { id: 'cat', name: 'Cat Latecomer' }, out: { id: 'out', name: 'Outsider' }, boss: { id: 'boss', name: 'Platform Admin', admin: true }
};

describe('progress and reports', { timeout: SUITE_TIMEOUT }, () => {
  let fake, s, req, courseId, lessonA, lessonB, draftLesson, assignment, quiz, questionId;
  const base = () => `/courses/${courseId}`;
  before(async () => {
    fake = await startFakeLiveKit();
    const video = L.createClassVideoService(fake.env);
    await video.recheck();
    s = await learningServer({ users, video: { service: video.video, status: () => video.status() } });
    ({ req } = s);
    courseId = (await req('tia', 'POST', '/courses', { title: 'Progress 101' })).json.course.id;
    await req('tia', 'POST', `${base()}/publish`);
    for (const who of ['tom', 'ann', 'bob']) await req(who, 'POST', `${base()}/enroll`);
    await req('tia', 'PATCH', `${base()}/members/tom`, { role: 'teaching_assistant' });

    lessonA = (await req('tia', 'POST', `${base()}/lessons`, { title: 'One' })).json.lesson.id;
    lessonB = (await req('tia', 'POST', `${base()}/lessons`, { title: 'Two' })).json.lesson.id;
    draftLesson = (await req('tia', 'POST', `${base()}/lessons`, { title: 'Draft' })).json.lesson.id;
    await req('tia', 'PATCH', `${base()}/lessons/${lessonA}`, { status: 'published' });
    await req('tia', 'PATCH', `${base()}/lessons/${lessonB}`, { status: 'published' });
    assignment = (await req('tia', 'POST', `${base()}/assignments`, { title: 'Essay', maxPoints: 10 })).json.assignment.id;
    await req('tia', 'PATCH', `${base()}/assignments/${assignment}`, { status: 'published' });
    quiz = (await req('tia', 'POST', `${base()}/quizzes`, { title: 'Check' })).json.quiz.id;
    questionId = (await req('tia', 'PUT', `${base()}/quizzes/${quiz}/questions`, { questions: [{ type: 'true_false', prompt: 'Yes?', correct: 'true' }] })).json.questions[0].id;
    await req('tia', 'PATCH', `${base()}/quizzes/${quiz}`, { status: 'published' });
    // One live class, attended by Ann only.
    const live = (await req('tia', 'POST', `${base()}/classes`, { title: 'Live', startsAt: Date.now(), notify: false })).json.class.id;
    await req('tia', 'POST', `${base()}/classes/${live}/start`);
    await req('ann', 'POST', `${base()}/classes/${live}/join`);
    await req('tia', 'POST', `${base()}/classes/${live}/end`);
  });
  after(async () => { await Promise.allSettled([s?.close(), fake?.close()]); });

  it('learners mark published lessons done; nobody else can', async () => {
    assert.equal((await req('ann', 'POST', `${base()}/lessons/${lessonA}/done`, {})).status, 200);
    assert.equal((await req('ann', 'POST', `${base()}/lessons/${lessonA}/done`, {})).status, 200, 'twice is fine');
    assert.equal((await req('ann', 'POST', `${base()}/lessons/${draftLesson}/done`, {})).status, 404, 'drafts can\'t be done');
    assert.equal((await req('tia', 'POST', `${base()}/lessons/${lessonA}/done`, {})).status, 403);
    assert.equal((await req('out', 'POST', `${base()}/lessons/${lessonA}/done`, {})).status, 404);
    const lessons = (await req('ann', 'GET', `${base()}/lessons`)).json;
    assert.equal(lessons.canTrack, true);
    assert.deepEqual(lessons.lessons.map(l => [l.title, l.done]), [['One', true], ['Two', false]]);
    assert.equal((await req('tia', 'GET', `${base()}/lessons`)).json.lessons[0].done, undefined, 'the team doesn\'t track');
  });

  it('progress counts what really happened', async () => {
    await req('ann', 'POST', `${base()}/assignments/${assignment}/submit`, { text: 'Done' });
    const attempt = (await req('ann', 'POST', `${base()}/quizzes/${quiz}/attempts`)).json.attemptId;
    await req('ann', 'POST', `${base()}/quizzes/${quiz}/attempts/${attempt}/submit`, { answers: { [questionId]: 'true' } });
    await req('tom', 'POST', `${base()}/assignments/${assignment}/submissions/ann/grade`, { points: 8 });

    const ann = (await req('ann', 'GET', `${base()}/progress`)).json.progress;
    assert.deepEqual([ann.lessons, ann.assignments, ann.quizzes, ann.classes], [{ done: 1, total: 2 }, { handedIn: 1, late: 0, total: 1 }, { taken: 1, total: 1 }, { attended: 1, held: 1 }]);
    assert.equal(ann.percent, 75, '3 of 4 things done');
    assert.equal(ann.completed, false);
    assert.equal(ann.attendanceRate, 100);
    assert.equal(ann.averageGrade, 90, 'assignment 80% and quiz 100%');
    assert.ok(ann.lastActiveAt > 0);
    const bob = (await req('bob', 'GET', `${base()}/progress`)).json.progress;
    assert.deepEqual([bob.percent, bob.attendanceRate, bob.averageGrade, bob.lastActiveAt], [0, 0, null, null]);
    assert.equal((await req('tia', 'GET', `${base()}/progress`)).json.progress, null, 'teachers have no learner progress');
    assert.equal((await req('boss', 'GET', `${base()}/progress`)).status, 404);
  });

  it('finishing everything completes the course; the dashboard adds it up', async () => {
    await req('ann', 'POST', `${base()}/lessons/${lessonB}/done`, {});
    const done = (await req('ann', 'GET', `${base()}/progress`)).json.progress;
    assert.equal(done.percent, 100);
    assert.equal(done.completed, true);
    const dash = (await req('ann', 'GET', '/dashboard')).json;
    assert.equal(dash.overview.completedCourses, 1);
    assert.equal(dash.progress.coursesCompleted, 1);
    assert.equal(dash.progress.coursesInProgress, 0);
    assert.equal(dash.progress.attendanceRate, 100);
    assert.equal(dash.enrolledCourses.find(c => c.id === courseId).myProgress, 100);
    const bobDash = (await req('bob', 'GET', '/dashboard')).json;
    assert.deepEqual([bobDash.progress.coursesInProgress, bobDash.progress.attendanceRate], [1, 0]);
    assert.equal((await req('tia', 'GET', '/dashboard')).json.enrolledCourses[0].myProgress, null, 'teachers see no learner bar');

    await req('ann', 'POST', `${base()}/lessons/${lessonB}/done`, { done: false });
    assert.equal((await req('ann', 'GET', `${base()}/progress`)).json.progress.percent, 75, 'un-marking counts too');
    await req('ann', 'POST', `${base()}/lessons/${lessonB}/done`, {});
  });

  it('classes before someone joined don\'t count against them', async () => {
    await req('cat', 'POST', `${base()}/enroll`);
    const cat = (await req('cat', 'GET', `${base()}/progress`)).json.progress;
    assert.deepEqual(cat.classes, { attended: 0, held: 0 });
    assert.equal(cat.attendanceRate, null);
  });

  it('the course report: teaching team only, real numbers', async () => {
    assert.equal((await req('ann', 'GET', `${base()}/report`)).status, 403);
    assert.equal((await req('out', 'GET', `${base()}/report`)).status, 404);
    assert.equal((await req('boss', 'GET', `${base()}/report`)).status, 404, 'platform admins can\'t see student progress');
    const report = (await req('tom', 'GET', `${base()}/report`)).json;
    assert.deepEqual(report.learners.map(row => row.userId).sort(), ['ann', 'bob', 'cat'], 'learners only');
    assert.deepEqual([report.summary.learners, report.summary.completed, report.summary.lessons, report.summary.classesHeld], [3, 1, 2, 1]);
    assert.equal(report.summary.averageAttendance, 50, 'Ann 100%, Bob 0%, Cat has no classes yet');
    assert.deepEqual(report.assignments.map(a => [a.title, a.handedIn, a.graded, a.averageGrade, a.of]), [['Essay', 1, 1, 80, 3]]);
    assert.deepEqual(report.quizzes.map(q => [q.title, q.taken, q.averageScore]), [['Check', 1, 100]]);
    assert.deepEqual(report.classes.map(c => [c.title, c.attended, c.of]), [['Live', 1, 2]], 'Cat joined after the class');
  });

  it('the spreadsheet download is safe to open', async () => {
    const res = await fetch(`${s.base}/courses/${courseId}/report.csv`, { headers: { 'x-test-user': 'tia' } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/csv/);
    assert.match(res.headers.get('content-disposition'), /attachment; filename="Progress-101-report\.csv"/);
    const text = await res.text();
    const lines = text.replace(/^﻿/, '').trim().split('\r\n');
    assert.match(lines[0], /^Learner,Joined,Progress %/);
    assert.equal(lines.length, 4);
    const bobLine = lines.find(line => line.includes('HYPERLINK'));
    assert.ok(bobLine.startsWith('"\'=HYPERLINK('), `a name starting with = is kept as text: ${bobLine}`);
    assert.ok(lines.some(line => line.startsWith('Ann Learner,') && line.includes(',100,') && line.endsWith(',Yes,' + new Date().toISOString().slice(0, 10))));
    assert.equal((await fetch(`${s.base}/courses/${courseId}/report.csv`, { headers: { 'x-test-user': 'ann' } })).status, 403);
  });
});
