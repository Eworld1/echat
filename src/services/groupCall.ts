/**
 * Group (conference) calls: every member has one WebRTC connection to every other member (mesh,
 * max 8 people). Signalling goes through the eChat server WebSocket ("conf_signal").
 *
 * Rule that avoids two offers crossing: the person who JOINS sends the offer to everyone already in
 * the room. The two people of the original 1-to-1 call keep their own connection and are skipped.
 *
 * Every connection has one audio and one video slot from the start (sendrecv), so turning the camera
 * on / off or flipping it is only a replaceTrack: no new offer, no black screen.
 */

export interface GroupPeer {
  id: string;
  pc: RTCPeerConnection;
  stream: MediaStream;
  state: RTCPeerConnectionState;
}

type Signal =
  | { kind: 'offer'; sdp: string }
  | { kind: 'answer'; sdp: string }
  | { kind: 'candidate'; candidate: RTCIceCandidateInit };

interface MeshOptions {
  roomId: string;
  config: RTCConfiguration;
  send: (to: string, signal: Signal) => void;
  getLocal: () => { audio: MediaStreamTrack | null; video: MediaStreamTrack | null; stream: MediaStream | null };
  onChange: () => void;
}

/** Keep each video upload small: up to 7 people receive it at the same time. */
const GROUP_VIDEO_BITRATE = 350_000;

function slots(pc: RTCPeerConnection) {
  const live = pc.getTransceivers().filter(item => item.currentDirection !== 'stopped');
  return {
    audio: live.find(item => item.receiver.track.kind === 'audio'),
    video: live.find(item => item.receiver.track.kind === 'video')
  };
}

export class GroupMesh {
  readonly roomId: string;
  private peers = new Map<string, GroupPeer>();
  private pendingCandidates = new Map<string, RTCIceCandidateInit[]>();
  private options: MeshOptions;
  private closed = false;

  constructor(options: MeshOptions) {
    this.roomId = options.roomId;
    this.options = options;
  }

  list(): GroupPeer[] { return [...this.peers.values()]; }
  has(id: string) { return this.peers.has(id); }

  private create(id: string): GroupPeer {
    const pc = new RTCPeerConnection(this.options.config);
    const peer: GroupPeer = { id, pc, stream: new MediaStream(), state: 'new' };
    this.peers.set(id, peer);
    pc.onicecandidate = event => { if (event.candidate) this.options.send(id, { kind: 'candidate', candidate: event.candidate.toJSON() }); };
    pc.ontrack = event => {
      const track = event.track;
      peer.stream.getTracks().filter(old => old.kind === track.kind && old.id !== track.id).forEach(old => peer.stream.removeTrack(old));
      if (!peer.stream.getTrackById(track.id)) peer.stream.addTrack(track);
      // A new MediaStream object makes <video> / <audio> pick up the change.
      peer.stream = new MediaStream(peer.stream.getTracks());
      track.onmute = () => this.options.onChange();
      track.onunmute = () => this.options.onChange();
      this.options.onChange();
    };
    pc.onconnectionstatechange = () => {
      peer.state = pc.connectionState;
      // A dropped link gets one ICE restart from the side that made the offer.
      if (pc.connectionState === 'failed' && (pc as RTCPeerConnection & { _offerer?: boolean })._offerer) void this.offer(id, true);
      this.options.onChange();
    };
    return peer;
  }

  private attachLocal(pc: RTCPeerConnection) {
    const { audio, video } = this.options.getLocal();
    const { audio: audioSlot, video: videoSlot } = slots(pc);
    if (audioSlot) { audioSlot.direction = 'sendrecv'; void audioSlot.sender.replaceTrack(audio).catch(() => {}); }
    if (videoSlot) {
      videoSlot.direction = 'sendrecv';
      void videoSlot.sender.replaceTrack(video).catch(() => {});
      const params = videoSlot.sender.getParameters();
      if (params.encodings?.length) {
        params.encodings[0].maxBitrate = GROUP_VIDEO_BITRATE;
        void videoSlot.sender.setParameters(params).catch(() => {});
      }
    }
  }

  /** I joined: call everyone who was already in the room. */
  async offer(id: string, iceRestart = false) {
    if (this.closed) return;
    let peer = this.peers.get(id);
    if (!peer) {
      peer = this.create(id);
      peer.pc.addTransceiver('audio', { direction: 'sendrecv' });
      peer.pc.addTransceiver('video', { direction: 'sendrecv' });
      (peer.pc as RTCPeerConnection & { _offerer?: boolean })._offerer = true;
      this.attachLocal(peer.pc);
    }
    const pc = peer.pc;
    if (pc.signalingState !== 'stable') return;
    const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
    await pc.setLocalDescription(offer);
    this.options.send(id, { kind: 'offer', sdp: offer.sdp || '' });
  }

  async handle(from: string, signal: Signal) {
    if (this.closed) return;
    if (signal.kind === 'offer') {
      const peer = this.peers.get(from) || this.create(from);
      const pc = peer.pc;
      await pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
      this.attachLocal(pc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.options.send(from, { kind: 'answer', sdp: answer.sdp || '' });
      await this.flushCandidates(from);
      return;
    }
    const peer = this.peers.get(from);
    if (signal.kind === 'answer') {
      if (!peer || peer.pc.signalingState !== 'have-local-offer') return;
      await peer.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
      await this.flushCandidates(from);
      return;
    }
    if (!peer || !peer.pc.remoteDescription) {
      const list = this.pendingCandidates.get(from) || [];
      list.push(signal.candidate);
      this.pendingCandidates.set(from, list);
      return;
    }
    await peer.pc.addIceCandidate(signal.candidate).catch(() => {});
  }

  private async flushCandidates(id: string) {
    const peer = this.peers.get(id);
    const list = this.pendingCandidates.get(id);
    if (!peer || !list) return;
    this.pendingCandidates.delete(id);
    for (const candidate of list) await peer.pc.addIceCandidate(candidate).catch(() => {});
  }

  /** Camera on / off / flipped, or mic changed: swap the track on every connection. */
  updateLocalTracks() {
    const { audio, video } = this.options.getLocal();
    for (const peer of this.peers.values()) {
      const { audio: audioSlot, video: videoSlot } = slots(peer.pc);
      if (audioSlot) void audioSlot.sender.replaceTrack(audio).catch(() => {});
      if (videoSlot) void videoSlot.sender.replaceTrack(video).catch(() => {});
    }
  }

  drop(id: string) {
    const peer = this.peers.get(id);
    if (!peer) return;
    peer.pc.onconnectionstatechange = null;
    peer.pc.ontrack = null;
    peer.pc.onicecandidate = null;
    peer.pc.close();
    this.peers.delete(id);
    this.pendingCandidates.delete(id);
    this.options.onChange();
  }

  close() {
    this.closed = true;
    for (const id of [...this.peers.keys()]) this.drop(id);
  }
}

export type { Signal as GroupSignal };
