import React from 'react';
import { BrandFooter } from './BrandFooter';

/** Green "e" chat bubble + "eChat" (same mark as the login screen, drawn inline so the splash needs no extra download). */
const EChatMark: React.FC = () => <>
  <svg viewBox="0 0 44 44" className="h-24 w-24" aria-hidden="true">
    <path d="M10 4h24a8 8 0 0 1 8 8v14a8 8 0 0 1-8 8H18l-8 7v-7.4A8 8 0 0 1 2 26V12a8 8 0 0 1 8-8z" fill="#0B5C3F" />
    <text x="22" y="29" textAnchor="middle" fontFamily="Inter, ui-sans-serif, system-ui, sans-serif" fontSize="27" fontWeight="800" fill="#ffffff">e</text>
  </svg>
  <h1 className="mt-3 text-3xl font-bold text-[#0B5C3F]">eChat</h1>
</>;

export const SplashScreen: React.FC<{ leaving?: boolean }> = ({ leaving = false }) => <div className="fixed inset-0 z-[10000] grid place-items-center bg-white text-[#1A1A1A] transition-opacity duration-500" style={{ opacity: leaving ? 0 : 1 }}>
  <div className="flex flex-col items-center">
    <EChatMark />
  </div>
  <BrandFooter fixed />
</div>;
