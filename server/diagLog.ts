/**
 * Private developer log (see src/services/diag.ts): the apps send short notes about background failures
 * and crashes; this checks them again (never trusting the phone) and writes one log line per note to the
 * server log. Nothing is saved in a database. Notes never hold message text, tokens or personal details.
 */
const OUTCOMES = new Set(['retrying', 'queued', 'recovered', 'refused', 'failed', 'gave-up', 'crash']);
const word = (value: unknown, max = 48) => String(value ?? '').replace(/[^A-Za-z0-9_.:/-]/g, '').slice(0, max);
const short = (value: unknown, max = 160) => String(value ?? '')
  .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>')
  .replace(/data:[^\s"']+/g, '<data>')
  .replace(/\b(bearer|token|key|secret|password|signature)\b[=:\s]+\S+/gi, '$1=<hidden>')
  .replace(/[A-Za-z0-9_-]{24,}/g, '<id>')
  .replace(/\+?\d[\d\s-]{6,}\d/g, '<number>')
  // Control characters (a forged note must not break the log lines).
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u001f\u007f]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, max);

export interface CleanNote { [key: string]: string | number | boolean }

/** The notes in a request body that are worth logging (at most 20), cleaned. Bad input gives []. */
export function cleanDiagNotes(raw: unknown): { app: string; session: string; notes: CleanNote[] } {
  let body: unknown = raw;
  if (typeof raw === 'string') { try { body = JSON.parse(raw); } catch { body = null; } }
  const value = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  const app = value.app === 'chat' ? 'chat' : 'main';
  const session = word(value.session, 16);
  const list = Array.isArray(value.notes) ? value.notes.slice(0, 20) : [];
  const notes: CleanNote[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const note = item as Record<string, unknown>;
    if (!OUTCOMES.has(String(note.outcome)) || !word(note.feature) || !word(note.op)) continue;
    const clean: CleanNote = { feature: word(note.feature), op: word(note.op), outcome: String(note.outcome) };
    if (typeof note.at === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(note.at)) clean.at = note.at;
    if (note.category) clean.category = word(note.category, 32);
    if (typeof note.status === 'number' && Number.isInteger(note.status) && note.status >= 0 && note.status < 600) clean.status = note.status;
    if (note.opId) clean.opId = word(note.opId, 64);
    if (typeof note.attempts === 'number' && Number.isFinite(note.attempts)) clean.attempts = Math.max(0, Math.min(1000, Math.round(note.attempts)));
    if (typeof note.online === 'boolean') clean.online = note.online;
    if (note.net) clean.net = word(note.net, 8);
    if (note.detail) clean.detail = short(note.detail);
    notes.push(clean);
  }
  return { app, session, notes };
}

/** One log line per note: "[diag] {…}" (search the server log for "[diag]"). */
export function logDiagNotes(raw: unknown, log: (line: string) => void = line => console.info(line)): number {
  const { app, session, notes } = cleanDiagNotes(raw);
  for (const note of notes) log(`[diag] ${JSON.stringify({ app, session, ...note })}`);
  return notes.length;
}
