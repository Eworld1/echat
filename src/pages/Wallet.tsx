import React, { useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { ArrowDownToLine, Briefcase, Clock, History, Loader2, Plus, Send, ShieldCheck, Ticket, Wallet as WalletIcon } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { auth } from '../services/firebase';
import {
  formatLe,
  formatLeBalance,
  formatTxDate,
  listenMyWalletTransactions,
  listenWallet,
  walletErrorMessage,
  type Wallet as WalletData,
  type WalletTransaction,
  type WalletTxStatus
} from '../services/wallet';
import { AddMoneySheet, PaySheet, primaryButton } from '../components/payments/PaymentPieces';
import { api } from '../services/api';
import { friendlyError } from '../services/friendlyError';

export const txStatusClass: Record<WalletTxStatus, string> = {
  Pending: 'bg-amber-100 text-amber-800',
  Approved: 'bg-emerald-100 text-emerald-700',
  Rejected: 'bg-rose-100 text-rose-700'
};

/** In-app navigation between /wallet and /admin/wallet (App.tsx listens for "echat:navigate"). */
export function navigateWallet(path: '/wallet' | '/admin/wallet'): void {
  if (window.location.pathname === path) return;
  window.history.pushState({ echatApp: true, tab: path === '/wallet' ? 'wallet' : 'adminWallet' }, '', path);
  window.dispatchEvent(new Event('echat:navigate'));
  window.scrollTo({ top: 0 });
}

/** Firebase Auth uid (the id the security rules check), updated when sign-in resolves. */
export function useFirebaseUid(): string {
  const [uid, setUid] = useState(auth.currentUser?.uid || '');
  useEffect(() => onAuthStateChanged(auth, current => setUid(current?.uid || '')), []);
  return uid;
}

const TxRows: React.FC<{ items: WalletTransaction[] }> = ({ items }) => (
  <div className="overflow-hidden rounded-md border border-slate-100">
    <div className="grid grid-cols-[1.3fr_0.8fr_1fr_0.9fr] gap-2 bg-slate-50 px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">
      <span>Date</span><span>Type</span><span className="text-right">Amount</span><span className="text-right">Status</span>
    </div>
    <ul className="divide-y divide-slate-100">
      {items.map(tx => (
        <li key={tx.id} className="grid grid-cols-[1.3fr_0.8fr_1fr_0.9fr] items-center gap-2 px-3 py-2.5 text-xs text-slate-800 sm:text-sm">
          <span className="text-slate-600">{formatTxDate(tx.createdAt)}</span>
          <span className="break-words font-semibold">{tx.type}</span>
          <span className={`text-right font-bold ${tx.direction === 'out' ? 'text-[#1A1A1A]' : 'text-[#0B5C3F]'}`}>{tx.direction === 'out' ? '−' : '+'}{formatLe(tx.amount)}</span>
          <span className="text-right">
            <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-bold ${txStatusClass[tx.status]}`}>{tx.status}</span>
          </span>
          {tx.status === 'Rejected' && tx.reason && <span className="col-span-4 text-[11px] text-rose-700">Reason: {tx.reason}</span>}
        </li>
      ))}
    </ul>
  </div>
);

/** "Withdraw to My Orange Money": amount + confirm the number → request in the Admin list (sent by hand). */
const WithdrawSheet: React.FC<{ balance: number | null; defaultNumber: string; onClose: () => void }> = ({ balance, defaultNumber, onClose }) => {
  const [amount, setAmount] = useState('');
  const [number, setNumber] = useState(defaultNumber);
  // Saved Payment Settings number (from the server, in case this screen's copy of the profile is older).
  useEffect(() => {
    if (defaultNumber) return;
    let alive = true;
    void api.getMe().then(me => { const saved = me?.paymentInfo?.orangeMoney; if (alive && saved) setNumber(current => current || saved); }).catch(() => {});
    return () => { alive = false; };
  }, [defaultNumber]);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const value = Math.round(Number(amount.replace(/[^\d]/g, '')));
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!value) { setError('Enter how much to withdraw.'); return; }
    if (balance !== null && value > balance) { setError(`Not enough in Wallet. Your balance: ${formatLe(balance)}`); return; }
    if (!/^\+?\d{8,15}$/.test(number.replace(/[\s-]/g, ''))) { setError('Enter your Orange Money number, for example 076123456.'); return; }
    if (!confirmed) { setError('Please confirm your Orange Money number.'); return; }
    setBusy(true); setError('');
    try { await api.requestWithdraw(value, number); setDone(true); }
    catch (err) { setError(friendlyError(err, 'Could not create the withdraw request. Please try again.')); }
    finally { setBusy(false); }
  };
  return (
    <PaySheet title="Withdraw to My Orange Money" onClose={onClose} busy={busy}>
      {done ? <div role="status" className="rounded-md bg-[#E7F1EC] p-4 text-center">
        <p className="font-bold text-[#0B5C3F]">Withdraw request sent</p>
        <p className="mt-1 text-sm">{formatLe(value)} will be sent to Orange Money {number}. An eChat admin sends it by hand; you will get a notification.</p>
        <button type="button" onClick={onClose} className={`${primaryButton} mt-3`}>Done</button>
      </div> : <form onSubmit={submit} className="space-y-3">
        <p className="text-sm text-[#65676B]">Wallet balance: <b className="text-[#1A1A1A]">{balance === null ? '…' : formatLe(balance)}</b></p>
        <label className="block text-sm font-semibold">Amount (Le)
          <input value={amount} onChange={event => setAmount(event.target.value.replace(/[^\d,]/g, ''))} inputMode="numeric" placeholder="e.g. 500" aria-label="Amount to withdraw" className="mt-1 h-11 w-full rounded-md border border-[#CED0D4] px-3 text-[15px] outline-none focus:border-[#0B5C3F]" />
        </label>
        <label className="block text-sm font-semibold">My Orange Money number
          <input value={number} onChange={event => { setNumber(event.target.value.replace(/[^\d+\s-]/g, '')); setConfirmed(false); }} inputMode="tel" placeholder="076123456" aria-label="Orange Money number" className="mt-1 h-11 w-full rounded-md border border-[#CED0D4] px-3 text-[15px] outline-none focus:border-[#0B5C3F]" />
        </label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} className="mt-0.5 h-4 w-4 accent-[#0B5C3F]" />Yes, {number || 'this'} is my Orange Money number.</label>
        {error && <p role="alert" className="text-sm font-semibold text-[#C62828]">{error}</p>}
        <button type="submit" disabled={busy} className={primaryButton}>{busy && <Loader2 size={16} className="animate-spin" />}Withdraw {value ? formatLe(value) : ''}</button>
        <p className="text-center text-xs text-[#65676B]">The money leaves your Wallet now and is sent to your Orange Money by an eChat admin.</p>
      </form>}
    </PaySheet>
  );
};
export const Wallet: React.FC = () => {
  const { user } = useAuth();
  const uid = useFirebaseUid();
  const [wallet, setWallet] = useState<WalletData | null>(null);
  const [transactions, setTransactions] = useState<WalletTransaction[] | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'overview' | 'history'>('overview');
  const [addOpen, setAddOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const roleAdmin = Boolean(user && ['admin', 'super_admin', 'developer'].includes(user.role));

  useEffect(() => {
    if (!uid) return;
    setWallet(null);
    const onError = (err: Error) => setError(walletErrorMessage(err));
    const stopWallet = listenWallet(uid, next => { setWallet(next); setError(''); }, onError);
    const stopTx = listenMyWalletTransactions(uid, setTransactions, err => { onError(err); setTransactions([]); });
    return () => { stopWallet(); stopTx(); };
  }, [uid]);

  if (!user) return <div className="mx-auto max-w-xl rounded-lg border border-[#DADDE1] bg-white p-8 text-center text-sm text-slate-600">Sign in to see your wallet.</div>;

  const pending = wallet?.pendingBalance || 0;
  const recent = (transactions || []).slice(0, 5);
  const comingSoon = [
    { label: 'Send to Friend', icon: <Send size={20} /> },
    { label: 'Pay for Job Boost', icon: <Briefcase size={20} /> },
    { label: 'Buy Event Ticket', icon: <Ticket size={20} /> }
  ];

  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-16">
      {/* Balance card */}
      <section className="rounded-lg bg-[#0B5C3F] p-5 text-white">
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm font-semibold text-white/90"><WalletIcon size={18} />Wallet Balance</p>
          {roleAdmin && (
            <button type="button" onClick={() => navigateWallet('/admin/wallet')} className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-white/15 px-2.5 text-xs font-bold hover:bg-white/25">
              <ShieldCheck size={14} />Admin
            </button>
          )}
        </div>
        <p className="mt-2 break-words text-4xl font-bold tracking-tight sm:text-5xl" aria-live="polite">
          {wallet ? formatLeBalance(wallet.balance) : <span className="opacity-60">Le …</span>}
        </p>
        {pending > 0 && (
          <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-sm font-semibold"><Clock size={14} />Pending: {formatLe(pending)}</p>
        )}
        <div className="mt-5 grid grid-cols-2 gap-2">
          <button type="button" onClick={() => setAddOpen(true)} className="col-span-2 flex min-h-12 items-center justify-center gap-2 rounded-md bg-white text-sm font-bold text-[#0B5C3F]">
            <Plus size={18} />Add Money to Wallet
          </button>
          <button type="button" onClick={() => setWithdrawOpen(true)} className="flex min-h-12 items-center justify-center gap-2 rounded-md bg-white/15 text-sm font-bold text-white">
            <ArrowDownToLine size={18} />Withdraw to My Orange Money
          </button>
          <button type="button" onClick={() => setTab(tab === 'history' ? 'overview' : 'history')} aria-pressed={tab === 'history'}
            className={`flex min-h-12 items-center justify-center gap-2 rounded-md text-sm font-bold ${tab === 'history' ? 'bg-white/30 text-white' : 'bg-white/15 text-white'}`}>
            <History size={18} />History
          </button>
        </div>
      </section>

      {error && <p role="alert" className="rounded-md bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}

      {tab === 'overview' ? (
        <>
          {/* Quick actions (display only in Step 1) */}
          <section className="rounded-lg border border-[#DADDE1] bg-white p-4">
            <h2 className="mb-3 text-base font-bold text-slate-900">Quick Actions</h2>
            <div className="grid grid-cols-3 gap-2">
              {comingSoon.map(item => (
                <button key={item.label} type="button" disabled aria-disabled="true"
                  className="flex min-h-24 cursor-not-allowed flex-col items-center justify-center gap-1.5 rounded-md bg-slate-100 p-2 text-center text-xs font-semibold text-slate-400">
                  <span className="grid h-9 w-9 place-items-center rounded-full bg-slate-200 text-slate-400">{item.icon}</span>
                  <span className="leading-tight">{item.label}</span>
                  <span className="rounded-full bg-slate-300 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-600">Coming Soon</span>
                </button>
              ))}
            </div>
          </section>

          <section className="rounded-lg border border-[#DADDE1] bg-white p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Recent Transactions</h2>
              {(transactions?.length || 0) > 5 && <button type="button" onClick={() => setTab('history')} className="text-sm font-bold text-[#0B5C3F]">See all</button>}
            </div>
            {transactions === null ? <p className="py-6 text-center text-sm text-slate-500">Loading…</p>
              : recent.length === 0 ? <p className="py-6 text-center text-sm text-slate-500">No transactions yet. Tap Add Money to Wallet.</p>
                : <TxRows items={recent} />}
          </section>
        </>
      ) : (
        <section className="rounded-lg border border-[#DADDE1] bg-white p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900">Transaction History</h2>
            <button type="button" onClick={() => setTab('overview')} className="text-sm font-bold text-[#0B5C3F]">Back</button>
          </div>
          {transactions === null ? <p className="py-6 text-center text-sm text-slate-500">Loading…</p>
            : transactions.length === 0 ? <p className="py-6 text-center text-sm text-slate-500">No transactions yet.</p>
              : <TxRows items={transactions} />}
        </section>
      )}

      {addOpen && <AddMoneySheet onClose={() => setAddOpen(false)} />}
      {withdrawOpen && <WithdrawSheet balance={wallet?.balance ?? null} defaultNumber={user.paymentInfo?.orangeMoney || ''} onClose={() => setWithdrawOpen(false)} />}
    </div>
  );
};
