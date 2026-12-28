import { CallIcon } from './chat/ChatIcons';
import { withRetry } from '../services/retry';
import { newClientId } from '../services/outbox';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { describeActivity, dmChatId, useActivitySender, useChatActivity } from '../services/chatActivity';
import { ChatMediaGate } from './LowData';
import { User, Message } from '../types';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { UserAvatar } from './UserAvatar';
import { profileClick } from '../utils/profileNav';
import { api } from '../services/api';
import { assetUrl } from '../services/apiBase';
import { VoiceRecorder } from './VoiceRecorder';
import { VideoLinkCard } from './VideoLinkCard';
import { LinkPreviewCard } from './LinkPreviewCard';
import {
  Phone,
  Video,
  X,
  Minus,
  Send,
  Image,
  Smile,
  Mic,
  Check,
  CheckCheck,
  Play,
  Pause,
  Pencil,
  Download
  , Volume2, VolumeX, MoreVertical, Copy, CornerUpLeft, Trash2
} from 'lucide-react';
import { playSound, setChatSoundVolume } from '../utils/sounds';
import { echatAlert } from './EchatDialog';
import { friendlyError } from '../services/friendlyError';
import { saveMediaToDevice, savedMessage } from '../utils/saveMedia';
import { ChatMediaViewer } from './ChatMediaViewer';

interface ChatFloatingWindowProps {
  partner: User;
  onClose: () => void;
}

