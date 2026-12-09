import { apiUrl } from '../services/apiBase';
import { privateHeaders, readResponse } from '../services/api';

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
  team?: (PersonView & { role: CourseRole })[]; inviteCode: string | null; moderationReason: string;
  can: { edit: boolean; publish: boolean; delete: boolean; manageMembers: boolean; invite: boolean; viewMembers: boolean; moderate: boolean; enroll: boolean; leave: boolean };
}
export interface CourseInput { title?: string; summary?: string; description?: string; category?: string; level?: string; listed?: boolean; enrollment?: 'open' | 'code' }

export interface LearningDashboardView {
  profile: LearningProfileView;
  overview: { enrolledCourses: number; upcomingClasses: number; pendingAssignments: number; completedCourses: number };
  enrolledCourses: CourseView[];
  upcomingClasses: unknown[];
  pendingAssignments: unknown[];
  recentMaterials: unknown[];
  notifications: LearningNotificationView[];
  unreadNotifications: number;
  progress: { coursesCompleted: number; coursesInProgress: number; averageGrade: number | null; attendanceRate: number | null };
  canCreateCourse: boolean;
  isPlatformAdmin: boolean;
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
  markNotificationsRead: (ids?: string[]) => request<{ changed: number }>('/notifications/read', { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) })
};
