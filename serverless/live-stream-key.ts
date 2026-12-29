import { IngressAudioEncodingPreset, IngressAudioOptions, IngressClient, IngressInput, IngressVideoEncodingPreset, IngressVideoOptions, TrackSource } from 'livekit-server-sdk';

/**
 * Premium quality for streaming apps (OBS…): LiveKit transcodes the RTMP input into 3 simulcast
 * layers (1080p / 720p-class / low) at 30 fps so every viewer gets the best layer their internet
 * and screen allow, plus stereo Opus audio. Bump the version to re-apply to existing keys.
 */
const INGRESS_QUALITY_VERSION = 'h264-1080p30-3layers-opus-stereo-v1';
function ingressQualityOptions() {
  return {
    video: new IngressVideoOptions({ source: TrackSource.CAMERA, encodingOptions: { case: 'preset', value: IngressVideoEncodingPreset.H264_1080P_30FPS_3_LAYERS } }),
    audio: new IngressAudioOptions({ source: TrackSource.MICROPHONE, encodingOptions: { case: 'preset', value: IngressAudioEncodingPreset.OPUS_STEREO_96KBPS } })
  };
}
import type { DocumentData } from 'firebase-admin/firestore';
import { firestore, hostLiveRef, requireLiveKit } from './live.js';

export { describeLiveKitError } from './live.js';

export interface LiveStreamIngress {
  streamKey: string;
  serverUrl: string;
  ingestConfigured: boolean;
}

interface StoredLiveStreamIngress extends LiveStreamIngress {
  ingressId: string;
}

function getIngressClient(): IngressClient {
  const liveKit = requireLiveKit();
  const apiHost = liveKit.url.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
  return new IngressClient(apiHost, liveKit.apiKey, liveKit.apiSecret);
}

function storedIngress(data: DocumentData | undefined): StoredLiveStreamIngress | null {
  if (!data) return null;
  const streamKey = String(data.streamKey || '');
  const serverUrl = String(data.streamServerUrl || '');
  const ingressId = String(data.streamIngressId || '');
  return streamKey && serverUrl && ingressId
    ? { streamKey, serverUrl, ingressId, ingestConfigured: true }
    : null;
}

/**
 * A stream key is a LiveKit RTMP ingress. On LiveKit's free Build plan at most 2 may EXIST in the project
 * (streaming or not), so one is only made when the person asks for a key (never just by opening the laptop
 * page, and never for phone lives: those publish straight into their room over WebRTC).
 */
async function createLiveStreamIngress(uid: string) {
  const ingressClient = getIngressClient();
  const roomName = `echat-obs-${uid}`;
  const participantIdentity = `obs-${uid}`;
  const ingress = await ingressClient.createIngress(IngressInput.RTMP_INPUT, {
    name: `Echat RTMP ${uid}`,
    roomName,
    participantIdentity,
    participantName: 'Echat Streaming Software',
    enableTranscoding: true,
    ...ingressQualityOptions()
  }).catch(error => {
    if (/limit/i.test(String((error as Error)?.message || ''))) {
      throw Object.assign(new Error('All stream keys on this Echat video plan are in use. Going live from your phone still works.'), { status: 503, code: 'ingress-limit' });
    }
    throw error;
  });
  if (!ingress.ingressId || !ingress.url || !ingress.streamKey) {
    throw Object.assign(new Error('LiveKit did not return a complete RTMP ingress configuration.'), {
      status: 502,
      code: 'livekit-ingress-incomplete'
    });
  }
  return { ingressClient, ingress };
}

function toResponse(ingress: StoredLiveStreamIngress): LiveStreamIngress {
  return {
    streamKey: ingress.streamKey,
    serverUrl: ingress.serverUrl,
    ingestConfigured: true
  };
}

async function saveIngress(uid: string, ingressId: string, serverUrl: string, streamKey: string): Promise<void> {
  await firestore.collection('users').doc(uid).set({
    streamKey,
    streamServerUrl: serverUrl,
    streamIngressId: ingressId,
    streamIngressQuality: INGRESS_QUALITY_VERSION,
    streamKeyUpdatedAt: Date.now()
  }, { merge: true });
}

/** The person's stream key if they already have one (it still exists in LiveKit); never makes one. */
export async function findLiveStreamIngress(uid: string): Promise<LiveStreamIngress | null> {
  const saved = storedIngress((await firestore.collection('users').doc(uid).get()).data());
  if (!saved) return null;
  const found = await getIngressClient().listIngress({ ingressId: saved.ingressId });
  return found.some(ingress => ingress.ingressId === saved.ingressId) ? toResponse(saved) : null;
}

export async function getOrCreateLiveStreamIngress(uid: string): Promise<LiveStreamIngress> {
  const userReference = firestore.collection('users').doc(uid);
  const profile = await userReference.get();
  const saved = storedIngress(profile.data());
  const ingressClient = getIngressClient();

  if (saved) {
    const activeIngresses = await ingressClient.listIngress({ ingressId: saved.ingressId });
    const current = activeIngresses.find(ingress => ingress.ingressId === saved.ingressId);
    if (current) {
      // Upgrade older keys to the HD preset in place (same key, same URL). Only while OBS is not
      // streaming; otherwise it is retried next time the key is loaded.
      if (profile.data()?.streamIngressQuality !== INGRESS_QUALITY_VERSION && ![1, 2].includes(Number(current.state?.status ?? 0))) {
        try {
          await ingressClient.updateIngress(saved.ingressId, { name: current.name, roomName: current.roomName, participantIdentity: current.participantIdentity, participantName: current.participantName, enableTranscoding: true, ...ingressQualityOptions() });
          await userReference.set({ streamIngressQuality: INGRESS_QUALITY_VERSION }, { merge: true });
        } catch (error) {
          console.warn('[Live RTMP] Could not upgrade the stream key to HD yet', error instanceof Error ? error.message : error);
        }
      }
      return toResponse(saved);
    }
  }

  const { ingressClient: client, ingress } = await createLiveStreamIngress(uid);
  try {
    await saveIngress(uid, ingress.ingressId, ingress.url, ingress.streamKey);
  } catch (error) {
    await client.deleteIngress(ingress.ingressId).catch(cleanupError => {
      console.error('[Live RTMP] Could not remove an unpersisted ingress.', cleanupError);
    });
    throw error;
  }
  return toResponse({
    ingressId: ingress.ingressId,
    serverUrl: ingress.url,
    streamKey: ingress.streamKey,
    ingestConfigured: true
  });
}

