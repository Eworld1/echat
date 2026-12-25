/**
 * Firestore free tier: a fixed number of read units per day, reset around midnight US Pacific time.
 * When it runs out, every read fails with RESOURCE_EXHAUSTED until the reset, so trying again sooner
 * only adds failed calls. This guard:
 *  - recognises the quota error (admin SDK code 8, "resource-exhausted", or the message text);
 *  - pauses non-essential background work until the reset (plus a little random spread), then
 *    backs off exponentially (with jitter) if Firestore is still refusing after that;
 *  - runs each background job one at a time (a slow run is never doubled by the next timer).
 * People's own requests are never blocked by it; only housekeeping waits.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;

export function isQuotaError(error: unknown): boolean {
  if (!error) return false;
  const code = (error as { code?: unknown }).code;
  if (code === 8 || code === 'resource-exhausted' || code === 'RESOURCE_EXHAUSTED') return true;
  const text = error instanceof Error ? error.message : String(error);
  return /RESOURCE_EXHAUSTED|resource-exhausted|Quota limit exceeded|quota exceeded/i.test(text);
}

/** Minutes US Pacific time is ahead of UTC at `at` (−480 in winter, −420 in summer). */
function pacificOffsetMinutes(at: number): number {
  try {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', timeZoneName: 'shortOffset' })
      .formatToParts(new Date(at)).find(part => part.type === 'timeZoneName')?.value || '';
    const match = name.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
    if (match) return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] || 0));
  } catch { /* no time-zone data: fall back to winter time */ }
  return -480;
}

/** The next midnight in US Pacific time (when the free Firestore quota resets), as a UTC timestamp. */
export function nextQuotaReset(now = Date.now()): number {
  const offset = pacificOffsetMinutes(now) * MINUTE;
  const localMidnight = Math.floor((now + offset) / DAY_MS) * DAY_MS + DAY_MS;
  // The offset can differ on the night the clocks change: use the one in force at that midnight.
  return localMidnight - pacificOffsetMinutes(localMidnight - offset) * MINUTE;
}

export class QuotaGuard {
  private pausedUntil = 0;
  private failures = 0;
  private readonly running = new Set<string>();

  constructor(private readonly random: () => number = Math.random) {}

  /** True while background Firestore work should wait. */
  isPaused(now = Date.now()): boolean { return now < this.pausedUntil; }
  resumesAt(): number { return this.pausedUntil; }

  /**
   * Firestore said the quota is used up. First time: wait for the daily reset + 2–15 minutes (spread so
   * jobs don't all start at once). Still refused after that: 15 min, 30 min, 1 h … up to 6 h, with jitter.
   */
  reportQuota(now = Date.now()): number {
    const jitter = (max: number) => Math.round(this.random() * max);
    const wait = this.failures === 0
      ? Math.max(nextQuotaReset(now) - now, 0) + 2 * MINUTE + jitter(13 * MINUTE)
      : Math.min(15 * MINUTE * 2 ** (this.failures - 1), 6 * 60 * MINUTE) + jitter(5 * MINUTE);
    this.failures += 1;
    this.pausedUntil = Math.max(this.pausedUntil, now + wait);
    return this.pausedUntil;
  }

  /** A Firestore call worked: back to normal. */
  reportOk(): void { this.failures = 0; this.pausedUntil = 0; }

  /**
   * Runs one background job: skipped while paused or while the same job is still running. A quota error
   * pauses all jobs; other errors are only logged. Returns the job's result, or null when it didn't run.
   */
  async run<T>(name: string, job: () => Promise<T>, log: Pick<Console, 'warn'> = console): Promise<T | null> {
    if (this.isPaused() || this.running.has(name)) return null;
    this.running.add(name);
    try {
      const result = await job();
      this.reportOk();
      return result;
    } catch (error) {
      if (isQuotaError(error)) {
        const until = this.reportQuota();
        log.warn(`[${name}] Firestore daily read quota is used up: background work paused until ${new Date(until).toISOString()}.`);
      } else {
        log.warn(`[${name}] failed:`, error instanceof Error ? error.message : error);
      }
      return null;
    } finally {
      this.running.delete(name);
    }
  }
}

/** One guard for the whole server: a quota error seen by any job pauses them all. */
export const firestoreGuard = new QuotaGuard();
