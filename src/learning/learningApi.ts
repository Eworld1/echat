import { apiUrl } from '../services/apiBase';
import { deviceId, privateHeaders, readResponse } from '../services/api';

/** eChat Learning API. Every call carries the eChat login; the server decides what each person may do. */
export interface LearningProfileView { userId: string; name: string; avatar: string; headline: string; bio: string; saved: boolean; updatedAt: number | null }
export interface LearningNotificationView { id: string; kind: string; title: string; body: string; link: string; read: boolean; createdAt: number }
export type CourseRole = 'learner' | 'teaching_assistant' | 'instructor' | 'course_admin';
export const ROLE_LABEL: Record<CourseRole, string> = { learner: 'Learner', teaching_assistant: 'Teaching assistant', instructor: 'Instructor', course_admin: 'Course admin' };
export const CATEGORIES = ['Technology', 'Business', 'Languages', 'Science', 'Mathematics', 'Arts & Design', 'Health', 'Education', 'Personal growth', 'Other'] as const;
export const LEVELS = [['all', 'All levels'], ['beginner', 'Beginner'], ['intermediate', 'Intermediate'], ['advanced', 'Advanced']] as const;
export interface PersonView { userId: string; name: string; avatar: string }
export interface CourseView {
  id: string; title: string; summary: string; description: string; category: string; level: string;
  status: 'draft' | 'published' | 'suspended'; listed: boolean; enrollment: 'open' | 'code'; memberCount: number;
  createdAt: number; publishedAt: number | null; owner: PersonView; myRole: CourseRole | null;
  team?: (PersonView & { role: CourseRole })[]; inviteCode: string | null; moderationReason: string; myProgress?: number | null;
  can: { edit: boolean; publish: boolean; delete: boolean; manageMembers: boolean; invite: boolean; viewMembers: boolean; moderate: boolean; enroll: boolean; leave: boolean };
}
export type MaterialKind = 'pdf' | 'document' | 'presentation' | 'spreadsheet' | 'video' | 'audio' | 'image' | 'text';
export interface MaterialView { id: string; courseId: string; lessonId: string | null; title: string; kind: MaterialKind; fileName: string; size: number; downloadable: boolean; createdAt: number; bookmarked: boolean; canDownload: boolean; courseTitle?: string }
export interface LessonView { id: string; order: number; title: string; body: string; status: 'draft' | 'published'; publishedAt: number | null; createdAt: number; updatedAt: number; materials: MaterialView[]; done?: boolean }
export interface LessonsView { lessons: LessonView[]; courseFiles: MaterialView[]; canManage: boolean; canTrack?: boolean; filesAvailable: boolean; limits: { fileMb: number; videoMb: number; extensions: string[] } }
export interface CourseInput { title?: string; summary?: string; description?: string; category?: string; level?: string; listed?: boolean; enrollment?: 'open' | 'code' }

