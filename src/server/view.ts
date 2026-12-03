import type { Game } from '../engine/game.js';
import type { RoleId, Settings } from '../engine/types.js';
import { ROLES, defaultSettings, presetFor, validateRoleList } from '../engine/roles.js';
import { channelFor, type RoutingView } from './audio.js';
import type { Member, PrivateState, TimerState } from './types.js';

export interface ViewSource {
  code: string;
  locked: boolean;
  paused: boolean;
  revealRoles: boolean;
  game: Game | null;
  members: Map<string, Member>;
  timer: TimerState | null;
  privateState: PrivateState;
  narratorOnline: boolean;
  rolesOverride: RoleId[] | null;
  settingsOverride: Partial<Settings> | null;
  selectedPlayerIds?: string[] | null;
}

export interface Viewer {
  id: string;
  role: 'narrator' | 'player';
  playerId: string | null;
  rtt: number;
  codec: string;
  audioReady: boolean;
}

export const NARRATOR_ID = 'narrator';

export function routingView(
  game: Game,
  privateState: PrivateState,
): RoutingView {
  return {
    phase: game.state.phase,
    nightStep: game.state.nightStep,
    speakingId: game.state.speakingId,
    challengerId: game.state.challengerId,
    spotlightId: game.state.spotlightId,
    privateActive: privateState.active,
    privateTargets: privateState.targets,
    deadChannel: game.state.settings.deadChannel,
    narratorId: NARRATOR_ID,
    players: game.state.players.map((p) => ({
      id: p.id,
      alive: p.alive,
      mafia: game.isMafia(p),
    })),
  };
}

export function viewerChannel(src: ViewSource, viewer: Viewer): string {
  if (!src.game) return 'none';
  if (viewer.role === 'narrator') {
    if (src.paused) return 'none';
    return src.privateState.active ? 'private' : 'public';
  }
  if (!viewer.playerId) return 'none';
  if (src.paused) return 'none';
  return channelFor(routingView(src.game, src.privateState), viewer.playerId);
}

function lobbyView(src: ViewSource, viewer: Viewer): Record<string, unknown> {
  const allMembers = [...src.members.values()].sort((a, b) => a.seat - b.seat);
  const selectedIds = src.selectedPlayerIds ?? null;
  const members = selectedIds === null ? allMembers : allMembers.filter((m) => selectedIds.includes(m.id));
  const roles = src.rolesOverride ?? presetFor(members.length);
  const validation = validateRoleList(roles, members.length);
  const isNarrator = viewer.role === 'narrator';
  return {
    t: 'state',
    phase: 'lobby',
    code: src.code,
    locked: src.locked,
    paused: false,
    narratorOnline: src.narratorOnline,
    players: allMembers.map((m) => ({
      id: m.id,
      seat: m.seat,
      name: m.name,
      alive: true,
      connected: m.connected,
      muted: m.muted,
      speaking: false,
    })),
    selectedPlayerIds: selectedIds,
    you: {
      isNarrator,
      id: viewer.id,
      playerId: viewer.playerId,
      name: members.find((m) => m.id === viewer.playerId)?.name ?? (isNarrator ? 'راوی' : ''),
      seat: members.find((m) => m.id === viewer.playerId)?.seat ?? null,
      alive: true,
      rtt: viewer.rtt,
      codec: viewer.codec,
      audioReady: viewer.audioReady,
    },
    canStart: members.length >= 4 && validation.errors.length === 0,
    rolesPreview: isNarrator ? roles : undefined,
    roleNames: isNarrator
      ? roles.map((r) => ({ id: r, name: ROLES[r].nameFa, team: ROLES[r].team }))
      : undefined,
    validation: isNarrator ? validation : undefined,
    settings: isNarrator ? { ...defaultSettings(members.length), ...(src.settingsOverride ?? {}) } : undefined,
  };
}

