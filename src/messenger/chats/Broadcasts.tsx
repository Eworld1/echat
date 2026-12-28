/**
 * Echat Chat > Chats ⋮ > Broadcast lists: my lists, a new list (choose people, then a name), and a list's
 * own screen to send one message (text and / or one photo or video) that each person gets privately in our
 * normal 1-to-1 chat. Shows "Sent to 2 of 3 · Read by 1" per message, edit people, rename, delete.
 */
import { withRetry } from '../../services/retry';
import React, { useEffect, useRef, useState } from 'react';
import { Check, CheckCheck, Image as ImageIcon, Loader2, Megaphone, MoreVertical, Pencil, Plus, SendHorizontal, Trash2, Users, X } from 'lucide-react';
import { useBackButton } from '../../hooks/useBackButton';
import { UserAvatar } from '../../components/UserAvatar';
import { echatConfirm } from '../../components/EchatDialog';
import { friendlyError } from '../../services/friendlyError';
import { api } from '../../services/api';
import { uploadPhoto } from '../../services/photoUpload';
import {
  createBroadcast, deleteBroadcast, editBroadcast, loadBroadcastHistory, loadBroadcasts, newBroadcastClientId, sendBroadcast,
  type BroadcastHistoryItem, type BroadcastList, type BroadcastPerson
} from '../../services/broadcasts';
import { ContactPicker, Screen } from '../updates/StatusPrivacy';

const when = (time: number) => new Date(time).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const peopleLine = (list: BroadcastList) => list.recipients.map(person => person.name.split(' ')[0]).join(', ');

/** Give the new list a name (or rename it). */
const NameScreen: React.FC<{ title: string; initial: string; saveLabel: string; onSave: (name: string) => Promise<void>; onClose: () => void }> = ({ title, initial, saveLabel, onSave, onClose }) => {
  useBackButton(true, onClose);
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    if (busy) return;
    if (!name.trim()) { setError('Give the list a name.'); return; }
    setBusy(true); setError('');
    try { await onSave(name.trim()); }
    catch (err) { setError(friendlyError(err, 'Could not save. Please try again.')); setBusy(false); }
  };
  return (
    <Screen title={title} onBack={onClose} testId="broadcast-name">
      <form className="px-4 py-5" onSubmit={event => { event.preventDefault(); void save(); }}>
        <label className="block text-[13px] font-bold text-[#0B5C3F]" htmlFor="broadcast-name-input">List name</label>
        <input id="broadcast-name-input" value={name} onChange={event => setName(event.target.value.slice(0, 60))} autoFocus maxLength={60} placeholder="For example: Family, Customers" data-testid="broadcast-name-input"
          className="mt-2 h-11 w-full rounded-lg border border-[#CED0D4] px-3 text-[16px] outline-none focus:border-[#0B5C3F]" />
        <p className="mt-2 text-[13px] text-[#65676B]">Only you see this name. Each person gets your messages as a normal chat with you.</p>
        {error && <p role="alert" className="mt-3 text-[13px] font-semibold text-[#C62828]">{error}</p>}
        <button type="submit" disabled={busy} data-testid="broadcast-name-save" className="mt-5 h-11 w-full rounded-full bg-[#0B5C3F] text-[15px] font-bold text-white disabled:opacity-60">{busy ? 'Saving…' : saveLabel}</button>
      </form>
    </Screen>
  );
};

/** Who got one broadcast message, and who read it. */
const InfoSheet: React.FC<{ item: BroadcastHistoryItem; onClose: () => void }> = ({ item, onClose }) => {
  useBackButton(true, onClose);
  return (
    <div className="fixed inset-0 z-[130] flex items-end justify-center bg-black/50 sm:items-center" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Message info" data-testid="broadcast-info" className="max-h-[80dvh] w-full max-w-md overflow-y-auto rounded-t-xl bg-white pb-[max(1rem,env(safe-area-inset-bottom))] sm:rounded-xl" onClick={event => event.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-[#E4E6EB] px-4 py-3">
          <p className="text-[16px] font-bold">Message info</p>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={18} /></button>
        </div>
        <p className="px-4 pt-3 text-[13px] text-[#65676B]">Sent to {item.sent} of {item.total} · Read by {item.read}. Read shows only for people whose read receipts are on.</p>
        <ul className="py-2">
          {item.people.map(person => <li key={person.id} className="flex items-center gap-3 px-4 py-2" data-testid="broadcast-info-person">
            <UserAvatar src={person.avatar} name={person.name} size={40} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px]">{person.name}</span>
              <span className={`block text-[12.5px] ${person.sent ? 'text-[#65676B]' : 'text-[#C62828]'}`}>{!person.sent ? `Not sent${person.reason ? `: ${person.reason}` : ''}` : person.read ? 'Read' : 'Sent'}</span>
            </span>
            {person.sent && (person.read ? <CheckCheck size={18} className="text-[#0B5C3F]" /> : <Check size={18} className="text-[#8A8D91]" />)}
          </li>)}
        </ul>
      </div>
    </div>
  );
};

