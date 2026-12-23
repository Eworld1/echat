import { usePreferences } from '../context/PreferencesContext';
import { UserAvatar } from './UserAvatar';
import { preparePhoto } from '../services/photoUpload';
import { startBackgroundPost } from '../services/backgroundPost';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { X, Image, Smile, Globe, Users, Lock, UserPlus, Mic, ChevronDown } from 'lucide-react';
import { HoldToRecordButton, VoicePlayer, type VoiceClip } from './VoicePost';
import { TagFriendsPicker } from './TagFriendsPicker';
import { parseVideoLink } from '../utils/embedVideo';
import { LinkPreviewCard } from './LinkPreviewCard';
import type { Post, User } from '../types';
import { makeVideoThumbnail, compressVideoInBrowser, prepareVideoForUpload } from '../utils/video';
import { shouldSendSmall } from '../services/lowData';
import { useBackButton } from '../hooks/useBackButton';
import { PostPhotoGrid } from './PostPhotoGrid';
import { friendlyError } from '../services/friendlyError';
import { useMentions } from './MentionPicker';

interface CreatePostModalProps {
  isOpen: boolean;
  onClose: () => void;
  onPostCreated: (post?: Post) => void;
  forcePublic?: boolean;
  title?: string;
  videoOnly?: boolean;
  /** Open straight into the voice recorder (Feed composer mic button). */
  startWithVoice?: boolean;
  /** "Continue" on an unsaved post: put its text and photos back. */
  initialDraft?: { text: string; files: File[] } | null;
}

const FEELINGS = [
  'feeling happy 😊',
  'feeling blessed 🙏',
  'feeling excited 🔥',
  'feeling motivated 💪',
  'feeling festive 🥳',
  'feeling relaxed 🌿',
  'celebrating 🎉'
];

const formatFileSize = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

