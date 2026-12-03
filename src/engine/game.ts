import type {
  GameEvent,
  GameState,
  MafiaKillResult,
  NightResult,
  Player,
  RoleId,
  Settings,
  Team,
  VoteState,
} from './types.js';
import {
  NIGHT_WAKE_ORDER,
  ROLES,
  defaultSettings,
  presetFor,
  shuffle,
  validateRoleList,
} from './roles.js';

export interface CreateOptions {
  players: { id: string; name: string; seat: number; connected?: boolean }[];
  settings?: Partial<Settings>;
  roles?: RoleId[];
  rng?: () => number;
  now?: number;
}

function emptyVote(day: number): VoteState {
  return {
    day,
    votes: {},
    candidates: [],
    finalVotes: {},
    ejected: null,
    decided: false,
    ejectionOutcome: null,
  };
}

/**
 * موتور بازی مافیا.
 *
 * قواعد کلیدی که در همین فایل اعمال می‌شوند:
 *  - ترتیب حل‌وفصل شب: مذاکره ← تیر تک‌تیرانداز ← تیر مافیا ← استعلام‌ها
 *  - آستانه‌ی دفاعیه = تعداد مافیاهای زنده + ۱
 *  - رئیس مافیا برای کارآگاه منفی است
 *  - تیر تک‌تیرانداز به رئیس: هیچ‌کس خارج نمی‌شود و اعلامی ندارد
 *  - زره‌پوش: تیر شبانه بی‌اثر، زره فقط با رأی می‌شکند
 */
export class Game {
  state: GameState;

  constructor(state: GameState) {
    this.state = state;
  }

  static create(opts: CreateOptions): Game {
    const now = opts.now ?? Date.now();
    const settings: Settings = { ...defaultSettings(opts.players.length), ...(opts.settings ?? {}) };
    const count = opts.players.length;
    if (count < 4) throw new Error('حداقل ۴ بازیکن لازم است.');
    if (count > 15) throw new Error('حداکثر ۱۵ بازیکن مجاز است.');

    const roles = opts.roles ? [...opts.roles] : presetFor(count);
    const check = validateRoleList(roles, count);
    if (check.errors.length) throw new Error(check.errors.join(' '));

    const shuffled = shuffle(roles, opts.rng ?? Math.random);
    const sorted = [...opts.players].sort((a, b) => a.seat - b.seat);

    const players: Player[] = sorted.map((p, i) => {
      const role = shuffled[i] as RoleId;
      return {
        id: p.id,
        seat: p.seat,
        name: p.name,
        role,
        originalRole: role,
        alive: true,
        connected: p.connected ?? false,
        joinedAt: now,
        negotiated: false,
        armor: role === 'armored',
        bullet: role === 'sniper' && settings.sniperBullets > 0,
        selfHealNights: [],
        revealedArmored: false,
      };
    });

    const state: GameState = {
      phase: 'lobby',
      nightStep: 'intro',
      day: 1,
      night: 0,
      players,
      settings,
      nightActions: {
        night: 0,
        mafiaTarget: null,
        negotiateTarget: null,
        doctorTargets: [],
        detectiveTarget: null,
        sniperTarget: null,
        reporterTarget: null,
      },
      negotiationUsedNight: null,
      lastNightResult: null,
      vote: emptyVote(1),
      inspection: { quotaUsed: 0, windowOpen: false, requests: [], approved: false, lastResult: null },
      events: [],
      winner: null,
      cycleEliminated: [],
      startedAt: now,
      phaseStartedAt: now,
      speechIndex: -1,
      challengesThisSpeech: 0,
      challengesToday: {},
      speakingId: null,
      challengerId: null,
      defenseQueue: [],
      defenseIndex: -1,
      spotlightId: null,
      challengeRequests: [],
      lastAction: null,
    };

    const game = new Game(state);
    game.log('game.created', { players: count });
    return game;
  }

  static fromState(state: GameState): Game {
    return new Game(state);
  }

  // ---------- accessors ----------

  get players(): Player[] {
    return this.state.players;
  }

  get alive(): Player[] {
    return this.state.players.filter((p) => p.alive);
  }

  get dead(): Player[] {
    return this.state.players.filter((p) => !p.alive);
  }

  byId(id: string | null | undefined): Player | undefined {
    if (!id) return undefined;
    return this.state.players.find((p) => p.id === id);
  }

