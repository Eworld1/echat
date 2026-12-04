import React from 'react';
import { EchatLogo } from './EchatLogo';

/**
 * Top-bar logo: the official flat Echat logo (one solid green, white bubble). No glow, ring or gradient.
 * The old gold / 3D logo (logo-192.png) is not used in the app any more.
 */
export const FlatLogo: React.FC<{ size?: number; className?: string }> = ({ size = 36, className = '' }) => (
  <EchatLogo size={size} className={`shrink-0 ${className}`} />
);
