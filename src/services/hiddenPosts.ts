/** "Hide post" (Facebook ✕): hidden posts stay out of this person's feed on this device. */
const KEY = 'echat_hidden_posts';
const read = (): string[] => { try { const list = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(list) ? list.filter(item => typeof item === 'string') : []; } catch { return []; } };
let cache: Set<string> | null = null;
const set = () => (cache ||= new Set(read()));
export const isPostHidden = (id: string) => set().has(id);
export function hidePost(id: string): void {
  set().add(id);
  try { localStorage.setItem(KEY, JSON.stringify([...set()].slice(-500))); } catch { /* storage blocked */ }
}
export function unhidePost(id: string): void {
  set().delete(id);
  try { localStorage.setItem(KEY, JSON.stringify([...set()])); } catch { /* storage blocked */ }
}