export const CreatePostModal: React.FC<CreatePostModalProps> = ({
  isOpen,
  onClose,
  onPostCreated,
  forcePublic = false,
  title,
  videoOnly = false,
  startWithVoice = false,
  initialDraft = null
}) => {
  const { user } = useAuth();
  const { t } = usePreferences();
  const [content, setContent] = useState('');
  const contentMention = useMentions<HTMLTextAreaElement>(content, setContent);
  const [mediaUrl, setMediaUrl] = useState('');
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [uploadedReelUrl, setUploadedReelUrl] = useState('');
  const [additionalMediaUrls, setAdditionalMediaUrls] = useState<string[]>([]);
  const [additionalMediaFiles, setAdditionalMediaFiles] = useState<File[]>([]);
  const [taggedFriends, setTaggedFriends] = useState<User[]>([]);
  const [showTagPicker, setShowTagPicker] = useState(false);
  const [error, setError] = useState('');
  const [mediaType, setMediaType] = useState<'image' | 'video'>('image');
  const [feeling, setFeeling] = useState<string | null>(null);
  const [privacy, setPrivacy] = useState<'public' | 'friends' | 'only_me'>(
    forcePublic ? 'public' : user?.privacySettings?.postVisibility === 'friends' || user?.privacySettings?.postVisibility === 'only_me'
      ? user.privacySettings.postVisibility
      : 'public'
  );
  const [showFeelingsList, setShowFeelingsList] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadStatus, setUploadStatus] = useState('');
  const [uploadStage, setUploadStage] = useState<'uploading' | 'compressing' | 'publishing'>('uploading');
  const [uploadError, setUploadError] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  const [showCompressionPrompt, setShowCompressionPrompt] = useState(false);
  const [compressLargeVideo, setCompressLargeVideo] = useState(false);
  const [compressedFile, setCompressedFile] = useState<File | null>(null);
  const [thumbnailFile, setThumbnailFile] = useState<File | null>(null);
  const [thumbnailPreviewUrl, setThumbnailPreviewUrl] = useState('');
  const [mediaDuration, setMediaDuration] = useState(0);
  const [videoResolution, setVideoResolution] = useState('');
  const [previewUnavailable, setPreviewUnavailable] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [showVoice, setShowVoice] = useState(false);
  const [voiceClip, setVoiceClip] = useState<VoiceClip | null>(null);
  const previewUrlsRef = useRef<string[]>([]);
  const draggedMediaIndex = useRef<number | null>(null);
  const uploadAbortControllerRef = useRef<AbortController | null>(null);
  const cancelUpload = () => uploadAbortControllerRef.current?.abort();
  const postDisabled = isSubmitting || uploadError || (videoOnly
    ? !mediaFile || mediaType !== 'video' || mediaDuration <= 0 || mediaDuration > 90
    : !content.trim() && !mediaFile && !voiceClip);
  useBackButton(isOpen, () => {
    if (videoOnly && isSubmitting) cancelUpload();
    else onClose();
  }, `create-post-${videoOnly ? 'reel' : 'post'}`);
  // While the editor is open the feed behind it must not move (same as the photo viewer): lock the page.
  // The form's own scroll area also keeps its scrolling to itself (overscroll-contain). Locked before the editor is
  // drawn (layout effect), so even a very quick swipe right after opening can't move the feed.
  useLayoutEffect(() => {
    if (!isOpen) return;
    // Both html and body: which one scrolls the page depends on the browser and the page's overflow rules.
    const html = document.documentElement.style.overflow;
    const body = document.body.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    return () => { document.documentElement.style.overflow = html; document.body.style.overflow = body; };
  }, [isOpen]);

  const createPreviewUrl = (file: Blob) => {
    const url = URL.createObjectURL(file);
    previewUrlsRef.current.push(url);
    return url;
  };
  const revokePreviewUrl = (url: string) => {
    if (!url.startsWith('blob:')) return;
    URL.revokeObjectURL(url);
    previewUrlsRef.current = previewUrlsRef.current.filter(item => item !== url);
  };
  useEffect(() => () => {
    uploadAbortControllerRef.current?.abort();
    previewUrlsRef.current.forEach(URL.revokeObjectURL);
  }, []);
  useEffect(() => {
    if (isOpen) { if (startWithVoice && !videoOnly) setShowVoice(true); return; }
    setShowVoice(false);
    setVoiceClip(current => { if (current) URL.revokeObjectURL(current.previewUrl); return null; });
    previewUrlsRef.current.forEach(URL.revokeObjectURL);
    previewUrlsRef.current = [];
    setMediaUrl('');
    setMediaFile(null);
    setUploadedReelUrl('');
    setAdditionalMediaUrls([]);
    setAdditionalMediaFiles([]);
    setThumbnailFile(null);
    setThumbnailPreviewUrl('');
    setMediaDuration(0);
    setVideoResolution('');
    setPreviewReady(false);
    setPreviewUnavailable(false);
  }, [isOpen, startWithVoice, videoOnly]);

  // Unsaved post → back into the composer (text now, photos once the picker code below is ready).
  const handlePickedFilesRef = useRef<((files: File[]) => Promise<void>) | null>(null);
  useEffect(() => {
    if (!isOpen || !initialDraft) return;
    setContent(initialDraft.text);
    if (initialDraft.files.length) window.setTimeout(() => void handlePickedFilesRef.current?.(initialDraft.files), 0);
  }, [isOpen, initialDraft]);

  if (!isOpen) return null;

  const discardVoice = () => {
    if (voiceClip) URL.revokeObjectURL(voiceClip.previewUrl);
    setVoiceClip(null);
  };
  const handleVoiceRecorded = (clip: VoiceClip) => {
    // A voice post is audio-only: drop any selected photos/videos.
    [mediaUrl, ...additionalMediaUrls].forEach(revokePreviewUrl);
    setMediaUrl('');
    setMediaFile(null);
    setAdditionalMediaUrls([]);
    setAdditionalMediaFiles([]);
    discardVoice();
    setError('');
    setVoiceClip(clip);
  };

  const handleMediaUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    await handlePickedFiles(picked);
  };
  const handlePickedFiles = async (pickedFiles: File[]) => {
    if (pickedFiles.length === 0) return;
    setError('');

    const isVideo = (file: File) => file.type.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(file.name);
    const hasVideo = pickedFiles.some(isVideo);
    if (videoOnly && (pickedFiles.length !== 1 || !hasVideo)) {
      [mediaUrl, ...additionalMediaUrls].forEach(revokePreviewUrl);
      revokePreviewUrl(thumbnailPreviewUrl);
      setMediaFile(null);
      setMediaUrl('');
      setThumbnailFile(null);
      setThumbnailPreviewUrl('');
      setMediaDuration(0);
      setPreviewUnavailable(false);
      setPreviewReady(false);
      setError('Please select a video file - MP4, MOV, or WebM.');
      return;
    }
    const existingFiles = [mediaFile, ...additionalMediaFiles].filter((file): file is File => Boolean(file));
    const appendImages = !videoOnly && !hasVideo && mediaType === 'image' && existingFiles.length > 0;
    if ((appendImages ? existingFiles.length : 0) + pickedFiles.length > 12) {
      setError('You can add up to 12 images to a post.');
      return;
    }
    if (hasVideo && pickedFiles.length > 1) {
      setError('Choose one video or up to 12 images in a post.');
      return;
    }
    const maxVideoSize = 30 * 1024 * 1024;
    if (pickedFiles.some(file => isVideo(file) && file.size > maxVideoSize)) {
      setError('Video must be 30MB or less');
      return;
    }
    if (videoOnly && pickedFiles.some(file => {
      const type = file.type.toLowerCase();
      const extensionAllowed = /\.(mp4|mov|webm)$/i.test(file.name);
      return !['video/mp4', 'video/webm', 'video/quicktime', 'video/x-quicktime', 'video/mov'].includes(type) && !(extensionAllowed && (!type || type === 'application/octet-stream'));
    })) {
      setError('Video format not supported - use MP4 / MOV / WebM.');
      return;
    }
    // Photos: any type (JPG, PNG, WEBP, GIF, HEIC), shrunk to 1920 px / ~2 MB here. Big ones are shrunk, not refused.
    let newFiles: File[];
    try {
      newFiles = await Promise.all(pickedFiles.map(file => isVideo(file) ? file : preparePhoto(file)));
    } catch (problem) {
      setError(friendlyError(problem, 'This photo type is not supported'));
      return;
    }
    const files = appendImages ? [...existingFiles, ...newFiles] : newFiles;
    if (!appendImages) [mediaUrl, ...additionalMediaUrls].forEach(revokePreviewUrl);
    revokePreviewUrl(thumbnailPreviewUrl);
    setThumbnailPreviewUrl('');
    const urls = appendImages ? [...[mediaUrl, ...additionalMediaUrls], ...newFiles.map(createPreviewUrl)] : files.map(createPreviewUrl);
    setMediaType(appendImages ? 'image' : hasVideo ? 'video' : 'image');
    setMediaFile(files[0]);
    setMediaUrl(urls[0]);
    setUploadedReelUrl('');
    setAdditionalMediaFiles(files.slice(1));
    setAdditionalMediaUrls(urls.slice(1));
    setUploadProgress(0);
    setUploadStatus('');
    setUploadError(false);
    setPreviewUnavailable(false);
    setPreviewReady(false);
    setVideoResolution('');
    setMediaDuration(0);
    setCompressedFile(null);
    setCompressLargeVideo(false);
    setShowCompressionPrompt(Boolean(videoOnly && files[0].size > 100 * 1024 * 1024));
    if (videoOnly && hasVideo) {
      const metadata = await makeVideoThumbnail(files[0]).catch(() => ({ file: null, duration: 0 }));
      setThumbnailFile(metadata.file);
      if (metadata.file) setThumbnailPreviewUrl(createPreviewUrl(metadata.file));
      if (metadata.duration > 0) setMediaDuration(metadata.duration);
      else setError('Could not read video duration. Choose another video.');
      if (metadata.duration > 90) setError('Video too long, please choose under 90s');
    } else {
      setThumbnailFile(null);
      setMediaDuration(0);
    }
  };

  const updateMediaOrder = (files: File[], urls: string[]) => {
    setMediaFile(files[0] || null);
    setMediaUrl(urls[0] || '');
    setAdditionalMediaFiles(files.slice(1));
    setAdditionalMediaUrls(urls.slice(1));
    setMediaType(files[0]?.type.startsWith('video') ? 'video' : 'image');
  };

  const removeMediaAt = (index: number) => {
    const files = [mediaFile, ...additionalMediaFiles].filter((file): file is File => Boolean(file));
    const urls = [mediaUrl, ...additionalMediaUrls];
    revokePreviewUrl(urls[index]);
    files.splice(index, 1);
    urls.splice(index, 1);
    updateMediaOrder(files, urls);
    if (!files.length) {
      setUploadedReelUrl('');
      revokePreviewUrl(thumbnailPreviewUrl);
      setThumbnailPreviewUrl('');
      setThumbnailFile(null); setMediaDuration(0); setVideoResolution(''); setPreviewUnavailable(false); setPreviewReady(false); setShowCompressionPrompt(false); setCompressedFile(null);
    }
  };

  const moveMedia = (index: number, direction: -1 | 1) => {
    const files = [mediaFile, ...additionalMediaFiles].filter((file): file is File => Boolean(file));
    const urls = [mediaUrl, ...additionalMediaUrls];
    const next = index + direction;
    if (next < 0 || next >= files.length) return;
    [files[index], files[next]] = [files[next], files[index]];
    [urls[index], urls[next]] = [urls[next], urls[index]];
    updateMediaOrder(files, urls);
  };

  const reorderMedia = (from: number, to: number) => {
    const files = [mediaFile, ...additionalMediaFiles].filter((file): file is File => Boolean(file));
    const urls = [mediaUrl, ...additionalMediaUrls];
    if (from === to || from < 0 || to < 0 || from >= files.length || to >= files.length) return;
    const [file] = files.splice(from, 1);
    const [url] = urls.splice(from, 1);
    files.splice(to, 0, file);
    urls.splice(to, 0, url);
    updateMediaOrder(files, urls);
  };

  handlePickedFilesRef.current = handlePickedFiles;

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (videoOnly && (!mediaFile || mediaType !== 'video')) {
      setError('Please select a video.');
      return;
    }
    if (videoOnly && mediaDuration > 90) { setError('Video too long, please choose under 90s'); return; }
    if (videoOnly && mediaDuration <= 0) { setError('Could not read video duration. Choose another video.'); return; }
    if (videoOnly && content.trim().length > 2200) { setError('Caption too long. Keep Reel captions under 2,200 characters.'); return; }
    if (!content.trim() && !mediaFile && !voiceClip) return;
    if (videoOnly && showCompressionPrompt) { setError('Choose Compress & Upload or Upload Original to continue.'); return; }

    setIsSubmitting(true);
    setError('');
    setUploadError(false);
    setUploadProgress(0);
    setUploadStatus('');
    setUploadStage('uploading');
    const uploadController = videoOnly ? new AbortController() : null;
    uploadAbortControllerRef.current = uploadController;
    let submittedReelUrl = uploadedReelUrl;
    try {
      // Every post (text, photos, voice, video): the composer closes at once and the post shows at the top
      // of the feed as "Posting…" while it uploads in the background, like Facebook / TikTok.
      if (!videoOnly && user) {
        const text = content.trim();
        const extra = { feeling: feeling || undefined, privacy: forcePublic ? 'public' as const : privacy, taggedUserIds: taggedFriends.map(f => f.id) };
        const scope = `personal:${user.id}`;
        const files = [mediaFile, ...additionalMediaFiles].filter((file): file is File => Boolean(file));
        const onPosted = (post: Post) => onPostCreated(post);
        if (voiceClip) {
          const clip = voiceClip;
          startBackgroundPost({
            scope, text, files: [clip.file], folder: 'echat/voice',
            upload: async (signal, onProgress) => [await api.uploadFile(clip.file, signal, undefined, onProgress)],
            publish: urls => api.createPost({ content: text, mediaUrl: urls[0], mediaType: 'audio', mediaDuration: clip.duration, mediaSize: clip.file.size, ...extra }),
            onPosted
          });
        } else if (mediaType === 'video' && files.length) {
          const video = files[0];
          const small = shouldSendSmall();
          const duration = mediaDuration || undefined;
          startBackgroundPost({
            scope, text, files: [video], folder: 'echat/posts',
            // Big / HD videos are made smaller in the background first (720p, 480p on a slow network), like
            // Facebook, then uploaded. Both steps report their real progress: preparing 0-40 %, uploading 40-99 %.
            upload: async (signal, onProgress, onStage) => {
              onStage('Preparing video');
              const ready = await prepareVideoForUpload(video, percent => onProgress(percent * 0.4), small);
              if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
              onStage('Uploading video');
              onProgress(40);
              return [await api.uploadFile(ready, signal, undefined, percent => onProgress(40 + percent * 0.59))];
            },
            publish: urls => api.createPost({ content: text, mediaUrl: urls[0], mediaUrls: urls, mediaType: 'video', type: 'post', mediaDuration: duration, mediaSize: video.size, ...extra }),
            onPosted
          });
        } else if (files.length) {
          startBackgroundPost({
            scope, text, files, folder: 'echat/posts',
            publish: urls => api.createPost({ content: text, mediaUrl: urls[0], mediaUrls: urls, images: urls, imagesCount: urls.length, mediaType: 'image', type: 'post', ...extra }),
            onPosted
          });
        } else {
          startBackgroundPost({ scope, text, files: [], folder: 'echat/posts', publish: () => api.createPost({ content: text, ...extra }), onPosted });
        }
        setContent('');
        [mediaUrl, ...additionalMediaUrls].forEach(revokePreviewUrl);
        setMediaUrl(''); setMediaFile(null); setAdditionalMediaUrls([]); setAdditionalMediaFiles([]);
        if (voiceClip) { discardVoice(); setShowVoice(false); }
        setTaggedFriends([]); setShowTagPicker(false); setFeeling(null); setMediaDuration(0);
        setIsSubmitting(false);
        onClose();
        return;
      }
      let uploadedUrls: string[];
      let reelSize = 0;
      if (videoOnly && mediaFile) {
        if (submittedReelUrl) {
          uploadedUrls = [submittedReelUrl];
          reelSize = mediaFile.size;
          setUploadProgress(100);
          setUploadStatus('Upload complete. Publishing Reel…');
        } else {
        let reelFile = compressedFile || mediaFile;
        if (compressLargeVideo && !compressedFile) {
          setUploadStage('compressing');
          reelFile = await compressVideoInBrowser(mediaFile, setUploadProgress);
          setCompressedFile(reelFile);
        }
        setUploadStage('uploading');
        reelSize = mediaFile.size;
        const result = await api.uploadReelFile(reelFile, (progress, status) => {
          setUploadProgress(progress);
          if (status) setUploadStatus(status);
        }, { signal: uploadController?.signal, maxAttempts: 3, maxBytes: 100 * 1024 * 1024, chunkTimeoutMs: 60_000 });
        submittedReelUrl = result.url;
        setUploadedReelUrl(result.url);
        uploadedUrls = [result.url];
        }
      } else {
        uploadedUrls = await Promise.all([mediaFile, ...additionalMediaFiles].filter((file): file is File => Boolean(file)).map(file => api.uploadFile(file)));
      }
      const uploadedThumbnail = videoOnly && thumbnailFile ? await api.uploadFile(thumbnailFile, uploadController?.signal) : undefined;
      if (videoOnly) setUploadStage('publishing');
      setUploadStatus('Publishing Reel…');
      const createdPost = await api.createPost({
        content: content.trim(),
        mediaUrl: uploadedUrls[0],
        mediaUrls: uploadedUrls,
        images: mediaType === 'image' ? uploadedUrls : undefined,
        imagesCount: mediaType === 'image' ? uploadedUrls.length : undefined,
        mediaType: uploadedUrls.length ? mediaType : undefined,
        type: videoOnly ? 'reel' : 'post',
        thumbnailUrl: uploadedThumbnail,
        mediaDuration: mediaDuration || undefined,
        mediaSize: reelSize || undefined,
        feeling: feeling || undefined,
        privacy: forcePublic ? 'public' : privacy,
        taggedUserIds: taggedFriends.map(f => f.id)
      }, uploadController?.signal);

      setContent('');
      [mediaUrl, ...additionalMediaUrls].forEach(revokePreviewUrl);
      revokePreviewUrl(thumbnailPreviewUrl);
      setMediaUrl('');
      setMediaFile(null);
      setUploadedReelUrl('');
      setThumbnailFile(null);
      setThumbnailPreviewUrl('');
      setMediaDuration(0);
      setVideoResolution('');
      setAdditionalMediaUrls([]);
      setAdditionalMediaFiles([]);
      setTaggedFriends([]);
      setShowTagPicker(false);
      setFeeling(null);
      onPostCreated(createdPost);
      if (videoOnly) {
        setSuccessMessage('Reel posted');
        window.setTimeout(() => onClose(), 900);
      } else onClose();
    } catch (err) {
      console.error('Failed to create post:', err);
      const reason = friendlyError(err, 'Could not publish your post.');
      if (uploadController?.signal.aborted) {
        setUploadError(false);
        setUploadStatus('');
        setError('Upload cancelled. Your video is still selected.');
        return;
      }
      const compressionFailed = videoOnly && compressLargeVideo && !compressedFile;
      if (compressionFailed) setShowCompressionPrompt(true);
      const uploadFailed = videoOnly && Boolean(mediaFile) && !submittedReelUrl && !compressionFailed;
      setUploadError(uploadFailed);
      if (uploadFailed && mediaFile) setUploadStatus(`Paused at ${formatFileSize(Math.round(mediaFile.size * uploadProgress / 100))} / ${formatFileSize(mediaFile.size)}. Tap Retry Upload to resume.`);
      setError(compressionFailed ? `Could not compress this video: ${reason} Choose Upload Original to continue.` : reason);
    } finally {
      if (uploadAbortControllerRef.current === uploadController) uploadAbortControllerRef.current = null;
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-0 sm:p-4">
      <div className="bg-white rounded-none sm:rounded-lg w-full max-w-lg sm:border sm:border-[#DADDE1] ec-human overflow-hidden flex flex-col h-[100dvh] sm:h-auto max-h-[100dvh] sm:max-h-[90vh]">
        {/* Header */}
        <div className="relative px-6 py-3.5 border-b border-[#E4E6EB] flex items-center justify-center">
          <h3 className="text-xl font-bold text-[#1A1A1A]">{title || t('create_post')}</h3>
          <button
            onClick={isSubmitting && videoOnly ? cancelUpload : onClose}
            aria-label={isSubmitting && videoOnly ? 'Cancel Reel upload' : 'Close composer'}
            className="absolute right-3 grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#65676B] hover:bg-[#D8DADF] transition"
          >
            <X size={20} />
          </button>
        </div>

        {/* User header */}
        <div className="p-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <UserAvatar src={user?.avatar} name={user?.name || 'You'} size={40} />
            <div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <p className="text-[15px] font-semibold text-[#1A1A1A]">{user?.name}</p>
                {feeling && (
                  <span className="text-[15px] text-[#1A1A1A]">is {feeling}</span>
                )}
              </div>
              
              {/* Privacy selector */}
              {!forcePublic && <button
                type="button"
                onClick={() => setPrivacy(p => (p === 'public' ? 'friends' : p === 'friends' ? 'only_me' : 'public'))}
                className="mt-0.5 inline-flex items-center gap-1 bg-[#E4E6EB] hover:bg-[#D8DADF] px-2 py-1 rounded-md text-xs font-semibold text-[#1A1A1A] transition"
              >
                {privacy === 'public' ? <Globe size={11} /> : privacy === 'friends' ? <Users size={11} /> : <Lock size={11} />}
                <span>{privacy === 'public' ? 'Public' : privacy === 'friends' ? 'Friends' : 'Only me'}</span><ChevronDown size={12} />
              </button>}
            </div>
          </div>

        </div>

        {/* Feelings dropdown */}
        {showFeelingsList && (
          <div className="px-4 pb-3 flex items-center gap-1.5 flex-wrap border-b border-[#E4E6EB]">
            {FEELINGS.map(f => (
              <button
                key={f}
                type="button"
                onClick={() => {
                  setFeeling(feeling === f ? null : f);
                  setShowFeelingsList(false);
                }}
                className={`text-xs px-2.5 py-1 rounded-full transition ${
                  feeling === f ? 'bg-[#E7F1EC] text-[#0B5C3F] font-semibold' : 'bg-[#F0F2F5] text-[#1A1A1A] hover:bg-[#E4E6EB]'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        )}

        {/* Text input */}
        <div className="p-4 flex-1 overflow-y-auto overscroll-contain">
          {contentMention.popup}
          <textarea
            ref={contentMention.ref}
            onKeyDown={event => { contentMention.onKeyDown(event); }}
            value={content}
            maxLength={videoOnly ? 2200 : undefined}
            disabled={isSubmitting}
            onChange={(e) => { setContent(e.target.value); e.currentTarget.style.height = 'auto'; e.currentTarget.style.height = `${Math.min(e.currentTarget.scrollHeight, 360)}px`; }}
            placeholder={t('composer_mind', { name: user?.name?.split(' ')[0] || '' })}
            rows={4}
            className="min-h-[80px] w-full text-[17px] leading-relaxed sm:text-xl text-[#1A1A1A] placeholder-[#65676B] focus:outline-hidden resize-none bg-transparent"
          />
          {content && <LinkPreviewCard text={content} />}
          {parseVideoLink(content) && <p className="mt-2 rounded-md bg-[#F0F2F5] px-3 py-2 text-xs text-[#1A1A1A]">Video link found. People can watch it here on eChat.</p>}

          {/* Media preview */}
          {error && <div role="alert" className="mx-4 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-rose-50 px-3 py-2 text-sm font-semibold text-red-700"><span>{error}</span>{uploadError && <button type="button" onClick={() => void handleSubmit()} disabled={isSubmitting} className="min-h-10 rounded-md bg-[#E41E3F] px-3 py-1.5 text-white disabled:opacity-50">Retry Upload</button>}</div>}
          {successMessage && <p role="status" className="mx-4 mb-2 rounded-md bg-[#E7F1EC] px-3 py-2 text-sm font-semibold text-[#0B5C3F]">{successMessage}</p>}

          {!videoOnly && (showVoice || voiceClip) && (
            <div className="mt-3 rounded-lg border border-[#DADDE1] bg-[#F0F2F5] p-3">
              {voiceClip ? (
                <>
                  <p className="mb-2 text-xs font-semibold text-[#65676B]">Voice preview</p>
                  <VoicePlayer src={voiceClip.previewUrl} duration={voiceClip.duration} onRemove={isSubmitting ? undefined : discardVoice} />
                  <p className="mt-2 text-[11px] text-[#65676B]">Tap Post to share, or the bin to record again.</p>
                </>
              ) : (
                <div className="flex flex-col items-center py-2">
                  <HoldToRecordButton disabled={isSubmitting} onRecorded={handleVoiceRecorded} onError={setError} />
                </div>
              )}
            </div>
          )}

          {mediaUrl && mediaType === 'image' && (
            <div className="mt-3">
              <PostPhotoGrid
                urls={[mediaUrl, ...additionalMediaUrls]}
                altPrefix="Post image"
                onTileDragStart={(index) => { draggedMediaIndex.current = index; }}
                onTileDragOver={(_index, event) => event.preventDefault()}
                onTileDrop={(index, event) => {
                  event.preventDefault();
                  if (draggedMediaIndex.current !== null) reorderMedia(draggedMediaIndex.current, index);
                  draggedMediaIndex.current = null;
                }}
                renderTileControls={index => (
                  <div className="absolute right-1 top-1 z-20 flex gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
                    <button type="button" disabled={index === 0} onClick={() => moveMedia(index, -1)} className="rounded-full bg-black/65 p-1.5 text-white disabled:opacity-30" aria-label="Move image earlier">←</button>
                    <button type="button" disabled={index === additionalMediaUrls.length} onClick={() => moveMedia(index, 1)} className="rounded-full bg-black/65 p-1.5 text-white disabled:opacity-30" aria-label="Move image later">→</button>
                    <button type="button" onClick={() => removeMediaAt(index)} disabled={isSubmitting} className="rounded-full bg-black/65 p-1.5 text-white disabled:opacity-50" aria-label="Remove attachment"><X size={14} /></button>
                  </div>
                )}
              />
            </div>
          )}
          {mediaUrl && mediaType === 'video' && (
            <div className="group relative mt-3 overflow-hidden bg-slate-900">
                {videoOnly && !previewReady && !previewUnavailable ? <div className="flex min-h-48 flex-col items-center justify-center gap-2 bg-slate-900 p-5 text-center text-white">
                  {thumbnailPreviewUrl && <img src={thumbnailPreviewUrl} alt="Video thumbnail" className="mb-1 max-h-40 max-w-full rounded-lg object-contain" />}
                  <p className="text-sm font-semibold">Loading video preview…</p>
                  <p className="text-xs text-slate-300">{mediaFile ? `${mediaFile.name} · ${formatFileSize(mediaFile.size)}` : ''}</p>
                </div> : videoOnly && previewUnavailable ? <div className="flex min-h-48 flex-col items-center justify-center gap-2 bg-slate-900 p-5 text-center text-white">
                  {thumbnailPreviewUrl && <img src={thumbnailPreviewUrl} alt="Video thumbnail" className="mb-1 max-h-40 max-w-full rounded-lg object-contain" />}
                  <p className="max-w-full break-all text-sm font-semibold">{mediaFile?.name}</p>
                  <p className="text-xs text-slate-300">{mediaFile ? formatFileSize(mediaFile.size) : ''} · Video preview not available in this browser. The original file can still be uploaded.</p>
                </div> : <video src={mediaUrl} poster={videoOnly ? thumbnailPreviewUrl || undefined : undefined} controls preload="metadata" playsInline muted className="max-h-72 w-full object-contain" onLoadedMetadata={event => {
                  const video = event.currentTarget;
                  if (Number.isFinite(video.duration)) {
                    setMediaDuration(video.duration);
                    if (videoOnly) {
                      if (video.duration > 90) setError('Video too long, please choose under 90s');
                      else setError(current => current === 'Could not read video duration. Choose another video.' ? '' : current);
                    }
                  }
                  if (video.videoWidth && video.videoHeight) setVideoResolution(`${video.videoWidth} × ${video.videoHeight}`);
                  setPreviewUnavailable(false);
                  setPreviewReady(true);
                }} onError={() => { if (videoOnly) setPreviewUnavailable(true); }} />}
                <div className="absolute right-1 top-1 flex gap-1">
                  <button type="button" onClick={() => removeMediaAt(0)} disabled={isSubmitting} className="rounded-full bg-black/65 p-1.5 text-white disabled:opacity-50" aria-label="Remove attachment"><X size={14} /></button>
                </div>
            </div>
          )}
          {videoOnly && mediaFile && <div className="mt-2 px-1 text-xs font-semibold text-slate-500">{formatFileSize(mediaFile.size)} / 30 MB{mediaDuration > 0 && ` · ${Math.floor(mediaDuration / 60)}:${String(Math.floor(mediaDuration % 60)).padStart(2, '0')}`}{videoResolution && ` · ${videoResolution}`}</div>}
          {videoOnly && showCompressionPrompt && mediaFile && <div className="mt-3 rounded-md border border-[#DADDE1] bg-[#F0F2F5] p-3 text-sm text-[#1A1A1A]">
            <p className="font-bold">This video is large ({formatFileSize(mediaFile.size)}). Compress it for faster upload?</p>
            <div className="mt-2 flex flex-wrap gap-2"><button type="button" onClick={() => { setCompressLargeVideo(true); setShowCompressionPrompt(false); setError(''); }} className="min-h-10 rounded-md bg-[#0B5C3F] hover:bg-[#094A33] px-3 py-2 text-xs font-semibold text-white">Compress and upload</button><button type="button" onClick={() => { setCompressLargeVideo(false); setShowCompressionPrompt(false); setError(''); }} className="min-h-10 rounded-md bg-[#E4E6EB] hover:bg-[#D8DADF] px-3 py-2 text-xs font-semibold text-[#1A1A1A]">Upload Original</button></div>
          </div>}
          {(isSubmitting || uploadError) && videoOnly && <div className="mt-3 rounded-md bg-[#F0F2F5] p-3" role="status" aria-live="polite"><div className="mb-1 flex items-center justify-between gap-2 text-xs font-semibold text-slate-600"><span>{isSubmitting ? uploadStage === 'compressing' ? `Compressing ${uploadProgress}%` : uploadStage === 'publishing' ? 'Posting Reel…' : `Uploading… ${uploadProgress}%` : uploadStatus || 'Upload paused'}</span></div>{uploadStatus && <p className="mb-1 text-[11px] text-slate-500">{uploadStatus}</p>}<div className="h-2 overflow-hidden rounded-full bg-slate-200"><div className="h-full rounded-full bg-[#0B5C3F] transition-[width]" style={{ width: `${uploadProgress}%` }} /></div></div>}
        </div>

        {/* Tagged friends */}
        {taggedFriends.length > 0 && !showTagPicker && (
          <p className="px-4 pb-2 text-sm text-[#65676B]">
            with <span className="ec-tag font-semibold">{taggedFriends.map(f => `@${f.name}`).join(', ')}</span>
          </p>
        )}
        {showTagPicker && (
          <TagFriendsPicker selected={taggedFriends} onChange={setTaggedFriends} onClose={() => setShowTagPicker(false)} />
        )}

        {/* Media & Attachments Bar */}
        <div className="p-4 bg-white">
          <div className="px-3 py-2 border border-[#DADDE1] rounded-lg flex items-center justify-between mb-3">
            <span className="text-[15px] font-semibold text-[#1A1A1A]">{t('add_to_post')}</span>
            <div className="flex items-center gap-1">
              <label className="p-2 text-[#0B5C3F] hover:bg-[#F0F2F5] rounded-full cursor-pointer transition" aria-label="Photo or video" title={mediaFile && mediaType==='image' ? 'Add more photos' : 'Photo/Video'}>
                <Image size={20} />
                <input
                  type="file"
                  accept={videoOnly ? 'video/*' : 'image/*,video/*'}
                  multiple={!videoOnly}
                  className="hidden"
                  disabled={isSubmitting}
                  onChange={event => { discardVoice(); setShowVoice(false); void handleMediaUpload(event); }}
                />
              </label>

              {!videoOnly && (
                <button
                  type="button"
                  onClick={() => setShowVoice(v => !v || Boolean(voiceClip))}
                  disabled={isSubmitting}
                  className={`p-2 rounded-full transition ${showVoice || voiceClip ? 'bg-[#FDE8EC] text-[#E41E3F]' : 'text-[#E41E3F] hover:bg-[#F0F2F5]'}`}
                  title="Voice post (hold to record, up to 30s)"
                  aria-label="Voice post"
                >
                  <Mic size={20} />
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowTagPicker(v => !v)}
                className={`flex items-center gap-1.5 rounded-full px-2.5 py-2 transition ${taggedFriends.length ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'text-[#3E7B62] hover:bg-[#F0F2F5]'}`}
                title="Tag friends"
                aria-label="Tag friends"
              >
                <UserPlus size={20} /><span className="text-sm font-semibold">Tag Friends{taggedFriends.length ? ` (${taggedFriends.length})` : ''}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowFeelingsList(!showFeelingsList)}
                className={`p-2 rounded-full transition ${feeling || showFeelingsList ? 'bg-[#FEF5E0] text-[#E8A317]' : 'text-[#E8A317] hover:bg-[#F0F2F5]'}`}
                title="Feeling"
                aria-label="Feeling"
              >
                <Smile size={20} />
              </button>

            </div>
          </div>

          {videoOnly && !mediaFile && <p className="mb-2 text-center text-xs text-[#65676B]">Choose a video to make your Reel.</p>}
          <div className="flex gap-2">
            {videoOnly && isSubmitting && <button type="button" onClick={cancelUpload} className="min-h-10 rounded-md bg-[#E4E6EB] hover:bg-[#D8DADF] px-4 text-sm font-semibold text-[#1A1A1A]">Cancel</button>}
            <button
              onClick={() => void handleSubmit()}
              disabled={postDisabled}
              className="min-h-10 flex-1 rounded-md bg-[#0B5C3F] py-2 text-[15px] font-semibold text-white transition hover:bg-[#094A33] disabled:bg-[#E4E6EB] disabled:text-[#BCC0C4]"
            >
              {isSubmitting ? (videoOnly ? uploadStage === 'publishing' ? 'Posting Reel…' : `${uploadStage === 'compressing' ? 'Compressing' : 'Uploading'} ${uploadProgress}%` : t('posting')) : uploadError ? 'Retry upload first' : t('post')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
