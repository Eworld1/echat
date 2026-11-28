import React, { useEffect, useId, useState } from 'react';
import { assetUrl } from '../services/apiBase';
import { initialsAvatar, initialsOf, isUsableAvatarUrl } from '../utils/avatar';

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

/** Purple → blue eChat gradient with white bold initials. Scales to any box. */
export const AvatarInitials: React.FC<{ name: string }> = ({ name }) => {
  const id = `ec-av-${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice" aria-hidden="true" className="absolute inset-0 h-full w-full">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#7C3AED" />
          <stop offset="1" stopColor="#2563EB" />
        </linearGradient>
      </defs>
      <rect width="100" height="100" fill={`url(#${id})`} />
      <text x="50" y="50" dy=".35em" textAnchor="middle" fill="#fff" fontFamily="Inter, Arial, Helvetica, sans-serif" fontSize="40" fontWeight="700">{initialsOf(name || '?')}</text>
    </svg>
  );
};

const SHAPES = { circle: 'rounded-full', rounded: 'rounded-2xl', square: '' } as const;

/**
 * Profile picture. The initials circle is always drawn underneath; the photo fades in on top only
 * once it has loaded, and is removed if it fails. So there is never a broken-image icon, and a
 * missing, empty or dead URL shows "ES" for Elvera Smith, "EL" for Elder.
 */
export const UserAvatar: React.FC<UserAvatarProps> = ({ src, name, size = 40, className = '', ring, onClick, title, shape = 'circle', fill = false, imgClassName = '' }) => {
  const [state, setState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  useEffect(() => { setState('loading'); }, [src]);
  const showPhoto = isUsableAvatarUrl(src) && state !== 'failed';
  return (
    <span
      role="img"
      aria-label={name || 'Profile picture'}
      title={title}
      onClick={onClick}
      className={`relative inline-block shrink-0 overflow-hidden align-middle ${SHAPES[shape]} ${fill ? 'h-full w-full' : ''} ${onClick ? 'cursor-pointer transition hover:opacity-90' : ''} ${className}`}
      style={{ ...(fill ? {} : { width: size, height: size }), boxShadow: ring ? `0 0 0 2px #fff, 0 0 0 4px ${ring}` : undefined }}
    >
      <AvatarInitials name={name} />
      {showPhoto && (
        <img
          src={assetUrl(src)}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setState('loaded')}
          onError={() => setState('failed')}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${imgClassName}`}
          style={{ opacity: state === 'loaded' ? 1 : 0 }}
        />
      )}
    </span>
  );
};

/** For places that need a plain src string: a usable photo URL, else the initials image. */
export const avatarSrc = (src: string | null | undefined, name: string) => (isUsableAvatarUrl(src) ? assetUrl(src) : initialsAvatar(name || '?'));
