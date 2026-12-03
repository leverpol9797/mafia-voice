import type { Codec } from './audio.js';

export interface Member {
  id: string;
  name: string;
  seat: number;
  token: string;
  connected: boolean;
  joinedAt: number;
  muted: boolean;
  banned: boolean;
  lastDisconnectAt?: number;
}

export interface Client {
  id: string;
  role: 'narrator' | 'player';
  playerId: string | null;
  name: string;
  ws: import('ws').WebSocket;
  ip: string;
  connectedAt: number;
  lastAudioAt: number;
  audioCount: number;
  audioWindowStart: number;
  codec: Codec;
  audioReady: boolean;
  rtt: number;
}

export interface TimerState {
  endsAt: number;
  kind: string;
}

export interface PrivateState {
  active: boolean;
  targets: string[];
}

export interface RoomSnapshot {
  code: string;
  narratorToken: string;
  createdAt: number;
  locked: boolean;
  members: Member[];
  gameState: unknown | null;
  rolesOverride: string[] | null;
  settingsOverride: Record<string, unknown> | null;
  privateState: PrivateState;
  revealRoles: boolean;
  paused: boolean;
}
