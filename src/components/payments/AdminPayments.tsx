import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDownToLine, Check, Loader2, ReceiptText, X } from 'lucide-react';
import { api, type PaymentClaim, type WithdrawRequest } from '../../services/api';
import { friendlyError } from '../../services/friendlyError';
import { formatLeones } from './PaymentPieces';

const when = (ms?: number) => (ms ? new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const purposeLabel: Record<PaymentClaim['purpose'], string> = { badge: 'Verification badge', wallet: 'Add money to Wallet', gift: 'Gift' };
const statusPill: Record<string, string> = {
  approved: 'bg-[#E7F1EC] text-[#0B5C3F]', paid: 'bg-[#E7F1EC] text-[#0B5C3F]', rejected: 'bg-rose-100 text-rose-700', pending: 'bg-amber-100 text-amber-800'
};

/** One pending row with two answers and an optional reason (for Reject). */
const Row: React.FC<{ title: React.ReactNode; lines: React.ReactNode; yes: string; onAnswer: (yes: boolean, reason: string) => Promise<void> }> = ({ title, lines, yes, onAnswer }) => {
  const [busy, setBusy] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const run = async (ok: boolean) => {
    setBusy(ok ? 'yes' : 'no'); setError('');
    try { await onAnswer(ok, reason); } catch (err) { setError(friendlyError(err, 'Could not save. Please try again.')); setBusy(''); }
  };
  return (
    <li className="rounded-lg border border-[#DADDE1] bg-white p-4">
      {title}
      <div className="mt-1 space-y-0.5 text-xs text-slate-600">{lines}</div>
      {rejecting && <input value={reason} onChange={event => setReason(event.target.value.slice(0, 300))} placeholder="Reason (optional)" aria-label="Reason" className="mt-2 h-10 w-full rounded-md border border-[#CED0D4] px-3 text-sm" />}
      {error && <p role="alert" className="mt-2 text-xs font-semibold text-rose-700">{error}</p>}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button type="button" disabled={Boolean(busy)} onClick={() => void run(true)} className="flex min-h-10 items-center justify-center gap-1.5 rounded-md bg-[#0B5C3F] text-sm font-bold text-white disabled:opacity-60">{busy === 'yes' ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}{yes}</button>
        <button type="button" disabled={Boolean(busy)} onClick={() => rejecting ? void run(false) : setRejecting(true)} className="flex min-h-10 items-center justify-center gap-1.5 rounded-md bg-[#E4E6EB] text-sm font-bold text-[#1A1A1A] disabled:opacity-60">{busy === 'no' ? <Loader2 size={15} className="animate-spin" /> : <X size={15} />}{rejecting ? 'Confirm reject' : 'Reject'}</button>
      </div>
    </li>
  );
};

/** Admin → Wallet: Monime "I Have Paid" payments and Withdraw to Orange Money requests (checked by hand). */
export const AdminPayments: React.FC = () => {
  const [claims, setClaims] = useState<{ pending: PaymentClaim[]; recent: PaymentClaim[] } | null>(null);
  const [withdrawals, setWithdrawals] = useState<{ pending: WithdrawRequest[]; recent: WithdrawRequest[] } | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const [c, w] = await Promise.all([api.adminPaymentClaims(), api.adminWithdrawals()]);
      setClaims(c); setWithdrawals(w); setError('');
    } catch (err) { setError(friendlyError(err, 'Could not load payments.')); }
  }, []);
  useEffect(() => { void load(); const timer = window.setInterval(() => void load(), 15000); return () => window.clearInterval(timer); }, [load]);

  return (
    <div className="space-y-4">
      {error && <p role="alert" className="rounded-md bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      <section className="space-y-3" aria-label="Monime payments">
        <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900"><ReceiptText size={20} className="text-[#0B5C3F]" />Monime payments (I Have Paid) {claims && <span className="text-sm font-normal text-slate-500">· {claims.pending.length} waiting</span>}</h2>
        <p className="-mt-2 text-xs text-slate-500">Check each Transaction ID in your Monime account, then approve. Approving adds Wallet money, sends the gift, or turns the badge on.</p>
        {!claims ? <p className="rounded-lg bg-white p-6 text-center text-sm text-slate-500">Loading…</p>
          : claims.pending.length === 0 ? <p className="rounded-lg border border-[#DADDE1] bg-white p-6 text-center text-sm text-slate-500">No Monime payments waiting.</p>
            : <ul className="space-y-3">{claims.pending.map(claim => (
              <Row key={claim.id} yes="Approve"
                title={<><p className="text-sm font-bold text-slate-900">{claim.username} · {purposeLabel[claim.purpose]}{claim.recipientName ? ` for ${claim.recipientName}` : ''}</p><p className="text-xl font-bold text-[#0B5C3F]">{formatLeones(claim.amount)}</p></>}
                lines={<><p>Monime Transaction ID: <b className="font-mono text-slate-900">{claim.transactionId}</b></p><p>{claim.label} · {when(claim.createdAt)}</p></>}
                onAnswer={async (ok, reason) => { await api.reviewPaymentClaim(claim.id, ok ? 'approved' : 'rejected', reason); await load(); }} />
            ))}</ul>}
      </section>

      <section className="space-y-3" aria-label="Withdraw requests">
        <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900"><ArrowDownToLine size={20} className="text-[#0B5C3F]" />Withdraw requests {withdrawals && <span className="text-sm font-normal text-slate-500">· {withdrawals.pending.length} waiting</span>}</h2>
        <p className="-mt-2 text-xs text-slate-500">The money already left the person's Wallet. Send it to their Orange Money, then tap Sent. Reject gives it back.</p>
        {!withdrawals ? <p className="rounded-lg bg-white p-6 text-center text-sm text-slate-500">Loading…</p>
          : withdrawals.pending.length === 0 ? <p className="rounded-lg border border-[#DADDE1] bg-white p-6 text-center text-sm text-slate-500">No withdraw requests waiting.</p>
            : <ul className="space-y-3">{withdrawals.pending.map(item => (
              <Row key={item.id} yes="Sent to Orange Money"
                title={<><p className="text-sm font-bold text-slate-900">{item.username}</p><p className="text-xl font-bold text-[#0B5C3F]">{formatLeones(item.amount)}</p></>}
                lines={<><p>Orange Money: <b className="font-mono text-slate-900">{item.orangeNumber}</b></p><p>Asked {when(item.createdAt)}</p></>}
                onAnswer={async (ok, reason) => { await api.reviewWithdrawal(item.id, ok ? 'paid' : 'rejected', reason); await load(); }} />
            ))}</ul>}
      </section>

      {(claims?.recent.length || withdrawals?.recent.length) ? <section className="rounded-lg border border-[#DADDE1] bg-white p-4">
        <h2 className="mb-2 text-base font-bold text-slate-900">Recently checked</h2>
        <ul className="divide-y divide-slate-100 text-sm">
          {[...(claims?.recent || []).map(item => ({ id: item.id, at: item.reviewedAt || item.createdAt, text: `${item.username} · ${purposeLabel[item.purpose]} · ${formatLeones(item.amount)}`, sub: `Monime ${item.transactionId}`, status: item.status })),
            ...(withdrawals?.recent || []).map(item => ({ id: item.id, at: item.reviewedAt || item.createdAt, text: `${item.username} · Withdraw · ${formatLeones(item.amount)}`, sub: `Orange Money ${item.orangeNumber}`, status: item.status }))]
            .sort((a, b) => b.at - a.at).slice(0, 30).map(item => (
              <li key={item.id} className="flex items-center gap-3 py-2">
                <span className="min-w-0 flex-1"><span className="block truncate font-semibold text-slate-900">{item.text}</span><span className="block truncate text-xs text-slate-500">{when(item.at)} · <span className="font-mono">{item.sub}</span></span></span>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold capitalize ${statusPill[item.status] || statusPill.pending}`}>{item.status}</span>
              </li>
            ))}
        </ul>
      </section> : null}
    </div>
  );
};
