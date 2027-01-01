import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChatMediaGate } from '../components/LowData';
import { ExportChatSheet } from '../components/chat/ExportChatSheet';
import { FileDown, Eye, Radio, Archive, ArchiveRestore, Heart, ArrowLeft, Ban, ChevronRight, CalendarDays, FolderOpen, Star, Users, Pin, PinOff, Lock, LockOpen, BellOff, Bell, ChevronDown, ChevronUp, Search, Settings as SettingsIcon, Timer, UserRound, Camera, Check, CheckCheck, Clock3, Download, Loader2, MoreVertical, Pencil, Trash2, FileArchive, FileAudio, FileText, Image as ImageIcon, Languages, MessageSquare, Paperclip, SquarePen, MapPin, BarChart3, Zap, Phone, Play, SendHorizontal, Smile, Video, X , Plus } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { UserAvatar } from '../components/UserAvatar';
import { profileClick } from '../utils/profileNav';
import { api, invalidateApiReadCache, type ChatGroupView, type DirectConversation, type DirectMessage, type GroupConversation, type GroupMessage } from '../services/api';
import type { User } from '../types';
import { assetUrl } from '../services/apiBase';
import { ChatMediaViewer, downloadChatAttachment, shareChatAttachment, type ChatAttachmentItem, type ChatMediaItem } from '../components/ChatMediaViewer';
import { marketCardOf, messagePreview } from '../../server/messagePreview';
import { MarketChatCard, MarketPinnedBar, refreshOffers, refreshPayments } from '../components/chat/MarketCards';
import { CallBubble, MicIcon, PreviewLine } from '../components/chat/ChatIcons';
import { clearUnreadMessages } from '../services/unread';
import { dmChatId, useActivitySender, useChatActivity } from '../services/chatActivity';
import { ChatActivityIndicator } from '../components/ChatActivityIndicator';
import { DraftTranslatePanel, useMessageTranslation, useTranslateAction, useTranslateState, wordsOf } from '../components/chat/MessageTranslation';
import { ConfirmDialog, DeleteMessageModal, ForwardedLabel, MessageActionSheet, ReactionChips, ReplyQuote, ReportMessageSheet, SwipeableMessage } from '../components/chat/ChatActions';
import { ForwardSheet, SELF_CHAT_NAME, SelfChatAvatar } from '../components/chat/ForwardSheet';
import { LiveLinkButton } from '../components/chat/liveconnect/LiveLinkButton';
import { VoiceNoteBubble, VoiceNotePreview, VoiceRecordingBar } from '../components/chat/VoiceNote';
import { useLiveProfiles, withLive } from '../services/liveProfiles';
import { readCachedConversations, readCachedGroups, readCachedMessages, saveCachedConversations, saveCachedGroups, saveCachedMessages } from '../services/chatCache';
import { GroupAvatar, groupPreview } from '../components/chat/GroupBits';
import { friendlyError } from '../services/friendlyError';
import { savedMessage } from '../utils/saveMedia';
import { readInlineMedia } from '../services/inlineMediaStore';
import { useBackButton } from '../hooks/useBackButton';
import { enqueueMessage, newClientId, onQueuedMessageSent, useOutbox, type QueuedCard } from '../services/outbox';
import { voiceNoteText, voiceRecorder } from '../services/voiceSend';
import { categoryOf, noteIssue } from '../services/diag';
import { OfflineQueueBanner, QueuedBubble } from '../components/chat/OfflineQueue';
import { isChatMuted, useChatSettings, wallpaperFor } from '../services/chatSettings';
import { ViewOnceBubble } from '../components/chat/ViewOnce';
import { setOpenChatPartner, useContentProtection } from '../components/security/ContentShield';
import { isLockedChatOpen, openLockedChatForNow, requestPin, saveAdvanced, useAdvanced } from '../services/advancedSecurity';
import { PROTECTION_FAILED, useNativeSecure } from '../services/nativePrivacy';
import { ChatWallpaperLayer, DisappearingSheet, GeneralChatSettingsSheet, MuteSheet, WallpaperSheet, disappearingLabel, muteLabel, saveChatSettings } from '../components/chat/ChatSettingsSheets';
import { LiveChatBar } from '../components/chat/liveconnect/LiveChatBar';
import { openGoLive, useLivesICanWatch } from '../services/liveConnect';
import { OPEN_CHAT_EVENT } from '../services/messageAlerts';
import { ChatCardsContext, ContactCard, LocationCard, PollCard, type ChatCardsEnv } from '../components/chat/ChatCardBubbles';
import { EventCard } from '../components/chat/EventCard';
import { UploadTray } from '../components/chat/media/UploadTray';
import { useStarredIds } from '../services/chatInfo';
import { CHATS_READ_ALL_EVENT, OPEN_CHAT_MESSAGE_EVENT, OPEN_NEW_CHAT_EVENT, OPEN_NEW_GROUP_EVENT } from '../services/statusPrivacy';
import { durationLabel, fileProblem, isBlockedFile, kindOfFile, onMediaSent, photoAsInlineData, queueMedia, type OutgoingMedia } from '../services/mediaSend';
import { contactAsDraft, pollAsDraft, sendChatCard, type ContactDraft, type EventDraft, type LocationDraft, type PollDraft } from '../services/chatCards';
import { fillPlaceholders, matchShortcuts, slashQuery, useQuickReplies, type QuickReply } from '../services/quickReplies';