  bySeat(seat: number): Player | undefined {
    return this.state.players.find((p) => p.seat === seat);
  }

  isMafia(p: Player | undefined | null): boolean {
    if (!p) return false;
    return ROLES[p.role].team === 'mafia' || p.negotiated;
  }

  mafiaAlive(): Player[] {
    return this.alive.filter((p) => this.isMafia(p));
  }

  citizensAlive(): Player[] {
    return this.alive.filter((p) => !this.isMafia(p));
  }

  /** آستانه‌ی دفاعیه */
  threshold(): number {
    const s = this.state.settings;
    if (s.thresholdMode === 'auto') return this.mafiaAlive().length + 1;
    return Math.max(1, s.fixedThreshold);
  }

  negotiationUsed(): boolean {
    return this.state.negotiationUsedNight !== null;
  }

  reporterWakesThisNight(): boolean {
    const used = this.state.negotiationUsedNight;
    return used !== null && this.state.night >= used;
  }

  /** نقش‌هایی که این شب باید بیدار شوند (برای پنل راوی) */
  nightWakeList(): { role: RoleId; alive: boolean; playerIds: string[] }[] {
    return NIGHT_WAKE_ORDER.map((role) => {
      const holders = this.state.players.filter((p) => p.role === role);
      return {
        role,
        alive: holders.some((p) => p.alive),
        playerIds: holders.filter((p) => p.alive).map((p) => p.id),
      };
    }).filter((x) => {
      if (x.role === 'reporter') return this.reporterWakesThisNight();
      return true;
    });
  }

  // ---------- helpers ----------

  log(type: string, data?: Record<string, unknown>, isPrivate = false): void {
    const e: GameEvent = {
      at: Date.now(),
      day: this.state.day,
      night: this.state.night,
      phase: this.state.phase,
      type,
      private: isPrivate || undefined,
      data,
    };
    this.state.events.push(e);
    if (this.state.events.length > 2000) this.state.events.splice(0, 500);
  }

  private kill(p: Player, phase: 'night' | 'vote'): void {
    if (!p.alive) return;
    p.alive = false;
    p.deathPhase = phase;
    if (phase === 'night') p.deathNight = this.state.night;
    else p.deathDay = this.state.day;
    this.state.cycleEliminated.push(p.id);
    this.log('player.died', { playerId: p.id, seat: p.seat, phase });
  }

  // ---------- night ----------

  beginNight(): void {
    const s = this.state;
    s.night += 1;
    s.phase = 'night';
    s.nightStep = 'intro';
    s.phaseStartedAt = Date.now();
    s.nightActions = {
      night: s.night,
      mafiaTarget: null,
      negotiateTarget: null,
      doctorTargets: [],
      detectiveTarget: null,
      sniperTarget: null,
      reporterTarget: null,
    };
    s.speakingId = null;
    s.challengerId = null;
    s.spotlightId = null;
    this.log('night.begin', { night: s.night });
  }

  setNightStep(step: GameState['nightStep']): void {
    this.state.nightStep = step;
    this.state.phaseStartedAt = Date.now();
  }

  private requireAlive(id: string, role: RoleId): string | null {
    const p = this.byId(id);
    if (!p || !p.alive) return 'بازیکن زنده نیست.';
    if (p.role !== role) return 'این بازیکن این نقش را ندارد.';
    return null;
  }

  setMafiaTarget(targetId: string | null): string | null {
    if (this.state.phase !== 'night') return 'فاز شب نیست.';
    if (targetId === null) {
      this.state.nightActions.mafiaTarget = null;
      return null;
    }
    const t = this.byId(targetId);
    if (!t || !t.alive) return 'هدف زنده نیست.';
    if (this.isMafia(t)) return 'هدف از تیم مافیا است.';
    this.state.nightActions.mafiaTarget = targetId;
    this.log('night.mafia_target', { targetId }, true);
    return null;
  }

