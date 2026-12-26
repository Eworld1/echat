import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk';

/**
 * Echat Learning live classes run on LiveKit (the same service as Go Live). The keys stay on the server:
 * the app only ever gets a short-lived ticket for one class room. Setup problems are reported as one word
 * (never a key or a value) in /api/health → learningClasses.
 */
export type ClassVideoStatus = 'ok' | 'checking' | 'not-configured' | 'url-invalid' | 'auth-failed' | 'unreachable' | 'error';

export interface ClassVideo {
  /** The address the app connects to (wss://…). */
  url: string;
  /** watchOnly: can join and watch, but never send camera, microphone or data (Live Connect viewers). */
  ticket: (options: { identity: string; name: string; room: string; teacher: boolean; minutes: number; metadata?: string; watchOnly?: boolean }) => Promise<string>;
  endRoom: (room: string) => Promise<void>;
  removePerson: (room: string, identity: string) => Promise<void>;
  mute: (room: string, identity: string, trackSid: string) => Promise<void>;
  /** Live Connect guests: let someone already in the room send camera + microphone (true), or take it back (false). */
  setPublish: (room: string, identity: string, allowed: boolean) => Promise<void>;
  check: () => Promise<ClassVideoStatus>;
}

export function readLiveKitConfig(env: Record<string, string | undefined>) {
  const url = String(env.LIVEKIT_URL || '').trim();
  const apiKey = String(env.LIVEKIT_API_KEY || '').trim();
  const apiSecret = String(env.LIVEKIT_API_SECRET || '').trim();
  const missing = [!url && 'LIVEKIT_URL', !apiKey && 'LIVEKIT_API_KEY', !apiSecret && 'LIVEKIT_API_SECRET'].filter(Boolean) as string[];
  if (missing.length) return { config: null, status: 'not-configured' as ClassVideoStatus, missing };
  if (!/^wss?:\/\/[^\s/]+/i.test(url)) return { config: null, status: 'url-invalid' as ClassVideoStatus, missing: [] };
  return { config: { url, apiKey, apiSecret }, status: 'checking' as ClassVideoStatus, missing: [] };
}

export function createClassVideo(config: { url: string; apiKey: string; apiSecret: string }): ClassVideo {
  const apiHost = config.url.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
  const rooms = new RoomServiceClient(apiHost, config.apiKey, config.apiSecret);
  const ignoreMissing = (error: unknown) => { if (!/not.?found|does not exist/i.test(String((error as Error)?.message || error))) throw error; };
  return {
    url: config.url,
    async ticket({ identity, name, room, teacher, minutes, metadata, watchOnly }) {
      const token = new AccessToken(config.apiKey, config.apiSecret, { identity, name, ttl: Math.max(15, Math.min(minutes, 9 * 60)) * 60, metadata });
      if (watchOnly) token.addGrant({ roomJoin: true, room, canSubscribe: true, canPublish: false, canPublishData: false });
      else token.addGrant({
        roomJoin: true, room, canSubscribe: true, canPublish: true, canPublishData: true,
        // Learners: camera and microphone. The teaching team can also share their screen.
        canPublishSources: teacher ? [TrackSource.CAMERA, TrackSource.MICROPHONE, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO] : [TrackSource.CAMERA, TrackSource.MICROPHONE]
      });
      return token.toJwt();
    },
    async endRoom(room) { await rooms.deleteRoom(room).catch(ignoreMissing); },
    async removePerson(room, identity) { await rooms.removeParticipant(room, identity).catch(ignoreMissing); },
    async mute(room, identity, trackSid) { await rooms.mutePublishedTrack(room, identity, trackSid, true); },
    async setPublish(room, identity, allowed) {
      // All permissions are set together (LiveKit replaces them). Taking it back also stops what they were sending.
      await rooms.updateParticipant(room, identity, {
        permission: { canSubscribe: true, canPublish: allowed, canPublishData: false, canPublishSources: allowed ? [TrackSource.CAMERA, TrackSource.MICROPHONE] : [] }
      });
    },
    async check() {
      try { await rooms.listRooms(['echat-health-check']); return 'ok'; }
      catch (error) {
        const text = String((error as Error)?.message || error);
        const status = Number((error as { status?: number })?.status);
        if (status === 401 || status === 403 || /unauthori[sz]ed|permission|invalid.*(key|token|signature)/i.test(text)) return 'auth-failed';
        if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|fetch failed|network|getaddrinfo|timeout/i.test(text)) return 'unreachable';
        return 'error';
      }
    }
  };
}

/** The live-class service with a background check every 15 minutes (status only, never keys). */
export function createClassVideoService(env: Record<string, string | undefined> = process.env) {
  const read = readLiveKitConfig(env);
  const video = read.config ? createClassVideo(read.config) : null;
  let status: ClassVideoStatus = read.status;
  const recheck = async () => {
    if (!video) return status;
    status = await video.check();
    if (status !== 'ok') console.warn(`[Learning] live classes check: ${status}`);
    return status;
  };
  return {
    video,
    status: () => status,
    recheck,
    start() {
      if (!video) { console.warn(`[Learning] live classes: ${status}${read.missing.length ? ` (missing: ${read.missing.join(', ')})` : ''}`); return; }
      setTimeout(() => void recheck(), 4000).unref?.();
      setInterval(() => void recheck(), 15 * 60_000).unref?.();
    }
  };
}
