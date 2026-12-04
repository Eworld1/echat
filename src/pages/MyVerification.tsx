import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BadgeCheck, CheckCircle2, Clock, Loader2, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { useFirebaseUid } from './Wallet';
import { listenWallet } from '../services/wallet';
import { IHavePaid, MonimeButton, NotEnough, formatLeones, primaryButton } from '../components/payments/PaymentPieces';
import { MONIME_BADGE_LINK, MONIME_WALLET_LINK } from '../config/payments';
import { api, type VerificationStatus } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { VerifiedBadge } from '../components/VerifiedBadge';
import { friendlyError } from '../services/friendlyError';

const dateLabel = (ms?: number | null) => (ms ? new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '—');
const daysLeft = (ms?: number | null) => (ms ? Math.max(0, Math.ceil((ms - Date.now()) / 86_400_000)) : 0);

/** Pay for the badge: eChat Wallet (instant, inside the app) or Monime in the browser + "I Have Paid". */
const BadgePay: React.FC<{ price: number; onPaid: (next: VerificationStatus) => void; onCancel: () => void }> = ({ price, onPaid, onCancel }) => {
  const uid = useFirebaseUid();
  const [balance, setBalance] = useState<number | null>(null);
  const [mode, setMode] = useState<'choose' | 'direct' | 'wallet'>('choose');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => uid ? listenWallet(uid, wallet => setBalance(wallet.balance), () => setBalance(0)) : undefined, [uid]);
  const payNow = async () => {
    setBusy(true); setError('');
    try { onPaid(await api.payBadgeWithWallet()); }
    catch (err) { setError(friendlyError(err, 'Could not pay for the badge. Please try again.')); }
    finally { setBusy(false); }
  };
  const enough = balance !== null && balance >= price;
  return (
    <section className="space-y-3 rounded-lg border border-[#DADDE1] bg-white p-5 text-[#1A1A1A] dark:border-white/10 dark:bg-white/5 dark:text-white" aria-label="Pay for Verification Badge">
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-lg font-bold">Verification Badge · {formatLeones(price)}</h2>
        <button type="button" onClick={onCancel} aria-label="Close" className="text-slate-400 hover:text-slate-700"><X size={20} /></button>
      </div>
      <p className="text-sm text-[#65676B] dark:text-slate-300">eChat Wallet: <b className="text-[#1A1A1A] dark:text-white">{balance === null ? '…' : formatLeones(balance)}</b></p>
      {balance === null ? <p className="py-3 text-center text-sm text-slate-500"><Loader2 size={18} className="mx-auto animate-spin" /></p>
        : enough ? <>
          <p className="rounded-md bg-[#E7F1EC] px-3 py-3 text-[15px] font-semibold text-[#0B5C3F]">Pay with Wallet Balance - {formatLeones(price)}?</p>
          <button type="button" onClick={() => void payNow()} disabled={busy} className={primaryButton}>{busy && <Loader2 size={16} className="animate-spin" />}Pay Now</button>
          <p className="text-center text-xs text-[#65676B]">Your blue tick turns on at once, for 30 days.</p>
        </> : mode === 'choose' ? <>
          <NotEnough balance={balance} />
          <MonimeButton primary label="Add Money to Wallet" link={MONIME_WALLET_LINK} pending={{ purpose: 'wallet', label: 'Add money to Wallet' }} onOpened={() => setMode('wallet')} />
          <MonimeButton label={`Pay Direct with Monime - ${formatLeones(price)}`} link={MONIME_BADGE_LINK} pending={{ purpose: 'badge', amount: price, label: 'Verification badge' }} onOpened={() => setMode('direct')} />
          <p className="text-center text-xs text-[#65676B]">Monime opens in your browser. <button type="button" onClick={() => setMode('direct')} className="font-semibold text-[#0B5C3F]">I already paid</button></p>
        </> : mode === 'direct' ? <IHavePaid purpose="badge" amount={price} label="Verification badge" onDone={onCancel} />
          : <>
            <p className="text-sm text-[#65676B]">After an admin confirms your Monime payment, the money shows in your Wallet. Then come back and tap Pay Now.</p>
            <IHavePaid purpose="wallet" label="Add money to Wallet" onDone={onCancel} />
          </>}
      {error && <p role="alert" className="text-sm font-semibold text-red-600">{error}</p>}
    </section>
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
    catch (err) { setError(friendlyError(err, 'Could not load your verification.')); }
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
        {sent && status === 'active' && <p role="status" className="mt-4 flex items-center gap-2 rounded-md bg-[#E7F1EC] p-3 text-sm font-semibold text-[#0B5C3F]"><CheckCircle2 size={18} />Payment successful. Your Verification Badge is ON.</p>}
        {status === 'pending' && <p className="mt-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">{sent ? 'Request sent! ' : ''}Your payment (Txn <strong className="font-mono">{info.pending?.transactionId}</strong>, sent {dateLabel(info.pending?.createdAt)}) is waiting for an admin. You will get a notification.</p>}
        {status === 'rejected' && <p className="mt-4 rounded-md bg-rose-50 p-3 text-sm text-rose-900 dark:bg-rose-500/10 dark:text-rose-200">Payment not confirmed, please try again. Check the Transaction ID and screenshot.</p>}
        {canPay && !showForm && <button type="button" onClick={() => setShowForm(true)} className="mt-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-md bg-[#0B5C3F] px-4 py-2 text-center text-[15px] font-semibold leading-tight text-white hover:bg-[#094A33]">
          {status === 'active' || status === 'expired' ? <><RefreshCw size={18} /> Renew Verification Badge - Le {info.price}</> : <><BadgeCheck size={18} className="shrink-0" /> Get Verification Badge - Le {info.price}</>}
        </button>}
        {status === 'active' && !info.permanent && <p className="mt-2 text-center text-xs text-slate-500">Renewing adds {info.days} days after your current end date.</p>}
      </section>
      {canPay && showForm && <BadgePay price={info.price} onCancel={() => { setShowForm(false); void load(); }} onPaid={next => { setInfo(next); setShowForm(false); setSent(true); void refreshUser(); }} />}
    </div>
  );
};
