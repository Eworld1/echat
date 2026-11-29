import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BadgeCheck, CheckCircle2, Clock, Copy, CreditCard, ImagePlus, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { api, type VerificationStatus } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { VerifiedBadge } from '../components/VerifiedBadge';

const dateLabel = (ms?: number | null) => (ms ? new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '—');
const daysLeft = (ms?: number | null) => (ms ? Math.max(0, Math.ceil((ms - Date.now()) / 86_400_000)) : 0);

/** "Get Verified" payment form: Orange Money → screenshot + transaction ID → admin review. */
const PaymentForm: React.FC<{ info: VerificationStatus; renewing: boolean; onSent: (next: VerificationStatus) => void; onCancel?: () => void }> = ({ info, renewing, onSent, onCancel }) => {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [txn, setTxn] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const pick = (event: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0];
    event.target.value = '';
    if (!chosen) return;
    if (!chosen.type.startsWith('image/')) { setError('Please choose a screenshot image.'); return; }
    if (chosen.size > 10 * 1024 * 1024) { setError('Screenshot must be 10 MB or less.'); return; }
    setError('');
    setFile(chosen);
    setPreview(URL.createObjectURL(chosen));
  };
  const copyNumber = () => { void navigator.clipboard?.writeText(info.payment.number).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 2000); }); };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!file) { setError('Please upload the Orange Money receipt screenshot.'); return; }
    if (!/^[A-Za-z0-9.\-_/]{4,40}$/.test(txn.trim())) { setError('Please enter the Transaction ID from the Orange Money message.'); return; }
    setBusy(true); setError('');
    try {
      const url = await api.uploadFile(file);
      onSent(await api.submitVerificationRequest(url, txn.trim()));
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not send. Please try again.');
    } finally { setBusy(false); }
  };
  const card = async () => {
    try { const { link } = await api.startFlutterwaveCheckout(); window.location.href = link; }
    catch (err) { setError(err instanceof Error ? err.message : 'Card payment is not available yet.'); }
  };

  return (
    <form onSubmit={submit} className="space-y-4 rounded-lg border border-[#DADDE1] bg-white p-5 dark:border-white/10 dark:bg-white/5">
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-lg font-bold text-slate-900 dark:text-white">{renewing ? 'Renew Blue Tick' : 'Buy Blue Tick'} · Le {info.price}/month</h2>
        {onCancel && <button type="button" onClick={onCancel} aria-label="Close" className="text-slate-400 hover:text-slate-700"><X size={20} /></button>}
      </div>
      <ol className="space-y-3 text-sm text-slate-700 dark:text-slate-200">
        <li className="rounded-md bg-orange-50 p-3 dark:bg-orange-500/10">
          <p className="font-bold text-orange-800 dark:text-orange-300">1. Send Le {info.price} to {info.payment.method}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="rounded-lg bg-white px-3 py-1.5 font-mono text-base font-bold text-slate-900 dark:bg-black/30 dark:text-white">{info.payment.number}</span>
            <button type="button" onClick={copyNumber} className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-bold text-orange-700 hover:bg-orange-100 dark:text-orange-300 dark:hover:bg-orange-500/20"><Copy size={14} />{copied ? 'Copied' : 'Copy'}</button>
          </div>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">Name: <strong>{info.payment.name}</strong></p>
        </li>
        <li><p className="font-bold">2. After payment, upload the screenshot + enter the Transaction ID</p></li>
      </ol>
      <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={pick} />
      <button type="button" onClick={() => fileRef.current?.click()} className="flex w-full items-center justify-center gap-3 overflow-hidden rounded-md border-2 border-dashed border-slate-300 p-3 text-sm font-semibold text-slate-600 hover:border-[#0B5C3F] hover:bg-[#F0F2F5] dark:border-white/20 dark:text-slate-300 dark:hover:bg-white/5">
        {preview ? <><img src={preview} alt="Receipt screenshot" className="h-24 w-auto rounded-lg object-contain" /><span>Change screenshot</span></> : <><ImagePlus size={20} /> Upload Orange Money receipt screenshot</>}
      </button>
      <label className="block text-sm font-semibold text-slate-700 dark:text-slate-200">Transaction ID
        <input value={txn} onChange={e => setTxn(e.target.value)} maxLength={40} placeholder="e.g. PP240315.1234.A12345" className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3 font-mono text-sm uppercase outline-none focus:border-[#0B5C3F] focus:ring-2 focus:ring-[#0B5C3F]/20 dark:border-white/20 dark:bg-black/20 dark:text-white" />
      </label>
      {error && <p role="alert" className="text-sm font-medium text-red-600">{error}</p>}
      <button type="submit" disabled={busy} className="h-12 w-full rounded-md bg-[#0B5C3F] text-[15px] font-bold text-white hover:bg-[#094A33] disabled:opacity-60">{busy ? 'Sending…' : 'Submit'}</button>
      {info.flutterwave
        ? <button type="button" onClick={card} className="flex h-11 w-full items-center justify-center gap-2 rounded-md border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-white/20 dark:text-slate-200"><CreditCard size={17} /> Pay automatically (Orange Money / Mastercard)</button>
        : <p className="text-center text-xs text-slate-400">Automatic payment (Orange Money / Mastercard) is coming soon.</p>}
    </form>
  );
};

