import type { ApiRequest, ApiResponse } from '../../serverless/live.js';
import { applyLiveCors, handleError, handleLiveOptions, sendJson, verifyLiveUser } from '../../serverless/live.js';
import auth from '../../serverless/live-routes/auth.js';
import current from '../../serverless/live-routes/current.js';
import end from '../../serverless/live-routes/end.js';
import heartbeat from '../../serverless/live-routes/heartbeat.js';
import like from '../../serverless/live-routes/like.js';
import publish from '../../serverless/live-routes/publish.js';
import react from '../../serverless/live-routes/react.js';
import rejoin from '../../serverless/live-routes/rejoin.js';
import stats from '../../serverless/live-routes/stats.js';
import room from '../../serverless/live-routes/room.js';
import rtmpDetails from '../../serverless/live-routes/rtmp-details.js';
import rtmpStatus from '../../serverless/live-routes/rtmp-status.js';
import schedule from '../../serverless/live-routes/schedule.js';
import start from '../../serverless/live-routes/start.js';
import status from '../../serverless/live-routes/status.js';
import { viewerPresence } from '../../serverless/live-routes/viewer.js';
import watch from '../../serverless/live-routes/watch.js';
import webhook from '../../serverless/live-routes/webhook.js';
import { auditStreamKeys, findLiveStreamIngress, getOrCreateLiveStreamIngress, resetLiveStreamIngress } from '../../serverless/live-stream-key.js';

async function handleStreamKey(req: ApiRequest, res: ApiResponse, reset = false): Promise<void> {
  applyLiveCors(req, res);
  res.setHeader('Cache-Control', 'no-store');
  if (handleLiveOptions(req, res)) return;
  const expectedMethod = reset ? 'POST' : 'GET';
  if (req.method !== expectedMethod) {
    return sendJson(res, 405, { error: 'Method not allowed', code: 'method-not-allowed' });
  }
  try {
    const { user } = await verifyLiveUser(req);
    // ?create=0: only show a key the person already has (opening the laptop page must not use up one of the
    // project's few stream keys). Without it (the "Create stream key" button, older apps): make one if needed.
    if (!reset && String(req.query?.create || '') === '0') {
      const existing = await findLiveStreamIngress(user.uid);
      return sendJson(res, 200, { success: true, ...(existing || { streamKey: '', serverUrl: '', ingestConfigured: false }) });
    }
    const ingress = reset
      ? await resetLiveStreamIngress(user.uid)
      : await getOrCreateLiveStreamIngress(user.uid);
    return sendJson(res, 200, { success: true, ...ingress });
  } catch (error) {
    return handleError(res, error, reset ? 'stream-key-reset' : 'stream-key');
  }
}

/**
 * GET/POST /api/live/stream-keys — Echat admins: every stream key (LiveKit ingress) in the project, which account
 * it belongs to, whether it is streaming, and which are orphans. POST { action: 'remove-orphans' } deletes only
 * those (see auditStreamKeys). Ids are shortened; keys are never sent.
 */
async function handleStreamKeyAudit(req: ApiRequest, res: ApiResponse): Promise<void> {
  applyLiveCors(req, res);
  res.setHeader('Cache-Control', 'no-store');
  if (handleLiveOptions(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed', code: 'method-not-allowed' });
  try {
    const { user } = await verifyLiveUser(req);
    if (!['admin', 'super_admin', 'developer'].includes(String(user.role)) && !user.isAdmin) return sendJson(res, 403, { error: 'Only Echat admins can see stream keys.', code: 'not-admin' });
    const remove = req.method === 'POST' && (req.body as { action?: string } | undefined)?.action === 'remove-orphans';
    return sendJson(res, 200, { success: true, ...(await auditStreamKeys(remove)) });
  } catch (error) {
    return handleError(res, error, 'stream-keys');
  }
}

const handlers: Record<string, (req: ApiRequest, res: ApiResponse) => Promise<void>> = {
  'stream-keys': handleStreamKeyAudit,
  auth,
  current,
  end,
  heartbeat,
  like,
  publish,
  react,
  rejoin,
  stats,
  room,
  'rtmp-details': rtmpDetails,
  'rtmp-status': rtmpStatus,
  schedule,
  start,
  status,
  'viewer/join': viewerPresence('join'),
  'viewer/leave': viewerPresence('leave'),
  watch,
  webhook,
  'stream-key': (req, res) => handleStreamKey(req, res),
  'stream-key/reset': (req, res) => handleStreamKey(req, res, true)
};

/** Every /api/live/<route> this function answers (a test checks that Vercel delivers each one here). */
export const liveRouteNames = Object.keys(handlers);

/**
 * Work out which /api/live/<route> was requested.
 * The URL path is the reliable source: outside Next.js, Vercel does not always fill
 * req.query.route for catch-all files (it may be missing or named "...route"), which
 * previously made every live call answer "Not found.". The query value is a fallback for
 * platforms that hand the function a rewritten URL such as /api/live/[...route]?route=start.
 */
export function resolveLiveRoute(req: Pick<ApiRequest, 'url' | 'query'>): string {
  const candidates: string[] = [];
  const pathname = String(req.url || '').split('?')[0] || '';
  const match = /\/api\/live\/(.+)$/.exec(pathname);
  if (match) {
    let value = match[1];
    try { value = decodeURIComponent(value); } catch { /* keep raw */ }
    candidates.push(value.replace(/\/+$/, ''));
  }
  const query = req.query || {};
  for (const raw of [query.route, query['...route']]) {
    if (raw) candidates.push((Array.isArray(raw) ? raw.join('/') : String(raw)).replace(/^\/+|\/+$/g, ''));
  }
  return candidates.find(route => route in handlers) || candidates[0] || '';
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  const route = resolveLiveRoute(req);
  const routeHandler = handlers[route];
  if (!routeHandler) {
    applyLiveCors(req, res);
    return sendJson(res, 404, { error: `Unknown live API route "/api/live/${route}".`, code: 'live-route-not-found' });
  }
  return routeHandler(req, res);
}
