import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatMediaViewer } from './ChatMediaViewer';

/** Open any photo full screen inside eChat (never as a web address in the browser). */
let root: Root | null = null;
let host: HTMLDivElement | null = null;

export function openImage(url: string): void {
  if (typeof document === 'undefined' || !url) return;
  if (!host) { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); }
  const close = () => root?.render(<></>);
  root?.render(<ChatMediaViewer items={[{ id: 'photo', url, name: 'Photo', mimeType: 'image/*', size: 0, kind: 'image' }]} index={0} onIndexChange={() => {}} onClose={close} />);
}
