import React, { useEffect, useState } from 'react';
import { Copy, MessageCircle, Share2, UserPlus } from 'lucide-react';
import { liveConnectApi, liveLink, type LiveInfo } from '../../../services/liveConnect';
import { friendlyError } from '../../../services/friendlyError';
import { GuestSwitch } from './MenuGoLive';
import { useAuth } from '../../../context/AuthContext';
import { ForwardSheet } from '../ForwardSheet';
import { LiveInviteSheet, Sheet } from './LiveChat';
import type { User } from '../../../types';

/** Who the link works for, in plain words (the server checks it for every viewer). */
const whoCanOpen = (live: LiveInfo) => live.audience === 'link'
  ? live.guestsAllowed ? 'Anyone with this link can watch, even without Echat. It stops working when the live ends.' : 'Anyone on Echat with this link can watch. It stops working when the live ends.'
  : live.audience === 'friends'
    ? 'Only your friends can open this link. Others see that it is not available.'
    : 'Only people who can watch this live can open the link.';

/**
 * Share live: the link (copy it), the phone's share menu (WhatsApp, SMS, any app), send it in Echat Chat
 * chats, and invite friends by name (the broadcaster, or viewers when allowed).
 */
export const LiveShareSheet: React.FC<{ live: LiveInfo; canInvite: boolean; isHost?: boolean; onClose: () => void; onNote: (text: string) => void }> = ({ live, canInvite, isHost, onClose, onNote }) => {
  const { user: me } = useAuth();
  const [mode, setMode] = useState<'menu' | 'chats' | 'invite'>('menu');
  const [people, setPeople] = useState<User[]>([]);
  const link = liveLink(live.id);
  const message = `${live.host.name} is live on Echat Chat${live.title ? `: ${live.title}` : ''}\n${link}`;
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const [guestBusy, setGuestBusy] = useState(false);
  const setGuests = async (on: boolean) => {
    setGuestBusy(true);
    try { await liveConnectApi.setGuests(live.id, on); onNote(on ? 'People without Echat can watch now.' : 'Only people on Echat can watch now.'); }
    catch (error) { onNote(friendlyError(error, 'Could not change this. Please try again.')); }
    setGuestBusy(false);
  };

  // Chats and friends for "Send in Echat Chat" (only when opened).
  useEffect(() => {
    if (mode !== 'chats' || !me) return;
    let alive = true;
    void import('../../../services/api').then(async ({ api }) => {
      const [chats, users] = await Promise.all([api.getDmConversations(me.id).catch(() => []), api.getUsers().catch(() => [])]);
      const friends = new Set(me.friends || []);
      const seen = new Set<string>([me.id]);
      const list = [...chats.map(row => row.user), ...users.filter(user => friends.has(user.id))].filter(person => person && !seen.has(person.id) && seen.add(person.id));
      if (alive) setPeople(list);
    });
    return () => { alive = false; };
  }, [mode, me]);

  const copy = async () => {
    try { await navigator.clipboard.writeText(link); onNote('Link copied'); }
    catch { onNote('Copy the link from the box above.'); }
  };
  const shareOut = async () => {
    try { await navigator.share({ title: `${live.host.name} is live`, text: message.split('\n')[0], url: link }); }
    catch { /* closed the share menu */ }
  };

  if (mode === 'invite') return <LiveInviteSheet liveId={live.id} friendIds={me?.friends || []} onClose={() => setMode('menu')} onDone={count => { onClose(); onNote(count ? `Invited ${count} ${count === 1 ? 'friend' : 'friends'}. They can watch now.` : 'They can already watch.'); }} />;
  if (mode === 'chats') return (
    <ForwardSheet onTop title="Send in Echat Chat" preview={message.replace('\n', ' · ')} people={people} self={me || undefined}
      onSend={async person => {
        const [{ api }, { newClientId }] = await Promise.all([import('../../../services/api'), import('../../../services/outbox')]);
        await api.sendDm(person.id, message, undefined, me?.id, undefined, newClientId());
      }}
      onClose={() => setMode('menu')} />
  );
  const row = 'flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]';
  return (
    <Sheet title="Share live" onClose={onClose}>
      <div className="px-2" data-testid="live-share-sheet">
        <div className="flex items-center gap-2 rounded-lg border border-[#DADDE1] bg-[#F7F8FA] px-3 py-2">
          <input readOnly value={link} onFocus={event => event.currentTarget.select()} aria-label="Live link" data-testid="live-share-link" className="min-w-0 flex-1 bg-transparent text-[13.5px] text-[#1A1A1A] outline-none" />
          <button type="button" onClick={() => void copy()} data-testid="live-share-copy" className="flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-[#0B5C3F] px-3 text-[13px] font-semibold text-white"><Copy size={14} />Copy</button>
        </div>
        <p className="mt-2 text-[12.5px] text-[#65676B]" data-testid="live-share-who">{whoCanOpen(live)}</p>
        {isHost && live.audience === 'link' && <GuestSwitch on={Boolean(live.guestsAllowed)} onChange={on => void setGuests(on)} disabled={guestBusy} />}
      </div>
      <div className="mt-2">
        {canNativeShare && <button type="button" onClick={() => void shareOut()} data-testid="live-share-native" className={row}><Share2 size={19} className="text-[#0B5C3F]" />Share to other apps</button>}
        <button type="button" onClick={() => setMode('chats')} data-testid="live-share-chat" className={row}><MessageCircle size={19} className="text-[#0B5C3F]" />Send in Echat Chat</button>
        {canInvite && <button type="button" onClick={() => setMode('invite')} data-testid="live-share-invite" className={row}><UserPlus size={19} className="text-[#0B5C3F]" />Invite friends to watch</button>}
      </div>
    </Sheet>
  );
};