export async function resetLiveStreamIngress(uid: string): Promise<LiveStreamIngress> {
  const userReference = firestore.collection('users').doc(uid);
  const profile = await userReference.get();
  const previous = storedIngress(profile.data());
  const { ingressClient, ingress } = await createLiveStreamIngress(uid);

  try {
    if (previous) {
      const oldIngresses = await ingressClient.listIngress({ ingressId: previous.ingressId });
      if (oldIngresses.some(item => item.ingressId === previous.ingressId)) {
        await ingressClient.deleteIngress(previous.ingressId);
      }
    }
    await saveIngress(uid, ingress.ingressId, ingress.url, ingress.streamKey);
    await hostLiveRef(uid).set({ holdUntilOffAir: false }, { merge: true }).catch(() => {});
  } catch (error) {
    await ingressClient.deleteIngress(ingress.ingressId).catch(cleanupError => {
      console.error('[Live RTMP] Could not remove an incomplete key reset ingress.', cleanupError);
    });
    throw error;
  }

  return toResponse({
    ingressId: ingress.ingressId,
    serverUrl: ingress.url,
    streamKey: ingress.streamKey,
    ingestConfigured: true
  });
}

/* ------------------------------------------------------------------ admin: stream key audit */
const RTMP_ROOM = 'echat-obs-';
const ON_AIR_STATUSES = new Set([1, 2]); // ENDPOINT_BUFFERING, ENDPOINT_PUBLISHING
const STATUS_NAMES = ['inactive', 'buffering', 'publishing', 'error', 'complete'];

export interface IngressAuditItem {
  /** Last 6 characters only (enough to tell them apart; the full id and the key are never sent). */
  id: string;
  ownerUid: string;
  ownerName: string;
  status: string;
  streaming: boolean;
  /** The owner's account points at this key (the one the laptop page shows). */
  inUse: boolean;
  /** An Echat key no account points at and not streaming: safe to remove. */
  orphan: boolean;
  echat: boolean;
}

/**
 * Every ingress in the LiveKit project, with what Echat knows about it. Orphans are Echat stream keys that no
 * account uses any more (e.g. left behind by an interrupted Reset Key) and that are not streaming.
 * remove=true deletes exactly those, each re-checked just before deleting; never one that is streaming,
 * never one an account uses, never one that is not Echat's.
 */
export async function auditStreamKeys(remove = false): Promise<{ items: IngressAuditItem[]; removed: number; limit: number }> {
  const client = getIngressClient();
  const list = await client.listIngress({});
  const owners = [...new Set(list.map(ingress => String(ingress.roomName || '')).filter(room => room.startsWith(RTMP_ROOM)).map(room => room.slice(RTMP_ROOM.length)))];
  const profiles = new Map<string, DocumentData>();
  for (let start = 0; start < owners.length; start += 100) {
    const docs = await firestore.getAll(...owners.slice(start, start + 100).map(uid => firestore.collection('users').doc(uid)));
    for (const doc of docs) if (doc.exists) profiles.set(doc.id, doc.data() || {});
  }
  const items: Array<IngressAuditItem & { fullId: string }> = list.map(ingress => {
    const room = String(ingress.roomName || '');
    const echat = room.startsWith(RTMP_ROOM) && String(ingress.participantIdentity || '').startsWith('obs-');
    const ownerUid = echat ? room.slice(RTMP_ROOM.length) : '';
    const profile = profiles.get(ownerUid);
    const status = Number(ingress.state?.status ?? 0);
    const streaming = ON_AIR_STATUSES.has(status);
    const inUse = Boolean(profile && profile.streamIngressId === ingress.ingressId);
    return { fullId: ingress.ingressId, id: ingress.ingressId.slice(-6), ownerUid, ownerName: String(profile?.name || ''), status: STATUS_NAMES[status] || String(status), streaming, inUse, echat, orphan: echat && !inUse && !streaming };
  });
  let removed = 0;
  if (remove) {
    for (const item of items.filter(entry => entry.orphan)) {
      // Re-check this one key just before deleting it: still there, still not streaming, still nobody's key.
      const again = (await client.listIngress({ ingressId: item.fullId })).find(ingress => ingress.ingressId === item.fullId);
      const owner = (await firestore.collection('users').doc(item.ownerUid).get()).data();
      if (!again || ON_AIR_STATUSES.has(Number(again.state?.status ?? 0)) || owner?.streamIngressId === item.fullId) continue;
      await client.deleteIngress(item.fullId);
      console.info('[Live RTMP] removed an orphaned stream key', { id: item.id, ownerUid: item.ownerUid });
      removed += 1;
    }
  }
  const left = remove ? (await auditStreamKeys(false)).items : items.map(({ fullId: _fullId, ...rest }) => rest);
  return { items: left, removed, limit: 2 };
}
