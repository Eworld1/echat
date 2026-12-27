import React, { useContext } from 'react';
import { Radio } from 'lucide-react';
import { ChatCardsContext } from '../ChatCardBubbles';
import { LIVE_LINK_PATTERN, watchLive } from '../../../services/liveConnect';

/**
 * A live's share link in a chat message (Echat Chat only): "Watch live" opens it right here. The server still
 * decides who may watch (someone not allowed sees "This live has ended or is not available").
 */
export const LiveLinkButton: React.FC<{ text?: string; isMine: boolean }> = ({ text, isMine }) => {
  const env = useContext(ChatCardsContext);
  const id = env.chatApp ? (text || '').match(LIVE_LINK_PATTERN)?.[1] : undefined;
  if (!id) return null;
  return (
    <button type="button" onClick={event => { event.stopPropagation(); watchLive(id, ''); }} data-testid="live-link-watch"
      className={`mb-4 mt-1.5 flex h-9 w-full items-center justify-center gap-2 rounded-md border text-[14px] font-semibold ${isMine ? 'border-[#0B5C3F]/30 bg-white/60' : 'border-[#0B5C3F]/25 bg-[#F0F7F3]'} text-[#0B5C3F]`}>
      <Radio size={16} />Watch live
    </button>
  );
};
