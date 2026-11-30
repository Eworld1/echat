/**
 * DM calls: shared types and helpers. Signaling (offer / answer / ICE candidates / status) lives in
 * the Firestore `calls` collection, which doubles as the call history:
 *   callerId, receiverId, type ('audio' | 'video'), status ('ringing' → 'answered' | 'declined' | 'missed'),
 *   duration (seconds), createdAt (ms).
 * No signaling server is needed, so calls work the same on Vercel and Render.
 */

export type CallStatus = 'ringing' | 'answered' | 'declined' | 'missed';

export interface CallDoc {
  callerId: string;
  callerName: string;
  callerAvatar: string;
  receiverId: string;
  receiverName: string;
  receiverAvatar: string;
  type: 'audio' | 'video';
  /** Same as `type` (kept for older app versions). */
  callType: 'audio' | 'video';
  status: CallStatus;
  /** Why a call was missed or declined: busy, unavailable, no_answer, cancelled, declined, no_permission, failed. */
  reason?: string;
  offer: RTCSessionDescriptionInit | null;
  answer: RTCSessionDescriptionInit | null;
  callerCandidates: RTCIceCandidateInit[];
  receiverCandidates: RTCIceCandidateInit[];
  duration: number;
  createdAt: number;
  /** Set by the receiver's device when it starts ringing. */
  ringingAt?: number;
  answeredAt?: number;
  endedAt?: number;
  endedBy?: string;
  /** Mid-call switch between audio and video. */
  currentType?: 'audio' | 'video';
  currentTypeBy?: string;
}

/** No device rang within this time: "User is unavailable". */
export const CALL_DELIVERY_TIMEOUT_MS = 20_000;
/** Rang but nobody answered within this time: missed call. */
export const CALL_ANSWER_TIMEOUT_MS = 45_000;
/** Ringing calls older than this are stale (caller closed the app) and never shown. */
export const CALL_RING_MAX_AGE_MS = 70_000;

const AUDIO: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const VIDEO: MediaTrackConstraints = { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } };

/**
 * Ask for microphone (+ camera for video calls). If a video call is placed from a device without a
 * working camera, fall back to audio so the call still happens.
 */
export async function getCallMedia(type: 'audio' | 'video'): Promise<{ stream: MediaStream; videoFallback: boolean }> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(new Error('Calls need a secure (https) page and a browser that supports calling.'), { name: 'NotSupportedError' });
  }
  if (type === 'audio') return { stream: await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: false }), videoFallback: false };
  try {
    return { stream: await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: VIDEO }), videoFallback: false };
  } catch (error) {
    const name = (error as DOMException)?.name;
    if (name === 'NotFoundError' || name === 'NotReadableError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') {
      return { stream: await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: false }), videoFallback: true };
    }
    throw error;
  }
}

export function callMediaErrorMessage(error: unknown, type: 'audio' | 'video', action: 'start' | 'accept'): string {
  const name = (error as DOMException)?.name;
  const devices = type === 'video' ? 'microphone and camera' : 'microphone';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return `Allow ${devices} access to ${action === 'start' ? 'start' : 'answer'} this call. Tap the lock or camera icon in your browser's address bar, choose Allow, then try again.`;
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'No microphone was found on this device.';
  if (name === 'NotReadableError') return `Your ${devices} is being used by another app. Close it and try again.`;
  if (name === 'NotSupportedError') return (error as Error).message;
  return `Could not use your ${devices}. Check your device settings and try again.`;
}

/** Candidates the other side has published that this side should add. */
export function remoteCandidates(data: CallDoc, myRole: 'caller' | 'receiver'): RTCIceCandidateInit[] {
  const list = myRole === 'caller' ? data.receiverCandidates : data.callerCandidates;
  return Array.isArray(list) ? list : [];
}

export function unavailableMessage(name: string, reason?: string): string {
  const who = name || 'This person';
  if (reason === 'busy') return `${who} is on another call. User is unavailable.`;
  if (reason === 'no_answer') return `${who} didn't answer.`;
  return `User is unavailable. ${who} isn't online right now - they'll see a missed call.`;
}

const CAMERA_QUALITY: MediaTrackConstraints = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } };

/**
 * Open one camera during a call. "user" = front (selfie), "environment" = back. Asks for that exact
 * camera first (phones), then the closest one (laptops with one camera).
 */
export async function openCallCamera(facing: 'user' | 'environment', deviceId?: string): Promise<MediaStreamTrack> {
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('This browser cannot use the camera.'), { name: 'NotSupportedError' });
  const open = async (video: MediaTrackConstraints) => {
    const track = (await navigator.mediaDevices.getUserMedia({ video, audio: false })).getVideoTracks()[0];
    if (!track) throw Object.assign(new Error('No camera'), { name: 'NotFoundError' });
    return track;
  };
  if (deviceId) return open({ ...CAMERA_QUALITY, deviceId: { exact: deviceId } });
  try {
    return await open({ ...CAMERA_QUALITY, facingMode: { exact: facing } });
  } catch (error) {
    const name = (error as DOMException)?.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') throw error;
  }
  return open({ ...CAMERA_QUALITY, facingMode: { ideal: facing } });
}

export async function listCallCameras(): Promise<MediaDeviceInfo[]> {
  try {
    return (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === 'videoinput');
  } catch {
    return [];
  }
}

/** True when the speaker / earpiece could be picked for real (Android Chrome lists them by name). */
let outputRouted = false;
/** Volume for call sound. Speaker OFF without a real earpiece choice = quieter, like holding the phone to your ear. */
export const callOutputVolume = (speakerOn: boolean) => (speakerOn || outputRouted ? 1 : 0.3);

/** Speaker ON = loudspeaker, OFF = earpiece (where the browser lets us choose the output). */
export async function routeCallAudio(elements: HTMLMediaElement[], speakerOn: boolean): Promise<void> {
  let deviceId = '';
  try {
    const outputs = (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === 'audiooutput' && device.label);
    deviceId = outputs.find(device => (speakerOn ? /speaker/i : /earpiece|handset|receiver/i).test(device.label))?.deviceId || '';
  } catch { /* no device list */ }
  let routed = false;
  for (const element of elements) {
    const sinkable = element as HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> };
    if (deviceId && sinkable.setSinkId) {
      try { await sinkable.setSinkId(deviceId); routed = true; } catch { /* keep default output */ }
    }
  }
  outputRouted = routed && !speakerOn;
  for (const element of elements) {
    element.muted = false;
    element.volume = callOutputVolume(speakerOn);
  }
}
