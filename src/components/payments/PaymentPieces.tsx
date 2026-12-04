import React, { useState } from 'react';
import { CheckCircle2, ExternalLink, Loader2, Wallet as WalletIcon, X } from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { friendlyError } from '../../services/friendlyError';
import { MONIME_WALLET_LINK, openExternal } from '../../config/payments';

export const formatLeones = (amount: number) => `Le ${Math.round(amount || 0).toLocaleString('en-US')}`;

/** Facebook-style bottom sheet (centred card on computers). */
export const PaySheet: React.FC<{ title: string; onClose: () => void; children: React.ReactNode; busy?: boolean }> = ({ title, onClose, children, busy }) => (
  <div className="ec-human fixed inset-0 z-[120] flex items-end justify-center bg-black/50 sm:items-center" onClick={() => !busy && onClose()}>
    <div role="dialog" aria-label={title} onClick={event => event.stopPropagation()} className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-[#1A1A1A] sm:rounded-2xl">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-[17px] font-bold">{title}</h2>
        <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#050505] disabled:opacity-50"><X size={18} /></button>
      </div>
      {children}
    </div>
  </div>
);

const button = 'flex min-h-11 w-full items-center justify-center gap-2 rounded-md px-4 text-[15px] font-semibold disabled:opacity-60';
export const primaryButton = `${button} bg-[#0B5C3F] text-white hover:bg-[#094A33]`;
export const greyButton = `${button} bg-[#E4E6EB] text-[#050505] hover:bg-[#D8DADF]`;

/** A Monime link button: opens in the phone's browser (never inside eChat). */
export const MonimeButton: React.FC<{ label: string; link: string; onOpened?: () => void; primary?: boolean }> = ({ label, link, onOpened, primary }) => (
  <button type="button" onClick={() => { openExternal(link); onOpened?.(); }} className={primary ? primaryButton : greyButton}>
    <ExternalLink size={17} />{label}
  </button>
);

/** Wallet balance line + "Not enough in Wallet. Your balance: Le X". */
export const NotEnough: React.FC<{ balance: number | null }> = ({ balance }) => (
  <p role="alert" className="rounded-md bg-[#FFF4E5] px-3 py-2.5 text-sm font-semibold text-[#8A4B00]">
    Not enough in Wallet. Your balance: {balance === null ? '…' : formatLeones(balance)}
  </p>
);

/**
 * "I Have Paid": after paying with Monime the person sends the amount + Monime Transaction ID.
 * It goes to the Admin list; the admin checks it by hand and approves it.
 */
export const IHavePaid: React.FC<{
  purpose: 'badge' | 'wallet' | 'gift';
  /** Fixed amount (badge / gift). When missing, the person types what they paid. */
  amount?: number;
  label?: string;
  recipientId?: string;
  recipientName?: string;
  onDone?: () => void;
}> = ({ purpose, amount, label, recipientId, recipientName, onDone }) => {
  const { user } = useAuth();
  const [typed, setTyped] = useState(amount ? String(amount) : '');
  const [txn, setTxn] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = amount || Math.round(Number(typed.replace(/[^\d]/g, '')));
    if (!value) { setError('Enter the amount you paid in Leones.'); return; }
    if (!/^[A-Za-z0-9.\-_/]{4,60}$/.test(txn.trim())) { setError('Enter the Monime Transaction ID (letters and numbers).'); return; }
    setBusy(true); setError('');
    try {
      await api.submitPaymentClaim({ purpose, amount: value, transactionId: txn.trim(), ...(recipientId ? { recipientId, recipientName } : {}), ...(label ? { label } : {}) });
      setSent(true);
    } catch (err) { setError(friendlyError(err, 'Could not send your payment details. Please try again.')); }
    finally { setBusy(false); }
  };
  if (sent) return (
    <div className="rounded-md bg-[#E7F1EC] p-4 text-center" role="status">
      <CheckCircle2 size={32} className="mx-auto text-[#0B5C3F]" />
      <p className="mt-2 font-bold text-[#0B5C3F]">Payment details sent</p>
      <p className="mt-1 text-sm text-[#1A1A1A]">An eChat admin will check your Monime payment and approve it. You will get a notification.</p>
      {onDone && <button type="button" onClick={onDone} className={`${primaryButton} mt-3`}>Done</button>}
    </div>
  );
  return (
    <form onSubmit={submit} className="space-y-3 rounded-md border border-[#DADDE1] p-3" aria-label="I Have Paid">
      <p className="text-[15px] font-bold">I Have Paid</p>
      <p className="-mt-2 text-xs text-[#65676B]">After paying on Monime, come back and send these details.</p>
      <label className="block text-sm font-semibold">Amount (Le)
        <input value={amount ? formatLeones(amount) : typed} readOnly={Boolean(amount)} onChange={event => setTyped(event.target.value.replace(/[^\d,]/g, ''))} inputMode="numeric" placeholder="e.g. 500" aria-label="Amount paid in Leones"
          className={`mt-1 h-11 w-full rounded-md border border-[#CED0D4] px-3 text-[15px] outline-none focus:border-[#0B5C3F] ${amount ? 'bg-[#F0F2F5]' : ''}`} />
      </label>
      <label className="block text-sm font-semibold">Monime Transaction ID
        <input value={txn} onChange={event => setTxn(event.target.value.slice(0, 60))} placeholder="From your Monime receipt" aria-label="Monime Transaction ID"
          className="mt-1 h-11 w-full rounded-md border border-[#CED0D4] px-3 font-mono text-[15px] uppercase outline-none focus:border-[#0B5C3F]" />
      </label>
      <label className="block text-sm font-semibold">Username
        <input value={user?.name || ''} readOnly aria-label="Username" className="mt-1 h-11 w-full rounded-md border border-[#CED0D4] bg-[#F0F2F5] px-3 text-[15px]" />
      </label>
      {error && <p role="alert" className="text-sm font-semibold text-[#C62828]">{error}</p>}
      <button type="submit" disabled={busy} className={primaryButton}>{busy && <Loader2 size={16} className="animate-spin" />}Submit</button>
    </form>
  );
};

