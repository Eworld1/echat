import { uploadPhoto } from './photoUpload';
import { collection, deleteDoc, doc, onSnapshot, query, setDoc, where, type Unsubscribe } from 'firebase/firestore';
import { db } from './firebase';
import { reportV2Listing, type V2MarketListing } from './v2Market';
import { api } from './api';
import { friendlyError } from './friendlyError';

/**
 * Echat Marketplace helpers. Listings stay in the existing Firestore collection
 * (echat_v2_market_listings) so every current listing keeps working; photos go to Cloudinary.
 */
export type Listing = V2MarketListing & { updatedAt?: number; soldAt?: number };

export const CATEGORIES = ['Vehicles', 'Property for Rent', 'Phones', 'Electronics', 'Fashion', 'Home & Garden', 'Jobs', 'Free Stuff'] as const;
/** Sell form also offers "Other" for things that fit nowhere else. */
export const SELL_CATEGORIES = [...CATEGORIES, 'Other'] as const;
export const CATEGORY_EMOJI: Record<string, string> = { All: '🛍️', Vehicles: '🚗', 'Property for Rent': '🏠', Phones: '📱', Electronics: '💻', Fashion: '👗', 'Home & Garden': '🪴', Furniture: '🛋️', Homes: '🏠', Jobs: '💼', 'Free Stuff': '🎁', Other: '📦' };
export const CONDITIONS = ['New', 'Used - Like New', 'Used - Good', 'Used - Fair'] as const;
export const LOCATIONS = ['Freetown', 'Bo', 'Kenema', 'Makeni', 'Koidu', 'Port Loko', 'Waterloo', 'Lunsar', 'Kabala', 'Kailahun', 'Kambia', 'Magburaka', 'Moyamba', 'Pujehun', 'Bonthe'] as const;
export const MAX_PHOTOS = 10;
export type SortOrder = 'newest' | 'price_low' | 'price_high';

/** Older listings used different category names — map them onto the new list. */
export function categoryOf(listing: Pick<Listing, 'category' | 'price'>): string {
  const value = listing.category || 'Other';
  if ((CATEGORIES as readonly string[]).includes(value)) return value;
  if (value === 'Home & Living' || value === 'Furniture') return 'Home & Garden';
  if (value === 'Homes') return 'Property for Rent';
  if (value === 'Services') return 'Jobs';
  return 'Other';
}

export const isUsed = (condition: string) => /^used|for parts/i.test(condition || '');

/** "Le 150,000" — or "Free". */
export const formatPrice = (price: number) => (!price || price <= 0 ? 'Free' : `Le ${Math.round(price).toLocaleString('en-US')}`);

export function timeAgo(timestamp: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - (timestamp || 0)) / 1000));
  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 30 * 86400) return `${Math.floor(seconds / 86400)}d ago`;
  return new Date(timestamp).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}

export const listingLink = (id: string) => `${window.location.origin}/marketplace/listing/${encodeURIComponent(id)}`;

export interface ListingFilters { search: string; category: string; minPrice: string; maxPrice: string; location: string; condition: 'All' | 'New' | 'Used'; sort: SortOrder }
export const DEFAULT_FILTERS: ListingFilters = { search: '', category: 'All', minPrice: '', maxPrice: '', location: 'All', condition: 'All', sort: 'newest' };

export function applyFilters(listings: Listing[], filters: ListingFilters): Listing[] {
  const words = filters.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const min = filters.minPrice === '' ? null : Number(filters.minPrice);
  const max = filters.maxPrice === '' ? null : Number(filters.maxPrice);
  const result = listings.filter(item => {
    if (item.status === 'sold' || item.status === 'hidden' || item.status === 'pending') return false;
    const category = categoryOf(item);
    if (filters.category !== 'All' && !(category === filters.category || (filters.category === 'Free Stuff' && item.price <= 0))) return false;
    if (min !== null && Number.isFinite(min) && item.price < min) return false;
    if (max !== null && Number.isFinite(max) && item.price > max) return false;
    if (filters.location !== 'All' && !(item.location || '').toLowerCase().includes(filters.location.toLowerCase())) return false;
    if (filters.condition === 'New' && isUsed(item.condition)) return false;
    if (filters.condition === 'Used' && !isUsed(item.condition)) return false;
    if (words.length) {
      const haystack = `${item.title} ${item.description} ${item.category} ${item.location} ${item.sellerName}`.toLowerCase();
      if (!words.every(word => haystack.includes(word))) return false;
    }
    return true;
  });
  if (filters.sort === 'price_low') result.sort((a, b) => a.price - b.price || b.createdAt - a.createdAt);
  else if (filters.sort === 'price_high') result.sort((a, b) => b.price - a.price || b.createdAt - a.createdAt);
  else result.sort((a, b) => Math.max(b.createdAt || 0, b.bumpedAt || 0) - Math.max(a.createdAt || 0, a.bumpedAt || 0));
  return result;
}

export const activeFilterCount = (filters: ListingFilters) =>
  (filters.minPrice ? 1 : 0) + (filters.maxPrice ? 1 : 0) + (filters.location !== 'All' ? 1 : 0) + (filters.condition !== 'All' ? 1 : 0) + (filters.sort !== 'newest' ? 1 : 0);

// ---------------- photos (Cloudinary) ----------------

