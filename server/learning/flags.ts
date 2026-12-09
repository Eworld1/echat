/**
 * eChat Learning on / off switch (Render environment variable LEARNING_ENABLED):
 *   off     (default) nobody sees Learning; every /api/learning route answers 404
 *   admins  only eChat platform admins (to try it on the live site before launch)
 *   on      every signed-in person
 */
export type LearningMode = 'off' | 'admins' | 'on';

export function learningMode(value = process.env.LEARNING_ENABLED): LearningMode {
  const clean = String(value || '').trim().toLowerCase();
  if (['on', 'true', '1', 'yes', 'everyone'].includes(clean)) return 'on';
  if (clean === 'admins') return 'admins';
  return 'off';
}

export function learningOpenFor(mode: LearningMode, person: { isPlatformAdmin: boolean } | null): boolean {
  if (!person) return false;
  return mode === 'on' || (mode === 'admins' && person.isPlatformAdmin);
}