  setNegotiationTarget(targetId: string | null): string | null {
    if (this.state.phase !== 'night') return 'فاز شب نیست.';
    if (targetId === null) {
      this.state.nightActions.negotiateTarget = null;
      this.state.negotiationUsedNight = null;
      return null;
    }
    const t = this.byId(targetId);
    if (!t || !t.alive) return 'هدف زنده نیست.';
    if (t.role === 'negotiator') return 'مذاکره‌کننده نمی‌تواند خودش را مذاکره کند.';
    if (this.negotiationUsed()) return 'سهمیه‌ی مذاکره تمام شده است.';
    this.state.nightActions.negotiateTarget = targetId;
    this.state.negotiationUsedNight = this.state.night;
    this.log('night.negotiation_target', { targetId }, true);
    return null;
  }

  setDoctorTargets(ids: string[]): string | null {
    if (this.state.phase !== 'night') return 'فاز شب نیست.';
    const doctor = this.state.players.find((p) => p.role === 'doctor' && p.alive);
    if (!doctor) return 'دکتر زنده‌ای وجود ندارد.';
    const s = this.state.settings;
    const max = this.state.night <= s.doctorDoubleNights ? 2 : 1;
    const unique = [...new Set(ids)];
    if (unique.length > max) return `این شب حداکثر ${max} نفر قابل درمان است.`;
    for (const id of unique) {
      const t = this.byId(id);
      if (!t || !t.alive) return 'هدف درمان زنده نیست.';
    }
    if (unique.includes(doctor.id) && doctor.selfHealNights.length >= s.doctorSelfHealMax) {
      return 'سهمیه‌ی درمان خود تمام شده است.';
    }
    this.state.nightActions.doctorTargets = unique;
    this.log('night.doctor', { targets: unique }, true);
    return null;
  }

  setDetectiveTarget(id: string | null): string | null {
    if (this.state.phase !== 'night') return 'فاز شب نیست.';
    if (id === null) {
      this.state.nightActions.detectiveTarget = null;
      return null;
    }
    const t = this.byId(id);
    if (!t || !t.alive) return 'هدف زنده نیست.';
    this.state.nightActions.detectiveTarget = id;
    this.log('night.detective', { targetId: id }, true);
    return null;
  }

  setSniperTarget(id: string | null): string | null {
    if (this.state.phase !== 'night') return 'فاز شب نیست.';
    if (id === null) {
      this.state.nightActions.sniperTarget = null;
      return null;
    }
    const sniper = this.state.players.find((p) => p.role === 'sniper' && p.alive);
    if (!sniper) return 'تک‌تیرانداز زنده‌ای وجود ندارد.';
    if (!sniper.bullet) return 'تیر تک‌تیرانداز مصرف شده است.';
    const t = this.byId(id);
    if (!t || !t.alive) return 'هدف زنده نیست.';
    if (t.id === sniper.id) return 'شلیک به خود مجاز نیست.';
    this.state.nightActions.sniperTarget = id;
    this.log('night.sniper', { targetId: id }, true);
    return null;
  }

  setReporterTarget(id: string | null): string | null {
    if (this.state.phase !== 'night') return 'فاز شب نیست.';
    if (id === null) {
      this.state.nightActions.reporterTarget = null;
      return null;
    }
    const reporter = this.state.players.find((p) => p.role === 'reporter' && p.alive);
    if (!reporter) return 'خبرنگار زنده‌ای وجود ندارد.';
    if (!this.reporterWakesThisNight()) return 'خبرنگار هنوز بیدار نمی‌شود.';
    const t = this.byId(id);
    if (!t || !t.alive) return 'هدف زنده نیست.';
    this.state.nightActions.reporterTarget = id;
    this.log('night.reporter', { targetId: id }, true);
    return null;
  }