export interface AssignmentInput { title?: string; instructions?: string; dueAt?: number | null; maxPoints?: number; allowLate?: boolean; allowFiles?: boolean; allowText?: boolean }
export interface AssignmentView { id: string; courseId: string; title: string; instructions: string; dueAt: number | null; maxPoints: number; allowLate: boolean; allowFiles: boolean; allowText: boolean; status: 'draft' | 'published'; publishedAt: number | null; createdAt: number }
export interface GradeView { points: number; maxPoints: number; feedback: string; gradedAt: number; gradedBy: string }
export interface SubmissionView { id: string; userId: string; text: string; status: 'draft' | 'submitted' | 'graded'; submittedAt: number | null; late: boolean; files: { id: string; fileName: string; size: number; kind: MaterialKind }[]; grade: GradeView | null }
export interface AssignmentsView { assignments: (AssignmentView & { counts?: { submitted: number; graded: number }; mine?: SubmissionView | null })[]; canManage: boolean; canGrade: boolean; canSubmit: boolean }
export interface AssignmentDetailView { assignment: AssignmentView; pastDue: boolean; canManage: boolean; canGrade: boolean; canSubmit: boolean; maxFiles: number; mine?: SubmissionView | null; submissions?: (SubmissionView & { student: PersonView })[] }
export type QuestionType = 'single' | 'multiple' | 'true_false' | 'short';
export interface QuestionInput { type: QuestionType; prompt: string; points: number; options?: string[]; correct: string[] }
export interface QuestionView { id: string; order: number; type: QuestionType; prompt: string; options: { id: string; text: string }[]; points: number; correct?: string[] }
export interface QuizInput { title?: string; description?: string; dueAt?: number | null; timeLimitMinutes?: number | null; attemptsAllowed?: number; showAnswers?: 'never' | 'after_submit' }
export interface QuizView { id: string; courseId: string; title: string; description: string; status: 'draft' | 'published'; dueAt: number | null; timeLimitMinutes: number | null; attemptsAllowed: number; showAnswers: 'never' | 'after_submit'; questionCount: number; maxScore: number; publishedAt: number | null }
export interface QuizzesView { quizzes: (QuizView & { attemptCount?: number; myAttempts?: number; bestScore?: number | null })[]; canManage: boolean; canTake: boolean }
export interface QuizDetailView {
  quiz: QuizView; canManage: boolean; canTake: boolean; isTeam: boolean; questions: QuestionView[];
  attempts: { id: string; score: number; maxScore: number; submittedAt: number | null; overtime?: boolean; student?: PersonView }[];
  openAttempt?: { id: string; startedAt: number; endsAt: number | null; answers: Record<string, string[]> } | null; attemptsLeft?: number;
}
export interface QuizResultView { score: number; maxScore: number; overtime: boolean; review?: (QuestionView & { given: string[]; earned: number })[] }
export interface GradeRowView { kind: 'assignment' | 'quiz'; targetId: string; title: string; points: number; maxPoints: number; feedback: string; gradedAt: number }
export interface GradesView { grades?: GradeRowView[]; average?: number | null; columns?: { id: string; title: string }[]; students?: (PersonView & { grades: GradeRowView[]; average: number | null })[] }
export type ClassStatus = 'scheduled' | 'live' | 'ended' | 'cancelled';
export interface ClassView { id: string; courseId: string; title: string; description: string; startsAt: number; durationMinutes: number; status: ClassStatus; startedAt: number | null; endedAt: number | null; host: string; attended?: boolean; attendeeCount?: number; courseTitle?: string }
export interface ClassesView { classes: ClassView[]; canHost: boolean; available: boolean }
export interface ClassDetailView { class: ClassView; canHost: boolean; canJoin: boolean; available: boolean; attendance?: (PersonView & { firstJoinedAt: number; joins: number })[] }
export interface ClassInput { title?: string; description?: string; startsAt?: number; durationMinutes?: number; notify?: boolean }
export interface ProgressView {
  percent: number | null; completed: boolean;
  lessons: { done: number; total: number }; assignments: { handedIn: number; late: number; total: number }; quizzes: { taken: number; total: number };
  classes: { attended: number; held: number }; attendanceRate: number | null; averageGrade: number | null; lastActiveAt: number | null;
}
export interface ReportView {
  course: { id: string; title: string };
  summary: { learners: number; completed: number; averageProgress: number | null; averageGrade: number | null; averageAttendance: number | null; lessons: number; assignments: number; quizzes: number; classesHeld: number };
  learners: (PersonView & ProgressView & { joinedAt: number })[];
  assignments: { id: string; title: string; dueAt: number | null; handedIn: number; late: number; graded: number; averageGrade: number | null; of: number }[];
  quizzes: { id: string; title: string; taken: number; averageScore: number | null; of: number }[];
  classes: { id: string; title: string; startedAt: number; attended: number; of: number }[];
}
export interface PendingWorkView { id: string; courseId: string; courseTitle: string; title: string; dueAt: number | null; late: boolean; kind: 'assignment' | 'quiz' }

export interface LearningDashboardView {
  profile: LearningProfileView;
  overview: { enrolledCourses: number; upcomingClasses: number; pendingAssignments: number; completedCourses: number };
  enrolledCourses: CourseView[];
  upcomingClasses: ClassView[];
  pendingAssignments: PendingWorkView[];
  recentMaterials: MaterialView[];
  savedMaterials: MaterialView[];
  notifications: LearningNotificationView[];
  unreadNotifications: number;
  progress: { coursesCompleted: number; coursesInProgress: number; averageGrade: number | null; attendanceRate: number | null };
  canCreateCourse: boolean;
  isPlatformAdmin: boolean;
}

