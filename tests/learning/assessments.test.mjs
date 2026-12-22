// eChat Learning, Stage 4b: assignments (deadlines, late work, text + file submissions), grading with
// feedback (who may grade, who sees grades), quizzes (hidden answers, server marking, attempt limits) and
// the dashboard's "due" list and average. Files go to the R2 stand-in.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { L, learningServer, SUITE_TIMEOUT, before, after } from './helpers.mjs';
import { startFakeR2 } from '../harness/fakeR2.mjs';

const users = {
  tia: { id: 'tia', name: 'Tia Teacher' }, tom: { id: 'tom', name: 'Tom Assistant' },
  ann: { id: 'ann', name: 'Ann Learner' }, bob: { id: 'bob', name: 'Bob Learner' },
  out: { id: 'out', name: 'Outsider' }, boss: { id: 'boss', name: 'Platform Admin', admin: true }
};
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(2048, 65)]);
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(2048, 0)]);

describe('assignments, grading and quizzes', { timeout: SUITE_TIMEOUT }, () => {
  let fake, s, req, send, courseId, essay;
  const A = id => `/courses/${courseId}/assignments/${id}`;
  before(async () => {
    fake = await startFakeR2();
    const files = L.createFileStorage(fake.env);
    s = await learningServer({ users, files: { r2: files.r2, status: () => 'ok' } });
    ({ req, send } = s);
    courseId = (await req('tia', 'POST', '/courses', { title: 'Chemistry 101' })).json.course.id;
    await req('tia', 'POST', `/courses/${courseId}/publish`);
    for (const who of ['tom', 'ann', 'bob']) assert.equal((await req(who, 'POST', `/courses/${courseId}/enroll`)).status, 200);
    assert.equal((await req('tia', 'PATCH', `/courses/${courseId}/members/tom`, { role: 'teaching_assistant' })).status, 200);
  });
  after(async () => { await Promise.allSettled([s?.close(), fake?.close()]); });

  it('the team makes assignments as drafts; learners only see published ones', async () => {
    const created = await req('tia', 'POST', `/courses/${courseId}/assignments`, { title: 'Lab report', instructions: 'Describe the experiment.', maxPoints: 10, dueAt: Date.now() + 86_400_000 });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    essay = created.json.assignment;
    assert.equal(essay.status, 'draft');
    assert.equal((await req('ann', 'GET', `/courses/${courseId}/assignments`)).json.assignments.length, 0);
    assert.equal((await req('ann', 'GET', A(essay.id))).status, 404, 'a draft is "not found" for learners');
    assert.equal((await req('tom', 'GET', `/courses/${courseId}/assignments`)).json.assignments.length, 1, 'assistants see drafts');
    assert.equal((await req('ann', 'POST', `/courses/${courseId}/assignments`, { title: 'Mine' })).status, 403);
    assert.equal((await req('tom', 'POST', `/courses/${courseId}/assignments`, { title: 'TA made' })).status, 403, 'assistants grade, they don\'t create');
    assert.equal((await req('out', 'GET', `/courses/${courseId}/assignments`)).status, 404);
    assert.equal((await req('boss', 'GET', `/courses/${courseId}/assignments`)).status, 404, 'platform admins can\'t see student work');
    assert.equal((await req('tia', 'POST', `/courses/${courseId}/assignments`, { title: 'X', dueAt: 'tomorrow' })).status, 400);
    assert.equal((await req('tia', 'POST', `/courses/${courseId}/assignments`, { title: 'No way to answer', allowText: false, allowFiles: false })).status, 400);

    assert.equal((await req('tia', 'PATCH', A(essay.id), { status: 'published' })).status, 200);
    const seen = await req('ann', 'GET', `/courses/${courseId}/assignments`);
    assert.equal(seen.json.assignments.length, 1);
    assert.equal(seen.json.assignments[0].mine, null);
    assert.equal(seen.json.assignments[0].counts, undefined, 'learners don\'t get the class counts');
    const dash = (await req('ann', 'GET', '/dashboard')).json;
    assert.ok(dash.notifications.some(n => n.kind === 'assignment' && n.title.includes('Lab report')), 'learners are told');
    assert.equal(dash.overview.pendingAssignments, 1);
    assert.equal(dash.pendingAssignments[0].id, essay.id);
  });

  it('a learner attaches real files and hands in; others can\'t open them', async () => {
    const attached = await send('ann', `${A(essay.id)}/files?fileName=report.pdf`, PDF, 'application/pdf');
    assert.equal(attached.status, 201, JSON.stringify(attached.json));
    const file = attached.json.mine.files[0];
    const stored = [...fake.objects.keys()].find(key => key.includes(`/submissions/${essay.id}/ann/`));
    assert.ok(stored, 'stored under the learner\'s own submissions folder');
    assert.equal((await send('ann', `${A(essay.id)}/files?fileName=homework.pdf`, EXE)).status, 400, 'renamed programs are refused');
    assert.equal((await send('tia', `${A(essay.id)}/files?fileName=report.pdf`, PDF)).status, 403, 'teachers don\'t hand in work');

    assert.equal((await req('tom', 'GET', `${A(essay.id)}/submissions/ann/files/${file.id}`)).status, 404, 'a draft isn\'t visible to the team yet');
    const handed = await req('ann', 'POST', `${A(essay.id)}/submit`, { text: 'We heated the water.' });
    assert.equal(handed.status, 200);
    assert.equal(handed.json.mine.status, 'submitted');
    assert.equal(handed.json.mine.late, false);

    const own = await req('ann', 'GET', `${A(essay.id)}/submissions/ann/files/${file.id}`);
    assert.equal(own.status, 200);
    const got = await fetch(own.json.url);
    assert.equal(got.status, 200, 'the signed link works without any key');
    assert.ok(Buffer.from(await got.arrayBuffer()).equals(PDF));
    assert.equal((await req('tom', 'GET', `${A(essay.id)}/submissions/ann/files/${file.id}`)).status, 200, 'assistants can open it');
    assert.equal((await req('bob', 'GET', `${A(essay.id)}/submissions/ann/files/${file.id}`)).status, 404, 'classmates can\'t');
    assert.equal((await req('boss', 'GET', `${A(essay.id)}/submissions/ann/files/${file.id}`)).status, 404, 'platform admins can\'t');

    const mine = await req('ann', 'GET', A(essay.id));
    assert.equal(mine.json.submissions, undefined, 'learners never get the class list');
    assert.equal(mine.json.mine.text, 'We heated the water.');
    const team = await req('tom', 'GET', A(essay.id));
    assert.equal(team.json.submissions.length, 1);
    assert.equal(team.json.submissions[0].student.name, 'Ann Learner');
    assert.equal((await req('ann', 'GET', '/dashboard')).json.overview.pendingAssignments, 0, 'handed in: no longer due');
  });

  it('grading: assistants grade, learners see only their own grade and feedback', async () => {
    assert.equal((await req('bob', 'POST', `${A(essay.id)}/submissions/ann/grade`, { points: 10 })).status, 403);
    assert.equal((await req('tom', 'POST', `${A(essay.id)}/submissions/ann/grade`, { points: 11 })).status, 400, 'not over the maximum');
    assert.equal((await req('tom', 'POST', `${A(essay.id)}/submissions/ann/grade`, { points: -1 })).status, 400);
    assert.equal((await req('tom', 'POST', `${A(essay.id)}/submissions/bob/grade`, { points: 5 })).status, 404, 'nothing handed in');
    const graded = await req('tom', 'POST', `${A(essay.id)}/submissions/ann/grade`, { points: 8.5, feedback: 'Good method, add a conclusion.' });
    assert.equal(graded.status, 200, JSON.stringify(graded.json));

    const mine = (await req('ann', 'GET', A(essay.id))).json.mine;
    assert.equal(mine.status, 'graded');
    assert.deepEqual([mine.grade.points, mine.grade.maxPoints, mine.grade.feedback, mine.grade.gradedBy], [8.5, 10, 'Good method, add a conclusion.', 'Tom Assistant']);
    assert.equal((await req('ann', 'POST', `${A(essay.id)}/submit`, { text: 'changed' })).json.code, 'already-graded', 'graded work is locked');
    const dash = (await req('ann', 'GET', '/dashboard')).json;
    assert.ok(dash.notifications.some(n => n.kind === 'grade'), 'told about the grade');
    assert.equal(dash.progress.averageGrade, 85);

    const annGrades = await req('ann', 'GET', `/courses/${courseId}/grades`);
    assert.equal(annGrades.json.grades.length, 1);
    assert.equal(annGrades.json.students, undefined);
    assert.equal((await req('bob', 'GET', `/courses/${courseId}/grades`)).json.grades.length, 0, 'classmates don\'t see others\' grades');
    assert.equal((await req('boss', 'GET', `/courses/${courseId}/grades`)).status, 404, 'platform admins can\'t see grades');
    const book = await req('tia', 'GET', `/courses/${courseId}/grades`);
    const annRow = book.json.students.find(row => row.userId === 'ann');
    assert.equal(annRow.average, 85);
    assert.equal(book.json.students.length, 2, 'learners only (not the assistant)');
  });

  it('handing work back removes the grade and lets the learner try again', async () => {
    assert.equal((await req('tia', 'POST', `${A(essay.id)}/submissions/ann/return`, { note: 'Add a conclusion.' })).status, 200);
    const mine = (await req('ann', 'GET', A(essay.id))).json.mine;
    assert.equal(mine.status, 'draft');
    assert.equal(mine.grade, null);
    assert.equal((await req('ann', 'GET', `/courses/${courseId}/grades`)).json.grades.length, 0);
    assert.equal((await req('ann', 'POST', `${A(essay.id)}/submit`, { text: 'Now with a conclusion.' })).json.mine.status, 'submitted');
  });

  it('deadlines: closed when late work is off, marked late when it is on', async () => {
    const strict = (await req('tia', 'POST', `/courses/${courseId}/assignments`, { title: 'Strict', dueAt: Date.now() - 60_000, allowLate: false })).json.assignment;
    const relaxed = (await req('tia', 'POST', `/courses/${courseId}/assignments`, { title: 'Relaxed', dueAt: Date.now() - 60_000, allowLate: true })).json.assignment;
    await req('tia', 'PATCH', A(strict.id), { status: 'published' });
    await req('tia', 'PATCH', A(relaxed.id), { status: 'published' });
    assert.equal((await req('bob', 'POST', `${A(strict.id)}/submit`, { text: 'too late' })).json.code, 'deadline-passed');
    assert.equal((await send('bob', `${A(strict.id)}/files?fileName=a.pdf`, PDF)).json.code, 'deadline-passed');
    const late = await req('bob', 'POST', `${A(relaxed.id)}/submit`, { text: 'sorry' });
    assert.equal(late.json.mine.late, true);
    assert.equal((await req('bob', 'POST', `${A(relaxed.id)}/submit`, {})).status, 200, 'resubmitting keeps the saved answer');
    assert.equal((await req('bob', 'POST', `/courses/${courseId}/assignments/${essay.id}/submit`, {})).status, 400, 'nothing written or attached');
    const pending = (await req('bob', 'GET', '/dashboard')).json.pendingAssignments.map(item => item.title);
    assert.ok(!pending.includes('Strict'), 'a closed assignment isn\'t "due"');
  });

  it('quizzes: answers stay hidden, the server marks, attempts are limited', async () => {
    const quiz = (await req('tia', 'POST', `/courses/${courseId}/quizzes`, { title: 'Atoms quiz', attemptsAllowed: 2 })).json.quiz;
    const Q = `/courses/${courseId}/quizzes/${quiz.id}`;
    assert.equal((await req('tia', 'PATCH', Q, { status: 'published' })).status, 400, 'needs questions first');
    assert.equal((await req('tia', 'PUT', `${Q}/questions`, { questions: [{ type: 'single', prompt: 'Two right?', options: ['a', 'b'], correct: ['o1', 'o2'] }] })).status, 400);
    assert.equal((await req('tom', 'PUT', `${Q}/questions`, { questions: [] })).status, 403);
    const saved = await req('tia', 'PUT', `${Q}/questions`, { questions: [
      { type: 'single', prompt: 'Symbol for gold?', options: ['Ag', 'Au', 'Gd'], correct: ['o2'], points: 2 },
      { type: 'multiple', prompt: 'Noble gases?', options: ['Neon', 'Oxygen', 'Argon'], correct: ['o1', 'o3'] },
      { type: 'true_false', prompt: 'Water is H2O.', correct: 'true' },
      { type: 'short', prompt: 'Lightest element?', correct: ['Hydrogen', 'H'] }
    ] });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    const ids = saved.json.questions.map(q => q.id);
    assert.equal((await req('ann', 'GET', Q)).status, 404, 'draft quiz hidden');
    assert.equal((await req('tia', 'PATCH', Q, { status: 'published' })).status, 200);

    const before = (await req('ann', 'GET', Q)).json;
    assert.equal(before.questions.length, 0, 'no questions before starting');
    const started = await req('ann', 'POST', `${Q}/attempts`);
    assert.equal(started.status, 201);
    assert.equal((await req('ann', 'POST', `${Q}/attempts`)).json.resumed, true, 'starting again resumes the open attempt');
    const open = (await req('ann', 'GET', Q)).json;
    assert.equal(open.questions.length, 4);
    assert.ok(open.questions.every(q => !('correct' in q)), 'right answers are never sent before handing in');
    assert.equal(JSON.stringify(open).includes('Hydrogen'), false);
    assert.equal((await req('bob', 'POST', `${Q}/attempts/${started.json.attemptId}/submit`, { answers: {} })).status, 404, 'not your attempt');

    const result = await req('ann', 'POST', `${Q}/attempts/${started.json.attemptId}/submit`, { answers: { [ids[0]]: 'o2', [ids[1]]: ['o1'], [ids[2]]: 'true', [ids[3]]: '  hydrogen ' } });
    assert.equal(result.status, 200);
    assert.deepEqual([result.json.score, result.json.maxScore], [4, 5], 'partly-right multiple choice earns nothing');
    assert.equal(result.json.review.length, 4, 'answers shown after handing in');
    assert.equal((await req('ann', 'POST', `${Q}/attempts/${started.json.attemptId}/submit`, { answers: {} })).json.code, 'already-submitted');
    assert.equal((await req('tia', 'PUT', `${Q}/questions`, { questions: [{ type: 'true_false', prompt: 'x', correct: 'true' }] })).json.code, 'quiz-taken', 'questions lock once taken');

    const second = await req('ann', 'POST', `${Q}/attempts`);
    const worse = await req('ann', 'POST', `${Q}/attempts/${second.json.attemptId}/submit`, { answers: {} });
    assert.equal(worse.json.score, 0);
    assert.equal((await req('ann', 'POST', `${Q}/attempts`)).json.code, 'no-attempts-left');
    const grades = (await req('ann', 'GET', `/courses/${courseId}/grades`)).json.grades;
    const quizGrade = grades.find(g => g.kind === 'quiz');
    assert.equal(quizGrade.points, 4, 'the best attempt counts');
    assert.equal(grades.filter(g => g.kind === 'quiz').length, 1);
    const team = (await req('tom', 'GET', Q)).json;
    assert.equal(team.isTeam, true);
    assert.equal(team.attempts.length, 2);
    assert.ok(team.questions.every(q => Array.isArray(q.correct)), 'the team sees the answer key');
    assert.equal((await req('tom', 'POST', `${Q}/attempts`)).status, 403, 'the team doesn\'t take quizzes');
  });

  it('quizzes that hide answers, close on a date, and are deleted', async () => {
    const quiz = (await req('tia', 'POST', `/courses/${courseId}/quizzes`, { title: 'Hidden', showAnswers: 'never' })).json.quiz;
    const Q = `/courses/${courseId}/quizzes/${quiz.id}`;
    await req('tia', 'PUT', `${Q}/questions`, { questions: [{ type: 'true_false', prompt: 'Sky is blue', correct: 'true' }] });
    await req('tia', 'PATCH', Q, { status: 'published' });
    const attempt = (await req('bob', 'POST', `${Q}/attempts`)).json.attemptId;
    const result = (await req('bob', 'POST', `${Q}/attempts/${attempt}/submit`, { answers: {} })).json;
    assert.equal(result.review, undefined, 'only the score');
    await req('tia', 'PATCH', Q, { dueAt: Date.now() - 1000 });
    assert.equal((await req('ann', 'POST', `${Q}/attempts`)).json.code, 'quiz-closed');
    assert.equal((await req('tia', 'DELETE', Q)).status, 200);
    assert.equal((await req('bob', 'GET', Q)).status, 404);
  });

  it('marks answers exactly', () => {
    const q = (type, correct, points = 1) => ({ type, correct, points });
    assert.equal(L.markAnswer(q('single', ['o2'], 3), ['o2']), 3);
    assert.equal(L.markAnswer(q('single', ['o2']), ['o2', 'o1']), 0, 'picking two on a single-choice question');
    assert.equal(L.markAnswer(q('multiple', ['o1', 'o3']), ['o3', 'o1']), 1);
    assert.equal(L.markAnswer(q('multiple', ['o1', 'o3']), ['o1', 'o2', 'o3']), 0);
    assert.equal(L.markAnswer(q('true_false', ['false']), ['false']), 1);
    assert.equal(L.markAnswer(q('short', ['New York']), ['  new   YORK ']), 1);
    assert.equal(L.markAnswer(q('short', ['x']), ['']), 0);
    assert.equal(L.markAnswer(q('short', ['x']), undefined), 0);
  });
});
