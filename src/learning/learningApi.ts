import { apiUrl } from '../services/apiBase';
import { privateHeaders, readResponse } from '../services/api';

/** eChat Learning API. Every call carries the eChat login; the server decides what each person may do. */
export interface LearningProfileView { userId: string; name: string; avatar: string; headline: string; bio: string; saved: boolean; updatedAt: number | null }
export interface LearningNotificationView { id: string; kind: string; title: string; body: string; link: string; read: boolean; createdAt: number }
export interface LearningDashboardView {
  profile: LearningProfileView;
  overview: { enrolledCourses: number; upcomingClasses: number; pendingAssignments: number; completedCourses: number };
  enrolledCourses: unknown[];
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
  markNotificationsRead: (ids?: string[]) => request<{ changed: number }>('/notifications/read', { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) })
};
