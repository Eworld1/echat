/**
 * "Share with": my Status privacy (My contacts / except / only, from Echat Chat > Updates > Status privacy)
 * or Close friends. The server works out the people when the status is saved (services/statusPrivacy).
 */
import React from 'react';
import { Star, Users } from 'lucide-react';

export const StatusAudiencePicker: React.FC<{ closeFriends: boolean; onChange: (closeFriends: boolean) => void; dark?: boolean; disabled?: boolean }> = ({ closeFriends, onChange, dark, disabled }) => {
  const base = 'flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-full px-3 text-[13px] font-bold disabled:opacity-60';
  const on = 'bg-[#0B5C3F] text-white';
  const off = dark ? 'border border-white/30 text-white' : 'border border-[#CED0D4] text-[#1A1A1A]';
  return (
    <div role="radiogroup" aria-label="Share with" className="flex gap-2" data-testid="status-audience-picker">
      <button type="button" role="radio" aria-checked={!closeFriends} disabled={disabled} onClick={() => onChange(false)} data-testid="share-with-privacy" className={`${base} ${!closeFriends ? on : off}`}><Users size={15} />My status privacy</button>
      <button type="button" role="radio" aria-checked={closeFriends} disabled={disabled} onClick={() => onChange(true)} data-testid="share-with-close-friends" className={`${base} ${closeFriends ? on : off}`}><Star size={15} fill={closeFriends ? 'currentColor' : 'none'} />Close friends</button>
    </div>
  );
};