  /**
   * حل‌وفصل شب با ترتیب قطعی:
   *  1) مذاکره
   *  2) شلیک تک‌تیرانداز
   *  3) تیر مافیا
   *  4) استعلام‌ها
   */
  resolveNight(): NightResult {
    if (this.state.phase !== 'night') throw new Error('فاز شب نیست.');
    const s = this.state;
    const a = s.nightActions;
    const deaths: string[] = [];
    const before = new Set(this.alive.map((p) => p.id));

    let negotiation: NightResult['negotiation'] = null;
    if (a.negotiateTarget) {
      const target = this.byId(a.negotiateTarget);
      let success = false;
      if (target && target.alive) {
        const isSimpleCitizen = target.role === 'citizen' && !target.negotiated;
        const isArmoredWithArmor = target.role === 'armored' && target.armor && !target.negotiated;
        success = isSimpleCitizen || isArmoredWithArmor;
        if (success) {
          target.negotiated = true;
          if (target.role === 'armored') target.armor = false;
          this.log('night.negotiation_success', { playerId: target.id }, true);
        } else {
          this.log('night.negotiation_failed', { playerId: target.id }, true);
        }
      }
      negotiation = { attempted: true, targetId: a.negotiateTarget, success };
    }

    let sniper: NightResult['sniper'] = null;
    if (a.sniperTarget) {
      const sniperP = s.players.find((p) => p.role === 'sniper');
      if (!sniperP || !sniperP.alive) {
        sniper = { fired: false, targetId: a.sniperTarget, outcome: 'not_sniper' };
      } else if (!sniperP.bullet) {
        sniper = { fired: false, targetId: a.sniperTarget, outcome: 'no_bullet' };
      } else {
        sniperP.bullet = false;
        const target = this.byId(a.sniperTarget);
        if (target && target.role === 'boss') {
          sniper = { fired: true, targetId: target.id, outcome: 'nothing' };
          this.log('night.sniper_boss', { targetId: target.id }, true);
        } else if (target && this.isMafia(target)) {
          sniper = { fired: true, targetId: target.id, outcome: 'mafia_killed' };
          this.kill(target, 'night');
          deaths.push(target.id);
        } else {
          sniper = { fired: true, targetId: target?.id ?? null, outcome: 'sniper_died' };
          this.kill(sniperP, 'night');
          deaths.push(sniperP.id);
        }
      }
    }

    let mafiaKill: MafiaKillResult | null = null;
    const negotiationAttempted = !!a.negotiateTarget;
    if (!negotiationAttempted) {
      const target = this.byId(a.mafiaTarget);
      if (!target) {
        mafiaKill = { targetId: null, canceled: false, blocked: null, killed: false };
      } else if (!target.alive) {
        mafiaKill = { targetId: target.id, canceled: false, blocked: null, killed: false };
      } else if (target.armor) {
        mafiaKill = { targetId: target.id, canceled: false, blocked: 'armor', killed: false };
        this.log('night.kill_blocked_armor', { targetId: target.id }, true);
      } else if (a.doctorTargets.includes(target.id)) {
        mafiaKill = { targetId: target.id, canceled: false, blocked: 'heal', killed: false };
        this.log('night.kill_blocked_heal', { targetId: target.id }, true);
      } else {
        this.kill(target, 'night');
        deaths.push(target.id);
        mafiaKill = { targetId: target.id, canceled: false, blocked: null, killed: true };
      }
    } else {
      mafiaKill = { targetId: a.mafiaTarget, canceled: true, blocked: null, killed: false };
    }

    // ثبت درمان خود دکتر
    const doctor = s.players.find((p) => p.role === 'doctor');
    if (doctor && a.doctorTargets.includes(doctor.id)) doctor.selfHealNights.push(s.night);

    let detectiveResult: NightResult['detectiveResult'] = null;
    if (a.detectiveTarget) {
      const t = this.byId(a.detectiveTarget);
      // رئیس مافیا برای کارآگاه «شهروند» دیده می‌شود
      if (t) detectiveResult = { targetId: t.id, isMafia: t.role === 'boss' ? false : this.isMafia(t) };
    }

    let reporterResult: NightResult['reporterResult'] = null;
    if (a.reporterTarget) {
      const t = this.byId(a.reporterTarget);
      if (t) reporterResult = { targetId: t.id, negotiated: t.negotiated };
    }

    const silent = deaths.length === 0 && sniper?.outcome === 'nothing';

    const result: NightResult = {
      night: s.night,
      negotiation,
      sniper,
      mafiaKill,
      deaths,
      detectiveResult,
      reporterResult,
      reporterWoke: this.reporterWakesThisNight(),
      silent,
    };

    s.lastNightResult = result;
    s.nightStep = 'resolve';
    this.log('night.resolved', { deaths, silent });

    // اگر کسی که مرد در فهرست قبلی نبود (مثلاً زنده نبوده) نادیده گرفته می‌شود
    void before;
    this.checkWin();
    return result;
  }

  // ---------- morning ----------

