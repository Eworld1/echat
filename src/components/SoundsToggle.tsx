import React, { useEffect, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { SOUNDS_CHANGED_EVENT, setSoundsEnabled, soundsEnabled } from '../utils/sounds';

/** Settings → Sounds: eChat's light pop (Like), chime (post sent) and message / notification chime. */
export const SoundsToggle: React.FC = () => {
  const [on, setOn] = useState(soundsEnabled);
  useEffect(() => {
    const sync = () => setOn(soundsEnabled());
    window.addEventListener(SOUNDS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(SOUNDS_CHANGED_EVENT, sync);
  }, []);
  return (
    <div className="flex items-center gap-3 rounded-md border border-[#DADDE1] p-3">
      <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${on ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-[#F0F2F5] text-[#65676B]'}`}>{on ? <Volume2 size={20} /> : <VolumeX size={20} />}</span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold text-[#1A1A1A]">eChat sounds</p>
        <p className="text-xs leading-5 text-[#65676B]">Light pop when you like, a soft chime when your post is up, and a chime for new messages.</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label="eChat sounds"
        onClick={() => setSoundsEnabled(!on)}
        className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${on ? 'bg-[#0B5C3F]' : 'bg-[#BCC0C4]'}`}
      >
        <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white transition-all ${on ? 'left-[22px]' : 'left-0.5'}`} />
      </button>
    </div>
  );
};
