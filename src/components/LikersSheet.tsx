import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { api, type PostLiker } from '../services/api';
import type { ReactionType } from '../types';
import { UserAvatar } from './UserAvatar';
import { VerifiedBadge } from './VerifiedBadge';
import { useBackButton } from '../hooks/useBackButton';
import { friendlyError } from '../services/friendlyError';

const REACTION_INFO: Record<ReactionType, { label: string; emoji: string }> = {
  like: { label: 'Like', emoji: '👍' },
  love: { label: 'Love', emoji: '❤️' },
  haha: { label: 'Haha', emoji: '😂' },
  wow: { label: 'Wow', emoji: '😮' },
  sad: { label: 'Sad', emoji: '😢' },
  angry: { label: 'Angry', emoji: '😡' }
};
const ORDER: ReactionType[] = ['like', 'love', 'haha', 'wow', 'sad', 'angry'];

/**
 * "You and 4 others" → who reacted (Facebook style): tabs All / 👍 / ❤️ …, then one row per person
 * with photo (reaction badge), name, @username and the reaction. Tap a person → their profile.
 * Bottom sheet on phones, a centred window on computers.
 */
export const LikersSheet: React.FC<{ postId: string; myId?: string; onClose: () => void; onViewProfile: (userId: string) => void }> = ({ postId, myId, onClose, onViewProfile }) => {
  const [likers, setLikers] = useState<PostLiker[] | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'all' | ReactionType>('all');
  const [retry, setRetry] = useState(0);
  useBackButton(true, onClose, `likers-${postId}`);

  useEffect(() => {
    let alive = true;
    setLikers(null); setError('');
    api.getPostLikes(postId)
      .then(result => { if (alive) setLikers(result.likers); })
      .catch(err => { if (alive) setError(friendlyError(err, 'Could not load who reacted. Please try again.')); });
    return () => { alive = false; };
  }, [postId, retry]);

  const counts = useMemo(() => {
    const map = new Map<ReactionType, number>();
    for (const item of likers || []) map.set(item.type, (map.get(item.type) || 0) + 1);
    return ORDER.filter(type => map.get(type)).map(type => ({ type, count: map.get(type)! }));
  }, [likers]);
  const shown = (likers || []).filter(item => tab === 'all' || item.type === tab);

  return (
    <div className="fixed inset-0 z-[130] flex items-end justify-center bg-black/50 sm:items-center" onClick={onClose}>
      <div role="dialog" aria-label="People who reacted" data-testid="likers-sheet" onClick={event => event.stopPropagation()}
        className="flex max-h-[80vh] w-full max-w-[520px] flex-col rounded-t-2xl bg-white pb-[env(safe-area-inset-bottom)] text-[#1A1A1A] sm:rounded-xl dark:bg-[#242526] dark:text-white">
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-[#CED0D4] sm:hidden" aria-hidden="true" />
        <div className="flex items-center justify-between gap-3 px-4 pb-1 pt-2">
          <h2 className="text-[17px] font-bold">Reactions</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#050505] hover:bg-[#D8DADF] dark:bg-white/10 dark:text-white"><X size={18} /></button>
        </div>
        {/* Tabs: All · 👍 3 · ❤️ 1 (Facebook style) */}
        <div role="tablist" aria-label="Reaction types" className="flex gap-1 overflow-x-auto border-b border-[#E4E6EB] px-2 [scrollbar-width:none] dark:border-white/10">
          {[{ type: 'all' as const, count: likers?.length || 0 }, ...counts].map(item => {
            const active = tab === item.type;
            return (
              <button key={item.type} type="button" role="tab" aria-selected={active} onClick={() => setTab(item.type)}
                className={`flex h-11 shrink-0 items-center gap-1.5 border-b-[3px] px-3 text-[15px] font-semibold ${active ? 'border-[#0B5C3F] text-[#0B5C3F] dark:border-[#6fcf9f] dark:text-[#6fcf9f]' : 'border-transparent text-[#65676B] dark:text-slate-300'}`}>
                {item.type === 'all' ? 'All' : <span aria-hidden="true" className="text-[17px]">{REACTION_INFO[item.type].emoji}</span>}
                <span>{item.count}</span>
                {item.type !== 'all' && <span className="sr-only">{REACTION_INFO[item.type].label}</span>}
              </button>
            );
          })}
        </div>
        <div className="min-h-[160px] flex-1 overflow-y-auto py-1">
          {!likers && !error && <div className="grid h-40 place-items-center"><Loader2 size={24} className="animate-spin text-[#65676B]" /></div>}
          {error && (
            <div role="alert" className="p-6 text-center text-sm">
              <p>{error}</p>
              <button type="button" onClick={() => setRetry(value => value + 1)} className="mt-3 h-9 rounded-md bg-[#E4E6EB] px-4 font-semibold text-[#050505]">Try again</button>
            </div>
          )}
          {likers && shown.length === 0 && <p className="p-6 text-center text-sm text-[#65676B]">No reactions yet.</p>}
          {shown.map(item => {
            const info = REACTION_INFO[item.type] || REACTION_INFO.like;
            return (
              <button key={item.userId} type="button" data-testid="liker-row" onClick={() => { onClose(); onViewProfile(item.userId); }}
                className="flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-[#F0F2F5] dark:hover:bg-white/5">
                <span className="relative shrink-0">
                  <UserAvatar src={item.avatar} name={item.name} size={44} />
                  <span aria-hidden="true" className="absolute -bottom-0.5 -right-0.5 grid h-5 w-5 place-items-center rounded-full bg-white text-[12px] ring-2 ring-white dark:bg-[#242526] dark:ring-[#242526]">{info.emoji}</span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1 truncate text-[15px] font-semibold">{item.userId === myId ? `${item.name} (You)` : item.name}{item.isVerified && <VerifiedBadge size={14} />}</span>
                  <span className="block truncate text-[13px] text-[#65676B] dark:text-slate-400">{item.username}</span>
                </span>
                <span className="shrink-0 text-[13px] font-semibold text-[#65676B] dark:text-slate-300">{info.label} <span aria-hidden="true">{info.emoji}</span></span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