/** One list: its messages, and the box to send a new one. */
const BroadcastChat: React.FC<{ list: BroadcastList; contacts: BroadcastPerson[]; onChanged: (list: BroadcastList) => void; onDeleted: () => void; onClose: () => void }> = ({ list, contacts, onChanged, onDeleted, onClose }) => {
  useBackButton(true, onClose);
  const [items, setItems] = useState<BroadcastHistoryItem[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState<'' | 'people' | 'name'>('');
  const [info, setInfo] = useState<BroadcastHistoryItem | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  // One name for this message until it is sent, so tapping Send again never sends twice.
  const clientId = useRef(newBroadcastClientId());
  const bottom = useRef<HTMLDivElement | null>(null);
  const load = () => loadBroadcastHistory(list.id).then(result => { setItems(result.items); setLoadError(''); }).catch(err => setLoadError(friendlyError(err, 'Could not load the messages.')));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [list.id]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); }, [items?.length]);
  const preview = file ? URL.createObjectURL(file) : '';
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const send = async () => {
    if (busy || (!text.trim() && !file)) return;
    setBusy('send'); setError(''); setNotice('');
    try {
      let attachments;
      if (file) {
        const video = file.type.startsWith('video/');
        const url = video ? (await api.uploadReelFile(file, () => undefined)).url : await uploadPhoto(file, 'echat/chat');
        attachments = [{ url, name: file.name || (video ? 'video.mp4' : 'photo.jpg'), mimeType: file.type || (video ? 'video/mp4' : 'image/jpeg'), size: file.size }];
      }
      const result = await sendBroadcast(list.id, { text: text.trim(), attachments, clientId: clientId.current });
      clientId.current = newBroadcastClientId();
      setText(''); setFile(null);
      setNotice(result.skipped.length ? `Sent to ${result.sent} of ${result.total}. Not sent to ${result.skipped.map(person => `${person.name}${person.reason ? ` (${person.reason})` : ''}`).join(', ')}.` : `Sent to ${result.sent} ${result.sent === 1 ? 'person' : 'people'}.`);
      await load();
    } catch (err) { setError(friendlyError(err, 'Could not send. Please try again.')); }
    finally { setBusy(''); }
  };
  const remove = async () => {
    setMenu(false);
    const ok = await echatConfirm({ title: `Delete "${list.name}"?`, message: 'The list is deleted. Messages you already sent stay in each private chat.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    setBusy('delete');
    try { await deleteBroadcast(list.id); onDeleted(); }
    catch (err) { setError(friendlyError(err, 'Could not delete the list.')); setBusy(''); }
  };
  // Picking people: my contacts, plus anyone already on the list who is no longer a contact (so they can be removed).
  const pickable = [...contacts, ...list.recipients.filter(person => !contacts.some(item => item.id === person.id))];
  return (
    <Screen title={list.name} onBack={onClose} testId="broadcast-chat" right={
      <div className="relative">
        <button type="button" onClick={() => setMenu(open => !open)} aria-label="List options" data-testid="broadcast-menu" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><MoreVertical size={21} /></button>
        {menu && <div role="menu" className="absolute right-0 top-11 z-10 w-52 rounded-lg border border-slate-200 bg-white p-1.5 text-[#1A1A1A] shadow-md">
          <button type="button" role="menuitem" onClick={() => { setMenu(false); setEditing('people'); }} data-testid="broadcast-edit-people" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><Users size={18} /> Edit recipients</button>
          <button type="button" role="menuitem" onClick={() => { setMenu(false); setEditing('name'); }} data-testid="broadcast-rename" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><Pencil size={18} /> Rename list</button>
          <button type="button" role="menuitem" onClick={() => void remove()} data-testid="broadcast-delete" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold text-[#C62828] hover:bg-[#FDECEA]"><Trash2 size={18} /> Delete list</button>
        </div>}
      </div>
    }>
      <div className="flex min-h-full flex-col bg-[#F0F2F5]">
        <button type="button" onClick={() => setEditing('people')} className="border-b border-[#E4E6EB] bg-white px-4 py-2 text-left" data-testid="broadcast-recipients">
          <span className="block text-[13px] font-semibold text-[#0B5C3F]">{list.recipients.length} recipient{list.recipients.length === 1 ? '' : 's'}</span>
          <span className="block truncate text-[13px] text-[#65676B]">{peopleLine(list)}</span>
        </button>
        <p className="mx-6 my-3 rounded-lg bg-[#FFF8E1] px-3 py-2 text-center text-[12.5px] text-[#54656F]">Each person gets your message in your private chat with them. They can't see who else got it.</p>
        <div className="flex-1 space-y-2 px-3 pb-3">
          {loadError && <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-700">{loadError} <button type="button" onClick={() => void load()} className="font-semibold underline">Retry</button></p>}
          {!items && !loadError && <p className="flex items-center justify-center gap-2 py-8 text-sm text-[#65676B]"><Loader2 size={16} className="animate-spin" />Loading…</p>}
          {items && !items.length && <p className="py-8 text-center text-[14px] text-[#65676B]" data-testid="broadcast-empty">No messages yet. Write one below.</p>}
          {items?.map(item => <button key={item.id} type="button" onClick={() => setInfo(item)} data-testid="broadcast-message" className="ml-auto block max-w-[85%] rounded-2xl rounded-br-md bg-[#0B5C3F] px-3 py-2 text-left text-white">
            <span className="block whitespace-pre-wrap break-words text-[15px]">{item.preview}</span>
            <span className="mt-1 flex items-center justify-end gap-1 text-[11px] text-white/80" data-testid="broadcast-status">{when(item.createdAt)} · Sent to {item.sent} of {item.total} · Read by {item.read}{item.read === item.total && item.total > 0 ? <CheckCheck size={13} /> : <Check size={13} />}</span>
          </button>)}
          <div ref={bottom} />
        </div>
        <div className="sticky bottom-0 border-t border-[#E4E6EB] bg-white px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2">
          {notice && <p role="status" data-testid="broadcast-notice" className="mb-2 rounded-lg bg-[#E7F3EE] px-3 py-2 text-[13px] font-semibold text-[#0B5C3F]">{notice}</p>}
          {error && <p role="alert" className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</p>}
          {file && <div className="mb-2 flex items-center gap-2 rounded-lg bg-[#F0F2F5] p-2">
            {file.type.startsWith('video/') ? <video src={preview} muted className="h-14 w-14 rounded object-cover" /> : <img src={preview} alt="" className="h-14 w-14 rounded object-cover" />}
            <span className="min-w-0 flex-1 truncate text-[13px]">{file.name}</span>
            <button type="button" onClick={() => setFile(null)} disabled={Boolean(busy)} aria-label="Remove" className="grid h-8 w-8 place-items-center rounded-full hover:bg-white"><X size={16} /></button>
          </div>}
          <form className="flex items-end gap-2" onSubmit={event => { event.preventDefault(); void send(); }}>
            <input ref={fileInput} type="file" accept="image/*,video/*" className="hidden" data-testid="broadcast-file" onChange={event => { const picked = event.target.files?.[0]; if (picked) setFile(picked); event.target.value = ''; }} />
            <button type="button" onClick={() => fileInput.current?.click()} disabled={Boolean(busy)} aria-label="Add photo or video" className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5]"><ImageIcon size={21} /></button>
            <textarea value={text} onChange={event => setText(event.target.value.slice(0, 2000))} rows={1} placeholder="Message to everyone on the list" aria-label="Broadcast message" data-testid="broadcast-text"
              className="max-h-32 min-h-10 flex-1 resize-none rounded-[20px] bg-[#F0F2F5] px-4 py-2.5 text-[15px] outline-none" />
            <button type="submit" disabled={Boolean(busy) || (!text.trim() && !file)} aria-label="Send to list" data-testid="broadcast-send" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#0B5C3F] text-white disabled:opacity-50">{busy === 'send' ? <Loader2 size={18} className="animate-spin" /> : <SendHorizontal size={18} />}</button>
          </form>
          {busy === 'send' && <p className="mt-1 text-center text-[12px] text-[#65676B]">Sending to {list.recipients.length} {list.recipients.length === 1 ? 'person' : 'people'}…</p>}
        </div>
      </div>
      {editing === 'people' && <ContactPicker title="Edit recipients" hint="Choose who gets messages from this list." contacts={pickable} initial={list.recipients.map(person => person.id)} saveLabel="Save" requireOne
        onSave={async ids => { const result = await editBroadcast(list.id, { recipients: ids }); onChanged(result.list); }} onClose={() => setEditing('')} />}
      {editing === 'name' && <NameScreen title="Rename list" initial={list.name} saveLabel="Save" onSave={async name => { const result = await editBroadcast(list.id, { name }); onChanged(result.list); setEditing(''); }} onClose={() => setEditing('')} />}
      {info && <InfoSheet item={info} onClose={() => setInfo(null)} />}
    </Screen>
  );
};

export const BroadcastListsScreen: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  useBackButton(true, onClose);
  const [data, setData] = useState<{ lists: BroadcastList[]; contacts: BroadcastPerson[] } | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [creating, setCreating] = useState<'' | 'people' | 'name'>('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [openId, setOpenId] = useState('');
  useEffect(() => {
    let alive = true;
    setError('');
    withRetry(() => loadBroadcasts(), { feature: 'chat-broadcasts' }).then(result => { if (alive) setData(result); }).catch(err => { if (alive) setError(friendlyError(err, 'Could not load your broadcast lists.')); });
    return () => { alive = false; };
  }, [attempt]);
  const replace = (list: BroadcastList) => setData(current => (current ? { ...current, lists: [list, ...current.lists.filter(item => item.id !== list.id)] } : current));
  const open = data?.lists.find(list => list.id === openId);
  return (
    <Screen title="Broadcast lists" onBack={onClose} testId="broadcast-lists">
      <p className="px-4 pt-4 text-[13.5px] text-[#65676B]">Send one message to several people at once. Each person gets it as a normal chat with you, and nobody sees who else got it. You can add your contacts (friends).</p>
      <button type="button" onClick={() => { setChosen([]); setCreating('people'); }} disabled={!data} data-testid="broadcast-new" className="mx-4 mt-4 flex h-12 w-[calc(100%-2rem)] items-center justify-center gap-2 rounded-full bg-[#0B5C3F] text-[15px] font-bold text-white disabled:opacity-60"><Plus size={19} />New broadcast list</button>
      {error && <p role="alert" className="m-4 rounded-md bg-red-50 p-3 text-sm text-red-700">{error} <button type="button" onClick={() => setAttempt(n => n + 1)} className="font-semibold underline">Retry</button></p>}
      {!data && !error && <p className="flex items-center justify-center gap-2 py-10 text-sm text-[#65676B]"><Loader2 size={16} className="animate-spin" />Loading…</p>}
      {data && !data.lists.length && <div className="px-8 py-12 text-center" data-testid="broadcast-lists-empty"><Megaphone size={36} className="mx-auto text-[#8A8D91]" /><p className="mt-3 text-[15px] font-semibold text-[#1A1A1A]">No broadcast lists yet</p><p className="mt-1 text-[13.5px] text-[#65676B]">Tap "New broadcast list" to make one.</p></div>}
      {data && data.lists.length > 0 && <p className="px-4 pb-1 pt-5 text-[13px] font-bold text-[#0B5C3F]">Your lists</p>}
      {data?.lists.map(list => <button key={list.id} type="button" onClick={() => setOpenId(list.id)} data-testid="broadcast-row" className="flex min-h-[68px] w-full items-center gap-3 px-4 py-2 text-left hover:bg-[#F0F2F5]">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#E7F3EE] text-[#0B5C3F]"><Megaphone size={20} /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[16px] font-semibold text-[#1A1A1A]" data-testid="broadcast-row-name">{list.name}</span>
          <span className="block truncate text-[13px] text-[#65676B]">{list.recipients.length} recipient{list.recipients.length === 1 ? '' : 's'} · {peopleLine(list)}</span>
        </span>
      </button>)}
      {creating === 'people' && data && <ContactPicker title="New broadcast list" hint="Choose who gets messages from this list. Each person gets them privately." contacts={data.contacts} initial={chosen} saveLabel="Next" requireOne
        onSave={async ids => { setChosen(ids); window.setTimeout(() => setCreating('name'), 0); }} onClose={() => setCreating(current => (current === 'people' ? '' : current))} />}
      {creating === 'name' && <NameScreen title="Name the list" initial="" saveLabel="Create list" onSave={async name => {
        const result = await createBroadcast(name, chosen);
        replace(result.list); setCreating(''); setOpenId(result.list.id);
      }} onClose={() => setCreating('')} />}
      {open && data && <BroadcastChat list={open} contacts={data.contacts} onChanged={replace} onDeleted={() => { setData(current => (current ? { ...current, lists: current.lists.filter(item => item.id !== open.id) } : current)); setOpenId(''); }} onClose={() => setOpenId('')} />}
    </Screen>
  );
};
