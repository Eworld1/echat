/**
 * Where Echat Chat runs: /chat (the installable Echat Chat app) or /messenger (its older address, still
 * working for people who installed it before). Every link inside Echat Chat stays on the address it was opened
 * from, so the installed app never jumps out of its own scope.
 */
export const CHAT_BASE: '/chat' | '/messenger' =
  typeof window !== 'undefined' && window.location.pathname.startsWith('/messenger') ? '/messenger' : '/chat';

/** Echat Chat's official logo (the owner's green icon), cut from the supplied image; never redrawn. */
export const CHAT_LOGO = '/chat/icon-192.png';
export const CHAT_LOGO_LARGE = '/chat/logo-256.png';