const assignmentPath = (courseId: string, id: string) => `/courses/${encodeURIComponent(courseId)}/assignments/${encodeURIComponent(id)}`;
const classPath = (courseId: string, id: string) => `/courses/${encodeURIComponent(courseId)}/classes/${encodeURIComponent(id)}`;
const quizPath = (courseId: string, id: string) => `/courses/${encodeURIComponent(courseId)}/quizzes/${encodeURIComponent(id)}`;

/** Send a file with real upload progress (0-100) and cancel; resolves with the server's JSON answer. */
async function uploadWithProgress<T>(path: string, file: File, options: { onProgress?: (percent: number) => void; signal?: AbortSignal }): Promise<T> {
  const headers = await privateHeaders({ 'Content-Type': file.type || 'application/octet-stream', 'x-device-id': deviceId() });
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', apiUrl(`/api/learning${path}`));
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = event => { if (event.lengthComputable) options.onProgress?.(Math.min(99, Math.round((event.loaded / event.total) * 100))); };
    xhr.onload = () => {
      let body: (T & { error?: string }) | null = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && body) { options.onProgress?.(100); resolve(body); }
      else reject(new Error(body?.error || (xhr.status === 413 ? 'This file is too big.' : 'The file could not be uploaded. Please try again.')));
    };
    xhr.onerror = () => reject(new Error(navigator.onLine === false ? 'No internet connection. The file was not uploaded.' : 'The upload was interrupted. Please try again.'));
    xhr.onabort = () => reject(Object.assign(new Error('Upload cancelled.'), { code: 'cancelled' }));
    options.signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });
}

async function request<T>(path: string, init: RequestInit = {}, fallback = 'Could not load eChat Learning. Please try again.'): Promise<T> {
  const res = await fetch(apiUrl(`/api/learning${path}`), { cache: 'no-store', ...init, headers: await privateHeaders() });
  return readResponse<T>(res, fallback);
}

