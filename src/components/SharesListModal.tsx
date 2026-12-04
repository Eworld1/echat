import React, { useEffect, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import type { PostShareItem } from '../services/api';
import { avatarSrc } from './UserAvatar';
import { useBackButton } from '../hooks/useBackButton';
import { notificationTime } from '../utils/notificationGroups';

/** "2 shares" tapped: the people who shared this post to their timeline, like Facebook. Tap a person: their profile. */
export const SharesListModal: React.FC<{ load: () => Promise<{ shares: PostShareItem[] }>; onClose: () => void; onViewProfile: (userId: string) => void }> = ({ load, onClose, onViewProfile }) => {
  useBackButton(true, onClose);
  const [items, setItems] = useState<PostShareItem[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    load()
      .then(result => { if (alive) setItems(result.shares); })
      .catch(() => { if (alive) { setItems([]); setError('Could not load who shared this. Try again.'); } });
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- loads once when opened

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={event => { event.stopPropagation(); onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="People who shared this" data-testid="shares-list" className="ec-human flex max-h-[80dvh] w-full max-w-[480px] flex-col rounded-t-2xl bg-white pb-[max(0.5rem,env(safe-area-inset-bottom))] text-[#1A1A1A] sm:rounded-2xl" onClick={event => event.stopPropagation()}>
        <div className="relative flex items-center justify-center border-b border-[#E4E6EB] px-4 py-3">
          <h3 className="text-[17px] font-bold">People who shared this</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="absolute right-3 grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#65676B] hover:bg-[#D8DADF]"><X size={20} /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {items === null && <div className="flex items-center justify-center gap-2 p-8 text-sm text-[#65676B]"><Loader2 size={18} className="animate-spin" />Loading…</div>}
          {items && items.length === 0 && <p className="p-8 text-center text-sm text-[#65676B]">{error || 'No shares you can see yet.'}</p>}
          {items?.map(item => (
            <button key={item.postId} type="button" onClick={() => { onClose(); onViewProfile(item.user.id); }} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-[#F0F2F5]">
              <img src={avatarSrc(item.user.avatar, item.user.name)} data-avatar="" alt="" className="h-11 w-11 shrink-0 rounded-full object-cover" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold">{item.user.name}</span>
                <span className="block truncate text-[13px] text-[#65676B]">{item.text ? `"${item.text}"` : item.where ? `Shared to ${item.where}` : 'Shared this post'} · {notificationTime(item.createdAt)}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
