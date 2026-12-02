import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../../services/api';
import { AiAvatar } from '../askechat/AskEchatChat';
import { friendlyError } from '../../services/friendlyError';

type Stats = {
  enabled: boolean; testMode: boolean; keyConfigured: boolean; model: string;
  questionsToday: number; costToday: number; cachedToday: number; helpful: number; notHelpful: number;
  topQuestions: Array<{ question: string; count: number }>;
  adminQuestions: Array<{ id: string; userName: string; question: string; answer: string; createdAt: number }>;
};

const Switch: React.FC<{ on: boolean; label: string; hint: string; busy: boolean; onChange: (value: boolean) => void }> = ({ on, label, hint, busy, onChange }) => (
  <div className="flex items-center justify-between gap-4 py-3">
    <div><p className="text-sm font-semibold text-[#1A1A1A]">{label}</p><p className="text-xs text-[#65676B]">{hint}</p></div>
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={busy} onClick={() => onChange(!on)} className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-60 ${on ? 'bg-[#0B5C3F]' : 'bg-[#BCC0C4]'}`}>
      <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white transition-all ${on ? 'left-[22px]' : 'left-0.5'}`} />
    </button>
  </div>
);

/** Admin: Ask eChat AI usage today, cost, top questions, ON/OFF and Test Mode. */
export const EchatAISettings: React.FC = () => {
  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    setLoading(true); setError('');
    try { setStats(await api.askEchat<Stats>('admin-stats', {}, 'GET')); }
    catch (reason) { setError(friendlyError(reason, 'Could not load Ask eChat stats.')); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const change = async (update: { enabled?: boolean; testMode?: boolean }) => {
    setBusy(true); setError('');
    try { const result = await api.askEchat<{ enabled: boolean; testMode: boolean }>('admin-settings', update); setStats(current => current ? { ...current, ...result } : current); }
    catch (reason) { setError(friendlyError(reason, 'Could not save.')); }
    finally { setBusy(false); }
  };

  return <section className="ec-human max-w-3xl space-y-3">
    <header className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#DADDE1] bg-white p-4">
      <div className="flex items-center gap-3"><AiAvatar size={44} /><div><h2 className="text-lg font-bold text-[#1A1A1A]">Ask eChat AI</h2><p className="text-sm text-[#65676B]">Claude Haiku · answers from the eChat Help Guide only</p></div></div>
      <button type="button" onClick={() => void refresh()} disabled={loading} className="flex h-10 items-center gap-2 rounded-lg bg-[#E4E6EB] px-4 text-sm font-semibold disabled:opacity-60"><RefreshCw size={15} className={loading ? 'animate-spin' : ''} />Refresh</button>
    </header>
    {error && <p role="alert" className="rounded-lg bg-[#FFF4E5] p-3 text-sm text-[#1A1A1A]">{error}</p>}
    {stats && !stats.keyConfigured && <p role="status" className="rounded-lg bg-[#FFF4E5] p-3 text-sm text-[#1A1A1A]">The Claude key is not set on the server yet (Vercel → Settings → Environment Variables). Until then only Test Mode answers work.</p>}

    <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {([['Questions today', String(stats?.questionsToday ?? '—')], ['Cost today', stats ? `$${stats.costToday.toFixed(4)}` : '—'], ['From cache', String(stats?.cachedToday ?? '—')], ['Helpful / Not', stats ? `${stats.helpful} / ${stats.notHelpful}` : '—']] as const).map(([label, value]) =>
        <div key={label} className="rounded-lg border border-[#DADDE1] bg-white p-3"><p className="text-xs text-[#65676B]">{label}</p><p className="mt-0.5 text-xl font-bold text-[#1A1A1A]">{value}</p></div>)}
    </section>

    <section className="divide-y divide-[#E4E6EB] rounded-lg border border-[#DADDE1] bg-white px-4">
      <Switch on={Boolean(stats?.enabled)} busy={busy || !stats} label="Ask eChat ON" hint="Off: people see “Ask eChat is resting now”. Admins can still test." onChange={value => void change({ enabled: value })} />
      <Switch on={Boolean(stats?.testMode)} busy={busy || !stats} label="Test Mode" hint="Mock answers, Claude is not called, $0 cost. Turn off for real answers." onChange={value => void change({ testMode: value })} />
    </section>

    <section className="rounded-lg border border-[#DADDE1] bg-white p-4">
      <h3 className="text-sm font-semibold text-[#1A1A1A]">Top questions today</h3>
      {!stats?.topQuestions.length ? <p className="mt-2 text-sm text-[#65676B]">No questions yet today.</p> : <ol className="mt-2 space-y-1.5">{stats.topQuestions.map(item => <li key={item.question} className="flex justify-between gap-3 text-sm"><span className="min-w-0 truncate">{item.question}</span><span className="shrink-0 font-semibold">{item.count}</span></li>)}</ol>}
    </section>

    <section className="rounded-lg border border-[#DADDE1] bg-white p-4">
      <h3 className="text-sm font-semibold text-[#1A1A1A]">Questions sent to Admin</h3>
      <p className="text-xs text-[#65676B]">People tapped “Ask Admin” under these answers.</p>
      {!stats?.adminQuestions.length ? <p className="mt-2 text-sm text-[#65676B]">None yet.</p> : <ul className="mt-2 space-y-2">{stats.adminQuestions.map(item => <li key={item.id} className="rounded-lg bg-[#F0F2F5] p-3 text-sm">
        <p className="text-xs text-[#65676B]">{item.userName} · {new Date(item.createdAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>
        <p className="mt-0.5 font-semibold">{item.question}</p>
        <p className="mt-1 whitespace-pre-wrap text-[#65676B]">{item.answer}</p>
      </li>)}</ul>}
    </section>
  </section>;
};
