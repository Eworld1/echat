import { randomUUID } from 'node:crypto';
import { AccessToken } from 'livekit-server-sdk';
import type { ApiRequest, ApiResponse } from '../live.js';
import { applyLiveCors, firestore, handleError, handleLiveOptions, liveKitUrl, lives, requireLiveKit, sendJson, verifyLiveUser } from '../live.js';
import { LIVE_GIFTS, LIVE_STICKERS, MAX_LIVE_GUESTS, SLOW_MODE_OPTIONS, SUPER_CHAT_TIERS, superChatTier } from '../../src/config/liveMoney.js';
import { cleanModPerms, liveModCan, type LiveModPerm } from '../../src/config/liveModeration.js';

/**
 * POST /api/live/room  { streamId, action, ... }
 *
 * Everything interactive in a live (pinned message, slow mode, polls, Q&A on screen, product
 * spotlight, guests, co-hosts, Super Chat / Stickers / Gifts) lives in the `room` field of
 * liveStreams/{streamId}. Viewers can read that document but never write it, so only this route
 * (which checks who is asking) can change it. Paid messages are also written here, after the eChat
 * Wallet is charged, and their ids are listed in room.paidIds so a typed copy can never look paid.
 */

type Room = {
  pinned?: Record<string, unknown> | null;
  slowMode?: number;
  poll?: { id: string; question: string; options: string[]; counts: Record<string, number>; total: number; open: boolean; createdAt: number } | null;
  question?: Record<string, unknown> | null;
  product?: Record<string, unknown> | null;
  guests?: Array<{ uid: string; name: string; avatar: string }>;
  invites?: Array<{ uid: string; name: string; avatar: string; at: number }>;
  cohosts?: string[];
  /** What each moderator may do (no entry: everything, for moderators added before permissions). */
  modPerms?: Record<string, string[]>;
  paidIds?: string[];
  earnings?: number;
};

const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code });
const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const PAID_KEEP = 200;

