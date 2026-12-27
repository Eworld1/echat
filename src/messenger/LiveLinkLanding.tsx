import React, { Suspense, useEffect, useState } from 'react';
import { Eye, Radio } from 'lucide-react';
import { publicLive, type PublicLive } from '../services/liveConnect';
import { UserAvatar } from '../components/UserAvatar';
import { CHAT_LOGO } from './chatBase';

// The guest viewer has the video code (LiveKit): loaded only when someone watches as a guest.
const GuestLiveScreen = React.lazy(() => import('./GuestLiveScreen').then(module => ({ default: module.GuestLiveScreen })));

/** The live id in this address (…/chat/live/live_…), or ''. */
export const liveIdInPath = (pathname = window.location.pathname) => pathname.match(/\/live\/(live_[0-9a-f]{20})\/?$/i)?.[1] || '';

/**
 * Someone opened a live's share link without being signed in: who is live, the title and the state first
 * (only for lives shared by link; anything else just says it isn't available), then Log in to watch. The live
 * opens by itself after logging in (the id is kept for this tab).
 */
export const LiveLinkLanding: React.FC<{ liveId: string; onLogin: () => void }> = ({ liveId, onLogin }) => {
  const [state, setState] = useState<{ live?: PublicLive; gone?: boolean }>({});
  const [asGuest, setAsGuest] = useState(false);
  useEffect(() => {
    try { sessionStorage.setItem('echat_open_live', liveId); } catch { /* ignore */ }
    let alive = true;
    void publicLive(liveId).then(result => { if (alive) setState({ live: result.live }); }).catch(() => { if (alive) setState({ gone: true }); });
    return () => { alive = false; };
  }, [liveId]);
  const { live, gone } = state;
  if (asGuest) return <Suspense fallback={<main className="min-h-[100dvh] bg-black" />}><GuestLiveScreen liveId={liveId} onLogin={() => { setAsGuest(false); onLogin(); }} onClose={() => setAsGuest(false)} /></Suspense>;
  return (
    <main className="ec-human flex min-h-[100dvh] flex-col items-center justify-center bg-white px-6 py-10 text-center text-[#1A1A1A]" data-testid="live-link-landing" data-state={live ? 'live' : gone ? 'gone' : 'loading'}>
      <img src={CHAT_LOGO} alt="Echat Chat" className="h-12 w-12" />
      <div className="mt-8 w-full max-w-sm rounded-xl border border-[#E4E6EB] px-5 py-6">
        {!live && !gone && <p className="py-6 text-[15px] text-[#65676B]">Opening the live…</p>}
        {gone && <>
          <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-[#F0F2F5] text-[#65676B]"><Radio size={26} /></span>
          <p className="mt-4 text-[17px] font-semibold" data-testid="live-link-gone">This live has ended or is not available</p>
          <p className="mt-1 text-[14px] text-[#65676B]">If a friend invited you, log in to see if you can watch.</p>
        </>}
        {live && <>
          <div className="relative mx-auto w-fit">
            <UserAvatar src={live.host.avatar} name={live.host.name} size={84} />
            <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded-[4px] bg-[#E41E3F] px-1.5 text-[11px] font-bold leading-[18px] text-white">{live.paused ? 'PAUSED' : 'LIVE'}</span>
          </div>
          <p className="mt-4 text-[18px] font-semibold" data-testid="live-link-host">{live.host.name} is live</p>
          {live.title && <p className="mt-1 text-[15px] text-[#1A1A1A]" data-testid="live-link-title">{live.title}</p>}
          <p className="mt-2 flex items-center justify-center gap-1.5 text-[13px] text-[#65676B]"><Eye size={14} />{live.watchingCount} watching</p>
        </>}
      </div>
      <button type="button" onClick={onLogin} data-testid="live-link-login" className="mt-6 h-12 w-full max-w-sm rounded-xl bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33]">Log in to watch</button>
      {live?.guestsAllowed && <button type="button" onClick={() => setAsGuest(true)} data-testid="live-link-guest" className="mt-2 h-12 w-full max-w-sm rounded-xl border border-[#DADDE1] text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]">Watch without an account</button>}
      <p className="mt-2 text-[13px] text-[#65676B]">New to Echat? You can sign up on the next screen.</p>
    </main>
  );
};
