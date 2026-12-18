/**
 * eChat's own sounds, made in the browser (Web Audio). No sound files, nothing copied:
 *  - like_pop:      a very light, short "pop" (tap Like)
 *  - post_done:     the same pop + a soft two-note chime (your post is up)
 *  - notification:  a soft two-note chime (new message / notification)
 *  - message_out / typing: tiny ticks used by the chat window
 * Settings → Sounds turns them all off ("echat_sounds" = "off").
 */
export type ChatSound = 'message_in' | 'message_out' | 'typing' | 'like_pop' | 'post_done' | 'notification';

const SOUNDS_KEY = 'echat_sounds';
export const SOUNDS_CHANGED_EVENT = 'echat:sounds-changed';

let audioContext: AudioContext | null = null;
const readVolume = () => { try { return Number(localStorage.getItem('echat_chat_sound_volume') || '0.55'); } catch { return 0.55; } };
let volume = readVolume();

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Context = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Context) return null;
  try { audioContext ||= new Context(); } catch { return null; }
  if (audioContext.state === 'suspended') void audioContext.resume().catch(() => {});
  return audioContext;
}

if (typeof window !== 'undefined') {
  const unlock = () => { const context = getContext(); if (context?.state === 'suspended') void context.resume().catch(() => {}); };
  window.addEventListener('pointerdown', unlock, { once: true, passive: true });
  window.addEventListener('keydown', unlock, { once: true });
}

/** Are eChat sounds on? (On unless the person turned them off in Settings.) */
export function soundsEnabled(): boolean {
  try { return localStorage.getItem(SOUNDS_KEY) !== 'off'; } catch { return true; }
}
export function setSoundsEnabled(on: boolean): void {
  try { localStorage.setItem(SOUNDS_KEY, on ? 'on' : 'off'); } catch { /* storage blocked */ }
  window.dispatchEvent(new Event(SOUNDS_CHANGED_EVENT));
  if (on) playSound('like_pop');
}

export function setChatSoundVolume(nextVolume: number) {
  volume = Math.max(0, Math.min(1, nextVolume));
  try { localStorage.setItem('echat_chat_sound_volume', String(volume)); } catch { /* storage blocked */ }
}

/** A short sine "pop": quick attack, pitch drops fast, gone in ~80 ms. */
function pop(context: AudioContext, at: number, loudness: number) {
  const osc = context.createOscillator();
  const gain = context.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(1250, at);
  osc.frequency.exponentialRampToValueAtTime(420, at + 0.05);
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, loudness), at + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.075);
  osc.connect(gain).connect(context.destination);
  osc.start(at);
  osc.stop(at + 0.09);
}

/** A soft bell-like note (sine + a quiet octave) that fades out. */
function chimeNote(context: AudioContext, frequency: number, at: number, loudness: number, length: number) {
  [[frequency, 1], [frequency * 2, 0.18]].forEach(([f, share]) => {
    const osc = context.createOscillator();
    const gain = context.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f, at);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, loudness * share), at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    osc.connect(gain).connect(context.destination);
    osc.start(at);
    osc.stop(at + length + 0.02);
  });
}

/**
 * Echat Chat > Settings > Notifications: the tone for a new chat / group message (saved on the account).
 * Same on/off rules as playSound('message_in').
 */
export function playMessageTone(tone: 'chime' | 'pop' | 'bell' | 'soft' | 'none' = 'chime') {
  if (tone === 'none') return;
  if (tone === 'chime') { playSound('message_in'); return; }
  if (!soundsEnabled()) return;
  try { if (localStorage.getItem('echat_chat_sound') === 'false') return; } catch { /* storage blocked */ }
  const context = getContext();
  if (!context) return;
  const now = context.currentTime + 0.005;
  const level = Math.max(0.05, volume);
  if (tone === 'pop') { pop(context, now, 0.14 * level); pop(context, now + 0.11, 0.1 * level); return; }
  if (tone === 'bell') { chimeNote(context, 1568, now, 0.08 * level, 0.9); return; } // G6, long ring
  chimeNote(context, 523.25, now, 0.06 * level, 0.35); // soft: C5 then E5, low and quiet
  chimeNote(context, 659.25, now + 0.12, 0.05 * level, 0.5);
}

export function playSound(sound: ChatSound) {
  if (!soundsEnabled()) return;
  if ((sound === 'message_in' || sound === 'message_out' || sound === 'typing') && (() => { try { return localStorage.getItem('echat_chat_sound') === 'false'; } catch { return false; } })()) return;
  const context = getContext();
  if (!context) return;
  const now = context.currentTime + 0.005;
  const level = Math.max(0.05, volume);
  switch (sound) {
    case 'like_pop':
      pop(context, now, 0.16 * level);
      return;
    case 'post_done':
      pop(context, now, 0.15 * level);
      chimeNote(context, 1046.5, now + 0.08, 0.07 * level, 0.45); // C6
      chimeNote(context, 1568, now + 0.17, 0.055 * level, 0.6);   // G6
      return;
    case 'notification':
    case 'message_in':
      chimeNote(context, 880, now, 0.07 * level, 0.3);            // A5
      chimeNote(context, 1318.5, now + 0.09, 0.06 * level, 0.45); // E6
      return;
    case 'message_out':
      pop(context, now, 0.08 * level);
      return;
    case 'typing':
      chimeNote(context, 620, now, 0.02 * level, 0.04);
      return;
  }
}
