import React, { useEffect, useState } from 'react';
import { Check, Copy, Download, ExternalLink, Loader2, MoreVertical, PlusSquare, Share, X } from 'lucide-react';
import { useInstallPrompt } from '../hooks/useInstallPrompt';
import { CHAT_INSTALL_EVENT, chatAppUrl, chromeInstallLink, installRoute, isAndroidDevice, isChatInstalled } from '../services/chatInstall';
import { CHAT_LOGO } from './chatBase';

/**
 * "Install Echat Chat": the real install for this device, or honest steps when the browser has no install
 * button. It never says "installed" unless the device confirmed it (see services/chatInstall.ts).
 */
export const InstallChatSheet: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { install, canPrompt } = useInstallPrompt();
  const [installed, setInstalled] = useState(isChatInstalled);
  const [waiting, setWaiting] = useState(false);
  const [note, setNote] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const update = () => setInstalled(isChatInstalled());
    window.addEventListener(CHAT_INSTALL_EVENT, update);
    return () => window.removeEventListener(CHAT_INSTALL_EVENT, update);
  }, []);
  // Accepted in the browser's prompt: the device says "installed" a moment later (appinstalled).
  useEffect(() => { if (installed) setWaiting(false); }, [installed]);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => { setWaiting(false); setNote('Your browser has not confirmed it yet. If Echat Chat is on your home screen, open it from there.'); }, 20_000);
    return () => window.clearTimeout(timer);
  }, [waiting]);

  const route = installRoute(canPrompt);
  const runInstall = async () => {
    setNote('');
    const result = await install();
    if (result === 'accepted') setWaiting(true);
    else if (result === 'dismissed') setNote('Not installed. You can install Echat Chat any time from here.');
    else setNote('Your browser did not offer the install. Use the steps below.');
  };
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(chatAppUrl()); setCopied(true); window.setTimeout(() => setCopied(false), 2000); }
    catch { setNote(`Copy this address: ${chatAppUrl()}`); }
  };

  const step = (n: number, body: React.ReactNode) => (
    <li className="flex gap-3"><span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#E7F1EC] text-[13px] font-bold text-[#0B5C3F]">{n}</span><span className="pt-0.5">{body}</span></li>
  );
  const green = 'flex h-12 w-full items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-[16px] font-bold text-white hover:bg-[#094A33] disabled:opacity-60';
  const plain = 'flex h-11 w-full items-center justify-center gap-2 rounded-md border border-[#DADDE1] text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]';

  let body: React.ReactNode;
  if (route === 'running') {
    body = <p className="text-[15px] font-semibold text-[#0B5C3F]" data-install-state="running">You are using the installed Echat Chat app.</p>;
  } else if (installed && !waiting) {
    body = <>
      <p className="flex items-center gap-2 text-[15px] font-semibold text-[#0B5C3F]" data-install-state="installed"><Check size={18} /> Echat Chat is installed on this device.</p>
      <p className="mt-1 text-sm text-[#65676B]">Open it from your home screen or your list of apps. It has the green Echat Chat icon.</p>
      {route === 'android-app' && <a href={chromeInstallLink()} className={`${plain} mt-4`}><ExternalLink size={17} /> Open in Chrome</a>}
    </>;
  } else if (waiting) {
    body = <p className="flex items-center gap-2 text-[15px] font-semibold text-[#1A1A1A]" data-install-state="waiting"><Loader2 size={18} className="animate-spin" /> Installing Echat Chat…</p>;
  } else if (route === 'android-app') {
    body = <>
      <p className="text-sm text-[#65676B]" data-install-state="android-app">The Echat app can't add a second app by itself. Echat Chat installs from Chrome in one tap, with its own green icon. Same account, no new login.</p>
      <ol className="mt-4 space-y-3 text-[15px] text-[#1A1A1A]">
        {step(1, <>Tap <b>Open in Chrome</b> below.</>)}
        {step(2, <>In Chrome, tap <b>Install Echat Chat</b> (or the menu <MoreVertical size={14} className="-mt-0.5 inline" /> then <b>Install app</b>).</>)}
        {step(3, <>Open <b>Echat Chat</b> from your home screen.</>)}
      </ol>
      <a href={chromeInstallLink()} className={`${green} mt-5`} data-testid="install-open-chrome"><ExternalLink size={18} /> Open in Chrome</a>
    </>;
  } else if (route === 'other-app') {
    body = <>
      <p className="text-sm text-[#65676B]" data-install-state="other-app">You are inside the Echat app. Echat Chat installs from your browser.</p>
      {isAndroidDevice()
        ? <a href={chromeInstallLink()} className={`${green} mt-5`}><ExternalLink size={18} /> Open in Chrome</a>
        : <>
          <ol className="mt-4 space-y-3 text-[15px] text-[#1A1A1A]">
            {step(1, <>Open <b>{chatAppUrl()}</b> in Chrome or Edge.</>)}
            {step(2, <>Click the install icon at the right end of the address bar, then <b>Install</b>.</>)}
          </ol>
          <button type="button" onClick={() => void copyLink()} className={`${plain} mt-5`}>{copied ? <><Check size={17} /> Copied</> : <><Copy size={17} /> Copy the address</>}</button>
        </>}
    </>;
  } else if (route === 'prompt') {
    body = <>
      <p className="text-sm text-[#65676B]" data-install-state="prompt">Own app icon, opens straight into your chats, works with saved chats offline. Same account, no new login.</p>
      <button type="button" onClick={() => void runInstall()} className={`${green} mt-5`} data-testid="install-now"><Download size={18} /> Install Echat Chat</button>
    </>;
  } else if (route === 'ios-safari') {
    body = <>
      <p className="text-sm text-[#65676B]" data-install-state="ios-safari">iPhone and iPad install apps like Echat Chat from Safari's Share menu.</p>
      <ol className="mt-4 space-y-3 text-[15px] text-[#1A1A1A]">
        {step(1, <>Tap <b>Share</b> <Share size={15} className="-mt-1 inline" /> at the bottom (iPad: at the top).</>)}
        {step(2, <>Tap <b>Add to Home Screen</b> <PlusSquare size={15} className="-mt-1 inline" />.</>)}
        {step(3, <>Tap <b>Add</b>. Echat Chat appears on your home screen.</>)}
      </ol>
    </>;
  } else if (route === 'ios-other') {
    body = <>
      <p className="text-sm text-[#65676B]" data-install-state="ios-other">On iPhone and iPad, install Echat Chat from Safari.</p>
      <ol className="mt-4 space-y-3 text-[15px] text-[#1A1A1A]">
        {step(1, <>Copy the address below and open it in <b>Safari</b>.</>)}
        {step(2, <>Tap <b>Share</b> <Share size={15} className="-mt-1 inline" />, then <b>Add to Home Screen</b>.</>)}
      </ol>
      <button type="button" onClick={() => void copyLink()} className={`${plain} mt-5`}>{copied ? <><Check size={17} /> Copied</> : <><Copy size={17} /> Copy the address</>}</button>
    </>;
  } else {
    body = <>
      <p className="text-sm text-[#65676B]" data-install-state="manual">Your browser has no install button here yet. Use its menu:</p>
      <ol className="mt-4 space-y-3 text-[15px] text-[#1A1A1A]">
        {isAndroidDevice() ? <>
          {step(1, <>Chrome: tap the menu <MoreVertical size={14} className="-mt-0.5 inline" />, then <b>Install app</b> or <b>Add to Home screen</b>.</>)}
          {step(2, <>Samsung Internet: tap the menu, then <b>Add page to</b> → <b>Home screen</b>.</>)}
        </> : <>
          {step(1, <>Chrome or Edge: click the install icon at the right end of the address bar, or the menu → <b>Install Echat Chat</b>.</>)}
          {step(2, <>Firefox and Safari on computers can't install web apps: use Chrome or Edge.</>)}
        </>}
      </ol>
    </>;
  }

  return (
    <div className="fixed inset-0 z-[120] flex items-end justify-center bg-black/50 p-4 sm:items-center" onClick={onClose}>
      <div className="w-full max-w-sm rounded-lg bg-white p-6 shadow-md" onClick={event => event.stopPropagation()} data-testid="install-sheet" role="dialog" aria-modal="true" aria-labelledby="install-title">
        <div className="flex items-start gap-3">
          <img src={CHAT_LOGO} alt="" className="h-14 w-14" />
          <div className="min-w-0 flex-1"><p id="install-title" className="text-lg font-bold text-[#1A1A1A]">Install Echat Chat</p><p className="text-xs text-[#65676B]">A separate app for chats and calls · by EWORLD</p></div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-[#8A8D91] hover:text-[#1A1A1A]"><X size={20} /></button>
        </div>
        <div className="mt-5">{body}</div>
        {note && <p role="status" className="mt-3 text-sm text-[#65676B]">{note}</p>}
      </div>
    </div>
  );
};

/** Show "Install" buttons? Not inside the installed Echat Chat itself. */
/** Offer "Install Echat Chat" only where it is not installed on this device yet. */
export const showInstallChat = (): boolean => !isChatInstalled();
