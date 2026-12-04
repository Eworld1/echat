/**
 * Facebook-style notification sections: Today, Yesterday, This week, Earlier (by the phone's own
 * calendar day, so 11 pm yesterday is "Yesterday" even if it was only 2 hours ago). Newest first inside
 * each section; sections always in that order. Used by the Notifications tab and the website's bell.
 */
export type NotificationSection = 'Today' | 'Yesterday' | 'This week' | 'Earlier';
const ORDER: NotificationSection[] = ['Today', 'Yesterday', 'This week', 'Earlier'];

const dayStart = (at: number, daysBack = 0): number => {
  const date = new Date(at);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - daysBack); // calendar days, safe across clock changes
  return date.getTime();
};

export function notificationSection(at: number, now = Date.now()): NotificationSection {
  if (!Number.isFinite(at) || at >= dayStart(now)) return 'Today'; // a phone clock a little behind: still Today
  if (at >= dayStart(now, 1)) return 'Yesterday';
  if (at >= dayStart(now, 6)) return 'This week';
  return 'Earlier';
}

export function groupNotifications<T extends { createdAt: number }>(items: T[], now = Date.now()): { section: NotificationSection; items: T[] }[] {
  const buckets = new Map<NotificationSection, T[]>();
  for (const item of [...items].sort((a, b) => Number(b.createdAt) - Number(a.createdAt))) {
    const section = notificationSection(Number(item.createdAt), now);
    buckets.set(section, [...(buckets.get(section) || []), item]);
  }
  return ORDER.filter(section => buckets.has(section)).map(section => ({ section, items: buckets.get(section)! }));
}

/** Small time next to each one: Just now, 5m, 2h, 1d, 3w, then the date. */
export function notificationTime(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 60) return 'Just now';
  const m = Math.floor(s / 60); if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60); if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24); if (d < 7) return `${d}d`;
  const w = Math.floor(d / 7); if (w < 5) return `${w}w`;
  return new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' });
}
