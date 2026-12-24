import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowLeft, Ban, CheckCircle2, ChevronDown, Eye, Loader2, RotateCcw, ShieldAlert, Trash2, XCircle } from 'lucide-react';
import { CHANNEL_EVENT, REPORT_REASONS, channelReportsApi, type ChannelReport, type ModerationAction, type ReportFilter } from '../../services/channels';
import { echatConfirm } from '../../components/EchatDialog';
import { UserAvatar } from '../../components/UserAvatar';
import { useBackButton } from '../../hooks/useBackButton';
import { friendlyError } from '../../services/friendlyError';
import { ChannelAvatar, ChannelScreen } from './Channels';

/**
 * Echat Chat > Settings > Channel reports (Echat team only; the server refuses everyone else).
 * Every report about a channel or an update, newest first, with the decisions the team can take:
 * View channel, Dismiss, Delete update, Warn owner, Suspend channel, Remove channel.
 * Each decision is saved in the moderation history and the reporter is told "reviewed" once.
 */
const GREEN = '#0B5C3F';
const REASON = Object.fromEntries(REPORT_REASONS.map(item => [item.id, item.label]));
const OUTCOME: Record<string, string> = {
  dismiss: 'Dismissed (no violation)', delete_post: 'Update deleted', warn: 'Owner warned',
  suspend: 'Channel suspended', remove: 'Channel removed', closed: 'Closed'
};
const HISTORY: Record<string, string> = {
  dismiss: 'dismissed the report', delete_post: 'deleted the update', warn: 'warned the owner', suspend: 'suspended the channel',
  remove: 'removed the channel', restore: 'restored the channel', hide_post: 'hid the update', restore_post: 'restored the update', close: 'closed the report'
};
const when = (time: number) => new Date(time).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

const FILTERS: { id: ReportFilter; label: string }[] = [{ id: 'all', label: 'All reports' }, { id: 'new', label: 'New' }, { id: 'handled', label: 'Handled' }];

