import React, { useState } from 'react';
import { CheckCircle2, Loader2, Smartphone } from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { friendlyError } from '../../services/friendlyError';

/**
 * Payment Settings: Orange Money number + Monime / Orange Money name + any other mobile money number.
 * Shown on the profile as "Payment Number", and to buyers in Marketplace when their Wallet is short.
 */
export const PaymentSettings: React.FC = () => {
  const { user, refreshUser } = useAuth();
  const [orangeMoney, setOrangeMoney] = useState(user?.paymentInfo?.orangeMoney || '');
  const [name, setName] = useState(user?.paymentInfo?.name || '');
  const [other, setOther] = useState(user?.paymentInfo?.other || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setError(''); setSaved(false);
    try { await api.savePaymentSettings({ orangeMoney: orangeMoney.trim(), name: name.trim(), other: other.trim() }); await refreshUser(); setSaved(true); }
    catch (err) { setError(friendlyError(err, 'Could not save your payment settings. Please try again.')); }
    finally { setBusy(false); }
  };
  const field = 'mt-1 h-11 w-full rounded-md border border-[#CED0D4] px-3 text-[15px] outline-none focus:border-[#0B5C3F]';
  return (
    <form onSubmit={save} className="space-y-4 rounded-lg border border-[#DADDE1] bg-white p-5" aria-label="Payment Settings">
      <div className="flex items-center gap-3">
        <span className="grid h-10 w-10 place-items-center rounded-md bg-[#E7F1EC] text-[#0B5C3F]"><Smartphone size={22} /></span>
        <div>
          <h2 className="text-lg font-bold text-[#1A1A1A]">Payment Settings</h2>
          <p className="text-xs text-[#65676B]">Shown on your profile as “Payment Number”, so buyers can pay you directly.</p>
        </div>
      </div>
      <label className="block text-sm font-semibold text-[#1A1A1A]">Orange Money Number
        <input value={orangeMoney} onChange={event => { setOrangeMoney(event.target.value.replace(/[^\d+\s-]/g, '')); setSaved(false); }} inputMode="tel" placeholder="076123456" aria-label="Orange Money Number" className={field} />
      </label>
      <label className="block text-sm font-semibold text-[#1A1A1A]">Monime / Orange Money Name
        <input value={name} onChange={event => { setName(event.target.value.slice(0, 60)); setSaved(false); }} placeholder="Name on the account" aria-label="Monime / Orange Money Name" className={field} />
      </label>
      <label className="block text-sm font-semibold text-[#1A1A1A]">Other Mobile Money Number <span className="font-normal text-[#65676B]">(optional, e.g. Africell Money)</span>
        <input value={other} onChange={event => { setOther(event.target.value.replace(/[^\d+\s-]/g, '')); setSaved(false); }} inputMode="tel" placeholder="Optional" aria-label="Other Mobile Money Number" className={field} />
      </label>
      {error && <p role="alert" className="text-sm font-semibold text-[#C62828]">{error}</p>}
      {saved && <p role="status" className="flex items-center gap-1.5 text-sm font-semibold text-[#0B5C3F]"><CheckCircle2 size={16} />Saved. Your Payment Number shows on your profile.</p>}
      <button type="submit" disabled={busy} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33] disabled:opacity-60">{busy && <Loader2 size={16} className="animate-spin" />}Save</button>
    </form>
  );
};

/** "Payment Number" line for profiles. */
export const PaymentNumberLine: React.FC<{ info?: { orangeMoney?: string; name?: string; other?: string } }> = ({ info }) => {
  if (!info?.orangeMoney && !info?.other) return null;
  return (
    <div className="flex items-start gap-3 text-[15px] text-[#1A1A1A]" data-testid="payment-number">
      <Smartphone size={20} className="mt-0.5 shrink-0 text-[#65676B]" />
      <span className="min-w-0">
        Payment Number: {info.orangeMoney ? <b className="font-mono">{info.orangeMoney}</b> : null}{info.orangeMoney && <span className="text-[#65676B]"> (Orange Money)</span>}
        {info.other && <><br /><b className="font-mono">{info.other}</b> <span className="text-[#65676B]">(Mobile money)</span></>}
        {info.name && <span className="block text-xs text-[#65676B]">Name: {info.name}</span>}
      </span>
    </div>
  );
};