  startMorning(): void {
    const s = this.state;
    s.phase = 'morning';
    s.phaseStartedAt = Date.now();
    s.speakingId = null;
    s.spotlightId = null;
    s.inspection.windowOpen = false;
    s.inspection.requests = [];
    s.inspection.approved = false;
    this.log('morning.begin', { night: s.night });
  }

  /** پنجره‌ی استعلام صبح را باز می‌کند (اگر دیروز کسی خارج شده باشد) */
  openInspectionWindow(): boolean {
    const s = this.state;
    if (!s.settings.inspectionEnabled) return false;
    if (s.inspection.quotaUsed >= s.settings.inspectionQuota) return false;
    if (s.cycleEliminated.length === 0) return false;
    s.inspection.windowOpen = true;
    s.inspection.requests = [];
    s.inspection.approved = false;
    s.phaseStartedAt = Date.now();
    this.log('inspection.window_open');
    return true;
  }

  requestInspection(playerId: string): string | null {
    const s = this.state;
    if (!s.inspection.windowOpen) return 'پنجره‌ی استعلام باز نیست.';
    const p = this.byId(playerId);
    if (!p || !p.alive) return 'فقط بازیکنان زنده می‌توانند درخواست دهند.';
    if (s.inspection.requests.includes(playerId)) return 'قبلاً درخواست داده‌اید.';
    s.inspection.requests.push(playerId);
    this.log('inspection.request', { playerId }, true);
    return null;
  }

  cancelInspectionRequest(playerId: string): void {
    this.state.inspection.requests = this.state.inspection.requests.filter((id) => id !== playerId);
  }

  inspectionReachedThreshold(): boolean {
    const s = this.state;
    const mode = s.settings.inspectionThresholdMode;
    const n = s.inspection.requests.length;
    if (mode === 'none') return true;
    if (mode === 'percent') {
      const pct = Math.ceil((this.alive.length * s.settings.inspectionThreshold) / 100);
      return n >= Math.max(1, pct);
    }
    return n >= s.settings.inspectionThreshold;
  }

  /** تأیید استعلام؛ نتیجه را برمی‌گرداند و سهمیه مصرف می‌شود */
  approveInspection(): { mafia: number; citizen: number } | null {
    const s = this.state;
    if (!s.inspection.windowOpen) return null;
    if (s.inspection.quotaUsed >= s.settings.inspectionQuota) return null;

    let mafia = 0;
    let citizen = 0;
    for (const id of s.cycleEliminated) {
      const p = this.byId(id);
      if (!p) continue;
      if (this.isMafia(p)) mafia++;
      else citizen++;
    }
    if (!s.settings.inspectionAllowSingleGroup && (mafia === 0 || citizen === 0)) return null;

    s.inspection.quotaUsed += 1;
    s.inspection.approved = true;
    s.inspection.windowOpen = false;
    s.inspection.lastResult = { mafia, citizen };
    this.log('inspection.approved', { mafia, citizen });
    return { mafia, citizen };
  }

  rejectInspection(): void {
    const s = this.state;
    s.inspection.windowOpen = false;
    s.inspection.approved = false;
    s.inspection.requests = [];
    this.log('inspection.rejected');
  }

  // ---------- day ----------

  speechOrder(): Player[] {
    const s = this.state;
    const alive = this.alive;
    const mode = s.settings.seatOrder;
    if (mode === 'random') return shuffle(alive, Math.random);
    if (mode === 'startFrom') {
      const start = s.settings.startSeat;
      const sorted = [...alive].sort((a, b) => a.seat - b.seat);
      const idx = sorted.findIndex((p) => p.seat >= start);
      const from = idx === -1 ? 0 : idx;
      return [...sorted.slice(from), ...sorted.slice(0, from)];
    }
    if (mode === 'afterLastEliminated') {
      const sorted = [...alive].sort((a, b) => a.seat - b.seat);
      const last = s.cycleEliminated[s.cycleEliminated.length - 1];
      const lp = this.byId(last);
      const startSeat = lp ? lp.seat + 1 : 1;
      const idx = sorted.findIndex((p) => p.seat >= startSeat);
      const from = idx === -1 ? 0 : idx;
      return [...sorted.slice(from), ...sorted.slice(0, from)];
    }
    return [...alive].sort((a, b) => a.seat - b.seat);
  }

