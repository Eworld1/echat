import React, { useCallback, useEffect, useState } from 'react';
import { Check, RefreshCw, X } from 'lucide-react';
import { api, type VerificationRequestItem } from '../../services/api';
import { UserAvatar } from '../UserAvatar';
import { echatConfirm } from '../EchatDialog';
import { friendlyError } from '../../services/friendlyError';

const when = (ms?: number) => (ms ? new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

/** Admin → Verification Requests: Orange Money proof (screenshot + transaction ID) → Approve / Reject. */
export const VerificationRequestsAdmin: React.FC<{ onPendingCount?: (count: number) => void }> = ({ onPendingCount }) => {
  const [pending, setPending] = useState<VerificationRequestItem[]>([]);
  const [recent, setRecent] = useState<VerificationRequestItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [zoom, setZoom] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.getVerificationRequests();
      setPending(data.pending); setRecent(data.recent); setError('');
      onPendingCount?.(data.pending.length);
    } catch (err) { setError(friendlyError(err, 'Could not load requests.')); }
    finally { setLoading(false); }
  }, [onPendingCount]);
  useEffect(() => { void load(); }, [load]);

  const review = async (item: VerificationRequestItem, decision: 'approved' | 'rejected') => {
    if (busyId) return;
    if (decision === 'rejected' && !(await echatConfirm({ title: 'Reject payment?', message: `Reject ${item.name}'s payment? They will be told "Payment not confirmed, please try again".`, confirmLabel: 'Reject', danger: true }))) return;
    setBusyId(item.id); setError('');
    try {
      await api.reviewVerificationRequest(item.id, decision);
      setNotice(decision === 'approved' ? `${item.name} now has the blue tick for 30 days.` : `${item.name}'s request was rejected.`);
      window.setTimeout(() => setNotice(''), 4000);
      await load();
    } catch (err) { setError(friendlyError(err, 'Could not save.')); }
    finally { setBusyId(''); }
  };

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <div><h2 className="text-lg font-bold text-slate-900">Verification Requests</h2><p className="text-xs text-slate-500">Blue tick payments (Le 150 / 30 days). Check the Orange Money receipt, then approve.</p></div>
        <button type="button" onClick={() => void load()} className="flex items-center gap-1.5 rounded-md bg-slate-100 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-200"><RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh</button>
      </div>
      {error && <p role="alert" className="mt-3 rounded-md bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      {notice && <p role="status" className="mt-3 rounded-md bg-[#E7F1EC] p-3 text-sm font-semibold text-[#0B5C3F]">{notice}</p>}
      <div className="mt-4 space-y-3">
        {!loading && pending.length === 0 && <p className="rounded-md bg-slate-50 p-6 text-center text-sm text-slate-500">No requests waiting.</p>}
        {pending.map(item => (
          <article key={item.id} className="flex flex-col gap-3 rounded-lg border border-slate-200 p-3 sm:flex-row">
            <button type="button" onClick={() => setZoom(item.screenshotUrl)} className="shrink-0 overflow-hidden rounded-md bg-slate-100" title="Open screenshot">
              <img src={item.screenshotUrl} alt={`Receipt from ${item.name}`} className="h-40 w-full object-contain sm:h-32 sm:w-32" />
            </button>
            <div className="min-w-0 flex-1 space-y-1 text-sm">
              <div className="flex items-center gap-2"><UserAvatar src={item.avatar} name={item.name} size={32} /><p className="truncate font-bold text-slate-900">{item.name}</p></div>
              {item.email && <p className="truncate text-xs text-slate-500">{item.email}</p>}
              <p>Transaction ID: <strong className="select-all font-mono">{item.transactionId}</strong></p>
              <p className="text-slate-600">Amount: Le {item.amount} · {item.method === 'flutterwave' ? 'Flutterwave' : 'Orange Money'}</p>
              <p className="text-xs text-slate-500">Sent {when(item.createdAt)}</p>
            </div>
            <div className="flex shrink-0 gap-2 sm:flex-col">
              <button type="button" disabled={Boolean(busyId)} onClick={() => void review(item, 'approved')} className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-md bg-[#0B5C3F] px-4 text-sm font-bold text-white hover:bg-[#094A33] disabled:opacity-60"><Check size={16} /> Approve</button>
              <button type="button" disabled={Boolean(busyId)} onClick={() => void review(item, 'rejected')} className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-md bg-rose-600 px-4 text-sm font-bold text-white hover:bg-rose-700 disabled:opacity-60"><X size={16} /> Reject</button>
            </div>
          </article>
        ))}
      </div>
      {recent.length > 0 && <>
        <h3 className="mt-6 text-sm font-bold text-slate-700">Recent decisions</h3>
        <ul className="mt-2 divide-y divide-slate-100 text-sm">
          {recent.map(item => <li key={item.id} className="flex items-center gap-2 py-2">
            <UserAvatar src={item.avatar} name={item.name} size={28} />
            <span className="min-w-0 flex-1 truncate"><strong>{item.name}</strong> · <span className="font-mono text-xs">{item.transactionId}</span></span>
            <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${item.status === 'approved' ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-rose-100 text-rose-800'}`}>{item.status === 'approved' ? `Approved · until ${new Date(item.expiresAt || 0).toLocaleDateString('en-GB')}` : 'Rejected'}</span>
          </li>)}
        </ul>
      </>}
      {zoom && <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/80 p-4" onClick={() => setZoom('')}><img src={zoom} alt="Receipt screenshot" className="max-h-full max-w-full rounded-md object-contain" /></div>}
    </section>
  );
};
