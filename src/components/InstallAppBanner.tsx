import React, { useState } from 'react';
import { EchatLogo } from './EchatLogo';
import { Download, Share, PlusSquare, X } from 'lucide-react';
import { useInstallPrompt } from '../hooks/useInstallPrompt';

const DISMISS_KEY = 'echat_install_dismissed_at';
const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

/** Small "Install Echat" bar + iPhone instructions. Hidden once the app is installed. */
export const InstallAppBanner: React.FC = () => {
  const { canInstall, ios, install } = useInstallPrompt();
  const [showIosHelp, setShowIosHelp] = useState(false);
  const [dismissed, setDismissed] = useState(() => {
    const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
    return Date.now() - at < SEVEN_DAYS;
  });

  if (!canInstall || dismissed) return null;

  const handleInstall = async () => {
    const result = await install();
    if (result === 'ios') setShowIosHelp(true);
  };

  const dismiss = () => {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
    setDismissed(true);
  };

  return (
    <>
      <div className="fixed bottom-3 left-3 right-3 sm:left-auto sm:right-4 sm:max-w-sm z-[70] bg-white rounded-lg shadow-[0_2px_8px_rgba(0,0,0,0.12)] border border-[#DADDE1] p-3 flex items-center gap-3">
        <EchatLogo size={44} className="flex-shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-[#1A1A1A] leading-tight">Install Echat</p>
          <p className="text-xs text-[#65676B] leading-snug">
            {ios ? 'Add it to your Home Screen for the full app experience.' : 'Get the app on your device: faster, full screen, no browser bar.'}
          </p>
        </div>
        <button onClick={handleInstall} className="px-3 py-2 rounded-md bg-[#0B5C3F] hover:bg-[#094A33] text-white text-sm font-semibold inline-flex items-center gap-1.5">
          <Download size={14} /> Install
        </button>
        <button onClick={dismiss} aria-label="Not now" className="text-[#65676B] hover:text-[#1A1A1A]">
          <X size={18} />
        </button>
      </div>

      {showIosHelp && <IosInstallHelp onClose={() => setShowIosHelp(false)} />}
    </>
  );
};

export const IosInstallHelp: React.FC<{ onClose: () => void }> = ({ onClose }) => (
  <div className="fixed inset-0 z-[95] bg-black/50 flex items-end sm:items-center justify-center p-4" onClick={onClose}>
    <div className="bg-white rounded-3xl p-6 max-w-sm w-full shadow-2xl" onClick={e => e.stopPropagation()}>
      <h3 className="text-lg font-extrabold text-slate-900">Install Echat on iPhone / iPad</h3>
      <ol className="mt-4 space-y-3 text-sm text-slate-700">
        <li className="flex items-start gap-3">
          <span className="w-7 h-7 rounded-full bg-[#E7F1EC] text-[#0B5C3F] font-bold flex items-center justify-center flex-shrink-0">1</span>
          <span>Open this page in <strong>Safari</strong>, then tap the <Share size={14} className="inline -mt-1 mx-0.5" /> <strong>Share</strong> button.</span>
        </li>
        <li className="flex items-start gap-3">
          <span className="w-7 h-7 rounded-full bg-[#E7F1EC] text-[#0B5C3F] font-bold flex items-center justify-center flex-shrink-0">2</span>
          <span>Scroll down and tap <PlusSquare size={14} className="inline -mt-1 mx-0.5" /> <strong>Add to Home Screen</strong>.</span>
        </li>
        <li className="flex items-start gap-3">
          <span className="w-7 h-7 rounded-full bg-[#E7F1EC] text-[#0B5C3F] font-bold flex items-center justify-center flex-shrink-0">3</span>
          <span>Tap <strong>Add</strong>. Echat now opens like a normal app.</span>
        </li>
      </ol>
      <button onClick={onClose} className="mt-5 w-full py-2.5 rounded-xl bg-[#0B5C3F] hover:bg-[#094A33] text-white text-sm font-bold">Got it</button>
    </div>
  </div>
);
