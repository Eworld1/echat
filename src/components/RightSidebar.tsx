import React, { useEffect, useMemo, useState } from 'react';
import { UserAvatar } from './UserAvatar';
import { Check, Eye, Phone, Plus, Radio, Search, TrendingUp, UserPlus, Video } from 'lucide-react';
import { initialsAvatar } from '../utils/avatar';
import { api } from '../services/api';
import { followCreator, listenFollowingIds, listenLiveStreams, unfollowCreator } from '../services/liveDiscovery';
import { useLiveProfiles } from '../services/liveProfiles';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { VerifiedBadge } from './VerifiedBadge';
import { TermsModal } from './TermsModal';
import { BirthdayCard } from './BirthdayCard';
import type { LiveStream, User } from '../types';
import { readLastSeen, saveLastSeen } from '../services/lastSeen';
import { RECONNECTED_EVENT } from '../services/connection';

interface RightSidebarProps {
  onOpenChat: (user: User) => void;
  onViewProfile?: (userId: string) => void;
  onWatchLive?: (stream: LiveStream) => void;
  onOpenLive?: () => void;
}

const OFFICIAL_EMAIL = 'eldermoses89@gmail.com';
const isOfficial = (person: User) => Boolean(person.isOfficialDeveloper || person.email?.toLowerCase() === OFFICIAL_EMAIL);

/** One section of the right column (Facebook: flat on the grey page, a thin line between sections). */
const Panel: React.FC<{ title: string; icon: React.ReactNode; action?: React.ReactNode; children: React.ReactNode }> = ({ title, icon, action, children }) => (
  <section className="border-t border-[#CED0D4] px-2 pb-3 pt-3 first:border-t-0 dark:border-white/10">
    <div className="mb-2 flex items-center justify-between">
      <h2 className="flex items-center gap-2 text-[17px] font-semibold text-[#65676B] dark:text-slate-300">{icon}{title}</h2>
      {action}
    </div>
    {children}
  </section>
);

