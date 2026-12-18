/**
 * Who is looking (Privacy > Profile photo / About): the signed-in person of the current HTTP request.
 * Set once per request, after the login check, so `db.sanitizeUser` can hide a photo or About text from
 * people who may not see it without every route having to pass the viewer along.
 *
 * Outside a request (socket pushes, timers) there is no viewer: people are shown as a stranger would see
 * them. `asStranger` does the same inside a request, for payloads that go to other people (broadcasts).
 */
import { AsyncLocalStorage } from 'node:async_hooks';

type Store = { viewer: () => string };
const store = new AsyncLocalStorage<Store>();

/** Express middleware: remember how to read this request's (already checked) user id. */
export function viewerContext(read: () => string, next: () => void): void {
  store.run({ viewer: read }, next);
}

/** The current request's signed-in user id, or '' (a stranger). */
export function currentViewerId(): string {
  try { return store.getStore()?.viewer() || ''; } catch { return ''; }
}

/** Build something as a stranger would see it (for payloads sent to many people). */
export function asStranger<T>(build: () => T): T {
  return store.run({ viewer: () => '' }, build);
}
