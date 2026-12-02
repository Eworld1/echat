import React, { useState } from 'react';
import { Check, Link2, Mail, MoreHorizontal } from 'lucide-react';
import { BrandLogo, type BrandName } from './BrandLogos';
import { echatCopyLink } from './EchatDialog';

type AppName = BrandName | 'email';
const isPhone = () => /android|iphone|ipad|ipod/i.test(navigator.userAgent);

/**
 * Open the chosen app with the link + text, like Facebook's share sheet. On phones WhatsApp and Telegram
 * open as apps directly; if the app is not installed, their website opens instead.
 */
export function openShareApp(app: AppName, share: { url: string; text: string; subject?: string }): void {
  const e = encodeURIComponent;
  const message = `${share.text}\n${share.url}`.trim();
  const openWeb = (href: string) => { window.open(href, '_blank', 'noopener,noreferrer'); };
  const tryApp = (appHref: string, webHref: string) => {
    if (!isPhone()) { openWeb(webHref); return; }
    let left = false;
    const away = () => { if (document.visibilityState === 'hidden') left = true; };
    document.addEventListener('visibilitychange', away);
    window.location.href = appHref;
    window.setTimeout(() => { document.removeEventListener('visibilitychange', away); if (!left) openWeb(webHref); }, 1500);
  };
  switch (app) {
    case 'whatsapp': tryApp(`whatsapp://send?text=${e(message)}`, `https://wa.me/?text=${e(message)}`); return;
    case 'telegram': tryApp(`tg://msg_url?url=${e(share.url)}&text=${e(share.text)}`, `https://t.me/share/url?url=${e(share.url)}&text=${e(share.text)}`); return;
    case 'facebook': openWeb(`https://www.facebook.com/sharer/sharer.php?u=${e(share.url)}`); return;
    case 'x': openWeb(`https://x.com/intent/post?text=${e(share.text)}&url=${e(share.url)}`); return;
    case 'linkedin': openWeb(`https://www.linkedin.com/sharing/share-offsite/?url=${e(share.url)}`); return;
    case 'email': window.location.href = `mailto:?subject=${e(share.subject || 'Shared from eChat')}&body=${e(message)}`; return;
  }
}

const APPS: { key: AppName; label: string }[] = [
  { key: 'whatsapp', label: 'WhatsApp' },
  { key: 'facebook', label: 'Facebook' },
  { key: 'x', label: 'X' },
  { key: 'telegram', label: 'Telegram' },
  { key: 'linkedin', label: 'LinkedIn' },
  { key: 'email', label: 'Email' }
];

const Round: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="grid h-[52px] w-[52px] shrink-0 place-items-center rounded-full bg-[#E4E6EB] text-[#1A1A1A]">{children}</span>
);

/** One row of apps (scrolls sideways on small phones): real logos, then Email, Copy link and More. */
export const ShareAppsRow: React.FC<{ url: string; text: string; subject?: string; onShared?: () => void; onCopied?: () => void }> = ({ url, text, subject, onShared, onCopied }) => {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); } catch { void echatCopyLink(url); }
    setCopied(true);
    onCopied?.();
    window.setTimeout(() => setCopied(false), 2000);
  };
  const more = () => { void navigator.share?.({ title: 'eChat', text, url }).then(() => onShared?.()).catch(() => {}); };
  const tile = (key: string, logo: React.ReactNode, label: string, onClick: () => void) => (
    <button key={key} type="button" onClick={onClick} className="flex w-[68px] shrink-0 flex-col items-center gap-1.5 rounded-lg py-1 text-center hover:bg-[#F0F2F5]">
      {logo}
      <span className="w-full truncate text-[12px] font-medium text-[#1A1A1A]">{label}</span>
    </button>
  );
  return (
    <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 [scrollbar-width:none]">
      {APPS.map(app => tile(app.key, app.key === 'email' ? <Round><Mail size={24} /></Round> : <BrandLogo name={app.key} />, app.label, () => { openShareApp(app.key, { url, text, subject }); onShared?.(); }))}
      {tile('copy', <Round>{copied ? <Check size={24} className="text-[#0B5C3F]" /> : <Link2 size={24} />}</Round>, copied ? 'Copied' : 'Copy link', () => void copy())}
      {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && tile('more', <Round><MoreHorizontal size={24} /></Round>, 'More', more)}
    </div>
  );
};
