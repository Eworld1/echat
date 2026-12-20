/**
 * Echat Chat: the "Send location" screen and the "Create poll" screen (lazy chunk, opened from + in a chat).
 *
 * Location: nothing is read from the phone until the person taps a button (that tap is the permission
 * request), and nothing is sent until they tap Send. The map is Leaflet with free OpenStreetMap tiles.
 */
import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ArrowLeft, BarChart3, Check, Contact as ContactIcon, Crosshair, Loader2, MapPin, Navigation, Plus, Radio, Search, Send, X } from 'lucide-react';
import { UserAvatar } from '../UserAvatar';
import { useBackButton } from '../../hooks/useBackButton';
import { friendlyError } from '../../services/friendlyError';
import {
  LIVE_CHOICES, LocationError, POLL_MAX_OPTION, POLL_MAX_OPTIONS, POLL_MAX_QUESTION, currentPosition, locationHelp, locationPermission,
  PhonePickError, isAndroidPhone, isApplePhone, phoneContactsSupported, pickPhoneContacts, validPhone,
  placeAt, pollProblem, searchPlaces, type ContactDraft, type LocationDraft, type LocationProblem, type PlaceResult, type PollDraft
} from '../../services/chatCards';
import { MAP_CREDIT, TILE_URL } from './ChatCardBubbles';

/** Freetown, when we don't know where the person is yet. */
const DEFAULT_CENTER = { lat: 8.4844, lng: -13.2344 };

const pinIcon = (color: string) => L.divIcon({
  className: '',
  iconSize: [34, 34],
  iconAnchor: [17, 34],
  html: `<svg xmlns="http://www.w3.org/2000/svg" width="34" height="34" viewBox="0 0 24 24" fill="${color}" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3" fill="#fff"/></svg>`
});
const meIcon = L.divIcon({ className: '', iconSize: [18, 18], iconAnchor: [9, 9], html: '<span style="display:block;width:18px;height:18px;border-radius:50%;background:#1A73E8;border:3px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.2)"></span>' });

