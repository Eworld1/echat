import React from 'react';
import { Clapperboard, Download, Gamepad2, MessageCircle, Monitor, Phone, Store, Wallet } from 'lucide-react';
import { EchatLogo } from './EchatLogo';

/** Set to true on the day the app is public on Google Play (and point /get in vercel.json at the link below). */
const PLAY_STORE_LIVE = false;
const PLAY_URL = 'https://play.google.com/store/apps/details?id=com.echat.app';
const CONTACT = 'mailto:eldermoses89@gmail.com';

const FEATURES = [
  { icon: MessageCircle, title: 'Chat', text: 'Text, voice notes and photos with friends and groups.' },
  { icon: Phone, title: 'Calls', text: 'Voice and video calls with one friend or a group.' },
  { icon: Clapperboard, title: 'Reels', text: 'Watch and share short videos.' },
  { icon: Store, title: 'Marketplace', text: 'Buy and sell with people near you.' },
  { icon: Wallet, title: 'Wallet', text: 'Top up with Orange Money and send gifts in Lives.' },
  { icon: Gamepad2, title: 'Games', text: 'Play Ludo, chess and more with friends.' }
];

const PhoneFrame: React.FC<{ src: string; alt: string; className?: string }> = ({ src, alt, className = '' }) => (
  <div className={`overflow-hidden rounded-[28px] border-[7px] border-[#1A1A1A] bg-white shadow-[0_6px_20px_rgba(0,0,0,0.18)] ${className}`}>
    <img src={src} alt={alt} width={390} height={800} className="block h-auto w-full" />
  </div>
);

/** What a signed-out person sees first on a computer. Phones go straight to login. */
export const DesktopLanding: React.FC<{ onOpenWeb: () => void; onSignUp: () => void }> = ({ onOpenWeb, onSignUp }) => {
  const playButton = PLAY_STORE_LIVE
    ? <a href={PLAY_URL} className="flex h-12 items-center gap-2 rounded-lg bg-[#1A1A1A] px-6 text-[16px] font-semibold text-white hover:bg-[#333333]"><Download size={20} />Download on Google Play</a>
    : <span className="flex h-12 items-center gap-2 rounded-lg bg-[#E4E6EB] px-6 text-[16px] font-semibold text-[#1A1A1A]"><Download size={20} />Coming soon on Google Play</span>;
  const webButton = <button type="button" onClick={onOpenWeb} className="flex h-12 items-center gap-2 rounded-lg bg-[#0B5C3F] px-6 text-[16px] font-semibold text-white hover:bg-[#094A33]"><Monitor size={20} />Open Echat on Web</button>;

  return (
    <div className="min-h-dvh bg-white text-[#1A1A1A]" style={{ colorScheme: 'light' }}>
      <header className="border-b border-[#DADDE1]">
        <div className="mx-auto flex h-16 max-w-[1120px] items-center justify-between px-6">
          <span className="flex items-center gap-2.5 text-[22px] font-bold"><EchatLogo size={40} />Echat</span>
          <nav className="flex gap-2">
            <button type="button" onClick={onOpenWeb} className="h-10 rounded-lg px-4 text-[15px] font-semibold hover:bg-[#F0F2F5]">Log in</button>
            <button type="button" onClick={onSignUp} className="h-10 rounded-lg bg-[#E7F1EC] px-4 text-[15px] font-semibold text-[#0B5C3F] hover:bg-[#DCEBE3]">Create account</button>
          </nav>
        </div>
      </header>

      <main>
        <section className="mx-auto grid max-w-[1120px] grid-cols-[1fr_460px] items-center gap-12 px-6 py-14">
          <div>
            <EchatLogo size={112} />
            <h1 className="mt-6 text-[46px] font-bold leading-[1.12]">Chat, Call, Post, Sell — All in One App</h1>
            <p className="mt-4 max-w-[480px] text-[18px] leading-7 text-[#65676B]">Echat is made in Sierra Leone for family, friends and business. Free to join.</p>
            <div className="mt-8 flex flex-wrap gap-3">{playButton}{webButton}</div>
          </div>
          <div className="relative h-[520px]">
            <PhoneFrame src="/landing/chat.webp" alt="A chat between two friends on Echat" className="absolute right-0 top-9 w-[222px]" />
            <PhoneFrame src="/landing/home.webp" alt="The Echat home feed" className="absolute left-0 top-0 w-[232px]" />
          </div>
        </section>

        <section className="bg-[#F0F2F5] py-14">
          <div className="mx-auto max-w-[1120px] px-6">
            <h2 className="text-[30px] font-bold">Everything in one place</h2>
            <ul className="mt-7 grid grid-cols-3 gap-4">
              {FEATURES.map(({ icon: Icon, title, text }) => (
                <li key={title} className="rounded-lg border border-[#DADDE1] bg-white p-5">
                  <Icon size={28} className="text-[#0B5C3F]" />
                  <h3 className="mt-3 text-[18px] font-bold">{title}</h3>
                  <p className="mt-1 text-[15px] leading-6 text-[#65676B]">{text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="mx-auto grid max-w-[1120px] grid-cols-[1fr_250px_250px] items-center gap-12 px-6 py-14">
          <div>
            <h2 className="text-[30px] font-bold">{PLAY_STORE_LIVE ? 'Get Echat on your phone' : 'Use Echat on your phone'}</h2>
            <p className="mt-3 text-[17px] leading-7 text-[#65676B]">Point your phone camera at this code.{PLAY_STORE_LIVE ? ' It opens Echat on Google Play.' : ' It opens Echat in your phone browser now, and Google Play when the app is out.'}</p>
            <div className="mt-6">{webButton}</div>
          </div>
          <img src="/landing/qr.svg" alt="QR code to open Echat on your phone" width={250} height={250} className="rounded-lg border border-[#DADDE1] p-3" />
          <PhoneFrame src="/landing/games.webp" alt="Games on Echat" className="w-[210px] justify-self-end" />
        </section>
      </main>

      <footer className="border-t border-[#DADDE1]">
        <div className="mx-auto flex max-w-[1120px] items-center justify-between px-6 py-6 text-[14px] text-[#65676B]">
          <span>Echat, Freetown, Sierra Leone · from <b className="font-semibold text-[#1A1A1A]">Eworld (LEK GOD)</b></span>
          <nav className="flex gap-5"><a href="/privacy" className="hover:underline">Privacy</a><a href="/terms" className="hover:underline">Terms</a><a href={CONTACT} className="hover:underline">Contact</a></nav>
        </div>
      </footer>
    </div>
  );
};
