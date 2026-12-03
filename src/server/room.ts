import type { WebSocket } from 'ws';
import { createHash } from 'node:crypto';
import { Game } from '../engine/game.js';
import { ROLES, defaultSettings, presetFor, validateRoleList } from '../engine/roles.js';
import type { RoleId, Settings } from '../engine/types.js';
import { buildView, routingView, NARRATOR_ID, type ViewSource, type Viewer } from './view.js';
import { canHear, channelFor, decodeFrame, encodeFrame } from './audio.js';
import type { Client, Member, PrivateState, RoomSnapshot, TimerState } from './types.js';
import { shortId, token as randomToken } from './ids.js';
import type { ClientMessage } from './protocol.js';

const MAX_BUFFERED = 256 * 1024;
const AUDIO_RATE_PER_SEC = 100;
const MAX_MEMBERS_HARD = Number(process.env.MAX_PLAYERS_HARD || 15);
const SESSION_TTL_MS = Number(process.env.SESSION_TTL_MS || 90_000); // مدت اعتبار توکن بازیکن برای reconnect (ms)
const DISCONNECT_GRACE_MS = Number(process.env.DISCONNECT_GRACE_MS || 3000); // مهلت قبل از اعلام «قطع» (ms) تا reconnect فرصت داشته باشد

const BAD_WORDS = [
  'کص', 'کیر', 'کس', 'جنده', 'حرومزاده', 'حروم', 'مادرقحبه', 'قحبه', 'بی‌شرف', 'بی شرف',
  'fuck', 'shit', 'bitch', 'asshole', 'cunt', 'dick',
];

function hashIp(ip: string): string {
  return createHash('sha256').update(ip).digest('hex');
}

