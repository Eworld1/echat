/**
 * Echat Live reactions (main Echat, LiveKit lives). Taps are gathered for a moment per live and sent to every
 * screen over the socket in one message. Before, every burst of hearts was written to the live's Firestore
 * record, and every viewer's listener on that record then read it again: one database read per viewer per
 * burst, which used up the free daily reads during busy lives. The total is still saved, at most every 30 s.
 */
export const LIVE_STREAM_REACTIONS = ['❤️', '👍', '🔥', '😂', '😮', '👏'] as const;

export interface LiveReactionsDeps {
  broadcast: (message: Record<string, unknown>) => void;
  /** Add this many to the live's saved reaction count (the database write). */
  persist: (streamId: string, add: number) => Promise<void>;
  batchMs?: number;
  persistMs?: number;
  now?: () => number;
}

export function createLiveReactions(deps: LiveReactionsDeps) {
  const batchMs = deps.batchMs ?? 400;
  const persistMs = deps.persistMs ?? 30_000;
  const now = deps.now || Date.now;
  /** streamId → (userId + emoji → count) waiting to be sent. */
  const batches = new Map<string, Map<string, { userId: string; emoji: string; count: number }>>();
  const timers = new Map<string, NodeJS.Timeout>();
  /** streamId → taps not yet saved. */
  const unsaved = new Map<string, number>();
  const taps = new Map<string, number[]>();

  const flush = (streamId: string) => {
    timers.delete(streamId);
    const batch = batches.get(streamId);
    batches.delete(streamId);
    if (!batch?.size) return;
    deps.broadcast({ type: 'live_stream_reaction', streamId, items: [...batch.values()] });
  };
  const save = async () => {
    for (const [streamId, add] of [...unsaved]) {
      unsaved.delete(streamId);
      try { await deps.persist(streamId, add); }
      catch { unsaved.set(streamId, (unsaved.get(streamId) || 0) + add); } // try again next time
    }
  };
  const saver = setInterval(() => void save(), persistMs);
  saver.unref?.();

  return {
    /**
     * A person's taps (already batched on their phone, at most 20). Very fast tapping is limited to 40 per 5 s
     * per person per live; extra taps are dropped (answer counted: false), never an error.
     */
    add(streamId: string, userId: string, emojiInput: unknown, countInput: unknown): { counted: number } {
      const emoji = (LIVE_STREAM_REACTIONS as readonly string[]).includes(String(emojiInput)) ? String(emojiInput) : '❤️';
      const key = `${streamId}:${userId}`;
      const at = now();
      const recent = (taps.get(key) || []).filter(time => at - time < 5000);
      const room = Math.max(0, 40 - recent.length);
      const count = Math.min(room, Math.max(1, Math.min(20, Math.floor(Number(countInput) || 1))));
      if (!count) { taps.set(key, recent); return { counted: 0 }; }
      taps.set(key, [...recent, ...Array.from({ length: count }, () => at)]);
      if (taps.size > 20_000) taps.clear();
      const batch = batches.get(streamId) || new Map();
      const item = batch.get(`${userId}:${emoji}`) || { userId, emoji, count: 0 };
      item.count += count;
      batch.set(`${userId}:${emoji}`, item);
      batches.set(streamId, batch);
      unsaved.set(streamId, (unsaved.get(streamId) || 0) + count);
      if (!timers.has(streamId)) {
        const timer = setTimeout(() => flush(streamId), batchMs);
        timer.unref?.();
        timers.set(streamId, timer);
      }
      return { counted: count };
    },
    /** Save what is waiting now (tests, shutdown). */
    saveNow: save,
    close() { clearInterval(saver); for (const timer of timers.values()) clearTimeout(timer); timers.clear(); }
  };
}