/** Uploads photos one by one to Cloudinary; onProgress gets the overall 0–100 %. */
export async function uploadListingPhotos(files: File[], onProgress: (percent: number, label: string) => void, signal?: AbortSignal): Promise<string[]> {
  const urls: string[] = [];
  for (let index = 0; index < files.length; index++) {
    const label = `Uploading photo ${index + 1} of ${files.length}`;
    onProgress(Math.round((index / files.length) * 100), label);
    // Same uploader as posts: any photo type, shrunk, Echat-server fallback, quiet retries, real errors.
    const url = await uploadPhoto(files[index], 'echat/marketplace', {
      signal,
      onProgress: percent => onProgress(Math.round(((index + percent / 100) / files.length) * 100), label)
    });
    urls.push(url);
  }
  onProgress(100, 'Photos uploaded');
  return urls;
}

// ---------------- listings ----------------

export interface ListingInput { title: string; price: number; category: string; condition: string; description: string; location: string; photos: string[]; hideFromFriends?: boolean }

export function validateListing(input: ListingInput): string {
  if (input.title.trim().length < 3) return 'Add a title (at least 3 characters).';
  if (!Number.isFinite(input.price) || input.price < 0) return 'Enter a valid price (0 for free).';
  if (input.price > 10_000_000_000) return 'That price is too high.';
  if (!input.location.trim()) return 'Choose a location.';
  if (!input.photos.length) return 'Add at least one photo.';
  if (input.photos.length > MAX_PHOTOS) return `Up to ${MAX_PHOTOS} photos.`;
  return '';
}

/** Publish: saved in the Echat database (through the server), live for everyone at once. */
/** `clientId` names this new listing once: publishing it again returns the one already saved. */
export async function publishListing(input: ListingInput, seller: { id: string; name: string; avatar: string; verified: boolean; whatsappEnabled: boolean; whatsappDisplay: boolean }, clientId?: string): Promise<Listing> {
  const saved = await api.createListing({
    ...(clientId ? { clientId } : {}),
    title: input.title.trim(),
    description: input.description.trim(),
    price: Math.round(input.price),
    category: input.category,
    condition: input.condition,
    location: input.location.trim(),
    photos: input.photos.slice(0, MAX_PHOTOS),
    hideFromFriends: Boolean(input.hideFromFriends),
    whatsappEnabled: seller.whatsappEnabled,
    whatsappDisplay: seller.whatsappDisplay
  });
  return saved as unknown as Listing;
}

export async function saveListingEdits(id: string, input: ListingInput): Promise<void> {
  await api.updateListing(id, {
    title: input.title.trim(),
    description: input.description.trim(),
    price: Math.round(input.price),
    category: input.category,
    condition: input.condition,
    location: input.location.trim(),
    photos: input.photos.slice(0, MAX_PHOTOS),
    hideFromFriends: Boolean(input.hideFromFriends)
  });
}

export async function setListingSold(id: string, sold: boolean): Promise<void> {
  await api.updateListing(id, { status: sold ? 'sold' : 'active' });
}
export async function setListingHidden(id: string, hidden: boolean): Promise<void> {
  await api.updateListing(id, { status: hidden ? 'hidden' : 'active' });
}
export const boostListing = (id: string) => api.boostListing(id);
export const recordListingView = (id: string) => api.recordListingView(id);

export const deleteListing = (id: string) => api.deleteListing(id);

export const REPORT_REASONS = ['Scam or fraud', 'Prohibited item', 'Wrong category', 'Offensive content', 'Already sold', 'Other'] as const;
export const reportListing = reportV2Listing;

// ---------------- favorites (Firestore, follow the user across devices) ----------------

const favRef = (uid: string, listingId: string) => doc(db, 'marketFavorites', `${uid}_${listingId}`);

export function listenFavorites(uid: string, onIds: (ids: Set<string>) => void): Unsubscribe {
  if (!uid) { onIds(new Set()); return () => {}; }
  return onSnapshot(query(collection(db, 'marketFavorites'), where('uid', '==', uid)), snapshot => {
    onIds(new Set(snapshot.docs.map(item => String(item.data().listingId || ''))));
  }, () => onIds(new Set()));
}

export async function setFavorite(uid: string, listingId: string, on: boolean): Promise<void> {
  if (on) {
    await setDoc(favRef(uid, listingId), { uid, listingId, createdAt: Date.now() });
    void api.notifyActivity('market_like', listingId); // seller sees "X liked your Marketplace item"
  } else await deleteDoc(favRef(uid, listingId));
}

/** One-time move of favorites saved on this device by the old Marketplace into Firestore. */
export async function migrateLocalFavorites(uid: string): Promise<void> {
  const key = 'echat_v2_market_saved';
  let ids: string[] = [];
  try { ids = JSON.parse(window.localStorage.getItem(key) || '[]'); } catch { return; }
  if (!uid || !Array.isArray(ids) || !ids.length) return;
  await Promise.allSettled(ids.slice(0, 100).map(id => setFavorite(uid, String(id), true)));
  try { window.localStorage.removeItem(key); } catch { /* storage blocked */ }
}

export function marketErrorMessage(error: unknown): string {
  const code = (error as { code?: string })?.code || '';
  if (code === 'permission-denied') return 'You can only change your own listings.';
  if (code === 'unavailable') return 'You appear to be offline. Check your connection.';
  return friendlyError(error, 'Something went wrong. Please try again.');
}

/** Where an item is, for showing ("Global" was a profile placeholder, never a real place). */
export const placeOf = (location?: string) => (!location || /^global$/i.test(location.trim()) ? 'Sierra Leone' : location);