export const learningApi = {
  status: () => request<{ enabled: boolean; signedIn: boolean }>('/status'),
  dashboard: () => request<LearningDashboardView>('/dashboard'),
  saveProfile: (changes: { headline?: string; bio?: string }) => request<{ profile: LearningProfileView }>('/me', { method: 'PUT', body: JSON.stringify(changes) }, 'Could not save your learning profile. Please try again.'),
  browse: (q = '', category = '') => request<{ courses: CourseView[] }>(`/courses?${new URLSearchParams({ ...(q ? { q } : {}), ...(category ? { category } : {}) })}`),
  course: (id: string) => request<{ course: CourseView }>(`/courses/${encodeURIComponent(id)}`, {}, 'Could not open this course.'),
  createCourse: (input: CourseInput) => request<{ course: CourseView }>('/courses', { method: 'POST', body: JSON.stringify(input) }, 'Could not create the course. Please try again.'),
  updateCourse: (id: string, input: CourseInput) => request<{ course: CourseView }>(`/courses/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }, 'Could not save the course. Please try again.'),
  setPublished: (id: string, publish: boolean) => request<{ course: CourseView }>(`/courses/${encodeURIComponent(id)}/${publish ? 'publish' : 'unpublish'}`, { method: 'POST' }, 'Could not change the course. Please try again.'),
  deleteCourse: (id: string) => request<{ deleted: boolean }>(`/courses/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'Could not delete the course. Please try again.'),
  newInviteCode: (id: string, disable = false) => request<{ course: CourseView }>(`/courses/${encodeURIComponent(id)}/invite-code`, { method: 'POST', body: JSON.stringify(disable ? { disable: true } : {}) }, 'Could not change the invite code.'),
  enroll: (id: string) => request<{ course: CourseView }>(`/courses/${encodeURIComponent(id)}/enroll`, { method: 'POST' }, 'Could not join the course. Please try again.'),
  join: (code: string) => request<{ course: CourseView }>('/join', { method: 'POST', body: JSON.stringify({ code }) }, 'Could not join with that code. Please try again.'),
  leave: (id: string) => request<{ left: boolean }>(`/courses/${encodeURIComponent(id)}/leave`, { method: 'POST' }, 'Could not leave the course. Please try again.'),
  members: (id: string) => request<{ members: (PersonView & { role: CourseRole; joinedAt: number })[] }>(`/courses/${encodeURIComponent(id)}/members`, {}, 'Could not load the members.'),
  setRole: (id: string, userId: string, role: CourseRole) => request<{ member: PersonView & { role: CourseRole } }>(`/courses/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, { method: 'PATCH', body: JSON.stringify({ role }) }, 'Could not change the role.'),
  removeMember: (id: string, userId: string) => request<{ removed: boolean }>(`/courses/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' }, 'Could not remove this person.'),
  moderate: (id: string, action: 'suspend' | 'restore' | 'remove', reason: string) => request<{ course: CourseView | null }>(`/courses/${encodeURIComponent(id)}/moderate`, { method: 'POST', body: JSON.stringify({ action, reason }) }, 'Could not update the course.'),
  lessons: (courseId: string) => request<LessonsView>(`/courses/${encodeURIComponent(courseId)}/lessons`, {}, 'Could not load the lessons.'),
  createLesson: (courseId: string, input: { title: string; body?: string }) => request<{ lesson: LessonView }>(`/courses/${encodeURIComponent(courseId)}/lessons`, { method: 'POST', body: JSON.stringify(input) }, 'Could not add the lesson.'),
  updateLesson: (courseId: string, lessonId: string, input: { title?: string; body?: string; status?: 'draft' | 'published'; order?: number }) => request<{ lesson: LessonView }>(`/courses/${encodeURIComponent(courseId)}/lessons/${encodeURIComponent(lessonId)}`, { method: 'PATCH', body: JSON.stringify(input) }, 'Could not save the lesson.'),
  deleteLesson: (courseId: string, lessonId: string) => request<{ deleted: boolean }>(`/courses/${encodeURIComponent(courseId)}/lessons/${encodeURIComponent(lessonId)}`, { method: 'DELETE' }, 'Could not delete the lesson.'),
  updateMaterial: (courseId: string, materialId: string, input: { title?: string; downloadable?: boolean; lessonId?: string | null }) => request<{ material: MaterialView }>(`/courses/${encodeURIComponent(courseId)}/materials/${encodeURIComponent(materialId)}`, { method: 'PATCH', body: JSON.stringify(input) }, 'Could not save the file.'),
  deleteMaterial: (courseId: string, materialId: string) => request<{ deleted: boolean }>(`/courses/${encodeURIComponent(courseId)}/materials/${encodeURIComponent(materialId)}`, { method: 'DELETE' }, 'Could not delete the file.'),
  materialLink: (courseId: string, materialId: string, mode: 'view' | 'download') => request<{ url: string }>(`/courses/${encodeURIComponent(courseId)}/materials/${encodeURIComponent(materialId)}/link?mode=${mode}`, {}, 'Could not open the file.'),
  searchMaterials: (courseId: string, q: string) => request<{ materials: MaterialView[] }>(`/courses/${encodeURIComponent(courseId)}/materials?q=${encodeURIComponent(q)}`, {}, 'Could not search the files.'),
  bookmark: (courseId: string, materialId: string, saved: boolean) => request<{ bookmarked: boolean }>(`/courses/${encodeURIComponent(courseId)}/materials/${encodeURIComponent(materialId)}/bookmark`, { method: 'POST', body: JSON.stringify({ saved }) }, 'Could not save the bookmark.'),
  /** Upload a lesson file with progress (0-100). Resolves with the saved file; the server checks its real type. */
  async uploadMaterial(courseId: string, file: File, options: { title: string; lessonId: string | null; downloadable: boolean; onProgress?: (percent: number) => void; signal?: AbortSignal }): Promise<MaterialView> {
    const query = new URLSearchParams({ fileName: file.name, title: options.title, downloadable: String(options.downloadable), ...(options.lessonId ? { lessonId: options.lessonId } : {}) });
    const body = await uploadWithProgress<{ material?: MaterialView }>(`/courses/${encodeURIComponent(courseId)}/materials?${query}`, file, options);
    if (!body.material) throw new Error('The file could not be uploaded. Please try again.');
    return body.material;
  },
  // ---- assignments, quizzes and grades (Stage 4b) ----
  assignments: (courseId: string) => request<AssignmentsView>(`/courses/${encodeURIComponent(courseId)}/assignments`, {}, 'Could not load the assignments.'),
  assignment: (courseId: string, id: string) => request<AssignmentDetailView>(`${assignmentPath(courseId, id)}`, {}, 'Could not open this assignment.'),
  createAssignment: (courseId: string, input: AssignmentInput) => request<{ assignment: AssignmentView }>(`/courses/${encodeURIComponent(courseId)}/assignments`, { method: 'POST', body: JSON.stringify(input) }, 'Could not add the assignment.'),
  updateAssignment: (courseId: string, id: string, input: AssignmentInput & { status?: 'draft' | 'published' }) => request<{ assignment: AssignmentView }>(assignmentPath(courseId, id), { method: 'PATCH', body: JSON.stringify(input) }, 'Could not save the assignment.'),
  deleteAssignment: (courseId: string, id: string) => request<{ deleted: boolean }>(assignmentPath(courseId, id), { method: 'DELETE' }, 'Could not delete the assignment.'),
  async uploadSubmissionFile(courseId: string, id: string, file: File, options: { onProgress?: (percent: number) => void; signal?: AbortSignal } = {}): Promise<SubmissionView> {
    const body = await uploadWithProgress<{ mine?: SubmissionView }>(`${assignmentPath(courseId, id)}/files?${new URLSearchParams({ fileName: file.name })}`, file, options);
    if (!body.mine) throw new Error('The file could not be uploaded. Please try again.');
    return body.mine;
  },
  removeSubmissionFile: (courseId: string, id: string, fileId: string) => request<{ mine: SubmissionView }>(`${assignmentPath(courseId, id)}/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' }, 'Could not remove the file.'),
  submit: (courseId: string, id: string, text: string) => request<{ mine: SubmissionView }>(`${assignmentPath(courseId, id)}/submit`, { method: 'POST', body: JSON.stringify({ text }) }, 'Could not hand in your work. Please try again.'),
  submissionFileLink: (courseId: string, id: string, userId: string, fileId: string, mode: 'view' | 'download') => request<{ url: string }>(`${assignmentPath(courseId, id)}/submissions/${encodeURIComponent(userId)}/files/${encodeURIComponent(fileId)}?mode=${mode}`, {}, 'Could not open the file.'),
  grade: (courseId: string, id: string, userId: string, points: number, feedback: string) => request<{ submission: SubmissionView & { student: PersonView } }>(`${assignmentPath(courseId, id)}/submissions/${encodeURIComponent(userId)}/grade`, { method: 'POST', body: JSON.stringify({ points, feedback }) }, 'Could not save the grade.'),
  returnWork: (courseId: string, id: string, userId: string, note: string) => request<{ returned: boolean }>(`${assignmentPath(courseId, id)}/submissions/${encodeURIComponent(userId)}/return`, { method: 'POST', body: JSON.stringify({ note }) }, 'Could not hand the work back.'),
  quizzes: (courseId: string) => request<QuizzesView>(`/courses/${encodeURIComponent(courseId)}/quizzes`, {}, 'Could not load the quizzes.'),
  quiz: (courseId: string, id: string) => request<QuizDetailView>(quizPath(courseId, id), {}, 'Could not open this quiz.'),
  createQuiz: (courseId: string, input: QuizInput) => request<{ quiz: QuizView }>(`/courses/${encodeURIComponent(courseId)}/quizzes`, { method: 'POST', body: JSON.stringify(input) }, 'Could not add the quiz.'),
  updateQuiz: (courseId: string, id: string, input: QuizInput & { status?: 'draft' | 'published' }) => request<{ quiz: QuizView }>(quizPath(courseId, id), { method: 'PATCH', body: JSON.stringify(input) }, 'Could not save the quiz.'),
  deleteQuiz: (courseId: string, id: string) => request<{ deleted: boolean }>(quizPath(courseId, id), { method: 'DELETE' }, 'Could not delete the quiz.'),
  saveQuestions: (courseId: string, id: string, questions: QuestionInput[]) => request<{ questions: QuestionView[] }>(`${quizPath(courseId, id)}/questions`, { method: 'PUT', body: JSON.stringify({ questions }) }, 'Could not save the questions.'),
  startAttempt: (courseId: string, id: string) => request<{ attemptId: string; resumed: boolean }>(`${quizPath(courseId, id)}/attempts`, { method: 'POST' }, 'Could not start the quiz.'),
  submitAttempt: (courseId: string, id: string, attemptId: string, answers: Record<string, string[]>) => request<QuizResultView>(`${quizPath(courseId, id)}/attempts/${encodeURIComponent(attemptId)}/submit`, { method: 'POST', body: JSON.stringify({ answers }) }, 'Could not hand in the quiz. Please try again.'),
  classes: (courseId: string) => request<ClassesView>(`/courses/${encodeURIComponent(courseId)}/classes`, {}, 'Could not load the classes.'),
  liveClass: (courseId: string, id: string) => request<ClassDetailView>(classPath(courseId, id), {}, 'Could not open this class.'),
  scheduleClass: (courseId: string, input: ClassInput) => request<{ class: ClassView }>(`/courses/${encodeURIComponent(courseId)}/classes`, { method: 'POST', body: JSON.stringify(input) }, 'Could not schedule the class.'),
  updateClass: (courseId: string, id: string, input: ClassInput & { status?: 'cancelled' }) => request<{ class: ClassView }>(classPath(courseId, id), { method: 'PATCH', body: JSON.stringify(input) }, 'Could not save the class.'),
  startClass: (courseId: string, id: string) => request<{ class: ClassView }>(`${classPath(courseId, id)}/start`, { method: 'POST' }, 'Could not start the class.'),
  endClass: (courseId: string, id: string) => request<{ class: ClassView }>(`${classPath(courseId, id)}/end`, { method: 'POST' }, 'Could not end the class.'),
  joinClass: (courseId: string, id: string) => request<{ url: string; token: string; identity: string; teacher: boolean }>(`${classPath(courseId, id)}/join`, { method: 'POST' }, 'Could not join the class.'),
  moderateClass: (courseId: string, id: string, input: { action: 'mute' | 'remove'; identity: string; trackSid?: string }) => request<{ done: boolean }>(`${classPath(courseId, id)}/moderate`, { method: 'POST', body: JSON.stringify(input) }, 'Could not do that.'),
  progress: (courseId: string) => request<{ progress: ProgressView | null }>(`/courses/${encodeURIComponent(courseId)}/progress`, {}, 'Could not load your progress.'),
  markLessonDone: (courseId: string, lessonId: string, done: boolean) => request<{ done: boolean }>(`/courses/${encodeURIComponent(courseId)}/lessons/${encodeURIComponent(lessonId)}/done`, { method: 'POST', body: JSON.stringify({ done }) }, 'Could not save that.'),
  report: (courseId: string) => request<ReportView>(`/courses/${encodeURIComponent(courseId)}/report`, {}, 'Could not load the report.'),
  /** The learner table as a spreadsheet file (CSV), downloaded with the eChat login. */
  async downloadReport(courseId: string) {
    const res = await fetch(apiUrl(`/api/learning/courses/${encodeURIComponent(courseId)}/report.csv`), { cache: 'no-store', headers: await privateHeaders() });
    if (!res.ok) { await readResponse(res, 'Could not download the report.'); return; }
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || 'course-report.csv';
    const url = URL.createObjectURL(await res.blob());
    const link = document.createElement('a'); link.href = url; link.download = name; document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  },
  grades: (courseId: string) => request<GradesView>(`/courses/${encodeURIComponent(courseId)}/grades`, {}, 'Could not load the grades.'),
  markNotificationsRead: (ids?: string[]) => request<{ changed: number }>('/notifications/read', { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) })
};