export function buildView(src: ViewSource, viewer: Viewer): Record<string, unknown> {
  if (!src.game) return lobbyView(src, viewer);
  const g = src.game;
  const s = g.state;
  const settings = s.settings;
  const isNarrator = viewer.role === 'narrator';
  const me = viewer.playerId ? g.byId(viewer.playerId) : undefined;
  const channel = viewerChannel(src, viewer);
  const canSpeak = channel !== 'none';

  const speakQueue = s.phase === 'day' ? g.speechOrder().map((p) => p.id) : [];
  const counts = s.phase === 'voting' || s.phase === 'defense' || s.phase === 'final_vote' ? g.tally().counts : null;

  const players = s.players.map((p) => {
    const isMe = p.id === viewer.playerId;
    const showRole = isNarrator || src.revealRoles || s.phase === 'ended';
    return {
      id: p.id,
      seat: p.seat,
      name: p.name,
      alive: p.alive,
      connected: p.connected,
      muted: src.members.get(p.id)?.muted ?? false,
      speaking:
        s.speakingId === p.id || s.challengerId === p.id || s.spotlightId === p.id,
      you: isMe,
      role: showRole || isMe ? p.role : undefined,
      roleName: showRole || isMe ? ROLES[p.role].nameFa : undefined,
      negotiated: isNarrator ? p.negotiated : undefined,
      armor: isNarrator ? p.armor : undefined,
      bullet: isNarrator ? p.bullet : undefined,
      dead: !p.alive,
      deathPhase: p.deathPhase,
      revealedArmored: p.revealedArmored || undefined,
    };
  });

  const publicInfo: Record<string, unknown> = {
    threshold: settings.thresholdPublic || isNarrator ? g.threshold() : null,
    thresholdMode: settings.thresholdMode,
    voteVisibility: settings.voteVisibility,
    candidates: s.vote.candidates,
    voteCounts:
      s.phase === 'voting' || s.phase === 'defense' || s.phase === 'final_vote'
        ? settings.voteVisibility === 'none' && !isNarrator
          ? null
          : counts
        : null,
    inspection: {
      enabled: settings.inspectionEnabled,
      quotaLeft: Math.max(0, settings.inspectionQuota - s.inspection.quotaUsed),
      quotaTotal: settings.inspectionQuota,
      windowOpen: s.inspection.windowOpen,
      requestCount: s.inspection.requests.length,
      reached: g.inspectionReachedThreshold(),
      threshold: settings.inspectionThreshold,
      thresholdMode: settings.inspectionThresholdMode,
      showRequesters: settings.inspectionShowRequesters || isNarrator,
      requests:
        settings.inspectionShowRequesters || isNarrator ? s.inspection.requests : undefined,
      lastResult: s.inspection.lastResult,
      iRequested: viewer.playerId ? s.inspection.requests.includes(viewer.playerId) : false,
    },
    speech: {
      speakingId: s.speakingId,
      challengerId: s.challengerId,
      spotlightId: s.spotlightId,
      queue: speakQueue,
      index: s.speechIndex,
      challenges: s.challengeRequests,
    },
    nightReport:
      s.lastNightResult && s.phase !== 'night'
        ? {
          silent: s.lastNightResult.silent,
          deaths: s.lastNightResult.deaths,
          sniperSuccess: s.lastNightResult.sniper?.outcome === 'mafia_killed',
          night: s.lastNightResult.night,
        }
      : null,
    winner: s.winner,
  };

  const you: Record<string, unknown> = {
    isNarrator,
    id: viewer.id,
    playerId: viewer.playerId,
    name: me?.name ?? (isNarrator ? 'راوی' : ''),
    seat: me?.seat ?? null,
    alive: me?.alive ?? true,
    role: me ? me.role : undefined,
    roleName: me ? ROLES[me.role].nameFa : undefined,
    roleDesc: me ? ROLES[me.role].descFa : undefined,
    team: me ? (g.isMafia(me) ? 'mafia' : 'citizen') : undefined,
    teammates: me && g.isMafia(me) ? s.players.filter((p) => g.isMafia(p)).map((p) => p.id) : undefined,
    negotiated: me?.negotiated,
    armor: me?.armor,
    bullet: me?.bullet,
    canSpeak,
    channel,
    muted: viewer.playerId ? (src.members.get(viewer.playerId)?.muted ?? false) : false,
    rtt: viewer.rtt,
    codec: viewer.codec,
    audioReady: viewer.audioReady,
    privateResult: undefined as unknown,
    nightTurn: false,
  };

  if (me && s.phase === 'night') {
    if (s.nightStep === 'mafia' && g.isMafia(me)) you.nightTurn = true;
    else if (s.nightStep === me.role) you.nightTurn = true;
    else if (s.nightStep === 'reporter' && me.role === 'reporter') {
      you.nightTurn = g.reporterWakesThisNight();
    }
  }

  if (me && s.lastNightResult) {
    const nr = s.lastNightResult;
    if (me.role === 'detective' && nr.detectiveResult) {
      you.privateResult = { kind: 'detective', ...nr.detectiveResult };
    }
    if (me.role === 'reporter' && nr.reporterResult) {
      you.privateResult = { kind: 'reporter', ...nr.reporterResult };
    }
    if (me.role === 'doctor' && nr.mafiaKill) {
      you.privateResult = {
        kind: 'doctor',
        saved: nr.mafiaKill.blocked === 'heal' ? nr.mafiaKill.targetId : null,
      };
    }
  }

  const out: Record<string, unknown> = {
    t: 'state',
    phase: s.phase,
    nightStep: isNarrator ? s.nightStep : undefined,
    day: s.day,
    night: s.night,
    code: src.code,
    locked: src.locked,
    paused: src.paused,
    narratorOnline: src.narratorOnline,
    startedAt: s.startedAt,
    phaseStartedAt: s.phaseStartedAt,
    timer: src.timer ? { endsAt: src.timer.endsAt, kind: src.timer.kind, remainingMs: Math.max(0, src.timer.endsAt - Date.now()) } : null,
    players,
    you,
    public: publicInfo,
    settings: isNarrator ? settings : undefined,
    winner: s.winner,
  };

  if (isNarrator) {
    out.god = {
      roles: s.players.map((p) => ({
        id: p.id,
        seat: p.seat,
        name: p.name,
        role: p.role,
        roleName: ROLES[p.role].nameFa,
        team: g.isMafia(p) ? 'mafia' : 'citizen',
        negotiated: p.negotiated,
        armor: p.armor,
        bullet: p.bullet,
        alive: p.alive,
      })),
      nightActions: s.nightActions,
      votes: s.vote.votes,
      finalVotes: s.vote.finalVotes,
      candidates: s.vote.candidates,
      threshold: g.threshold(),
      mafiaAlive: g.mafiaAlive().length,
      citizensAlive: g.citizensAlive().length,
      inspection: s.inspection,
      negotiationUsedNight: s.negotiationUsedNight,
      reporterWakes: g.reporterWakesThisNight(),
      cycleEliminated: s.cycleEliminated,
      lastNightResult: s.lastNightResult,
      events: s.events.slice(-40),
      wakeList: g.nightWakeList(),
      defenseQueue: s.defenseQueue,
      defenseIndex: s.defenseIndex,
      privateTargets: src.privateState.targets,
      privateActive: src.privateState.active,
    };
  }

  return out;
}