  startDay(): void {
    const s = this.state;
    s.phase = 'day';
    s.phaseStartedAt = Date.now();
    s.speechIndex = -1;
    s.challengesThisSpeech = 0;
    s.challengesToday = {};
    s.challengeRequests = [];
    s.speakingId = null;
    s.challengerId = null;
    s.spotlightId = null;
    // چرخه‌ی «دیروز» بعد از استعلام صبح بسته می‌شود
    s.cycleEliminated = [];
    this.log('day.begin', { day: s.day });
  }

  nextSpeaker(): Player | null {
    const s = this.state;
    const order = this.speechOrder();
    for (let i = s.speechIndex + 1; i < order.length; i++) {
      s.speechIndex = i;
      s.speakingId = order[i].id;
      s.challengesThisSpeech = 0;
      s.challengeRequests = [];
      s.phaseStartedAt = Date.now();
      this.log('day.speaker', { playerId: order[i].id });
      return order[i];
    }
    s.speakingId = null;
    return null;
  }

  requestChallenge(playerId: string): string | null {
    const s = this.state;
    if (s.phase !== 'day') return 'فاز روز نیست.';
    if (!s.settings.challengeEnabled) return 'چالش غیرفعال است.';
    if (!s.speakingId) return 'نوبت صحبتی فعال نیست.';
    if (playerId === s.speakingId) return 'نمی‌توانید خودتان را به چالش بکشید.';
    const p = this.byId(playerId);
    if (!p || !p.alive) return 'فقط بازیکنان زنده می‌توانند چالش بدهند.';
    if (s.challengeRequests.includes(playerId)) return 'قبلاً درخواست چالش داده‌اید.';
    if (s.challengesThisSpeech >= s.settings.challengesPerSpeech) return 'سقف چالش این نوبت پر است.';
    const used = s.challengesToday[playerId] ?? 0;
    if (used >= s.settings.challengesPerDay) return 'سقف چالش روزانه‌ی شما پر است.';
    s.challengeRequests.push(playerId);
    this.log('challenge.request', { playerId }, true);
    return null;
  }

  /** سخنگو یکی از درخواست‌دهندگان را انتخاب می‌کند */
  acceptChallenge(challengerId: string): string | null {
    const s = this.state;
    if (!s.challengeRequests.includes(challengerId)) return 'این نفر درخواست چالش نداده است.';
    s.challengerId = challengerId;
    s.challengesThisSpeech += 1;
    s.challengesToday[challengerId] = (s.challengesToday[challengerId] ?? 0) + 1;
    s.challengeRequests = [];
    s.phaseStartedAt = Date.now();
    this.log('challenge.accepted', { challengerId });
    return null;
  }

  endChallenge(): void {
    this.state.challengerId = null;
    this.state.phaseStartedAt = Date.now();
  }

  // ---------- voting ----------

  startVoting(): void {
    const s = this.state;
    s.phase = 'voting';
    s.phaseStartedAt = Date.now();
    s.speakingId = null;
    s.challengerId = null;
    s.vote = emptyVote(s.day);
    this.log('vote.begin', { day: s.day });
  }

  castVote(voterId: string, targetId: string | null): string | null {
    const s = this.state;
    if (s.phase !== 'voting' && s.phase !== 'final_vote') return 'فاز رأی‌گیری نیست.';
    const voter = this.byId(voterId);
    if (!voter || !voter.alive) return 'فقط بازیکنان زنده رأی می‌دهند.';
    if (targetId === null) {
      if (!s.settings.allowAbstain) return 'ممتنع مجاز نیست.';
      s.vote.votes[voterId] = 'abstain';
      return null;
    }
    const t = this.byId(targetId);
    if (!t || !t.alive) return 'هدف رأی زنده نیست.';
    if (s.phase === 'final_vote' && !s.vote.candidates.includes(targetId)) {
      return 'در رأی نهایی فقط کاندیداها مجاز هستند.';
    }
    if (s.phase === 'voting') s.vote.votes[voterId] = targetId;
    else s.vote.finalVotes[voterId] = targetId;
    return null;
  }

  tally(): { counts: Record<string, number>; candidates: string[] } {
    const counts: Record<string, number> = {};
    for (const target of Object.values(this.state.vote.votes)) {
      if (target === 'abstain') continue;
      counts[target] = (counts[target] ?? 0) + 1;
    }
    const th = this.threshold();
    const candidates = Object.entries(counts)
      .filter(([, n]) => n >= th)
      .map(([id]) => id);
    return { counts, candidates };
  }