interface MessagesPageProps {
  initialUserId: string | null;
  onViewProfile: (userId: string) => void;
  /** 'messenger' = Echat Messenger app: full screen, search box, no page header. */
  variant?: 'page' | 'messenger';
  /** Shown above the chat list (Messenger: top bar + stories). */
  listHeader?: React.ReactNode;
  /** Optional row above the chat list (inside the fixed-height box). */
  topBanner?: React.ReactNode;
  /** Echat Chat: shown under the chat list (the Chats / Calls / Status / Settings tabs). Hidden while a chat is open on a phone. */
  listFooter?: React.ReactNode;
  /** Echat Chat: the status row at the very top of the scrolling chat list (above search and filters). */
  listTop?: React.ReactNode;
  /** Echat Chat: the chat list's scroll box (the collapsing status header follows its scroll position). */
  listScrollRef?: React.Ref<HTMLDivElement>;
  /** Echat Chat: shown at the end of the chat list (the Echat Chat logo line). */
  listEnd?: React.ReactNode;
}
/** "Active now" / "Active 5m ago" / "Last seen 12 Mar" — '' when we don't know. */
const lastSeenLabel = (online: boolean, lastSeen?: number) => {
  if (online) return 'Active now';
  if (!lastSeen || !Number.isFinite(lastSeen)) return '';
  const minutes = Math.floor((Date.now() - lastSeen) / 60000);
  if (minutes < 1) return 'Active just now';
  if (minutes < 60) return `Active ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Active ${hours}h ago`;
  return `Last seen ${new Date(lastSeen).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
};
/** Photo (or coloured first-letter circle) with a green dot when the person is online. */
const PresenceAvatar: React.FC<{ user: Pick<User, 'id' | 'name' | 'avatar'>; size: number; online: boolean }> = ({ user, size, online }) => (
  <span className="relative inline-flex shrink-0" onClick={profileClick(user.id)} title={`View ${user.name || 'profile'}`}>
    <UserAvatar src={user.avatar} name={user.name || 'Echat member'} size={size} className="cursor-pointer" />
    {online && <span aria-label="Online" className="absolute bottom-0 right-0 h-3 w-3 rounded-full bg-emerald-500 ring-2 ring-white" />}
  </span>
);
export const timeLabel = (timestamp: number) => new Date(timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const MAX_MESSAGE_LENGTH = 2000;
const INPUT_MAX_HEIGHT = 100;
export const dedupeMessages = (rows: DirectMessage[]) => { const m = new Map(rows.map(x => [x._id, x])); return [...m.values()].sort((a,b)=>a.createdAt-b.createdAt); };
const messagesAreEqual = (c: DirectMessage[], n: DirectMessage[]) => c.length===n.length && c.every((msg,i)=>{ const nx=n[i]; return msg._id===nx._id && msg.senderId===nx.senderId && msg.receiverId===nx.receiverId && msg.text===nx.text && msg.mediaUrl===nx.mediaUrl && msg.mediaType===nx.mediaType && JSON.stringify(msg.attachments||[])===JSON.stringify(nx.attachments||[]) && msg.createdAt===nx.createdAt && msg.readAt===nx.readAt && msg.editedAt===nx.editedAt && Boolean(msg.deletedForEveryone)===Boolean(nx.deletedForEveryone) && msg.replyTo?.id===nx.replyTo?.id && msg.viewOnce===nx.viewOnce && msg.viewedAt===nx.viewedAt && JSON.stringify(msg.location||null)===JSON.stringify(nx.location||null) && JSON.stringify(msg.poll||null)===JSON.stringify(nx.poll||null) && JSON.stringify(msg.contact||null)===JSON.stringify(nx.contact||null) && (msg.event?.rev??-1)===(nx.event?.rev??-1) && (msg.event?.status??'')===(nx.event?.status??''); });
/** Messages per page when a chat opens / for each "Load earlier messages" (slow networks). */
const CHAT_PAGE = 50;
export const EDIT_WINDOW_MS = 15 * 60 * 1000;
const MEDIA_TEXT = /^(\[(VOICE|AUDIO|IMAGE|VIDEO|FILE|CALL|SIGNAL)\]|data:|__echat_missed_call__)/;
export const isPlainText = (m: DirectMessage) => Boolean(m.text) && !MEDIA_TEXT.test(m.text) && !m.mediaUrl && !m.attachments?.length && !m.deletedForEveryone;

const fileSizeLabel = (size:number) => size < 1024 ? `${size} B` : size < 1024*1024 ? `${(size/1024).toFixed(1)} KB` : `${(size/(1024*1024)).toFixed(1)} MB`;
// Same safe preview as notifications: never base64 (voice -> "Voice message" with the mic icon), text -> first 50 characters.
const conversationPreview = (message:DirectMessage) => messagePreview(message);
export const inferredMimeType = (file:File) => {
  const extension=file.name.toLowerCase().split('.').pop()||'';
  const types:Record<string,string> = {
    jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',avif:'image/avif',heic:'image/heic',heif:'image/heif',
    mp4:'video/mp4',pdf:'application/pdf',doc:'application/msword',
    docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls:'application/vnd.ms-excel',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    zip:'application/zip',mp3:'audio/mpeg'
  };
  return !file.type||file.type==='application/octet-stream'?types[extension]||file.type||'application/octet-stream':file.type;
};
const fileNameFromUrl = (url:string) => {
  if(url.startsWith('data:'))return 'attachment';
  try { return decodeURIComponent(url.split(/[?#]/)[0].split('/').pop() || 'attachment'); }
  catch { return 'attachment'; }
};
export const getMessageAttachments = (message:DirectMessage):ChatAttachmentItem[] => {
  const items:ChatAttachmentItem[] = [];
  const add = (item:ChatAttachmentItem) => { if (!items.some(existing=>existing.id===item.id)) items.push(item); };
  if (message.mediaUrl) {
    const kind = message.mediaType === 'image' || message.mediaType === 'video' || message.mediaType === 'audio' ? message.mediaType : 'file';
    add({ id:`${message._id}-media`, url:assetUrl(message.mediaUrl), name:fileNameFromUrl(message.mediaUrl), mimeType:kind==='file'?'application/octet-stream':`${kind}/*`, size:0, kind });
  }
  message.attachments?.forEach((attachment,index)=>{
    const kind = attachment.mimeType.startsWith('image/') ? 'image' : attachment.mimeType.startsWith('video/') ? 'video' : attachment.mimeType.startsWith('audio/') ? 'audio' : 'file';
    add({ id:`${message._id}-attachment-${index}`, url:assetUrl(attachment.url), name:attachment.name, mimeType:attachment.mimeType, size:attachment.size, kind, ...(attachment.caption ? { caption:attachment.caption } : {}), ...(attachment.duration ? { duration:attachment.duration } : {}) });
  });
  const text = message.text || '';
  if (text.startsWith('[IMAGE]')) {
    const url = text.slice(7);
    add({ id:`${message._id}-legacy-image`, url:assetUrl(url), name:fileNameFromUrl(url), mimeType:'image/*', size:0, kind:'image' });
  } else if (text.startsWith('[FILE]')) {
    const body = text.slice(6);
    const separator = body.indexOf('|');
    if (separator > 0) {
      const url = body.slice(separator + 1);
      const mimeType = url.match(/^data:([^;,]+)/i)?.[1] || 'application/octet-stream';
      const kind = mimeType.startsWith('image/') ? 'image' : mimeType.startsWith('video/') ? 'video' : mimeType.startsWith('audio/') ? 'audio' : 'file';
      add({ id:`${message._id}-legacy-file`, url:assetUrl(url), name:body.slice(0,separator), mimeType, size:0, kind });
    }
  }
  return items;
};

/* ---------- WhatsApp-style chat ---------- */
export const BUBBLE_SHADOW = 'shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]';
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200d|\ufe0f|\s)+$/u;
/** 1 to 3 emoji and nothing else: shown big, with no bubble (like WhatsApp). */
const isEmojiOnly = (text: string) => {
  const value = text.trim();
  if (!value || value.length > 30 || !EMOJI_ONLY.test(value)) return false;
  const Segmenter = (Intl as unknown as { Segmenter?: new (locale?: string, options?: { granularity: string }) => { segment: (input: string) => Iterable<{ segment: string }> } }).Segmenter;
  const count = Segmenter ? [...new Segmenter(undefined, { granularity: 'grapheme' }).segment(value)].filter(part => part.segment.trim()).length : Array.from(value.replace(/\s|\u200d|\ufe0f/g, '')).length;
  return count >= 1 && count <= 3;
};
export const startOfDay = (time: number) => { const date = new Date(time); return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(); };
/** "Today", "Yesterday", "Monday, 1 December 2026" (this week) or "25 November 2026". */
const dayLabel = (time: number) => {
  const days = Math.round((startOfDay(Date.now()) - startOfDay(time)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const date = new Date(time);
  const full = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  return days > 1 && days < 7 ? `${date.toLocaleDateString('en-GB', { weekday: 'long' })}, ${full}` : full;
};
export const DayPill: React.FC<{ time: number }> = ({ time }) => (
  <div className="my-2 flex justify-center first:mt-0" role="separator" aria-label={dayLabel(time)}>
    <span className={`ec-daypill rounded-lg bg-white px-3 py-1 text-[12px] font-medium text-[#54656F] ${BUBBLE_SHADOW}`}>{dayLabel(time)}</span>
  </div>
);

/** Time (+ "Edited") and, on my messages, ✓ sent / blue ✓✓ read. Sits inside the bubble, bottom right. */
/** A message shown at once on Send, still on its way to the server (clock instead of a tick). */
export const isSendingMessage = (message: Pick<DirectMessage, '_id'>) => String(message._id).startsWith('temp_');

const MessageMeta: React.FC<{ message: DirectMessage; isMine: boolean; light?: boolean; starred?: boolean }> = ({ message, isMine, light, starred }) => (
  <span className={`ec-meta inline-flex items-center gap-1 whitespace-nowrap text-[11px] leading-none ${light ? 'text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.6)]' : 'text-[#667781]'}`}>
    {starred && <Star size={11} fill="currentColor" aria-label="Starred" data-testid="starred-mark" />}
    {message.editedAt && !message.deletedForEveryone && <span>Edited</span>}
    <span>{timeLabel(message.createdAt)}</span>
    {isMine && (isSendingMessage(message)
      ? <Clock3 size={13} aria-label="Sending" />
      : message.readAt
      ? <CheckCheck size={16} className={light ? 'text-white' : 'text-[#53BDEB]'} aria-label="Read" />
      : <Check size={15} aria-label="Sent" />)}
  </span>
);

/** Small line on E-Chat Assistant messages, so nobody thinks the admin typed them. */
const AutoReplyLabel: React.FC = () => <span data-testid="auto-reply-label" className="mb-0.5 block text-[12px] font-semibold leading-4 text-[#0B5C3F]">Auto reply by E-Chat Assistant</span>;
const ASSISTANT_GREETING = "Hi, I'm E-Chat Assistant. Ask me anything about E-Chat — how to post, chat, call, marketplace, wallet, reels. I can reply even when admin is offline.";
/** Echat team accounts (EWORLD / E-Chat Admin) never see the greeting themselves. */
const isTeamAccount = (user?: Pick<User, 'role' | 'isOfficialDeveloper' | 'isAdmin'> | null) => Boolean(user && (['developer', 'super_admin', 'admin'].includes(user.role) || user.isOfficialDeveloper || user.isAdmin));

export const MessageBubble: React.FC<{
  message: DirectMessage;
  isMine: boolean;
  /** First message of a run from this person: the bubble gets the small corner "tail". */
  tail?: boolean;
  onOpenMedia: (id:string)=>void;
  onDownload: (item:ChatAttachmentItem)=>void;
  onShare: (item:ChatAttachmentItem)=>void;
  /** Tapping the quoted message scrolls to the original. */
  onQuoteClick?: (id:string)=>void;
  partnerName?: string;
  myId?: string;
  /** Missed call row: "Call back" (voice or video). */
  onCallBack?: (video: boolean) => void;
  /** I starred this message (a small star next to the time). */
  starred?: boolean;
}> = ({message, isMine, tail = false, onOpenMedia, onDownload, onQuoteClick, partnerName, myId, onCallBack, starred}) => {
  // Opened from the phone's saved copy: voice notes / camera photos come back from IndexedDB at once.
  const placeholder = message.text === '[VOICE]' || message.text === '[IMAGE]';
  const [restored, setRestored] = useState<string | null>(null);
  useEffect(() => {
    if (!placeholder) return;
    let alive = true;
    void readInlineMedia(message._id).then(full => { if (alive && full) setRestored(full); });
    return () => { alive = false; };
  }, [placeholder, message._id]);
  if (placeholder && restored) message = { ...message, text: restored };
  const text = message.text || '';
  // Echat Chat only: someone else's words can show translated (the message itself never changes).
  const translation = useMessageTranslation(message._id, wordsOf(message), isMine);
  const meta = <MessageMeta message={message} isMine={isMine} starred={starred} />;
  const bubble = `ec-bubble ${isMine ? 'ec-bubble-mine' : 'ec-bubble-theirs'} relative rounded-lg text-[14.5px] leading-[19px] text-[#111B21] ${BUBBLE_SHADOW} ${isMine ? 'bg-[#D9FDD3]' : 'bg-white'} ${tail ? (isMine ? 'rounded-tr-none' : 'rounded-tl-none') : ''}`;
  // Room at the end of the last line so the time never covers the words.
  const spacer = <span aria-hidden="true" className="inline-block" style={{ width: (isMine ? 62 : 44) + (message.editedAt ? 40 : 0) }} />;
  if (message.deletedForEveryone) return <div className={`${bubble} px-2 py-1.5 italic text-[#667781]`}><span aria-hidden="true">🚫 </span>{isMine ? 'You deleted this message' : 'This message was deleted'}{spacer}<span className="absolute bottom-1 right-2">{meta}</span></div>;
  if (message.viewOnce) return <ViewOnceBubble message={message} isMine={isMine} meta={meta} bubbleClass={bubble} />;
  const quote = message.replyTo ? <div className="mb-1"><ReplyQuote isMine={isMine} name={message.replyTo.senderId === myId ? 'You' : (message.replyTo.senderName || partnerName || 'Message')} preview={message.replyTo.preview} onClick={() => onQuoteClick?.(message.replyTo!.id)} /></div> : null;
  if (text.startsWith('[VOICE]')) return <VoiceNoteBubble src={text.slice(7)} messageId={message._id} isMine={isMine} tail={tail} quote={quote} meta={meta} />;
  if (text === '[IMAGE]') return <div className={`${bubble} w-[280px] max-w-full p-[3px]`}>
    {quote && <div className="px-1 pt-1">{quote}</div>}
    <div role="status" aria-label="Photo loading" className="relative grid h-[200px] w-full place-items-center rounded-md bg-[#E9EDEF] text-[#667781]"><Loader2 size={26} className="animate-spin" /><span className="absolute bottom-1.5 right-2"><MessageMeta message={message} isMine={isMine} /></span></div>
  </div>;
  // Echat Chat cards: a poll, a shared place or a live location.
  if (message.event) return <EventCard messageId={message._id} event={message.event} isMine={isMine} meta={meta} quote={quote} bubbleClass={bubble} sending={isSendingMessage(message)} />;
  if (message.poll) return <PollCard messageId={message._id} poll={message.poll} isMine={isMine} meta={meta} quote={quote} bubbleClass={bubble} sending={isSendingMessage(message)} />;
  if (message.contact) return <ContactCard contact={message.contact} isMine={isMine} meta={meta} quote={quote} bubbleClass={bubble} />;
  if (message.location) return <LocationCard messageId={message._id} location={message.location} isMine={isMine} meta={meta} quote={quote} bubbleClass={bubble} />;
  const market = marketCardOf(text);
  if (market) return <MarketChatCard card={market} isMine={isMine} myId={myId} tail={tail} meta={meta} />;
  // Calls (WhatsApp style): standard phone / video icon with the red down-left arrow when missed, Call back.
  const legacyMissed = text.match(/^__echat_missed_call__:(audio|video)$/);
  if (legacyMissed || text.startsWith('[CALL]')) {
    const label = legacyMissed ? `Missed ${legacyMissed[1] === 'video' ? 'video' : 'voice'} call` : (text.slice(6).trim() || 'Call');
    const video = legacyMissed ? legacyMissed[1] === 'video' : /video/i.test(label);
    return <CallBubble label={label} video={video} missed={/missed|declined|no answer/i.test(label)} outgoing={isMine} isMine={isMine} meta={meta} onCallBack={onCallBack ? () => onCallBack(video) : undefined} />;
  }
  const attachments = getMessageAttachments(message);
  const displayText = text === '[FILE]' ? 'File' : text.startsWith('[IMAGE]') || text.startsWith('[FILE]') ? '' : text;

  // Only emoji: big, floating, no bubble.
  if (!attachments.length && !quote && isEmojiOnly(displayText)) {
    return <div className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}>
      <span className="text-[44px] leading-[1.15]" aria-label={displayText}>{displayText}</span>
      <span className={`rounded-full bg-white/90 px-1.5 py-0.5 ${BUBBLE_SHADOW}`}>{meta}</span>
    </div>;
  }

  const media = attachments.filter(item => item.kind === 'image' || item.kind === 'video');
  const files = attachments.filter(item => item.kind !== 'image' && item.kind !== 'video');
  const onlyMedia = media.length > 0 && !displayText && !files.length && !media[media.length - 1].caption;
  return <div className={`${bubble} ${media.length ? 'w-[280px] max-w-full p-[3px]' : 'px-2 pb-1.5 pt-1.5'}`}>
    {message.autoReply && <AutoReplyLabel />}
    {quote && <div className={media.length ? 'px-1 pt-1' : ''}>{quote}</div>}
    {media.map((item, index) => <ChatMediaGate key={item.id} url={item.url} kind={item.kind as 'image' | 'video'} size={item.size} name={item.name}>
      <button type="button" onClick={()=>onOpenMedia(item.id)} aria-label={`Open ${item.kind === 'image' ? 'photo' : 'video'} full screen`} className={`relative block w-full overflow-hidden rounded-md bg-black/5 ${index ? 'mt-[3px]' : ''}`}>
        {item.kind === 'image'
          ? <img src={item.url} alt="Photo" loading="lazy" className="block max-h-[340px] min-h-[120px] w-full object-cover"/>
          : <><video src={item.url} muted playsInline preload="metadata" className="block max-h-[340px] min-h-[120px] w-full bg-black object-cover"/><span className="absolute inset-0 grid place-items-center"><span className="grid h-12 w-12 place-items-center rounded-full bg-black/50 text-white"><Play size={24} fill="currentColor" className="ml-0.5"/></span></span>{item.duration ? <span className="absolute bottom-1.5 left-2 rounded bg-black/55 px-1.5 py-0.5 text-[11px] font-semibold text-white">{durationLabel(item.duration)}</span> : null}</>}
        {onlyMedia && !item.caption && index === media.length - 1 && <span className="absolute bottom-1.5 right-2"><MessageMeta message={message} isMine={isMine} light starred={starred} /></span>}
      </button>
      {item.caption && <p className="whitespace-pre-wrap break-words px-1.5 pb-1 pt-1 text-[14px]" dir="auto" data-testid="media-caption-text">{item.caption}</p>}
    </ChatMediaGate>)}
    {files.map(item => <div key={item.id} className={`flex min-w-0 items-center gap-3 rounded-md bg-black/[0.05] p-2 ${media.length ? 'mx-0 mt-[3px]' : 'mb-1'}`}>
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md bg-white text-[#54656F]">
        {item.kind==='audio' ? <FileAudio size={20}/> : item.mimeType.includes('zip') ? <FileArchive size={20}/> : item.mimeType.startsWith('image/') ? <ImageIcon size={20}/> : <FileText size={20}/>}
      </span>
      <span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-medium">{item.name}</span><span className="text-[11px] text-[#667781]">{fileSizeLabel(item.size)}</span></span>
      <button type="button" onClick={()=>onDownload(item)} aria-label={`Download ${item.name}`} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-black/5"><Download size={18}/></button>
      {item.kind==='audio'&&<audio controls src={item.url} className="mt-2 w-full"/>}
    </div>)}
    {displayText && <p className={`whitespace-pre-wrap break-words ${media.length ? 'px-1.5 pb-1 pt-1' : ''}`}>{translation.line
      // Translated (Echat Chat): the small line, then the words in their own direction (Arabic right to left).
      ? <><span className="block" dir="ltr">{translation.line}</span><span className="block text-start" dir="auto" data-testid="translated-text">{translation.text}{spacer}</span></>
      : <>{text === '[FILE]' ? <PreviewLine text="📎 File" /> : displayText}{spacer}</>}</p>}
    {displayText && <LiveLinkButton text={displayText} isMine={isMine} />}
    {!onlyMedia && <span className="absolute bottom-1 right-2">{meta}</span>}
    {!displayText && files.length > 0 && !media.length && <div className="h-3" aria-hidden="true" />}
  </div>;
};

const GroupChatView = lazy(() => import('../components/chat/GroupChat').then(module => ({ default: module.GroupChatView })));
/** Echat Chat only: the Send location / Create poll screens (their own chunk, with the map). */
export const LocationSheet = lazy(() => import('../components/chat/ChatCardSheets').then(module => ({ default: module.LocationSheet })));
export const PollSheet = lazy(() => import('../components/chat/ChatCardSheets').then(module => ({ default: module.PollSheet })));
export const ContactSheet = lazy(() => import('../components/chat/ChatCardSheets').then(module => ({ default: module.ContactSheet })));
const NewChatScreen = lazy(() => import('../messenger/chats/NewChat').then(module => ({ default: module.NewChatScreen })));
const CreateGroupSheet = lazy(() => import('../components/chat/GroupChat').then(module => ({ default: module.CreateGroupSheet })));
/** Camera, photo / video picker (with editor and trimmer), media library and event form: each its own chunk. */
export const ChatCamera = lazy(() => import('../components/chat/media/ChatCamera').then(module => ({ default: module.ChatCamera })));
export const MediaComposer = lazy(() => import('../components/chat/media/MediaComposer').then(module => ({ default: module.MediaComposer })));
export const ChatMediaLibrary = lazy(() => import('../components/chat/media/ChatMediaLibrary').then(module => ({ default: module.ChatMediaLibrary })));
const ContactInfo = lazy(() => import('../components/chat/info/ContactInfo').then(module => ({ default: module.ContactInfo })));
export const EventSheet = lazy(() => import('../components/chat/ChatEventSheets').then(module => ({ default: module.EventSheet })));

const EmojiPickerPanel = lazy(async () => {
  const { default: Picker, Categories, SkinTonePickerLocation, SuggestionMode, Theme } = await import('emoji-picker-react');
  const categories = [
    { category: Categories.SUGGESTED, name: 'Frequently used' },
    { category: Categories.SMILEYS_PEOPLE, name: 'Smileys & People' },
    { category: Categories.ANIMALS_NATURE, name: 'Animals' },
    { category: Categories.FOOD_DRINK, name: 'Food' },
    { category: Categories.ACTIVITIES, name: 'Activities' },
    { category: Categories.TRAVEL_PLACES, name: 'Travel' },
    { category: Categories.OBJECTS, name: 'Objects' },
    { category: Categories.SYMBOLS, name: 'Symbols' },
    { category: Categories.FLAGS, name: 'Flags' }
  ];
  const Panel: React.FC<{ onPick: (emoji: string) => void }> = ({ onPick }) => (
    <Picker onEmojiClick={data => onPick(data.emoji)} width="100%" height={330} theme={Theme.LIGHT} categories={categories} suggestedEmojisMode={SuggestionMode.FREQUENT} searchPlaceholder="Search emoji" skinTonePickerLocation={SkinTonePickerLocation.SEARCH} previewConfig={{ showPreview: false }} autoFocusSearch={false} lazyLoadEmojis />
  );
  return { default: Panel };
});

interface PendingAttachment { id:string; file:File; previewUrl:string|null; }
interface ComposerProps {
  value:string;
  onChange:(v:string)=>void;
  onSend:()=>void|Promise<void>;
  /** Resolves true when sent (the voice preview only closes after a successful send). */
  onSendMedia:(text:string)=>Promise<boolean|void>;
  onSendAttachments:(files:File[],caption:string)=>Promise<number>;
  sending:boolean;
  uploadStatus:string;
  /** typing / recording status for the other person ("… is typing", "… is recording a voice message") */
  onTyping?:(text:string)=>void;
  onRecording?:(on:boolean)=>void;
  /** "Replying to …" / "Editing message" bar shown above the input. */
  topBar?:React.ReactNode;
  /** Editing an existing message: Enter / ✓ saves it, voice and attachments are hidden. */
  editing?:boolean;
  /** Changes when Reply / Edit is chosen, so the keyboard opens on the input. */
  focusSignal?:number;
  /** Chat settings "Enter is send": off = Enter makes a new line. */
  enterIsSend?:boolean;
  /** Echat Chat only: + menu also offers Location, Poll, Contact and Event. */
  cardActions?:{ onLocation:()=>void; onPoll:()=>void; onContact:()=>void; onEvent?:()=>void };
  /** Photos / videos from the gallery or camera, checked and captioned in the media screen, go here (upload queue). */
  onSendMediaItems?:(items:OutgoingMedia[])=>void;
  /** View Once is on (Advanced Security) and this is a private chat: voice notes and photos can be opened once. */
  viewOnceOn?:boolean;
  /** Shown on the media screen ("To Ama"). */
  mediaRecipient?:string;
  /** Echat Chat only: the quick reply button and "/" shortcuts. recipientName fills {{name}} (none in groups). */
  quickReplies?:{ uid:string; recipientName?:string|null };
  /** Echat Chat only: one frosted-glass pill (+, message, emoji, camera) beside the solid green send button. */
  chatApp?:boolean;
}
const iconButton = 'flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#54656F] transition hover:bg-[#F0F2F5] hover:text-[#1A1A1A] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0B5C3F]/40';

/** Chats list (Echat Chat): instead of the last message while that person / group is live (Echat Live Connect). */
const LiveNowLine: React.FC = () => <span data-testid="chat-row-live" className="flex min-w-0 items-center gap-1 font-semibold text-[#E41E3F]"><Radio size={13} className="shrink-0" />Live now</span>;

/** "View once is on": shown while recording or before sending a voice note or photo, so it is never a surprise. */
export const ViewOnceNote: React.FC<{ what: 'voice' | 'photo' }> = ({ what }) => (
  <p role="note" data-testid="view-once-note" className="mb-1.5 flex items-center gap-1.5 rounded-lg bg-[#E7F1EC] px-2.5 py-1.5 text-[12.5px] text-[#0B5C3F] dark:bg-white/10 dark:text-white/85">
    <Eye size={15} strokeWidth={2.4} className="shrink-0" aria-hidden="true" />
    <span><b className="font-semibold">View once is on.</b> {what === 'voice' ? 'This voice note can be played once.' : 'Photos you send can be opened once.'} Change it in Settings, Security &amp; Privacy, Advanced Security.</span>
  </p>
);

export const MessageComposer: React.FC<ComposerProps> = ({ value, onChange: setValue, onSend, onSendMedia, onSendAttachments, sending, uploadStatus, onTyping, onRecording, topBar, editing, focusSignal, enterIsSend = true, cardActions, quickReplies, onSendMediaItems, mediaRecipient, chatApp = false, viewOnceOn = false }) => {
  // Android keyboards can re-insert the word they were composing right after the box is cleared
  // (the "Ok bro" stays in the box). Ignore that echo, and remount the textarea so the keyboard restarts empty.
  const lastSentRef = useRef<{ text: string; at: number } | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const onChange = (text:string) => {
    const last = lastSentRef.current;
    if (last && !value && Date.now() - last.at < 1500 && text.trim() === last.text) return;
    setValue(text); onTyping?.(text);
  };
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const emojiButtonRef = useRef<HTMLButtonElement>(null);
  const photoVideoFileRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [attachSheetOpen, setAttachSheetOpen] = useState(false);
  const [caret, setCaret] = useState<{ position: number; tick: number } | null>(null);
  const [notice, setNotice] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const [recording, setRecording] = useState(false);
  const [recSecs, setRecSecs] = useState(0);
  // Voice note preview: listen first, then Send or Delete (never auto-sent).
  const [voicePreview, setVoicePreview] = useState<{ blob: Blob; seconds: number } | null>(null);
  const [voiceSending, setVoiceSending] = useState(false);
  const recSecsRef = useRef(0);
  recSecsRef.current = recSecs;
  useEffect(() => { if (focusSignal) textareaRef.current?.focus(); }, [focusSignal]);
  // The camera (full screen) and the media screen (preview, edit, captions, send).
  const [cameraOpen, setCameraOpen] = useState(false);
  const [picked, setPicked] = useState<{ files: File[]; fromCamera?: boolean; duration?: number } | null>(null);
  const recRef = useRef<MediaRecorder|null>(null);
  const [recStream, setRecStream] = useState<MediaStream|null>(null);
  // What to do when the recorder stops: listen first (preview), send at once, or throw away.
  const afterStopRef = useRef<'preview'|'send'|'discard'>('preview');
  const chunksRef = useRef<Blob[]>([]);
  const recTimerRef = useRef<number|null>(null);
  const pendingRef = useRef(pendingAttachments);
  const hasText = value.trim().length > 0;
  // Echat Chat only: translate my message before sending (I see it first and choose "Use translation").
  const translateState = useTranslateState();
  const [translateOpen, setTranslateOpen] = useState(false);
  const canTranslateDraft = Boolean(translateState?.enabled) && !editing && !pendingAttachments.length;
  // Sent (the box is empty again): the translate panel closes, and does not pop up again on the next message.
  if (translateOpen && !hasText) setTranslateOpen(false);
  pendingRef.current = pendingAttachments;
  // Echat Chat Quick Replies: the button opens the list; typing "/" at the start shows matching shortcuts.
  // Choosing one only puts the words in the box ({{name}} filled in): the person still taps Send.
  const quick = useQuickReplies(quickReplies?.uid);
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickSearch, setQuickSearch] = useState('');
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null);
  const slash = quickReplies && !editing && !pendingAttachments.length ? slashQuery(value) : null;
  const slashMatches = slash !== null ? matchShortcuts(quick.items, slash) : [];
  const showSlash = slash !== null && slashMatches.length > 0 && slashDismissed !== value;
  const insertQuickReply = (reply: QuickReply) => {
    const text = fillPlaceholders(reply.message, quickReplies?.recipientName);
    const next = (slash !== null || !value.trim() ? text : `${value.replace(/\s+$/, '')} ${text}`).slice(0, MAX_MESSAGE_LENGTH);
    setValue(next); onTyping?.(next);
    setQuickOpen(false); setQuickSearch(''); setSlashDismissed(null);
    setCaret({ position: next.length, tick: Date.now() });
  };
  const quickList = quick.items.filter(item => { const q = quickSearch.trim().toLowerCase(); return !q || item.shortcut.includes(q) || item.message.toLowerCase().includes(q); });

  useEffect(() => () => pendingRef.current.forEach(item => { if(item.previewUrl) URL.revokeObjectURL(item.previewUrl); }), []);
  useLayoutEffect(() => { const el=textareaRef.current; if(!el) return; el.style.height='auto'; el.style.height=`${Math.min(el.scrollHeight, INPUT_MAX_HEIGHT)}px`; el.style.overflowY = el.scrollHeight > INPUT_MAX_HEIGHT ? 'auto' : 'hidden'; }, [value]);
  useLayoutEffect(() => { if(!caret) return; const el=textareaRef.current; if(!el) return; el.focus(); el.setSelectionRange(caret.position, caret.position); }, [caret]);
  useEffect(() => { if(!pickerOpen) return; const onDown=(e:MouseEvent|TouchEvent)=>{ const t=e.target as Node; if(panelRef.current?.contains(t)||emojiButtonRef.current?.contains(t)) return; setPickerOpen(false); }; const onKey=(e:KeyboardEvent)=>{ if(e.key==='Escape') setPickerOpen(false); }; document.addEventListener('mousedown',onDown); document.addEventListener('touchstart',onDown); document.addEventListener('keydown',onKey); return ()=>{ document.removeEventListener('mousedown',onDown); document.removeEventListener('touchstart',onDown); document.removeEventListener('keydown',onKey); }; }, [pickerOpen]);
  useEffect(() => { if(!attachSheetOpen) return; const onDown=(e:MouseEvent|TouchEvent)=>{ const t=e.target as Node; if(attachMenuRef.current?.contains(t)) return; setAttachSheetOpen(false); }; const onKey=(e:KeyboardEvent)=>{ if(e.key==='Escape') setAttachSheetOpen(false); }; document.addEventListener('mousedown',onDown); document.addEventListener('touchstart',onDown); document.addEventListener('keydown',onKey); return ()=>{ document.removeEventListener('mousedown',onDown); document.removeEventListener('touchstart',onDown); document.removeEventListener('keydown',onKey); }; }, [attachSheetOpen]);
  useEffect(() => { if(!notice) return; const t=window.setTimeout(()=>setNotice(''),3000); return ()=>window.clearTimeout(t); }, [notice]);

  const insertEmoji = (emoji: string) => { const el=textareaRef.current; const start=el?.selectionStart ?? value.length; const end=el?.selectionEnd ?? value.length; const next=value.slice(0,start)+emoji+value.slice(end); if(next.length>MAX_MESSAGE_LENGTH) return; onChange(next); setCaret({position:start+emoji.length, tick:Date.now()}); };
  const addFiles = (event:React.ChangeEvent<HTMLInputElement>) => {
    const all = Array.from(event.currentTarget.files || []);
    // Web pages and SVG drawings can run code when opened: chats never take them (the server refuses them too).
    const files = all.filter(file => !isBlockedFile(file));
    if (files.length < all.length) setNotice('Web page and SVG files can\'t be sent in a chat.');
    const tooBig = files.find(file => kindOfFile(file) === 'file' && fileProblem(file));
    if (tooBig) setNotice(fileProblem(tooBig));
    if(files.length) setPendingAttachments(current=>[...current,...files.map(file=>({
      id:crypto.randomUUID(),
      file,
      previewUrl:inferredMimeType(file).startsWith('image/')?URL.createObjectURL(file):null
    }))]);
    setAttachSheetOpen(false);
    event.currentTarget.value='';
  };
  const removeAttachment = (id:string) => {
    const removed=pendingAttachments.find(item=>item.id===id);
    if(removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
    setPendingAttachments(current=>current.filter(item=>item.id!==id));
  };
  const submit = async () => {
    if(sending) return;
    setPickerOpen(false);
    if(pendingAttachments.length) {
      const sentCount=await onSendAttachments(pendingAttachments.map(item=>item.file),value.trim());
      if(sentCount>0) {
        pendingAttachments.slice(0,sentCount).forEach(item=>{if(item.previewUrl)URL.revokeObjectURL(item.previewUrl);});
        setPendingAttachments(current=>current.slice(sentCount));
        onChange('');
      }
      textareaRef.current?.focus();
      return;
    }
    if(!hasText) return;
    if(!editing) { lastSentRef.current = { text: value.trim(), at: Date.now() }; setInputKey(k => k + 1); }
    void onSend();
    window.setTimeout(() => textareaRef.current?.focus(), 0);
  };
  const sendVoiceBlob = async (blob: Blob): Promise<boolean> => {
    setVoiceSending(true);
    try {
      return (await onSendMedia(await voiceNoteText(blob))) !== false;
    } catch { setNotice('Could not read the recording. Please record again.'); return false; }
    finally { setVoiceSending(false); }
  };
  const startRecording = async () => {
    try {
      const stream=await navigator.mediaDevices.getUserMedia({audio:true});
      const rec=voiceRecorder(stream);
      chunksRef.current=[]; recRef.current=rec; afterStopRef.current='preview';
      rec.ondataavailable=e=>{ if(e.data.size) chunksRef.current.push(e.data); };
      rec.onstop=()=>{
        stream.getTracks().forEach(tr=>tr.stop()); setRecStream(null);
        const then=afterStopRef.current;
        if(then==='discard') return;
        const blob=new Blob(chunksRef.current,{type:rec.mimeType||'audio/webm'});
        if(blob.size<1200||recSecsRef.current<1) { setNotice('Recording too short. Hold the mic a bit longer.'); return; }
        if(then==='send') { void sendVoiceBlob(blob).then(ok=>{ if(!ok) setVoicePreview({ blob, seconds: recSecsRef.current }); }); return; }
        setVoicePreview({ blob, seconds: recSecsRef.current });
      };
      rec.start(250); setRecStream(stream); setRecording(true); onRecording?.(true); setRecSecs(0);
      recTimerRef.current=window.setInterval(()=>setRecSecs(s=>s+1),1000);
    }
    catch { setNotice('Mic permission denied. Allow microphone in browser.'); }
  };
  const stopRecording = (then: 'preview'|'send'|'discard' = 'preview') => { afterStopRef.current=then; if(recTimerRef.current) window.clearInterval(recTimerRef.current); recRef.current?.stop(); setRecording(false); onRecording?.(false); };
  const sendVoicePreview = async () => {
    if(!voicePreview||voiceSending) return;
    if(await sendVoiceBlob(voicePreview.blob)) setVoicePreview(null);
  };
  /** Gallery: the media screen (preview, edit, captions) when this chat has the upload queue; else the old attachment box. */
  const pickMedia = (event:React.ChangeEvent<HTMLInputElement>) => {
    if(!onSendMediaItems) { addFiles(event); return; }
    const files = Array.from(event.currentTarget.files || []);
    event.currentTarget.value='';
    setAttachSheetOpen(false);
    if(files.length) setPicked({ files });
  };
  const captured = async (files:File[], meta?:{ duration?:number }) => {
    setCameraOpen(false);
    if(onSendMediaItems) { setPicked({ files, fromCamera:true, duration:meta?.duration }); return; }
    // Older chat screens: a camera photo goes as before (kept in the message, queued when offline).
    const photo = files.find(file => kindOfFile(file) === 'image');
    if(photo) { try { await onSendMedia(`[IMAGE]${await photoAsInlineData(photo)}`); } catch { setNotice('Could not send the photo. Please try again.'); } }
    else setNotice('Videos can be sent from Photo or video.');
  };
  return (
    <form onSubmit={e=>{e.preventDefault(); void submit();}} className={`relative shrink-0 px-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] pt-2 sm:px-3 md:pb-2 ${chatApp ? 'ec-composer bg-transparent' : 'bg-[#F0F2F5]'}`}>
      {pickerOpen && <div ref={panelRef} className="absolute bottom-full left-2 right-2 z-30 mb-2 max-h-[45dvh] overflow-hidden rounded-lg border border-slate-200 bg-white shadow-md sm:right-auto sm:w-[22rem]"><Suspense fallback={<div className="flex h-40 items-center justify-center text-sm text-slate-500">Loading emojis…</div>}><EmojiPickerPanel onPick={insertEmoji} /></Suspense></div>}
      {attachSheetOpen && <div ref={attachMenuRef} role="menu" aria-label="Attach media" className="absolute bottom-full left-2 z-40 mb-2 w-56 overflow-hidden rounded-lg border border-slate-200 bg-white p-1.5 shadow-md">
        <button type="button" role="menuitem" data-testid="attach-gallery" onClick={()=>photoVideoFileRef.current?.click()} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><ImageIcon size={18}/>Photo or video</button>
        <button type="button" role="menuitem" data-testid="attach-camera" onClick={()=>{setAttachSheetOpen(false);setCameraOpen(true);}} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><Camera size={18}/>Camera</button>
        <button type="button" role="menuitem" data-testid="attach-document" onClick={()=>fileRef.current?.click()} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><FileText size={18}/>Document</button>
        {cardActions && <button type="button" role="menuitem" data-testid="attach-location" onClick={()=>{setAttachSheetOpen(false);cardActions.onLocation();}} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><MapPin size={18}/>Location</button>}
        {cardActions && <button type="button" role="menuitem" data-testid="attach-poll" onClick={()=>{setAttachSheetOpen(false);cardActions.onPoll();}} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><BarChart3 size={18}/>Poll</button>}
        {cardActions && <button type="button" role="menuitem" data-testid="attach-contact" onClick={()=>{setAttachSheetOpen(false);cardActions.onContact();}} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><UserRound size={18}/>Contact</button>}
        {cardActions?.onEvent && <button type="button" role="menuitem" data-testid="attach-event" onClick={()=>{setAttachSheetOpen(false);cardActions.onEvent?.();}} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><CalendarDays size={18}/>Event</button>}
      </div>}
      {cameraOpen && <Suspense fallback={null}><ChatCamera onCapture={(files, meta)=>void captured(files, meta)} onClose={()=>setCameraOpen(false)} allowVideo={Boolean(onSendMediaItems)} /></Suspense>}
      {picked && onSendMediaItems && <Suspense fallback={null}><MediaComposer files={picked.files} cameraDuration={picked.duration} recipientName={mediaRecipient} viewOnceOn={viewOnceOn}
        onRetake={picked.fromCamera ? ()=>{ setPicked(null); setCameraOpen(true); } : undefined}
        onSend={items=>{ setPicked(null); onSendMediaItems(items); }} onClose={()=>setPicked(null)} /></Suspense>}
      {notice && <p role="status" className="mb-2 px-1 text-xs text-slate-500">{notice}</p>}
      {showSlash && <div role="listbox" aria-label="Quick reply shortcuts" data-testid="slash-suggestions" className="absolute bottom-full left-2 right-2 z-30 mb-2 max-h-[40dvh] overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 shadow-md sm:right-auto sm:w-[24rem]">
        {slashMatches.map((reply, index) => <button key={reply.id} type="button" role="option" aria-selected={index === 0} data-testid="slash-option" data-shortcut={reply.shortcut} onMouseDown={e=>e.preventDefault()} onClick={()=>insertQuickReply(reply)} className={`block w-full rounded-md px-3 py-2 text-left hover:bg-[#F0F2F5] ${index === 0 ? 'bg-[#F7F8FA]' : ''}`}>
          <span className="block text-[14px] font-semibold text-[#0B5C3F]">{reply.shortcut}</span>
          <span className="block truncate text-[13px] text-[#54656F]">{reply.message}</span>
        </button>)}
      </div>}
      {quickOpen && quickReplies && <div role="dialog" aria-label="Quick replies" data-testid="quick-reply-panel" className="absolute bottom-full left-2 right-2 z-30 mb-2 flex max-h-[50dvh] flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-md sm:right-auto sm:w-[24rem]">
        <div className="flex items-center gap-2 border-b border-slate-200 px-2 py-1.5">
          <Search size={16} className="ml-1 text-[#54656F]" />
          <input value={quickSearch} onChange={e=>setQuickSearch(e.target.value.slice(0, 60))} placeholder="Search quick replies" aria-label="Search quick replies" data-testid="quick-reply-search" className="min-h-9 min-w-0 flex-1 bg-transparent text-[14px] outline-none" />
          <button type="button" onClick={()=>setQuickOpen(false)} aria-label="Close quick replies" className="grid h-8 w-8 place-items-center rounded-full text-[#54656F] hover:bg-[#F0F2F5]"><X size={16}/></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1">
          {!quickList.length && <p className="px-3 py-3 text-[13px] text-[#667781]">{quick.items.length ? 'No quick replies match.' : quick.loaded ? 'No quick replies yet. Add them in Settings > Quick replies.' : 'Loading quick replies…'}</p>}
          {quickList.map(reply => <button key={reply.id} type="button" data-testid="quick-reply-option" data-shortcut={reply.shortcut} onClick={()=>insertQuickReply(reply)} className="block w-full rounded-md px-3 py-2 text-left hover:bg-[#F0F2F5]">
            <span className="block text-[14px] font-semibold text-[#0B5C3F]">{reply.shortcut}</span>
            <span className="line-clamp-2 block text-[13px] text-[#54656F]">{reply.message}</span>
          </button>)}
        </div>
        <p className="border-t border-slate-200 px-3 py-1.5 text-[11.5px] text-[#667781]">Tip: type / in the message box to use a shortcut.</p>
      </div>}
      {topBar}
      {translateOpen && canTranslateDraft && hasText && <DraftTranslatePanel text={value} onUse={text=>{ setValue(text); setTranslateOpen(false); textareaRef.current?.focus(); }} onClose={()=>setTranslateOpen(false)} />}
      {pendingAttachments.length>0&&<div className="mb-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
        <div className="mb-2 flex items-center justify-between gap-2"><span className="text-xs font-semibold text-slate-700">{pendingAttachments.length} attachment{pendingAttachments.length===1?'':'s'}</span>{uploadStatus&&<span role="status" className="truncate text-[11px] text-[#0B5C3F]">{uploadStatus}</span>}</div>
        <div className="flex gap-2 overflow-x-auto pb-2">
          {pendingAttachments.map(item=><div key={item.id} className="relative flex w-32 shrink-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white">
            {item.previewUrl?<img src={item.previewUrl} alt={`Preview ${item.file.name}`} className="h-20 w-full object-cover"/>:<div className="grid h-20 place-items-center bg-slate-100 text-slate-500">{item.file.type.startsWith('video/')?<Video size={24}/>:item.file.type.startsWith('audio/')?<FileAudio size={24}/>:item.file.name.toLowerCase().endsWith('.zip')?<FileArchive size={24}/>:<FileText size={24}/>}</div>}
            <button type="button" disabled={sending} onClick={()=>removeAttachment(item.id)} aria-label={`Remove ${item.file.name}`} className="absolute right-1 top-1 grid h-7 w-7 place-items-center rounded-full bg-black/70 text-white disabled:opacity-50"><X size={15}/></button>
            <span className="truncate px-2 pt-1.5 text-[11px] font-medium text-slate-700">{item.file.name}</span><span className="px-2 pb-1.5 text-[10px] text-slate-500">{fileSizeLabel(item.file.size)}</span>
          </div>)}
        </div>
        <label className="block text-[11px] font-semibold text-slate-500">Caption
          <textarea ref={textareaRef} value={value} rows={2} maxLength={MAX_MESSAGE_LENGTH} placeholder="Add a caption…" aria-label="Add a caption" disabled={sending} onChange={event=>onChange(event.target.value.slice(0,MAX_MESSAGE_LENGTH))} className="mt-1 block max-h-[90px] min-h-12 w-full resize-y rounded-xl bg-white px-3 py-2 text-sm font-normal text-slate-900 outline-none focus:ring-2 focus:ring-[#0B5C3F]/30 disabled:opacity-60"/>
        </label>
      </div>}
      <input ref={photoVideoFileRef} type="file" accept="image/*,video/*" multiple className="hidden" disabled={sending} onChange={pickMedia} data-testid="gallery-input" />
      <input ref={fileRef} type="file" accept="*/*" multiple className="hidden" disabled={sending} onChange={addFiles} data-testid="document-input" />
      {viewOnceOn && (recording || voicePreview || pendingAttachments.some(item=>item.file.type.startsWith('image/'))) && <ViewOnceNote what={recording || voicePreview ? 'voice' : 'photo'} />}
      {recording ? <VoiceRecordingBar seconds={recSecs} stream={recStream} onCancel={()=>stopRecording('discard')} onStop={()=>stopRecording('preview')} onSend={()=>stopRecording('send')} />
      : voicePreview ? <VoiceNotePreview blob={voicePreview.blob} seconds={voicePreview.seconds} sending={voiceSending||sending} onSend={()=>void sendVoicePreview()} onDelete={()=>setVoicePreview(null)} /> :
      (() => {
        const emojiButton = <button ref={emojiButtonRef} type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>setPickerOpen(o=>!o)} aria-label="Emoji" className={`${iconButton} ${pickerOpen?'bg-[#E7F1EC] text-[#0B5C3F]':''}`}><Smile size={22} className={chatApp ? 'text-[#0B5C3F]' : undefined}/></button>;
        const attachButton = !editing && <button type="button" onClick={()=>{setPickerOpen(false);setAttachSheetOpen(o=>!o);}} aria-label="Attach files" aria-expanded={attachSheetOpen} title="Attach files, images, or videos" className={iconButton} disabled={sending}>{chatApp ? <Plus size={24} strokeWidth={2.4} className="text-[#0B5C3F]"/> : <Paperclip size={21}/>}</button>;
        const inputField = (
        <div className={chatApp ? "flex min-w-0 flex-1 items-end px-1.5 py-2" : "flex min-w-0 flex-1 items-end rounded-3xl border border-transparent bg-white px-3 py-2 focus-within:border-[#0B5C3F]/40 sm:px-4"}>
          {pendingAttachments.length ? <span className="w-full py-1 text-xs text-slate-500">{pendingAttachments.length} file{pendingAttachments.length===1?'':'s'} ready to send</span> : <textarea key={inputKey} ref={textareaRef} value={value} rows={1} dir="auto" maxLength={MAX_MESSAGE_LENGTH} placeholder="Type a message" aria-label="Type a message" onChange={e=>onChange(e.target.value.slice(0,MAX_MESSAGE_LENGTH))} onKeyDown={e=>{ if(showSlash && e.key==='Escape'){ e.preventDefault(); setSlashDismissed(value); return; } if(showSlash && (e.key==='Enter' || e.key==='Tab') && !e.shiftKey && !e.nativeEvent.isComposing){ e.preventDefault(); insertQuickReply(slashMatches[0]); return; } if(e.key==='Enter' && enterIsSend && !e.shiftKey && !e.nativeEvent.isComposing){ e.preventDefault(); void submit(); } }} className="block max-h-[100px] w-full resize-none bg-transparent text-[15px] leading-5 text-[#111B21] outline-none placeholder:text-[#667781]" />}
          {quickReplies && !editing && !pendingAttachments.length && <button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>{ setPickerOpen(false); setAttachSheetOpen(false); setQuickOpen(o=>!o); }} aria-label="Quick replies" aria-expanded={quickOpen} title="Quick replies" data-testid="quick-reply-button" className={`-my-1 -mr-1.5 ml-1 grid h-8 w-8 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-[#F0F2F5] ${quickOpen?'bg-[#E7F1EC] text-[#0B5C3F]':''}`}><Zap size={18}/></button>}
        </div>
        );
        const sideButton = <>
        {hasText && canTranslateDraft ? <button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>{ setPickerOpen(false); setTranslateOpen(o=>!o); }} aria-label="Translate before sending" aria-expanded={translateOpen} title="Translate before sending" data-testid="composer-translate" className={`${iconButton} ${translateOpen?'bg-[#E7F1EC] text-[#0B5C3F]':''}`}><Languages size={20}/></button>
        : !editing && <button type="button" onClick={()=>{ setPickerOpen(false); setAttachSheetOpen(false); setCameraOpen(true); }} aria-label="Camera" title="Camera" data-testid="composer-camera" className={`${iconButton} ${chatApp ? 'max-[339px]:hidden' : 'max-[399px]:hidden'}`} disabled={sending}><Camera size={chatApp ? 22 : 21} className={chatApp ? 'text-[#0B5C3F]' : undefined}/></button>}
        </>;
        const sendButton = <>
        {hasText || pendingAttachments.length ? <button type="submit" disabled={sending} aria-label={editing ? 'Save edit' : 'Send message'} className={`flex shrink-0 items-center justify-center rounded-full bg-[#0B5C3F] text-white hover:bg-[#094A33] disabled:opacity-60 ${chatApp ? 'ec-send-btn h-12 w-12' : 'h-10 w-10'}`}>{editing ? <Check size={20}/> : <SendHorizontal size={19}/>}</button>
        : editing ? null
        : <button type="button" onClick={startRecording} aria-label="Record a voice message" title="Voice message" className={`${chatApp ? 'ec-send-btn h-12 w-12' : 'h-10 w-10'} flex shrink-0 items-center justify-center rounded-full bg-[#0B5C3F] text-white hover:bg-[#094A33] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0B5C3F]/40 focus-visible:ring-offset-2`}><MicIcon size={20}/></button>}
        </>;
        return chatApp
          ? <div className="ec-composer-row flex min-w-0 items-end gap-2">
              <div className="flex min-w-0 flex-1 items-end rounded-[26px] bg-white px-1 py-0.5 shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] dark:bg-[#2A3942]" data-testid="composer-pill">{attachButton}{inputField}{emojiButton}{sideButton}</div>
              {sendButton}
            </div>
          : <div className="flex min-w-0 items-end gap-0.5 sm:gap-1">{emojiButton}{attachButton}{inputField}{sideButton}{sendButton}</div>;
      })()}
    </form>
  );
};

