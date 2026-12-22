// eChat Learning, Stage 4a: lessons and lesson files (upload, type checks, view / download links,
// download permission, search, bookmarks), with the R2 stand-in.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { L, learningServer, SUITE_TIMEOUT, before, after } from './helpers.mjs';
import { startFakeR2 } from '../harness/fakeR2.mjs';

const users = { tia: { id: 'tia', name: 'Tia Teacher' }, ann: { id: 'ann', name: 'Ann Learner' }, out: { id: 'out', name: 'Outsider' }, boss: { id: 'boss', name: 'Platform Admin', admin: true } };
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(2048, 65)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(4096, 1)]);
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(2048, 0)]);

describe('lessons and files', { timeout: SUITE_TIMEOUT }, () => {
  let fake, s, req, upload, courseId, lessonId, pdf;
  before(async () => {
    fake = await startFakeR2();
    const files = L.createFileStorage(fake.env);
    s = await learningServer({ users, files: { r2: files.r2, status: () => 'ok' } });
    ({ req, upload } = s);
    courseId = (await req('tia', 'POST', '/courses', { title: 'Biology Basics' })).json.course.id;
    await req('tia', 'POST', `/courses/${courseId}/publish`);
    await req('ann', 'POST', `/courses/${courseId}/enroll`);
  });
  after(async () => { await Promise.allSettled([s?.close(), fake?.close()]); });

  it('lessons start as drafts the learners can\'t see; publishing tells them', async () => {
    const created = await req('tia', 'POST', `/courses/${courseId}/lessons`, { title: 'Cells', body: 'What a cell is' });
    assert.equal(created.status, 201);
    lessonId = created.json.lesson.id;
    assert.equal(created.json.lesson.status, 'draft');
    assert.equal((await req('ann', 'GET', `/courses/${courseId}/lessons`)).json.lessons.length, 0);
    assert.equal((await req('tia', 'GET', `/courses/${courseId}/lessons`)).json.lessons.length, 1);
    assert.equal((await req('ann', 'POST', `/courses/${courseId}/lessons`, { title: 'Learner lesson' })).status, 403);
    assert.equal((await req('out', 'GET', `/courses/${courseId}/lessons`)).status, 404, 'non-members: not found');
    assert.equal((await req('boss', 'GET', `/courses/${courseId}/lessons`)).status, 404, 'platform admins don\'t see course content');
  });

  it('uploads a real PDF into the private bucket', async () => {
    const res = await upload('tia', courseId, PDF, { fileName: 'Cell diagram.pdf', title: 'Cell diagram', lessonId }, 'application/pdf');
    assert.equal(res.status, 201, JSON.stringify(res.json));
    pdf = res.json.material;
    assert.equal(pdf.kind, 'pdf');
    assert.equal(pdf.size, PDF.length);
    const stored = [...fake.objects.entries()].find(([key]) => key.includes(pdf.id));
    assert.ok(stored, 'stored in the bucket');
    assert.match(stored[0], new RegExp(`^/echat-learning/courses/${courseId}/materials/${pdf.id}/[0-9a-f-]+\\.pdf$`), 'random name, not the uploader\'s');
    assert.ok(stored[1].body.equals(PDF), 'bytes unchanged');
    assert.equal(stored[1].type, 'application/pdf');
  });

  it('refuses the wrong people and the wrong files', async () => {
    assert.equal((await upload('ann', courseId, PDF, { fileName: 'x.pdf' })).status, 403, 'learners can\'t upload');
    assert.equal((await upload('out', courseId, PDF, { fileName: 'x.pdf' })).status, 404);
    assert.equal((await upload('tia', courseId, EXE, { fileName: 'virus.exe' })).status, 400, 'not an allowed kind');
    const disguised = await upload('tia', courseId, EXE, { fileName: 'homework.pdf' });
    assert.equal(disguised.status, 400, 'a program renamed to .pdf is caught by its first bytes');
    assert.match(disguised.json.error, /doesn't look like a real \.pdf/);
    assert.equal((await upload('tia', courseId, Buffer.alloc(0), { fileName: 'empty.txt' })).status, 400, 'empty');
    assert.equal((await upload('tia', courseId, Buffer.from('ok'), { fileName: '../../etc/passwd' })).status, 400, 'no folders, no unknown kinds');
  });

  it('size limits (videos have their own)', async () => {
    const saved = { ...L.LIMITS };
    L.LIMITS.file = 1024; L.LIMITS.video = 8000;
    try {
      const big = await upload('tia', courseId, PDF, { fileName: 'big.pdf' });
      assert.equal(big.status, 413);
      const video = await upload('tia', courseId, MP4, { fileName: 'Lesson video.mp4', downloadable: 'false' }, 'video/mp4');
      assert.equal(video.status, 201, 'the same size is fine for a video');
      assert.equal(video.json.material.kind, 'video');
      assert.equal(video.json.material.downloadable, false);
    } finally { Object.assign(L.LIMITS, saved); }
  });

  it('nothing is saved when the bucket refuses', async () => {
    const before = (await req('tia', 'GET', `/courses/${courseId}/materials`)).json.materials.length;
    fake.state.mode = 'denied';
    try { assert.equal((await upload('tia', courseId, PDF, { fileName: 'fails.pdf' })).json.code, 'files-unavailable'); }
    finally { fake.state.mode = 'ok'; }
    assert.equal((await req('tia', 'GET', `/courses/${courseId}/materials`)).json.materials.length, before);
  });

  it('a file in a draft lesson stays hidden from learners until the lesson is published', async () => {
    assert.equal((await req('ann', 'GET', `/courses/${courseId}/materials/${pdf.id}/link?mode=view`)).status, 404);
    assert.equal((await req('ann', 'GET', `/courses/${courseId}/materials`)).json.materials.some(item => item.id === pdf.id), false);
    assert.equal((await req('tia', 'PATCH', `/courses/${courseId}/lessons/${lessonId}`, { status: 'published' })).status, 200);
    assert.ok((await req('ann', 'GET', '/dashboard')).json.notifications.some(note => /New lesson in Biology Basics: Cells/.test(note.title)));
    const lessons = (await req('ann', 'GET', `/courses/${courseId}/lessons`)).json.lessons;
    assert.deepEqual(lessons[0].materials.map(item => item.title), ['Cell diagram']);
  });

  it('view and download through short-lived signed links', async () => {
    const view = await req('ann', 'GET', `/courses/${courseId}/materials/${pdf.id}/link?mode=view`);
    assert.equal(view.status, 200);
    const url = new URL(view.json.url);
    assert.equal(url.searchParams.get('X-Amz-Expires'), '300');
    assert.match(url.searchParams.get('response-content-disposition'), /^inline; filename="Cell diagram\.pdf"/);
    const fetched = await fetch(view.json.url);
    assert.equal(fetched.status, 200);
    assert.ok(Buffer.from(await fetched.arrayBuffer()).equals(PDF), 'the learner gets the exact file');
    const download = await req('ann', 'GET', `/courses/${courseId}/materials/${pdf.id}/link?mode=download`);
    assert.match(new URL(download.json.url).searchParams.get('response-content-disposition'), /^attachment;/);
    const tampered = view.json.url.replace(/X-Amz-Signature=[0-9a-f]+/, 'X-Amz-Signature=nothex');
    assert.equal((await fetch(tampered)).status, 403, 'a changed link stops working');
    assert.equal((await req('out', 'GET', `/courses/${courseId}/materials/${pdf.id}/link?mode=view`)).status, 404, 'outsiders get nothing');
    assert.equal((await req('boss', 'GET', `/courses/${courseId}/materials/${pdf.id}/link?mode=view`)).status, 404, 'nor platform admins');
  });

  it('"view only" files can\'t be downloaded by learners (the team still can)', async () => {
    const video = (await req('tia', 'GET', `/courses/${courseId}/materials`)).json.materials.find(item => item.kind === 'video');
    assert.equal(video.downloadable, false);
    const learnerView = (await req('ann', 'GET', `/courses/${courseId}/materials`)).json.materials.find(item => item.id === video.id);
    assert.equal(learnerView.canDownload, false);
    assert.equal((await req('ann', 'GET', `/courses/${courseId}/materials/${video.id}/link?mode=download`)).json.code, 'download-off');
    assert.equal((await req('ann', 'GET', `/courses/${courseId}/materials/${video.id}/link?mode=view`)).status, 200, 'viewing is fine');
    assert.equal((await req('tia', 'GET', `/courses/${courseId}/materials/${video.id}/link?mode=download`)).status, 200);
    assert.equal((await req('tia', 'PATCH', `/courses/${courseId}/materials/${video.id}`, { downloadable: true })).status, 200);
    assert.equal((await req('ann', 'GET', `/courses/${courseId}/materials/${video.id}/link?mode=download`)).status, 200, 'after the teacher allows it');
  });

  it('search, bookmarks and the dashboard', async () => {
    assert.deepEqual((await req('ann', 'GET', `/courses/${courseId}/materials?q=diagram`)).json.materials.map(item => item.title), ['Cell diagram']);
    assert.equal((await req('ann', 'GET', `/courses/${courseId}/materials?q=nothing-like-this`)).json.materials.length, 0);
    assert.equal((await req('ann', 'POST', `/courses/${courseId}/materials/${pdf.id}/bookmark`, { saved: true })).json.bookmarked, true);
    await req('ann', 'POST', `/courses/${courseId}/materials/${pdf.id}/bookmark`, { saved: true }); // twice: still one
    assert.deepEqual((await req('ann', 'GET', '/bookmarks')).json.bookmarks.map(item => [item.title, item.courseTitle]), [['Cell diagram', 'Biology Basics']]);
    const dash = (await req('ann', 'GET', '/dashboard')).json;
    assert.ok(dash.recentMaterials.some(item => item.id === pdf.id));
    assert.deepEqual(dash.savedMaterials.map(item => item.id), [pdf.id]);
    assert.equal((await req('tia', 'GET', '/bookmarks')).json.bookmarks.length, 0, 'bookmarks are personal');
    await req('ann', 'POST', `/courses/${courseId}/materials/${pdf.id}/bookmark`, { saved: false });
    assert.equal((await req('ann', 'GET', '/bookmarks')).json.bookmarks.length, 0);
  });

  it('deleting a file removes it from the bucket; deleting a lesson keeps its files', async () => {
    const extra = (await upload('tia', courseId, Buffer.from('Notes for the lesson'), { fileName: 'notes.txt', lessonId })).json.material;
    assert.equal((await req('tia', 'DELETE', `/courses/${courseId}/lessons/${lessonId}`)).status, 200);
    const after = (await req('tia', 'GET', `/courses/${courseId}/lessons`)).json;
    assert.equal(after.lessons.length, 0);
    assert.ok(after.courseFiles.some(item => item.id === extra.id), 'the lesson\'s files moved to Course files');
    assert.equal((await req('ann', 'DELETE', `/courses/${courseId}/materials/${extra.id}`)).status, 403);
    assert.equal((await req('tia', 'DELETE', `/courses/${courseId}/materials/${extra.id}`)).status, 200);
    assert.equal([...fake.objects.keys()].some(key => key.includes(extra.id)), false, 'gone from the bucket');
    assert.equal((await req('ann', 'GET', `/courses/${courseId}/materials/${extra.id}/link?mode=view`)).status, 404);
  });

  it('leaving the course closes its files', async () => {
    await req('ann', 'POST', `/courses/${courseId}/leave`);
    assert.equal((await req('ann', 'GET', `/courses/${courseId}/materials/${pdf.id}/link?mode=view`)).status, 404);
  });
});

describe('files not set up', () => {
  it('uploads answer 503 and the page says so', async () => {
    const s = await learningServer({ users });
    try {
      const courseId = (await s.req('tia', 'POST', '/courses', { title: 'No Files Course' })).json.course.id;
      assert.equal((await s.upload('tia', courseId, PDF, { fileName: 'a.pdf' })).json.code, 'files-unavailable');
      assert.equal((await s.req('tia', 'GET', `/courses/${courseId}/lessons`)).json.filesAvailable, false);
    } finally { await s.close(); }
  });
});