  closeVoting(): { counts: Record<string, number>; candidates: string[] } {
    const s = this.state;
    const res = this.tally();
    s.vote.candidates = res.candidates;
    s.vote.decided = false;
    if (res.candidates.length === 0) {
      s.phase = 'night';
      this.log('vote.no_defense', { counts: res.counts });
    } else {
      const order = [...res.candidates];
      if (s.settings.defenseOrder === 'votes') {
        order.sort((a, b) => (res.counts[b] ?? 0) - (res.counts[a] ?? 0));
      } else {
        order.sort((a, b) => (this.byId(a)?.seat ?? 0) - (this.byId(b)?.seat ?? 0));
      }
      s.vote.candidates = order;
      s.phase = 'defense';
      s.defenseQueue = order;
      s.defenseIndex = 0;
      s.spotlightId = order[0] ?? null;
      s.phaseStartedAt = Date.now();
      this.log('vote.candidates', { candidates: order });
    }
    return res;
  }

  nextDefender(): Player | null {
    const s = this.state;
    if (s.phase !== 'defense') return null;
    if (s.defenseIndex + 1 >= s.defenseQueue.length) {
      s.defenseIndex = s.defenseQueue.length;
      s.spotlightId = null;
      s.phase = 'final_vote';
      s.phaseStartedAt = Date.now();
      s.vote.finalVotes = {};
      this.log('defense.done');
      return null;
    }
    s.defenseIndex += 1;
    s.spotlightId = s.defenseQueue[s.defenseIndex] ?? null;
    s.phaseStartedAt = Date.now();
    return this.byId(s.spotlightId) ?? null;
  }

  finalTally(): { counts: Record<string, number>; leader: string | null; tie: boolean } {
    const counts: Record<string, number> = {};
    for (const t of Object.values(this.state.vote.finalVotes)) {
      if (t === 'abstain') continue;
      counts[t] = (counts[t] ?? 0) + 1;
    }
    let leader: string | null = null;
    let best = -1;
    let tie = false;
    for (const [id, n] of Object.entries(counts)) {
      if (n > best) {
        best = n;
        leader = id;
        tie = false;
      } else if (n === best) {
        tie = true;
      }
    }
    return { counts, leader, tie };
  }

  decideEjection(targetId: string | null): 'ejected' | 'armored_survived' | 'none' {
    const s = this.state;
    if (targetId === null) {
      s.vote.ejected = null;
      s.vote.ejectionOutcome = 'none';
      s.vote.decided = true;
      this.log('vote.no_ejection');
      this.checkWin();
      return 'none';
    }
    const p = this.byId(targetId);
    if (!p || !p.alive) {
      s.vote.ejectionOutcome = 'none';
      s.vote.decided = true;
      return 'none';
    }
    if (p.role === 'armored' && p.armor && !p.negotiated) {
      p.armor = false;
      p.revealedArmored = true;
      s.vote.ejected = null;
      s.vote.ejectionOutcome = 'armored_survived';
      s.vote.decided = true;
      s.phase = 'day';
      this.log('vote.armored_survived', { playerId: p.id });
      this.checkWin();
      return 'armored_survived';
    }
    this.kill(p, 'vote');
    s.vote.ejected = p.id;
    s.vote.ejectionOutcome = 'ejected';
    s.vote.decided = true;
    s.phase = 'last_words';
    s.spotlightId = p.id;
    s.phaseStartedAt = Date.now();
    this.log('vote.ejected', { playerId: p.id });
    this.checkWin();
    return 'ejected';
  }

  // ---------- win ----------

  checkWin(): Team | null {
    const m = this.mafiaAlive().length;
    const c = this.citizensAlive().length;
    let winner: Team | null = null;
    if (m === 0) winner = 'citizen';
    else if (m >= c) winner = 'mafia';
    if (winner && !this.state.winner) {
      this.state.winner = winner;
      this.log('game.winner', { winner });
    }
    return this.state.winner;
  }

  endGame(): void {
    this.state.phase = 'ended';
    this.state.speakingId = null;
    this.state.spotlightId = null;
    this.log('game.ended', { winner: this.state.winner });
  }
}

export { ROLES, defaultSettings, presetFor, validateRoleList, shuffle };