export const MessagesPage: React.FC<MessagesPageProps> = ({ initialUserId, onViewProfile, variant = 'page', listHeader, topBanner, listFooter, listTop, listScrollRef, listEnd }) => {
  const isMessenger = variant === 'messenger';
  const { user: currentUser } = useAuth();
  // Echat Live Connect: "Live now" on the chat rows of people / groups live right now (that I may watch).
  const livesNow = useLivesICanWatch(isMessenger);
  const liveHostIds = useMemo(() => new Set(livesNow.filter(live => live.host.id !== currentUser?.id).map(live => live.host.id)), [livesNow, currentUser?.id]);
  const liveGroupIds = useMemo(() => new Set(livesNow.flatMap(live => (live.source.kind === 'group' && live.host.id !== currentUser?.id ? [live.source.groupId] : []))), [livesNow, currentUser?.id]);
  const { startCall, isConnected, onDirectMessage, onDirectMessagesRead, onlineUserIds } = useSocket();
  const onlineSet = useMemo(() => new Set(onlineUserIds), [onlineUserIds]);
  // Last saved chats show instantly (and offline); the server list replaces them when it arrives.
  const [savedConversations, setConversations] = useState<DirectConversation[]>(() => currentUser ? readCachedConversations(currentUser.id) : []);
  const [selectedUserId, setSelectedUserId] = useState<string|null>(initialUserId);
  // Echat Chat groups: the list rows, the open group (also from a notification: ?group=…) and New group.
  const [groupRows, setGroupRows] = useState<GroupConversation[]>(() => currentUser ? readCachedGroups(currentUser.id) : []);
  const [selectedGroupId, setSelectedGroupId] = useState<string|null>(() => { try { const id = new URLSearchParams(window.location.search).get('group'); return id && /^[\w-]{1,80}$/.test(id) && !initialUserId ? id : null; } catch { return null; } });
  const selectedGroupIdRef = useRef(selectedGroupId);
  selectedGroupIdRef.current = selectedGroupId;
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [peopleWanted, setPeopleWanted] = useState(false);
  const [savedSelectedUser, setSelectedUser] = useState<User|null>(null);
  // Live names/photos in the chat list and chat header (update instantly when someone changes theirs).
  const liveChatProfiles = useLiveProfiles([...savedConversations.map(c => c.user.id), savedSelectedUser?.id]);
  const conversations = useMemo(() => savedConversations
    // The main app's Messages never lists "Message yourself" (the phone's saved list is shared with Echat Chat).
    .filter(c => isMessenger || (!c.self && c.user.id !== currentUser?.id))
    .map(c => liveChatProfiles[c.user.id] ? { ...c, user: withLive(c.user, liveChatProfiles[c.user.id]) as User } : c), [savedConversations, liveChatProfiles, isMessenger, currentUser?.id]);
  /** Echat Chat: the open chat is my own "Message yourself" chat. */
  const isSelfChat = isMessenger && Boolean(selectedUserId) && selectedUserId === currentUser?.id;
  const selfRow = isMessenger ? conversations.find(c => c.self || c.user.id === currentUser?.id) : undefined;
  const selectedUser = useMemo(() => savedSelectedUser && liveChatProfiles[savedSelectedUser.id] ? withLive(savedSelectedUser, liveChatProfiles[savedSelectedUser.id]) as User : savedSelectedUser, [savedSelectedUser, liveChatProfiles]);
  // Chat with EWORLD / E-Chat Admin: the E-Chat Assistant greeting shows at the top (closable).
  const [greetingClosed, setGreetingClosed] = useState<Record<string, boolean>>({});
  const showAssistantGreeting = Boolean(selectedUser && selectedUserId && selectedUser.id !== currentUser?.id && (selectedUser.autoAssistant || selectedUser.isOfficialDeveloper || ['developer', 'super_admin'].includes(selectedUser.role)) && !isTeamAccount(currentUser) && !greetingClosed[selectedUserId]);
  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [hasLoadedChat, setHasLoadedChat] = useState(false);
  // Slow networks: a chat opens with its newest messages; older ones load when asked ("Load earlier messages").
  const [olderOnServer, setOlderOnServer] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState('');
  // WhatsApp-style "… is typing" / "… is recording a voice message" (Firestore listener + socket).
  const activityChatId = currentUser?.id && selectedUserId ? dmChatId(currentUser.id, selectedUserId) : null;
  const partnerActivity = useChatActivity(activityChatId, currentUser?.id);
  // "Message yourself": nobody to tell that I'm typing.
  const activityReceivers = useMemo(() => (selectedUserId && selectedUserId !== currentUser?.id ? [selectedUserId] : []), [selectedUserId, currentUser?.id]);
  const myActivity = useActivitySender(activityChatId, currentUser ? { id: currentUser.id, name: currentUser.name } : null, activityReceivers);
  // Reply / edit / delete / clear chat (WhatsApp-style)
  const [replyTo, setReplyTo] = useState<DirectMessage|null>(null);
  const [editing, setEditing] = useState<DirectMessage|null>(null);
  const [actionFor, setActionFor] = useState<DirectMessage|null>(null);
  const translateAction = useTranslateAction(actionFor?._id, actionFor ? wordsOf(actionFor) : '', actionFor?.senderId === currentUser?.id);
  // Forward / Report a message (from the long-press menu).
  const [forwardFor, setForwardFor] = useState<DirectMessage|null>(null);
  const [reportFor, setReportFor] = useState<DirectMessage|null>(null);
  const [deleteFor, setDeleteFor] = useState<DirectMessage|null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  // Locked Chats (Advanced Security): hidden from the list; opened with the PIN / fingerprint.
  const advancedSecurity = useAdvanced(currentUser?.id);
  const lockedSet = useMemo(() => new Set(advancedSecurity?.lockedChats || []), [advancedSecurity]);
  const [, setLockTick] = useState(0);
  const chatLocked = Boolean(selectedUserId && lockedSet.has(selectedUserId) && !isLockedChatOpen(selectedUserId));
  const unlockChat = useCallback(async (partnerId: string) => {
    const answer = await requestPin({ title: 'Open locked chat', allowFingerprint: true, checkLocally: true });
    if (answer) { openLockedChatForNow(partnerId); setLockTick(tick => tick + 1); }
    return Boolean(answer);
  }, []);
  // Screenshot Block: on for this chat when the other person turned it on (or I did: ContentShield).
  useContentProtection(Boolean(selectedUser?.contentProtected) && !chatLocked, selectedUserId || '');
  useEffect(() => { setOpenChatPartner(chatLocked ? '' : selectedUserId || ''); return () => setOpenChatPartner(''); }, [selectedUserId, chatLocked]);
  // "Block screenshots in chats" (Echat Android app): the whole chats screen is secure while open; drawn once that is on.
  // Not known yet on this phone (new install / copy saved before the setting existed): protected until it is.
  const chatsSecure = useNativeSecure(advancedSecurity?.chatScreenshotBlock ?? true);
  const [clearOpen, setClearOpen] = useState(false);
  // Chat settings (3 dots): every one is saved on the account (see services/chatSettings + server/chatSettings).
  const { updateUser } = useAuth();
  const chatSettings = useChatSettings(currentUser?.id);
  const [chatSheet, setChatSheet] = useState<null | 'wallpaper' | 'mute' | 'disappearing' | 'settings'>(null);
  const [deleteChatOpen, setDeleteChatOpen] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);
  const [chatActionBusy, setChatActionBusy] = useState(false);
  /** Echat Chat: Export chat (the person this chat is with). */
  const [exportChatWith, setExportChatWith] = useState<{ id: string; name: string } | null>(null);
  const [chatActionError, setChatActionError] = useState('');
  // Pinned chats (top of the list, max 3) and Archived chats (hidden under "Archived"), saved on the account.
  const [showArchived, setShowArchived] = useState(false);
  // Echat Chat chat list: All · Unread · Favorites · Groups, and the Locked chats folder (only after the PIN).
  const [listFilter, setListFilter] = useState<'all' | 'unread' | 'favorites' | 'groups'>('all');
  const [showLocked, setShowLocked] = useState(false);
  const pinnedIds = chatSettings.pinned || [];
  const archivedIds = chatSettings.archived || [];
  const favoriteIds = chatSettings.favorites || [];
  const setChatFlag = async (kind: 'pin' | 'archive' | 'favorite', partnerId: string, on: boolean) => {
    if (!currentUser?.id) return;
    setChatMenuOpen(false);
    try { await saveChatSettings(currentUser.id, { [kind]: { partnerId, on } }); }
    catch (err) { setSendError(friendlyError(err, 'Could not save. Please try again.')); setMediaNotice(friendlyError(err, 'Could not save. Please try again.')); }
  };
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [searchIndex, setSearchIndex] = useState(0);
  // Disappearing messages: a message whose time is up leaves the screen even before the server sweep.
  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setClockNow(Date.now()), 30_000); return () => window.clearInterval(timer); }, []);
  const [clearBusy, setClearBusy] = useState(false);
  const [clearError, setClearError] = useState('');
  const [highlightId, setHighlightId] = useState<string|null>(null);
  const [focusSignal, setFocusSignal] = useState(0);
  const [loadingList, setLoadingList] = useState(() => !savedConversations.length);
  const [loadingChat, setLoadingChat] = useState(false);
  const [chatReloadKey, setChatReloadKey] = useState(0);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  // Upload progress now shows in the upload tray above the box (services/mediaSend.ts).
  const uploadStatus = '';
  const [mediaNotice, setMediaNotice] = useState('');
  const [isOnline, setIsOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  // Messages waiting in the offline queue for the open chat (shown under the chat with Pending / Sending / Failed).
  const queuedHere = useOutbox(currentUser?.id, selectedUserId || undefined);
  const [visibleViewportHeight, setVisibleViewportHeight] = useState(() => typeof window === 'undefined' ? 0 : window.visualViewport?.height || window.innerHeight);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [viewerIndex, setViewerIndex] = useState<number|null>(null);
  const [showContacts, setShowContacts] = useState(false);
  const [contacts, setContacts] = useState<User[]>([]);
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [query, setQuery] = useState('');

  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const hasInitialScrollRef = useRef(false);
  const loadingConversationsRef = useRef(false);
  const selectedUserIdRef = useRef(selectedUserId);
  selectedUserIdRef.current = selectedUserId;
  // The open private chat (like groups do): no pop-up / sound for messages in the chat already on screen.
  useEffect(() => {
    if (!selectedUserId) return;
    try { localStorage.setItem('echat_active_chat', selectedUserId); } catch { /* ignore */ }
    return () => { try { if (localStorage.getItem('echat_active_chat') === selectedUserId) localStorage.removeItem('echat_active_chat'); } catch { /* ignore */ } };
  }, [selectedUserId]);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  useEffect(() => {
    const update = () => setIsOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  useEffect(() => {
    const updateViewport = () => {
      const viewport = window.visualViewport;
      const height = viewport?.height || window.innerHeight;
      const focusedInput = document.activeElement instanceof HTMLElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName);
      setVisibleViewportHeight(height);
      setKeyboardOpen(Boolean(viewport && focusedInput && window.innerHeight - viewport.height > 120));
    };
    updateViewport();
    window.addEventListener('resize', updateViewport);
    window.visualViewport?.addEventListener('resize', updateViewport);
    window.visualViewport?.addEventListener('scroll', updateViewport);
    return () => {
      window.removeEventListener('resize', updateViewport);
      window.visualViewport?.removeEventListener('resize', updateViewport);
      window.visualViewport?.removeEventListener('scroll', updateViewport);
    };
  }, []);

  useEffect(() => { if (currentUser?.id && savedConversations.length) saveCachedConversations(currentUser.id, savedConversations); }, [currentUser?.id, savedConversations]);
  useEffect(() => { if (currentUser?.id) saveCachedGroups(currentUser.id, groupRows); }, [currentUser?.id, groupRows]);
  // A queued message reached the server: the real message replaces the queued bubble, and the chat list moves.
  useEffect(() => onQueuedMessageSent((item, message) => {
    if (item.uid !== currentUser?.id) return;
    if (selectedUserIdRef.current === item.partnerId) setMessages(previous => dedupeMessages([...previous, message]));
    setConversations(previous => {
      const existing = previous.find(row => row.user.id === item.partnerId);
      if (!existing) return previous;
      return [{ ...existing, lastMessage: message }, ...previous.filter(row => row.user.id !== item.partnerId)];
    });
  }), [currentUser?.id]);
  useEffect(() => {
    if (!currentUser?.id || !selectedUserId || !hasLoadedChat) return;
    // Only this chat's messages (right after switching chats the previous chat's list is still in state).
    const rows = messages.filter(m => (m.senderId === selectedUserId || m.receiverId === selectedUserId) && !isSendingMessage(m));
    if (rows.length) saveCachedMessages(currentUser.id, selectedUserId, rows);
  }, [currentUser?.id, selectedUserId, hasLoadedChat, messages]);

  const loadConversations = useCallback(async (): Promise<boolean> => {
    if (loadingConversationsRef.current) return true;
    loadingConversationsRef.current = true;
    try {
      // Always the server's latest list (never the short read cache): new messages, previews and times.
      invalidateApiReadCache('dm:conversations', currentUser?.id);
      // Groups load beside private chats (a problem with one never hides the other).
      void api.getChatGroups().then(rows => setGroupRows(rows.map(row => row.group.id === selectedGroupIdRef.current ? { ...row, unreadCount: 0 } : row))).catch(error => console.warn('[Groups] list request failed', error));
      // "You (Message yourself)" is an Echat Chat chat only.
      setConversations(await api.getDmConversations(currentUser?.id, { includeSelf: isMessenger }));
      return true;
    } catch (error) {
      console.warn('[DM] Background conversation-list request failed', error);
      return false;
    } finally {
      setLoadingList(false);
      loadingConversationsRef.current = false;
    }
  }, [currentUser?.id, isMessenger]);

  useEffect(() => {
    if (!isOnline) { setLoadingList(false); return; }
    void loadConversations();
  }, [loadConversations, isOnline]);

  useEffect(() => {
    if (!currentUser?.id) return;
    const unsubscribeMessage = onDirectMessage(({ message, partner }) => {
      const partnerId = message.senderId === currentUser.id ? message.receiverId : message.senderId;
      // "Message yourself" (saved in Echat Chat) never shows in the main app's Messages.
      if (!isMessenger && partnerId === currentUser.id) return;
      const isIncoming = message.senderId !== currentUser.id;
      const isSelected = selectedUserIdRef.current === partnerId;
      const isVisible = !document.hidden;
      if (isSelected) {
        // My own message coming back live replaces its "sending" copy (no double bubble).
        setMessages(previous => dedupeMessages([...previous.filter(item => !(isSendingMessage(item) && item.senderId === message.senderId && item.text === message.text)), message]));
        setHasLoadedChat(true);
        if (isIncoming && isVisible) {
          void api.markDmRead(partnerId, currentUser.id).then(() => {
            setConversations(previous => previous.map(item => item.user.id === partnerId ? { ...item, unreadCount: 0 } : item));
          }).catch(error => console.warn('[DM] Could not mark messages read:', error));
        }
      }
      invalidateApiReadCache('dm:conversations', currentUser.id);
      invalidateApiReadCache(`dm:conversation:${partnerId}`, currentUser.id);
      setConversations(previous => {
        const existing = previous.find(item => item.user.id === partnerId);
        const updated: DirectConversation = existing
          ? {
              ...existing,
              lastMessage: message,
              unreadCount: isIncoming ? existing.unreadCount + (isSelected && isVisible ? 0 : 1) : existing.unreadCount
            }
          : { user: partner, lastMessage: message, unreadCount: isIncoming && !(isSelected && isVisible) ? 1 : 0 };
        return [updated, ...previous.filter(item => item.user.id !== partnerId)].sort((a, b) => b.lastMessage.createdAt - a.lastMessage.createdAt);
      });
    });
    const unsubscribeRead = onDirectMessagesRead(({ readerId, senderId, readAt }) => {
      if (readerId !== selectedUserIdRef.current || senderId !== currentUser.id) return;
      invalidateApiReadCache('dm:conversations', currentUser.id);
      invalidateApiReadCache(`dm:conversation:${readerId}`, currentUser.id);
      setMessages(previous => previous.map(message =>
        message.senderId === currentUser.id && message.receiverId === readerId && message.readAt === null
          ? { ...message, readAt }
          : message
      ));
      setConversations(previous => previous.map(item => item.user.id === readerId ? { ...item, unreadCount: 0 } : item));
    });
    const markVisibleConversationRead = () => {
      const partnerId = selectedUserIdRef.current;
      if (document.hidden || !partnerId) return;
      const hasUnread = messagesRef.current.some(message =>
        message.senderId === partnerId && message.receiverId === currentUser.id && !message.readAt
      );
      if (!hasUnread) return;
      void api.markDmRead(partnerId, currentUser.id).then(() => {
        setMessages(previous => previous.map(message =>
          message.senderId === partnerId && message.receiverId === currentUser.id && !message.readAt
            ? { ...message, readAt: Date.now() }
            : message
        ));
        setConversations(previous => previous.map(item => item.user.id === partnerId ? { ...item, unreadCount: 0 } : item));
      }).catch(error => console.warn('[DM] Could not mark messages read:', error));
    };
    document.addEventListener('visibilitychange', markVisibleConversationRead);
    return () => {
      unsubscribeMessage();
      unsubscribeRead();
      document.removeEventListener('visibilitychange', markVisibleConversationRead);
    };
  }, [currentUser?.id, onDirectMessage, onDirectMessagesRead, isMessenger]);

  // Groups, live: new messages move the group up (unread +1 unless it is open), changes, removed.
  useEffect(() => {
    const onGroup = (event: Event) => {
      const data = (event as CustomEvent<{ type: string; groupId?: string; message?: GroupMessage; group?: ChatGroupView }>).detail;
      if (!data) return;
      if (data.type === 'chat_group_message' && data.message && data.groupId) {
        const message = data.message; const id = data.groupId;
        const counts = message.senderId !== currentUser?.id && !message.system && !(selectedGroupIdRef.current === id && !document.hidden);
        setGroupRows(previous => {
          const existing = previous.find(row => row.group.id === id);
          if (!existing) { void loadConversations(); return previous; }
          return [{ ...existing, lastMessage: message, unreadCount: existing.unreadCount + (counts ? 1 : 0) }, ...previous.filter(row => row.group.id !== id)];
        });
      } else if (data.type === 'chat_group_updated' && data.group) {
        const group = data.group;
        setGroupRows(previous => previous.some(row => row.group.id === group.id) ? previous.map(row => row.group.id === group.id ? { ...row, group } : row) : [{ group, lastMessage: null, unreadCount: 0 }, ...previous]);
      } else if (data.type === 'chat_group_removed' && data.groupId) {
        const id = data.groupId;
        setGroupRows(previous => previous.filter(row => row.group.id !== id));
      }
    };
    window.addEventListener('echat:chat-group', onGroup);
    return () => window.removeEventListener('echat:chat-group', onGroup);
  }, [currentUser?.id, loadConversations]);

  const wantContacts = createGroupOpen || peopleWanted || showContacts || (Boolean(forwardFor) && contacts.length === 0) || (query.trim().length > 0 && contacts.length === 0);
  useEffect(()=>{ if(!wantContacts) return; let alive=true; setLoadingContacts(true); void api.getUsers().then(u=>{ if(alive) setContacts(u.filter(c=>c.id!==currentUser?.id)); }).catch(()=>{ if(alive) setMediaNotice('Could not load contacts. Please try again.'); }).finally(()=>{ if(alive) setLoadingContacts(false); }); return ()=>{alive=false;}; },[wantContacts, currentUser?.id]);
  useEffect(()=>{ setSelectedUserId(initialUserId); },[initialUserId]);
  // New-message pop-up tapped (Settings > Notifications > Pop-up): open that chat or group.
  useEffect(()=>{ const onOpen=(event:Event)=>{ const want=(event as CustomEvent<{userId?:string;groupId?:string}>).detail||{}; if(want.groupId){ setSelectedUserId(null); setSelectedGroupId(want.groupId); setShowContacts(false); } else if(want.userId){ setSelectedGroupId(null); setSelectedUserId(want.userId); setShowContacts(false); } }; window.addEventListener(OPEN_CHAT_EVENT,onOpen); return ()=>window.removeEventListener(OPEN_CHAT_EVENT,onOpen); },[]);
  // Marketplace offer answered: reload the open chat so the new card shows even without the live connection.
  useEffect(()=>{ const onRefresh=(event:Event)=>{ if((event as CustomEvent<string>).detail===selectedUserIdRef.current) setChatReloadKey(key=>key+1); }; window.addEventListener('echat:dm-refresh',onRefresh); return ()=>window.removeEventListener('echat:dm-refresh',onRefresh); },[]);

  useEffect(() => {
    let alive = true;
    if (!selectedUserId) {
      setSelectedUser(null);
      setMessages([]);
      setHasLoadedChat(false);
      setLoadingChat(false);
      setSendError('');
      return () => { alive = false; };
    }
    const cached = currentUser?.id ? readCachedMessages(currentUser.id, selectedUserId) : [];
    setMessages(cached);
    setHasLoadedChat(cached.length > 0);
    setLoadingChat(true);
    setSendError('');
    isNearBottomRef.current = true;
    hasInitialScrollRef.current = false;
    const knownUser = conversations.find(item => item.user.id === selectedUserId)?.user;
    if (knownUser) setSelectedUser(knownUser);
    else if (currentUser && selectedUserId === currentUser.id) setSelectedUser(currentUser); // "Message yourself", nothing saved yet
    else if (selectedUser?.id !== selectedUserId) {
      setSelectedUser(null);
      if (selectedUserId !== currentUser?.id) {
        void api.getUserProfile(selectedUserId)
          .then(profile => { if(alive) setSelectedUser(profile.user); })
          .catch(() => { if(alive) setMediaNotice('Could not load this person’s profile.'); });
      }
    }
    return () => { alive = false; };
  // The selected conversation is reset only when its id changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedUserId, currentUser?.id]);

  useEffect(() => {
    if (!selectedUserId) return;
    let alive = true;
    if (!isOnline) { setLoadingChat(false); return () => { alive = false; }; }
    setLoadingChat(true);
    // Opening a chat always loads the latest messages from the server (never a cached copy), so the
    // messages that made the badge are there at once.
    invalidateApiReadCache(`dm:conversation:${selectedUserId}`, currentUser?.id);
    setOlderOnServer(false);
    void api.getDmPage(selectedUserId, { limit: CHAT_PAGE }, currentUser?.id).then(({ messages: rows, hasMore }) => {
      if (!alive) return;
      setOlderOnServer(hasMore);
      const next = dedupeMessages(rows);
      setMessages(previous => messagesAreEqual(previous, next) ? previous : next);
      setHasLoadedChat(true);
      const hasUnread = Boolean(currentUser?.id) && rows.some(message =>
        message.senderId === selectedUserId && message.receiverId === currentUser?.id && !message.readAt
      );
      if (hasUnread && !document.hidden) {
        // Chat opened (also from a notification / push): badge drops now, server marks all read.
        clearUnreadMessages(rows.filter(message => message.senderId === selectedUserId && message.receiverId === currentUser?.id && !message.readAt).length);
        setConversations(previous => previous.map(item => item.user.id === selectedUserId ? { ...item, unreadCount: 0 } : item));
        void api.markDmRead(selectedUserId, currentUser?.id).then(() => {
          setConversations(previous => previous.map(item => item.user.id === selectedUserId ? { ...item, unreadCount: 0 } : item));
        }).catch(error => console.warn('[DM] Could not mark messages read:', error));
      }
    }).catch(() => {
      if (alive) setSendError('Could not load messages. Please check your connection and try again.');
    }).finally(() => {
      if (alive) setLoadingChat(false);
    });
    return () => { alive = false; };
  }, [selectedUserId, currentUser?.id, isOnline, chatReloadKey]);

  /**
   * Catch-up (Facebook style, never "refresh to see it"): new messages normally arrive live over the
   * socket; if one was missed (connection dropped, phone asleep, app in the background) the open chat and
   * the inbox are re-read from the server: every 3 s while the live connection is down, every 15 s as a
   * safety net, and at once when the app comes back, the connection returns or the unread count goes up.
   */
  /** "Load earlier messages": the page before the oldest one shown; the screen stays where it was. */
  const loadOlderMessages = async () => {
    const partnerId = selectedUserIdRef.current;
    if (!partnerId || !currentUser?.id || loadingOlder) return;
    const oldest = messages.filter(message => !String(message._id).startsWith('temp')).reduce((min, message) => Math.min(min, Number(message.createdAt) || Infinity), Infinity);
    if (!Number.isFinite(oldest)) return;
    setLoadingOlder(true);
    const box = messagesContainerRef.current;
    const fromBottom = box ? box.scrollHeight - box.scrollTop : 0;
    try {
      const page = await api.getDmPage(partnerId, { limit: CHAT_PAGE, before: oldest }, currentUser.id);
      if (selectedUserIdRef.current !== partnerId) return;
      setOlderOnServer(page.hasMore);
      isNearBottomRef.current = false;
      setMessages(previous => dedupeMessages([...page.messages, ...previous]));
      window.requestAnimationFrame(() => { const c = messagesContainerRef.current; if (c) c.scrollTop = c.scrollHeight - fromBottom; });
    } catch { setSendError('Could not load earlier messages. Please try again.'); }
    finally { setLoadingOlder(false); }
  };
  const syncChatNow = useCallback(async () => {
    const partnerId = selectedUserIdRef.current;
    if (!currentUser?.id || !partnerId || document.hidden || !navigator.onLine) return;
    invalidateApiReadCache(`dm:conversation:${partnerId}`, currentUser.id);
    try {
      // Only the newest page: on a slow network the whole chat is never downloaded again.
      const page = await api.getDmPage(partnerId, { limit: CHAT_PAGE }, currentUser.id);
      const rows = dedupeMessages(page.messages);
      if (selectedUserIdRef.current !== partnerId) return;
      // Keep messages still being sent (not on the server yet) and older pages already loaded; add everything new.
      setMessages(previous => {
        const oldestInPage = page.hasMore && rows.length ? Math.min(...rows.map(row => Number(row.createdAt) || 0)) : -Infinity;
        const older = previous.filter(message => !String(message._id).startsWith('temp') && Number(message.createdAt) < oldestInPage);
        const pending = previous.filter(message => String(message._id).startsWith('temp') && !rows.some(row => row._id === message._id));
        const next = dedupeMessages([...older, ...rows, ...pending]);
        return messagesAreEqual(previous, next) ? previous : next;
      });
      setHasLoadedChat(true);
      const unread = rows.filter(message => message.senderId === partnerId && message.receiverId === currentUser.id && !message.readAt);
      if (unread.length) {
        clearUnreadMessages(unread.length);
        setConversations(previous => previous.map(item => item.user.id === partnerId ? { ...item, unreadCount: 0 } : item));
        void api.markDmRead(partnerId, currentUser.id).catch(() => {});
      }
    } catch { /* next round */ }
  }, [currentUser?.id]);
  const syncAllNow = useCallback(() => { void loadConversations(); void syncChatNow(); }, [loadConversations, syncChatNow]);
  useEffect(() => {
    if (!currentUser?.id) return;
    // Live connection up: new messages arrive over it, so the safety-net check is rare (saves data on slow
    // networks). Down: check more often. No internet: no checks at all (navigator.onLine).
    const chatTimer = window.setInterval(() => { if (!document.hidden && navigator.onLine) void syncChatNow(); }, isConnected ? 45000 : 6000);
    const listTimer = window.setInterval(() => { if (!document.hidden && navigator.onLine) void loadConversations(); }, isConnected ? 60000 : 10000);
    const onVisible = () => { if (!document.hidden) syncAllNow(); };
    let lastUnread = -1;
    const onUnread = (event: Event) => {
      const count = Number((event as CustomEvent<{ messages?: number }>).detail?.messages || 0);
      if (count > lastUnread && lastUnread !== -1) syncAllNow();
      lastUnread = count;
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', syncAllNow);
    window.addEventListener('echat:unread', onUnread);
    return () => {
      window.clearInterval(chatTimer); window.clearInterval(listTimer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', syncAllNow);
      window.removeEventListener('echat:unread', onUnread);
    };
  }, [currentUser?.id, isConnected, syncChatNow, loadConversations, syncAllNow]);
  // The live connection just came back: fetch anything sent while it was down.
  // Echat Chat: "Connecting…" only when the connection is really down for a few seconds (not on every open).
  const [showConnecting, setShowConnecting] = useState(false);
  useEffect(() => {
    if (isConnected) { setShowConnecting(false); return; }
    const timer = window.setTimeout(() => setShowConnecting(true), 3000);
    return () => window.clearTimeout(timer);
  }, [isConnected]);
  const wasConnectedRef = useRef(isConnected);
  useEffect(() => { if (isConnected && !wasConnectedRef.current) syncAllNow(); wasConnectedRef.current = isConnected; }, [isConnected, syncAllNow]);

  // Switching chats: drop any reply / edit / menus from the previous chat.
  useEffect(() => { setReplyTo(null); setEditing(null); setActionFor(null); setDeleteFor(null); setChatMenuOpen(false); setClearOpen(false); }, [selectedUserId]);

  // Edits / deletes / clears from either phone arrive live over the socket.
  useEffect(() => {
    const onChange = (event: Event) => {
      const data = (event as CustomEvent<{ type: string; message?: DirectMessage; id?: string; partnerId?: string }>).detail;
      if (!data) return;
      if (data.type === 'direct_message_updated' && data.message) {
        const updated = data.message;
        setMessages(p => p.map(m => m._id === updated._id ? updated : m));
        setConversations(p => p.map(c => c.lastMessage._id === updated._id ? { ...c, lastMessage: updated } : c));
        if (updated.deletedForEveryone) { setReplyTo(r => r?._id === updated._id ? null : r); setEditing(e => { if (e?._id === updated._id) { setDraft(''); return null; } return e; }); }
        const partnerId = updated.senderId === currentUser?.id ? updated.receiverId : updated.senderId;
        invalidateApiReadCache(`dm:conversation:${partnerId}`, currentUser?.id);
      } else if (data.type === 'direct_message_hidden' && data.id) {
        setMessages(p => p.filter(m => m._id !== data.id));
        invalidateApiReadCache('dm:conversations', currentUser?.id);
        void loadConversations();
      } else if (data.type === 'dm_chat_cleared' && data.partnerId) {
        if (data.partnerId === selectedUserIdRef.current) setMessages([]);
        invalidateApiReadCache('dm:conversations', currentUser?.id);
        invalidateApiReadCache(`dm:conversation:${data.partnerId}`, currentUser?.id);
        void loadConversations();
      }
    };
    window.addEventListener('echat:dm-change', onChange);
    return () => window.removeEventListener('echat:dm-change', onChange);
  }, [currentUser?.id, loadConversations]);
  // Echat Chat: "Ama stopped sharing live location" in the open chat.
  useEffect(() => {
    const onStopped = (event: Event) => {
      const data = (event as CustomEvent<{ chatId?: string; senderName?: string }>).detail;
      if (data?.chatId && data.chatId === selectedUserIdRef.current) setMediaNotice(`${data.senderName || 'Someone'} stopped sharing live location`);
    };
    window.addEventListener('echat:live-location-stopped', onStopped);
    return () => window.removeEventListener('echat:live-location-stopped', onStopped);
  }, []);

  const sortedMessages = useMemo(()=>messages.filter(m=>!(m.text||'').startsWith('[SIGNAL]') && !(m.expiresAt && m.expiresAt<=clockNow)).slice().sort((a,b)=>a.createdAt-b.createdAt),[messages, clockNow]);
  // ---- Chat settings for the open chat ----
  const partnerKey = selectedUserId || '';
  const chatWallpaper = wallpaperFor(chatSettings, partnerKey);
  const chatMuted = Boolean(partnerKey) && isChatMuted(chatSettings, partnerKey);
  // This chat's own timer, else the default timer from Advanced Security (what the server applies to my messages).
  const disappearSeconds = chatSettings.disappearing?.[partnerKey] !== undefined ? Number(chatSettings.disappearing[partnerKey] || 0) : Number(advancedSecurity?.defaultTimer || 0);
  const chatFont = chatSettings.fontSize || 'medium';
  const iBlocked = Boolean(partnerKey && currentUser?.blockedUsers?.includes(partnerKey));
  // Search in chat: every message in this chat whose words match, newest last (like WhatsApp's up / down).
  const searchMatches = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!searchOpen || q.length < 1) return [] as string[];
    return sortedMessages.filter(m => !m.deletedForEveryone && !/^(\[|data:|__echat_)/.test(m.text || '') && (m.text || '').toLowerCase().includes(q)).map(m => m._id);
  }, [searchOpen, searchText, sortedMessages]);
  useEffect(() => { setSearchIndex(searchMatches.length ? searchMatches.length - 1 : 0); }, [searchMatches.length, searchText]);
  useEffect(() => { const id = searchMatches[searchIndex]; if (id) window.setTimeout(() => scrollToMessage(id), 30); }, [searchIndex, searchMatches]);
  useEffect(() => { setSearchOpen(false); setSearchText(''); setChatSheet(null); }, [selectedUserId]);
  useBackButton(searchOpen, () => { setSearchOpen(false); setSearchText(''); }, 'dm-search');
  // Search covers the whole chat: on opening it, the older messages not loaded yet are loaded once.
  useEffect(() => {
    if (!searchOpen || !olderOnServer || !selectedUserId || !currentUser?.id) return;
    let alive = true;
    const partnerId = selectedUserId;
    invalidateApiReadCache(`dm:conversation:${partnerId}`, currentUser.id);
    void api.getDmConversation(partnerId, currentUser.id).then(rows => {
      if (!alive || selectedUserIdRef.current !== partnerId) return;
      setOlderOnServer(false);
      setMessages(previous => dedupeMessages([...rows, ...previous.filter(message => String(message._id).startsWith('temp'))]));
    }).catch(() => {});
    return () => { alive = false; };
  }, [searchOpen, olderOnServer, selectedUserId, currentUser?.id]);
  // Live: expired disappearing messages, and a chat deleted on another phone.
  useEffect(() => {
    const onExpired = (event: Event) => { const ids = (event as CustomEvent<string[]>).detail || []; setMessages(p => p.filter(m => !ids.includes(m._id))); void loadConversations(); };
    const onDeleted = (event: Event) => { const partnerId = (event as CustomEvent<string>).detail; setConversations(list => list.filter(item => item.user.id !== partnerId)); if (partnerId === selectedUserIdRef.current) { setMessages([]); setSelectedUserId(null); } };
    // Settings > Chats: Archive / Clear / Delete all chats: load the list again.
    const onAll = () => { void loadConversations(); };
    window.addEventListener('echat:messages-expired', onExpired);
    window.addEventListener('echat:chat-deleted', onDeleted);
    window.addEventListener('echat:chats-changed', onAll);
    return () => { window.removeEventListener('echat:messages-expired', onExpired); window.removeEventListener('echat:chat-deleted', onDeleted); window.removeEventListener('echat:chats-changed', onAll); };
  }, [loadConversations]);
  const openChatAction = (action: 'contact' | 'media' | 'search' | 'mute' | 'wallpaper' | 'disappearing' | 'settings' | 'clear' | 'delete' | 'block') => {
    setChatMenuOpen(false); setChatActionError('');
    if (action === 'contact' && selectedUser) { if (isMessenger) setContactInfoOpen(true); else onViewProfile(selectedUser.id); }
    else if (action === 'media') setLibraryOpen(true);
    else if (action === 'search') { setSearchOpen(true); setSearchText(''); }
    else if (action === 'clear') { setClearError(''); setClearOpen(true); }
    else if (action === 'delete') setDeleteChatOpen(true);
    else if (action === 'block') { if (iBlocked) void toggleBlock(false); else setBlockOpen(true); }
    else setChatSheet(action as 'mute' | 'wallpaper' | 'disappearing' | 'settings');
  };
  const confirmDeleteChat = async () => {
    if (!selectedUserId) return;
    const partnerId = selectedUserId;
    setChatActionBusy(true); setChatActionError('');
    try {
      await api.deleteDmChat(partnerId);
      if (currentUser?.id) saveCachedMessages(currentUser.id, partnerId, []);
      setMessages([]); setDeleteChatOpen(false); setConversations(list => list.filter(item => item.user.id !== partnerId)); setSelectedUserId(null); setMediaNotice('Chat deleted');
    } catch (err) { setChatActionError(friendlyError(err, 'Could not delete this chat. Try again.')); }
    finally { setChatActionBusy(false); }
  };
  /** Lock chat: hidden from the chat list, opened with the PIN / fingerprint. Removing the lock needs the PIN. */
  const toggleChatLock = async () => {
    if (!selectedUserId || !currentUser) return;
    setChatMenuOpen(false); setChatActionError('');
    const locking = !lockedSet.has(selectedUserId);
    let pin: string | undefined;
    if (!locking) { const answer = await requestPin({ title: 'Enter your PIN to remove the lock' }); if (!answer?.pin) return; pin = answer.pin; }
    try {
      const view = await api.advancedSetting(locking ? 'lockChat' : 'unlockChat', selectedUserId, pin);
      saveAdvanced(currentUser.id, view.advanced);
      if (locking) openLockedChatForNow(selectedUserId);
      setMediaNotice(locking ? 'Chat locked. It is hidden from your chats. Open it from Settings > Security & Privacy > Advanced Security > Locked Chats.' : 'Chat lock removed');
    } catch (err) { setMediaNotice(friendlyError(err, 'Could not change the chat lock. Try again.')); }
  };
  const toggleBlock = async (blocked: boolean) => {
    if (!selectedUserId || !currentUser) return;
    setChatActionBusy(true); setChatActionError('');
    try {
      const blockedUsers = await api.setBlocked(selectedUserId, blocked);
      updateUser({ ...currentUser, blockedUsers });
      setBlockOpen(false); setMediaNotice(blocked ? `You blocked ${selectedUser?.name || 'this person'}` : `${selectedUser?.name || 'This person'} is unblocked`);
    } catch (err) { setChatActionError(friendlyError(err, blocked ? 'Could not block. Try again.' : 'Could not unblock. Try again.')); }
    finally { setChatActionBusy(false); }
  };
  // Marketplace chat: the latest product talked about is pinned under the header.
  const chatMarket = useMemo(()=>{ for(let i=sortedMessages.length-1;i>=0;i--){ const card=marketCardOf(sortedMessages[i].text||''); if(card&&(card.type==='listing'||card.type==='offer')) return { listingId: card.listingId, title: card.title, price: card.price, photo: card.photo }; } return null; },[sortedMessages]);
  const marketCardCount = useMemo(()=>sortedMessages.filter(m=>/^\[(OFFER|PAYMENT)/.test(m.text||'')).length,[sortedMessages]);
  useEffect(()=>{ if(marketCardCount) { void refreshOffers(); void refreshPayments(); } },[marketCardCount]);
  const mediaItems = useMemo(
    () => sortedMessages.flatMap(getMessageAttachments).filter((item):item is ChatMediaItem=>item.kind==='image'||item.kind==='video'),
    [sortedMessages]
  );
  useLayoutEffect(()=>{ if(!sortedMessages.length||!isNearBottomRef.current)return; const c=messagesContainerRef.current; if(c){ c.scrollTo({top:c.scrollHeight,behavior:hasInitialScrollRef.current?'smooth':'auto'}); hasInitialScrollRef.current=true; } },[sortedMessages]);
  useEffect(()=>{ if(!mediaNotice)return; const timer=window.setTimeout(()=>setMediaNotice(''),2500); return()=>window.clearTimeout(timer); },[mediaNotice]);

  const updateConversationPreview = (message: DirectMessage, partner = selectedUser) => {
    if (!partner) return;
    setConversations(previous => {
      const existing = previous.find(item => item.user.id === partner.id);
      const updated: DirectConversation = { user: partner, lastMessage: message, unreadCount: existing?.unreadCount || 0 };
      return [updated, ...previous.filter(item => item.user.id !== partner.id)].sort((a, b) => b.lastMessage.createdAt - a.lastMessage.createdAt);
    });
  };
  const saveEdit = async () => {
    const target=editing; const text=draft.trim();
    if(!target||!text||sending) return;
    if(text===target.text){ setEditing(null); setDraft(''); return; }
    setSending(true); setSendError('');
    try{ const updated=await api.editDm(target._id,text); setMessages(p=>p.map(m=>m._id===updated._id?updated:m)); setConversations(p=>p.map(c=>c.lastMessage._id===updated._id?{...c,lastMessage:updated}:c)); setEditing(null); setDraft(''); }
    catch(err){ setSendError(friendlyError(err, 'Could not edit this message.')); }
    finally{ setSending(false); }
  };
  // Sending: the box empties at once (Send button and Enter). If the server refuses, the text comes
  // back so nothing is lost, with "Failed to send, tap to retry". sendingRef blocks double taps.
  const sendingRef = useRef(false);
  const [failedSend, setFailedSend] = useState(false);
  /** No internet, or the connection broke on the way (not a "no" from the server): the queue sends it later. */
  // 409: the same message is already on its way (a double send): the queue finds it saved and stops.
  const isConnectionProblem = (err: unknown) => { const status=(err as {status?:number})?.status; return !navigator.onLine || !status || status>=500 || status===408 || status===409 || status===429; };
  const queueForLater = (clientId:string, text:string, reply:DirectMessage|null, card?:QueuedCard, cardPhoto?:Blob) => {
    if(!currentUser?.id||!selectedUserId) return;
    // A shared Echat contact is only an id in the card: the waiting bubble shows the person's name.
    const contactName = card && 'contact' in card && card.contact.kind==='echat' ? forwardPeople.find(person=>person.id===(card.contact as {userId:string}).userId)?.name : undefined;
    void enqueueMessage({ id:clientId, uid:currentUser.id, partnerId:selectedUserId, partnerName:selectedUser?.name||'', text, ...(card?{card, ...(contactName?{preview:`Contact: ${contactName}`}:{}), ...(cardPhoto?{cardPhoto}:{})}:{}),
      ...(reply?{ replyToId:reply._id, replyTo:{ id:reply._id, senderId:reply.senderId, senderName:reply.senderId===currentUser.id?(currentUser.name||''):(selectedUser?.name||''), preview:messagePreview(reply) } }:{}) });
    isNearBottomRef.current=true;
  };
  const send = async () => {
    if(editing){ await saveEdit(); return; }
    const text=draft.trim();
    if(!selectedUserId||!text||sendingRef.current) return;
    const reply=replyTo;
    const clientId=newClientId();
    // Offline: straight into the queue (Pending), sent when the internet is back.
    if(!navigator.onLine){ setDraft(''); setReplyTo(null); setSendError(''); setFailedSend(false); queueForLater(clientId,text,reply); return; }
    sendingRef.current=true;
    setDraft(''); setReplyTo(null); setSending(true); setSendError(''); setFailedSend(false);
    // Shown at once (Facebook / WhatsApp style) with a clock; swapped for the saved message when the server answers.
    const tempId=`temp_${Date.now()}_${Math.random().toString(36).slice(2,7)}`;
    const shown:DirectMessage={ _id:tempId, senderId:currentUser?.id||'', receiverId:selectedUserId, text, createdAt:Date.now(), readAt:null,
      ...(reply?{ replyTo:{ id:reply._id, senderId:reply.senderId, senderName:reply.senderId===currentUser?.id?(currentUser?.name||''):(selectedUser?.name||''), preview:messagePreview(reply) } }:{}) } as DirectMessage;
    isNearBottomRef.current=true; setMessages(p=>[...p,shown]); updateConversationPreview(shown);
    try{
      const sent=await api.sendDm(selectedUserId,text,undefined,currentUser?.id,reply?._id,clientId);
      setMessages(p=>dedupeMessages([...p.filter(m=>m._id!==tempId),sent])); updateConversationPreview(sent);
    }catch(err){
      setMessages(p=>p.filter(m=>m._id!==tempId));
      // The connection broke: keep it in the queue (same clientId, so it is never saved twice).
      if(isConnectionProblem(err)){ noteIssue({ feature:'chat-dm', op:'send', category:categoryOf(err), status:(err as {status?:number})?.status, opId:clientId, attempts:1, outcome:'queued' }); queueForLater(clientId,text,reply); return; }
      console.error('[DM] User send failed',err);
      noteIssue({ feature:'chat-dm', op:'send', category:categoryOf(err), status:(err as {status?:number})?.status, opId:clientId, attempts:1, outcome:'refused' });
      setDraft(current=>current.trim()?current:text); setReplyTo(current=>current||reply);
      const sendMessage = err instanceof Error ? err.message : '';
      if (/can't message this person/i.test(sendMessage)) { setSendError("You can't message this person."); setFailedSend(false); }
      else if (/accepting messages|only accepts messages/i.test(sendMessage)) { setSendError(sendMessage); setFailedSend(false); }
      // The server said no for a reason the person can act on (too long, not found…): say it plainly.
      else { const reason = friendlyError(err, 'Failed to send, tap to retry'); setSendError(reason); setFailedSend(reason==='Failed to send, tap to retry'); }
    }finally{ sendingRef.current=false; setSending(false); }
  };
  // Voice notes and camera photos (WhatsApp style): straight into the message queue. The note shows at once
  // with a clock, is kept on this phone until the server has it (a lost connection or a refresh loses
  // nothing), is sent in the background (a long note is uploaded first) and can never arrive twice (one clientId).
  const sendMedia = async (text:string):Promise<boolean> => {
    if(!selectedUserId) return false;
    queueForLater(newClientId(),text,replyTo); setReplyTo(null); setSendError('');
    return true;
  };
  /** React (or take back / change my reaction): shown at once, put back if the server says no. */
  const reactTo = async (m:DirectMessage, emoji:string|null) => {
    if(!currentUser?.id) return;
    const before = m.reactions;
    const next = { ...(m.reactions || {}) };
    if(emoji) next[currentUser.id]=emoji; else delete next[currentUser.id];
    setMessages(p=>p.map(x=>x._id===m._id?{...x,reactions:Object.keys(next).length?next:undefined}:x));
    try{ const updated=await api.reactDm(m._id,emoji); setMessages(p=>p.map(x=>x._id===updated._id?updated:x)); }
    catch(err){ setMessages(p=>p.map(x=>x._id===m._id?{...x,reactions:before}:x)); setSendError(friendlyError(err,'Could not react. Please try again.')); }
  };
  const canReact = (m:DirectMessage) => !isSendingMessage(m) && !m.deletedForEveryone && !String(m._id).startsWith('msg_');
  /** Forward: real messages only (not view once, Marketplace cards, calls or deleted ones). */
  /** Forward: real messages only (never a live location: that would pass on someone's position). Polls go as a new poll. */
  const canForward = (m:DirectMessage) => !isSendingMessage(m) && !m.deletedForEveryone && !m.viewOnce && !marketCardOf(m.text||'') && !/^(\[CALL\]|\[SIGNAL\]|__echat_missed_call__)/.test(m.text||'') && (m.location ? !m.location.live && typeof m.location.lat==='number' : m.contact ? Boolean(contactAsDraft(m.contact)) : Boolean(m.text||m.attachments?.length||m.poll));
  const forwardTo = async (m:DirectMessage, person:User) => {
    if(m.contact){
      const contact = contactAsDraft(m.contact);
      if(!contact) throw new Error('This contact can\'t be forwarded.');
      const sent = await sendChatCard<DirectMessage>({ kind:'dm', id:person.id }, { contact }, { forwarded:true, forwardOf:m._id });
      if(person.id===selectedUserIdRef.current) setMessages(p=>dedupeMessages([...p,sent]));
      setConversations(previous => { const existing = previous.find(row => row.user.id === person.id); return [{ user: existing?.user || person, lastMessage: sent, unreadCount: existing?.unreadCount || 0 }, ...previous.filter(row => row.user.id !== person.id)]; });
      return;
    }
    if(m.poll||m.location){
      const card = m.poll ? { poll: pollAsDraft(m.poll) } : { location: { lat:m.location!.lat!, lng:m.location!.lng!, source:(m.location!.source==='live'?'pin':m.location!.source), ...(m.location!.name?{name:m.location!.name}:{}), ...(m.location!.address?{address:m.location!.address}:{}) } as LocationDraft };
      const sent = await sendChatCard<DirectMessage>({ kind:'dm', id:person.id }, card, { forwarded:true, forwardOf:m._id });
      if(person.id===selectedUserIdRef.current) setMessages(p=>dedupeMessages([...p,sent]));
      setConversations(previous => { const existing = previous.find(row => row.user.id === person.id); return [{ user: existing?.user || person, lastMessage: sent, unreadCount: existing?.unreadCount || 0 }, ...previous.filter(row => row.user.id !== person.id)]; });
      return;
    }
    const full = m.text==='[VOICE]'||m.text==='[IMAGE]' ? (await readInlineMedia(m._id)) || m.text : m.text;
    if(full==='[VOICE]'||full==='[IMAGE]') throw new Error('This voice note or photo is not on this phone.');
    const sent = await api.sendDm(person.id, full||'', m.attachments, currentUser?.id, undefined, newClientId(), true, m._id);
    if(person.id===selectedUserIdRef.current) setMessages(p=>dedupeMessages([...p,sent]));
    setConversations(previous => {
      const existing = previous.find(row => row.user.id === person.id);
      return [{ user: existing?.user || person, lastMessage: sent, unreadCount: existing?.unreadCount || 0 }, ...previous.filter(row => row.user.id !== person.id)];
    });
  };
  const forwardPeople = useMemo(() => {
    const seen = new Set<string>();
    return [...conversations.map(c => c.user), ...contacts].filter(person => person && person.id !== currentUser?.id && !seen.has(person.id) && seen.add(person.id));
  }, [conversations, contacts, currentUser?.id]);
  const canEditMessage = (m:DirectMessage) => m.senderId===currentUser?.id && isPlainText(m) && Date.now()-m.createdAt<=EDIT_WINDOW_MS;
  /** Echat Chat: send a location or a poll into this chat (needs a connection: not queued offline). */
  const [cardSheet, setCardSheet] = useState<'location'|'poll'|'contact'|'event'|null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  useEffect(() => { setCardSheet(null); setLibraryOpen(false); }, [selectedUserId]);
  const sendCard = async (card:{location:LocationDraft}|{poll:PollDraft}|{contact:ContactDraft}|{event:EventDraft}, extra:{ photo?:File }={}) => {
    const to = selectedUserIdRef.current;
    if(!to) throw new Error('Choose a chat first.');
    const reply = replyTo;
    // A live location streams the position now: it needs a connection. Every other card waits in the
    // message queue when offline (or when the connection drops on the way) and is sent once when back.
    const live = 'location' in card && card.location.source === 'live';
    const clientId = newClientId();
    const queue = () => { queueForLater(clientId, '', reply, card, extra.photo); if(reply) setReplyTo(null); };
    // An event whose photo could not upload yet (no connection): it waits with its photo, both go together.
    if(extra.photo){ queue(); return; }
    if(!navigator.onLine){ if(live) throw new Error('Live location needs a connection. Share your current location instead: it sends when you are back online.'); queue(); return; }
    let sent:DirectMessage;
    try { sent = await sendChatCard<DirectMessage>({ kind:'dm', id:to }, card, { replyToId: reply?._id, clientId }); }
    catch(err){ if(!live && isConnectionProblem(err)){ noteIssue({ feature:'chat-card', op:'send-dm', category:categoryOf(err), status:(err as {status?:number})?.status, opId:clientId, attempts:1, outcome:'queued' }); queue(); return; } throw err; }
    isNearBottomRef.current=true;
    if(to===selectedUserIdRef.current) setMessages(p=>dedupeMessages([...p,sent]));
    updateConversationPreview(sent);
    if(reply) setReplyTo(null);
  };
  /** Share contact: each chosen contact goes as its own card (in the order picked). */
  const sendContacts = async (drafts:ContactDraft[]) => { for (const contact of drafts) await sendCard({ contact }); };
  const cardsEnv = useMemo<ChatCardsEnv>(() => ({ chatApp: isMessenger, myId: currentUser?.id, myName: currentUser?.name, myAvatar: currentUser?.avatar, nameOf: id => (id===selectedUser?.id ? selectedUser.name : 'Someone') }), [isMessenger, currentUser?.id, currentUser?.name, currentUser?.avatar, selectedUser?.id, selectedUser?.name]);
  const startReply = (m:DirectMessage) => { if(m.deletedForEveryone) return; setEditing(null); setReplyTo(m); setActionFor(null); setFocusSignal(n=>n+1); };
  const startEdit = (m:DirectMessage) => { setReplyTo(null); setEditing(m); setDraft(m.text); setActionFor(null); setFocusSignal(n=>n+1); };
  const cancelEdit = () => { setEditing(null); setDraft(''); };
  const copyMessage = (m:DirectMessage) => { setActionFor(null); void navigator.clipboard?.writeText(m.text).then(()=>setMediaNotice('Copied')).catch(()=>setMediaNotice('Could not copy')); };
  const confirmDelete = async (scope:'everyone'|'me') => {
    const target=deleteFor; if(!target) return;
    setDeleteBusy(true); setDeleteError('');
    try {
      await api.deleteDm(target._id, scope);
      if(scope==='me') setMessages(p=>p.filter(m=>m._id!==target._id));
      else setMessages(p=>p.map(m=>m._id===target._id?{ _id:m._id, senderId:m.senderId, receiverId:m.receiverId, text:'', createdAt:m.createdAt, readAt:m.readAt, deletedForEveryone:true }:m));
      if(replyTo?._id===target._id) setReplyTo(null);
      if(editing?._id===target._id) cancelEdit();
      setDeleteFor(null);
      invalidateApiReadCache('dm:conversations', currentUser?.id);
      void loadConversations();
    } catch(err) { setDeleteError(friendlyError(err, 'Could not delete this message.')); }
    finally { setDeleteBusy(false); }
  };
  const confirmClearChat = async () => {
    if(!selectedUserId) return;
    setClearBusy(true); setClearError('');
    try { await api.clearDmChat(selectedUserId); setMessages([]); setReplyTo(null); cancelEdit(); setClearOpen(false); setMediaNotice('Chat cleared'); invalidateApiReadCache('dm:conversations', currentUser?.id); void loadConversations(); }
    catch(err) { setClearError(friendlyError(err, 'Could not clear this chat.')); }
    finally { setClearBusy(false); }
  };
  // Echat Chat: Contact info (opens over the chat; the chat, its scroll and the unsent words stay as they are).
  const [contactInfoOpen, setContactInfoOpen] = useState(false);
  useEffect(() => { setContactInfoOpen(false); }, [selectedUserId]);
  const { ids: starredIds, toggle: toggleStar } = useStarredIds(isMessenger && selectedUserId ? { kind:'dm', id:selectedUserId } : null);
  const canStar = (m:DirectMessage) => !isSendingMessage(m) && !m.deletedForEveryone && !m.viewOnce && !String(m._id).startsWith('msg_');
  /** Go to a message (starred list): if it is older than what is loaded, the rest of the chat loads first. */
  const pendingScrollRef = useRef<string|null>(null);
  const goToMessage = (id:string) => {
    if (document.getElementById(`msg-${id}`)) { scrollToMessage(id); return; }
    const partnerId = selectedUserIdRef.current;
    if (!olderOnServer || !partnerId || !currentUser?.id) { setMediaNotice('The original message is no longer available'); return; }
    pendingScrollRef.current = id;
    invalidateApiReadCache(`dm:conversation:${partnerId}`, currentUser.id);
    void api.getDmConversation(partnerId, currentUser.id).then(rows => {
      if (selectedUserIdRef.current !== partnerId) return;
      setOlderOnServer(false);
      setMessages(previous => dedupeMessages([...rows, ...previous.filter(message => String(message._id).startsWith('temp'))]));
    }).catch(() => { pendingScrollRef.current = null; setMediaNotice('Could not load the message. Please try again.'); });
  };
  useEffect(() => {
    const id = pendingScrollRef.current;
    if (!id) return;
    const frame = window.requestAnimationFrame(() => { if (document.getElementById(`msg-${id}`)) { pendingScrollRef.current = null; scrollToMessage(id); } });
    return () => window.cancelAnimationFrame(frame);
  });
  // Starred / Events lists (Echat Chat ⋮): open that chat at that message. A private chat waits for its
  // first page, then goes to the message (loading older ones if needed); a group gets it as a prop.
  const jumpRef = useRef<{ partnerId: string; id: string; sawLoading: boolean } | null>(null);
  const [groupJump, setGroupJump] = useState<{ group: string; id: string; seq: number } | null>(null);
  // Leaving that group forgets the jump (opening it again later starts at the bottom as usual).
  useEffect(() => { setGroupJump(jump => (jump && jump.group === selectedGroupId ? jump : null)); }, [selectedGroupId]);
  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ chat: string; messageId: string }>).detail;
      if (!detail?.chat || !detail.messageId) return;
      const at = detail.chat.indexOf(':');
      const kind = detail.chat.slice(0, at); const id = detail.chat.slice(at + 1);
      if (kind === 'group') { setSelectedUserId(null); setSelectedGroupId(id); setGroupJump({ group: id, id: detail.messageId, seq: Date.now() }); return; }
      if (kind !== 'dm') return;
      setSelectedGroupId(null);
      if (selectedUserIdRef.current === id && !loadingChat) { goToMessage(detail.messageId); return; }
      jumpRef.current = { partnerId: id, id: detail.messageId, sawLoading: false };
      setSelectedUserId(id);
    };
    window.addEventListener(OPEN_CHAT_MESSAGE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CHAT_MESSAGE_EVENT, onOpen);
  });
  // Echat Chat header (+): the New chat screen.
  useEffect(() => {
    const onNewChat = () => { setSelectedUserId(null); setSelectedGroupId(null); setShowArchived(false); setShowLocked(false); setShowContacts(true); };
    window.addEventListener(OPEN_NEW_CHAT_EVENT, onNewChat);
    return () => window.removeEventListener(OPEN_NEW_CHAT_EVENT, onNewChat);
  }, []);
  /** Locked chats folder: the PIN (or fingerprint) first, then the locked chats open without asking again. */
  const openLockedFolder = async () => {
    const answer = await requestPin({ title: 'Open locked chats', allowFingerprint: true, checkLocally: true });
    if (!answer) return;
    for (const id of lockedSet) openLockedChatForNow(id);
    setLockTick(tick => tick + 1);
    setShowLocked(true);
  };
  // Echat Chat ⋮ > New group: the same New group sheet as New chat > New group.
  useEffect(() => {
    const onNewGroup = () => { setPeopleWanted(true); setCreateGroupOpen(true); };
    window.addEventListener(OPEN_NEW_GROUP_EVENT, onNewGroup);
    return () => window.removeEventListener(OPEN_NEW_GROUP_EVENT, onNewGroup);
  }, []);
  // Chats ⋮ > Read all (here or on another of my devices): every chat in the list shows no unread number.
  useEffect(() => {
    const onReadAll = () => {
      invalidateApiReadCache('dm:conversations', currentUser?.id);
      setConversations(previous => previous.map(item => (item.unreadCount ? { ...item, unreadCount: 0 } : item)));
      setGroupRows(previous => previous.map(row => (row.unreadCount ? { ...row, unreadCount: 0 } : row)));
    };
    window.addEventListener(CHATS_READ_ALL_EVENT, onReadAll);
    return () => window.removeEventListener(CHATS_READ_ALL_EVENT, onReadAll);
  }, [currentUser?.id]);
  useEffect(() => {
    const jump = jumpRef.current;
    if (!jump || selectedUserId !== jump.partnerId) return;
    if (loadingChat) { jump.sawLoading = true; return; }
    if (!jump.sawLoading && !hasLoadedChat) return;
    jumpRef.current = null;
    window.setTimeout(() => goToMessage(jump.id), 60);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingChat, selectedUserId, hasLoadedChat, messages]);
  const scrollToMessage = (id:string) => {
    const el=document.getElementById(`msg-${id}`);
    if(!el){ setMediaNotice('The original message is no longer available'); return; }
    el.scrollIntoView({ behavior:'smooth', block:'center' });
    setHighlightId(id);
    window.setTimeout(()=>setHighlightId(current=>current===id?null:current), 1600);
  };
  /** Documents (and photos in older screens): the upload queue shows progress, Retry and Cancel above the box. */
  const sendAttachments = async (files:File[], caption:string):Promise<number> => {
    if(!selectedUserId||!files.length) return 0;
    const problem = files.map(fileProblem).find(Boolean);
    if(problem) { setSendError(problem); return 0; }
    setSendError('');
    const reply=replyTo;
    queueMedia({ kind:'dm', id:selectedUserId }, files.map(file => ({ id:newClientId(), file, kind:kindOfFile(file) })), { text:caption, replyToId:reply?._id });
    if(reply) setReplyTo(null);
    isNearBottomRef.current=true;
    return files.length;
  };
  /** Photos / videos from the media screen. Offline: camera-style photos wait in the offline queue instead. */
  const sendMediaItems = (items:OutgoingMedia[]) => {
    if(!selectedUserId||!items.length) return;
    if(!navigator.onLine && items.every(item => item.kind === 'image') && items.length <= 5) {
      void (async () => { for (const item of items) { const data = await photoAsInlineData(item.file).catch(() => ''); if (data) await sendMedia(`[IMAGE]${data}`); } setMediaNotice('You are offline. The photos will send when you are back online.'); })();
      return;
    }
    const reply=replyTo;
    queueMedia({ kind:'dm', id:selectedUserId }, items, { replyToId:reply?._id });
    if(reply) setReplyTo(null);
    isNearBottomRef.current=true;
  };
  // A queued upload finished: the message joins this chat at once (the live update brings it too; no doubles).
  useEffect(() => onMediaSent((chat, message) => {
    if(chat.kind!=='dm') return;
    const sent = message as DirectMessage;
    if(chat.id===selectedUserIdRef.current) setMessages(current=>dedupeMessages([...current,sent]));
    setConversations(previous => { const existing = previous.find(row => row.user.id === chat.id); return existing ? [{ ...existing, lastMessage: sent }, ...previous.filter(row => row.user.id !== chat.id)] : previous; });
  }), []);
  const openMedia = (id:string) => {
    const index=mediaItems.findIndex(item=>item.id===id);
    if(index>=0)setViewerIndex(index);
  };
  const downloadAttachment = async (item:ChatAttachmentItem) => {
    try { await downloadChatAttachment(item); setMediaNotice(savedMessage()); }
    catch(err) { setMediaNotice(friendlyError(err, 'Could not download this file.')); }
  };
  const shareAttachment = async (item:ChatAttachmentItem) => {
    try {
      const result=await shareChatAttachment(item);
      if(result==='shared')setMediaNotice('Shared');
    } catch(err) {
      if(!(err instanceof DOMException&&err.name==='AbortError'))setMediaNotice(friendlyError(err, 'Could not share this media.'));
    }
  };

  const startDmCall = (callType: 'audio' | 'video') => {
    if (!selectedUserId || !selectedUser) return;
    void startCall(selectedUserId, selectedUser.name, selectedUser.avatar, callType);
  };

  const selectConversation=(item:DirectConversation)=>{ setConversations(previous=>previous.map(c=>c.user.id===item.user.id?{...c,unreadCount:0}:c)); setSelectedGroupId(null); setSelectedUserId(item.user.id); setSelectedUser(item.user); setShowContacts(false); };
  const selectContact=(contact:Pick<User,'id'|'name'|'avatar'>)=>{ setSelectedGroupId(null); setSelectedUserId(contact.id); setSelectedUser(contact as User); setShowContacts(false); };
  const selectGroup=(id:string)=>{ setGroupRows(previous=>previous.map(row=>row.group.id===id?{...row,unreadCount:0}:row)); setSelectedUserId(null); setSelectedGroupId(id); setShowContacts(false); };
  const closeGroup=(note?:string)=>{ if(note){ setMediaNotice(note); const id=selectedGroupIdRef.current; if(note.startsWith('You ')) setGroupRows(previous=>previous.filter(row=>row.group.id!==id)); } setSelectedGroupId(null); };
  /** Phone with a chat open: the chat fills the box (the list, page heading and banner are hidden). */
  const chatOpenOnPhone = Boolean((selectedUserId || selectedGroupId) && !showContacts);
  // Phone Back / swipe-back (like WhatsApp): chat -> Messages list, New chat -> Messages list.
  useBackButton(Boolean(selectedUserId) && !showContacts, () => setSelectedUserId(null), 'dm-open-chat');
  useBackButton(Boolean(selectedGroupId) && !showContacts, () => setSelectedGroupId(null), 'group-open-chat');
  useBackButton(showContacts, () => setShowContacts(false), 'dm-new-chat');
  const chatHeight = isMessenger ? Math.max(180, visibleViewportHeight) : Math.max(180, visibleViewportHeight - (keyboardOpen ? 90 : 150));
  const search = query.trim().toLowerCase();
  const unlockedConversations = lockedSet.size ? conversations.filter(item => !lockedSet.has(item.user.id)) : conversations;
  // Searching looks in every chat (archived too). Otherwise: pinned first (newest pin on top), archived hidden.
  const archivedSet = new Set(archivedIds);
  const archivedCount = unlockedConversations.filter(item => archivedSet.has(item.user.id)).length;
  const shownConversations = search
    ? unlockedConversations.filter(item => (item.user.name || '').toLowerCase().includes(search))
    : unlockedConversations
      .filter(item => showArchived ? archivedSet.has(item.user.id) : !archivedSet.has(item.user.id))
      .map((item, index) => ({ item, index, pin: pinnedIds.indexOf(item.user.id) }))
      .sort((a, b) => (a.pin < 0 ? 99 : a.pin) - (b.pin < 0 ? 99 : b.pin) || a.index - b.index)
      .map(row => row.item);
  /** The name a private chat shows ("You (Message yourself)" for my own chat in Echat Chat). */
  const dmName = (item: DirectConversation) => (isMessenger && (item.self || item.user.id === currentUser?.id) ? SELF_CHAT_NAME : item.user.name || '');
  // "Message yourself" before anything is saved in it: still in the list (All, or a search for it).
  const showSelfEntry = Boolean(isMessenger && currentUser && !selfRow && !showArchived && !showLocked && !showContacts && (search ? SELF_CHAT_NAME.toLowerCase().includes(search) : listFilter === 'all'));
  // Private chats and groups in one list, newest first; pinned / archived work for both.
  type ListRow = { kind: 'dm'; id: string; time: number; item: DirectConversation } | { kind: 'group'; id: string; time: number; row: GroupConversation };
  const groupListRows: ListRow[] = groupRows.map(row => ({ kind: 'group', id: row.group.id, time: row.lastMessage?.createdAt || row.group.createdAt, row }));
  const allRows: ListRow[] = [...unlockedConversations.map(item => ({ kind: 'dm' as const, id: item.user.id, time: item.lastMessage.createdAt, item })), ...groupListRows].sort((a, b) => b.time - a.time);
  const archivedRowCount = allRows.filter(row => archivedSet.has(row.id)).length;
  const shownRows: ListRow[] = search
    ? allRows.filter(row => (row.kind === 'dm' ? dmName(row.item) : row.row.group.name).toLowerCase().includes(search))
    : allRows
      .filter(row => showArchived ? archivedSet.has(row.id) : !archivedSet.has(row.id))
      .map((row, index) => ({ row, index, pin: pinnedIds.indexOf(row.id) }))
      .sort((a, b) => (a.pin < 0 ? 99 : a.pin) - (b.pin < 0 ? 99 : b.pin) || a.index - b.index)
      .map(entry => entry.row);
  void shownConversations; void archivedCount;
  // Echat Chat filters (All · Unread · Groups) and the Locked chats folder (opened with the PIN).
  const unreadOfRow = (row: ListRow) => (row.kind === 'dm' ? row.item.unreadCount : row.row.unreadCount) || 0;
  const unreadRowCount = allRows.filter(row => !archivedSet.has(row.id) && unreadOfRow(row) > 0).length;
  const lockedConversations = lockedSet.size ? conversations.filter(item => lockedSet.has(item.user.id)) : [];
  const visibleRows: ListRow[] = !isMessenger ? shownRows
    : showLocked && !search ? lockedConversations.map(item => ({ kind: 'dm' as const, id: item.user.id, time: item.lastMessage.createdAt, item }))
    : search || showArchived || listFilter === 'all' ? shownRows
    : shownRows.filter(row => (listFilter === 'unread' ? unreadOfRow(row) > 0 : listFilter === 'favorites' ? favoriteIds.includes(row.id) : row.kind === 'group'));
  const renderGroupRow = (row: GroupConversation) => <button key={row.group.id} type="button" data-testid="group-row" onClick={()=>selectGroup(row.group.id)} className={`ec-chat-row flex min-h-[72px] w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-[#F0F2F5] ${selectedGroupId===row.group.id?'bg-[#E7F1EC]':''}`}><GroupAvatar photo={row.group.photo} name={row.group.name} size={44} /><span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-semibold text-[#1A1A1A]">{row.group.name}</span><span className={`flex min-w-0 text-[13px] ${row.unreadCount>0?'font-semibold text-[#1A1A1A]':'text-[#65676B]'}`}>{liveGroupIds.has(row.group.id) ? <LiveNowLine /> : <PreviewLine text={groupPreview(row, currentUser?.id)} />}</span></span><span className="flex shrink-0 flex-col items-end gap-1"><span className={`text-xs ${row.unreadCount>0?'font-semibold text-[#0B5C3F]':'text-[#65676B]'}`}>{timeLabel(row.lastMessage?.createdAt || row.group.createdAt)}</span><span className="flex items-center gap-1">{pinnedIds.includes(row.group.id) && <Pin size={14} className="text-[#8696A0]" aria-label="Pinned" />}{isChatMuted(chatSettings, row.group.id) && <BellOff size={14} className="text-[#8696A0]" aria-label="Muted" />}{row.unreadCount>0 && <span data-testid="group-unread" className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[#0B5C3F] px-1 text-[10px] font-bold text-white">{row.unreadCount}</span>}</span></span></button>;
  const peopleResults = search ? contacts.filter(c => (c.name || '').toLowerCase().includes(search) && !conversations.some(item => item.user.id === c.id)).slice(0, 20) : [];
  const listEmpty = conversations.length===0 && groupRows.length===0;
  // Echat Chat: search + filters stay at the top of the scrolling list (sticky), under the status row.
  const showListTop = isMessenger && Boolean(listTop) && !search && !showArchived && !showLocked;
  const messengerTools = !showContacts && isMessenger && <div className="sticky top-0 z-10 -mx-3 bg-white px-4 pb-1.5 pt-1" data-testid="chat-list-tools">
    <label className="flex h-10 items-center gap-2.5 rounded-full bg-[#F0F2F5] px-4 focus-within:ring-2 focus-within:ring-[#0B5C3F]/25" data-testid="chat-search-pill"><Search size={18} className="shrink-0 text-[#65676B]"/><input type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Search friends and chats" aria-label="Search friends and chats" className="min-w-0 flex-1 bg-transparent text-[16px] text-[#1A1A1A] outline-none placeholder:text-[#65676B]"/></label>
    {!search && !showArchived && !showLocked && <div role="tablist" aria-label="Show chats" className="-mx-1 mt-1 flex gap-2 overflow-x-auto px-1 py-1.5 [scrollbar-width:none]">{([['all','All'],['unread','Unread'],['favorites','Favorites'],['groups','Groups']] as const).map(([id,label])=><button key={id} type="button" role="tab" aria-selected={listFilter===id} onClick={()=>setListFilter(id)} data-testid={`chat-filter-${id}`} className={`h-8 shrink-0 rounded-full px-3.5 text-[14px] font-semibold transition-colors active:scale-95 ${listFilter===id?'bg-[#E3F4EA] text-[#0B5C3F]':'bg-[#F0F2F5] text-[#3A3B3C] hover:bg-[#E4E6EB]'}`}>{label}{id==='unread' && unreadRowCount>0 ? <span className="ml-1.5 text-[12px] font-bold">{unreadRowCount}</span> : null}</button>)}</div>}
  </div>;

  return <ChatCardsContext.Provider value={cardsEnv}>{chatsSecure.failed && <p role="alert" data-testid="chat-protection-failed" className="fixed inset-x-6 top-1/3 z-[60] rounded-lg bg-white p-4 text-center text-sm text-[#1A1A1A] shadow">{PROTECTION_FAILED} You can turn off Block screenshots in chats in Settings &gt; Security &amp; Privacy &gt; Advanced Security.</p>}<section style={{height: `${chatHeight}px`, visibility: chatsSecure.show ? undefined : 'hidden'}} className={isMessenger ? 'ec-human relative flex min-h-0 w-full flex-col overflow-hidden bg-white' : 'ec-human relative mx-auto flex min-h-0 w-full max-w-6xl flex-col overflow-hidden rounded-lg border border-[#DADDE1] bg-white'}>
    {!isMessenger && topBanner && <div className={chatOpenOnPhone ? 'hidden md:block' : ''}>{topBanner}</div>}
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] md:grid-cols-[300px_minmax(0,1fr)]">
      <aside className={`${chatOpenOnPhone ? 'hidden md:flex' : 'flex'} min-h-0 flex-col border-b border-slate-200 md:border-b-0 md:border-r`}>
        {isMessenger && !showContacts && listHeader}
        {!isMessenger && <header className="flex items-center justify-between gap-2 px-4 pb-1 pt-3">{showContacts ? <><button type="button" onClick={()=>setShowContacts(false)} aria-label="Back to chats" className="-ml-2 grid h-9 w-9 place-items-center rounded-full text-[#1A1A1A] hover:bg-[#F0F2F5]"><ArrowLeft size={20}/></button><h1 className="flex-1 text-xl font-bold text-[#1A1A1A]">New chat</h1></> : <><h1 className="text-2xl font-bold text-[#1A1A1A]">Messages</h1><button type="button" onClick={()=>setShowContacts(true)} aria-label="New chat" title="New chat" className="grid h-9 w-9 place-items-center rounded-full bg-[#F0F2F5] text-[#1A1A1A] hover:bg-[#E4E6EB]"><SquarePen size={18} strokeWidth={2.25}/></button></>}</header>}
        {!showContacts && !isMessenger && <div className="px-3 pb-2 pt-1"><input type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Search friends and chats" aria-label="Search friends and chats" className="h-10 w-full rounded-full bg-[#F0F2F5] px-4 text-[15px] text-[#1A1A1A] outline-none placeholder:text-[#65676B] focus:ring-2 focus:ring-[#0B5C3F]/30"/></div>}
        {/* Echat Chat: the New chat screen has its own top bar (NewChatScreen). */}
        <OfflineQueueBanner uid={currentUser?.id} /><div ref={isMessenger ? listScrollRef : undefined} data-testid={isMessenger ? 'chat-list-scroll' : undefined} className={`min-h-0 flex-1 overflow-y-auto ${isMessenger ? (showContacts ? "" : "overscroll-contain px-3 pb-2") : "p-2"}`}>{!showContacts && isMessenger && <>{listTop && <div className={showListTop ? 'contents' : 'hidden'} data-list-top={showListTop ? 'on' : 'off'}>{listTop}</div>}{messengerTools}</>}{showContacts && isMessenger ? <Suspense fallback={<p className="px-4 py-6 text-center text-sm text-slate-500">Loading…</p>}><NewChatScreen contacts={contacts} friendIds={currentUser?.friends || []} recent={conversations.slice(0, 5).map(item => item.user)} loading={loadingContacts} onPick={person => selectContact({ ...person, avatar: person.avatar || "" })} onNewGroup={() => { setPeopleWanted(true); setCreateGroupOpen(true); }} onClose={() => setShowContacts(false)} /></Suspense> : showContacts ? <><button type="button" data-testid="new-group" onClick={()=>setCreateGroupOpen(true)} className="flex min-h-[64px] w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-[#F0F2F5]"><span className="grid h-10 w-10 place-items-center rounded-full bg-[#0B5C3F] text-white"><Users size={20} strokeWidth={2.25}/></span><span className="text-[15px] font-semibold text-[#1A1A1A]">New group</span></button>{contacts.length>0 && <p className="px-3 pb-1 pt-2 text-[13px] font-semibold text-[#65676B]">People</p>}{loadingContacts && <p className="px-3 py-6 text-center text-sm text-slate-500">Loading contacts…</p>}{!loadingContacts && contacts.length===0 && <p className="px-3 py-6 text-center text-sm text-slate-500">No contacts available.</p>}{contacts.map(c=><button key={c.id} type="button" onClick={()=>selectContact(c)} className="flex min-h-[64px] w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-[#F0F2F5]"><PresenceAvatar user={c} size={40} online={onlineSet.has(c.id)} /><span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900">{c.name}</span></button>)}</> : <>{loadingList && (isMessenger
          ? <div aria-label="Loading chats" data-testid="chat-list-skeleton">{Array.from({ length: 7 }, (_, index) => <div key={index} className="flex min-h-[72px] items-center gap-3 px-3 py-2"><span className="h-11 w-11 shrink-0 animate-pulse rounded-full bg-[#E9EDEF]" /><span className="min-w-0 flex-1 space-y-2"><span className="block h-3.5 w-2/5 animate-pulse rounded bg-[#E9EDEF]" /><span className="block h-3 w-3/4 animate-pulse rounded bg-[#F0F2F5]" /></span></div>)}</div>
          : <p className="px-3 py-6 text-center text-sm text-slate-500">Loading conversations…</p>)}{!loadingList && listEmpty && !search && <div className="px-4 py-10 text-center"><p className="font-semibold text-slate-800">No conversations yet</p><p className="mt-1 text-sm text-slate-500">Say hi to start chatting.</p></div>}{search && shownRows.length===0 && peopleResults.length===0 && !showSelfEntry && <p className="px-3 py-6 text-center text-sm text-slate-500">{loadingContacts ? 'Searching…' : 'No friends or chats match.'}</p>}{isMessenger && !search && !showArchived && !showLocked && lockedConversations.length>0 && <button type="button" data-testid="locked-row" onClick={()=>void openLockedFolder()} className="ec-chat-row flex min-h-[52px] w-full items-center gap-4 rounded-lg px-4 text-left hover:bg-[#F0F2F5]"><Lock size={20} className="text-[#0B5C3F]"/><span className="flex-1 text-[15px] font-semibold text-[#1A1A1A]">Locked chats</span><ChevronRight size={18} className="text-[#BCC0C4]"/></button>}{isMessenger && showLocked && <div className="flex items-center gap-2 px-1 pb-1"><button type="button" onClick={()=>setShowLocked(false)} aria-label="Back to chats" className="grid h-9 w-9 place-items-center rounded-full hover:bg-[#F0F2F5]"><ArrowLeft size={20}/></button><span className="text-[16px] font-bold text-[#1A1A1A]">Locked chats</span></div>}{isMessenger && !search && !showArchived && !showLocked && listFilter!=='all' && visibleRows.length===0 && <p data-testid="chat-filter-empty" className="px-4 py-8 text-center text-sm text-[#65676B]">{listFilter==='unread' ? 'No unread chats. You are all caught up.' : listFilter==='favorites' ? 'No favorites yet. Open a chat, tap ⋮ and choose Add to Favorites.' : 'No groups yet. Tap + and choose New group.'}</p>}{!search && !showArchived && archivedRowCount>0 && <button type="button" data-testid="archived-row" onClick={()=>setShowArchived(true)} className="ec-chat-row flex min-h-[52px] w-full items-center gap-4 rounded-lg px-4 text-left hover:bg-[#F0F2F5]"><Archive size={20} className="text-[#0B5C3F]"/><span className="flex-1 text-[15px] font-semibold text-[#1A1A1A]">Archived</span><span className="text-[13px] font-semibold text-[#0B5C3F]">{archivedRowCount}</span></button>}{!search && showArchived && <div className="flex items-center gap-2 px-1 pb-1"><button type="button" onClick={()=>setShowArchived(false)} aria-label="Back to chats" className="grid h-9 w-9 place-items-center rounded-full hover:bg-[#F0F2F5]"><ArrowLeft size={20}/></button><span className="text-[16px] font-bold text-[#1A1A1A]">Archived</span></div>}{!search && showArchived && archivedRowCount===0 && <p className="px-4 py-6 text-center text-sm text-[#65676B]">No archived chats.</p>}{showSelfEntry && currentUser && <button type="button" data-testid="self-chat-row" onClick={()=>{ setQuery(''); selectContact(currentUser); }} className="ec-chat-row flex min-h-[72px] w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-[#F0F2F5]"><SelfChatAvatar size={44} /><span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-semibold text-[#1A1A1A]">{SELF_CHAT_NAME}</span><span className="block truncate text-[13px] text-[#65676B]">Save messages, photos, files and links</span></span></button>}{visibleRows.map(row=>row.kind==='group' ? renderGroupRow(row.row) : (item=><button key={item.user.id} type="button" data-testid={dmName(item)===SELF_CHAT_NAME && isMessenger ? 'self-chat-row' : undefined} onClick={()=>selectConversation(item)} className={`ec-chat-row flex min-h-[72px] w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-[#F0F2F5] ${selectedUserId===item.user.id?'bg-[#E7F1EC]':''}`}>{item.market ? <span className="relative h-11 w-11 shrink-0"><span className="block h-11 w-11 overflow-hidden rounded-lg bg-[#E9EDEF]">{item.market.photo && <img src={assetUrl(item.market.photo)} alt="" className="h-full w-full object-cover" />}</span><span className="absolute -bottom-1 -right-1 rounded-full ring-2 ring-white"><UserAvatar src={item.user.avatar} name={item.user.name} size={20} /></span></span> : isMessenger && item.user.id === currentUser?.id ? <SelfChatAvatar size={44} /> : <PresenceAvatar user={item.user} size={44} online={onlineSet.has(item.user.id)} />}<span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-semibold text-[#1A1A1A]">{item.market ? `${item.user.name.split(' ')[0]} · ${item.market.title}` : dmName(item)}</span><span className={`flex min-w-0 text-[13px] ${item.unreadCount>0?'font-semibold text-[#1A1A1A]':'text-[#65676B]'}`}>{liveHostIds.has(item.user.id) ? <LiveNowLine /> : <PreviewLine text={conversationPreview(item.lastMessage)} />}</span></span><span className="flex shrink-0 flex-col items-end gap-1"><span className={`text-xs ${item.unreadCount>0?'font-semibold text-[#0B5C3F]':'text-[#65676B]'}`}>{timeLabel(item.lastMessage.createdAt)}</span><span className="flex items-center gap-1">{pinnedIds.includes(item.user.id) && <Pin size={14} className="text-[#8696A0]" aria-label="Pinned" data-testid="list-pinned-icon" />}{isChatMuted(chatSettings, item.user.id) && <BellOff size={14} className="text-[#8696A0]" aria-label="Muted" data-testid="list-muted-icon" />}{item.unreadCount>0 && <span data-testid="dm-unread" className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[#0B5C3F] px-1 text-[10px] font-bold text-white">{item.unreadCount}</span>}</span></span></button>)(row.item))}{peopleResults.length>0 && <p className="px-3 pb-1 pt-3 text-[13px] font-semibold text-[#65676B]">People</p>}{peopleResults.map(c=><button key={c.id} type="button" onClick={()=>{setQuery('');selectContact(c);}} className="flex min-h-[64px] w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-[#F0F2F5]"><PresenceAvatar user={c} size={40} online={onlineSet.has(c.id)} /><span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900">{c.name}</span></button>)}{isMessenger && !loadingList && listEnd}</>}</div>
        {/* Echat Chat: round "New chat" button over the list (like the reference design). */}
        {/* Echat Chat: New chat is the green + in the header (MessengerApp). */}
                {listFooter}
      </aside>
      <section className={`${chatOpenOnPhone ? 'flex' : 'hidden md:flex'} min-h-0 min-w-0 flex-col`}>
        {selectedGroupId ? <Suspense fallback={<p className="m-auto text-sm text-slate-500">Loading…</p>}><GroupChatView key={selectedGroupId} groupId={selectedGroupId} initialGroup={groupRows.find(row=>row.group.id===selectedGroupId)?.group||null} people={forwardPeople} loadingPeople={loadingContacts} onNeedPeople={()=>setPeopleWanted(true)} onBack={()=>setSelectedGroupId(null)} onRead={()=>{ const id=selectedGroupId; setGroupRows(previous=>previous.map(row=>row.group.id===id?{...row,unreadCount:0}:row)); }} onGroupChanged={group=>setGroupRows(previous=>previous.some(row=>row.group.id===group.id)?previous.map(row=>row.group.id===group.id?{...row,group}:row):[{group,lastMessage:null,unreadCount:0},...previous])} onLastMessage={message=>setGroupRows(previous=>previous.map(row=>row.group.id===message.groupId&&(!row.lastMessage||row.lastMessage.createdAt<=message.createdAt)?{...row,lastMessage:message}:row))} onGone={note=>closeGroup(note)} onMessagePerson={person=>selectContact(person)} onViewProfile={onViewProfile} chatApp={isMessenger} jumpTo={groupJump?.group===selectedGroupId ? groupJump : null} /></Suspense>
        : selectedUser && chatLocked ? <div data-testid="chat-locked" className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <span className="grid h-16 w-16 place-items-center rounded-full bg-[#E7F0FD]" style={{ color: 'var(--ec-accent, #1877F2)' }}><Lock size={28} /></span>
          <p className="text-[16px] font-semibold text-[#1A1A1A]">This chat is locked</p>
          <div className="flex gap-2"><button type="button" onClick={() => setSelectedUserId(null)} className="h-10 rounded-lg bg-[#E4E6EB] px-4 text-sm font-semibold text-[#1A1A1A]">Back</button><button type="button" onClick={() => void unlockChat(selectedUser.id)} className="h-10 rounded-lg px-4 text-sm font-semibold text-white" style={{ backgroundColor: 'var(--ec-accent, #1877F2)' }}>Unlock</button></div>
        </div> : selectedUser ? <>
          <div className="ec-conv-header sticky top-0 z-20 flex min-h-[64px] shrink-0 items-center gap-1 border-b border-slate-200 bg-white px-1.5 sm:gap-3 sm:px-5">
            <button type="button" onClick={()=>setSelectedUserId(null)} className="flex h-10 w-9 shrink-0 items-center justify-center rounded-full text-[#1A1A1A] hover:bg-[#F0F2F5] md:hidden" aria-label="Back"><ArrowLeft size={20}/></button>
            {isSelfChat ? <div data-testid="chat-header-person" className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3"><SelfChatAvatar size={40} /><span className="min-w-0 flex-1"><span data-testid="self-chat-title" className="block truncate text-base font-semibold text-[#1A1A1A]">{SELF_CHAT_NAME}</span><span className="block truncate text-[11px] text-slate-500">Only you can see this chat</span></span></div> : <button type="button" onClick={()=>(isMessenger ? setContactInfoOpen(true) : onViewProfile(selectedUser.id))} data-testid="chat-header-person" className="flex min-w-0 flex-1 items-center gap-2 text-left sm:gap-3"><PresenceAvatar user={selectedUser} size={40} online={onlineSet.has(selectedUser.id)} /><span className="min-w-0 flex-1"><span className="flex min-w-0 items-center gap-1"><span className="truncate text-base font-semibold text-[#1A1A1A]">{selectedUser.name}</span>{chatMuted && <BellOff size={14} className="shrink-0 text-[#667781]" aria-label={muteLabel(Number(chatSettings.muted?.[partnerKey] || 0))} data-testid="chat-muted-icon" />}{disappearSeconds > 0 && <Timer size={14} className="shrink-0 text-[#667781]" aria-label={`Disappearing messages: ${disappearingLabel(disappearSeconds)}`} data-testid="chat-disappearing-icon" />}</span>{!isOnline ? <span className="block text-[11px] text-slate-400">Offline. Reconnect to load messages</span> : (isMessenger ? showConnecting : !isConnected) ? <span className="block text-[11px] text-slate-400">Connecting…</span> : lastSeenLabel(onlineSet.has(selectedUser.id), selectedUser.lastSeen) ? <span className={`block text-[11px] ${onlineSet.has(selectedUser.id) ? 'font-semibold text-emerald-600' : 'text-slate-500'}`}>{lastSeenLabel(onlineSet.has(selectedUser.id), selectedUser.lastSeen)}</span> : null}</span></button>}
            {!isSelfChat && <button type="button" onClick={()=>startDmCall('audio')} title="Voice call" aria-label="Voice call" className="ec-call-btn flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#54656F] hover:bg-[#F0F2F5] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0B5C3F]/40"><Phone size={20}/></button>}
            {!isSelfChat && <button type="button" onClick={()=>startDmCall('video')} title="Video call" aria-label="Video call" className="ec-call-btn flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#54656F] hover:bg-[#F0F2F5] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0B5C3F]/40"><Video size={20}/></button>}
            <div className="relative">
              <button type="button" onClick={()=>setChatMenuOpen(o=>!o)} aria-label="Chat options" aria-expanded={chatMenuOpen} className="flex h-10 w-8 items-center justify-center rounded-full sm:w-10 text-[#54656F] hover:bg-[#F0F2F5] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0B5C3F]/40"><MoreVertical size={20}/></button>
              {chatMenuOpen && <>
                <button type="button" aria-label="Close menu" onClick={()=>setChatMenuOpen(false)} className="fixed inset-0 z-30 cursor-default" />
                <div role="menu" data-testid="chat-menu" className="absolute right-0 top-11 z-40 max-h-[75dvh] w-60 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1.5 shadow-md">
                  {/* Echat Live Connect (Echat Chat): broadcast live to this person (and friends you pick). */}
                  {isMessenger && !isSelfChat && <button type="button" role="menuitem" data-testid="chat-go-live" onClick={()=>{ setChatMenuOpen(false); const friendIds=currentUser?.friends||[]; const mine=new Set(friendIds); openGoLive({ source:{ kind:'dm', id:selectedUser.id }, chatName:selectedUser.name, chatPeople:[{ id:selectedUser.id, name:selectedUser.name, avatar:selectedUser.avatar }], friends:forwardPeople.filter(person=>mine.has(person.id)).map(person=>({ id:person.id, name:person.name, avatar:person.avatar })), friendIds }); }} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><span className="text-[#E41E3F]"><Radio size={18}/></span>Go live</button>}
                  {([
                    ['contact', <UserRound key="i" size={18}/>, isMessenger ? 'Contact info' : 'View contact'],
                    ['media', <FolderOpen key="i" size={18}/>, 'Media, links and docs'],
                    ['search', <Search key="i" size={18}/>, 'Search'],
                    ['mute', chatMuted ? <Bell key="i" size={18}/> : <BellOff key="i" size={18}/>, chatMuted ? 'Unmute notifications' : 'Mute notifications'],
                    ['wallpaper', <ImageIcon key="i" size={18}/>, 'Chat wallpaper'],
                    ['disappearing', <Timer key="i" size={18}/>, `Disappearing messages${disappearSeconds ? ` · ${disappearingLabel(disappearSeconds)}` : ''}`],
                    ['settings', <SettingsIcon key="i" size={18}/>, 'Chat settings'],
                  ] as const).filter(([action]) => !isSelfChat || ['media', 'search', 'wallpaper'].includes(action)).map(([action, icon, label]) => <button key={action} type="button" role="menuitem" onClick={()=>openChatAction(action)} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><span className="text-[#54656F]">{icon}</span>{label}</button>)}
                  {!isSelfChat && <button type="button" role="menuitem" data-testid="lock-chat" onClick={()=>void toggleChatLock()} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><span className="text-[#54656F]">{lockedSet.has(selectedUser.id) ? <LockOpen size={18}/> : <Lock size={18}/>}</span>{lockedSet.has(selectedUser.id) ? 'Remove chat lock' : 'Lock chat'}</button>}
                  <button type="button" role="menuitem" data-testid="pin-chat" onClick={()=>void setChatFlag('pin', selectedUser.id, !pinnedIds.includes(selectedUser.id))} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><span className="text-[#54656F]">{pinnedIds.includes(selectedUser.id) ? <PinOff size={18}/> : <Pin size={18}/>}</span>{pinnedIds.includes(selectedUser.id) ? 'Unpin chat' : 'Pin chat'}</button>
                  {!isSelfChat && <button type="button" role="menuitem" data-testid="archive-chat" onClick={()=>{ const on=!archivedIds.includes(selectedUser.id); void setChatFlag('archive', selectedUser.id, on); if(on) setSelectedUserId(null); }} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><span className="text-[#54656F]">{archivedIds.includes(selectedUser.id) ? <ArchiveRestore size={18}/> : <Archive size={18}/>}</span>{archivedIds.includes(selectedUser.id) ? 'Unarchive chat' : 'Archive chat'}</button>}
                  {isMessenger && !isSelfChat && <button type="button" role="menuitem" data-testid="favorite-chat" onClick={()=>void setChatFlag('favorite', selectedUser.id, !favoriteIds.includes(selectedUser.id))} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><span className="text-[#54656F]"><Heart size={18} fill={favoriteIds.includes(selectedUser.id) ? 'currentColor' : 'none'}/></span>{favoriteIds.includes(selectedUser.id) ? 'Remove from Favorites' : 'Add to Favorites'}</button>}
                  {isMessenger && <button type="button" role="menuitem" data-testid="export-chat-menu" onClick={()=>{ setChatMenuOpen(false); setExportChatWith({ id: selectedUser.id, name: isSelfChat ? 'You (Message yourself)' : selectedUser.name }); }} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5]"><span className="text-[#54656F]"><FileDown size={18}/></span>Export chat</button>}
                  <div className="my-1 border-t border-slate-100" />
                  <button type="button" role="menuitem" onClick={()=>openChatAction('clear')} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-red-600 hover:bg-red-50"><Trash2 size={18}/>Clear chat</button>
                  <button type="button" role="menuitem" onClick={()=>openChatAction('delete')} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-red-600 hover:bg-red-50"><Trash2 size={18}/>Delete chat</button>
                  {!isSelfChat && <button type="button" role="menuitem" onClick={()=>openChatAction('block')} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[15px] font-medium text-red-600 hover:bg-red-50"><Ban size={18}/>{iBlocked ? 'Unblock' : 'Block'}</button>}
                </div>
              </>}
            </div>
          </div>
          {chatMarket && <MarketPinnedBar {...chatMarket} />}
          {isMessenger && !isSelfChat && <LiveChatBar chat={{ kind:'dm', id:selectedUser.id }} myId={currentUser?.id} chatName={selectedUser.name} />}
          {!isMessenger && <ChatActivityIndicator activity={partnerActivity} className="shrink-0 border-b border-slate-100 bg-white" />}
          {searchOpen && <div data-testid="chat-search" className="flex shrink-0 items-center gap-1 border-b border-slate-200 bg-white px-2 py-1.5">
            <button type="button" onClick={()=>{setSearchOpen(false);setSearchText('');}} aria-label="Close search" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-[#F0F2F5]"><ArrowLeft size={19}/></button>
            <input autoFocus type="search" value={searchText} onChange={e=>setSearchText(e.target.value)} onKeyDown={e=>{ if(e.key==='Enter' && searchMatches.length){ e.preventDefault(); setSearchIndex(i=>(i-1+searchMatches.length)%searchMatches.length); } }} placeholder="Search in this chat" aria-label="Search in this chat" className="h-9 min-w-0 flex-1 rounded-full bg-[#F0F2F5] px-3 text-[15px] outline-none focus:ring-2 focus:ring-[#0B5C3F]/30"/>
            <span className="shrink-0 px-1 text-xs text-[#667781]" aria-live="polite" data-testid="chat-search-count">{searchText.trim() ? (searchMatches.length ? `${searchIndex+1} of ${searchMatches.length}` : 'No results') : ''}</span>
            <button type="button" disabled={searchMatches.length<2} onClick={()=>setSearchIndex(i=>(i-1+searchMatches.length)%searchMatches.length)} aria-label="Older match" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-[#F0F2F5] disabled:opacity-40"><ChevronUp size={19}/></button>
            <button type="button" disabled={searchMatches.length<2} onClick={()=>setSearchIndex(i=>(i+1)%searchMatches.length)} aria-label="Newer match" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-[#F0F2F5] disabled:opacity-40"><ChevronDown size={19}/></button>
          </div>}
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <ChatWallpaperLayer wallpaper={chatWallpaper} />
          <div ref={messagesContainerRef} data-testid="chat-messages" onScroll={e=>{ const c=e.currentTarget; isNearBottomRef.current = c.scrollHeight - c.clientHeight - c.scrollTop <= 120; }} className={`ec-chat-font-${chatFont} relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain px-3 pt-3 pb-3 sm:px-[6%]`}>
            {olderOnServer && sortedMessages.length>0 && <button type="button" onClick={()=>void loadOlderMessages()} disabled={loadingOlder} data-testid="load-older" className="mx-auto mb-2 rounded-full bg-white px-4 py-1.5 text-[13px] font-semibold text-[#0B5C3F] shadow-sm hover:bg-[#F0F2F5] disabled:opacity-60">{loadingOlder ? 'Loading…' : 'Load earlier messages'}</button>}
            {loadingChat && sortedMessages.length===0 && <p className="m-auto text-sm text-slate-500">Loading messages…</p>}
            {!loadingChat && !hasLoadedChat && sortedMessages.length===0 && <p className="m-auto max-w-xs text-center text-sm text-slate-500">{isOnline ? <>Unable to load messages. <button type="button" onClick={()=>{setSendError('');setChatReloadKey(key=>key+1);}} className="font-bold underline">Retry</button></> : 'Offline. Reconnect to load messages.'}</p>}
            {showAssistantGreeting && <div data-testid="assistant-greeting" role="status" className="mb-2 flex justify-start">
              <div className={`relative max-w-[85%] rounded-lg rounded-tl-none bg-white py-1.5 pl-2 pr-9 text-[14.5px] leading-[19px] text-[#111B21] ${BUBBLE_SHADOW}`}>
                <AutoReplyLabel />
                <p>{ASSISTANT_GREETING}</p>
                <button type="button" onClick={()=>setGreetingClosed(closed=>({...closed,[selectedUserId||'']:true}))} aria-label="Close E-Chat Assistant message" className="absolute right-1 top-1 grid h-7 w-7 place-items-center rounded-full text-[#667781] hover:bg-black/5"><X size={15}/></button>
              </div>
            </div>}
            {!loadingChat && hasLoadedChat && sortedMessages.length===0 && !showAssistantGreeting && <p className="m-auto max-w-xs text-center text-sm text-slate-500">No messages yet. Say hi to start chatting.</p>}
            {sortedMessages.map((m,index)=>{
              const previous=sortedMessages[index-1];
              const newDay=!previous||startOfDay(previous.createdAt)!==startOfDay(m.createdAt);
              const tail=newDay||previous.senderId!==m.senderId;
              return <React.Fragment key={m._id}>
                {newDay&&<DayPill time={m.createdAt}/>}
                <div className={`flex flex-col ${tail&&!newDay?'mt-2':'mt-0.5'}`}>
                  {m.forwarded && !m.deletedForEveryone && <ForwardedLabel isMine={m.senderId===currentUser?.id} from={isSelfChat ? m.forwardedFrom?.name : undefined} />}
                  <SwipeableMessage id={m._id} isMine={m.senderId===currentUser?.id} highlighted={highlightId===m._id} onReply={()=>startReply(m)} onLongPress={()=>setActionFor(m)}><MessageBubble message={m} isMine={m.senderId===currentUser?.id} tail={tail} onCallBack={video=>startDmCall(video?'video':'audio')} onOpenMedia={openMedia} onDownload={item=>void downloadAttachment(item)} onShare={item=>void shareAttachment(item)} onQuoteClick={scrollToMessage} partnerName={selectedUser?.name} myId={currentUser?.id} starred={starredIds.has(m._id)}/></SwipeableMessage>
                  {!m.deletedForEveryone && <ReactionChips reactions={m.reactions} myId={currentUser?.id} isMine={m.senderId===currentUser?.id} onToggle={emoji=>void reactTo(m, m.reactions?.[currentUser?.id||'']===emoji?null:emoji)} />}
                </div>
              </React.Fragment>;
            })}
            {queuedHere.map(item=><QueuedBubble key={item.id} item={item} />)}
          </div>
          </div>
          {iBlocked ? <div data-testid="blocked-bar" className="z-10 flex shrink-0 flex-col items-center gap-1 border-t border-slate-200 bg-white px-4 py-3 text-center">
            <p className="text-sm text-[#54656F]">{`You blocked ${selectedUser.name}. You can't send or get messages and calls.`}</p>
            <button type="button" onClick={()=>void toggleBlock(false)} disabled={chatActionBusy} className="rounded-md px-3 py-1.5 text-sm font-semibold text-[#0B5C3F] hover:bg-[#F0F2F5] disabled:opacity-60">{chatActionBusy ? 'Unblocking…' : 'Unblock'}</button>
          </div> :
          <div className="z-10 shrink-0">{isMessenger && <ChatActivityIndicator activity={partnerActivity} className="ec-typing shrink-0 px-3" />}<div className="md:hidden"><OfflineQueueBanner uid={currentUser?.id} compact /></div><UploadTray chat={selectedUserId ? { kind:'dm', id:selectedUserId } : null} /><MessageComposer chatApp={isMessenger} enterIsSend={chatSettings.enterIsSend !== false} key={selectedUserId||'none'} focusSignal={focusSignal} editing={Boolean(editing)} topBar={editing ? <div className="mb-2 flex items-center gap-2 rounded-xl bg-[#E7F1EC] px-3 py-2 ring-1 ring-[#0B5C3F]/25"><Pencil size={16} className="shrink-0 text-[#0B5C3F]"/><span className="min-w-0 flex-1"><span className="block text-xs font-bold text-[#0B5C3F]">Editing message</span><span className="block truncate text-xs text-slate-600">{editing.text}</span></span><button type="button" onClick={cancelEdit} aria-label="Cancel editing" className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-slate-500 hover:bg-[#E4E6EB]"><X size={16}/></button></div> : replyTo ? <ReplyQuote name={replyTo.senderId===currentUser?.id ? 'You' : (selectedUser?.name || 'Message')} preview={`Replying to ${replyTo.senderId===currentUser?.id ? 'yourself' : (selectedUser?.name?.split(' ')[0] || 'message')}: ${messagePreview(replyTo)}`} onClose={()=>setReplyTo(null)} /> : null} value={draft} onChange={setDraft} onSend={()=>{ myActivity.sent(); return send(); }} onSendMedia={text=>{ myActivity.sent(); return sendMedia(text); }} onSendAttachments={(files,caption)=>{ myActivity.sent(); return sendAttachments(files,caption); }} sending={sending} uploadStatus={uploadStatus} onTyping={myActivity.typed} onRecording={myActivity.recording} cardActions={isMessenger ? { onLocation:()=>setCardSheet('location'), onPoll:()=>setCardSheet('poll'), onContact:()=>{ setPeopleWanted(true); setCardSheet('contact'); }, onEvent:()=>setCardSheet('event') } : undefined}
            onSendMediaItems={sendMediaItems} mediaRecipient={selectedUser?.name} viewOnceOn={Boolean(advancedSecurity?.viewOnce) && !isSelfChat && selectedUserId!==currentUser?.id} quickReplies={isMessenger && currentUser?.id ? { uid: currentUser.id, recipientName: selectedUser?.name } : undefined}/></div>}
          {cardSheet==='location' && <Suspense fallback={null}><LocationSheet onSend={draft=>sendCard({location:draft})} onClose={()=>setCardSheet(null)} /></Suspense>}
          {cardSheet==='poll' && <Suspense fallback={null}><PollSheet onSend={draft=>sendCard({poll:draft})} onClose={()=>setCardSheet(null)} /></Suspense>}
          {cardSheet==='event' && <Suspense fallback={null}><EventSheet onSubmit={(draft, extra)=>sendCard({event:draft}, extra)} onClose={()=>setCardSheet(null)} /></Suspense>}
          {contactInfoOpen && currentUser && <Suspense fallback={null}><ContactInfo person={selectedUser} myId={currentUser.id} presence={lastSeenLabel(onlineSet.has(selectedUser.id), selectedUser.lastSeen) || ''} blocked={iBlocked} refreshKey={messages[messages.length-1]?._id}
            onClose={()=>setContactInfoOpen(false)}
            onCall={type=>{ setContactInfoOpen(false); startDmCall(type); }}
            onSearch={()=>{ setContactInfoOpen(false); setSearchOpen(true); setSearchText(''); }}
            onOpenLibrary={()=>setLibraryOpen(true)}
            onOpenMessage={id=>{ setContactInfoOpen(false); window.setTimeout(()=>goToMessage(id), 60); }}
            onOpenGroup={id=>{ setContactInfoOpen(false); selectGroup(id); }}
            onViewProfile={()=>onViewProfile(selectedUser.id)}
            onBlock={async block=>{ await toggleBlock(block); }} /></Suspense>}
          {libraryOpen && <Suspense fallback={null}><ChatMediaLibrary chat={{ kind:'dm', id:selectedUser.id }} title={selectedUser.name} refreshKey={messages[messages.length-1]?._id} onClose={()=>setLibraryOpen(false)} /></Suspense>}
          {cardSheet==='contact' && <Suspense fallback={null}><ContactSheet people={forwardPeople} loading={loadingContacts} myId={currentUser?.id} onSend={sendContacts} onClose={()=>setCardSheet(null)} /></Suspense>}
          {actionFor && <MessageActionSheet onStar={isMessenger && canStar(actionFor) ? ()=>{ const target=actionFor; setActionFor(null); void toggleStar(target._id).catch(err=>setMediaNotice(friendlyError(err,'Could not save. Please try again.'))); } : undefined} starred={starredIds.has(actionFor._id)} onReact={canReact(actionFor) ? emoji=>{ const target=actionFor; setActionFor(null); void reactTo(target, emoji); } : undefined} myReaction={actionFor.reactions?.[currentUser?.id||'']} onForward={canForward(actionFor) ? ()=>{ setForwardFor(actionFor); setActionFor(null); } : undefined} onReport={actionFor.senderId!==currentUser?.id && !isSendingMessage(actionFor) && !String(actionFor._id).startsWith('msg_') ? ()=>{ setReportFor(actionFor); setActionFor(null); } : undefined} onTranslate={translateAction ? ()=>{ translateAction.run(); setActionFor(null); } : undefined} translateLabel={translateAction?.label} preview={messagePreview(actionFor)} canEdit={canEditMessage(actionFor)} canCopy={isPlainText(actionFor)} onReply={()=>startReply(actionFor)} onCopy={()=>copyMessage(actionFor)} onEdit={()=>startEdit(actionFor)} onDelete={()=>{ const target=actionFor; setActionFor(null); setDeleteError(''); setDeleteFor(target); }} onClose={()=>setActionFor(null)} />}
          {forwardFor && <ForwardSheet preview={messagePreview(forwardFor)} people={forwardPeople} self={isMessenger && currentUser ? currentUser : undefined} onSend={person=>forwardTo(forwardFor, person)} onClose={()=>setForwardFor(null)} />}
          {reportFor && selectedUser && <ReportMessageSheet name={selectedUser.name} onSend={reason=>api.reportDm(reportFor._id, reason)} onClose={()=>setReportFor(null)} onBlock={()=>{ setReportFor(null); void toggleBlock(true); }} />}
          {deleteFor && <DeleteMessageModal canDeleteForEveryone={!isSelfChat && deleteFor.senderId===currentUser?.id && !deleteFor.deletedForEveryone} busy={deleteBusy} error={deleteError} onEveryone={()=>void confirmDelete('everyone')} onMe={()=>void confirmDelete('me')} onCancel={()=>setDeleteFor(null)} />}
          {exportChatWith && currentUser && <ExportChatSheet me={{ id: currentUser.id, name: currentUser.name }} target={{ kind: 'chat', id: exportChatWith.id, name: exportChatWith.name }} onClose={() => setExportChatWith(null)} />}
          {clearOpen && <ConfirmDialog title="Clear this chat?" message="Are you sure you want to clear all messages in this chat? This cannot be undone." confirmLabel="Clear chat" busy={clearBusy} error={clearError} onConfirm={()=>void confirmClearChat()} onCancel={()=>setClearOpen(false)} />}
          {deleteChatOpen && <ConfirmDialog title="Delete this chat?" message={`All messages will be deleted for you and the chat leaves your list. ${selectedUser.name} keeps their copy. This cannot be undone.`} confirmLabel="Delete chat" busy={chatActionBusy} error={chatActionError} onConfirm={()=>void confirmDeleteChat()} onCancel={()=>setDeleteChatOpen(false)} />}
          {blockOpen && <ConfirmDialog title={`Block ${selectedUser.name}?`} message="Blocked people can't message or call you, and you can't message them. They are not told." confirmLabel="Block" busy={chatActionBusy} error={chatActionError} onConfirm={()=>void toggleBlock(true)} onCancel={()=>setBlockOpen(false)} />}
          {chatSheet === 'wallpaper' && currentUser && <WallpaperSheet uid={currentUser.id} partnerId={selectedUser.id} partnerName={selectedUser.name} onClose={()=>setChatSheet(null)} />}
          {chatSheet === 'mute' && currentUser && <MuteSheet uid={currentUser.id} partnerId={selectedUser.id} partnerName={selectedUser.name} onClose={()=>setChatSheet(null)} />}
          {chatSheet === 'disappearing' && currentUser && <DisappearingSheet uid={currentUser.id} partnerId={selectedUser.id} partnerName={selectedUser.name} onClose={()=>setChatSheet(null)} />}
          {chatSheet === 'settings' && currentUser && <GeneralChatSettingsSheet uid={currentUser.id} onClose={()=>setChatSheet(null)} />}
        </> : <div className="hidden flex-1 flex-col items-center justify-center text-center md:flex"><div className="mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-[#E7F1EC] text-[#0B5C3F]"><MessageSquare size={28}/></div><h2 className="font-semibold text-[#1A1A1A]">Your messages</h2><p className="mt-1 text-sm text-[#65676B]">Choose a chat or start a new one.</p></div>}
      </section>
    </div>
    {mediaNotice && <div role="status" className="border-t border-[#DADDE1] bg-[#E7F1EC] px-4 py-2 text-sm text-[#0B5C3F]">{mediaNotice}</div>}
    {sendError && (failedSend && sendError==='Failed to send, tap to retry'
      ? <button type="button" role="alert" onClick={()=>void send()} className="block w-full border-t border-rose-100 bg-rose-50 px-4 py-2 text-left text-sm font-semibold text-rose-700">{sendError}</button>
      : <div role="alert" className="border-t border-rose-100 bg-rose-50 px-4 py-2 text-sm text-rose-700">{sendError}</div>)}
    {createGroupOpen && <Suspense fallback={null}><CreateGroupSheet people={forwardPeople} loadingPeople={loadingContacts} onClose={()=>setCreateGroupOpen(false)} onCreated={(group,note)=>{ setCreateGroupOpen(false); setShowContacts(false); setGroupRows(previous=>[{group,lastMessage:null,unreadCount:0},...previous.filter(row=>row.group.id!==group.id)]); selectGroup(group.id); if(note) setMediaNotice(note); }} /></Suspense>}
    {viewerIndex!==null&&<ChatMediaViewer items={mediaItems} index={viewerIndex} onIndexChange={setViewerIndex} onClose={()=>setViewerIndex(null)}/>}

  </section></ChatCardsContext.Provider>;
};