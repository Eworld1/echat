/** Voice Story (WhatsApp-style voice status): shared colours, limits and helpers. */

export const VOICE_MAX_SECONDS = 60;
export const VOICE_MIN_SECONDS = 1;
export const VOICE_WAVE_BARS = 48;
export const ECHAT_GREEN = '#0B5C3F';

export const VOICE_COLORS = [
  { id: 'green', label: 'Green', value: '#0B5C3F' },
  { id: 'blue', label: 'Blue', value: '#1F5FBF' },
  { id: 'orange', label: 'Orange', value: '#E0670B' },
  { id: 'dark', label: 'Dark grey', value: '#1A1A1A' }
] as const;
export const DEFAULT_VOICE_COLOR = VOICE_COLORS[0].value;
export const isVoiceColor = (value: unknown): value is string => VOICE_COLORS.some(color => color.value === value);

/** First format this browser can record: iPhone Safari records audio/mp4, Chrome / Android / Firefox webm (Opus). */
export function pickRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const options = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/aac'];
  return options.find(type => { try { return MediaRecorder.isTypeSupported(type); } catch { return false; } }) || '';
}
export const canRecordVoice = () =>
  typeof window !== 'undefined' && typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);

export const extensionForMime = (mime: string) =>
  mime.includes('mp4') || mime.includes('aac') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';

/**
 * Every phone plays MP3: Cloudinary converts the recording on the fly (iPhone can't always play
 * Chrome's webm, Chrome can play iPhone's m4a, MP3 is safe everywhere and small).
 */
export function playableVoiceUrl(url: string): string {
  if (!/^https:\/\/res\.cloudinary\.com\/[^/]+\/video\/upload\//.test(url)) return url;
  return url.replace(/\.(webm|weba|ogg|oga|m4a|mp4|aac|wav)(\?.*)?$/i, '.mp3');
}

/** Squash many loudness samples into `bars` values between 0.08 and 1. */
export function compressWaveform(samples: number[], bars = VOICE_WAVE_BARS): number[] {
  if (!samples.length) return [];
  const out: number[] = [];
  for (let i = 0; i < bars; i++) {
    const from = Math.floor((i * samples.length) / bars);
    const to = Math.max(from + 1, Math.floor(((i + 1) * samples.length) / bars));
    const slice = samples.slice(from, to);
    out.push(slice.reduce((sum, value) => sum + value, 0) / slice.length);
  }
  const peak = Math.max(...out, 0.01);
  return out.map(value => Math.round(Math.max(0.08, Math.min(1, value / peak)) * 100) / 100);
}

/** Stable "random" waveform for voice stories saved without one. */
export function fallbackWaveform(seed: string, bars = VOICE_WAVE_BARS): number[] {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return Array.from({ length: bars }, (_, index) => {
    hash = (hash * 1103515245 + 12345) | 0;
    const noise = ((hash >>> 8) & 0xff) / 255;
    return Math.round((0.25 + 0.6 * noise * (0.6 + 0.4 * Math.sin(index / 3))) * 100) / 100;
  });
}

export const formatSeconds = (seconds: number) => {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};
