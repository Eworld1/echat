/**
 * Echat Chat: Contact info for a 1-to-1 chat (tap the name or photo at the top of the chat).
 * It opens over the chat, so going Back returns to the same chat, same place, same unsent words.
 * Only "View EWorld Profile" leaves Echat Chat.
 */
import { friendlyError } from '../../../services/friendlyError';
import React, { useEffect, useState } from 'react';
import { ArrowLeft, Ban, Bell, BellOff, ExternalLink, Flag, Image as ImageIcon, Phone, Search, Star, Timer, Users, Video } from 'lucide-react';
import { useBackButton } from '../../../hooks/useBackButton';
import { UserAvatar } from '../../UserAvatar';
import { GroupAvatar } from '../GroupBits';
import { ConfirmDialog, ReportMessageSheet } from '../ChatActions';
import { DisappearingSheet, MuteSheet, WallpaperSheet, disappearingLabel, muteLabel } from '../ChatSettingsSheets';
import { isChatMuted, useChatSettings } from '../../../services/chatSettings';
import { groupsInCommon, reportPerson, type CommonGroup } from '../../../services/chatInfo';
import { echatConfirm } from '../../EchatDialog';
import { InfoRow, InfoSection, MediaSummaryRow, SecurityNote, StarredSheet } from './ChatInfoParts';
import type { User } from '../../../types';