export const ChatFloatingWindow: React.FC<ChatFloatingWindowProps> = ({ partner: initialPartner, onClose }) => {
  const { user } = useAuth();
  const [partner, setPartner] = useState(initialPartner);
  const {
    onlineUserIds,
    typingUsers,
    sendTyping,
    markSeen,
    startCall,
    onNewMessage,
    onMessageUpdated,
    onMessageDeleted
  } = useSocket();

  const [messages, setMessages] = useState<Message[]>([]);
  const [inputText, setInputText] = useState('');
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const [voiceVolume, setVoiceVolume] = useState(100);
  const [voiceBoost, setVoiceBoost] = useState(true);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingMessageText, setEditingMessageText] = useState('');
  const [isUploadingFiles, setIsUploadingFiles] = useState(false);
  /** A message that really could not be sent (shown above the box, never as a pop-up). */
  const [sendNote, setSendNote] = useState('');
  const [uploadProgress, setUploadProgress] = useState(0);
  const [soundEnabled, setSoundEnabled] = useState(() => localStorage.getItem('echat_chat_sound') !== 'false');
  const [photoOpen, setPhotoOpen] = useState<string | null>(null);
  // Save to the phone quietly (no browser tab, no link), then a short "Saved to Gallery".
  const saveAttachment = async (url: string, name?: string) => {
    try { await saveMediaToDevice(url, 0, name); echatAlert(savedMessage()); }
    catch (error) { echatAlert(friendlyError(error, 'Could not save. Please try again.')); }
  };
  const [messageMenuId, setMessageMenuId] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const voiceAudioContextRef = useRef<AudioContext | null>(null);
  const voiceGainRef = useRef<GainNode | null>(null);
  const typingTimeoutRef = useRef<any>(null);
  const longPressTimerRef = useRef<number | null>(null);

  const isPartnerOnline = onlineUserIds.includes(partner.id);
  // "… is typing" / "… is recording a voice message" (Firestore listener + socket), like WhatsApp.
  const activityChatId = user?.id ? dmChatId(user.id, partner.id) : null;
  const partnerActivity = useChatActivity(activityChatId, user?.id);
  const activityInfo = describeActivity(partnerActivity, false);
  const activityReceivers = useMemo(() => [partner.id], [partner.id]);
  const myActivity = useActivitySender(activityChatId, user ? { id: user.id, name: user.name } : null, activityReceivers);
  const isPartnerTyping = Boolean(typingUsers[partner.id]) || Boolean(activityInfo);

  useEffect(() => setPartner(initialPartner), [initialPartner]);
  useEffect(() => {
    const key = 'echat_active_chat';
    if (!isMinimized) localStorage.setItem(key, partner.id);
    else if (localStorage.getItem(key) === partner.id) localStorage.removeItem(key);
    return () => { if (localStorage.getItem(key) === partner.id) localStorage.removeItem(key); };
  }, [partner.id, isMinimized]);
  useEffect(() => {
    const updatePartner = (event: Event) => {
      const updated = (event as CustomEvent<Partial<User>>).detail;
      if (updated?.id === partner.id) setPartner(current => ({ ...current, ...updated }));
    };
    window.addEventListener('echat:profile-updated', updatePartner);
    return () => window.removeEventListener('echat:profile-updated', updatePartner);
  }, [partner.id]);

  // Load chat history
  const loadMessages = async () => {
    if (!user) return;
    try {
      const history = await api.getMessages(partner.id);
      setMessages(Array.isArray(history) ? history : []);
      markSeen(partner.id);
      await api.markMessagesSeen(partner.id);
    } catch (err) {
      console.error('Error fetching messages:', err);
      setMessages([]);
    }
  };

  useEffect(() => {
    loadMessages();
  }, [partner.id]);

  // Subscribe to real-time incoming messages
  useEffect(() => {
    const unsubscribe = onNewMessage((msg) => {
      if (
        (msg.senderId === partner.id && msg.receiverId === user?.id) ||
        (msg.senderId === user?.id && msg.receiverId === partner.id)
      ) {
        setMessages(prev => {
          if (prev.some(m => m.id === msg.id)) return prev;
          const pendingIndex = msg.senderId === user?.id ? prev.findIndex(m => m.id.startsWith('pending-') && m.senderId === msg.senderId && m.receiverId === msg.receiverId && m.text === msg.text && Math.abs(m.createdAt - msg.createdAt) < 15_000) : -1;
          if (pendingIndex < 0) return [...prev, msg];
          return [...prev.slice(0, pendingIndex), ...prev.slice(pendingIndex + 1), msg];
        });

        if (msg.senderId === partner.id) {
          markSeen(partner.id);
          api.markMessagesSeen(partner.id);
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [partner.id, user?.id]);

  useEffect(() => onMessageUpdated(message => {
    setMessages(current => current.map(item => item.id === message.id ? message : item));
    setEditingMessageId(null);
  }), [onMessageUpdated]);

  useEffect(() => onMessageDeleted(messageId => setMessages(current => current.filter(item => item.id !== messageId))), [onMessageDeleted]);

  const wasPartnerTyping = useRef(false);
  const lastTypingSound = useRef(0);
  useEffect(() => {
    if (isPartnerTyping && !wasPartnerTyping.current && Date.now() - lastTypingSound.current >= 3000) {
      playSound('typing');
      lastTypingSound.current = Date.now();
    }
    wasPartnerTyping.current = isPartnerTyping;
  }, [isPartnerTyping]);

  useEffect(() => {
    const syncSound = () => setSoundEnabled(localStorage.getItem('echat_chat_sound') !== 'false');
    window.addEventListener('echat:chat-sound-settings', syncSound);
    return () => window.removeEventListener('echat:chat-sound-settings', syncSound);
  }, []);

  // Scroll to bottom on new messages
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isPartnerTyping]);

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInputText(e.target.value);
    e.target.style.height = '48px';
    e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;

    // Trigger typing indicator
    myActivity.typed(e.target.value);
    sendTyping(partner.id, true);
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      sendTyping(partner.id, false);
    }, 1500);
  };

  const handleSend = async (mediaData?: { mediaUrl: string; mediaType: 'image' | 'video' | 'audio'; audioDuration?: number }, attachments?: { url: string; name: string; mimeType: string; size: number }[]) => {
    if ((!inputText.trim() && !mediaData && !attachments?.length) || !user) return;

    const payload = {
      receiverId: partner.id,
      text: inputText.trim() || undefined,
      ...(mediaData && {
        mediaUrl: mediaData.mediaUrl,
        mediaType: mediaData.mediaType,
        audioDuration: mediaData.audioDuration
      }),
      ...(attachments?.length ? { attachments } : {})
    };

    const pendingId = `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const pendingMessage: Message = { id: pendingId, ...payload, senderId: user.id, status: 'sent', createdAt: Date.now() };
    setMessages(prev => [...prev, pendingMessage]);
    setInputText('');
    sendTyping(partner.id, false);
    myActivity.sent();

    setSendNote('');
    // One id for this message: trying again (lost answer, a network blip) can never make a second copy.
    const clientId = newClientId();
    try {
      const sent = await withRetry(() => api.sendMessage({ ...payload, clientId }), { feature: 'main-chat-window', op: 'send', offlineWaitMs: 60_000 });
      setMessages(prev => [...prev.filter(m => m.id !== pendingId && m.id !== sent.id), sent]);
      playSound('message_out');
    } catch (err) {
      console.error('Failed to send message:', err);
      setMessages(prev => prev.filter(message => message.id !== pendingId));
      if (payload.text) setInputText(current => current || payload.text || '');
      setSendNote(friendlyError(err, 'Not sent. Check your connection and try again.'));
    }
  };

  const handleVoiceSend = (audioUrl: string, durationSecs: number) => {
    setIsRecordingVoice(false);
    myActivity.recording(false);
    handleSend({
      mediaUrl: audioUrl,
      mediaType: 'audio',
      audioDuration: durationSecs
    });
  };

  const handleEditMessage = async (messageId: string) => {
    try {
      const updated = await api.editMessage(messageId, editingMessageText.trim());
      setMessages(current => current.map(item => item.id === updated.id ? updated : item));
      setEditingMessageId(null);
    } catch (error) {
      echatAlert(friendlyError(error, 'Could not edit this message.'));
    }
  };

  const startEditing = (message: Message) => {
    setMessageMenuId(null);
    if (!message.text || message.mediaUrl || message.mediaType || message.attachments?.length) {
      echatAlert('Only text messages can be edited.');
      return;
    }
    if (Date.now() - message.createdAt > 15 * 60 * 1000) {
      echatAlert('You can no longer edit this message.');
      return;
    }
    setEditingMessageId(message.id);
    setEditingMessageText(message.text);
  };

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) window.clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = null;
  };

  const deleteMessageForMe = async (messageId: string) => {
    try {
      await api.deleteMessage(messageId);
      setMessages(current => current.filter(item => item.id !== messageId));
      setMessageMenuId(null);
    } catch (error) {
      echatAlert(friendlyError(error, 'Could not delete this message.'));
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    if (files.length > 10) { echatAlert('Choose up to 10 files at a time.'); return; }
    if (files.some(file => file.size > 15 * 1024 * 1024)) { echatAlert('Each file must be 15 MB or smaller.'); return; }
    setIsUploadingFiles(true);
    setUploadProgress(0);
    try {
      const attachments = [];
      for (let index = 0; index < files.length; index++) {
        const file = files[index];
        attachments.push({ url: await api.uploadFile(file), name: file.name, mimeType: file.type || 'application/octet-stream', size: file.size });
        setUploadProgress(Math.round(((index + 1) / files.length) * 100));
      }
      await handleSend(undefined, attachments);
    } catch (error) {
      echatAlert(friendlyError(error, 'Could not upload the selected files.'));
    } finally {
      setIsUploadingFiles(false);
      setUploadProgress(0);
    }
  };

  const playVoiceMessage = (msgId: string, url?: string) => {
    if (!url) return;
    if (playingAudioId === msgId) {
      audioPlayerRef.current?.pause();
      setPlayingAudioId(null);
    } else {
      if (audioPlayerRef.current) audioPlayerRef.current.pause();
      const audio = new Audio(url);
      audioPlayerRef.current = audio;
      try {
        const Ctx = window.AudioContext || (window as any).webkitAudioContext;
        const context: AudioContext = new Ctx(); const source = context.createMediaElementSource(audio); const gain = context.createGain();
        gain.gain.value = Math.min(2, voiceVolume / 100 * (voiceBoost ? 1.8 : 1)); source.connect(gain).connect(context.destination);
        voiceAudioContextRef.current = context; voiceGainRef.current = gain; void context.resume();
      } catch { audio.volume = 1; }
      setPlayingAudioId(msgId);
      audio.play().catch(() => {});
      audio.onended = () => setPlayingAudioId(null);
    }
  };

  const emojis = ['👍', '❤️', '😂', '🔥', '🎉', '👏', '😍', '🙌', '🙏', '👋', '💯'];

  if (isMinimized) {
    return (
      <div
        onClick={() => setIsMinimized(false)}
        className="ec-human fixed bottom-0 right-4 sm:right-20 z-40 bg-white border border-slate-200 rounded-t-2xl shadow-md px-4 py-2.5 flex items-center gap-3 cursor-pointer hover:bg-slate-50 transition w-64"
      >
        <div className="relative">
          <UserAvatar src={partner.avatar} name={partner.name} size={32} />
          {isPartnerOnline && (
            <span className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-emerald-500 rounded-full ring-2 ring-white" />
          )}
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-xs font-bold text-slate-800 truncate">{partner.name}</p>
          <p className="text-[10px] text-slate-500">{isPartnerOnline ? 'Active now' : 'Offline'}</p>
        </div>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          className="text-slate-400 hover:text-slate-700 p-1"
        >
          <X size={14} />
        </button>
      </div>
    );
  }

  return (
    <div className="ec-human fixed inset-x-0 bottom-0 z-40 h-[100dvh] w-full min-w-0 rounded-t-2xl border border-slate-200 bg-white shadow-md flex flex-col overflow-hidden animate-in slide-in-from-bottom-2 pb-[env(safe-area-inset-bottom)] sm:inset-auto sm:bottom-0 sm:right-16 sm:h-[min(460px,calc(100dvh-env(safe-area-inset-bottom)))] sm:w-[350px] sm:rounded-lg sm:pb-0">
      {/* Header */}
      <div className="px-3.5 py-2.5 bg-white border-b border-slate-100 flex items-center justify-between shadow-xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="relative">
            <span onClick={profileClick(partner.id)} title={`View ${partner.name}'s profile`} className="inline-flex"><UserAvatar src={partner.avatar} name={partner.name || 'Echat user'} size={36} className="cursor-pointer" /></span>
            {isPartnerOnline && (
              <span className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-emerald-500 rounded-full ring-2 ring-white" />
            )}
          </div>
          <div className="min-w-0">
            <h4 className="text-sm font-bold text-slate-900 truncate leading-tight">{partner.name}</h4>
            <p className="text-[11px] font-medium text-slate-500 leading-tight">
              {isPartnerOnline ? 'Active now' : 'Offline'}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-0.5 text-[#0B5C3F]">
          <button type="button" onClick={() => { const enabled = !soundEnabled; setSoundEnabled(enabled); localStorage.setItem('echat_chat_sound', String(enabled)); }} aria-label={soundEnabled ? 'Turn chat sounds off' : 'Turn chat sounds on'} title={soundEnabled ? 'Chat sounds on' : 'Chat sounds off'} className="grid h-9 w-8 place-items-center rounded-full text-slate-500 hover:bg-slate-100">
            {soundEnabled ? <Volume2 size={17} /> : <VolumeX size={17} />}
          </button>
          <button
            onClick={() => startCall(partner.id, partner.name, partner.avatar, 'audio')}
            className="inline-flex h-9 items-center gap-1 rounded-full px-2 text-[#0B5C3F] hover:bg-[#F0F2F5] transition cursor-pointer"
            title="Voice call"
            aria-label="Voice call"
          >
            <Phone size={17} /><span className="text-[11px] font-bold">Voice</span>
          </button>
          <button
            onClick={() => startCall(partner.id, partner.name, partner.avatar, 'video')}
            className="inline-flex h-9 items-center gap-1 rounded-full px-2 text-[#0B5C3F] hover:bg-[#F0F2F5] transition cursor-pointer"
            title="Video call"
            aria-label="Video call"
          >
            <Video size={17} /><span className="text-[11px] font-bold">Video</span>
          </button>
          <button
            onClick={() => setIsMinimized(true)}
            className="grid h-9 w-8 place-items-center text-slate-500 hover:bg-slate-100 rounded-full transition"
            title="Minimize"
          >
            <Minus size={16} />
          </button>
          <button
            onClick={onClose}
            className="grid h-9 w-8 place-items-center text-slate-500 hover:bg-slate-100 rounded-full transition"
            title="Close"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Messages Feed */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-2 bg-[#FAFBFD]">
        {messages.map((msg, idx) => {
          const isMe = msg.senderId === user?.id;
          return (
            <div
              key={msg.id || idx}
              className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
              onTouchStart={() => { clearLongPress(); longPressTimerRef.current = window.setTimeout(() => setMessageMenuId(msg.id), 550); }}
              onTouchEnd={clearLongPress}
              onTouchMove={clearLongPress}
            >
              <div
                className={`max-w-[78%] rounded-2xl px-3.5 py-2 text-sm ${
                  isMe
                    ? 'bg-[#0B5C3F] text-white rounded-br-xs'
                    : 'bg-[#F0F2F5] text-[#1A1A1A] rounded-bl-xs'
                }`}
              >
                {/* Media Image or Video */}
                {msg.mediaUrl && msg.mediaType === 'image' && (
                  <ChatMediaGate url={msg.mediaUrl} kind="image"><img
                    src={msg.mediaUrl}
                    alt="attachment"
                    className="rounded-xl max-h-48 w-full object-cover mb-1.5 cursor-pointer"
                    onClick={() => window.open(msg.mediaUrl, '_blank')}
                  /></ChatMediaGate>
                )}

                {msg.mediaUrl && msg.mediaType === 'video' && (
                  <ChatMediaGate url={msg.mediaUrl} kind="video"><video
                    src={msg.mediaUrl}
                    controls
                    preload="metadata"
                    className="rounded-xl max-h-48 w-full object-cover mb-1.5"
                  /></ChatMediaGate>
                )}

                {msg.attachments?.map((attachment, attachmentIndex) => {
                  const url = assetUrl(attachment.url);
                  const isImage = attachment.mimeType.startsWith('image/');
                  const isVideo = attachment.mimeType.startsWith('video/');
                  return <div key={`${msg.id}-file-${attachmentIndex}`} className="mb-2 min-w-36 max-w-full">
                    {isImage ? <ChatMediaGate url={url} kind="image" size={attachment.size} name={attachment.name}><button type="button" onClick={() => setPhotoOpen(url)} aria-label="Open photo full screen" className="block"><img src={url} alt="Photo" loading="lazy" className="max-h-48 rounded-lg object-cover" /></button></ChatMediaGate>
                      : isVideo ? <ChatMediaGate url={url} kind="video" size={attachment.size} name={attachment.name}><video src={url} controls playsInline preload="metadata" className="max-h-48 max-w-full rounded-lg" /></ChatMediaGate>
                      : <button type="button" onClick={() => void saveAttachment(url, attachment.name)} className="flex items-center gap-2 rounded-lg border border-current/20 p-2 text-xs"><Download size={14} />{attachment.name}</button>}
                    {(isImage || isVideo) && <div className="mt-1 flex justify-end text-[10px] opacity-80"><button type="button" onClick={() => void saveAttachment(url)} aria-label="Save to phone" className="underline">Save</button></div>}
                  </div>;
                })}

                {/* Voice Note Audio Player */}
                {msg.mediaType === 'audio' && (
                  <div className="flex items-center gap-2 py-1">
                    <button
                      onClick={() => playVoiceMessage(msg.id, msg.mediaUrl)}
                      className={`w-7 h-7 rounded-full flex items-center justify-center transition ${
                        isMe ? 'bg-white text-[#0B5C3F]' : 'bg-[#0B5C3F] text-white'
                      }`}
                    >
                      {playingAudioId === msg.id ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
                    </button>
                    <div className="flex items-center gap-0.5">
                      <span className="w-1 h-3 bg-current opacity-60 rounded-full" />
                      <span className="w-1 h-5 bg-current opacity-90 rounded-full" />
                      <span className="w-1 h-2 bg-current opacity-60 rounded-full" />
                      <span className="w-1 h-6 bg-current rounded-full" />
                      <span className="w-1 h-4 bg-current opacity-80 rounded-full" />
                    </div>
                    <span className="text-[11px] font-mono font-medium opacity-90">
                      {msg.audioDuration ? `${msg.audioDuration}s` : 'Voice note'}
                    </span>
                    <label className="ml-2 flex items-center gap-1 text-[10px] opacity-90">Vol<input aria-label="Voice note volume" type="range" min="0" max="200" value={voiceVolume} onChange={event => { const volume = Number(event.target.value); setVoiceVolume(volume); if (voiceGainRef.current) voiceGainRef.current.gain.value = Math.min(2, volume / 100 * (voiceBoost ? 1.8 : 1)); }} className="w-14" /></label>
                    <button type="button" onClick={() => { setVoiceBoost(value => !value); if (voiceGainRef.current) voiceGainRef.current.gain.value = Math.min(2, voiceVolume / 100 * (voiceBoost ? 1 : 1.8)); }} className="rounded bg-black/20 px-1.5 py-1 text-[10px] font-bold">Boost {voiceBoost ? 'On' : 'Off'}</button>
                  </div>
                )}

                {/* Text Content */}
                {msg.text && editingMessageId === msg.id ? (
                  <div className="min-w-52 space-y-2">
                    <textarea autoFocus value={editingMessageText} onChange={event => setEditingMessageText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void handleEditMessage(msg.id); } if (event.key === 'Escape') setEditingMessageId(null); }} maxLength={4000} rows={3} className="w-full rounded-lg border border-white/30 bg-white/10 p-2 text-sm text-current outline-none" />
                    <div className="flex justify-end gap-2"><button onClick={() => setEditingMessageId(null)} className="rounded-lg px-2 py-1 text-xs">Cancel</button><button onClick={() => void handleEditMessage(msg.id)} disabled={!editingMessageText.trim()} className="rounded-lg bg-white/20 px-2 py-1 text-xs font-bold disabled:opacity-50">Save</button></div>
                  </div>
                ) : msg.text?.match(/^__echat_missed_call__:(audio|video)$/) ? <div className="flex min-w-44 items-center gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#FDE2E4]"><CallIcon video={msg.text.endsWith(':video')} direction="missed" size={18} /></span><span className="min-w-0 flex-1"><b className="block text-xs">Missed {msg.text.endsWith(':video')?'video':'voice'} call</b><button type="button" onClick={()=>startCall(partner.id,partner.name,partner.avatar,msg.text?.endsWith(':video')?'video':'audio')} className="mt-1 text-xs font-bold underline">Call back</button></span></div> : msg.text && <><p className="leading-relaxed break-words">{msg.text}</p>{msg.editedAt && <span className="mt-1 block text-[10px] opacity-70">Edited · {new Date(msg.editedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}<VideoLinkCard text={msg.text} /><LinkPreviewCard text={msg.text} compact /></>}
              </div>

              {/* Status and Timestamp */}
              <div className="flex items-center gap-1 mt-0.5 px-1 text-[10px] text-slate-400 font-medium">
                <span>{new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                {isMe && (
                  <span className="ml-0.5">
                    {msg.status === 'seen' ? (
                      <span className="flex items-center text-[#0B5C3F] font-semibold" title="Seen">
                        <CheckCheck size={13} />
                      </span>
                    ) : msg.status === 'delivered' ? (
                      <span className="text-slate-400" title="Delivered">
                        <CheckCheck size={13} />
                      </span>
                    ) : (
                      <span className="text-slate-400" title="Sent">
                        <Check size={13} />
                      </span>
                    )}
                  </span>
                )}
                <div className="relative ml-1">
                  <button type="button" onClick={() => setMessageMenuId(current => current === msg.id ? null : msg.id)} className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-full hover:bg-slate-200" aria-label="Message options"><MoreVertical size={15} /></button>
                  {messageMenuId === msg.id && <div className={`absolute bottom-full z-20 mb-1 min-w-36 rounded-xl border border-slate-200 bg-white p-1 text-slate-800 shadow-md ${isMe ? 'right-0' : 'left-0'}`}>
                    {isMe && msg.text && !msg.text.startsWith('__echat_missed_call__:') && <button type="button" onClick={() => startEditing(msg)} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-xs font-semibold hover:bg-slate-100"><Pencil size={14} />Edit message</button>}
                    <button type="button" onClick={() => { if (msg.text) void navigator.clipboard?.writeText(msg.text); setMessageMenuId(null); }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-xs font-semibold hover:bg-slate-100"><Copy size={14} />Copy text</button>
                    <button type="button" onClick={() => { setInputText(value => `${value}${value ? '\n' : ''}> ${msg.text || 'Message'}\n`); setMessageMenuId(null); }} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-xs font-semibold hover:bg-slate-100"><CornerUpLeft size={14} />Reply</button>
                    <button type="button" onClick={() => void deleteMessageForMe(msg.id)} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-xs font-semibold text-rose-600 hover:bg-rose-50"><Trash2 size={14} />Delete for me</button>
                  </div>}
                </div>
              </div>
            </div>
          );
        })}

        {/* Typing indicator bubble */}
        {isPartnerTyping && (
          <div className="flex items-center gap-2 text-slate-500 text-xs py-1">
            <UserAvatar src={partner.avatar} name={partner.name} size={24} />
            <div className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 ${activityInfo?.recording ? 'border-red-200 bg-red-50 text-red-600' : 'border-slate-200 bg-white'}`}>
              {activityInfo && <span className="font-semibold">{activityInfo.text}</span>}
              {!activityInfo?.recording && <>
                <span className="w-1.5 h-1.5 bg-[#0B5C3F] rounded-full animate-bounce [animation-delay:0ms]" />
                <span className="w-1.5 h-1.5 bg-[#0B5C3F] rounded-full animate-bounce [animation-delay:150ms]" />
                <span className="w-1.5 h-1.5 bg-[#0B5C3F] rounded-full animate-bounce [animation-delay:300ms]" />
              </>}
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Emoji Picker Popover */}
      {showEmojiPicker && (
        <div className="p-2 border-t border-slate-200 bg-white grid grid-cols-6 gap-2">
          {emojis.map((emoji) => (
            <button
              key={emoji}
              onClick={() => {
                setInputText(prev => prev + emoji);
                setShowEmojiPicker(false);
              }}
              className="text-lg p-1 hover:bg-slate-100 rounded-lg transition"
            >
              {emoji}
            </button>
          ))}
        </div>
      )}

      {/* Footer / Input Area */}
      <div className="sticky bottom-0 z-50 w-full shrink-0 box-border p-2.5 bg-white border-t border-slate-100 touch-pan-y">
        {sendNote && <p role="status" data-testid="chat-window-send-note" className="mb-1.5 px-1 text-[12px] text-[#65676B]">{sendNote}</p>}
        {isUploadingFiles && <div className="mb-2"><div className="mb-1 flex justify-between text-[10px] text-slate-500"><span>Uploading attachments…</span><span>{uploadProgress}%</span></div><div className="h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-[#0B5C3F] transition-all" style={{ width: `${uploadProgress}%` }} /></div></div>}
        {isRecordingVoice ? (
          <VoiceRecorder
            onSendVoice={handleVoiceSend}
            onCancel={() => { setIsRecordingVoice(false); myActivity.recording(false); }}
          />
        ) : (
          <div className="flex w-full min-w-0 items-end gap-1.5">
            <label className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center text-[#0B5C3F] hover:bg-[#F0F2F5] rounded-full cursor-pointer transition">
              <Image size={18} />
              <input
                type="file"
                accept="image/*,video/*,.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                multiple
                className="hidden"
                onChange={handleImageUpload}
              />
            </label>

            <button
              onClick={() => { setIsRecordingVoice(true); myActivity.recording(true); }}
              className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center text-[#0B5C3F] hover:bg-[#F0F2F5] rounded-full transition"
              title="Record Voice Note"
            >
              <Mic size={18} />
            </button>

            <button
              onClick={() => setShowEmojiPicker(!showEmojiPicker)}
              className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center text-slate-500 hover:bg-slate-100 rounded-full transition"
              title="Emoji"
            >
              <Smile size={18} />
            </button>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSend();
              }}
              className="flex min-w-0 flex-1 items-end gap-1"
            >
              <textarea
                rows={1}
                value={inputText}
                onChange={handleInputChange}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder="Aa"
                className="min-h-12 max-h-[120px] min-w-0 flex-1 resize-none overflow-y-auto bg-slate-100 hover:bg-slate-200/80 focus:bg-white text-slate-800 text-base leading-6 px-4 py-3 rounded-lg border border-transparent focus:border-[#0B5C3F] focus:outline-hidden transition"
              />

              {inputText.trim() || isUploadingFiles ? <button
                type="submit"
                disabled={!inputText.trim() || isUploadingFiles}
                aria-label="Send message"
                className="flex h-12 w-12 min-w-12 shrink-0 touch-manipulation items-center justify-center bg-[#0B5C3F] text-white rounded-full shadow-md hover:bg-[#094A33] disabled:opacity-50 transition"
              >
                <Send size={19} />
              </button> : <button type="button" onClick={() => { setIsRecordingVoice(true); myActivity.recording(true); }} aria-label="Record voice message" className="flex h-12 w-12 min-w-12 shrink-0 touch-manipulation items-center justify-center bg-[#0B5C3F] text-white rounded-full shadow-md"><Mic size={19} /></button>}
            </form>
          </div>
        )}
      </div>
      {photoOpen && <ChatMediaViewer items={[{ id: 'photo', url: photoOpen, name: 'Photo', mimeType: 'image/*', size: 0, kind: 'image' }]} index={0} onIndexChange={() => {}} onClose={() => setPhotoOpen(null)} />}
    </div>
  );
};
