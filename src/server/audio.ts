import type { NightStep, Phase } from '../engine/types.js';

export type Codec = 'opus' | 'pcm16';

export const MAGIC = 0xa1;
export const HEADER_SIZE = 10;
export const MAX_FRAME = 1400;

export interface AudioFrame {
  codec: Codec;
  seat: number;
  flags: number;
  seq: number;
  ts: number;
  payload: Buffer;
}

export function decodeFrame(buf: Buffer): AudioFrame | null {
  if (buf.length < HEADER_SIZE || buf.length > MAX_FRAME) return null;
  if (buf[0] !== MAGIC) return null;
  const codec = buf[1] === 1 ? 'opus' : buf[1] === 2 ? 'pcm16' : null;
  if (!codec) return null;
  return {
    codec,
    seat: buf[2],
    flags: buf[3],
    seq: buf.readUInt16BE(4),
    ts: buf.readUInt32BE(6),
    payload: buf.subarray(HEADER_SIZE),
  };
}

export function encodeFrame(f: AudioFrame): Buffer {
  const out = Buffer.allocUnsafe(HEADER_SIZE + f.payload.length);
  out[0] = MAGIC;
  out[1] = f.codec === 'opus' ? 1 : 2;
  out[2] = f.seat & 0xff;
  out[3] = f.flags & 0xff;
  out.writeUInt16BE(f.seq & 0xffff, 4);
  out.writeUInt32BE(f.ts >>> 0, 6);
  f.payload.copy(out, HEADER_SIZE);
  return out;
}

export type Channel = 'public' | 'night' | 'mafia' | 'dead' | 'private' | 'none';

export interface RoutingPeer {
  id: string;
  alive: boolean;
  mafia: boolean;
}

export interface RoutingView {
  phase: Phase;
  nightStep: NightStep;
  speakingId: string | null;
  challengerId: string | null;
  spotlightId: string | null;
  privateActive: boolean;
  privateTargets: string[];
  deadChannel: boolean;
  narratorId: string;
  players: RoutingPeer[];
}

/**
 * کانالی که این گوینده مجاز است در آن صحبت کند.
 * اگر 'none' باشد، فریم‌های او در سرور دور ریخته می‌شوند (ضدتقلب سمت سرور).
 */
export function channelFor(view: RoutingView, peerId: string): Channel {
  if (peerId === view.narratorId) return view.privateActive ? 'private' : 'public';
  const peer = view.players.find((p) => p.id === peerId);
  if (!peer) return 'none';

  // کانال خصوصی راوی ↔ هدف(ها) دوطرفه است
  if (view.privateActive && view.privateTargets.includes(peerId)) return 'private';

  if (!peer.alive) {
    if (!view.deadChannel) return 'none';
    return 'dead';
  }

  if (view.phase === 'ended') return 'public';

  if (view.phase === 'night') {
    if (view.nightStep === 'mafia' && peer.mafia) return 'mafia';
    return 'none';
  }

  if (view.phase === 'day' || view.phase === 'morning') {
    if (view.speakingId === peerId) return 'public';
    if (view.challengerId === peerId) return 'public';
    return 'none';
  }

  if (view.phase === 'defense' || view.phase === 'last_words') {
    if (view.spotlightId === peerId) return 'public';
    return 'none';
  }

  return 'none';
}

export function canHear(
  view: RoutingView,
  listenerId: string,
  speakerId: string,
  channel: Channel,
): boolean {
  if (listenerId === speakerId) return false;
  if (listenerId === view.narratorId) return channel !== 'none';
  if (channel === 'none') return false;
  if (channel === 'public' || channel === 'night') return true;
  if (channel === 'private') return view.privateTargets.includes(listenerId);
  const listener = view.players.find((p) => p.id === listenerId);
  if (!listener) return false;
  if (channel === 'mafia') return listener.mafia;
  if (channel === 'dead') return !listener.alive;
  return false;
}
