import type { Notification } from '../types';

/** Notifications that belong to one Page (its follows, likes, comments, approvals): shown while using eChat as it. */
export const isPageNotification = (notification: Notification, pageId: string): boolean =>
  (notification.type === 'page_follow' && notification.targetId === pageId) ||
  Boolean(notification.link && notification.link.includes(`page=${encodeURIComponent(pageId)}`));
