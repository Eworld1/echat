import { addDoc, collection, doc, getDoc, getDocs, onSnapshot, query, setDoc, updateDoc, where, writeBatch, type Unsubscribe } from 'firebase/firestore';
import { db } from './firebase';
import { api } from './api';

export interface V2MarketListing { id:string; title:string; description:string; price:number; currency:string; category:string; condition:string; location:string; photos:string[]; sellerId:string; sellerName:string; sellerAvatar:string; sellerVerified:boolean; sellerJoinedAt?:number; whatsappEnabled?:boolean; whatsappDisplay?:boolean; hideFromFriends?:boolean; views?:number; bumpedAt?:number; createdAt:number; status:'active'|'sold'|'hidden'|'pending'; }
export interface V2MarketOrder { id:string; listingId:string; listingTitle:string; listingPhoto:string; price:number; currency?:string; quantity:number; buyerId:string; buyerName:string; buyerAvatar:string; sellerId:string; delivery:'Pickup'|'Delivery'; location:string; note:string; status:'pending'|'accepted'|'declined'|'sold'; source?:'echat'|'whatsapp'; activity?:string; createdAt:number; updatedAt?:number; }
export interface MarketSellerProfile { shopName:string; category:string; bio:string; location:string; whatsappNumber:string; phoneNumber:string; facebook:string; instagram:string; tiktok:string; businessHours:string; deliveryOptions:string[]; showContactInfo:boolean; updatedAt?:number; }
export const emptyMarketSellerProfile:MarketSellerProfile={shopName:'',category:'Other',bio:'',location:'',whatsappNumber:'',phoneNumber:'',facebook:'',instagram:'',tiktok:'',businessHours:'',deliveryOptions:[],showContactInfo:true};
const listingsCollection='echat_v2_market_listings'; const ordersCollection='echat_v2_market_orders';

// ---------------- Listings, from the Echat server ----------------
// The server keeps ONE copy of all listings (server/marketListings.ts, read from Firestore once). Phones read
// that copy instead of each listening to Firestore, so Firestore reads no longer grow with every person and
// every visit. Open screens reload the list when something changes (server message or a change made here).
// The last list is kept on the phone: on screen at once, and kept when the server can't answer.
const LISTINGS_CACHE_KEY='echat_market_listings_v1';
const FRESH_MS=30_000;
let latest:V2MarketListing[]|null=null;let latestAt=0;let inflight:Promise<V2MarketListing[]>|null=null;
function readListingsCache():V2MarketListing[]|null{try{const list=JSON.parse(localStorage.getItem(LISTINGS_CACHE_KEY)||'null');return Array.isArray(list)?list as V2MarketListing[]:null;}catch{return null;}}
function fetchListings(force=false):Promise<V2MarketListing[]>{
  if(!force&&latest&&Date.now()-latestAt<FRESH_MS)return Promise.resolve(latest);
  if(inflight)return inflight;
  inflight=api.getMarketFeed().then(result=>{
    const list=(result.listings as unknown as V2MarketListing[]).filter(item=>item&&typeof item.id==='string').sort((a,b)=>listingRank(b)-listingRank(a));
    latest=list;latestAt=Date.now();
    try{localStorage.setItem(LISTINGS_CACHE_KEY,JSON.stringify(list.slice(0,200)));}catch{/* storage full */}
    return list;
  }).finally(()=>{inflight=null;});
  return inflight;
}
/** Listings that aren't sold, newest first (search, the desktop column, seller settings). */
export async function getV2Listings():Promise<V2MarketListing[]>{
  let list:V2MarketListing[];
  try{list=await fetchListings();}catch(error){const saved=latest||readListingsCache();if(!saved)throw error;list=saved;}
  return list.filter(item=>item.status!=='sold').sort((a,b)=>b.createdAt-a.createdAt);
}
export const listingRank=(item:Pick<V2MarketListing,'createdAt'|'bumpedAt'>)=>Math.max(item.createdAt||0,item.bumpedAt||0);
/**
 * Listings, kept current: the phone's copy at once, then the server's; reloaded when a listing changes,
 * when the app comes back to the front (at most every 30 s) and, after a failed load, with growing waits
 * (5 s … 5 min). onError only when there is nothing at all to show.
 */
export function listenV2Listings(onListings:(items:V2MarketListing[])=>void,onError:(error:Error)=>void):Unsubscribe{
  let closed=false;let retry:number|null=null;let failures=0;let shown=false;
  const show=(items:V2MarketListing[])=>{shown=true;onListings(items);};
  const saved=latest||readListingsCache();
  if(saved)show(saved);
  const load=(force:boolean)=>{
    if(retry!==null){window.clearTimeout(retry);retry=null;}
    void fetchListings(force).then(items=>{failures=0;if(!closed)show(items);}).catch((error:Error)=>{
      if(closed)return;
      if(!shown)onError(error);
      retry=window.setTimeout(()=>load(true),Math.min(5_000*2**failures,5*60_000));failures+=1;
    });
  };
  load(false);
  let changeTimer:number|null=null;
  const onChanged=()=>{if(changeTimer!==null)return;changeTimer=window.setTimeout(()=>{changeTimer=null;load(true);},400);};
  const onVisible=()=>{if(!document.hidden&&Date.now()-latestAt>FRESH_MS)load(true);};
  window.addEventListener('echat:market-changed',onChanged);
  document.addEventListener('visibilitychange',onVisible);
  return()=>{closed=true;if(retry!==null)window.clearTimeout(retry);if(changeTimer!==null)window.clearTimeout(changeTimer);window.removeEventListener('echat:market-changed',onChanged);document.removeEventListener('visibilitychange',onVisible);};
}