export const ChannelReportsPage: React.FC<{ onClose: () => void; onCount?: (count: number) => void }> = ({ onClose, onCount }) => {
  useBackButton(true, onClose, 'channel-reports');
  const [filter, setFilter] = useState<ReportFilter>('new');
  const [reports, setReports] = useState<ChannelReport[] | null>(null);
  const [counts, setCounts] = useState({ new: 0, handled: 0 });
  const [error, setError] = useState('');
  const [viewing, setViewing] = useState<string | null>(null);

  const load = useCallback(async (which: ReportFilter) => {
    setError('');
    try {
      const data = await channelReportsApi.list(which);
      setReports(data.reports); setCounts(data.counts); onCount?.(data.counts.new);
    } catch (err) { setError(friendlyError(err, 'Could not load reports. Please try again.')); setReports(current => current || []); }
  }, [onCount]);
  useEffect(() => { setReports(null); void load(filter); }, [filter, load]);
  // A new report arrives while the page is open: the list refreshes.
  useEffect(() => {
    const onEvent = (event: Event) => { if ((event as CustomEvent<{ type?: string }>).detail?.type === 'channel_report_new') void load(filter); };
    window.addEventListener(CHANNEL_EVENT, onEvent);
    return () => window.removeEventListener(CHANNEL_EVENT, onEvent);
  }, [filter, load]);

  const replace = (fresh: ChannelReport, newCount: number) => {
    setReports(list => (list || []).flatMap(item => {
      if (item.id !== fresh.id) return [item];
      return filter === 'new' && fresh.status === 'handled' ? [] : [fresh];
    }));
    setCounts(current => ({ new: newCount, handled: current.handled + (current.new - newCount) }));
    onCount?.(newCount);
    // Other reports closed by the same decision (same update / channel): show them as they are now.
    void load(filter);
  };

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-[#F0F2F5]" data-testid="channel-reports">
      <header className="flex shrink-0 items-center gap-2 px-2 pb-3 pt-[max(12px,env(safe-area-inset-top))] border-b border-[#E4E6EB] bg-white text-[#1A1A1A]">
        <button type="button" onClick={onClose} aria-label="Back" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><ArrowLeft size={22} /></button>
        <ShieldAlert size={21} />
        <h2 className="min-w-0 flex-1 truncate text-[19px] font-bold">Channel reports</h2>
        {counts.new > 0 && <span data-testid="reports-new-count" className="rounded-full px-2.5 py-0.5 text-[13px] font-bold text-white" style={{ background: GREEN }}>{counts.new} new</span>}
      </header>
      <div role="tablist" aria-label="Filter reports" className="flex shrink-0 gap-2 overflow-x-auto border-b border-[#DADDE1] bg-white px-3 py-2">
        {FILTERS.map(item => (
          <button key={item.id} type="button" role="tab" aria-selected={filter === item.id} onClick={() => setFilter(item.id)} data-testid={`reports-filter-${item.id}`}
            className={`min-h-9 shrink-0 rounded-full px-4 text-[14px] font-semibold ${filter === item.id ? 'text-white' : 'bg-[#F0F2F5] text-[#1A1A1A] hover:bg-[#E4E6EB]'}`} style={filter === item.id ? { background: GREEN } : undefined}>
            {item.label}{item.id === 'new' && counts.new ? ` (${counts.new})` : item.id === 'handled' && counts.handled ? ` (${counts.handled})` : ''}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 pb-[max(16px,env(safe-area-inset-bottom))]">
        <div className="mx-auto flex max-w-[760px] flex-col gap-3">
          {error && <p role="alert" className="flex items-center gap-2 rounded-md bg-[#FDECEA] px-3 py-2 text-sm font-semibold text-[#C62828]">{error}
            <button type="button" onClick={() => void load(filter)} className="ml-auto inline-flex items-center gap-1 underline"><RotateCcw size={14} />Retry</button></p>}
          {reports === null && <p role="status" className="flex items-center justify-center gap-2 py-10 text-[#65676B]"><Loader2 size={18} className="animate-spin" />Loading reports…</p>}
          {reports?.length === 0 && !error && <div className="rounded-lg bg-white px-4 py-10 text-center" data-testid="reports-empty">
            <CheckCircle2 size={34} className="mx-auto mb-2" style={{ color: GREEN }} />
            <p className="text-[16px] font-semibold text-[#1A1A1A]">{filter === 'new' ? 'No new reports' : filter === 'handled' ? 'No handled reports yet' : 'No reports yet'}</p>
            <p className="mt-1 text-[14px] text-[#65676B]">Reports about channels and their updates show here.</p>
          </div>}
          {reports?.map(report => <ReportCard key={report.id} report={report} onDone={replace} onView={() => setViewing(report.channel.id)} />)}
        </div>
      </div>
      {viewing && <div className="relative z-[70]"><ChannelScreen id={viewing} onClose={() => setViewing(null)} onChange={() => { /* the list refreshes after decisions */ }} /></div>}
    </div>
  );
};

const ReportCard: React.FC<{ report: ChannelReport; onDone: (fresh: ChannelReport, newCount: number) => void; onView: () => void }> = ({ report, onDone, onView }) => {
  const [busy, setBusy] = useState<ModerationAction | ''>('');
  const [problem, setProblem] = useState('');
  const [warnOpen, setWarnOpen] = useState(false);
  const [warnNote, setWarnNote] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const { channel } = report;
  const removed = channel.status === 'deleted';
  const isNew = report.status === 'new';

  const act = async (action: ModerationAction, note = '') => {
    const name = `"${channel.name}"`;
    const confirms: Partial<Record<ModerationAction, { title: string; message: string; confirmLabel: string }>> = {
      delete_post: { title: 'Delete this update?', message: `The update is removed from ${name} for everyone. The owner is told why. This can't be undone.`, confirmLabel: 'Delete update' },
      suspend: { title: 'Suspend this channel?', message: `${name} can't post and followers can't see its updates until the Echat team restores it. The owner is told why.`, confirmLabel: 'Suspend channel' },
      remove: { title: 'Remove this channel for good?', message: `${name} is removed for everyone and can't be opened again. The owner is told why. This can't be undone.`, confirmLabel: 'Remove channel' }
    };
    const ask = confirms[action];
    if (ask && !(await echatConfirm({ ...ask, danger: true }))) return;
    setBusy(action); setProblem('');
    try {
      const result = await channelReportsApi.act(report.id, action, note);
      setWarnOpen(false); setWarnNote('');
      onDone(result.report, result.new);
    } catch (err) { setProblem(friendlyError(err, 'Could not do this. Please try again.')); }
    finally { setBusy(''); }
  };

  const button = 'inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold disabled:opacity-50';
  return (
    <article className="rounded-lg bg-white p-3 shadow-sm sm:p-4" data-testid="report-card" data-report-id={report.id} data-status={report.status}>
      <div className="flex items-start gap-3">
        <ChannelAvatar photo={channel.photo} name={channel.name} size={46} />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate text-[16px] font-bold text-[#1A1A1A]">{channel.name}</span>
            {channel.status === 'suspended' && <span className="rounded bg-[#FFF4E5] px-1.5 py-0.5 text-[11px] font-bold text-[#B45309]">Suspended</span>}
            {removed && <span className="rounded bg-[#FDECEA] px-1.5 py-0.5 text-[11px] font-bold text-[#C62828]">Removed</span>}
          </p>
          <p className="text-[13px] text-[#65676B]">Owner: {channel.owner?.name || 'Unknown'} · {channel.followerCount} follower{channel.followerCount === 1 ? '' : 's'}{channel.warnings ? ` · ${channel.warnings} warning${channel.warnings === 1 ? '' : 's'}` : ''}</p>
        </div>
        <span data-testid="report-status" className={`shrink-0 rounded-full px-2.5 py-1 text-[12px] font-bold ${isNew ? 'text-white' : 'bg-[#E4E6EB] text-[#4B4F56]'}`} style={isNew ? { background: GREEN } : undefined}>{isNew ? 'New' : 'Handled'}</span>
      </div>

      <div className="mt-3 rounded-md bg-[#F7F8FA] p-2.5">
        <p className="text-[14px] text-[#1A1A1A]"><span className="font-bold">{REASON[report.reason] || report.reason}</span> · {report.kind === 'post' ? 'an update' : 'the channel'}</p>
        {report.note && <p className="mt-1 whitespace-pre-wrap break-words text-[14px] text-[#1A1A1A]" dir="auto">"{report.note}"</p>}
        <p className="mt-1.5 flex items-center gap-1.5 text-[12.5px] text-[#65676B]">
          <UserAvatar src={report.reporter.avatar} name={report.reporter.name} size={18} />
          Reported by <span className="font-semibold text-[#1A1A1A]">{report.reporter.name}</span> · {when(report.createdAt)}
        </p>
      </div>

      {report.kind === 'post' && <div className="mt-2 rounded-md border border-[#DADDE1] p-2.5" data-testid="report-post">
        <p className="mb-1 flex items-center gap-2 text-[12px] font-bold uppercase tracking-wide text-[#65676B]">Reported update
          {report.postState === 'deleted' && <span className="rounded bg-[#FDECEA] px-1.5 py-0.5 text-[10.5px] text-[#C62828]">Deleted</span>}
          {report.postState === 'hidden' && <span className="rounded bg-[#FFF4E5] px-1.5 py-0.5 text-[10.5px] text-[#B45309]">Hidden</span>}
        </p>
        <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[14px] text-[#1A1A1A]" dir="auto">{report.snapshot || '(photo, video or document only)'}</p>
      </div>}
      {report.kind === 'channel' && report.snapshot && <p className="mt-2 text-[13px] text-[#65676B]" dir="auto">When reported: {report.snapshot}</p>}

      {!isNew && <p className="mt-2 text-[13px] text-[#1A1A1A]" data-testid="report-outcome">
        <span className="font-semibold">{OUTCOME[report.outcome || 'closed'] || 'Handled'}</span>
        {report.handledBy && <> · by {report.handledBy.name}</>}{report.handledAt && <> · {when(report.handledAt)}</>}
      </p>}

      {problem && <p role="alert" className="mt-2 rounded-md bg-[#FDECEA] px-2.5 py-1.5 text-[13px] font-semibold text-[#C62828]">{problem}</p>}

      {warnOpen && <div className="mt-2 rounded-md border border-[#DADDE1] p-2.5" data-testid="warn-form">
        <label className="block text-[13px] font-semibold text-[#1A1A1A]">Message to the owner (optional)
          <textarea value={warnNote} onChange={e => setWarnNote(e.target.value.slice(0, 500))} rows={2} data-testid="warn-note" placeholder="For example: remove the misleading prices"
            className="mt-1 block w-full resize-y rounded-md border border-[#DADDE1] px-2.5 py-2 text-[14px] font-normal outline-none focus:border-[#0B5C3F]" />
        </label>
        <p className="mt-1 text-[12px] text-[#65676B]">The owner gets an official warning that the channel was reported for {(REASON[report.reason] || 'breaking the rules').toLowerCase()}.</p>
        <div className="mt-2 flex justify-end gap-2">
          <button type="button" onClick={() => setWarnOpen(false)} className="min-h-9 rounded-full px-3 text-[13px] font-semibold text-[#65676B] hover:bg-[#F0F2F5]">Cancel</button>
          <button type="button" disabled={Boolean(busy)} onClick={() => void act('warn', warnNote)} data-testid="warn-send" className="inline-flex min-h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-bold text-white disabled:opacity-60" style={{ background: GREEN }}>
            {busy === 'warn' && <Loader2 size={14} className="animate-spin" />}Send warning</button>
        </div>
      </div>}

      <div className="mt-3 flex flex-wrap gap-2" data-testid="report-actions">
        <button type="button" onClick={onView} disabled={removed} data-testid="report-view" className={`${button} border-[#DADDE1] text-[#1A1A1A] hover:bg-[#F0F2F5]`}><Eye size={15} />View channel</button>
        {isNew && <button type="button" onClick={() => void act('dismiss')} disabled={Boolean(busy)} data-testid="report-dismiss" className={`${button} border-[#DADDE1] text-[#1A1A1A] hover:bg-[#F0F2F5]`}>{busy === 'dismiss' ? <Loader2 size={15} className="animate-spin" /> : <XCircle size={15} />}Dismiss</button>}
        {report.kind === 'post' && report.postState !== 'deleted' && !removed && <button type="button" onClick={() => void act('delete_post')} disabled={Boolean(busy)} data-testid="report-delete-post" className={`${button} border-[#F5C2C0] text-[#C62828] hover:bg-[#FDECEA]`}>{busy === 'delete_post' ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}Delete update</button>}
        {!removed && <button type="button" onClick={() => setWarnOpen(open => !open)} disabled={Boolean(busy)} data-testid="report-warn" className={`${button} border-[#F3D9A4] text-[#B45309] hover:bg-[#FFF4E5]`}><AlertTriangle size={15} />Warn owner</button>}
        {channel.status === 'active' && <button type="button" onClick={() => void act('suspend')} disabled={Boolean(busy)} data-testid="report-suspend" className={`${button} border-[#F3D9A4] text-[#B45309] hover:bg-[#FFF4E5]`}>{busy === 'suspend' ? <Loader2 size={15} className="animate-spin" /> : <Ban size={15} />}Suspend channel</button>}
        {!removed && <button type="button" onClick={() => void act('remove')} disabled={Boolean(busy)} data-testid="report-remove" className={`${button} border-[#F5C2C0] text-[#C62828] hover:bg-[#FDECEA]`}>{busy === 'remove' ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}Remove channel</button>}
      </div>

      {report.history.length > 0 && <div className="mt-2">
        <button type="button" onClick={() => setHistoryOpen(open => !open)} data-testid="report-history-toggle" className="inline-flex items-center gap-1 text-[13px] font-semibold" style={{ color: GREEN }}>
          Moderation history ({report.history.length})<ChevronDown size={15} className={historyOpen ? 'rotate-180' : ''} /></button>
        {historyOpen && <ul className="mt-1 space-y-1" data-testid="report-history">
          {report.history.map(item => <li key={item.id} className="text-[12.5px] text-[#65676B]"><span className="font-semibold text-[#1A1A1A]">{item.admin.name}</span> {HISTORY[item.action] || item.action} · {when(item.at)}{item.note ? ` · "${item.note}"` : ''}</li>)}
        </ul>}
      </div>}
    </article>
  );
};