export const ContactInfo: React.FC<{
  person: Pick<User, 'id' | 'name' | 'avatar' | 'bio' | 'lastSeen'>;
  myId: string;
  /** "Online", "Last seen …" (as their privacy allows), or '' when hidden. */
  presence: string;
  blocked: boolean;
  refreshKey?: string;
  onClose: () => void;
  onCall: (type: 'audio' | 'video') => void;
  onSearch: () => void;
  onOpenLibrary: () => void;
  onOpenMessage: (id: string) => void;
  onOpenGroup: (id: string) => void;
  onViewProfile: () => void;
  onBlock: (block: boolean) => Promise<void>;
}> = ({ person, myId, presence, blocked, refreshKey, onClose, onCall, onSearch, onOpenLibrary, onOpenMessage, onOpenGroup, onViewProfile, onBlock }) => {
  useBackButton(true, onClose, 'contact-info');
  const chat = { kind: 'dm' as const, id: person.id };
  const settings = useChatSettings(myId);
  const muted = isChatMuted(settings, person.id);
  const disappear = Number(settings.disappearing?.[person.id] || 0);
  const [sheet, setSheet] = useState<null | 'mute' | 'wallpaper' | 'disappearing' | 'starred' | 'report' | 'block'>(null);
  const [groups, setGroups] = useState<CommonGroup[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void groupsInCommon(person.id, controller.signal).then(result => setGroups(result.groups)).catch(() => { if (!controller.signal.aborted) setGroups([]); });
    return () => controller.abort();
  }, [person.id]);
  const block = async () => {
    setBusy(true); setError('');
    try { await onBlock(!blocked); setSheet(null); }
    catch (err) { setError(friendlyError(err, 'Could not save. Please try again.')); }
    finally { setBusy(false); }
  };
  const action = (label: string, icon: React.ReactNode, run: () => void, testId: string) => (
    <button type="button" onClick={run} data-testid={testId} className="flex min-w-[88px] flex-col items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[13px] font-semibold text-[#0B5C3F] hover:bg-[#F7F8FA]">{icon}{label}</button>
  );

  return <div role="dialog" aria-modal="true" aria-label="Contact info" data-testid="contact-info" className="fixed inset-0 z-[100] flex flex-col bg-[#F0F2F5] md:left-auto md:w-[440px] md:border-l md:border-slate-200 md:shadow-xl">
    <header className="flex min-h-14 shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-2 pt-[env(safe-area-inset-top)]">
      <button type="button" onClick={onClose} aria-label="Back to chat" data-testid="contact-info-back" className="grid h-10 w-10 place-items-center rounded-full text-[#1A1A1A] hover:bg-[#F0F2F5]"><ArrowLeft size={20} /></button>
      <h2 className="flex-1 text-[17px] font-bold text-[#1A1A1A]">Contact info</h2>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto pb-[calc(env(safe-area-inset-bottom)+1rem)]">
      <section className="flex flex-col items-center bg-white px-4 pb-4 pt-6 text-center">
        <UserAvatar src={person.avatar} name={person.name} size={120} />
        <h3 className="mt-3 break-words text-[22px] font-bold text-[#1A1A1A]" data-testid="contact-info-name">{person.name}</h3>
        {presence && <p className={`mt-0.5 text-[13.5px] ${presence === 'Online' ? 'font-semibold text-emerald-600' : 'text-[#667781]'}`} data-testid="contact-info-presence">{presence}</p>}
        <div className="mt-4 flex justify-center gap-2">
          {action('Audio', <Phone size={20} />, () => onCall('audio'), 'contact-call-audio')}
          {action('Video', <Video size={20} />, () => onCall('video'), 'contact-call-video')}
          {action('Search', <Search size={20} />, onSearch, 'contact-search')}
        </div>
      </section>
      {person.bio && <InfoSection title="About" testId="contact-info-about"><p className="whitespace-pre-wrap break-words px-4 pb-3 pt-1 text-[15px] text-[#1A1A1A]" dir="auto">{person.bio}</p></InfoSection>}
      <MediaSummaryRow chat={chat} refreshKey={refreshKey} onOpen={onOpenLibrary} />
      <InfoSection>
        <InfoRow icon={<Star size={20} />} label="Starred messages" onClick={() => setSheet('starred')} testId="contact-starred" />
      </InfoSection>
      <InfoSection>
        <InfoRow icon={muted ? <BellOff size={20} /> : <Bell size={20} />} label="Mute notifications" note={muted ? muteLabel(Number(settings.muted?.[person.id] || 0) || 0) : 'Off'} onClick={() => setSheet('mute')} testId="contact-mute" />
        <InfoRow icon={<ImageIcon size={20} />} label="Chat wallpaper" note={settings.wallpaperChats?.[person.id] ? 'Set for this chat' : 'Same as other chats'} onClick={() => setSheet('wallpaper')} testId="contact-wallpaper" />
        <InfoRow icon={<Timer size={20} />} label="Disappearing messages" note={disappearingLabel(disappear)} onClick={() => setSheet('disappearing')} testId="contact-disappearing" />
      </InfoSection>
      <SecurityNote />
      <InfoSection title={groups?.length ? `${groups.length} ${groups.length === 1 ? 'group' : 'groups'} in common` : 'Groups in common'} testId="contact-groups">
        {groups === null ? <p className="px-4 py-3 text-[13.5px] text-[#667781]">Loading…</p>
          : !groups.length ? <p className="px-4 py-3 text-[13.5px] text-[#667781]">No groups in common.</p>
          : groups.map(group => <button key={group.id} type="button" onClick={() => onOpenGroup(group.id)} data-testid="contact-group" className="flex min-h-[60px] w-full items-center gap-3 px-4 py-2 text-left hover:bg-[#F7F8FA]">
            <GroupAvatar photo={group.photo} name={group.name} size={40} />
            <span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-medium text-[#1A1A1A]">{group.name}</span><span className="flex items-center gap-1 text-[12.5px] text-[#667781]"><Users size={12} />{group.memberCount} members</span></span>
          </button>)}
      </InfoSection>
      <div className="mt-3 flex justify-center">
        <button type="button" onClick={onViewProfile} data-testid="view-eworld-profile" className="flex h-9 items-center gap-1.5 rounded-full border border-slate-300 bg-white px-4 text-[13px] font-semibold text-[#54656F] hover:bg-[#F7F8FA]"><ExternalLink size={14} />View EWorld Profile</button>
      </div>
      <InfoSection>
        <InfoRow icon={<Ban size={20} />} label={blocked ? `Unblock ${person.name}` : `Block ${person.name}`} danger onClick={() => (blocked ? void block() : setSheet('block'))} testId="contact-block" />
        <InfoRow icon={<Flag size={20} />} label={`Report ${person.name}`} danger onClick={() => setSheet('report')} testId="contact-report" />
      </InfoSection>
      {error && <p role="alert" className="mx-4 mt-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
    </div>
    {sheet === 'mute' && <MuteSheet uid={myId} partnerId={person.id} partnerName={person.name} onClose={() => setSheet(null)} />}
    {sheet === 'wallpaper' && <WallpaperSheet uid={myId} partnerId={person.id} partnerName={person.name} onClose={() => setSheet(null)} />}
    {sheet === 'disappearing' && <DisappearingSheet uid={myId} partnerId={person.id} partnerName={person.name} onClose={() => setSheet(null)} />}
    {sheet === 'starred' && <StarredSheet chat={chat} myId={myId} onOpenMessage={id => { setSheet(null); onOpenMessage(id); }} onClose={() => setSheet(null)} />}
    {sheet === 'block' && <ConfirmDialog title={`Block ${person.name}?`} message="Blocked people can't message or call you, and you can't message them. They are not told." confirmLabel="Block" busy={busy} error={error} onConfirm={() => void block()} onCancel={() => setSheet(null)} />}
    {sheet === 'report' && <ReportMessageSheet subject="person" name={person.name} onSend={reason => reportPerson(person.id, reason)} onClose={() => setSheet(null)}
      confirm={reason => echatConfirm({ title: `Report ${person.name}?`, message: `The Echat team will review this account for "${reason}". ${person.name} won't know.`, confirmLabel: 'Report' })}
      onBlock={blocked ? undefined : () => setSheet('block')} />}
  </div>;
};

export default ContactInfo;