/** One listing: from the list already on the phone when it is there (no Firestore read), else from Firestore. */
export async function getV2Listing(id:string):Promise<V2MarketListing|null>{const known=(latest||[]).find(item=>item.id===id);if(known)return known;const item=await getDoc(doc(db,listingsCollection,id));return item.exists()?({id:item.id,...item.data()} as V2MarketListing):null;}
export async function createV2Listing(value:Omit<V2MarketListing,'id'|'createdAt'|'status'>):Promise<V2MarketListing>{const data={...value,createdAt:Date.now(),status:'active' as const};const saved=await addDoc(collection(db,listingsCollection),data);return{id:saved.id,...data};}
export async function updateV2Listing(id:string,updates:Partial<V2MarketListing>):Promise<void>{await updateDoc(doc(db,listingsCollection,id),{...updates,updatedAt:Date.now()});}
export async function deleteV2Listing(id:string):Promise<void>{const {deleteDoc}=await import('firebase/firestore');await deleteDoc(doc(db,listingsCollection,id));}
export async function createV2Order(value:Omit<V2MarketOrder,'id'|'createdAt'>):Promise<V2MarketOrder>{const data={...value,createdAt:Date.now()};const saved=await addDoc(collection(db,ordersCollection),data);return{id:saved.id,...data};}
export async function getV2Orders(userId:string):Promise<V2MarketOrder[]>{const [sales,purchases]=await Promise.all([getDocs(query(collection(db,ordersCollection),where('sellerId','==',userId))),getDocs(query(collection(db,ordersCollection),where('buyerId','==',userId)))]);const byId=new Map<string,V2MarketOrder>();for(const item of [...sales.docs,...purchases.docs])byId.set(item.id,{id:item.id,...item.data()} as V2MarketOrder);return[...byId.values()].sort((a,b)=>b.createdAt-a.createdAt);}
export function listenV2Orders(userId:string,onOrders:(orders:V2MarketOrder[])=>void,onError:(error:Error)=>void):Unsubscribe{const sellerOrders=new Map<string,V2MarketOrder>();const buyerOrders=new Map<string,V2MarketOrder>();let stopped=false;const publish=()=>{const combined=new Map([...sellerOrders,...buyerOrders]);onOrders([...combined.values()].sort((a,b)=>b.createdAt-a.createdAt));};const handleError=(error:Error)=>{if(!stopped)onError(error);};const unsubscribeSeller=onSnapshot(query(collection(db,ordersCollection),where('sellerId','==',userId)),snapshot=>{sellerOrders.clear();snapshot.docs.forEach(item=>sellerOrders.set(item.id,{id:item.id,...item.data()} as V2MarketOrder));publish();},handleError);const unsubscribeBuyer=onSnapshot(query(collection(db,ordersCollection),where('buyerId','==',userId)),snapshot=>{buyerOrders.clear();snapshot.docs.forEach(item=>buyerOrders.set(item.id,{id:item.id,...item.data()} as V2MarketOrder));publish();},handleError);return()=>{stopped=true;unsubscribeSeller();unsubscribeBuyer();};}
export async function updateV2Order(id:string,updates:Partial<V2MarketOrder>):Promise<void>{await updateDoc(doc(db,ordersCollection,id),{...updates,updatedAt:Date.now()});}
export async function reportV2Listing(listingId:string,reporterId:string,reason:string):Promise<void>{await addDoc(collection(db,'echat_v2_market_reports'),{listingId,reporterId,reason,createdAt:Date.now()});}

export async function saveV2WhatsApp(uid:string,value:{whatsapp:string;whatsappEnabled:boolean;whatsappDisplay:boolean;whatsappAutoReplyTemplate:string}):Promise<void>{await setDoc(doc(db,'users',uid),{v2:value},{merge:true});}
/** Read the private number only after an authenticated buyer presses the WhatsApp order button. */
export async function getSellerWhatsApp(uid:string):Promise<{number:string;enabled:boolean;display:boolean}>{const snapshot=await getDoc(doc(db,'users',uid));const v2=snapshot.data()?.v2||{};return{number:typeof v2.whatsapp==='string'?v2.whatsapp:'',enabled:v2.whatsappEnabled===true,display:v2.whatsappDisplay===true};}
export async function getMarketSellerProfile(uid:string):Promise<MarketSellerProfile|null>{const publicSnapshot=await getDoc(doc(db,'users',uid,'marketplaceSellerProfile','public'));if(!publicSnapshot.exists())return null;const publicData=publicSnapshot.data();let privateData:Record<string,unknown>={};try{const privateSnapshot=await getDoc(doc(db,'users',uid,'marketplaceSellerPrivate','contact'));if(privateSnapshot.exists())privateData=privateSnapshot.data();}catch{/* Contact fields are intentionally unreadable when the seller has hidden them. */}return{...emptyMarketSellerProfile,...publicData,...privateData,deliveryOptions:Array.isArray(publicData.deliveryOptions)?publicData.deliveryOptions:[]};}
export async function saveMarketSellerProfile(uid:string,value:MarketSellerProfile):Promise<void>{const batch=writeBatch(db);const publicProfile={shopName:value.shopName,category:value.category,bio:value.bio,location:value.location,facebook:value.facebook,instagram:value.instagram,tiktok:value.tiktok,businessHours:value.businessHours,deliveryOptions:value.deliveryOptions,showContactInfo:value.showContactInfo,updatedAt:Date.now()};const privateContact={whatsappNumber:value.whatsappNumber,phoneNumber:value.phoneNumber,updatedAt:Date.now()};batch.set(doc(db,'users',uid,'marketplaceSellerProfile','public'),publicProfile);batch.set(doc(db,'users',uid,'marketplaceSellerPrivate','contact'),privateContact);await batch.commit();}
