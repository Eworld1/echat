/** Opens "My Verification" (/verification) from anywhere; App.tsx follows the address change. */
export function openMyVerification(): void {
  if (typeof window === 'undefined') return;
  window.history.pushState({ echatApp: true, tab: 'verification' }, '', '/verification');
  window.dispatchEvent(new Event('echat:navigate'));
  window.scrollTo({ top: 0 });
}
