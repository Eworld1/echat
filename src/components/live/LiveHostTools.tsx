import React, { useEffect, useRef, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { BarChart3, HelpCircle, ImagePlus, MessageSquare, ShoppingBag, UserMinus, Users, Wand2, X } from 'lucide-react';
import type { LocalVideoTrack } from 'livekit-client';
import { liveDb } from '../../services/firebase';
import { api } from '../../services/api';
import { uploadToCloudinary } from '../../services/upload';
import { SLOW_MODE_OPTIONS, formatLeones } from '../../config/liveMoney';
import type { LiveComment, LiveFeatures, LiveRecord, LiveRoomState } from '../../types';
import { PollCard, QaSheet, ShopSheet, Sheet, useLiveProducts } from './LiveViewerExtras';
import { friendlyError } from '../../services/friendlyError';

/** liveStreams/{id}: the room state plus the setup's features and Live Shopping items. */
export function useLiveRoomDoc(streamId: string) {
  const [state, setState] = useState<{ room: LiveRoomState | null; features: Partial<LiveFeatures>; productIds: string[]; live: LiveRecord | null }>({ room: null, features: {}, productIds: [], live: null });
  useEffect(() => {
    if (!streamId) { setState({ room: null, features: {}, productIds: [], live: null }); return; }
    return onSnapshot(doc(liveDb, 'liveStreams', streamId), snapshot => {
      const data = snapshot.data() || {};
      setState({ room: (data.room as LiveRoomState) || null, features: (data.features as Partial<LiveFeatures>) || {}, productIds: Array.isArray(data.productIds) ? data.productIds as string[] : [], live: snapshot.exists() ? { ...(data as Omit<LiveRecord, 'id'>), id: snapshot.id } : null });
    }, () => {});
  }, [streamId]);
  return state;
}

type Tool = 'poll' | 'qa' | 'chat' | 'shop' | 'guests' | 'background';
type Background = 'none' | 'blur' | 'green' | 'dark' | 'image';

/** A plain colour picture for the virtual background (green screen look). */
const colourImage = (colour: string) => {
  const canvas = document.createElement('canvas');
  canvas.width = 1280; canvas.height = 720;
  const context = canvas.getContext('2d');
  if (context) { context.fillStyle = colour; context.fillRect(0, 0, canvas.width, canvas.height); }
  return canvas.toDataURL('image/png');
};

export const LiveHostTools: React.FC<{
  streamId: string;
  comments: LiveComment[];
  room: LiveRoomState | null;
  features: Partial<LiveFeatures>;
  productIds: string[];
  /** Camera lives only: the published camera track (for blur / background). */
  getCameraTrack?: () => LocalVideoTrack | undefined;
  previewEl?: () => HTMLVideoElement | null;
  onMessage: (text: string) => void;
}> = ({ streamId, comments, room, features, productIds, getCameraTrack, previewEl, onMessage }) => {
  const [tool, setTool] = useState<Tool | null>(null);
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [busy, setBusy] = useState(false);
  const [background, setBackground] = useState<Background>('none');
  const [bgBusy, setBgBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const products = useLiveProducts(features.shopping ? productIds : []);
  const action = async (name: string, data: Record<string, unknown> = {}, done = '') => {
    setBusy(true);
    try { await api.liveRoomAction(streamId, name, data); if (done) onMessage(done); return true; }
    catch (error) { onMessage(friendlyError(error, 'Could not update the live')); return false; }
    finally { setBusy(false); }
  };
  const createPoll = async () => {
    if (await action('poll-create', { question, options: options.filter(item => item.trim()) }, 'Poll is live')) { setQuestion(''); setOptions(['', '']); setTool(null); }
  };

  const applyBackground = async (next: Background, imageUrl = '') => {
    const track = getCameraTrack?.();
    if (!track) { onMessage('Start the live first, then change the background.'); return; }
    setBgBusy(true);
    try {
      const processors = await import('@livekit/track-processors');
      if (next !== 'none' && !processors.supportsBackgroundProcessors()) { onMessage('This browser cannot change the background. Try Chrome.'); return; }
      if (next === 'none') await track.stopProcessor();
      else {
        const processor = next === 'blur' ? processors.BackgroundBlur(12)
          : processors.VirtualBackground(next === 'image' ? imageUrl : colourImage(next === 'green' ? '#0B5C3F' : '#1A1A1A'));
        await track.setProcessor(processor);
      }
      const el = previewEl?.();
      if (el) track.attach(el);
      setBackground(next);
      onMessage(next === 'none' ? 'Background off' : 'Background on');
    } catch (error) {
      console.warn('[Live] Background failed', error);
      onMessage('Could not change the background on this device.');
    } finally { setBgBusy(false); }
  };
  const pickImage = async (file: File | undefined) => {
    if (!file) return;
    setBgBusy(true);
    try { const url = await uploadToCloudinary(file, { folder: 'echat/live-backgrounds' }).promise; await applyBackground('image', url); }
    catch { onMessage('Could not upload that picture.'); setBgBusy(false); }
  };

  const tools: Array<[Tool, string, React.ReactNode, boolean]> = [
    ['poll', 'Poll', <BarChart3 key="i" size={16} />, features.pollsQa !== false],
    ['qa', 'Q&A', <HelpCircle key="i" size={16} />, features.pollsQa !== false],
    ['chat', 'Chat', <MessageSquare key="i" size={16} />, true],
    ['shop', 'Shop', <ShoppingBag key="i" size={16} />, Boolean(features.shopping && productIds.length)],
    ['guests', 'Guests', <Users key="i" size={16} />, true],
    ['background', 'Background', <Wand2 key="i" size={16} />, Boolean(getCameraTrack)]
  ];
  const questions = comments.filter(c => c.kind === 'question' && !c.answered).length;

  return (
    <>
      <div className="flex gap-1.5 overflow-x-auto [scrollbar-width:none]" aria-label="Live tools">
        {tools.filter(item => item[3]).map(([id, label, icon]) => (
          <button key={id} type="button" onClick={() => setTool(id)} className="flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3 text-xs font-semibold text-white hover:bg-white/20">
            {icon}{label}{id === 'qa' && questions > 0 && <span className="rounded-full bg-white px-1.5 text-[10px] font-bold text-[#1A1A1A]">{questions}</span>}
          </button>
        ))}
        {Boolean(room?.earnings) && <span className="flex h-9 shrink-0 items-center rounded-full bg-[#0B5C3F] px-3 text-xs font-semibold text-white">Earned {formatLeones(room?.earnings || 0)}</span>}
      </div>

      {tool === 'poll' && <Sheet title="Poll" onClose={() => setTool(null)}>
        {room?.poll ? <PollCard room={room} streamId={streamId} canModerate signedIn onMessage={onMessage} /> : <>
          <input value={question} onChange={event => setQuestion(event.target.value.slice(0, 120))} placeholder="Ask something, e.g. Who go win?" aria-label="Poll question" className="w-full rounded-lg bg-white/10 px-3 py-2.5 text-sm text-white outline-none placeholder:text-neutral-500" />
          <div className="mt-2 space-y-2">
            {options.map((value, index) => <div key={index} className="flex gap-2">
              <input value={value} onChange={event => setOptions(list => list.map((item, i) => i === index ? event.target.value.slice(0, 60) : item))} placeholder={`Answer ${index + 1}`} aria-label={`Answer ${index + 1}`} className="min-w-0 flex-1 rounded-lg bg-white/10 px-3 py-2.5 text-sm text-white outline-none placeholder:text-neutral-500" />
              {options.length > 2 && <button type="button" onClick={() => setOptions(list => list.filter((_, i) => i !== index))} aria-label="Remove answer" className="grid h-10 w-10 place-items-center rounded-lg bg-white/10"><X size={15} /></button>}
            </div>)}
          </div>
          {options.length < 4 && <button type="button" onClick={() => setOptions(list => [...list, ''])} className="mt-2 h-9 rounded-lg bg-white/10 px-3 text-sm font-semibold">Add answer</button>}
          <button type="button" disabled={busy || !question.trim() || options.filter(item => item.trim()).length < 2} onClick={() => void createPoll()} className="mt-4 h-11 w-full rounded-lg bg-[#0B5C3F] text-sm font-semibold text-white disabled:opacity-50">Start poll</button>
        </>}
      </Sheet>}

      {tool === 'qa' && <QaSheet comments={comments} room={room} canModerate signedIn streamId={streamId} onAsk={async () => {}} onClose={() => setTool(null)} onMessage={onMessage} />}

      {tool === 'chat' && <Sheet title="Chat settings" onClose={() => setTool(null)}>
        <h3 className="text-sm font-semibold">Slow mode</h3>
        <p className="mt-0.5 text-xs text-neutral-400">Time each viewer must wait between messages.</p>
        <div className="mt-2 grid grid-cols-4 gap-2">
          {SLOW_MODE_OPTIONS.map(seconds => <button key={seconds} type="button" disabled={busy} aria-pressed={(room?.slowMode || 0) === seconds} onClick={() => void action('slow-mode', { seconds }, seconds ? `Slow mode ${seconds}s` : 'Slow mode off')} className={`h-10 rounded-lg text-sm font-semibold ${(room?.slowMode || 0) === seconds ? 'bg-white text-[#1A1A1A]' : 'bg-white/10'}`}>{seconds ? `${seconds}s` : 'Off'}</button>)}
        </div>
        <h3 className="mt-5 text-sm font-semibold">Pinned message</h3>
        {room?.pinned ? <div className="mt-2 flex items-start gap-2 rounded-lg bg-white/10 p-3 text-sm"><p className="min-w-0 flex-1"><b className="mr-1">{room.pinned.userName}</b>{room.pinned.text}</p><button type="button" onClick={() => void action('unpin', {}, 'Unpinned')} className="h-8 shrink-0 rounded-lg bg-white/15 px-3 text-xs font-semibold">Unpin</button></div>
          : <p className="mt-1 text-xs text-neutral-400">Tap ⋮ on a chat message, then Pin message.</p>}
      </Sheet>}

      {tool === 'shop' && <ShopSheet items={products} room={room} canModerate streamId={streamId} onBuy={() => {}} onClose={() => setTool(null)} onMessage={onMessage} />}

      {tool === 'guests' && <Sheet title="Guests and co-hosts" onClose={() => setTool(null)}>
        <p className="text-xs text-neutral-400">Up to 3 guests can join you on camera (split screen). Tap ⋮ on a viewer's chat message to invite them or make them a co-host.</p>
        <h3 className="mt-4 text-sm font-semibold">On camera</h3>
        {(room?.guests || []).length === 0 ? <p className="mt-1 text-xs text-neutral-400">No guests yet.</p> : <ul className="mt-2 space-y-2">{room!.guests!.map(guest => <li key={guest.uid} className="flex items-center gap-2 rounded-lg bg-white/10 p-2 text-sm"><span className="min-w-0 flex-1 truncate font-semibold">{guest.name}</span><button type="button" onClick={() => void action('guest-remove', { userId: guest.uid }, `${guest.name} removed`)} className="flex h-8 items-center gap-1 rounded-lg bg-white/15 px-3 text-xs font-semibold"><UserMinus size={13} />Remove</button></li>)}</ul>}
        {(room?.invites || []).length > 0 && <><h3 className="mt-4 text-sm font-semibold">Invited</h3><ul className="mt-2 space-y-2">{room!.invites!.map(invite => <li key={invite.uid} className="flex items-center gap-2 rounded-lg bg-white/5 p-2 text-sm"><span className="min-w-0 flex-1 truncate">{invite.name} · waiting</span><button type="button" onClick={() => void action('invite-cancel', { userId: invite.uid })} className="h-8 rounded-lg bg-white/15 px-3 text-xs font-semibold">Cancel</button></li>)}</ul></>}
        <h3 className="mt-4 text-sm font-semibold">Co-hosts</h3>
        <p className="text-xs text-neutral-400">Co-hosts can pin and delete messages, run polls and show questions.</p>
        {(room?.cohosts || []).length === 0 ? <p className="mt-1 text-xs text-neutral-400">No co-hosts.</p> : <ul className="mt-2 space-y-2">{room!.cohosts!.map(uid => { const name = comments.find(c => c.userId === uid)?.userName || 'Co-host'; return <li key={uid} className="flex items-center gap-2 rounded-lg bg-white/10 p-2 text-sm"><span className="min-w-0 flex-1 truncate font-semibold">{name}</span><button type="button" onClick={() => void action('cohost-remove', { userId: uid }, 'Co-host removed')} className="h-8 rounded-lg bg-white/15 px-3 text-xs font-semibold">Remove</button></li>; })}</ul>}
      </Sheet>}

      {tool === 'background' && <Sheet title="Background (green screen)" onClose={() => setTool(null)}>
        <p className="text-xs text-neutral-400">Changes what is behind you, no real green cloth needed. Works best in good light.</p>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {([['none', 'Off'], ['blur', 'Blur'], ['green', 'Echat green'], ['dark', 'Dark grey'], ['image', 'My picture']] as const).map(([id, label]) => (
            <button key={id} type="button" disabled={bgBusy} aria-pressed={background === id} onClick={() => id === 'image' ? fileRef.current?.click() : void applyBackground(id)}
              className={`flex h-16 flex-col items-center justify-center gap-1 rounded-lg text-xs font-semibold disabled:opacity-60 ${background === id ? 'ring-2 ring-white' : ''}`}
              style={{ background: id === 'green' ? '#0B5C3F' : id === 'dark' ? '#1A1A1A' : 'rgba(255,255,255,0.1)' }}>
              {id === 'image' && <ImagePlus size={16} />}{label}
            </button>
          ))}
        </div>
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={event => { void pickImage(event.target.files?.[0]); event.target.value = ''; }} />
        {bgBusy && <p className="mt-3 text-sm text-neutral-300">Changing background…</p>}
      </Sheet>}
    </>
  );
};
