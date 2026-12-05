import React from 'react';

/** The big white pause symbol shown in the middle of a paused reel (Facebook Reels style). */
export const PauseBars: React.FC<{ className?: string }> = ({ className = '' }) => (
  <span aria-hidden="true" data-testid="reel-paused-icon" className={`pointer-events-none flex gap-[22px] drop-shadow-[0_2px_8px_rgba(0,0,0,0.45)] ${className}`}>
    <span className="block h-[88px] w-[24px] rounded-[10px] bg-white" />
    <span className="block h-[88px] w-[24px] rounded-[10px] bg-white" />
  </span>
);