/** Right rail: Live Now, Who to follow, Trending, then birthdays and contacts. */
export const RightSidebar: React.FC<RightSidebarProps> = ({ onOpenChat, onViewProfile = () => {}, onWatchLive, onOpenLive }) => {
  const { user } = useAuth();
  const { onlineUserIds, startCall } = useSocket();
  // Last contacts shown on this phone: never an empty list while the server is slow or updating.
  const [people, setPeople] = useState<User[]>(() => readLastSeen<User>('contacts', user?.id));
  const [lives, setLives] = useState<LiveStream[]>([]);
  const [trending, setTrending] = useState<{ tag: string; count: number }[]>([]);
  const [following, setFollowing] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<string>('');
  const [showTerms, setShowTerms] = useState(false);
  const [showAllContacts, setShowAllContacts] = useState(false);
  const [contactSearchOpen, setContactSearchOpen] = useState(false);
  const [contactQuery, setContactQuery] = useState('');
  const [myGroups, setMyGroups] = useState<{ id: string; name: string; avatar: string }[]>([]);
  useEffect(() => {
    if (!user?.id) return;
    api.getGroups().then(list => setMyGroups((Array.isArray(list) ? list : []).filter(group => group.ownerId === user.id || group.members?.includes(user.id)).slice(0, 6).map(group => ({ id: group.id, name: group.name, avatar: group.avatar || group.cover || '' })))).catch(() => setMyGroups([]));
  }, [user?.id]);
  const openGroup = (id?: string) => {
    window.history.pushState({ echatApp: true, tab: 'groups' }, '', id ? `/groups?group=${encodeURIComponent(id)}` : '/groups');
    window.dispatchEvent(new Event('echat:navigate'));
  };

  useEffect(() => { api.getTrending().then(list => setTrending(Array.isArray(list) ? list.slice(0, 6) : [])).catch(() => setTrending([])); }, [user?.id]);
  useEffect(() => listenLiveStreams(items => setLives(items.slice(0, 5)), () => setLives([])), []);
  const liveHosts = useLiveProfiles(lives.map(stream => stream.hostId));
  useEffect(() => (user?.id ? listenFollowingIds(user.id, ids => setFollowing(new Set(ids)), () => {}) : undefined), [user?.id]);
  useEffect(() => {
    const load = () => api.getUsers()
      .then(list => {
        const fresh = Array.isArray(list) ? list.filter(person => person && person.id !== user?.id) : [];
        if (!fresh.length) return; // an empty answer never wipes the contacts on screen
        setPeople(fresh);
        saveLastSeen('contacts', user?.id, fresh.map(({ id, name, avatar, isVerified, role, lastSeen }) => ({ id, name, avatar, isVerified, role, lastSeen }) as unknown as User), 60);
      })
      .catch(() => { /* keep the contacts already on screen */ });
    void load();
    // Back after an outage / update: refresh in place.
    const refresh = () => { void load(); };
    window.addEventListener(RECONNECTED_EVENT, refresh);
    return () => window.removeEventListener(RECONNECTED_EVENT, refresh);
  }, [user?.id]);

  // Contacts: official account first, then people online.
  const contacts = useMemo(() => [...people].sort((a, b) => Number(isOfficial(b)) - Number(isOfficial(a)) || Number(onlineUserIds.includes(b.id)) - Number(onlineUserIds.includes(a.id))), [people, onlineUserIds]);
  // Suggestions: people I'm not friends with and don't follow yet (verified/official first).
  const suggestions = useMemo(() => people
    .filter(person => !user?.friends?.includes(person.id) && !following.has(person.id) && !person.isBlocked)
    .sort((a, b) => Number(isOfficial(b) || b.isVerified) - Number(isOfficial(a) || a.isVerified))
    .slice(0, 4), [people, user?.friends, following]);

  const toggleFollow = async (person: User) => {
    if (!user || pending) return;
    setPending(person.id);
    try {
      if (following.has(person.id)) await unfollowCreator(user.id, person.id);
      else await followCreator(user.id, person.id);
    } catch (error) {
      console.warn('Follow failed:', error);
    } finally {
      setPending('');
    }
  };

  const searchTag = (tag: string) => {
    const query = `#${tag}`;
    window.history.pushState({ echatApp: true, tab: 'search' }, '', `/search?q=${encodeURIComponent(query)}`);
    window.dispatchEvent(new Event('echat:navigate'));
    window.dispatchEvent(new CustomEvent('echat:search-query', { detail: query }));
  };

  const friendSet = useMemo(() => new Set(user?.friends || []), [user?.friends]);
  const sortedContacts = useMemo(() => [...contacts].sort((a, b) => Number(friendSet.has(b.id)) - Number(friendSet.has(a.id))), [contacts, friendSet]);
  const filteredContacts = contactQuery.trim() ? sortedContacts.filter(person => person.name.toLowerCase().includes(contactQuery.trim().toLowerCase())) : sortedContacts;
  const visibleContacts = showAllContacts || contactQuery ? filteredContacts : filteredContacts.slice(0, 10);

  return (
    <aside aria-label="Contacts and more" className="ec-human sticky top-16 h-[calc(100vh-64px)] w-[300px] shrink-0 select-none space-y-1 overflow-y-auto px-2 pb-6 pt-4 [scrollbar-width:thin] xl:w-[320px] 2xl:w-[360px]">
      <BirthdayCard onViewProfile={onViewProfile} onSendMessage={onOpenChat} />

      {/* Contacts: search, green dot = online, tap to chat, call on hover */}
      <section className="border-t border-[#CED0D4] px-2 pb-3 pt-3 dark:border-white/10" aria-label="Contacts">
        <div className="mb-1 flex items-center justify-between">
          <h2 className="text-[17px] font-semibold text-[#65676B] dark:text-slate-300">Contacts</h2>
          <span className="flex items-center gap-1">
            <span className="mr-1 text-xs text-[#65676B]">{onlineUserIds.filter(id => id !== user?.id).length} online</span>
            <button type="button" onClick={() => { setContactSearchOpen(open => !open); setContactQuery(''); }} aria-label="Search contacts" aria-expanded={contactSearchOpen} className="grid h-8 w-8 place-items-center rounded-full text-[#65676B] hover:bg-[#D8DADF]"><Search size={17} /></button>
          </span>
        </div>
        {contactSearchOpen && <input autoFocus value={contactQuery} onChange={event => setContactQuery(event.target.value)} placeholder="Search contacts" aria-label="Search contacts" className="mb-1 h-9 w-full rounded-full bg-white px-3 text-sm text-[#1A1A1A] outline-none ring-1 ring-[#CED0D4] focus:ring-[#0B5C3F] dark:bg-white/10 dark:text-white" />}
        {visibleContacts.length === 0 ? <p className="px-1 py-2 text-sm text-[#65676B]">{contactQuery ? 'Nobody with that name.' : 'Friends you add will appear here.'}</p> : (
          <div className="space-y-0.5">
            {visibleContacts.map(contact => {
              const online = onlineUserIds.includes(contact.id);
              const name = isOfficial(contact) ? 'EChat Official - Developer' : contact.name;
              return (
                <div key={contact.id} role="button" tabIndex={0} onClick={() => onOpenChat(contact)} onKeyDown={event => { if (event.key === 'Enter') onOpenChat(contact); }}
                  className="group flex cursor-pointer items-center gap-3 rounded-lg p-1.5 transition-colors hover:bg-[#E4E6EB] dark:hover:bg-white/5">
                  <span className="relative shrink-0">
                    <UserAvatar src={contact.avatar} name={contact.name} size={36} />
                    {online && <span aria-label="Online" className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full bg-[#31A24C] ring-2 ring-[#F0F2F5] dark:ring-[#18191a]" />}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-[#1A1A1A] dark:text-slate-100">{name}</span>
                  <span className="flex gap-0.5 opacity-0 transition group-hover:opacity-100">
                    <button type="button" onClick={event => { event.stopPropagation(); void startCall(contact.id, name, contact.avatar, 'audio'); }} title="Audio call" aria-label={`Call ${name}`} className="grid h-7 w-7 place-items-center rounded-full text-[#65676B] hover:bg-[#D8DADF] hover:text-[#0B5C3F]"><Phone size={15} /></button>
                    <button type="button" onClick={event => { event.stopPropagation(); void startCall(contact.id, name, contact.avatar, 'video'); }} title="Video call" aria-label={`Video call ${name}`} className="grid h-7 w-7 place-items-center rounded-full text-[#65676B] hover:bg-[#D8DADF] hover:text-[#0B5C3F]"><Video size={15} /></button>
                  </span>
                </div>
              );
            })}
            {!contactQuery && filteredContacts.length > 10 && <button type="button" onClick={() => setShowAllContacts(value => !value)} className="w-full rounded-lg py-2 text-sm font-medium text-[#0B5C3F] hover:bg-[#E4E6EB] dark:text-[#6fcf9f]">{showAllContacts ? 'Show less' : `Show all ${filteredContacts.length}`}</button>}
          </div>
        )}
      </section>

      {/* Your groups (+ Create new group) */}
      <section className="border-t border-[#CED0D4] px-2 pb-3 pt-3 dark:border-white/10" aria-label="Your groups">
        <h2 className="mb-1 text-[17px] font-semibold text-[#65676B] dark:text-slate-300">Your groups</h2>
        <div className="space-y-0.5">
          {myGroups.map(group => (
            <button key={group.id} type="button" onClick={() => openGroup(group.id)} className="flex w-full items-center gap-3 rounded-lg p-1.5 text-left hover:bg-[#E4E6EB] dark:hover:bg-white/5">
              <img src={group.avatar || initialsAvatar(group.name)} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" />
              <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-[#1A1A1A] dark:text-slate-100">{group.name}</span>
            </button>
          ))}
          <button type="button" onClick={() => openGroup()} className="flex w-full items-center gap-3 rounded-lg p-1.5 text-left hover:bg-[#E4E6EB] dark:hover:bg-white/5">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#E4E6EB] text-[#1A1A1A] dark:bg-white/10 dark:text-white"><Plus size={20} /></span>
            <span className="text-[15px] font-medium text-[#1A1A1A] dark:text-slate-100">Create new group</span>
          </button>
        </div>
      </section>

      {/* Live Now */}
      <Panel title="Live Now" icon={<span className="h-2.5 w-2.5 rounded-full bg-[#E41E3F]" />}
        action={onOpenLive && <button type="button" onClick={onOpenLive} className="text-sm font-medium text-[#0B5C3F] hover:underline dark:text-[#6fcf9f]">See all</button>}>
        {lives.length === 0 ? (
          <button type="button" onClick={onOpenLive} className="flex w-full items-center gap-3 rounded-lg bg-[#F0F2F5] p-3 text-left text-sm text-[#65676B] dark:bg-white/5 dark:text-slate-300">
            <Radio size={20} className="shrink-0 text-[#65676B]" />Nobody is live right now.
          </button>
        ) : (
          <div className="space-y-1">
            {lives.map(stream => (
              <button key={stream.id} type="button" onClick={() => (onWatchLive ? onWatchLive(stream) : onOpenLive?.())} className="flex w-full items-center gap-3 rounded-lg p-1.5 text-left transition-colors hover:bg-[#F0F2F5] dark:hover:bg-white/5">
                <span className="relative shrink-0 rounded-full bg-[#E41E3F] p-[2px]">
                  <UserAvatar src={liveHosts[stream.hostId]?.avatar || stream.hostAvatar} name={liveHosts[stream.hostId]?.name || stream.hostName} size={40} className="border-2 border-white dark:border-[#242526]" />
                  <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded bg-[#E41E3F] px-1 text-[8px] font-black leading-3 tracking-wider text-white">LIVE</span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-[#1A1A1A] dark:text-white">{liveHosts[stream.hostId]?.name || stream.hostName}</span>
                  <span className="block truncate text-xs text-slate-500 dark:text-slate-400">{stream.title || stream.category || 'Live now'}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1 text-[11px] font-semibold text-slate-500"><Eye size={12} />{stream.viewersCount || 0}</span>
              </button>
            ))}
          </div>
        )}
      </Panel>

      {/* Who to follow */}
      {suggestions.length > 0 && (
        <Panel title="Who to follow" icon={<UserPlus size={17} className="text-[#65676B]" />}>
          <div className="space-y-2.5">
            {suggestions.map(person => {
              const followed = following.has(person.id);
              const name = isOfficial(person) ? 'EChat Official' : person.name;
              return (
                <div key={person.id} className="flex items-center gap-3">
                  <button type="button" onClick={() => onViewProfile(person.id)} className="shrink-0"><UserAvatar src={person.avatar} name={person.name} size={40} /></button>
                  <button type="button" onClick={() => onViewProfile(person.id)} className="min-w-0 flex-1 text-left">
                    <span className="flex items-center gap-1 text-sm font-semibold text-[#1A1A1A] dark:text-white"><span className="truncate">{name}</span>{(person.isVerified || isOfficial(person)) && <VerifiedBadge size={13} />}</span>
                    <span className="block truncate text-xs text-slate-500 dark:text-slate-400">{person.location && person.location !== 'Global' ? person.location : person.bio || 'On EChat'}</span>
                  </button>
                  <button type="button" onClick={() => void toggleFollow(person)} disabled={pending === person.id}
                    className={`flex h-8 shrink-0 items-center gap-1 rounded-md px-3 text-[13px] font-semibold transition-colors disabled:opacity-60 ${followed ? 'bg-[#E4E6EB] text-[#1A1A1A] dark:bg-white/10 dark:text-slate-200' : 'bg-[#0B5C3F] text-white hover:bg-[#094A33]'}`}>
                    {followed ? <><Check size={13} />Following</> : 'Follow'}
                  </button>
                </div>
              );
            })}
          </div>
        </Panel>
      )}

      {/* Trending */}
      <Panel title="Trending" icon={<TrendingUp size={17} className="text-[#65676B]" />}>
        {trending.length === 0 ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">Use #hashtags in your posts to start a trend.</p>
        ) : (
          <ol className="space-y-0.5">
            {trending.map((item, index) => (
              <li key={item.tag}>
                <button type="button" onClick={() => searchTag(item.tag)} className="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[#F0F2F5] dark:hover:bg-white/5">
                  <span className="w-4 text-xs font-semibold text-[#65676B]">{index + 1}</span>
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-[#1A1A1A] dark:text-white">#{item.tag}</span><span className="text-xs text-[#65676B]">{item.count} {item.count === 1 ? 'post' : 'posts'}</span></span>
                  
                </button>
              </li>
            ))}
          </ol>
        )}
      </Panel>

      <div className="px-1 text-xs text-[#65676B]">
        <button type="button" onClick={() => setShowTerms(true)} className="hover:underline">EChat Terms & Conditions</button> · © {new Date().getFullYear()} EChat
      </div>
      <TermsModal isOpen={showTerms} onClose={() => setShowTerms(false)} />
    </aside>
  );
};
