import React, { useCallback, useState } from 'react';
import { assetUrl } from '../services/apiBase';
import { DEFAULT_AVATAR_BG, PERSON_ICON_PATH, PERSON_ICON_TRANSFORM, initialsAvatar, isUsableAvatarUrl } from '../utils/avatar';

interface UserAvatarProps {
  src?: string | null;
  name: string;
  /** Diameter in px (the same circle everywhere, never stretched). Ignored with `fill`. */
  size?: number;
  className?: string;
  /** Optional coloured ring (e.g. unseen story). */
  ring?: string;
  onClick?: () => void;
  title?: string;
  /** circle (default), rounded square, or square (the parent clips it, e.g. a card photo). */
  shape?: 'circle' | 'rounded' | 'square';
  /** Fill the parent box (card photos) instead of a fixed size. */
  fill?: boolean;
  /** Extra classes for the photo itself (e.g. hover zoom). */
  imgClassName?: string;
}

/**
 * Facebook default profile picture: grey circle with a white person (Material Icons "person").
 * Shown for everyone without an uploaded photo. No faces, no initials, no colours. PERMANENT.
 */
export const DefaultAvatar: React.FC = () => (
  <svg viewBox="0 0 24 24" preserveAspectRatio="xMidYMid slice" aria-hidden="true" data-default-avatar="" className="absolute inset-0 h-full w-full">
    <rect width="24" height="24" fill={DEFAULT_AVATAR_BG} />
    <path fill="#FFFFFF" transform={PERSON_ICON_TRANSFORM} d={PERSON_ICON_PATH} />
  </svg>
);
/** Older name kept so nothing breaks: it is the grey person icon now. */
export const AvatarInitials: React.FC<{ name?: string }> = () => <DefaultAvatar />;

const SHAPES = { circle: 'rounded-full', rounded: 'rounded-2xl', square: '' } as const;

/**
 * Cloudinary photos come in their small size (a 40px avatar does not need a 2 MB original): low data.
 * Other addresses are used as they are.
 */
const sizedPhotoUrl = (src: string, px: number) => {
  const url = assetUrl(src);
  const match = url.match(/^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(v\d+\/.+)$/);
  if (!match) return url;
  const side = px <= 64 ? 128 : px <= 160 ? 320 : 640;
  return `${match[1]}c_fill,g_face,w_${side},h_${side},f_auto,q_auto/${match[2]}`;
};

/**
 * THE profile picture, used everywhere. The grey person icon is always drawn underneath; the real photo
 * fades in on top once it has loaded and is removed if it fails: never a broken-image icon, and no photo
 * (or a stock / generated face) shows the Facebook grey person icon.
 */
export const UserAvatar: React.FC<UserAvatarProps> = ({ src, name, size = 40, className = '', ring, onClick, title, shape = 'circle', fill = false, imgClassName = '' }) => {
  const photoUrl = isUsableAvatarUrl(src) ? sizedPhotoUrl(src, fill ? 320 : size) : '';
  // Load / error are remembered per address (not reset in an effect): a cached photo that finished
  // loading before an effect ran used to be hidden again, leaving the initials on screen for good.
  const [loadedUrl, setLoadedUrl] = useState('');
  const [failedUrl, setFailedUrl] = useState('');
  const loaded = Boolean(photoUrl) && loadedUrl === photoUrl;
  const showPhoto = Boolean(photoUrl) && failedUrl !== photoUrl;
  // Already complete when it reaches the page (browser cache): no load event to wait for.
  const checkComplete = useCallback((img: HTMLImageElement | null) => {
    if (!img || !img.complete) return;
    if (img.naturalWidth > 0) setLoadedUrl(photoUrl);
  }, [photoUrl]);
  return (
    <span
      role="img"
      aria-label={name || 'Profile picture'}
      title={title}
      onClick={onClick}
      className={`relative inline-block shrink-0 overflow-hidden align-middle ${SHAPES[shape]} ${fill ? 'h-full w-full' : ''} ${onClick ? 'cursor-pointer transition hover:opacity-90' : ''} ${className}`}
      style={{ ...(fill ? {} : { width: size, height: size }), boxShadow: ring ? `0 0 0 2px #fff, 0 0 0 4px ${ring}` : undefined }}
    >
      <DefaultAvatar />
      {showPhoto && (
        <img
          ref={checkComplete}
          key={photoUrl}
          src={photoUrl}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setLoadedUrl(photoUrl)}
          onError={() => setFailedUrl(photoUrl)}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${imgClassName}`}
          style={{ opacity: loaded ? 1 : 0 }}
        />
      )}
    </span>
  );
};

/** For places that need a plain src string: a usable photo URL, else the initials image. */
export const avatarSrc = (src: string | null | undefined, name: string) => (isUsableAvatarUrl(src) ? assetUrl(src) : initialsAvatar(name || '?'));
