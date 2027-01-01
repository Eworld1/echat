import React, { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { withRetry } from '../../services/retry';
import { Radio, ArrowLeft, ArrowRight, FolderOpen, Flag, Phone, Star, Video, Bell, BellOff, Camera, Check, ChevronDown, ChevronUp, Image as ImageIcon, Loader2, LogOut, MoreVertical, Pencil, Pin, PinOff, Heart, Archive, ArchiveRestore, Search, ShieldCheck, Trash2, UserMinus, UserPlus, Users, X, MessageCircle, UserRound, FileDown } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useSocket } from '../../context/SocketContext';
import { UserAvatar } from '../UserAvatar';
import { api, type ChatGroupView, type GroupMessage } from '../../services/api';
import type { User } from '../../types';
import { messagePreview } from '../../../server/messagePreview';
import { friendlyError } from '../../services/friendlyError';
import { useBackButton } from '../../hooks/useBackButton';
import { ExportChatSheet } from './ExportChatSheet';
import { groupChatId, useActivitySender, useChatActivity } from '../../services/chatActivity';
import { ChatActivityIndicator } from '../ChatActivityIndicator';
import { ChatMediaViewer, downloadChatAttachment, shareChatAttachment, type ChatAttachmentItem, type ChatMediaItem } from '../ChatMediaViewer';
import { useTranslateAction, wordsOf } from './MessageTranslation';
import { ConfirmDialog, DeleteMessageModal, ForwardedLabel, MessageActionSheet, ReactionChips, ReplyQuote, ReportMessageSheet, SwipeableMessage } from './ChatActions';
import { ForwardSheet } from './ForwardSheet';
import { ChatWallpaperLayer, MuteSheet, WallpaperSheet, muteLabel, saveChatSettings } from './ChatSettingsSheets';
import { isChatMuted, useChatSettings, wallpaperFor } from '../../services/chatSettings';
import { enqueueMessage, newClientId, onQueuedMessageSent, useOutbox, type QueuedCard } from '../../services/outbox';
import { categoryOf, noteIssue } from '../../services/diag';
import { OfflineQueueBanner, QueuedBubble } from './OfflineQueue';
import { readCachedMessages, saveCachedMessages } from '../../services/chatCache';
import { readInlineMedia } from '../../services/inlineMediaStore';
import { uploadPhoto, PHOTO_ACCEPT } from '../../services/photoUpload';
import { savedMessage } from '../../utils/saveMedia';
import { GroupAvatar, firstName, groupNoticeText, listNames } from './GroupBits';
import { ChatMediaLibrary, ContactSheet, DayPill, EDIT_WINDOW_MS, EventSheet, LocationSheet, MessageBubble, MessageComposer, PollSheet, dedupeMessages, getMessageAttachments, isPlainText, isSendingMessage, startOfDay } from '../../pages/MessagesPage';
import { ChatCardsContext, type ChatCardsEnv } from './ChatCardBubbles';
import { contactAsDraft, pollAsDraft, sendChatCard, type ContactDraft, type EventDraft, type LocationDraft, type PollDraft } from '../../services/chatCards';
import { UploadTray } from './media/UploadTray';
import { LiveChatBar } from './liveconnect/LiveChatBar';
import { openGoLive } from '../../services/liveConnect';
import { MediaSummaryRow, SecurityNote, StarredSheet } from './info/ChatInfoParts';
import { beginConference, conferenceApi, CONFERENCE_EVENT, currentConference, loadConferenceScreen, onConferenceSession, type ConferenceEntry, type ConferenceInfo, type ConferenceKind, type ConferenceNews } from '../../services/conference';
import { reportGroup, useStarredIds } from '../../services/chatInfo';
import { echatConfirm } from '../EchatDialog';
import { fileProblem, kindOfFile, onMediaSent, photoAsInlineData, queueMedia, type OutgoingMedia } from '../../services/mediaSend';

/**
 * Echat Chat groups (WhatsApp style): New group, the group chat, and Group info.
 * Everything is checked and saved by the server (server/chatGroups.ts); this screen only shows it.
 */

type Person = Pick<User, 'id' | 'name' | 'avatar'>;
const MAX_NAME = 60;
const MAX_DESCRIPTION = 300;
const sheet = 'fixed inset-0 z-[110] flex flex-col bg-white';
const rowButton = 'flex min-h-[56px] w-full items-center gap-3 px-4 text-left hover:bg-[#F0F2F5]';