/** The map: tap or drag the pin to choose a spot. */
const PickerMap: React.FC<{ center: { lat: number; lng: number }; zoom: number; pin: { lat: number; lng: number } | null; me: { lat: number; lng: number } | null; onPick: (spot: { lat: number; lng: number }) => void }> = ({ center, zoom, pin, me, onPick }) => {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const pinMarker = useRef<L.Marker | null>(null);
  const meMarker = useRef<L.Marker | null>(null);
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  useEffect(() => {
    if (!box.current || map.current) return;
    const created = L.map(box.current, { zoomControl: true, attributionControl: true, zoomAnimation: false, markerZoomAnimation: false }).setView([center.lat, center.lng], zoom);
    L.tileLayer(TILE_URL, { maxZoom: 19, attribution: MAP_CREDIT }).addTo(created);
    created.attributionControl.setPrefix(false);
    created.on('click', event => pickRef.current({ lat: event.latlng.lat, lng: event.latlng.lng }));
    map.current = created;
    // The sheet slides in: measure again once it has its real size.
    const timer = window.setTimeout(() => created.invalidateSize(), 250);
    // Stop any pan / zoom still running first: removing a moving map throws inside Leaflet.
    return () => { window.clearTimeout(timer); created.stop(); created.off(); created.remove(); map.current = null; pinMarker.current = null; meMarker.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { map.current?.setView([center.lat, center.lng], zoom, { animate: false }); }, [center.lat, center.lng, zoom]);
  useEffect(() => {
    const m = map.current; if (!m) return;
    if (!pin) { pinMarker.current?.remove(); pinMarker.current = null; return; }
    if (!pinMarker.current) {
      pinMarker.current = L.marker([pin.lat, pin.lng], { icon: pinIcon('#E53935'), draggable: true, keyboard: false }).addTo(m);
      pinMarker.current.on('dragend', () => { const at = pinMarker.current!.getLatLng(); pickRef.current({ lat: at.lat, lng: at.lng }); });
    } else pinMarker.current.setLatLng([pin.lat, pin.lng]);
  }, [pin]);
  useEffect(() => {
    const m = map.current; if (!m || !me) return;
    if (!meMarker.current) meMarker.current = L.marker([me.lat, me.lng], { icon: meIcon, interactive: false, keyboard: false }).addTo(m);
    else meMarker.current.setLatLng([me.lat, me.lng]);
  }, [me]);
  return <div ref={box} data-testid="location-map" className="h-full w-full bg-[#E9EDEF]" />;
};

type Here = { lat: number; lng: number; accuracy: number; name?: string; address?: string };

export const LocationSheet: React.FC<{ onSend: (draft: LocationDraft) => Promise<void>; onClose: () => void }> = ({ onSend, onClose }) => {
  useBackButton(true, onClose);
  const [permission, setPermission] = useState<'granted' | 'denied' | 'prompt' | 'unknown' | 'checking'>('checking');
  const [here, setHere] = useState<Here | null>(null);
  const [finding, setFinding] = useState(false);
  const [problem, setProblem] = useState<LocationProblem | null>(null);
  const [center, setCenter] = useState({ ...DEFAULT_CENTER, zoom: 13 });
  const [pin, setPin] = useState<{ lat: number; lng: number; name?: string; address?: string; source: 'place' | 'pin' } | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PlaceResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [liveOpen, setLiveOpen] = useState(false);
  const [liveMinutes, setLiveMinutes] = useState<15 | 60 | 480>(15);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const pinLookup = useRef(0);

  /** Ask the phone where I am (only after a tap, or when permission was already given). */
  const findMe = async () => {
    setFinding(true); setProblem(null); setError('');
    try {
      const spot: Here = await currentPosition();
      setPermission('granted');
      setHere(spot);
      setCenter({ lat: spot.lat, lng: spot.lng, zoom: 16 });
      const place = await placeAt(spot.lat, spot.lng);
      const full: Here = place ? { ...spot, name: place.name, address: place.address } : spot;
      setHere(full);
      return full;
    } catch (err) {
      const kind = err instanceof LocationError ? err.problem : 'unavailable';
      setProblem(kind);
      if (kind === 'denied') setPermission('denied');
      return null;
    } finally { setFinding(false); }
  };

  useEffect(() => {
    let alive = true;
    void locationPermission().then(state => {
      if (!alive) return;
      setPermission(state);
      // Already allowed before: show where I am at once (no new question). Otherwise wait for a tap.
      if (state === 'granted') void findMe();
    });
    return () => { alive = false; };
  }, []);

  const choosePin = (spot: { lat: number; lng: number }) => {
    setPin({ ...spot, source: 'pin' }); setLiveOpen(false); setError('');
    const ticket = ++pinLookup.current;
    void placeAt(spot.lat, spot.lng).then(place => { if (place && ticket === pinLookup.current) setPin(current => (current && current.source === 'pin' ? { ...current, name: place.name, address: place.address } : current)); });
  };
  const search = async (event: React.FormEvent) => {
    event.preventDefault();
    const q = query.trim();
    if (q.length < 2) { setSearchError('Type a place or address.'); return; }
    setSearching(true); setSearchError(''); setResults(null);
    try { const data = await searchPlaces(q, here); setResults(data.places); if (!data.places.length) setSearchError('No places found. Try other words, or drop a pin on the map.'); }
    catch (err) { setSearchError(friendlyError(err, 'Place search is not available right now. You can drop a pin on the map instead.')); }
    finally { setSearching(false); }
  };
  const pickResult = (place: PlaceResult) => {
    pinLookup.current++;
    setPin({ lat: place.lat, lng: place.lng, name: place.name, address: place.address, source: 'place' });
    setCenter({ lat: place.lat, lng: place.lng, zoom: 17 });
    setResults(null); setLiveOpen(false);
  };
  const send = async (draft: LocationDraft) => {
    setSending(true); setError('');
    try { await onSend(draft); onClose(); }
    catch (err) { setError(friendlyError(err, 'Could not send this location. Please try again.')); }
    finally { setSending(false); }
  };
  const sendCurrent = async () => {
    const spot = here || await findMe();
    if (!spot) return;
    await send({ lat: spot.lat, lng: spot.lng, accuracy: spot.accuracy, source: 'current', ...(spot.name ? { name: spot.name } : {}), ...(spot.address ? { address: spot.address } : {}) });
  };
  const sendLive = async () => {
    // Always a fresh position for the start of live sharing.
    const spot = await findMe();
    if (!spot) return;
    await send({ lat: spot.lat, lng: spot.lng, accuracy: spot.accuracy, source: 'live', minutes: liveMinutes });
  };
  const help = problem ? locationHelp(problem) : null;
  const row = 'flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left hover:bg-[#F0F2F5] disabled:opacity-60';

  return <div className="fixed inset-0 z-[130] flex flex-col bg-white" role="dialog" aria-label="Send location" data-testid="location-sheet">
    <header className="flex h-14 shrink-0 items-center gap-2 bg-[#0B5C3F] px-2 text-white">
      <button type="button" onClick={onClose} aria-label="Cancel" data-testid="location-cancel" className="grid h-10 w-10 place-items-center rounded-full hover:bg-white/10"><ArrowLeft size={22} /></button>
      <h2 className="text-[17px] font-semibold">Send location</h2>
    </header>
    <div className="relative h-[38dvh] min-h-[200px] shrink-0">
      <PickerMap center={center} zoom={center.zoom} pin={pin} me={here} onPick={choosePin} />
      {here && <button type="button" onClick={() => setCenter({ lat: here.lat, lng: here.lng, zoom: 16 })} aria-label="Show my location" className="absolute bottom-3 right-3 z-[500] grid h-11 w-11 place-items-center rounded-full bg-white text-[#1A73E8] shadow-md"><Crosshair size={20} /></button>}
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto">
      <form onSubmit={search} className="flex items-center gap-2 border-b border-slate-200 px-3 py-2" role="search">
        <span className="flex min-h-10 flex-1 items-center gap-2 rounded-full bg-[#F0F2F5] px-3">
          <Search size={17} className="text-[#54656F]" />
          <input value={query} onChange={event => setQuery(event.target.value.slice(0, 120))} placeholder="Search for a place or address" aria-label="Search for a place or address" data-testid="place-search" enterKeyHint="search" className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" />
          {query && <button type="button" onClick={() => { setQuery(''); setResults(null); setSearchError(''); }} aria-label="Clear search" className="text-[#54656F]"><X size={16} /></button>}
        </span>
        <button type="submit" disabled={searching} data-testid="place-search-go" className="min-h-10 rounded-full bg-[#0B5C3F] px-4 text-[14px] font-semibold text-white disabled:opacity-60">{searching ? <Loader2 size={16} className="animate-spin" /> : 'Search'}</button>
      </form>
      {searchError && <p role="status" className="px-4 py-2 text-[13px] text-[#667781]">{searchError}</p>}
      {results && results.length > 0 && <ul aria-label="Search results" className="border-b border-slate-200">
        {results.map((place, index) => <li key={`${place.lat},${place.lng},${index}`}><button type="button" data-testid="place-result" onClick={() => pickResult(place)} className={row}>
          <MapPin size={20} className="shrink-0 text-[#E53935]" />
          <span className="min-w-0"><span className="block truncate text-[15px] font-medium text-[#1A1A1A]">{place.name || 'Place'}</span><span className="block truncate text-[12.5px] text-[#667781]">{place.address}</span></span>
        </button></li>)}
      </ul>}

      {pin && <div className="border-b border-slate-200 bg-[#F7F8FA] px-4 py-3" data-testid="pin-panel">
        <p className="text-[12px] font-semibold uppercase tracking-wide text-[#667781]">{pin.source === 'place' ? 'Selected place' : 'Pinned location'}</p>
        <p className="mt-0.5 text-[15px] font-semibold text-[#1A1A1A]">{pin.name || 'Dropped pin'}</p>
        <p className="text-[12.5px] text-[#667781]">{pin.address || `${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)}`}</p>
        <div className="mt-2 flex gap-2">
          <button type="button" data-testid="pin-send" disabled={sending} onClick={() => void send({ lat: pin.lat, lng: pin.lng, source: pin.source, ...(pin.name ? { name: pin.name } : {}), ...(pin.address ? { address: pin.address } : {}) })}
            className="flex min-h-10 flex-1 items-center justify-center gap-2 rounded-full bg-[#0B5C3F] text-[14px] font-semibold text-white disabled:opacity-60">{sending ? <Loader2 size={16} className="animate-spin" /> : <MapPin size={16} />}Send this location</button>
          <button type="button" onClick={() => setPin(null)} className="min-h-10 rounded-full px-4 text-[14px] font-semibold text-[#54656F] hover:bg-[#E4E6EB]">Clear</button>
        </div>
      </div>}

      {(permission === 'prompt' || permission === 'unknown') && !here && !help && <div className="border-b border-slate-200 px-4 py-3">
        <p className="text-[13.5px] leading-5 text-[#54656F]">To send where you are, Echat Chat needs your phone's location. Your location is only sent when you tap Send, and only to this chat.</p>
        <button type="button" data-testid="location-allow" disabled={finding} onClick={() => void findMe()} className="mt-2 flex min-h-10 items-center gap-2 rounded-full bg-[#0B5C3F] px-4 text-[14px] font-semibold text-white disabled:opacity-60">{finding ? <Loader2 size={16} className="animate-spin" /> : <Navigation size={16} />}Use my location</button>
      </div>}

      {help && <div role="alert" className="border-b border-slate-200 bg-[#FFF8E1] px-4 py-3" data-testid="location-problem" data-problem={problem || ''}>
        <p className="text-[14px] font-semibold text-[#1A1A1A]">{help.title}</p>
        <p className="mt-1 text-[13px] leading-5 text-[#54656F]">{help.steps}</p>
        <button type="button" data-testid="location-retry" disabled={finding} onClick={() => void findMe()} className="mt-2 min-h-9 rounded-full border border-[#0B5C3F] px-4 text-[13.5px] font-semibold text-[#0B5C3F] disabled:opacity-60">{finding ? 'Trying…' : 'Try again'}</button>
      </div>}

      <button type="button" data-testid="send-current" disabled={sending || finding || permission === 'checking'} onClick={() => void sendCurrent()} className={row}>
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#0B5C3F] text-white">{finding ? <Loader2 size={18} className="animate-spin" /> : <Navigation size={18} />}</span>
        <span className="min-w-0"><span className="block text-[15px] font-semibold text-[#1A1A1A]">Send your current location</span>
          <span className="block truncate text-[12.5px] text-[#667781]" data-testid="current-address">{here ? (here.address || `Accurate to ${Math.round(here.accuracy)} m`) : finding ? 'Finding where you are…' : 'Uses your phone\'s location'}</span></span>
      </button>
      <button type="button" data-testid="live-open" disabled={sending} onClick={() => setLiveOpen(open => !open)} aria-expanded={liveOpen} className={row}>
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#E7F1EC] text-[#0B5C3F]"><Radio size={18} /></span>
        <span className="min-w-0"><span className="block text-[15px] font-semibold text-[#1A1A1A]">Share live location</span><span className="block text-[12.5px] text-[#667781]">People in this chat see where you are as you move</span></span>
      </button>
      {liveOpen && <div className="px-4 pb-4" data-testid="live-panel">
        <div role="radiogroup" aria-label="Share for" className="flex gap-2">
          {LIVE_CHOICES.map(choice => <button key={choice.minutes} type="button" role="radio" aria-checked={liveMinutes === choice.minutes} data-testid={`live-${choice.minutes}`} onClick={() => setLiveMinutes(choice.minutes)}
            className={`min-h-10 flex-1 rounded-full border text-[14px] font-semibold ${liveMinutes === choice.minutes ? 'border-[#0B5C3F] bg-[#E7F1EC] text-[#0B5C3F]' : 'border-slate-300 text-[#1A1A1A]'}`}>{choice.label}</button>)}
        </div>
        <p className="mt-2 text-[12.5px] leading-[18px] text-[#667781]">Your location updates while Echat Chat is open on this phone (phones pause apps in the background). Sharing stops by itself when the time is up, and you can stop it any time.</p>
        <button type="button" data-testid="live-send" disabled={sending || finding} onClick={() => void sendLive()} className="mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-[#0B5C3F] text-[15px] font-semibold text-white disabled:opacity-60">{sending || finding ? <Loader2 size={17} className="animate-spin" /> : <Radio size={17} />}Share live location</button>
      </div>}
      {!pin && <p className="px-4 py-3 text-[12.5px] text-[#667781]">Or tap the map to drop a pin on any place.</p>}
      {error && <p role="alert" className="px-4 pb-3 text-[13px] text-[#C62828]">{error}</p>}
    </div>
  </div>;
};

export const PollSheet: React.FC<{ onSend: (draft: PollDraft) => Promise<void>; onClose: () => void }> = ({ onSend, onClose }) => {
  useBackButton(true, onClose);
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState<{ key: number; text: string }[]>([{ key: 1, text: '' }, { key: 2, text: '' }]);
  const [multiple, setMultiple] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [tried, setTried] = useState(false);
  const nextKey = useRef(3);
  const draft: PollDraft = { question, options: options.map(option => option.text), multiple, anonymous };
  const problem = pollProblem(draft);
  const duplicates = new Set(options.map(option => option.text.trim().toLowerCase()).filter((text, index, all) => text && all.indexOf(text) !== index));
  const add = () => { if (options.length >= POLL_MAX_OPTIONS) return; setOptions(list => [...list, { key: nextKey.current++, text: '' }]); };
  const remove = (key: number) => setOptions(list => (list.length > 2 ? list.filter(option => option.key !== key) : list));
  const send = async () => {
    setTried(true);
    if (problem) { setError(problem); return; }
    setSending(true); setError('');
    try { await onSend({ ...draft, question: question.trim(), options: options.map(option => option.text.trim()) }); onClose(); }
    catch (err) { setError(friendlyError(err, 'Could not send the poll. Please try again.')); }
    finally { setSending(false); }
  };
  const toggle = (on: boolean, set: (value: boolean) => void, label: string, hint: string, testId: string) => (
    <label className="flex min-h-14 cursor-pointer items-center gap-3 px-4 py-2">
      <span className="min-w-0 flex-1"><span className="block text-[15px] font-medium text-[#1A1A1A]">{label}</span><span className="block text-[12.5px] leading-[17px] text-[#667781]">{hint}</span></span>
      <input type="checkbox" role="switch" checked={on} onChange={event => set(event.target.checked)} data-testid={testId} className="peer sr-only" />
      <span aria-hidden="true" className={`relative h-6 w-11 shrink-0 rounded-full transition ${on ? 'bg-[#0B5C3F]' : 'bg-[#C4C9CE]'} peer-focus-visible:ring-2 peer-focus-visible:ring-[#0B5C3F]/40`}><span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? 'left-[22px]' : 'left-0.5'}`} /></span>
    </label>
  );
  return <div className="fixed inset-0 z-[130] flex flex-col bg-white" role="dialog" aria-label="Create poll" data-testid="poll-sheet">
    <header className="flex h-14 shrink-0 items-center gap-2 bg-[#0B5C3F] px-2 text-white">
      <button type="button" onClick={onClose} aria-label="Cancel" data-testid="poll-cancel" className="grid h-10 w-10 place-items-center rounded-full hover:bg-white/10"><ArrowLeft size={22} /></button>
      <h2 className="flex-1 text-[17px] font-semibold">Create poll</h2>
    </header>
    <div className="mx-auto w-full max-w-lg min-h-0 flex-1 overflow-y-auto pb-4">
      <div className="px-4 pt-4">
        <label htmlFor="poll-question" className="text-[13px] font-semibold text-[#0B5C3F]">Question</label>
        <textarea id="poll-question" data-testid="poll-question-input" value={question} rows={2} maxLength={POLL_MAX_QUESTION} dir="auto" onChange={event => setQuestion(event.target.value.slice(0, POLL_MAX_QUESTION))} placeholder="Ask a question"
          className={`mt-1 block w-full resize-none rounded-lg border px-3 py-2 text-[15px] outline-none focus:border-[#0B5C3F] ${tried && !question.trim() ? 'border-[#C62828]' : 'border-slate-300'}`} />
        <p className="mt-0.5 text-right text-[11.5px] text-[#667781]">{question.length}/{POLL_MAX_QUESTION}</p>
      </div>
      <div className="px-4">
        <p className="text-[13px] font-semibold text-[#0B5C3F]">Options</p>
        <ul className="mt-1 space-y-2">
          {options.map((option, index) => {
            const bad = tried && (!option.text.trim() || duplicates.has(option.text.trim().toLowerCase()));
            return <li key={option.key} className="flex items-center gap-2">
              <input value={option.text} maxLength={POLL_MAX_OPTION} dir="auto" data-testid="poll-option-input" aria-label={`Option ${index + 1}`} placeholder={`Option ${index + 1}`}
                onChange={event => { const text = event.target.value.slice(0, POLL_MAX_OPTION); setOptions(list => list.map(item => (item.key === option.key ? { ...item, text } : item))); }}
                className={`min-h-11 min-w-0 flex-1 rounded-lg border px-3 text-[15px] outline-none focus:border-[#0B5C3F] ${bad ? 'border-[#C62828]' : 'border-slate-300'}`} />
              <button type="button" onClick={() => remove(option.key)} disabled={options.length <= 2} aria-label={`Remove option ${index + 1}`} data-testid="poll-option-remove" className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-[#F0F2F5] disabled:opacity-30"><X size={18} /></button>
            </li>;
          })}
        </ul>
        {options.length < POLL_MAX_OPTIONS
          ? <button type="button" onClick={add} data-testid="poll-add-option" className="mt-2 flex min-h-10 items-center gap-2 rounded-full px-2 text-[14px] font-semibold text-[#0B5C3F] hover:bg-[#E7F1EC]"><Plus size={18} />Add option</button>
          : <p className="mt-2 text-[12.5px] text-[#667781]" data-testid="poll-max-note">A poll can have up to {POLL_MAX_OPTIONS} options.</p>}
      </div>
      <div className="mt-3 border-t border-slate-200">
        {toggle(multiple, setMultiple, 'Allow multiple answers', 'People can choose more than one option.', 'poll-multiple')}
        {toggle(anonymous, setAnonymous, 'Anonymous voting', 'Nobody, not even you, can see who voted for what. Only the totals show.', 'poll-anonymous')}
      </div>
      {error && <p role="alert" data-testid="poll-error" className="px-4 pt-2 text-[13px] text-[#C62828]">{error}</p>}
    </div>
    <div className="shrink-0 border-t border-slate-200 px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3">
      <button type="button" data-testid="poll-send" disabled={sending} onClick={() => void send()} className="mx-auto flex min-h-11 w-full max-w-lg items-center justify-center gap-2 rounded-full bg-[#0B5C3F] text-[15px] font-semibold text-white disabled:opacity-60">{sending ? <Loader2 size={17} className="animate-spin" /> : <BarChart3 size={17} />}Send poll</button>
    </div>
  </div>;
};

/** Up to this many contacts in one go (each is sent as its own card). */
const MAX_CONTACTS = 5;
type PickedPhone = { key: string; name: string; phones: string[]; email?: string };

/**
 * Share contact: Echat contacts (search, tick up to 5) and, on phones that support it, the phone's own
 * contact picker (only the contacts ticked there come back). Everything chosen is listed for review, and
 * nothing is sent until Send is tapped.
 */
export const ContactSheet: React.FC<{ people: { id: string; name: string; avatar?: string }[]; loading?: boolean; myId?: string; onSend: (drafts: ContactDraft[]) => Promise<void>; onClose: () => void }> = ({ people, loading, myId, onSend, onClose }) => {
  useBackButton(true, onClose);
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [phonePicked, setPhonePicked] = useState<PickedPhone[]>([]);
  const [phoneProblem, setPhoneProblem] = useState<'' | 'denied' | 'unsupported' | 'failed'>('');
  const [manual, setManual] = useState<{ name: string; phone: string } | null>(null);
  const [manualError, setManualError] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const total = chosen.length + phonePicked.length;
  const q = query.trim().toLowerCase();
  const list = people.filter(person => person.id !== myId && (!q || person.name.toLowerCase().includes(q))).slice(0, 200);
  const toggle = (id: string) => setChosen(current => (current.includes(id) ? current.filter(item => item !== id) : current.length + phonePicked.length >= MAX_CONTACTS ? current : [...current, id]));
  const fromPhone = async () => {
    setPhoneProblem('');
    try {
      const picked = await pickPhoneContacts();
      setPhonePicked(current => [...current, ...picked.map((item, index) => ({ ...item, name: item.name || item.phones[0], key: `p${Date.now()}${index}` }))].slice(0, MAX_CONTACTS - chosen.length));
    } catch (err) {
      const problem = err instanceof PhonePickError ? err.problem : 'failed';
      setPhoneProblem(problem);
      if (problem === 'unsupported') setManual(current => current || { name: '', phone: '' });
    }
  };
  const addManual = () => {
    if (!manual) return;
    if (!manual.name.trim()) { setManualError('Write the name.'); return; }
    if (!validPhone(manual.phone)) { setManualError('Write a valid phone number (with the country code if it is not from Sierra Leone).'); return; }
    if (total >= MAX_CONTACTS) { setManualError(`You can send up to ${MAX_CONTACTS} contacts at once.`); return; }
    setPhonePicked(current => [...current, { key: `m${Date.now()}`, name: manual.name.trim(), phones: [manual.phone.trim()] }]);
    setManual({ name: '', phone: '' }); setManualError('');
  };
  const send = async () => {
    if (!total) { setError('Choose a contact first.'); return; }
    setSending(true); setError('');
    const drafts: ContactDraft[] = [
      ...chosen.map(id => ({ kind: 'echat' as const, userId: id })),
      ...phonePicked.map(item => ({ kind: 'phone' as const, name: item.name, phones: item.phones, ...(item.email ? { email: item.email } : {}) }))
    ];
    try { await onSend(drafts); onClose(); }
    catch (err) { setError(friendlyError(err, 'Could not send. Please try again.')); }
    finally { setSending(false); }
  };
  const deniedHelp = isAndroidPhone()
    ? 'Phone contacts were not shared. To allow it: open Chrome settings > Site settings > Contacts (or your phone Settings > Apps > Chrome > Permissions > Contacts), allow it, then try again.'
    : 'Phone contacts were not shared. Allow Contacts for this browser in your device settings, then try again.';
  const unsupportedHelp = isApplePhone()
    ? 'iPhone browsers don\'t let websites open your contacts. Type the name and number below instead.'
    : 'This browser can\'t open your phone contacts (only Chrome on Android can). Type the name and number below instead.';
  const chosenPeople = chosen.map(id => people.find(person => person.id === id)).filter((person): person is { id: string; name: string; avatar?: string } => Boolean(person));

  return <div className="fixed inset-0 z-[130] flex flex-col bg-white" role="dialog" aria-label="Share contact" data-testid="contact-sheet">
    <header className="flex h-14 shrink-0 items-center gap-2 bg-[#0B5C3F] px-2 text-white">
      <button type="button" onClick={onClose} aria-label="Cancel" data-testid="contact-cancel" className="grid h-10 w-10 place-items-center rounded-full hover:bg-white/10"><ArrowLeft size={22} /></button>
      <h2 className="flex-1 text-[17px] font-semibold">Share contact</h2>
      <span className="pr-2 text-[13px] text-white/85">{total ? `${total} selected` : ''}</span>
    </header>
    <div className="mx-auto w-full max-w-lg min-h-0 flex-1 overflow-y-auto">
      <div className="border-b border-slate-200 px-3 py-2">
        <span className="flex min-h-10 items-center gap-2 rounded-full bg-[#F0F2F5] px-3">
          <Search size={17} className="text-[#54656F]" />
          <input value={query} onChange={event => setQuery(event.target.value.slice(0, 60))} placeholder="Search Echat contacts" aria-label="Search Echat contacts" data-testid="contact-search" className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" />
        </span>
      </div>
      <button type="button" data-testid="contact-from-phone" onClick={() => void fromPhone()} className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left hover:bg-[#F0F2F5]">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#E7F1EC] text-[#0B5C3F]"><ContactIcon size={19} /></span>
        <span className="min-w-0"><span className="block text-[15px] font-semibold text-[#1A1A1A]">From phone contacts</span>
          <span className="block text-[12.5px] text-[#667781]">{phoneContactsSupported() ? 'Pick from your phone. Only the ones you pick are used.' : 'Type a name and number'}</span></span>
      </button>
      {phoneProblem && phoneProblem !== 'unsupported' && <p role="alert" data-testid="contact-phone-problem" data-problem={phoneProblem} className="mx-4 mb-2 rounded-md bg-[#FFF8E1] px-3 py-2 text-[13px] leading-5 text-[#54656F]">{phoneProblem === 'denied' ? deniedHelp : 'Could not open your phone contacts. You can still share Echat contacts, or type a name and number.'}</p>}
      {phoneProblem === 'unsupported' && <p role="status" data-testid="contact-phone-problem" data-problem="unsupported" className="mx-4 mb-2 rounded-md bg-[#F0F2F5] px-3 py-2 text-[13px] leading-5 text-[#54656F]">{unsupportedHelp}</p>}
      {manual && <div className="mx-4 mb-3 space-y-2 rounded-lg border border-slate-200 p-3" data-testid="contact-manual">
        <input value={manual.name} onChange={event => setManual({ ...manual, name: event.target.value.slice(0, 80) })} placeholder="Name" aria-label="Contact name" data-testid="contact-manual-name" className="min-h-11 w-full rounded-md border border-slate-300 px-3 text-[15px] outline-none focus:border-[#0B5C3F]" />
        <input value={manual.phone} onChange={event => setManual({ ...manual, phone: event.target.value.slice(0, 30) })} placeholder="Phone number, e.g. +232 76 123456" aria-label="Phone number" inputMode="tel" data-testid="contact-manual-phone" className="min-h-11 w-full rounded-md border border-slate-300 px-3 text-[15px] outline-none focus:border-[#0B5C3F]" />
        {manualError && <p role="alert" className="text-[12.5px] text-[#C62828]">{manualError}</p>}
        <button type="button" data-testid="contact-manual-add" onClick={addManual} className="min-h-10 rounded-full border border-[#0B5C3F] px-4 text-[14px] font-semibold text-[#0B5C3F]">Add</button>
      </div>}
      {total > 0 && <div className="border-y border-slate-200 bg-[#F7F8FA] px-4 py-2" data-testid="contact-review">
        <p className="text-[12px] font-semibold uppercase tracking-wide text-[#667781]">To send</p>
        <ul className="mt-1 space-y-1">
          {chosenPeople.map(person => <li key={person.id} className="flex items-center gap-2 text-[14px]"><UserAvatar src={person.avatar} name={person.name} size={28} /><span className="min-w-0 flex-1 truncate">{person.name} <span className="text-[12px] text-[#667781]">· Echat</span></span><button type="button" aria-label={`Remove ${person.name}`} onClick={() => toggle(person.id)} className="grid h-8 w-8 place-items-center rounded-full text-[#54656F] hover:bg-[#E4E6EB]"><X size={15} /></button></li>)}
          {phonePicked.map(item => <li key={item.key} className="flex items-center gap-2 text-[14px]" data-testid="contact-review-phone"><UserAvatar name={item.name} size={28} /><span className="min-w-0 flex-1 truncate">{item.name} <span className="text-[12px] text-[#667781]">· {item.phones.join(', ')}</span></span><button type="button" aria-label={`Remove ${item.name}`} onClick={() => setPhonePicked(current => current.filter(other => other.key !== item.key))} className="grid h-8 w-8 place-items-center rounded-full text-[#54656F] hover:bg-[#E4E6EB]"><X size={15} /></button></li>)}
        </ul>
      </div>}
      <p className="px-4 pb-1 pt-3 text-[12px] font-semibold uppercase tracking-wide text-[#667781]">Echat contacts</p>
      {loading && !people.length && <p className="flex items-center gap-2 px-4 py-3 text-[14px] text-[#667781]"><Loader2 size={16} className="animate-spin" />Loading contacts…</p>}
      {!loading && !list.length && <p className="px-4 py-3 text-[14px] text-[#667781]">{q ? 'No Echat contacts match.' : 'No Echat contacts yet.'}</p>}
      <ul aria-label="Echat contacts">
        {list.map(person => {
          const on = chosen.includes(person.id);
          return <li key={person.id}><button type="button" data-testid="contact-option" data-user-id={person.id} aria-pressed={on} onClick={() => toggle(person.id)} className="flex min-h-14 w-full items-center gap-3 px-4 py-1.5 text-left hover:bg-[#F0F2F5]">
            <UserAvatar src={person.avatar} name={person.name} size={40} />
            <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-[#1A1A1A]">{person.name}</span>
            <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full border-2 ${on ? 'border-[#0B5C3F] bg-[#0B5C3F] text-white' : 'border-[#8696A0]'}`}>{on && <Check size={14} strokeWidth={3} />}</span>
          </button></li>;
        })}
      </ul>
      {total >= MAX_CONTACTS && <p className="px-4 py-2 text-[12.5px] text-[#667781]">You can send up to {MAX_CONTACTS} contacts at once.</p>}
      <p className="px-4 py-3 text-[12px] leading-[17px] text-[#667781]">Echat contacts are shared with their name and photo (as their privacy allows). Echat never shares anyone's Echat phone number.</p>
    </div>
    <div className="shrink-0 border-t border-slate-200 px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3">
      {error && <p role="alert" className="mx-auto mb-2 max-w-lg text-[13px] text-[#C62828]">{error}</p>}
      <button type="button" data-testid="contact-send" disabled={sending || !total} onClick={() => void send()} className="mx-auto flex min-h-11 w-full max-w-lg items-center justify-center gap-2 rounded-full bg-[#0B5C3F] text-[15px] font-semibold text-white disabled:opacity-50">{sending ? <Loader2 size={17} className="animate-spin" /> : <Send size={17} />}{total > 1 ? `Send ${total} contacts` : 'Send'}</button>
    </div>
  </div>;
};