export function sanitizeName(raw: string): string {
  const cleaned = raw.replace(/[\u200c\u200f\u200e]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
  const lower = cleaned.toLowerCase();
  if (BAD_WORDS.some((w) => lower.includes(w))) return 'بازیکن';
  return cleaned || 'بازیکن';
}

function mergeSettings(base: Settings, patch: Record<string, unknown> | undefined | null): Settings {
  const out = { ...base };
  if (!patch) return out;
  const keys = Object.keys(defaultSettings()) as (keyof Settings)[];
  for (const k of keys) {
    if (!(k in patch)) continue;
    const v = patch[k];
    const cur = out[k];
    if (typeof cur === 'number' && typeof v === 'number' && Number.isFinite(v)) {
      (out as Record<string, unknown>)[k] = v;
    } else if (typeof cur === 'boolean' && typeof v === 'boolean') {
      (out as Record<string, unknown>)[k] = v;
    } else if (typeof cur === 'string' && typeof v === 'string') {
      (out as Record<string, unknown>)[k] = v;
    }
  }
  out.maxPlayers = Math.min(MAX_MEMBERS_HARD, Math.max(4, out.maxPlayers));
  return out;
}

export interface JoinResult {
  ok: boolean;
  error?: string;
  token?: string;
  playerId?: string;
  seat?: number;
  code?: string;
}

export class Room {
  code: string;
  narratorToken: string;
  createdAt: number;
  locked = false;
  paused = false;
  revealRoles = false;
  members = new Map<string, Member>();
  clients = new Map<string, Client>();
  narrator: Client | null = null;
  game: Game | null = null;
  timer: TimerState | null = null;
  privateState: PrivateState = { active: false, targets: [] };
  rolesOverride: RoleId[] | null = null;
  settingsOverride: Partial<Settings> | null = null;
  reports: { at: number; reporterId: string; targetId: string; reason: string }[] = [];
  bannedIps = new Set<string>(); // best-effort: IP هش‌شده، فقط حافظه
  selectedPlayerIds: string[] | null = null; // زیرمجموعه‌ی انتخاب‌شده توسط راوی (null = همه)
  lastActivity = Date.now();
  dirty = false;
  onDirty: (() => void) | null = null;
  private lastGameSnapshot: string | null = null;

  constructor(code: string, narratorToken: string, now = Date.now()) {
    this.code = code;
    this.narratorToken = narratorToken;
    this.createdAt = now;
  }

  get narratorOnline(): boolean {
    return !!this.narrator && this.narrator.ws.readyState === 1;
  }

  get viewSource(): ViewSource {
    return {
      code: this.code,
      locked: this.locked,
      paused: this.paused,
      revealRoles: this.revealRoles,
      game: this.game,
      members: this.members,
      timer: this.timer,
      privateState: this.privateState,
      narratorOnline: this.narratorOnline,
      rolesOverride: this.rolesOverride,
      settingsOverride: this.settingsOverride,
      selectedPlayerIds: this.selectedPlayerIds,
    };
  }

  effectiveMembers(): Member[] {
    const all = [...this.members.values()].sort((a, b) => a.seat - b.seat);
    if (this.selectedPlayerIds === null) return all;
    const sel = new Set(this.selectedPlayerIds);
    return all.filter((m) => sel.has(m.id));
  }

  touch(): void {
    this.lastActivity = Date.now();
    this.dirty = true;
    this.onDirty?.();
  }

  // ---------- connections ----------

  joinNarrator(ws: WebSocket, token: string, ip: string): { ok: boolean; error?: string } {
    if (token !== this.narratorToken) return { ok: false, error: 'توکن راوی نامعتبر است.' };
    if (this.narrator && this.narrator.ws.readyState === 1) {
      try {
        this.narrator.ws.close(4001, 'replaced');
      } catch {
        /* ignore */
      }
    }
    const client: Client = {
      id: NARRATOR_ID,
      role: 'narrator',
      playerId: null,
      name: 'راوی',
      ws,
      ip,
      connectedAt: Date.now(),
      lastAudioAt: 0,
      audioCount: 0,
      audioWindowStart: 0,
      codec: 'opus',
      audioReady: false,
      rtt: 0,
    };
    this.narrator = client;
    this.clients.set(client.id, client);
    this.send(client, { t: 'hello', role: 'narrator', code: this.code, token: this.narratorToken });
    this.touch();
    this.broadcastState();
    return { ok: true };
  }

  joinPlayer(ws: WebSocket, name: string, resumeToken: string | undefined, ip: string): JoinResult {
    let member: Member | undefined;
    if (this.bannedIps.has(hashIp(ip))) return { ok: false, error: 'شما از این اتاق مسدود شده‌اید.' };
    if (resumeToken) {
      member = [...this.members.values()].find((m) => m.token === resumeToken);
      if (member?.banned) return { ok: false, error: 'شما از این اتاق مسدود شده‌اید.' };
      if (member) {
        const active = [...this.clients.values()].some((c) => c.playerId === member!.id);
        if (!active && member.lastDisconnectAt && Date.now() - member.lastDisconnectAt > SESSION_TTL_MS) {
          return { ok: false, error: 'نشست منقضی شده است؛ دوباره با کد اتاق وارد شوید.' };
        }
      }
    }
    if (!member) {
      if (this.locked) return { ok: false, error: 'اتاق قفل است.' };
      if (this.members.size >= MAX_MEMBERS_HARD) return { ok: false, error: 'اتاق پر است.' };
      const max = this.game?.state.settings.maxPlayers ?? this.settingsOverride?.maxPlayers ?? 10;
      if (this.members.size >= max) return { ok: false, error: 'ظرفیت اتاق پر است.' };
      if (this.game) return { ok: false, error: 'بازی شروع شده است.' };
      member = {
        id: shortId(6),
        name: sanitizeName(name),
        seat: this.members.size + 1,
        token: randomToken(20),
        connected: false,
        joinedAt: Date.now(),
        muted: false,
        banned: false,
      };
      this.members.set(member.id, member);
    }

    // قطع اتصال قبلی همان عضو
    for (const c of this.clients.values()) {
      if (c.playerId === member.id) {
        try {
          c.ws.close(4002, 'replaced');
        } catch {
          /* ignore */
        }
        this.clients.delete(c.id);
      }
    }

    const client: Client = {
      id: shortId(8),
      role: 'player',
      playerId: member.id,
      name: member.name,
      ws,
      ip,
      connectedAt: Date.now(),
      lastAudioAt: 0,
      audioCount: 0,
      audioWindowStart: 0,
      codec: 'opus',
      audioReady: false,
      rtt: 0,
    };
    this.clients.set(client.id, client);
    member.connected = true;
    const p = this.game?.byId(member.id);
    if (p) p.connected = true;

    this.send(client, {
      t: 'hello',
      role: 'player',
      code: this.code,
      token: member.token,
      playerId: member.id,
      seat: member.seat,
      name: member.name,
      resumed: !!resumeToken,
    });
    this.touch();
    this.broadcastState();
    return { ok: true, token: member.token, playerId: member.id, seat: member.seat, code: this.code };
  }

  disconnect(client: Client): void {
    this.clients.delete(client.id);
    if (client.role === 'narrator') {
      if (this.narrator?.id === client.id) this.narrator = null;
    } else if (client.playerId) {
      const still = [...this.clients.values()].some((c) => c.playerId === client.playerId);
      if (!still) {
        const pid = client.playerId;
        const m = this.members.get(pid);
        if (m) m.lastDisconnectAt = Date.now(); // مهلت session برای resume
        // grace period: فوراً «قطع» اعلام نکن؛ شاید همین لحظه برگردد
        setTimeout(() => {
          const active = [...this.clients.values()].some((c) => c.playerId === pid);
          if (active) return;
          const mm = this.members.get(pid);
          if (mm) mm.connected = false;
          const p = this.game?.byId(pid);
          if (p) p.connected = false;
          this.touch();
          this.broadcastState();
        }, DISCONNECT_GRACE_MS);
      }
    }
    this.touch();
    this.broadcastState();
  }

  // ---------- messaging ----------

  send(client: Client, obj: unknown): void {
    if (client.ws.readyState !== 1) return;
    try {
      client.ws.send(JSON.stringify(obj));
    } catch {
      /* ignore */
    }
  }

  sendError(client: Client, message: string): void {
    this.send(client, { t: 'error', message });
  }

  broadcastState(): void {
    for (const client of this.clients.values()) {
      const viewer: Viewer = {
        id: client.id,
        role: client.role,
        playerId: client.playerId,
        rtt: client.rtt,
        codec: client.codec,
        audioReady: client.audioReady,
      };
      this.send(client, buildView(this.viewSource, viewer));
    }
  }

  broadcastNotice(text: string, kind = 'info'): void {
    for (const c of this.clients.values()) this.send(c, { t: 'notice', text, kind });
  }

  handleMessage(client: Client, msg: ClientMessage): void {
    this.lastActivity = Date.now();
    switch (msg.t) {
      case 'ping':
        this.send(client, { t: 'pong', ts: msg.ts, server: Date.now() });
        return;
      case 'audio.ready':
        client.audioReady = true;
        if (msg.codec) client.codec = msg.codec;
        this.broadcastState();
        return;
      case 'game.action':
        this.handlePlayerAction(client, msg.kind, msg.value);
        return;
      case 'narrator.cmd':
        if (client.role !== 'narrator') return this.sendError(client, 'دسترسی ندارید.');
        this.handleNarratorCmd(client, msg.cmd, msg.value);
        return;
      case 'settings.update':
        if (client.role !== 'narrator') return this.sendError(client, 'دسترسی ندارید.');
        this.settingsOverride = mergeSettings(
          { ...defaultSettings(this.members.size || 10), ...(this.settingsOverride ?? {}) },
          msg.settings,
        );
        if (this.game && this.game.state.phase === 'lobby') {
          this.game.state.settings = mergeSettings(this.game.state.settings, msg.settings);
        }
        this.touch();
        this.broadcastState();
        return;
      case 'report':
        this.reports.push({
          at: Date.now(),
          reporterId: client.playerId ?? 'narrator',
          targetId: msg.targetId,
          reason: msg.reason,
        });
        this.send(client, { t: 'notice', text: 'گزارش ثبت شد.', kind: 'ok' });
        if (this.narrator) this.send(this.narrator, { t: 'notice', text: 'گزارش جدید ثبت شد.', kind: 'warn' });
        return;
      default:
        return;
    }
  }

  private handlePlayerAction(client: Client, kind: string, value: unknown): void {
    if (!client.playerId) return this.sendError(client, 'ابتدا وارد بازی شوید.');
    const member = this.members.get(client.playerId);
    if (!member || member.banned) return this.sendError(client, 'دسترسی ندارید.');
    const g = this.game;
    if (!g) return this.sendError(client, 'بازی شروع نشده است.');
    const pid = client.playerId;
    const v = (value ?? {}) as Record<string, unknown>;
    let err: string | null = null;

    switch (kind) {
      case 'challenge.request':
        err = g.requestChallenge(pid);
        break;
      case 'inspection.request':
        err = g.requestInspection(pid);
        break;
      case 'inspection.cancel':
        g.cancelInspectionRequest(pid);
        break;
      case 'vote':
        err = g.castVote(pid, typeof v.targetId === 'string' ? v.targetId : null);
        break;
      case 'final.vote':
        err = g.castVote(pid, typeof v.targetId === 'string' ? v.targetId : null);
        break;
      case 'speech.end':
        if (g.state.speakingId !== pid) err = 'نوبت شما نیست.';
        else if (g.state.phase !== 'day') err = 'فاز روز نیست.';
        else this.advanceSpeech();
        break;
      case 'challenge.accept':
        if (g.state.speakingId !== pid) err = 'فقط سخنگو می‌تواند چالش را بپذیرد.';
        else if (typeof v.targetId !== 'string') err = 'چالش‌دهنده نامعتبر است.';
        else {
          err = g.acceptChallenge(v.targetId);
          if (!err) this.setTimer(g.state.settings.challengeSeconds, 'challenge');
        }
        break;
      case 'night.mafia':
        err = g.setMafiaTarget(typeof v.targetId === 'string' ? v.targetId : null);
        break;
      case 'night.negotiate':
        err = g.setNegotiationTarget(typeof v.targetId === 'string' ? v.targetId : null);
        break;
      case 'night.doctor':
        err = g.setDoctorTargets(Array.isArray(v.targets) ? (v.targets as string[]) : []);
        break;
      case 'night.detective':
        err = g.setDetectiveTarget(typeof v.targetId === 'string' ? v.targetId : null);
        break;
      case 'night.sniper':
        err = g.setSniperTarget(typeof v.targetId === 'string' ? v.targetId : null);
        break;
      case 'night.reporter':
        err = g.setReporterTarget(typeof v.targetId === 'string' ? v.targetId : null);
        break;
      default:
        err = 'دستور ناشناخته.';
    }

    if (err) this.sendError(client, err);
    this.touch();
    this.broadcastState();
  }

  private snapshotGame(): void {
    if (this.game) this.lastGameSnapshot = JSON.stringify(this.game.state);
  }

  private handleNarratorCmd(client: Client, cmd: string, value: unknown): void {
    const v = (value ?? {}) as Record<string, unknown>;
    const g = this.game;

    if (cmd !== 'undo') this.snapshotGame();

    switch (cmd) {
      case 'start': {
        if (g && g.state.phase !== 'lobby') return this.sendError(client, 'بازی قبلاً شروع شده است.');
        // راوی می‌تواند زیرمجموعه‌ی بازیکن‌ها را انتخاب کند
        let members = this.effectiveMembers();
        const selected = Array.isArray(v.playerIds) ? (v.playerIds as string[]) : null;
        if (selected && selected.length) {
          const sel = new Set(selected);
          members = [...this.members.values()].sort((a, b) => a.seat - b.seat).filter((m) => sel.has(m.id));
        }
        if (members.length < 4) return this.sendError(client, 'حداقل ۴ بازیکن لازم است.');
        // فهرست نقش‌های انتخاب‌شده
        const savedRoles = Array.isArray(v.roles)
          ? (v.roles as RoleId[])
          : this.rolesOverride;
        if (savedRoles && savedRoles.length !== members.length) {
          return this.sendError(client, `تعداد نقش‌های انتخاب‌شده (${savedRoles.length}) با تعداد بازیکن‌های انتخاب‌شده (${members.length}) برابر نیست.`);
        }
        const roles = savedRoles && savedRoles.length === members.length ? savedRoles : presetFor(members.length);
        const check = validateRoleList(roles, members.length);
        if (check.errors.length) return this.sendError(client, check.errors.join(' '));
        try {
          const game = Game.create({
            players: members.map((m) => ({ id: m.id, name: m.name, seat: m.seat, connected: m.connected })),
            roles,
            settings: { ...defaultSettings(members.length), ...(this.settingsOverride ?? {}) },
          });
          this.game = game;
          game.beginNight();
          this.revealRoles = false;
          this.privateState = { active: false, targets: [] };
          this.setTimer(game.state.settings.nightActionSeconds, 'night');
          this.broadcastNotice('بازی شروع شد. شب اول آغاز می‌شود.');
        } catch (e) {
          return this.sendError(client, (e as Error).message);
        }
        break;
      }
      case 'night.begin':
        if (!g) return this.sendError(client, 'بازی شروع نشده.');
        g.beginNight();
        this.setTimer(g.state.settings.nightActionSeconds, 'night');
        break;
      case 'night.step': {
        if (!g) return;
        const step = String(v.step ?? 'intro') as typeof g.state.nightStep;
        g.setNightStep(step);
        const secs =
          step === 'mafia' ? g.state.settings.mafiaDiscussionSeconds : g.state.settings.nightActionSeconds;
        this.setTimer(secs, 'night');
        break;
      }
      case 'night.action': {
        if (!g) return;
        const kind = String(v.kind ?? '');
        let err: string | null = null;
        if (kind === 'mafia') err = g.setMafiaTarget(typeof v.targetId === 'string' ? v.targetId : null);
        else if (kind === 'negotiate') err = g.setNegotiationTarget(typeof v.targetId === 'string' ? v.targetId : null);
        else if (kind === 'doctor') err = g.setDoctorTargets(Array.isArray(v.targets) ? (v.targets as string[]) : []);
        else if (kind === 'detective') err = g.setDetectiveTarget(typeof v.targetId === 'string' ? v.targetId : null);
        else if (kind === 'sniper') err = g.setSniperTarget(typeof v.targetId === 'string' ? v.targetId : null);
        else if (kind === 'reporter') err = g.setReporterTarget(typeof v.targetId === 'string' ? v.targetId : null);
        else err = 'اکشن ناشناخته.';
        if (err) return this.sendError(client, err);
        break;
      }
      case 'night.resolve':
        if (!g) return;
        g.resolveNight();
        this.clearTimer();
        break;
      case 'morning.begin':
        if (!g) return;
        g.startMorning();
        this.clearTimer();
        break;
      case 'inspection.open':
        if (!g) return;
        if (g.openInspectionWindow()) this.setTimer(g.state.settings.inspectionWindowSeconds, 'inspection');
        else this.sendError(client, 'پنجره‌ی استعلام باز نمی‌شود (سهمیه تمام یا کسی خارج نشده).');
        break;
      case 'inspection.approve': {
        if (!g) return;
        const res = g.approveInspection();
        if (!res) return this.sendError(client, 'تأیید استعلام ممکن نیست.');
        this.clearTimer();
        this.broadcastNotice(`استعلام صبح: ${res.mafia} مافیا و ${res.citizen} شهروند.`, 'ok');
        break;
      }
      case 'inspection.reject':
        if (!g) return;
        g.rejectInspection();
        this.clearTimer();
        break;
      case 'day.begin':
        if (!g) return;
        g.startDay();
        this.advanceSpeech();
        break;
      case 'day.next':
        this.advanceSpeech();
        break;
      case 'challenge.accept':
        if (!g) return;
        if (typeof v.targetId !== 'string') return;
        if (!g.acceptChallenge(v.targetId)) this.setTimer(g.state.settings.challengeSeconds, 'challenge');
        break;
      case 'challenge.end':
        if (!g) return;
        g.endChallenge();
        this.setTimer(g.state.settings.speechSeconds, 'speech');
        break;
      case 'vote.begin':
        if (!g) return;
        g.startVoting();
        this.setTimer(g.state.settings.voteSeconds, 'vote');
        break;
      case 'vote.close':
        if (!g) return;
        this.closeVotingFlow();
        break;
      case 'defense.next': {
        if (!g) return;
        const next = g.nextDefender();
        if (next) this.setTimer(g.state.settings.defenseSeconds, 'defense');
        else this.setTimer(g.state.settings.voteSeconds, 'final_vote');
        break;
      }
      case 'final.decide':
        if (!g) return;
        this.decideFlow(typeof v.targetId === 'string' ? v.targetId : null);
        break;
      case 'lastwords.end':
        if (!g) return;
        this.beginNightFlow();
        break;
      case 'mute':
        if (typeof v.playerId === 'string') {
          const m = this.members.get(v.playerId);
          if (m) m.muted = v.on !== false;
        } else if (v.on === true) {
          for (const m of this.members.values()) m.muted = true;
        } else if (v.on === false) {
          for (const m of this.members.values()) m.muted = false;
        }
        break;
      case 'kick':
        if (typeof v.playerId === 'string') this.removeMember(v.playerId, false);
        break;
      case 'ban':
        if (typeof v.playerId === 'string') this.removeMember(v.playerId, true);
        break;
      case 'lock':
        this.locked = v.on !== false;
        break;
      case 'players.select': {
        if (Array.isArray(v.playerIds)) {
          const ids = new Set([...this.members.keys()]);
          this.selectedPlayerIds = (v.playerIds as string[]).filter((id) => ids.has(id));
        } else {
          this.selectedPlayerIds = null;
        }
        break;
      }
      case 'roles.set':
        this.rolesOverride = Array.isArray(v.roles) ? (v.roles as RoleId[]) : null;
        break;
      case 'pause':
        this.paused = true;
        this.clearTimer();
        break;
      case 'resume':
        this.paused = false;
        break;
      case 'timer.set':
        if (typeof v.seconds === 'number') this.setTimer(Math.max(1, Math.min(600, v.seconds)), 'manual');
        break;
      case 'timer.clear':
        this.clearTimer();
        break;
      case 'private':
        this.privateState = {
          active: v.on !== false,
          targets: Array.isArray(v.targets) ? (v.targets as string[]) : [],
        };
        break;
      case 'undo':
        if (this.lastGameSnapshot) {
          try {
            this.game = Game.fromState(JSON.parse(this.lastGameSnapshot));
            this.lastGameSnapshot = null;
            this.broadcastNotice('آخرین اقدام برگردانده شد.', 'warn');
          } catch {
            this.sendError(client, 'بازگردانی ممکن نشد.');
          }
        }
        break;
      case 'end':
        if (!g) return;
        g.endGame();
        this.revealRoles = true;
        this.clearTimer();
        break;
      case 'reveal':
        this.revealRoles = v.on !== false;
        break;
      default:
        return this.sendError(client, 'دستور ناشناخته.');
    }

    this.touch();
    this.broadcastState();
  }

  // ---------- flow ----------

  private beginNightFlow(): void {
    const g = this.game;
    if (!g) return;
    g.beginNight();
    this.setTimer(g.state.settings.nightActionSeconds, 'night');
  }

  private advanceSpeech(): void {
    const g = this.game;
    if (!g) return;
    const next = g.nextSpeaker();
    if (next) this.setTimer(g.state.settings.speechSeconds, 'speech');
    else {
      g.startVoting();
      this.setTimer(g.state.settings.voteSeconds, 'vote');
    }
  }

  private closeVotingFlow(): void {
    const g = this.game;
    if (!g) return;
    const res = g.closeVoting();
    if (g.state.phase === 'defense') {
      this.setTimer(g.state.settings.defenseSeconds, 'defense');
    } else {
      this.beginNightFlow();
    }
    void res;
  }

  private decideFlow(targetId: string | null): void {
    const g = this.game;
    if (!g) return;
    const outcome = g.decideEjection(targetId);
    if (outcome === 'ejected') {
      this.setTimer(g.state.settings.lastWordsSeconds, 'last_words');
    } else {
      if (g.state.settings.autoMode) this.beginNightFlow();
      else {
        g.state.phase = 'day';
        this.clearTimer();
      }
    }
  }

  // ---------- timers ----------

  setTimer(seconds: number, kind: string): void {
    this.timer = { endsAt: Date.now() + seconds * 1000, kind };
    this.touch();
  }

  clearTimer(): void {
    this.timer = null;
    this.touch();
  }

  tick(now: number): void {
    if (!this.timer) return;
    if (now < this.timer.endsAt) return;
    const kind = this.timer.kind;
    const g = this.game;
    this.timer = null;
    if (!g || this.paused) return;
    if (!g.state.settings.autoMode) {
      this.broadcastState();
      return;
    }

    switch (kind) {
      case 'speech':
        this.advanceSpeech();
        break;
      case 'challenge':
        g.endChallenge();
        this.setTimer(g.state.settings.speechSeconds, 'speech');
        break;
      case 'defense': {
        const next = g.nextDefender();
        if (next) this.setTimer(g.state.settings.defenseSeconds, 'defense');
        else this.setTimer(g.state.settings.voteSeconds, 'final_vote');
        break;
      }
      case 'last_words':
        this.beginNightFlow();
        break;
      case 'vote':
        this.closeVotingFlow();
        break;
      case 'inspection':
        g.rejectInspection();
        break;
      case 'final_vote':
        if (this.narrator) {
          this.send(this.narrator, {
            t: 'notice',
            text: 'رأی نهایی تمام شد؛ منتظر تصمیم راوی.',
            kind: 'warn',
          });
        }
        break;
      default:
        break;
    }
    this.broadcastState();
  }

  // ---------- membership ----------

  removeMember(playerId: string, ban: boolean): void {
    const m = this.members.get(playerId);
    if (!m) return;
    if (ban) {
      m.banned = true;
      // best-effort: IPهای در حال اتصال این بازیکن را (هش‌شده) هم مسدود کن
      for (const c of this.clients.values()) {
        if (c.playerId === playerId) this.bannedIps.add(hashIp(c.ip));
      }
    }
    for (const c of [...this.clients.values()]) {
      if (c.playerId === playerId) {
        try {
          c.ws.close(4003, ban ? 'banned' : 'kicked');
        } catch {
          /* ignore */
        }
        this.clients.delete(c.id);
      }
    }
    if (this.game) {
      const p = this.game.byId(playerId);
      if (p) p.connected = false;
    } else {
      this.members.delete(playerId);
    }
    this.touch();
    this.broadcastState();
  }

  // ---------- audio ----------

  handleAudio(client: Client, buf: Buffer): void {
    if (!this.game) return;
    if (this.paused) return;
    const now = Date.now();
    if (now - client.audioWindowStart > 1000) {
      client.audioWindowStart = now;
      client.audioCount = 0;
    }
    client.audioCount++;
    if (client.audioCount > AUDIO_RATE_PER_SEC) return;

    const speakerId = client.role === 'narrator' ? NARRATOR_ID : client.playerId;
    if (!speakerId) return;
    if (client.role === 'player' && this.members.get(speakerId)?.muted) return;

    const frame = decodeFrame(buf);
    if (!frame || frame.payload.length === 0) return;

    const rv = routingView(this.game, this.privateState);
    const channel = channelFor(rv, speakerId);
    if (channel === 'none') return;

    const seat = this.game.byId(speakerId)?.seat ?? 0;
    const out = encodeFrame({ ...frame, seat });

    for (const listener of this.clients.values()) {
      const lid = listener.role === 'narrator' ? NARRATOR_ID : listener.playerId;
      if (!lid) continue;
      if (!canHear(rv, lid, speakerId, channel)) continue;
      if (listener.ws.readyState !== 1) continue;
      if (listener.ws.bufferedAmount > MAX_BUFFERED) continue;
      try {
        listener.ws.send(out);
      } catch {
        /* ignore */
      }
    }
  }

  // ---------- snapshot ----------

  snapshot(): RoomSnapshot {
    return {
      code: this.code,
      narratorToken: this.narratorToken,
      createdAt: this.createdAt,
      locked: this.locked,
      members: [...this.members.values()],
      gameState: this.game ? this.game.state : null,
      rolesOverride: this.rolesOverride,
      settingsOverride: this.settingsOverride as Record<string, unknown> | null,
      privateState: this.privateState,
      revealRoles: this.revealRoles,
      paused: this.paused,
    };
  }

  static fromSnapshot(snap: RoomSnapshot): Room {
    const room = new Room(snap.code, snap.narratorToken, snap.createdAt);
    room.locked = snap.locked;
    room.members = new Map(snap.members.map((m) => [m.id, { ...m, connected: false, lastDisconnectAt: undefined }]));
    room.rolesOverride = (snap.rolesOverride as RoleId[] | null) ?? null;
    room.settingsOverride = (snap.settingsOverride as Partial<Settings> | null) ?? null;
    room.privateState = snap.privateState ?? { active: false, targets: [] };
    room.revealRoles = snap.revealRoles ?? false;
    room.paused = snap.paused ?? false;
    if (snap.gameState) {
      try {
        room.game = Game.fromState(snap.gameState as never);
        for (const p of room.game.state.players) p.connected = false;
      } catch {
        room.game = null;
      }
    }
    return room;
  }

  stats() {
    return {
      code: this.code,
      players: this.members.size,
      connected: [...this.clients.values()].filter((c) => c.ws.readyState === 1).length,
      phase: this.game?.state.phase ?? 'lobby',
      day: this.game?.state.day ?? 0,
      narratorOnline: this.narratorOnline,
    };
  }
}

export { ROLES, defaultSettings };
