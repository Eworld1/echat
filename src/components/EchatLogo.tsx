import React from 'react';

/**
 * The official Echat logo (white chat bubble on a green rounded square), cut from the logo image the owner
 * supplied: public/echat-logo.png (512 px), plus smaller copies of the same image (echat-logo-256.png,
 * echat-logo-192.png) so slow phones download less. Never redraw it.
 */
export const EchatLogo: React.FC<{ size?: number; className?: string }> = ({ size = 96, className = '' }) => (
  <img
    src={size > 128 ? '/echat-logo.png' : size > 96 ? '/echat-logo-256.png' : '/echat-logo-192.png'}
    width={size}
    height={size}
    alt="Echat"
    draggable={false}
    className={`select-none ${className}`}
    style={{ width: size, height: size }}
  />
);

/** Loaded once at start-up and kept, so the logo still shows on the offline screen (no network then). */
const kept: HTMLImageElement[] = [];
export function preloadEchatLogo(): void {
  if (typeof window === 'undefined' || kept.length) return;
  for (const src of ['/echat-logo-256.png', '/echat-logo-192.png']) {
    const image = new Image();
    image.src = src;
    kept.push(image);
  }
}
