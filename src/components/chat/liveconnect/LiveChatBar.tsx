import React from 'react';
import { Eye } from 'lucide-react';
import { useChatLive, watchLive, type LiveSourceRef } from '../../../services/liveConnect';
import { UserAvatar } from '../../UserAvatar';

/**
 * Echat Live Connect: "<Name> is live" under the chat header while someone is live in this chat (and I
 * may watch), with Watch. My own live isn't shown here (its screen is open on my phone).
 */
export const LiveChatBar: React.FC<{ chat: LiveSourceRef | null; myId?: string; chatName: string }> = ({ chat, myId, chatName }) => {
  const live = useChatLive(chat, myId);
  if (!live || live.host.id === myId) return null;
  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-[#E4E6EB] bg-white px-3 py-2" data-testid="live-chat-bar">
      <span className="relative shrink-0">
        <UserAvatar src={live.host.avatar} name={live.host.name} size={36} />
        <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded-[4px] bg-[#E41E3F] px-1 text-[9px] font-bold leading-[14px] text-white">LIVE</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-semibold text-[#1A1A1A]">{live.host.name} is live</span>
        <span className="flex items-center gap-1 truncate text-[12.5px] text-[#667781]">{live.title ? <span className="truncate">{live.title}</span> : <span>Tap Watch to join</span>}{live.watchingCount > 0 && <><span aria-hidden="true">·</span><Eye size={12} className="shrink-0" />{live.watchingCount}</>}</span>
      </span>
      <button type="button" onClick={() => watchLive(live.id, chatName)} data-testid="live-watch" className="h-9 shrink-0 rounded-full bg-[#0B5C3F] px-4 text-[14px] font-semibold text-white active:bg-[#094A33]">Watch</button>
    </div>
  );
};
