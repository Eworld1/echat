import React, { useEffect, useState } from 'react';
import { CheckCircle2, Copy, Loader2, MessageCircle, Smartphone } from 'lucide-react';
import { api } from '../../services/api';
import type { User } from '../../types';
import type { Listing } from '../../services/market';
import { listenWallet } from '../../services/wallet';
import { useFirebaseUid } from '../../pages/Wallet';
import { friendlyError } from '../../services/friendlyError';
import { MONIME_WALLET_LINK } from '../../config/payments';
import { IHavePaid, MonimeButton, NotEnough, PaySheet, formatLeones, greyButton, primaryButton } from '../payments/PaymentPieces';
import { ListingImage } from './MarketUI';

/**
 * Buy Now (Facebook Marketplace style, paid inside eChat):
 *  - Wallet has enough → "Pay with Wallet - Le X?" → Pay Now → money goes to the seller's Wallet, item SOLD.
 *  - Not enough → Add Money to Wallet (Monime, browser) / Chat Seller to Agree Manual Payment /
 *    Pay Seller Direct with Mobile Money → Transaction ID → the seller confirms before it is SOLD.
 */
export const BuyNowSheet: React.FC<{ listing: Listing; seller: User | null; onClose: () => void; onChatSeller: () => void; onOpenChat: (sellerId: string) => void }> = ({ listing, seller, onClose, onChatSeller, onOpenChat }) => {
  const uid = useFirebaseUid();
  const [balance, setBalance] = useState<number | null>(null);
  const [step, setStep] = useState<'choose' | 'addMoney' | 'direct' | 'directSent' | 'success'>('choose');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [txn, setTxn] = useState('');
  const [copied, setCopied] = useState(false);
  // Seller accepted my offer: the agreed price (the server charges the same).
  const [agreed, setAgreed] = useState<number | null>(null);
  useEffect(() => { let alive = true; void api.getOffers().then(list => { const mine = list.find(item => item.listingId === listing.id && item.status === 'accepted' && item.sellerId !== uid); if (alive && mine) setAgreed(mine.amount); }).catch(() => {}); return () => { alive = false; }; }, [listing.id, uid]);
  const price = agreed ?? (Number(listing.price) || 0);
  useEffect(() => uid ? listenWallet(uid, wallet => setBalance(wallet.balance), () => setBalance(0)) : undefined, [uid]);
  const pay = seller?.paymentInfo;
  const payNumber = pay?.orangeMoney || pay?.other || '';
  const enough = balance !== null && balance >= price;

  const payNow = async () => {
    setBusy(true); setError('');
    try { await api.buyListingWithWallet(listing.id); setStep('success'); }
    catch (err) { setError(friendlyError(err, 'Could not pay. Please try again.')); }
    finally { setBusy(false); }
  };
  const sendDirect = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!/^[A-Za-z0-9.\-_/]{4,60}$/.test(txn.trim())) { setError('Enter the Transaction ID from your mobile money message.'); return; }
    setBusy(true); setError('');
    try { await api.payListingDirect(listing.id, txn.trim()); setStep('directSent'); }
    catch (err) { setError(friendlyError(err, 'Could not send your payment details. Please try again.')); }
    finally { setBusy(false); }
  };
  const copy = () => { void navigator.clipboard?.writeText(payNumber).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 2000); }).catch(() => {}); };

  return (
    <PaySheet title={step === 'success' ? 'Payment Successful' : 'Buy Now'} onClose={onClose} busy={busy}>
      <div className="mb-3 flex items-center gap-3 rounded-md bg-[#F0F2F5] p-2">
        <span className="h-14 w-14 shrink-0 overflow-hidden rounded-md bg-[#E4E6EB]"><ListingImage src={listing.photos?.[0]} alt="" className="h-full w-full" /></span>
        <span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-semibold">{listing.title}</span><span className="block text-[15px] font-bold">{formatLeones(price)}{agreed !== null && <span className="ml-1.5 text-xs font-semibold text-[#0B5C3F]">Agreed offer</span>}</span></span>
      </div>

      {step === 'success' && <div role="status" className="space-y-3 text-center">
        <CheckCircle2 size={44} className="mx-auto text-[#0B5C3F]" />
        <p className="text-[17px] font-bold text-[#0B5C3F]">Payment Successful</p>
        <p className="text-sm">{formatLeones(price)} was paid from your Wallet to {seller?.name || 'the seller'}. The item is marked SOLD. Arrange pick-up with the seller in chat.</p>
        <button type="button" onClick={() => onOpenChat(listing.sellerId)} className={primaryButton}><MessageCircle size={17} />Message seller</button>
      </div>}

      {step === 'directSent' && <div role="status" className="space-y-3 text-center">
        <CheckCircle2 size={44} className="mx-auto text-[#0B5C3F]" />
        <p className="text-[17px] font-bold">Payment details sent to the seller</p>
        <p className="text-sm">The item is marked SOLD only after {seller?.name || 'the seller'} taps “Confirm I Received Payment”.</p>
        <button type="button" onClick={() => onOpenChat(listing.sellerId)} className={primaryButton}><MessageCircle size={17} />Open chat with seller</button>
      </div>}

      {step === 'choose' && <div className="space-y-3">
        <p className="text-sm text-[#65676B]">eChat Wallet: <b className="text-[#1A1A1A]">{balance === null ? '…' : formatLeones(balance)}</b></p>
        {balance === null ? <Loader2 size={20} className="mx-auto animate-spin text-[#65676B]" />
          : enough ? <>
            <p className="rounded-md bg-[#E7F1EC] px-3 py-3 text-[15px] font-semibold text-[#0B5C3F]">Pay with Wallet - {formatLeones(price)}?</p>
            <button type="button" onClick={() => void payNow()} disabled={busy} className={primaryButton}>{busy && <Loader2 size={16} className="animate-spin" />}Pay Now</button>
            <p className="text-center text-xs text-[#65676B]">The money goes straight to the seller's eChat Wallet.</p>
          </> : <>
            <NotEnough balance={balance} />
            <MonimeButton primary label="Add Money to Wallet" link={MONIME_WALLET_LINK} pending={{ purpose: 'wallet', label: 'Add money to Wallet' }} onOpened={() => setStep('addMoney')} />
            <button type="button" onClick={onChatSeller} className="ec-btn-blue flex min-h-11 w-full items-center justify-center gap-2 rounded-md px-4 text-[15px] font-semibold"><MessageCircle size={17} />Chat Seller to Agree Manual Payment</button>
            {payNumber ? <div className="rounded-md border border-[#DADDE1] p-3">
              <p className="text-sm">Seller's Orange Money: <b className="font-mono">{pay?.orangeMoney || '—'}</b>{pay?.name ? <span className="text-[#65676B]"> ({pay.name})</span> : null}</p>
              {pay?.other && <p className="text-sm">Other mobile money: <b className="font-mono">{pay.other}</b></p>}
              <button type="button" onClick={() => setStep('direct')} className={`${greyButton} mt-2`}><Smartphone size={17} />Pay Seller Direct with Mobile Money</button>
            </div> : <p className="text-center text-xs text-[#65676B]">This seller has not added a payment number yet. Chat to agree how to pay.</p>}
          </>}
      </div>}

      {step === 'addMoney' && <div className="space-y-3">
        <p className="text-sm text-[#65676B]">When an admin confirms your Monime payment, the money shows in your Wallet. Then come back and tap Buy Now.</p>
        <IHavePaid purpose="wallet" label="Add money to Wallet" onDone={onClose} />
        <button type="button" onClick={() => setStep('choose')} className="w-full text-center text-sm font-semibold text-[#65676B]">Back</button>
      </div>}

      {step === 'direct' && <form onSubmit={sendDirect} className="space-y-3">
        <div className="rounded-md bg-[#FFF4E5] p-3">
          <p className="text-sm font-semibold text-[#8A4B00]">1. Send {formatLeones(price)} to the seller</p>
          <p className="mt-2 flex items-center gap-2"><span className="rounded-md bg-white px-3 py-1.5 font-mono text-base font-bold">{payNumber}</span>
            <button type="button" onClick={copy} className="flex items-center gap-1 text-xs font-semibold text-[#8A4B00]"><Copy size={14} />{copied ? 'Copied' : 'Copy'}</button></p>
          <p className="mt-1 text-xs">{pay?.orangeMoney ? 'Orange Money' : 'Mobile money'}{pay?.name ? ` · Name: ${pay.name}` : ''}</p>
        </div>
        <p className="text-sm font-semibold">2. I Have Paid</p>
        <label className="block text-sm font-semibold">Transaction ID
          <input value={txn} onChange={event => setTxn(event.target.value.slice(0, 60))} placeholder="From your mobile money message" aria-label="Transaction ID"
            className="mt-1 h-11 w-full rounded-md border border-[#CED0D4] px-3 font-mono text-[15px] uppercase outline-none focus:border-[#0B5C3F]" />
        </label>
        <button type="submit" disabled={busy} className={primaryButton}>{busy && <Loader2 size={16} className="animate-spin" />}I Have Paid</button>
        <p className="text-center text-xs text-[#65676B]">The seller must confirm they received it before the item is marked SOLD.</p>
        <button type="button" onClick={() => setStep('choose')} className="w-full text-center text-sm font-semibold text-[#65676B]">Back</button>
      </form>}

      {error && <p role="alert" className="mt-3 text-sm font-semibold text-[#C62828]">{error}</p>}
    </PaySheet>
  );
};