async function guestToken(uid: string, name: string, roomName: string): Promise<string> {
  const lk = requireLiveKit();
  const token = new AccessToken(lk.apiKey, lk.apiSecret, { identity: `guest-${uid}`, name, ttl: '2h' });
  token.addGrant({ roomJoin: true, room: roomName, canPublish: true, canSubscribe: false, canPublishData: false });
  return token.toJwt();
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  applyLiveCors(req, res);
  if (handleLiveOptions(req, res)) return;
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed', code: 'method-not-allowed' });
  try {
    const { user } = await verifyLiveUser(req);
    const body = (req.body || {}) as Record<string, unknown>;
    const streamId = text(body.streamId, 120);
    const action = text(body.action, 40);
    if (!streamId || !action) throw fail(400, 'Missing live or action.', 'bad-request');
    const ref = lives.doc(streamId);
    const snapshot = await ref.get();
    const live = snapshot.data();
    if (!snapshot.exists || !live) throw fail(404, 'This live was not found.', 'not-found');
    const afterLive = await handleAfterLive(action, body, ref, live, user);
    if (afterLive) return sendJson(res, 200, afterLive);
    if (live.isActive !== true) throw fail(410, 'This live has ended.', 'live-ended');
    const room = (live.room || {}) as Room;
    const hostId = String(live.hostId || '');
    const isHost = hostId === user.uid;
    const isCohost = (room.cohosts || []).includes(user.uid);
    const canModerate = isHost || isCohost || Boolean(user.isAdmin);
    const features = (live.features || {}) as Record<string, boolean>;
    const featureOn = (key: string) => features[key] !== false; // older lives: everything on
    const now = Date.now();
    const { FieldValue } = await import('firebase-admin/firestore');
    const mustModerate = () => { if (!canModerate) throw fail(403, 'Only the host or a co-host can do this.', 'not-moderator'); };
    /** One moderator permission (the host chose which ones each moderator has). */
    const mustAllow = (perm: LiveModPerm) => { if (!liveModCan({ userIds: [user.uid], hostId, cohosts: room.cohosts, modPerms: room.modPerms, isAdmin: Boolean(user.isAdmin) }, perm)) throw fail(403, 'The host has not given you this permission.', 'not-allowed'); };
    const mustHost = () => { if (!isHost && !user.isAdmin) throw fail(403, 'Only the host can do this.', 'not-host'); };
    const comments = ref.collection('comments');

    switch (action) {
      case 'pin': {
        mustAllow('pin');
        const comment = await comments.doc(text(body.commentId, 120)).get();
        if (!comment.exists) throw fail(404, 'That message was deleted.', 'not-found');
        const c = comment.data() || {};
        await ref.update({ 'room.pinned': { id: comment.id, userId: c.userId || '', userName: c.userName || '', userAvatar: c.userAvatar || '', text: String(c.text || '').slice(0, 300), by: user.name, at: now } });
        break;
      }
      case 'unpin': mustAllow('pin'); await ref.update({ 'room.pinned': null }); break;
      case 'slow-mode': {
        mustAllow('slowmode');
        const seconds = Number(body.seconds);
        if (!(SLOW_MODE_OPTIONS as readonly number[]).includes(seconds)) throw fail(400, 'Choose Off, 5, 10 or 30 seconds.', 'bad-request');
        await ref.update({ 'room.slowMode': seconds });
        break;
      }
      case 'delete-comment': mustAllow('delete'); await comments.doc(text(body.commentId, 120)).delete(); break;

      case 'poll-create': {
        mustModerate();
        if (!featureOn('pollsQa')) throw fail(403, 'Polls are turned off for this live.', 'feature-off');
        const question = text(body.question, 120);
        const options = (Array.isArray(body.options) ? body.options : []).map(item => text(item, 60)).filter(Boolean).slice(0, 4);
        if (!question || options.length < 2) throw fail(400, 'Add a question and at least 2 answers.', 'bad-request');
        await ref.update({ 'room.poll': { id: randomUUID().slice(0, 12), question, options, counts: Object.fromEntries(options.map((_, i) => [`o${i}`, 0])), total: 0, open: true, createdAt: now } });
        break;
      }
      case 'poll-close': mustModerate(); if (room.poll) await ref.update({ 'room.poll.open': false }); break;
      case 'poll-clear': mustModerate(); await ref.update({ 'room.poll': null }); break;
      case 'vote': {
        const poll = room.poll;
        const option = Math.floor(Number(body.option));
        if (!poll || poll.id !== body.pollId || !poll.open) throw fail(409, 'This poll is closed.', 'poll-closed');
        if (!(option >= 0 && option < poll.options.length)) throw fail(400, 'Choose an answer.', 'bad-request');
        const voteRef = ref.collection('pollVotes').doc(`${poll.id}_${user.uid}`);
        await firestore.runTransaction(async tx => {
          if ((await tx.get(voteRef)).exists) throw fail(409, 'You already voted.', 'already-voted');
          tx.set(voteRef, { pollId: poll.id, userId: user.uid, option, createdAt: now });
          tx.update(ref, { [`room.poll.counts.o${option}`]: FieldValue.increment(1), 'room.poll.total': FieldValue.increment(1) });
        });
        break;
      }

      case 'show-question': {
        mustModerate();
        const comment = await comments.doc(text(body.commentId, 120)).get();
        const c = comment.data();
        if (!comment.exists || !c || c.kind !== 'question') throw fail(404, 'That question was deleted.', 'not-found');
        await ref.update({ 'room.question': { id: comment.id, userName: c.userName || '', userAvatar: c.userAvatar || '', text: String(c.text || '').slice(0, 200), at: now } });
        await comments.doc(comment.id).update({ answered: true }).catch(() => {});
        break;
      }
      case 'hide-question': mustModerate(); await ref.update({ 'room.question': null }); break;

      case 'spotlight': {
        mustModerate();
        const productId = text(body.productId, 120);
        if (!featureOn('shopping') || !(live.productIds || []).includes(productId)) throw fail(400, 'Add this item to the live first (Go Live setup, step 3).', 'not-in-live');
        const item = (await firestore.collection('echat_v2_market_listings').doc(productId).get()).data();
        if (!item) throw fail(404, 'That item was removed from Marketplace.', 'not-found');
        await ref.update({ 'room.product': { id: productId, title: String(item.title || 'Item'), price: Number(item.price || 0), currency: String(item.currency || 'Le'), photo: Array.isArray(item.photos) ? String(item.photos[0] || '') : '', sellerId: String(item.sellerId || hostId), at: now } });
        break;
      }
      case 'spotlight-clear': mustModerate(); await ref.update({ 'room.product': null }); break;

      case 'invite': {
        mustHost();
        const uid = text(body.userId, 128);
        if (!uid || uid === hostId) throw fail(400, 'Choose someone watching.', 'bad-request');
        const guests = room.guests || [];
        const invites = (room.invites || []).filter(item => now - item.at < 5 * 60_000 && item.uid !== uid);
        if (guests.some(item => item.uid === uid)) throw fail(409, 'They are already a guest.', 'already-guest');
        if (guests.length + invites.length >= MAX_LIVE_GUESTS) throw fail(409, `You can have up to ${MAX_LIVE_GUESTS} guests.`, 'guests-full');
        await ref.update({ 'room.invites': [...invites, { uid, name: text(body.name, 80) || 'Guest', avatar: text(body.avatar, 500), at: now }] });
        break;
      }
      case 'invite-cancel': mustHost(); await ref.update({ 'room.invites': (room.invites || []).filter(item => item.uid !== text(body.userId, 128)) }); break;
      case 'guest-decline': await ref.update({ 'room.invites': (room.invites || []).filter(item => item.uid !== user.uid) }); break;
      case 'guest-join': {
        const invite = (room.invites || []).find(item => item.uid === user.uid && now - item.at < 5 * 60_000);
        if (!invite) throw fail(403, 'The invite expired. Ask the host to invite you again.', 'no-invite');
        const roomName = String(live.liveKitRoom || '');
        if (!roomName || !liveKitUrl) throw fail(409, 'This live cannot take guests.', 'no-room');
        const guests = (room.guests || []).filter(item => item.uid !== user.uid);
        if (guests.length >= MAX_LIVE_GUESTS) throw fail(409, 'The live is full.', 'guests-full');
        await ref.update({ 'room.guests': [...guests, { uid: user.uid, name: user.name, avatar: user.avatar }], 'room.invites': (room.invites || []).filter(item => item.uid !== user.uid) });
        return sendJson(res, 200, { success: true, url: liveKitUrl, token: await guestToken(user.uid, user.name, roomName) });
      }
      case 'guest-leave':
      case 'guest-remove': {
        const uid = action === 'guest-leave' ? user.uid : text(body.userId, 128);
        if (action === 'guest-remove') mustHost();
        await ref.update({ 'room.guests': (room.guests || []).filter(item => item.uid !== uid) });
        if (live.liveKitRoom) await requireLiveKit().rooms.removeParticipant(String(live.liveKitRoom), `guest-${uid}`).catch(() => {});
        break;
      }
      case 'share': await ref.update({ sharesCount: FieldValue.increment(1) }); break;
      case 'details': {
        // The host changes the title / description while live (lists and the viewer screen update at once).
        mustHost();
        const title = text(body.title, 120);
        const description = typeof body.description === 'string' ? body.description.trim().slice(0, 2000) : String(live.description || '');
        if (!title) throw fail(400, 'Add a title.', 'bad-request');
        await ref.update({ title, description });
        const pointer = firestore.collection('lives').doc(hostId);
        const current = (await pointer.get()).data();
        if (current?.status === 'live' && current.streamId === streamId && current.title !== title) await pointer.update({ title });
        break;
      }
      case 'timeout-clear': {
        mustAllow('timeout');
        const uid = text(body.userId, 128);
        if (!/^[\w-]{1,128}$/.test(uid)) throw fail(400, 'Choose someone.', 'bad-request');
        // The chat server's listener on liveTimeouts sees this at once and lets them chat again.
        await firestore.collection('liveTimeouts').doc(`${streamId}_${uid}`).delete();
        break;
      }
      case 'chat-settings': {
        mustAllow('filter');
        const update: Record<string, unknown> = {};
        if (Array.isArray(body.blockedWords)) update['room.blockedWords'] = [...new Set((body.blockedWords as unknown[]).map(word => text(word, 30).toLowerCase()).filter(Boolean))].slice(0, 100);
        if (typeof body.subscribersOnly === 'boolean') update['room.subscribersOnly'] = body.subscribersOnly;
        if (typeof body.emojiOnly === 'boolean') update['room.emojiOnly'] = body.emojiOnly;
        if (!Object.keys(update).length) throw fail(400, 'Nothing to change.', 'bad-request');
        await ref.update(update);
        break;
      }
      case 'cohost-add':
      case 'cohost-remove': {
        mustHost();
        const uid = text(body.userId, 128);
        if (!/^[\w-]{1,128}$/.test(uid) || uid === hostId) throw fail(400, 'Choose someone watching.', 'bad-request');
        await ref.update(action === 'cohost-add'
          ? { 'room.cohosts': FieldValue.arrayUnion(uid), [`room.modPerms.${uid}`]: cleanModPerms(body.perms) }
          : { 'room.cohosts': FieldValue.arrayRemove(uid), [`room.modPerms.${uid}`]: FieldValue.delete() });
        break;
      }
      case 'mod-perms': {
        mustHost();
        const uid = text(body.userId, 128);
        if (!/^[\w-]{1,128}$/.test(uid) || !(room.cohosts || []).includes(uid)) throw fail(400, 'Make them a moderator first.', 'bad-request');
        await ref.update({ [`room.modPerms.${uid}`]: cleanModPerms(body.perms) });
        break;
      }

      case 'pay': {
        if (isHost) throw fail(400, 'You cannot pay on your own live.', 'own-live');
        const kind = text(body.kind, 20);
        let amount = 0;
        const extra: Record<string, unknown> = {};
        if (kind === 'superchat') {
          if (!featureOn('superChat')) throw fail(403, 'Super Chat is turned off for this live.', 'feature-off');
          amount = Math.floor(Number(body.amount));
          if (!SUPER_CHAT_TIERS.some(tier => tier.amount === amount)) throw fail(400, 'Choose a Super Chat amount.', 'bad-amount');
          const tier = superChatTier(amount);
          extra.text = text(body.text, tier.maxChars);
          extra.pinUntil = now + tier.pinMinutes * 60_000;
        } else if (kind === 'sticker') {
          if (!featureOn('superStickers')) throw fail(403, 'Super Stickers are turned off for this live.', 'feature-off');
          const sticker = LIVE_STICKERS.find(item => item.id === body.stickerId);
          if (!sticker) throw fail(400, 'Choose a sticker.', 'bad-sticker');
          amount = sticker.amount; extra.sticker = sticker.id; extra.text = `${sticker.emoji} ${sticker.name}`;
        } else if (kind === 'gift') {
          if (!featureOn('gifts')) throw fail(403, 'Gifts are turned off for this live.', 'feature-off');
          const gift = LIVE_GIFTS.find(item => item.id === body.giftId);
          if (!gift) throw fail(400, 'Choose a gift.', 'bad-gift');
          amount = gift.amount; extra.gift = gift.id; extra.text = `sent a ${gift.name} ${gift.emoji}`;
        } else throw fail(400, 'Unknown payment.', 'bad-request');

        const commentRef = comments.doc();
        const viewerWallet = firestore.collection('wallets').doc(user.uid);
        const hostWallet = firestore.collection('wallets').doc(hostId);
        const label = kind === 'superchat' ? 'Super Chat' : kind === 'sticker' ? 'Super Sticker' : 'Gift';
        const hostName = String(live.hostName || 'the host');
        await firestore.runTransaction(async tx => {
          const [viewerSnap, hostSnap, liveSnap] = await Promise.all([tx.get(viewerWallet), tx.get(hostWallet), tx.get(ref)]);
          const balance = Number(viewerSnap.data()?.balance || 0);
          if (balance < amount) throw fail(402, `Not enough money in your Wallet. You have Le ${Math.floor(balance).toLocaleString('en-US')}. Top up in Wallet.`, 'insufficient-funds');
          tx.update(viewerWallet, { balance: balance - amount, updatedAt: now });
          if (hostSnap.exists) tx.update(hostWallet, { balance: FieldValue.increment(amount), updatedAt: now });
          else tx.set(hostWallet, { userId: hostId, balance: amount, pendingBalance: 0, lastTxId: '', updatedAt: now });
          const sentId = `live_${commentRef.id}_out`;
          const gotId = `live_${commentRef.id}_in`;
          tx.set(firestore.collection('walletTransactions').doc(sentId), { id: sentId, userId: user.uid, userName: user.name, type: `${label} to ${hostName}`.slice(0, 80), amount, status: 'Approved', transactionId: commentRef.id, proofUrl: '', createdAt: now, direction: 'out', streamId });
          tx.set(firestore.collection('walletTransactions').doc(gotId), { id: gotId, userId: hostId, userName: hostName, type: `${label} from ${user.name}`.slice(0, 80), amount, status: 'Approved', transactionId: commentRef.id, proofUrl: '', createdAt: now, direction: 'in', streamId });
          tx.set(commentRef, { userId: user.uid, userName: user.name, userAvatar: user.avatar || '', kind, amount, ...extra, createdAt: now });
          const paid = [...(((liveSnap.data()?.room || {}) as Room).paidIds || []), commentRef.id].slice(-PAID_KEEP);
          tx.update(ref, {
            'room.paidIds': paid,
            'room.earnings': FieldValue.increment(amount),
            [kind === 'gift' ? 'room.earningsGifts' : 'room.earningsSuperChat']: FieldValue.increment(amount),
            [`room.supporters.${user.uid}.amount`]: FieldValue.increment(amount),
            [`room.supporters.${user.uid}.name`]: user.name,
            [`room.supporters.${user.uid}.avatar`]: user.avatar || ''
          });
        });
        return sendJson(res, 200, { success: true, id: commentRef.id, amount });
      }
      default:
        throw fail(400, 'Unknown live action.', 'bad-request');
    }
    return sendJson(res, 200, { success: true });
  } catch (error) {
    return handleError(res, error, 'room');
  }
}