/** My Verification: status (Active / Pending / Expired), expiry date, Renew. */
export const MyVerification: React.FC = () => {
  const { refreshUser } = useAuth();
  const [info, setInfo] = useState<VerificationStatus | null>(null);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [sent, setSent] = useState(false);

  const load = useCallback(async () => {
    try { setInfo(await api.getMyVerification()); setError(''); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not load your verification.'); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // Approved / rejected while this page is open: reload when the tick changes or a notification arrives.
  useEffect(() => {
    const reload = () => { void load(); };
    window.addEventListener('echat:profile-updated', reload);
    window.addEventListener('echat:unread', reload);
    return () => { window.removeEventListener('echat:profile-updated', reload); window.removeEventListener('echat:unread', reload); };
  }, [load]);
  // Tick just became active: refresh my own account once so the badge shows on my profile right away.
  const refreshRef = useRef(refreshUser);
  refreshRef.current = refreshUser;
  useEffect(() => { if (info?.status === 'active') void refreshRef.current(); }, [info?.status]);

  if (error && !info) return <div className="mx-auto max-w-xl rounded-lg bg-white p-6 text-center dark:bg-white/5"><p className="text-sm text-red-600">{error}</p><button type="button" onClick={() => void load()} className="mt-3 rounded-md bg-[#0B5C3F] px-4 py-2 text-sm font-bold text-white">Try again</button></div>;
  if (!info) return <div className="mx-auto max-w-xl rounded-lg bg-white p-10 text-center text-sm text-slate-500 dark:bg-white/5">Loading…</div>;

  const status = info.status;
  const badge = {
    active: { label: 'Active', cls: 'bg-[#E7F1EC] text-[#0B5C3F] dark:bg-emerald-500/15 dark:text-emerald-300', icon: <CheckCircle2 size={16} /> },
    pending: { label: 'Pending review', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300', icon: <Clock size={16} /> },
    expired: { label: 'Expired', cls: 'bg-rose-100 text-rose-800 dark:bg-rose-500/15 dark:text-rose-300', icon: <ShieldAlert size={16} /> },
    rejected: { label: 'Not confirmed', cls: 'bg-rose-100 text-rose-800 dark:bg-rose-500/15 dark:text-rose-300', icon: <ShieldAlert size={16} /> },
    none: { label: 'Not verified', cls: 'bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-300', icon: <BadgeCheck size={16} /> }
  }[status];
  const canPay = !info.permanent && status !== 'pending';

  return (
    <div className="mx-auto max-w-xl space-y-4 pb-10">
      <section className="rounded-lg bg-white p-5 dark:bg-white/5">
        <div className="flex items-center gap-2"><h1 className="text-xl font-bold text-slate-900 dark:text-white">My Verification</h1><VerifiedBadge size={20} /></div>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">The blue tick shows on your profile, posts, comments and in search.</p>
        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
          <div className="rounded-md bg-slate-50 p-3 dark:bg-black/20"><dt className="text-xs text-slate-500">Status</dt><dd className={`mt-1 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold ${badge.cls}`}>{badge.icon}{badge.label}</dd></div>
          <div className="rounded-md bg-slate-50 p-3 dark:bg-black/20"><dt className="text-xs text-slate-500">{status === 'expired' ? 'Expired on' : 'Expires'}</dt><dd className="mt-1 font-bold text-slate-900 dark:text-white">{info.permanent ? 'Never (given by eChat)' : status === 'active' ? `${dateLabel(info.verifiedUntil)} · ${daysLeft(info.verifiedUntil)} days left` : dateLabel(info.verifiedUntil)}</dd></div>
        </dl>
        {status === 'pending' && <p className="mt-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">{sent ? 'Request sent! ' : ''}Your payment (Txn <strong className="font-mono">{info.pending?.transactionId}</strong>, sent {dateLabel(info.pending?.createdAt)}) is waiting for an admin. You will get a notification.</p>}
        {status === 'rejected' && <p className="mt-4 rounded-md bg-rose-50 p-3 text-sm text-rose-900 dark:bg-rose-500/10 dark:text-rose-200">Payment not confirmed, please try again. Check the Transaction ID and screenshot.</p>}
        {canPay && !showForm && <button type="button" onClick={() => setShowForm(true)} className="mt-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-md bg-[#0B5C3F] px-4 py-2 text-center text-[15px] font-semibold leading-tight text-white hover:bg-[#094A33]">
          {status === 'active' || status === 'expired' ? <><RefreshCw size={18} /> Renew · Le {info.price}/month</> : <><BadgeCheck size={18} className="shrink-0" /> Get Verified · Buy Blue Tick · Le {info.price}/month</>}
        </button>}
        {status === 'active' && !info.permanent && <p className="mt-2 text-center text-xs text-slate-500">Renewing adds {info.days} days after your current end date.</p>}
      </section>
      {canPay && showForm && <PaymentForm info={info} renewing={status === 'active' || status === 'expired'} onCancel={() => setShowForm(false)} onSent={next => { setInfo(next); setShowForm(false); setSent(true); }} />}
    </div>
  );
};