/** "Add Money to Wallet": Monime (any amount) in the browser, then "I Have Paid". */
export const AddMoneySheet: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [opened, setOpened] = useState(false);
  return (
    <PaySheet title="Add Money to Wallet" onClose={onClose}>
      <div className="space-y-3">
        <p className="flex items-start gap-2 text-sm text-[#65676B]"><WalletIcon size={18} className="mt-0.5 shrink-0 text-[#0B5C3F]" />Pay any amount on Monime. It opens in your browser. Then come back and tap I Have Paid.</p>
        <MonimeButton primary label="Open Monime to Add Money" link={MONIME_WALLET_LINK} onOpened={() => setOpened(true)} />
        {!opened && <button type="button" onClick={() => setOpened(true)} className="w-full text-center text-sm font-semibold text-[#0B5C3F]">I already paid</button>}
        {opened && <IHavePaid purpose="wallet" label="Add money to Wallet" onDone={onClose} />}
      </div>
    </PaySheet>
  );
};

/** Gift (or anything with a fixed price) paid outside the Wallet: Monime in the browser + "I Have Paid". */
export const GiftMonimeSheet: React.FC<{ mode: 'wallet' | 'direct'; amount: number; label: string; recipientId: string; recipientName: string; onClose: () => void }> = ({ mode, amount, label, recipientId, recipientName, onClose }) => (
  <PaySheet title={mode === 'direct' ? 'Pay Direct with Monime' : 'Add Money to Wallet'} onClose={onClose}>
    <div className="space-y-3">
      <p className="text-sm text-[#65676B]">{mode === 'direct'
        ? `Pay ${formatLeones(amount)} on Monime for ${label}. When an admin confirms it, ${recipientName} gets the money.`
        : 'Add money on Monime. When an admin confirms it, it shows in your Wallet and you can send the gift from the Wallet.'}</p>
      <MonimeButton label={mode === 'direct' ? 'Open Monime again' : 'Open Monime again'} link={MONIME_WALLET_LINK} />
      {mode === 'direct'
        ? <IHavePaid purpose="gift" amount={amount} label={label} recipientId={recipientId} recipientName={recipientName} onDone={onClose} />
        : <IHavePaid purpose="wallet" label="Add money to Wallet" onDone={onClose} />}
    </div>
  </PaySheet>
);