type LiveUserLite = { uid: string; name: string; isAdmin?: boolean };
type DocRef = ReturnType<typeof lives.doc>;

/**
 * Actions that also work after the live ended: the host saves / deletes the replay and the summary,
 * and anyone can count a replay view.
 */
async function handleAfterLive(action: string, body: Record<string, unknown>, ref: DocRef, live: { hostId?: unknown; replay?: { status?: unknown } }, user: LiveUserLite): Promise<Record<string, unknown> | null> {
  const isHost = live.hostId === user.uid || Boolean(user.isAdmin);
  const { FieldValue } = await import('firebase-admin/firestore');
  if (action === 'replay-view') {
    if (live.replay?.status !== 'ready') throw fail(404, 'This replay is not available.', 'no-replay');
    await ref.update({ 'replay.views': FieldValue.increment(1) });
    return { success: true };
  }
  if (action === 'replay-status') {
    if (!isHost) throw fail(403, 'Only the host can do this.', 'not-host');
    const status = text(body.status, 20);
    if (!['recording', 'uploading', 'failed', 'unavailable'].includes(status)) throw fail(400, 'Bad status.', 'bad-request');
    await ref.update({ 'replay.status': status, 'replay.reason': text(body.reason, 120), 'replay.updatedAt': Date.now() });
    return { success: true };
  }
  if (action === 'replay-save') {
    if (!isHost) throw fail(403, 'Only the host can do this.', 'not-host');
    const pieces = (Array.isArray(body.pieces) ? body.pieces : []).slice(0, 200).map(item => {
      const piece = (item || {}) as Record<string, unknown>;
      return { url: text(piece.url, 500), durationMs: Math.max(0, Math.floor(Number(piece.durationMs) || 0)) };
    }).filter(piece => /^https:\/\/res\.cloudinary\.com\//.test(piece.url));
    if (!pieces.length) throw fail(400, 'No replay video was uploaded.', 'no-pieces');
    const thumbnailUrl = text(body.thumbnailUrl, 500);
    await ref.update({ replay: { status: 'ready', pieces, durationMs: pieces.reduce((sum, piece) => sum + piece.durationMs, 0), thumbnailUrl: /^https:\/\//.test(thumbnailUrl) ? thumbnailUrl : '', views: 0, savedAt: Date.now() } });
    return { success: true };
  }
  if (action === 'replay-delete') {
    if (!isHost) throw fail(403, 'Only the host can do this.', 'not-host');
    await ref.update({ 'replay.status': 'deleted', 'replay.pieces': [], 'replay.deletedAt': Date.now() });
    return { success: true };
  }
  if (action === 'unban') {
    // Lift a ban made from a live (blocks/{hostId}_{userId}, source 'live'). Other blocks are managed in Settings.
    if (!isHost) throw fail(403, 'Only the host can do this.', 'not-host');
    const uid = text(body.userId, 128);
    if (!/^[\w-]{1,128}$/.test(uid)) throw fail(400, 'Choose someone.', 'bad-request');
    const block = firestore.collection('blocks').doc(`${String(live.hostId)}_${uid}`);
    const snap = await block.get();
    if (snap.exists && snap.get('source') === 'live' && snap.get('blockerId') === live.hostId) await block.delete();
    return { success: true };
  }
  if (action === 'summary-save') {
    if (!isHost) throw fail(403, 'Only the host can do this.', 'not-host');
    const n = (value: unknown) => Math.max(0, Math.floor(Number(value) || 0));
    await ref.update({ summary: { newFollowers: n(body.newFollowers), durationSec: n(body.durationSec), comments: n(body.comments), savedAt: Date.now() } });
    return { success: true };
  }
  return null;
}