/** Pick people (New group / Add members): search, tick, chips of who is chosen. */
const PeoplePicker: React.FC<{ people: Person[]; chosen: Person[]; onToggle: (person: Person) => void; exclude?: Set<string>; loading?: boolean }> = ({ people, chosen, onToggle, exclude, loading }) => {
  const [query, setQuery] = useState('');
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return people.filter(person => !exclude?.has(person.id) && (!q || (person.name || '').toLowerCase().includes(q))).slice(0, 80);
  }, [people, query, exclude]);
  const chosenIds = new Set(chosen.map(person => person.id));
  return <>
    {chosen.length > 0 && <div className="flex shrink-0 gap-3 overflow-x-auto border-b border-slate-100 px-4 py-3" data-testid="group-chosen">
      {chosen.map(person => <button key={person.id} type="button" onClick={() => onToggle(person)} className="relative flex w-14 shrink-0 flex-col items-center gap-1" aria-label={`Remove ${person.name}`}>
        <UserAvatar src={person.avatar} name={person.name} size={44} />
        <span className="absolute right-0 top-0 grid h-5 w-5 place-items-center rounded-full bg-[#65676B] text-white ring-2 ring-white"><X size={11} strokeWidth={3} /></span>
        <span className="w-full truncate text-center text-[11px] text-[#1A1A1A]">{firstName(person.name)}</span>
      </button>)}
    </div>}
    <div className="shrink-0 px-3 py-2"><div className="flex h-10 items-center gap-2 rounded-full bg-[#F0F2F5] px-3"><Search size={17} className="text-[#65676B]" /><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search people" aria-label="Search people" className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" /></div></div>
    <div className="min-h-0 flex-1 overflow-y-auto pb-24">
      {loading && <p className="px-4 py-6 text-center text-sm text-[#65676B]">Loading people…</p>}
      {!loading && shown.length === 0 && <p className="px-4 py-6 text-center text-sm text-[#65676B]">No people found.</p>}
      {shown.map(person => <button key={person.id} type="button" role="checkbox" aria-checked={chosenIds.has(person.id)} data-testid="group-person" onClick={() => onToggle(person)} className={rowButton}>
        <UserAvatar src={person.avatar} name={person.name} size={42} />
        <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-[#1A1A1A]">{person.name}</span>
        <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full border-2 ${chosenIds.has(person.id) ? 'border-[#0B5C3F] bg-[#0B5C3F] text-white' : 'border-[#BCC0C4]'}`}>{chosenIds.has(person.id) && <Check size={14} strokeWidth={3} />}</span>
      </button>)}
    </div>
  </>;
};

const skippedNote = (skipped: { name: string }[]) => skipped.length ? `${listNames(skipped.map(item => item.name))} could not be added (their privacy settings, or a block).` : '';

/** New group: choose people, then a name (and an optional description). */
export const CreateGroupSheet: React.FC<{ people: Person[]; loadingPeople?: boolean; onClose: () => void; onCreated: (group: ChatGroupView, note: string) => void }> = ({ people, loadingPeople, onClose, onCreated }) => {
  const [step, setStep] = useState<'pick' | 'name'>('pick');
  const [chosen, setChosen] = useState<Person[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useBackButton(true, () => (step === 'name' ? setStep('pick') : onClose()), 'new-group');
  const toggle = (person: Person) => setChosen(current => current.some(item => item.id === person.id) ? current.filter(item => item.id !== person.id) : current.length >= 255 ? current : [...current, person]);
  const create = async () => {
    if (!name.trim() || busy) return;
    setBusy(true); setError('');
    try {
      const result = await api.createChatGroup(name.trim(), chosen.map(person => person.id), description.trim());
      onCreated(result.group, skippedNote(result.skipped));
    } catch (err) {
      const skipped = (err as { skipped?: { name: string }[] }).skipped;
      setError(friendlyError(err, 'Could not make the group. Please try again.') + (skipped?.length ? ` ${skippedNote(skipped)}` : ''));
    } finally { setBusy(false); }
  };
  return <div className={sheet} role="dialog" aria-label="New group" data-testid="create-group">
    <header className="flex min-h-[56px] shrink-0 items-center gap-2 border-b border-slate-100 px-2">
      <button type="button" onClick={() => (step === 'name' ? setStep('pick') : onClose())} aria-label="Back" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><ArrowLeft size={20} /></button>
      <div className="min-w-0 flex-1"><h2 className="text-[17px] font-bold text-[#1A1A1A]">New group</h2><p className="text-[12px] text-[#65676B]">{step === 'pick' ? (chosen.length ? `${chosen.length} selected` : 'Add people') : 'Add a group name'}</p></div>
    </header>
    {step === 'pick' ? <>
      <PeoplePicker people={people} chosen={chosen} onToggle={toggle} loading={loadingPeople} />
      <button type="button" disabled={!chosen.length} onClick={() => setStep('name')} aria-label="Next" data-testid="group-next" className="absolute bottom-[calc(20px+env(safe-area-inset-bottom))] right-4 grid h-14 w-14 place-items-center rounded-full bg-[#0B5C3F] text-white shadow-md disabled:opacity-40"><ArrowRight size={24} /></button>
    </> : <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <div className="flex items-center gap-3"><GroupAvatar name="New group" size={56} /><label className="min-w-0 flex-1"><span className="sr-only">Group name</span><input autoFocus value={name} maxLength={MAX_NAME} onChange={event => setName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void create(); }} placeholder="Group name" aria-label="Group name" className="h-11 w-full border-b-2 border-[#0B5C3F] bg-transparent text-[16px] outline-none" /></label></div>
      <label className="block text-[13px] font-semibold text-[#65676B]">Description (optional)<textarea value={description} maxLength={MAX_DESCRIPTION} onChange={event => setDescription(event.target.value)} rows={3} className="mt-1 block w-full resize-none rounded-lg bg-[#F0F2F5] p-3 text-[15px] font-normal text-[#1A1A1A] outline-none" /></label>
      <p className="text-[13px] text-[#65676B]">Members: {listNames(chosen.map(person => firstName(person.name)))}</p>
      {error && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
      <button type="button" onClick={() => void create()} disabled={!name.trim() || busy} data-testid="group-create" className="flex h-11 items-center justify-center gap-2 rounded-lg bg-[#0B5C3F] font-semibold text-white disabled:opacity-50">{busy ? <Loader2 size={18} className="animate-spin" /> : <Check size={18} />}Create group</button>
    </div>}
  </div>;
};

const Switch: React.FC<{ on: boolean; label: string; note: string; busy?: boolean; onChange: (on: boolean) => void; testId?: string }> = ({ on, label, note, busy, onChange, testId }) => (
  <button type="button" role="switch" aria-checked={on} disabled={busy} onClick={() => onChange(!on)} data-testid={testId} className={`${rowButton} py-2 disabled:opacity-60`}>
    <span className="min-w-0 flex-1"><span className="block text-[15px] font-medium text-[#1A1A1A]">{label}</span><span className="block text-[12px] text-[#65676B]">{note}</span></span>
    <span className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${on ? 'bg-[#0B5C3F]' : 'bg-[#BCC0C4]'}`}><span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${on ? 'left-[22px]' : 'left-0.5'}`} /></span>
  </button>
);

/** Group info: photo, name, description, members (admins manage them), settings, mute, wallpaper, clear, exit. */
const GroupInfoPanel: React.FC<{
  group: ChatGroupView; myId: string; people: Person[]; loadingPeople?: boolean; onNeedPeople: () => void;
  onChanged: (group: ChatGroupView) => void; onClose: () => void; onClear: () => void; onExit: () => void;
  onMessage: (person: Person) => void; onProfile: (id: string) => void; onNotice: (text: string) => void;
  /** Echat Chat: search in the chat, the media library, go to a starred message, call one member. */
  chatApp?: boolean; refreshKey?: string;
  onSearch?: () => void; onOpenLibrary?: () => void; onOpenMessage?: (id: string) => void;
  onCallMember?: (person: Person, type: 'audio' | 'video') => void;
}> = ({ group, myId, people, loadingPeople, onNeedPeople, onChanged, onClose, onClear, onExit, onMessage, onProfile, onNotice, chatApp, refreshKey, onSearch, onOpenLibrary, onOpenMessage, onCallMember }) => {
  useBackButton(true, onClose, 'group-info');
  const [memberSearch, setMemberSearch] = useState('');
  const [infoSheet, setInfoSheet] = useState<null | 'starred' | 'report'>(null);
  const creator = group.members.find(member => member.id === group.createdBy);
  const amAdmin = group.admins.includes(myId);
  const canEdit = amAdmin || !group.onlyAdminsEdit;
  const chatSettings = useChatSettings(myId);
  const muted = isChatMuted(chatSettings, group.id);
  const [editing, setEditing] = useState<null | 'name' | 'description'>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [toAdd, setToAdd] = useState<Person[]>([]);
  const [memberFor, setMemberFor] = useState<Person | null>(null);
  const [sub, setSub] = useState<null | 'mute' | 'wallpaper'>(null);
  const [confirm, setConfirm] = useState<null | 'clear' | 'exit' | { remove: Person }>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const run = async (key: string, work: () => Promise<ChatGroupView | void>, done?: string) => {
    setBusy(key); setError('');
    try { const next = await work(); if (next) onChanged(next); if (done) onNotice(done); return true; }
    catch (err) { setError(friendlyError(err, 'Could not save. Please try again.')); return false; }
    finally { setBusy(''); }
  };
  const saveText = async () => {
    if (!editing) return;
    const field = editing;
    if (field === 'name' && !value.trim()) { setError('Type a group name.'); return; }
    if (await run(field, () => api.updateChatGroup(group.id, { [field]: value.trim() }))) setEditing(null);
  };
  const changePhoto = async (file: File | undefined) => {
    if (!file) return;
    await run('photo', async () => api.updateChatGroup(group.id, { photo: await uploadPhoto(file, 'echat/groups') }), 'Group photo changed');
  };
  const addPeople = async () => {
    if (!toAdd.length) return;
    let note = '';
    if (await run('add', async () => { const result = await api.addGroupMembers(group.id, toAdd.map(person => person.id)); note = skippedNote(result.skipped); return result.group; })) {
      setAdding(false); setToAdd([]); if (note) onNotice(note);
    }
  };
  const members = [...group.members].sort((a, b) => (a.id === myId ? -1 : b.id === myId ? 1 : 0) || Number(group.admins.includes(b.id)) - Number(group.admins.includes(a.id)) || a.name.localeCompare(b.name));
  if (adding) return <div className={sheet} role="dialog" aria-label="Add members" data-testid="add-members">
    <header className="flex min-h-[56px] shrink-0 items-center gap-2 border-b border-slate-100 px-2">
      <button type="button" onClick={() => { setAdding(false); setToAdd([]); }} aria-label="Back" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><ArrowLeft size={20} /></button>
      <h2 className="flex-1 text-[17px] font-bold text-[#1A1A1A]">Add members</h2>
    </header>
    <PeoplePicker people={people} chosen={toAdd} loading={loadingPeople} exclude={new Set(group.members.map(member => member.id))} onToggle={person => setToAdd(current => current.some(item => item.id === person.id) ? current.filter(item => item.id !== person.id) : [...current, person])} />
    {error && <p role="alert" className="absolute inset-x-4 bottom-24 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
    <button type="button" disabled={!toAdd.length || busy === 'add'} onClick={() => void addPeople()} aria-label="Add" data-testid="add-members-done" className="absolute bottom-[calc(20px+env(safe-area-inset-bottom))] right-4 grid h-14 w-14 place-items-center rounded-full bg-[#0B5C3F] text-white shadow-md disabled:opacity-40">{busy === 'add' ? <Loader2 size={22} className="animate-spin" /> : <Check size={24} />}</button>
  </div>;
  const shownMembers = memberSearch.trim() ? members.filter(member => member.name.toLowerCase().includes(memberSearch.trim().toLowerCase())) : members;
  return <div className="fixed inset-0 z-[100] flex flex-col bg-white md:left-auto md:w-[440px] md:border-l md:border-slate-200 md:shadow-xl" role="dialog" aria-label="Group info" data-testid="group-info">
    <header className="flex min-h-[56px] shrink-0 items-center gap-2 border-b border-slate-100 px-2">
      <button type="button" onClick={onClose} aria-label="Back" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><ArrowLeft size={20} /></button>
      <h2 className="flex-1 text-[17px] font-bold text-[#1A1A1A]">Group info</h2>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto bg-[#F0F2F5]">
      <section className="flex flex-col items-center gap-2 bg-white px-4 pb-4 pt-6 text-center">
        <span className="relative">
          <GroupAvatar photo={group.photo} name={group.name} size={96} />
          {canEdit && <button type="button" onClick={() => photoRef.current?.click()} disabled={busy === 'photo'} aria-label="Change group photo" className="absolute bottom-0 right-0 grid h-9 w-9 place-items-center rounded-full bg-[#0B5C3F] text-white ring-2 ring-white">{busy === 'photo' ? <Loader2 size={16} className="animate-spin" /> : <Camera size={16} />}</button>}
          <input ref={photoRef} type="file" accept={PHOTO_ACCEPT} className="hidden" onChange={event => { void changePhoto(event.target.files?.[0]); event.target.value = ''; }} />
        </span>
        {editing === 'name' ? <div className="flex w-full max-w-sm items-center gap-2"><input autoFocus value={value} maxLength={MAX_NAME} onChange={event => setValue(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void saveText(); }} aria-label="Group name" className="h-10 min-w-0 flex-1 border-b-2 border-[#0B5C3F] text-center text-[18px] outline-none" /><button type="button" onClick={() => void saveText()} aria-label="Save name" className="grid h-9 w-9 place-items-center rounded-full text-[#0B5C3F] hover:bg-[#F0F2F5]">{busy === 'name' ? <Loader2 size={18} className="animate-spin" /> : <Check size={20} />}</button></div>
          : <div className="flex items-center gap-1"><h3 className="text-[20px] font-bold text-[#1A1A1A]" data-testid="group-info-name">{group.name}</h3>{canEdit && <button type="button" onClick={() => { setEditing('name'); setValue(group.name); }} aria-label="Change group name" className="grid h-8 w-8 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5]"><Pencil size={16} /></button>}</div>}
        <p className="text-[13px] text-[#65676B]">Group · {group.members.length} {group.members.length === 1 ? 'member' : 'members'}</p>
        <p className="text-[12.5px] text-[#667781]" data-testid="group-info-created">Created by {group.createdBy === myId ? 'you' : creator?.name || 'a former member'}{group.createdAt ? ` · ${new Date(group.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}` : ''}</p>
        {chatApp && <div className="mt-3 flex justify-center gap-2">
          {onSearch && <button type="button" onClick={onSearch} data-testid="group-info-search" className="flex min-w-[88px] flex-col items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[13px] font-semibold text-[#0B5C3F] hover:bg-[#F7F8FA]"><Search size={20} />Search</button>}
          {amAdmin && <button type="button" onClick={() => { onNeedPeople(); setAdding(true); setError(''); }} data-testid="group-info-add" className="flex min-w-[88px] flex-col items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[13px] font-semibold text-[#0B5C3F] hover:bg-[#F7F8FA]"><UserPlus size={20} />Add</button>}
        </div>}
      </section>
      <section className="mt-2 bg-white px-4 py-3">
        {editing === 'description' ? <div className="flex flex-col gap-2"><textarea autoFocus value={value} maxLength={MAX_DESCRIPTION} onChange={event => setValue(event.target.value)} rows={3} aria-label="Group description" className="w-full resize-none rounded-lg bg-[#F0F2F5] p-2 text-[15px] outline-none" /><div className="flex justify-end gap-2"><button type="button" onClick={() => setEditing(null)} className="h-9 rounded-lg px-3 text-sm font-semibold text-[#65676B] hover:bg-[#F0F2F5]">Cancel</button><button type="button" onClick={() => void saveText()} className="h-9 rounded-lg bg-[#0B5C3F] px-3 text-sm font-semibold text-white">{busy === 'description' ? 'Saving…' : 'Save'}</button></div></div>
          : <button type="button" disabled={!canEdit} onClick={() => { setEditing('description'); setValue(group.description); }} className="block w-full text-left disabled:cursor-default"><span className={`block whitespace-pre-wrap text-[15px] ${group.description ? 'text-[#1A1A1A]' : 'text-[#0B5C3F]'}`}>{group.description || (canEdit ? 'Add group description' : 'No description')}</span></button>}
      </section>
      {chatApp && onOpenLibrary && <MediaSummaryRow chat={{ kind: 'group', id: group.id }} refreshKey={refreshKey} onOpen={onOpenLibrary} />}
      {chatApp && <section className="mt-2 bg-white py-1">
        <button type="button" onClick={() => setInfoSheet('starred')} data-testid="group-starred" className={rowButton}><Star size={20} className="text-[#65676B]" /><span className="flex-1 text-[15px] font-medium text-[#1A1A1A]">Starred messages</span></button>
      </section>}
      <section className="mt-2 bg-white py-1">
        <button type="button" onClick={() => setSub('mute')} className={rowButton}>{muted ? <BellOff size={20} className="text-[#65676B]" /> : <Bell size={20} className="text-[#65676B]" />}<span className="flex-1"><span className="block text-[15px] font-medium text-[#1A1A1A]">Mute notifications</span><span className="block text-[12px] text-[#65676B]">{muted ? muteLabel(Number(chatSettings.muted?.[group.id] || 0)) : 'Off'}</span></span></button>
        <button type="button" onClick={() => setSub('wallpaper')} className={rowButton}><ImageIcon size={20} className="text-[#65676B]" /><span className="flex-1 text-[15px] font-medium text-[#1A1A1A]">Chat wallpaper</span></button>
      </section>
      {amAdmin && <section className="mt-2 bg-white py-1" aria-label="Group settings">
        <p className="px-4 pt-2 text-[13px] font-semibold text-[#65676B]">Group settings (admins)</p>
        <Switch testId="only-admins-send" on={group.onlyAdminsSend} busy={busy === 'send'} label="Only admins can send messages" note="Members can still read and react" onChange={on => void run('send', () => api.updateChatGroup(group.id, { onlyAdminsSend: on }))} />
        <Switch on={group.onlyAdminsEdit} busy={busy === 'edit'} label="Only admins can edit group info" note="Name, description and photo" onChange={on => void run('edit', () => api.updateChatGroup(group.id, { onlyAdminsEdit: on }))} />
      </section>}
      <section className="mt-2 bg-white py-1" aria-label="Members">
        <p className="px-4 pt-2 text-[13px] font-semibold text-[#65676B]">{group.members.length} members · {group.admins.length} {group.admins.length === 1 ? 'admin' : 'admins'}</p>
        {group.members.length > 4 && <div className="px-4 pb-1 pt-2"><input type="search" value={memberSearch} onChange={event => setMemberSearch(event.target.value)} placeholder="Search members" aria-label="Search members" data-testid="member-search" className="h-9 w-full rounded-full bg-[#F0F2F5] px-3 text-[14px] outline-none focus:ring-2 focus:ring-[#0B5C3F]/30" /></div>}
        {chatApp && <p className="px-4 pb-1 pt-1 text-[12.5px] text-[#667781]">Group calls: tap the call button at the top of the chat to call everyone.</p>}
        {amAdmin && <button type="button" onClick={() => { onNeedPeople(); setAdding(true); setError(''); }} data-testid="add-members-row" className={rowButton}><span className="grid h-10 w-10 place-items-center rounded-full bg-[#0B5C3F] text-white"><UserPlus size={19} /></span><span className="flex-1 text-[15px] font-semibold text-[#1A1A1A]">Add members</span></button>}
        {memberSearch.trim() && !shownMembers.length && <p className="px-4 py-3 text-[13.5px] text-[#667781]">No members match.</p>}
        {shownMembers.map(member => <button key={member.id} type="button" data-testid="group-member" onClick={() => (member.id === myId ? undefined : setMemberFor(member))} className={rowButton}>
          <UserAvatar src={member.avatar} name={member.name} size={40} />
          <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-[#1A1A1A]">{member.id === myId ? 'You' : member.name}</span>
          {group.admins.includes(member.id) && <span className="shrink-0 rounded-md bg-[#E7F1EC] px-2 py-0.5 text-[11px] font-semibold text-[#0B5C3F]">Group admin</span>}
        </button>)}
      </section>
      {chatApp && <SecurityNote />}
      <section className="mb-6 mt-2 bg-white py-1">
        <button type="button" onClick={() => setConfirm('clear')} className={`${rowButton} text-red-600`}><Trash2 size={20} /><span className="text-[15px] font-medium">Clear chat</span></button>
        {chatApp && <button type="button" onClick={() => setInfoSheet('report')} data-testid="report-group" className={`${rowButton} text-red-600`}><Flag size={20} /><span className="text-[15px] font-medium">Report group</span></button>}
        <button type="button" onClick={() => setConfirm('exit')} data-testid="exit-group" className={`${rowButton} text-red-600`}><LogOut size={20} /><span className="text-[15px] font-medium">Exit group</span></button>
      </section>
      {error && <p role="alert" className="mx-4 mb-6 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
    </div>
    {memberFor && <div className="fixed inset-0 z-[120] flex items-end justify-center bg-black/40 sm:items-center" onClick={() => setMemberFor(null)} role="presentation">
      <div role="menu" aria-label={memberFor.name} onClick={event => event.stopPropagation()} className="w-full max-w-sm rounded-t-xl bg-white p-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:rounded-xl">
        <p className="px-4 pb-2 pt-2 text-[15px] font-bold text-[#1A1A1A]">{memberFor.name}</p>
        <button type="button" role="menuitem" onClick={() => { const person = memberFor; setMemberFor(null); onMessage(person); }} className={rowButton}><MessageCircle size={19} className="text-[#0B5C3F]" />Message {firstName(memberFor.name)}</button>
        {onCallMember && <button type="button" role="menuitem" data-testid="member-call" onClick={() => { const person = memberFor; setMemberFor(null); onCallMember(person, 'audio'); }} className={rowButton}><Phone size={19} className="text-[#0B5C3F]" />Voice call</button>}
        {onCallMember && <button type="button" role="menuitem" onClick={() => { const person = memberFor; setMemberFor(null); onCallMember(person, 'video'); }} className={rowButton}><Video size={19} className="text-[#0B5C3F]" />Video call</button>}
        <button type="button" role="menuitem" onClick={() => { const id = memberFor.id; setMemberFor(null); onProfile(id); }} className={rowButton}><UserRound size={19} className="text-[#65676B]" />View EWorld profile</button>
        {amAdmin && <button type="button" role="menuitem" data-testid="toggle-admin" onClick={() => { const person = memberFor; const make = !group.admins.includes(person.id); setMemberFor(null); void run('admin', () => api.setGroupAdmin(group.id, person.id, make), make ? `${person.name} is now an admin` : `${person.name} is no longer an admin`); }} className={rowButton}><ShieldCheck size={19} className="text-[#65676B]" />{group.admins.includes(memberFor.id) ? 'Dismiss as admin' : 'Make group admin'}</button>}
        {amAdmin && <button type="button" role="menuitem" data-testid="remove-member" onClick={() => { setConfirm({ remove: memberFor }); setMemberFor(null); }} className={`${rowButton} text-red-600`}><UserMinus size={19} />Remove from group</button>}
        <button type="button" onClick={() => setMemberFor(null)} className="mt-1 min-h-12 w-full rounded-lg bg-[#F0F2F5] text-[15px] font-semibold text-[#1A1A1A]">Cancel</button>
      </div>
    </div>}
    {infoSheet === 'starred' && <StarredSheet chat={{ kind: 'group', id: group.id }} myId={myId} onOpenMessage={id => { setInfoSheet(null); onOpenMessage?.(id); }} onClose={() => setInfoSheet(null)} />}
    {infoSheet === 'report' && <ReportMessageSheet subject="group" name={group.name} onSend={reason => reportGroup(group.id, reason)} onClose={() => setInfoSheet(null)}
      confirm={reason => echatConfirm({ title: `Report "${group.name}"?`, message: `The Echat team will review this group for "${reason}". Nobody in the group is told.`, confirmLabel: 'Report' })} />}
    {sub === 'mute' && <MuteSheet uid={myId} partnerId={group.id} partnerName={group.name} onClose={() => setSub(null)} />}
    {sub === 'wallpaper' && <WallpaperSheet uid={myId} partnerId={group.id} partnerName={group.name} onClose={() => setSub(null)} />}
    {confirm === 'clear' && <ConfirmDialog title="Clear this chat?" message="All messages in this group are cleared for you. Others keep theirs." confirmLabel="Clear chat" busy={false} onConfirm={() => { setConfirm(null); onClear(); }} onCancel={() => setConfirm(null)} />}
    {confirm === 'exit' && <ConfirmDialog title={`Exit "${group.name}"?`} message="You will stop getting messages from this group. An admin can add you again." confirmLabel="Exit group" busy={busy === 'exit'} error={error} onConfirm={() => void run('exit', () => api.leaveChatGroup(group.id)).then(ok => { if (ok) { setConfirm(null); onExit(); } })} onCancel={() => setConfirm(null)} />}
    {confirm && typeof confirm === 'object' && <ConfirmDialog title={`Remove ${confirm.remove.name}?`} message="They will stop getting messages from this group." confirmLabel="Remove" busy={busy === 'remove'} error={error} onConfirm={() => { const person = confirm.remove; void run('remove', () => api.removeGroupMember(group.id, person.id), `${person.name} was removed`).then(ok => { if (ok) setConfirm(null); }); }} onCancel={() => setConfirm(null)} />}
  </div>;
};

/** Who read my message (people with read receipts on). */
const ReadInfoSheet: React.FC<{ message: GroupMessage; group: ChatGroupView; myId: string; onClose: () => void }> = ({ message, group, myId, onClose }) => {
  useBackButton(true, onClose, 'group-read-info');
  const names = new Map(group.members.map(member => [member.id, member]));
  const others = Object.keys(group.readState).filter(id => id !== myId && names.has(id) && Number(group.joinedAt[id] || 0) <= message.createdAt);
  const read = others.filter(id => group.readState[id] >= message.createdAt);
  const waiting = others.filter(id => group.readState[id] < message.createdAt);
  const row = (id: string) => { const member = names.get(id)!; return <li key={id} className="flex min-h-[52px] items-center gap-3 px-4"><UserAvatar src={member.avatar} name={member.name} size={36} /><span className="truncate text-[15px] text-[#1A1A1A]">{member.name}</span></li>; };
  return <div className="fixed inset-0 z-[120] flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose} role="presentation">
    <div role="dialog" aria-label="Message info" data-testid="read-info" onClick={event => event.stopPropagation()} className="max-h-[80dvh] w-full max-w-sm overflow-y-auto rounded-t-xl bg-white pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:rounded-xl">
      <p className="px-4 pb-1 pt-4 text-[16px] font-bold text-[#1A1A1A]">Message info</p>
      {!group.receipts ? <p className="px-4 py-3 text-sm text-[#65676B]">Your read receipts are off, so you can't see who read it. Turn them on in Settings › Security &amp; Privacy.</p> : <>
        <p className="px-4 pt-2 text-[13px] font-semibold text-[#0B5C3F]">Read by {read.length}</p>
        <ul>{read.map(row)}</ul>
        <p className="px-4 pt-2 text-[13px] font-semibold text-[#65676B]">Not read yet {waiting.length}</p>
        <ul>{waiting.map(row)}</ul>
        <p className="px-4 py-2 text-[12px] text-[#65676B]">People who turned read receipts off are not shown.</p>
      </>}
      <div className="px-2"><button type="button" onClick={onClose} className="mt-1 min-h-12 w-full rounded-lg bg-[#F0F2F5] text-[15px] font-semibold text-[#1A1A1A]">Close</button></div>
    </div>
  </div>;
};

// 409: the same message is already on its way (a double send): the queue finds it saved and stops.
const isConnectionProblem = (err: unknown) => { const status = (err as { status?: number })?.status; return !navigator.onLine || !status || status >= 500 || status === 408 || status === 409 || status === 429; };

/** The group chat itself (fills the chat side of Messages / Echat Chat). */
/** Messages per page in a group chat (slow networks). */
const GROUP_PAGE = 50;

export const GroupChatView: React.FC<{
  groupId: string;
  initialGroup?: ChatGroupView | null;
  people: Person[];
  loadingPeople?: boolean;
  onNeedPeople: () => void;
  onBack: () => void;
  /** Read up to now (the list's unread count goes to 0). */
  onRead: () => void;
  onGroupChanged: (group: ChatGroupView) => void;
  onLastMessage: (message: GroupMessage) => void;
  /** I left or was removed, or the group is gone. */
  onGone: (note: string) => void;
  onMessagePerson: (person: Person) => void;
  onViewProfile: (id: string) => void;
  /** Inside Echat Chat: + offers Location and Poll, and polls can be voted on. */
  chatApp?: boolean;
  /** Open at this message (Starred / Events lists); seq changes for each new request. */
  jumpTo?: { id: string; seq: number } | null;
}> = ({ groupId, initialGroup, people, loadingPeople, onNeedPeople, onBack, onRead, onGroupChanged, onLastMessage, onGone, onMessagePerson, onViewProfile, chatApp = false, jumpTo = null }) => {
  const { user: me } = useAuth();
  const { isConnected, startCall } = useSocket();
  const myId = me?.id || '';
  const [group, setGroup] = useState<ChatGroupView | null>(initialGroup || null);
  // Echat Conference (Echat Chat only): the call going on in this group, and the call screen when I am in it.
  const [conference, setConference] = useState<ConferenceInfo | null>(null);
  const [callMenu, setCallMenu] = useState(false);
  // In this group's call on this phone (the call screen itself is ConferenceHost's).
  const [callEntry, setCallEntry] = useState<ConferenceEntry | null>(() => (currentConference()?.groupId === groupId ? currentConference()!.entry : null));
  useEffect(() => onConferenceSession(() => { const now = currentConference(); setCallEntry(now?.groupId === groupId ? now.entry : null); if (!now) void conferenceApi.status(groupId).then(result => setConference(result.conference)).catch(() => {}); }), [groupId]);
  const [callNote, setCallNote] = useState('');
  useEffect(() => {
    if (!chatApp) return;
    let alive = true;
    void conferenceApi.status(groupId).then(result => { if (alive) setConference(result.conference); }).catch(() => {});
    const onNews = (event: Event) => {
      const news = (event as CustomEvent<ConferenceNews>).detail;
      if (news?.groupId !== groupId) return;
      setConference(news.type === 'conference_ended' ? null : news.conference);
    };
    window.addEventListener(CONFERENCE_EVENT, onNews);
    return () => { alive = false; window.removeEventListener(CONFERENCE_EVENT, onNews); };
  }, [chatApp, groupId]);
  useEffect(() => { if (!callNote) return; const timer = window.setTimeout(() => setCallNote(''), 4000); return () => window.clearTimeout(timer); }, [callNote]);
  /**
   * Start a group call (or join the one that is on). Instant, like a 1-to-1 call: the call screen opens
   * now ("Connecting…") and the call is set up behind it (services/conference beginConference).
   */
  const enterCall = (how: 'start' | 'join', kind: ConferenceKind = 'audio') => {
    setCallMenu(false);
    const started = beginConference({
      groupId, how, kind: how === 'join' ? conference?.kind || kind : kind, myId,
      groupName: group?.name, groupPhoto: group?.photo,
      ...(group ? { members: group.members.map(member => ({ id: member.id, name: member.name, avatar: member.avatar })), admins: group.admins } : {})
    });
    // A second tap on this group's call is simply ignored; a call in another group is mentioned.
    if (!started && currentConference()?.groupId !== groupId) setCallNote('You are already in a call.');
  };
  // The call screen's code is fetched quietly soon after a group opens, so tapping call never waits for it.
  useEffect(() => {
    if (!chatApp) return;
    const timer = window.setTimeout(() => { void loadConferenceScreen().catch(() => {}); }, 1500);
    return () => window.clearTimeout(timer);
  }, [chatApp]);
  const [messages, setMessages] = useState<GroupMessage[]>(() => (myId ? readCachedMessages(myId, groupId) as GroupMessage[] : []));
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  // Upload progress now shows in the upload tray above the box (services/mediaSend.ts).
  const uploadStatus = '';
  const [notice, setNotice] = useState('');
  const [sendError, setSendError] = useState('');
  const [replyTo, setReplyTo] = useState<GroupMessage | null>(null);
  const [editing, setEditing] = useState<GroupMessage | null>(null);
  const [actionFor, setActionFor] = useState<GroupMessage | null>(null);
  const translateAction = useTranslateAction(actionFor?._id, actionFor ? wordsOf(actionFor) : '', actionFor?.senderId === myId);
  const [forwardFor, setForwardFor] = useState<GroupMessage | null>(null);
  const [reportFor, setReportFor] = useState<GroupMessage | null>(null);
  const [deleteFor, setDeleteFor] = useState<GroupMessage | null>(null);
  const [infoFor, setInfoFor] = useState<GroupMessage | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [focusSignal, setFocusSignal] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState<null | 'mute' | 'wallpaper'>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exitOpen, setExitOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [olderOnServer, setOlderOnServer] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const fullLoadedRef = useRef(false);
  const [searchText, setSearchText] = useState('');
  const [searchIndex, setSearchIndex] = useState(0);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const chatSettings = useChatSettings(myId);
  const queued = useOutbox(myId, groupId);
  const containerRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  const firstScrollRef = useRef(false);
  const lastReadCallRef = useRef(0);
  const callbacks = useRef({ onRead, onGroupChanged, onLastMessage, onGone });
  callbacks.current = { onRead, onGroupChanged, onLastMessage, onGone };

  const otherIds = useMemo(() => (group?.members || []).map(member => member.id).filter(id => id !== myId).slice(0, 50), [group, myId]);
  const activityId = groupChatId(groupId);
  const activity = useChatActivity(activityId, myId);
  const myActivity = useActivitySender(activityId, me ? { id: me.id, name: me.name } : null, otherIds);
  const amAdmin = Boolean(group?.admins.includes(myId));
  const canSend = Boolean(group && (!group.onlyAdminsSend || amAdmin));
  const muted = isChatMuted(chatSettings, groupId);
  const pinned = (chatSettings.pinned || []).includes(groupId);
  const archived = (chatSettings.archived || []).includes(groupId);
  const favorite = (chatSettings.favorites || []).includes(groupId);

  useBackButton(searchOpen, () => { setSearchOpen(false); setSearchText(''); }, 'group-search');
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(''), 3000); return () => window.clearTimeout(timer); }, [notice]);
  // This group is open: no message sound for it.
  useEffect(() => { try { localStorage.setItem('echat_active_chat', groupId); } catch { /* ignore */ } return () => { try { if (localStorage.getItem('echat_active_chat') === groupId) localStorage.removeItem('echat_active_chat'); } catch { /* ignore */ } }; }, [groupId]);

  const markRead = useCallback((force = false) => {
    if (document.hidden || !navigator.onLine) return;
    if (!force && Date.now() - lastReadCallRef.current < 1500) return;
    lastReadCallRef.current = Date.now();
    void api.markGroupRead(groupId).then(() => callbacks.current.onRead()).catch(() => {});
  }, [groupId]);

  const load = useCallback(async () => {
    if (!navigator.onLine) { setLoaded(true); return; }
    try {
      // Newest page only (slow networks); older pages already shown are kept.
      const data = await api.getGroupMessages(groupId, { limit: GROUP_PAGE });
      setGroup(data.group); callbacks.current.onGroupChanged(data.group);
      if (!fullLoadedRef.current) setOlderOnServer(Boolean(data.hasMore));
      setMessages(previous => {
        const oldestInPage = data.hasMore && data.messages.length ? Math.min(...data.messages.map(m => Number(m.createdAt) || 0)) : -Infinity;
        const older = previous.filter(m => !isSendingMessage(m) && Number(m.createdAt) < oldestInPage);
        const pending = previous.filter(m => isSendingMessage(m) && !data.messages.some(row => row._id === m._id));
        return dedupeMessages([...older, ...data.messages, ...pending]) as GroupMessage[];
      });
      setLoaded(true); setLoadError('');
      if (data.messages.some(m => m.senderId !== myId && !m.system)) markRead();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 404) { callbacks.current.onGone('You are no longer in this group.'); return; }
      setLoadError(friendlyError(err, 'Could not load messages.'));
      setLoaded(true);
    }
  }, [groupId, myId, markRead]);

  useEffect(() => { firstScrollRef.current = false; nearBottomRef.current = true; fullLoadedRef.current = false; setOlderOnServer(false); void load(); }, [load]);
  /** "Load earlier messages": the page before the oldest shown; the screen stays where it was. */
  const loadOlder = async () => {
    const oldest = messages.filter(m => !isSendingMessage(m)).reduce((min, m) => Math.min(min, Number(m.createdAt) || Infinity), Infinity);
    if (!Number.isFinite(oldest) || loadingOlder) return;
    setLoadingOlder(true);
    const box = containerRef.current;
    const fromBottom = box ? box.scrollHeight - box.scrollTop : 0;
    try {
      const data = await withRetry(() => api.getGroupMessages(groupId, { limit: GROUP_PAGE, before: oldest }), { feature: 'chat-group', op: 'load-older' });
      setOlderOnServer(Boolean(data.hasMore));
      nearBottomRef.current = false;
      setMessages(previous => dedupeMessages([...data.messages, ...previous]) as GroupMessage[]);
      window.requestAnimationFrame(() => { const c = containerRef.current; if (c) c.scrollTop = c.scrollHeight - fromBottom; });
    } catch (err) { setNotice(friendlyError(err, 'Could not load earlier messages.')); }
    finally { setLoadingOlder(false); }
  };
  // Search covers the whole group chat: on opening it, the rest is loaded once.
  useEffect(() => {
    if (!searchOpen || !olderOnServer) return;
    let alive = true;
    void api.getGroupMessages(groupId).then(data => {
      if (!alive) return;
      fullLoadedRef.current = true; setOlderOnServer(false);
      setMessages(previous => dedupeMessages([...data.messages, ...previous.filter(m => isSendingMessage(m))]) as GroupMessage[]);
    }).catch(() => {});
    return () => { alive = false; };
  }, [searchOpen, olderOnServer, groupId]);
  // Safety net when the live connection is down: check again every few seconds (and when the app comes back).
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden && navigator.onLine) void load(); }, isConnected ? 45000 : 8000);
    const onVisible = () => { if (!document.hidden) void load(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('online', onVisible); };
  }, [isConnected, load]);

  // Live: messages, edits, deletes, read ticks and group changes.
  useEffect(() => {
    const onEvent = (event: Event) => {
      const data = (event as CustomEvent<{ type: string; groupId?: string; message?: GroupMessage; id?: string; group?: ChatGroupView; userId?: string; at?: number }>).detail;
      if (!data || data.groupId !== groupId && data.group?.id !== groupId) return;
      if (data.type === 'chat_group_message' && data.message) {
        const incoming = data.message;
        setMessages(previous => dedupeMessages([...previous.filter(m => !(isSendingMessage(m) && m.senderId === incoming.senderId && m.text === incoming.text)), incoming]) as GroupMessage[]);
        if (incoming.senderId !== myId) markRead(true);
      } else if (data.type === 'chat_group_message_updated' && data.message) {
        const updated = data.message;
        setMessages(previous => previous.map(m => (m._id === updated._id ? updated : m)));
        if (updated.deletedForEveryone) { setReplyTo(r => (r?._id === updated._id ? null : r)); setEditing(e => { if (e?._id === updated._id) { setDraft(''); return null; } return e; }); }
      } else if (data.type === 'chat_group_message_hidden' && data.id) {
        setMessages(previous => previous.filter(m => m._id !== data.id));
      } else if (data.type === 'chat_group_updated' && data.group) {
        setGroup(data.group); callbacks.current.onGroupChanged(data.group);
      } else if (data.type === 'chat_group_read' && data.userId && data.at) {
        const { userId, at } = data;
        setGroup(current => (current && current.receipts && userId in current.readState ? { ...current, readState: { ...current.readState, [userId]: Math.max(at, current.readState[userId] || 0) } } : current));
      } else if (data.type === 'chat_group_removed') {
        callbacks.current.onGone('You are no longer in this group.');
      }
    };
    window.addEventListener('echat:chat-group', onEvent);
    return () => window.removeEventListener('echat:chat-group', onEvent);
  }, [groupId, myId, markRead]);

  // A queued message reached the server: the real one replaces the queued bubble.
  useEffect(() => onQueuedMessageSent((item, message) => {
    if (item.uid !== myId || item.partnerId !== groupId) return;
    setMessages(previous => dedupeMessages([...previous, message]) as GroupMessage[]);
    callbacks.current.onLastMessage(message as GroupMessage);
  }), [groupId, myId]);

  const shown = useMemo(() => messages.filter(m => m.groupId === groupId || !m.groupId).sort((a, b) => a.createdAt - b.createdAt), [messages, groupId]);
  useEffect(() => { if (myId && loaded) { const rows = shown.filter(m => !isSendingMessage(m)); if (rows.length) saveCachedMessages(myId, groupId, rows); } }, [myId, groupId, loaded, shown]);
  useEffect(() => { const last = shown[shown.length - 1]; if (last && !isSendingMessage(last)) callbacks.current.onLastMessage(last); }, [shown]);
  useLayoutEffect(() => { if (!shown.length || !nearBottomRef.current) return; const box = containerRef.current; if (box) { box.scrollTo({ top: box.scrollHeight, behavior: firstScrollRef.current ? 'smooth' : 'auto' }); firstScrollRef.current = true; } }, [shown, queued.length]);

  /** My message is read (blue ticks) when everyone else with read receipts on has read it. */
  const withTicks = (m: GroupMessage): GroupMessage => {
    if (m.senderId !== myId || !group?.receipts || isSendingMessage(m)) return m;
    const others = Object.keys(group.readState).filter(id => id !== myId && Number(group.joinedAt[id] || 0) <= m.createdAt);
    const read = others.length > 0 && others.every(id => group.readState[id] >= m.createdAt);
    return read ? { ...m, readAt: m.createdAt } : m;
  };

  const searchMatches = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!searchOpen || !q) return [] as string[];
    return shown.filter(m => !m.system && !m.deletedForEveryone && !/^(\[|data:)/.test(m.text || '') && (m.text || '').toLowerCase().includes(q)).map(m => m._id);
  }, [searchOpen, searchText, shown]);
  // Echat Chat: starred messages in this group (private to me), and going to one of them.
  const { ids: starredIds, toggle: toggleStar } = useStarredIds(chatApp ? { kind: 'group', id: groupId } : null);
  const pendingScrollRef = useRef<string | null>(null);
  const goToMessage = (id: string) => {
    if (document.getElementById(`msg-${id}`)) { scrollToMessage(id); return; }
    if (!olderOnServer) { setNotice('The original message is no longer available'); return; }
    pendingScrollRef.current = id;
    void api.getGroupMessages(groupId).then(data => {
      fullLoadedRef.current = true; setOlderOnServer(false);
      setMessages(previous => dedupeMessages([...data.messages, ...previous.filter(m => isSendingMessage(m))]) as GroupMessage[]);
    }).catch(() => { pendingScrollRef.current = null; setNotice('Could not load the message. Please try again.'); });
  };
  useEffect(() => {
    const id = pendingScrollRef.current;
    if (!id) return;
    const frame = window.requestAnimationFrame(() => { if (document.getElementById(`msg-${id}`)) { pendingScrollRef.current = null; scrollToMessage(id); } });
    return () => window.cancelAnimationFrame(frame);
  });
  const jumpDone = useRef(0);
  useEffect(() => {
    if (!jumpTo || !loaded || jumpDone.current === jumpTo.seq) return;
    jumpDone.current = jumpTo.seq;
    window.setTimeout(() => goToMessage(jumpTo.id), 60);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpTo, loaded]);
  const scrollToMessage = (id: string) => {
    const el = document.getElementById(`msg-${id}`);
    if (!el) { setNotice('The original message is no longer available'); return; }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightId(id);
    window.setTimeout(() => setHighlightId(current => (current === id ? null : current)), 1600);
  };
  useEffect(() => { setSearchIndex(searchMatches.length ? searchMatches.length - 1 : 0); }, [searchMatches.length, searchText]);
  useEffect(() => { const id = searchMatches[searchIndex]; if (id) window.setTimeout(() => scrollToMessage(id), 30); }, [searchIndex, searchMatches]);

  const mediaItems = useMemo(() => shown.flatMap(getMessageAttachments).filter((item): item is ChatMediaItem => item.kind === 'image' || item.kind === 'video'), [shown]);
  const openMedia = (id: string) => { const index = mediaItems.findIndex(item => item.id === id); if (index >= 0) setViewerIndex(index); };
  const download = async (item: ChatAttachmentItem) => { try { await downloadChatAttachment(item); setNotice(savedMessage()); } catch (err) { setNotice(friendlyError(err, 'Could not download this file.')); } };
  const share = async (item: ChatAttachmentItem) => { try { if (await shareChatAttachment(item) === 'shared') setNotice('Shared'); } catch (err) { if (!(err instanceof DOMException && err.name === 'AbortError')) setNotice(friendlyError(err, 'Could not share this media.')); } };

  const quoteOf = (m: GroupMessage) => ({ id: m._id, senderId: m.senderId, senderName: m.senderId === myId ? (me?.name || '') : m.senderName, preview: messagePreview(m) });
  const queueForLater = (clientId: string, text: string, reply: GroupMessage | null, card?: QueuedCard, cardPhoto?: Blob) => {
    if (!myId) return;
    // A shared Echat contact is only an id in the card: the waiting bubble shows the person's name.
    const contactName = card && 'contact' in card && card.contact.kind === 'echat' ? people.find(person => person.id === (card.contact as { userId: string }).userId)?.name : undefined;
    void enqueueMessage({ id: clientId, uid: myId, partnerId: groupId, partnerName: group?.name || 'Group', text, ...(card ? { card, ...(contactName ? { preview: `Contact: ${contactName}` } : {}), ...(cardPhoto ? { cardPhoto } : {}) } : {}), ...(reply ? { replyToId: reply._id, replyTo: quoteOf(reply) } : {}) });
    nearBottomRef.current = true;
  };
  const sendRefused = (err: unknown, text: string, reply: GroupMessage | null) => {
    setDraft(current => current.trim() ? current : text); setReplyTo(current => current || reply);
    setSendError(friendlyError(err, 'Could not send this message.'));
    if ((err as { code?: string }).code === 'admins-only') void load();
  };
  const saveEdit = async () => {
    const target = editing; const text = draft.trim();
    if (!target || !text || sending) return;
    if (text === target.text) { setEditing(null); setDraft(''); return; }
    setSending(true); setSendError('');
    try { const updated = await api.editGroupMessage(groupId, target._id, text); setMessages(p => p.map(m => (m._id === updated._id ? updated : m))); setEditing(null); setDraft(''); }
    catch (err) { setSendError(friendlyError(err, 'Could not edit this message.')); }
    finally { setSending(false); }
  };
  const sendingRef = useRef(false);
  const send = async () => {
    if (editing) { await saveEdit(); return; }
    const text = draft.trim();
    if (!text || sendingRef.current || !me) return;
    const reply = replyTo; const clientId = newClientId();
    setDraft(''); setReplyTo(null); setSendError('');
    if (!navigator.onLine) { queueForLater(clientId, text, reply); return; }
    sendingRef.current = true; setSending(true);
    const tempId = `temp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const temp = { _id: tempId, groupId, senderId: myId, receiverId: groupId, senderName: me.name, text, createdAt: Date.now(), readAt: null, ...(reply ? { replyTo: quoteOf(reply) } : {}) } as GroupMessage;
    nearBottomRef.current = true; setMessages(p => [...p, temp]);
    try { const sent = await api.sendGroupMessage(groupId, text, undefined, reply?._id, clientId); setMessages(p => dedupeMessages([...p.filter(m => m._id !== tempId), sent]) as GroupMessage[]); }
    catch (err) {
      setMessages(p => p.filter(m => m._id !== tempId));
      noteIssue({ feature: 'chat-group', op: 'send', category: categoryOf(err), status: (err as { status?: number })?.status, opId: clientId, attempts: 1, outcome: isConnectionProblem(err) ? 'queued' : 'refused' });
      if (isConnectionProblem(err)) queueForLater(clientId, text, reply); else sendRefused(err, text, reply);
    }
    finally { sendingRef.current = false; setSending(false); }
  };
  // Voice notes and camera photos (WhatsApp style): straight into the message queue. Shown at once with a
  // clock, kept on this phone until the server has it, sent in the background (a long note is uploaded
  // first) and never twice (one clientId). A refusal (admins only…) shows on the queued bubble with the reason.
  const sendMedia = async (text: string): Promise<boolean> => {
    queueForLater(newClientId(), text, replyTo); setReplyTo(null); setSendError('');
    return true;
  };
  /** Documents (and photos in older screens): the upload queue shows progress, Retry and Cancel above the box. */
  const sendAttachments = async (files: File[], caption: string): Promise<number> => {
    if (!files.length) return 0;
    const problem = files.map(fileProblem).find(Boolean);
    if (problem) { setSendError(problem); return 0; }
    setSendError('');
    const reply = replyTo;
    queueMedia({ kind: 'group', id: groupId }, files.map(file => ({ id: newClientId(), file, kind: kindOfFile(file) })), { text: caption, replyToId: reply?._id });
    if (reply) setReplyTo(null);
    nearBottomRef.current = true;
    return files.length;
  };
  /** Photos / videos from the media screen. Offline: photos wait in the offline queue instead. */
  const sendMediaItems = (items: OutgoingMedia[]) => {
    if (!items.length) return;
    if (!navigator.onLine && items.every(item => item.kind === 'image') && items.length <= 5) {
      void (async () => { for (const item of items) { const data = await photoAsInlineData(item.file).catch(() => ''); if (data) await sendMedia(`[IMAGE]${data}`); } setNotice('You are offline. The photos will send when you are back online.'); })();
      return;
    }
    const reply = replyTo;
    queueMedia({ kind: 'group', id: groupId }, items, { replyToId: reply?._id });
    if (reply) setReplyTo(null);
    nearBottomRef.current = true;
  };
  useEffect(() => onMediaSent((chat, message) => {
    if (chat.kind === 'group' && chat.id === groupId) setMessages(p => dedupeMessages([...p, message as GroupMessage]) as GroupMessage[]);
  }), [groupId]);
  const reactTo = async (m: GroupMessage, emoji: string | null) => {
    const before = m.reactions;
    const next = { ...(m.reactions || {}) };
    if (emoji) next[myId] = emoji; else delete next[myId];
    setMessages(p => p.map(x => (x._id === m._id ? { ...x, reactions: Object.keys(next).length ? next : undefined } : x)));
    try { const updated = await api.reactGroupMessage(groupId, m._id, emoji); setMessages(p => p.map(x => (x._id === updated._id ? updated : x))); }
    catch (err) { setMessages(p => p.map(x => (x._id === m._id ? { ...x, reactions: before } : x))); setSendError(friendlyError(err, 'Could not react. Please try again.')); }
  };
  const forwardTo = async (m: GroupMessage, person: User) => {
    // A poll goes as a brand-new poll (no votes); a place keeps its spot. Live locations are never forwarded.
    if (m.contact) {
      const contact = contactAsDraft(m.contact);
      if (!contact) throw new Error('This contact can\'t be forwarded.');
      await sendChatCard({ kind: 'dm', id: person.id }, { contact }, { forwarded: true, forwardOf: m._id });
      return;
    }
    if (m.poll || m.location) {
      const card = m.poll ? { poll: pollAsDraft(m.poll) } : { location: { lat: m.location!.lat!, lng: m.location!.lng!, source: m.location!.source === 'live' ? 'pin' : m.location!.source, ...(m.location!.name ? { name: m.location!.name } : {}), ...(m.location!.address ? { address: m.location!.address } : {}) } as LocationDraft };
      await sendChatCard({ kind: 'dm', id: person.id }, card, { forwarded: true, forwardOf: m._id });
      return;
    }
    const full = m.text === '[VOICE]' || m.text === '[IMAGE]' ? (await readInlineMedia(m._id)) || m.text : m.text;
    if (full === '[VOICE]' || full === '[IMAGE]') throw new Error('This voice note or photo is not on this phone.');
    await api.sendDm(person.id, full || '', m.attachments, myId, undefined, newClientId(), true, m._id);
  };
  const confirmDelete = async (scope: 'everyone' | 'me') => {
    const target = deleteFor; if (!target) return;
    setDeleteBusy(true); setDeleteError('');
    try {
      await api.deleteGroupMessage(groupId, target._id, scope);
      if (scope === 'me') setMessages(p => p.filter(m => m._id !== target._id));
      else setMessages(p => p.map(m => (m._id === target._id ? { ...m, text: '', attachments: undefined, replyTo: undefined, reactions: undefined, deletedForEveryone: true, deletedByAdmin: target.senderId !== myId } : m)));
      if (replyTo?._id === target._id) setReplyTo(null);
      if (editing?._id === target._id) { setEditing(null); setDraft(''); }
      setDeleteFor(null);
    } catch (err) { setDeleteError(friendlyError(err, 'Could not delete this message.')); }
    finally { setDeleteBusy(false); }
  };
  const clearChat = async () => {
    setBusy(true);
    try { await api.clearGroupChat(groupId); setMessages([]); if (myId) saveCachedMessages(myId, groupId, []); setClearOpen(false); setNotice('Chat cleared'); }
    catch (err) { setNotice(friendlyError(err, 'Could not clear this chat.')); }
    finally { setBusy(false); }
  };
  const exitGroup = async () => {
    setBusy(true);
    try { await api.leaveChatGroup(groupId); setExitOpen(false); onGone(`You left "${group?.name || 'the group'}"`); }
    catch (err) { setNotice(friendlyError(err, 'Could not exit the group. Please try again.')); }
    finally { setBusy(false); }
  };
  const setFlag = async (kind: 'pin' | 'archive' | 'favorite', on: boolean) => {
    setMenuOpen(false);
    try { await saveChatSettings(myId, { [kind]: { partnerId: groupId, on } }); if (kind === 'archive' && on) onBack(); }
    catch (err) { setNotice(friendlyError(err, 'Could not save. Please try again.')); }
  };

  // Echat Chat: Location and Poll in this group.
  const [cardSheet, setCardSheet] = useState<'location' | 'poll' | 'contact' | 'event' | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const sendCard = async (card: { location: LocationDraft } | { poll: PollDraft } | { contact: ContactDraft } | { event: EventDraft }, extra: { photo?: File } = {}) => {
    const reply = replyTo;
    // A live location streams the position now: it needs a connection. Every other card waits in the
    // message queue when offline (or when the connection drops on the way) and is sent once when back.
    const live = 'location' in card && card.location.source === 'live';
    const clientId = newClientId();
    const queue = () => { queueForLater(clientId, '', reply, card, extra.photo); if (reply) setReplyTo(null); };
    // An event whose photo could not upload yet (no connection): it waits with its photo, both go together.
    if (extra.photo) { queue(); return; }
    if (!navigator.onLine) { if (live) throw new Error('Live location needs a connection. Share your current location instead: it sends when you are back online.'); queue(); return; }
    let sent: GroupMessage;
    try { sent = await sendChatCard<GroupMessage>({ kind: 'group', id: groupId }, card, { replyToId: reply?._id, clientId }); }
    catch (err) { if (!live && isConnectionProblem(err)) { noteIssue({ feature: 'chat-card', op: 'send-group', category: categoryOf(err), status: (err as { status?: number })?.status, opId: clientId, attempts: 1, outcome: 'queued' }); queue(); return; } throw err; }
    nearBottomRef.current = true;
    setMessages(p => dedupeMessages([...p, sent]) as GroupMessage[]);
    if (reply) setReplyTo(null);
  };
  const cardsEnv = useMemo<ChatCardsEnv>(() => ({
    chatApp, myId, myName: me?.name, myAvatar: me?.avatar, isChatAdmin: Boolean(group?.admins.includes(myId)),
    nameOf: id => group?.members.find(member => member.id === id)?.name || 'Former member'
  }), [chatApp, myId, me?.name, me?.avatar, group]);
  useEffect(() => {
    const onStopped = (event: Event) => {
      const data = (event as CustomEvent<{ chatId?: string; senderName?: string }>).detail;
      if (data?.chatId === groupId) setNotice(`${data.senderName || 'Someone'} stopped sharing live location`);
    };
    window.addEventListener('echat:live-location-stopped', onStopped);
    return () => window.removeEventListener('echat:live-location-stopped', onStopped);
  }, [groupId]);
  const canReact = (m: GroupMessage) => !isSendingMessage(m) && !m.deletedForEveryone && !m.system;
  const canForward = (m: GroupMessage) => canReact(m) && (m.location ? !m.location.live && typeof m.location.lat === 'number' : m.contact ? Boolean(contactAsDraft(m.contact)) : Boolean(m.text || m.attachments?.length || m.poll));
  const canEditMessage = (m: GroupMessage) => m.senderId === myId && isPlainText(m) && Date.now() - m.createdAt <= EDIT_WINDOW_MS;
  const startReply = (m: GroupMessage) => { if (m.deletedForEveryone || m.system) return; setEditing(null); setReplyTo(m); setActionFor(null); setFocusSignal(n => n + 1); };
  const memberLine = group ? listNames(group.members.slice(0, 6).map(member => (member.id === myId ? 'You' : firstName(member.name)))) + (group.members.length > 6 ? '…' : '') : '';
  const chatFont = chatSettings.fontSize || 'medium';


  return <ChatCardsContext.Provider value={cardsEnv}>
    <div className="ec-conv-header sticky top-0 z-20 flex min-h-[64px] shrink-0 items-center gap-1 border-b border-slate-200 bg-white px-1.5 sm:gap-3 sm:px-5" data-testid="group-chat-header">
      <button type="button" onClick={onBack} className="flex h-10 w-9 shrink-0 items-center justify-center rounded-full text-[#1A1A1A] hover:bg-[#F0F2F5] md:hidden" aria-label="Back"><ArrowLeft size={20} /></button>
      <button type="button" onClick={() => setInfoOpen(true)} className="flex min-w-0 flex-1 items-center gap-2 text-left sm:gap-3" aria-label="Group info">
        <GroupAvatar photo={group?.photo} name={group?.name || 'Group'} size={40} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1"><span className="truncate text-base font-semibold text-[#1A1A1A]">{group?.name || 'Group'}</span>{muted && <BellOff size={14} className="shrink-0 text-[#667781]" aria-label="Muted" />}</span>
          <span className="block truncate text-[11px] text-slate-500">{!navigator.onLine ? 'Offline. Reconnect to load messages' : memberLine}</span>
        </span>
      </button>
      {/* Echat Conference (Echat Chat): one call button (Voice / Video), or Join when a call is on. */}
      {chatApp && (conference && !callEntry && !conference.inCall.includes(myId)
        ? <button type="button" onClick={() => enterCall('join')} data-testid="conference-join" aria-label={`Join the ${conference.kind === 'video' ? 'video' : 'voice'} call`} className="flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-[#0B5C3F] px-3.5 text-[14px] font-semibold text-white active:bg-[#094A33] disabled:opacity-60">{conference.kind === 'video' ? <Video size={16} /> : <Phone size={16} />}Join</button>
        : <div className="relative">
          <button type="button" onClick={() => setCallMenu(open => !open)} aria-label="Group call" aria-expanded={callMenu} data-testid="group-call" className="ec-call-btn flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#0B5C3F] hover:bg-[#F0F2F5] disabled:opacity-60"><Phone size={20} /></button>
          {callMenu && <>
            <button type="button" aria-label="Close menu" onClick={() => setCallMenu(false)} className="fixed inset-0 z-30 cursor-default" />
            <div role="menu" data-testid="group-call-menu" className="absolute right-0 top-11 z-40 w-56 rounded-lg border border-slate-200 bg-white p-1.5 shadow-md">
              <p className="px-3 pb-1 pt-1.5 text-[12.5px] font-semibold text-[#667781]">Call everyone in {group?.name || 'the group'}</p>
              <button type="button" role="menuitem" data-testid="group-call-voice" onClick={() => enterCall('start', 'audio')} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><Phone size={18} className="text-[#0B5C3F]" />Voice call</button>
              <button type="button" role="menuitem" data-testid="group-call-video" onClick={() => enterCall('start', 'video')} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><Video size={18} className="text-[#0B5C3F]" />Video call</button>
            </div>
          </>}
        </div>)}
      <div className="relative">
        <button type="button" onClick={() => setMenuOpen(open => !open)} aria-label="Group options" aria-expanded={menuOpen} className="flex h-10 w-10 items-center justify-center rounded-full text-[#54656F] hover:bg-[#F0F2F5]"><MoreVertical size={20} /></button>
        {menuOpen && <>
          <button type="button" aria-label="Close menu" onClick={() => setMenuOpen(false)} className="fixed inset-0 z-30 cursor-default" />
          <div role="menu" data-testid="group-menu" className="absolute right-0 top-11 z-40 w-60 rounded-lg border border-slate-200 bg-white p-1.5 shadow-md">
            {/* Echat Live Connect (Echat Chat): broadcast live to the group (and friends you pick). */}
            {chatApp && group && <button type="button" role="menuitem" data-testid="group-menu-golive" onClick={() => { setMenuOpen(false); const friendIds = me?.friends || []; const mine = new Set(friendIds); openGoLive({ source: { kind: 'group', id: group.id }, chatName: group.name, chatPeople: group.members.filter(member => member.id !== myId).map(member => ({ id: member.id, name: member.name, avatar: member.avatar })), friends: people.filter(person => mine.has(person.id)).map(person => ({ id: person.id, name: person.name, avatar: person.avatar })), friendIds }); }} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><span className="text-[#E41E3F]"><Radio size={18} /></span>Go live</button>}
            {([
              ['info', <Users key="i" size={18} />, 'Group info', () => { setMenuOpen(false); setInfoOpen(true); }],
              ['media', <FolderOpen key="i" size={18} />, 'Media, links and docs', () => { setMenuOpen(false); setLibraryOpen(true); }],
              ['search', <Search key="i" size={18} />, 'Search', () => { setMenuOpen(false); setSearchOpen(true); setSearchText(''); }],
              ['mute', muted ? <Bell key="i" size={18} /> : <BellOff key="i" size={18} />, muted ? 'Unmute notifications' : 'Mute notifications', () => { setMenuOpen(false); setSheetOpen('mute'); }],
              ['wallpaper', <ImageIcon key="i" size={18} />, 'Chat wallpaper', () => { setMenuOpen(false); setSheetOpen('wallpaper'); }],
              ['pin', pinned ? <PinOff key="i" size={18} /> : <Pin key="i" size={18} />, pinned ? 'Unpin chat' : 'Pin chat', () => void setFlag('pin', !pinned)],
              ['archive', archived ? <ArchiveRestore key="i" size={18} /> : <Archive key="i" size={18} />, archived ? 'Unarchive chat' : 'Archive chat', () => void setFlag('archive', !archived)],
              // Echat Chat only: the Favorites filter on the chat list.
              ...(chatApp ? [['favorite', <Heart key="i" size={18} fill={favorite ? 'currentColor' : 'none'} />, favorite ? 'Remove from Favorites' : 'Add to Favorites', () => void setFlag('favorite', !favorite)] as const] : [])
            ] as const).map(([key, icon, label, act]) => <button key={key} type="button" role="menuitem" data-testid={`group-menu-${key}`} onClick={act} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><span className="text-[#54656F]">{icon}</span>{label}</button>)}
            {chatApp && <button type="button" role="menuitem" data-testid="group-menu-export" onClick={() => { setMenuOpen(false); setExportOpen(true); }} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><span className="text-[#54656F]"><FileDown size={18} /></span>Export chat</button>}
            <div className="my-1 border-t border-slate-100" />
            <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setClearOpen(true); }} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-red-600 hover:bg-red-50"><Trash2 size={18} />Clear chat</button>
            <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setExitOpen(true); }} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-red-600 hover:bg-red-50"><LogOut size={18} />Exit group</button>
          </div>
        </>}
      </div>
    </div>
    {chatApp && <LiveChatBar chat={{ kind: 'group', id: groupId }} myId={myId} chatName={group?.name || 'Group'} />}
    {!chatApp && <ChatActivityIndicator activity={activity} isGroup className="shrink-0 border-b border-slate-100 bg-white" />}
    {searchOpen && <div data-testid="chat-search" className="flex shrink-0 items-center gap-1 border-b border-slate-200 bg-white px-2 py-1.5">
      <button type="button" onClick={() => { setSearchOpen(false); setSearchText(''); }} aria-label="Close search" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-[#F0F2F5]"><ArrowLeft size={19} /></button>
      <input autoFocus type="search" value={searchText} onChange={e => setSearchText(e.target.value)} placeholder="Search in this group" aria-label="Search in this group" className="h-9 min-w-0 flex-1 rounded-full bg-[#F0F2F5] px-3 text-[15px] outline-none focus:ring-2 focus:ring-[#0B5C3F]/30" />
      <span className="shrink-0 px-1 text-xs text-[#667781]" aria-live="polite">{searchText.trim() ? (searchMatches.length ? `${searchIndex + 1} of ${searchMatches.length}` : 'No results') : ''}</span>
      <button type="button" disabled={searchMatches.length < 2} onClick={() => setSearchIndex(i => (i - 1 + searchMatches.length) % searchMatches.length)} aria-label="Older match" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-[#F0F2F5] disabled:opacity-40"><ChevronUp size={19} /></button>
      <button type="button" disabled={searchMatches.length < 2} onClick={() => setSearchIndex(i => (i + 1) % searchMatches.length)} aria-label="Newer match" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-[#F0F2F5] disabled:opacity-40"><ChevronDown size={19} /></button>
    </div>}
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <ChatWallpaperLayer wallpaper={wallpaperFor(chatSettings, groupId)} />
      <div ref={containerRef} data-testid="chat-messages" onScroll={e => { const c = e.currentTarget; nearBottomRef.current = c.scrollHeight - c.clientHeight - c.scrollTop <= 120; }} className={`ec-chat-font-${chatFont} relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain px-3 pb-3 pt-3 sm:px-[6%]`}>
        {olderOnServer && shown.length > 0 && <button type="button" onClick={() => void loadOlder()} disabled={loadingOlder} data-testid="load-older" className="mx-auto mb-2 rounded-full bg-white px-4 py-1.5 text-[13px] font-semibold text-[#0B5C3F] shadow-sm hover:bg-[#F0F2F5] disabled:opacity-60">{loadingOlder ? 'Loading…' : 'Load earlier messages'}</button>}
        {!loaded && shown.length === 0 && <p className="m-auto text-sm text-slate-500">Loading messages…</p>}
        {loaded && loadError && shown.length === 0 && <p className="m-auto max-w-xs text-center text-sm text-slate-500">{loadError} <button type="button" onClick={() => void load()} className="font-bold underline">Retry</button></p>}
        {shown.map((raw, index) => {
          const m = withTicks(raw);
          const previous = shown[index - 1];
          const newDay = !previous || startOfDay(previous.createdAt) !== startOfDay(m.createdAt);
          if (m.system) return <React.Fragment key={m._id}>{newDay && <DayPill time={m.createdAt} />}<div className="my-1.5 flex justify-center" data-testid="group-notice"><span className="max-w-[85%] rounded-lg bg-[#FFF3C4] px-3 py-1 text-center text-[12.5px] text-[#54656F]">{groupNoticeText(m, myId)}</span></div></React.Fragment>;
          const mine = m.senderId === myId;
          const tail = newDay || previous.senderId !== m.senderId || Boolean(previous.system);
          return <React.Fragment key={m._id}>
            {newDay && <DayPill time={m.createdAt} />}
            <div className={`flex flex-col ${tail && !newDay ? 'mt-2' : 'mt-0.5'}`}>
              {!mine && tail && <button type="button" onClick={() => onViewProfile(m.senderId)} className="mb-0.5 ml-1 self-start truncate text-[12.5px] font-semibold text-[#0B5C3F]" data-testid="group-sender">{m.senderName}</button>}
              {m.forwarded && !m.deletedForEveryone && <ForwardedLabel isMine={mine} />}
              <SwipeableMessage id={m._id} isMine={mine} highlighted={highlightId === m._id} onReply={() => startReply(m)} onLongPress={() => setActionFor(m)}>
                <MessageBubble message={m.deletedByAdmin ? { ...m, deletedForEveryone: true } : m} isMine={mine} tail={tail} onOpenMedia={openMedia} onDownload={item => void download(item)} onShare={item => void share(item)} onQuoteClick={scrollToMessage} partnerName={m.senderName} myId={myId} starred={starredIds.has(m._id)} />
              </SwipeableMessage>
              {!m.deletedForEveryone && <ReactionChips reactions={m.reactions} myId={myId} isMine={mine} onToggle={emoji => void reactTo(m, m.reactions?.[myId] === emoji ? null : emoji)} />}
            </div>
          </React.Fragment>;
        })}
        {queued.map(item => <QueuedBubble key={item.id} item={item} />)}
      </div>
    </div>
    {notice && <div role="status" className="shrink-0 border-t border-[#DADDE1] bg-[#E7F1EC] px-4 py-2 text-sm text-[#0B5C3F]">{notice}</div>}
    {sendError && <div role="alert" className="shrink-0 border-t border-rose-100 bg-rose-50 px-4 py-2 text-sm text-rose-700">{sendError}</div>}
    {chatApp && <ChatActivityIndicator activity={activity} isGroup className="ec-typing z-10 shrink-0 px-3" />}
    {group && !canSend ? <div data-testid="admins-only-bar" className="z-10 shrink-0 border-t border-slate-200 bg-white px-4 py-3 text-center text-sm text-[#54656F]">Only admins can send messages.</div>
      : <div className="z-10 shrink-0"><div className="md:hidden"><OfflineQueueBanner uid={myId} compact /></div><UploadTray chat={{ kind: 'group', id: groupId }} />
        <MessageComposer chatApp={chatApp} enterIsSend={chatSettings.enterIsSend !== false} key={groupId} focusSignal={focusSignal} editing={Boolean(editing)}
          topBar={editing ? <div className="mb-2 flex items-center gap-2 rounded-xl bg-[#E7F1EC] px-3 py-2 ring-1 ring-[#0B5C3F]/25"><Pencil size={16} className="shrink-0 text-[#0B5C3F]" /><span className="min-w-0 flex-1"><span className="block text-xs font-bold text-[#0B5C3F]">Editing message</span><span className="block truncate text-xs text-slate-600">{editing.text}</span></span><button type="button" onClick={() => { setEditing(null); setDraft(''); }} aria-label="Cancel editing" className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-slate-500 hover:bg-[#E4E6EB]"><X size={16} /></button></div>
            : replyTo ? <ReplyQuote name={replyTo.senderId === myId ? 'You' : replyTo.senderName} preview={`Replying to ${replyTo.senderId === myId ? 'yourself' : firstName(replyTo.senderName)}: ${messagePreview(replyTo)}`} onClose={() => setReplyTo(null)} /> : null}
          value={draft} onChange={setDraft} onSend={() => { myActivity.sent(); return send(); }} onSendMedia={text => { myActivity.sent(); return sendMedia(text); }} onSendAttachments={(files, caption) => { myActivity.sent(); return sendAttachments(files, caption); }}
          sending={sending} uploadStatus={uploadStatus} onTyping={myActivity.typed} onRecording={myActivity.recording}
          cardActions={chatApp ? { onLocation: () => setCardSheet('location'), onPoll: () => setCardSheet('poll'), onContact: () => { onNeedPeople(); setCardSheet('contact'); }, onEvent: () => setCardSheet('event') } : undefined}
          onSendMediaItems={sendMediaItems} mediaRecipient={group?.name}
          quickReplies={chatApp && myId ? { uid: myId, recipientName: null } : undefined} /></div>}
    {cardSheet === 'location' && <Suspense fallback={null}><LocationSheet onSend={draft => sendCard({ location: draft })} onClose={() => setCardSheet(null)} /></Suspense>}
    {cardSheet === 'poll' && <Suspense fallback={null}><PollSheet onSend={draft => sendCard({ poll: draft })} onClose={() => setCardSheet(null)} /></Suspense>}
    {cardSheet === 'event' && <Suspense fallback={null}><EventSheet onSubmit={(draft, extra) => sendCard({ event: draft }, extra)} onClose={() => setCardSheet(null)} /></Suspense>}
    {libraryOpen && <Suspense fallback={null}><ChatMediaLibrary chat={{ kind: 'group', id: groupId }} title={group?.name || 'Group'} refreshKey={messages[messages.length - 1]?._id} onClose={() => setLibraryOpen(false)} /></Suspense>}
    {cardSheet === 'contact' && <Suspense fallback={null}><ContactSheet people={people} loading={loadingPeople} myId={myId} onSend={async drafts => { for (const contact of drafts) await sendCard({ contact }); }} onClose={() => setCardSheet(null)} /></Suspense>}
    {actionFor && <MessageActionSheet
      onStar={chatApp && !isSendingMessage(actionFor) && !actionFor.deletedForEveryone ? () => { const target = actionFor; setActionFor(null); void toggleStar(target._id).catch(err => setNotice(friendlyError(err, 'Could not save. Please try again.'))); } : undefined} starred={starredIds.has(actionFor._id)}
      preview={messagePreview(actionFor)} canEdit={canEditMessage(actionFor)} canCopy={isPlainText(actionFor)}
      onReact={canReact(actionFor) ? emoji => { const target = actionFor; setActionFor(null); void reactTo(target, emoji); } : undefined} myReaction={actionFor.reactions?.[myId]}
      onForward={canForward(actionFor) ? () => { onNeedPeople(); setForwardFor(actionFor); setActionFor(null); } : undefined}
      onReport={actionFor.senderId !== myId && !isSendingMessage(actionFor) ? () => { setReportFor(actionFor); setActionFor(null); } : undefined}
      onInfo={actionFor.senderId === myId && !isSendingMessage(actionFor) ? () => { setInfoFor(actionFor); setActionFor(null); } : undefined}
      onTranslate={translateAction ? () => { translateAction.run(); setActionFor(null); } : undefined} translateLabel={translateAction?.label}
      onReply={() => startReply(actionFor)} onCopy={() => { const text = actionFor.text; setActionFor(null); void navigator.clipboard?.writeText(text).then(() => setNotice('Copied')).catch(() => setNotice('Could not copy')); }}
      onEdit={() => { const target = actionFor; setReplyTo(null); setEditing(target); setDraft(target.text); setActionFor(null); setFocusSignal(n => n + 1); }}
      onDelete={() => { const target = actionFor; setActionFor(null); setDeleteError(''); setDeleteFor(target); }} onClose={() => setActionFor(null)} />}
    {forwardFor && <ForwardSheet preview={messagePreview(forwardFor)} people={people as User[]} self={chatApp && me ? me : undefined} onSend={person => forwardTo(forwardFor, person)} onClose={() => setForwardFor(null)} />}
    {reportFor && <ReportMessageSheet name={reportFor.senderName} onSend={reason => api.reportGroupMessage(groupId, reportFor._id, reason)} onClose={() => setReportFor(null)} />}
    {infoFor && group && <ReadInfoSheet message={infoFor} group={group} myId={myId} onClose={() => setInfoFor(null)} />}
    {deleteFor && <DeleteMessageModal canDeleteForEveryone={!deleteFor.deletedForEveryone && (deleteFor.senderId === myId || amAdmin)} busy={deleteBusy} error={deleteError} onEveryone={() => void confirmDelete('everyone')} onMe={() => void confirmDelete('me')} onCancel={() => setDeleteFor(null)} />}
    {exportOpen && me && group && <ExportChatSheet me={{ id: me.id, name: me.name }} target={{ kind: 'group', id: group.id, name: group.name }} onClose={() => setExportOpen(false)} />}
    {clearOpen && <ConfirmDialog title="Clear this chat?" message="All messages in this group are cleared for you. Others keep theirs." confirmLabel="Clear chat" busy={busy} onConfirm={() => void clearChat()} onCancel={() => setClearOpen(false)} />}
    {exitOpen && <ConfirmDialog title={`Exit "${group?.name || 'this group'}"?`} message="You will stop getting messages from this group. An admin can add you again." confirmLabel="Exit group" busy={busy} onConfirm={() => void exitGroup()} onCancel={() => setExitOpen(false)} />}
    {sheetOpen === 'mute' && <MuteSheet uid={myId} partnerId={groupId} partnerName={group?.name || 'this group'} onClose={() => setSheetOpen(null)} />}
    {sheetOpen === 'wallpaper' && <WallpaperSheet uid={myId} partnerId={groupId} partnerName={group?.name || 'this group'} onClose={() => setSheetOpen(null)} />}
    {viewerIndex !== null && <ChatMediaViewer items={mediaItems} index={viewerIndex} onIndexChange={setViewerIndex} onClose={() => setViewerIndex(null)} />}
    {/* Group info opens over the chat: Back returns to the same place with the unsent words kept. */}
    {infoOpen && group && <GroupInfoPanel group={group} myId={myId} people={people} loadingPeople={loadingPeople} onNeedPeople={onNeedPeople}
      onChanged={next => { setGroup(next); onGroupChanged(next); }} onClose={() => setInfoOpen(false)} onClear={() => void clearChat()} onExit={() => onGone(`You left "${group.name}"`)}
      onMessage={person => onMessagePerson(person)} onProfile={onViewProfile} onNotice={setNotice}
      chatApp={chatApp} refreshKey={messages[messages.length - 1]?._id}
      onSearch={() => { setInfoOpen(false); setSearchOpen(true); setSearchText(''); }}
      onOpenLibrary={() => setLibraryOpen(true)}
      onOpenMessage={id => { setInfoOpen(false); window.setTimeout(() => goToMessage(id), 60); }}
      onCallMember={(person, type) => { setInfoOpen(false); void startCall(person.id, person.name, person.avatar || '', type); }} />}
    {callNote && <p role="status" data-testid="conference-note" className="fixed left-1/2 top-[max(1rem,env(safe-area-inset-top))] z-[320] -translate-x-1/2 rounded-md bg-[#1A1A1A] px-4 py-2.5 text-sm font-medium text-white">{callNote}</p>}
  </ChatCardsContext.Provider>;
};

export default GroupChatView;
