/**
 * انواع داده‌ی موتور بازی.
 *
 * موتور کاملاً خالص است: هیچ وابستگی به شبکه، فایل یا تایمر ندارد.
 * همه‌ی تصمیم‌ها با ورودی صریح انجام می‌شود تا تست‌پذیر و deterministic باشد.
 */

export type RoleId =
  | 'boss'
  | 'negotiator'
  | 'mafia'
  | 'doctor'
  | 'detective'
  | 'armored'
  | 'sniper'
  | 'reporter'
  | 'citizen';

export type Team = 'mafia' | 'citizen';

export interface RoleDef {
  id: RoleId;
  team: Team;
  nameFa: string;
  nameEn: string;
  descFa: string;
  /** حداکثر تعداد در یک بازی (برای نقش‌های یکتا) */
  max?: number;
}

export interface Player {
  id: string;
  seat: number;
  name: string;
  role: RoleId;
  alive: boolean;
  connected: boolean;
  joinedAt: number;
  /** از طریق مذاکره به مافیا پیوسته است */
  negotiated: boolean;
  /** زره‌پوش هنوز زره دارد */
  armor: boolean;
  /** تیر تک‌تیرانداز مصرف نشده */
  bullet: boolean;
  /** شب‌هایی که دکتر خودش را درمان کرده */
  selfHealNights: number[];
  deathNight?: number;
  deathDay?: number;
  deathPhase?: 'night' | 'vote';
  /** زره‌پوش پس از اخراج اعلام‌شده */
  revealedArmored: boolean;
  /** نقش اولیه (برای تایم‌لاین؛ نقش با مذاکره عوض نمی‌شود) */
  originalRole?: RoleId;
}

export interface NightActions {
  night: number;
  mafiaTarget: string | null;
  /** اگر مقدار داشته باشد یعنی این شب «مذاکره» انتخاب شده و تیر مافیا لغو است */
  negotiateTarget: string | null;
  doctorTargets: string[];
  detectiveTarget: string | null;
  sniperTarget: string | null;
  reporterTarget: string | null;
}

export interface NegotiationResult {
  attempted: boolean;
  targetId: string | null;
  success: boolean;
}

export interface SniperResult {
  fired: boolean;
  targetId: string | null;
  outcome: 'mafia_killed' | 'sniper_died' | 'nothing' | 'no_bullet' | 'not_sniper';
}

export interface MafiaKillResult {
  targetId: string | null;
  canceled: boolean;
  blocked: 'armor' | 'heal' | null;
  killed: boolean;
}

export interface NightResult {
  night: number;
  negotiation: NegotiationResult | null;
  sniper: SniperResult | null;
  mafiaKill: MafiaKillResult | null;
  deaths: string[];
  detectiveResult: { targetId: string; isMafia: boolean } | null;
  reporterResult: { targetId: string; negotiated: boolean } | null;
  reporterWoke: boolean;
  /** «هیچ اعلامی نکن» (مثلاً تیر به رئیس) */
  silent: boolean;
}

export interface VoteState {
  day: number;
  /** رأی‌دهنده → هدف یا 'abstain' */
  votes: Record<string, string>;
  candidates: string[];
  finalVotes: Record<string, string>;
  ejected: string | null;
  decided: boolean;
  /** نتیجه‌ی نهایی اخراج: 'survived' یعنی زره‌پوش نجات یافت */
  ejectionOutcome: 'ejected' | 'armored_survived' | 'none' | null;
}

export interface InspectionState {
  quotaUsed: number;
  windowOpen: boolean;
  requests: string[];
  approved: boolean;
  lastResult: { mafia: number; citizen: number } | null;
}

export type Phase =
  | 'lobby'
  | 'night'
  | 'morning'
  | 'day'
  | 'voting'
  | 'defense'
  | 'final_vote'
  | 'last_words'
  | 'ended';

/** گام شب که راوی در حال اجرای آن است */
export type NightStep =
  | 'intro'
  | 'mafia'
  | 'doctor'
  | 'detective'
  | 'sniper'
  | 'reporter'
  | 'resolve';

export interface GameEvent {
  at: number;
  day: number;
  night: number;
  phase: Phase;
  type: string;
  /** فقط برای God View / تایم‌لاین پایان بازی */
  private?: boolean;
  data?: Record<string, unknown>;
}

export interface Settings {
  maxPlayers: number;
  speechSeconds: number;
  challengeSeconds: number;
  defenseSeconds: number;
  lastWordsSeconds: number;
  mafiaDiscussionSeconds: number;
  nightActionSeconds: number;
  voteSeconds: number;
  inspectionWindowSeconds: number;
  fakeWakeSeconds: number;

  challengeEnabled: boolean;
  challengesPerSpeech: number;
  challengesPerDay: number;

  allowAbstain: boolean;
  thresholdMode: 'auto' | 'fixed' | 'manual';
  fixedThreshold: number;
  thresholdPublic: boolean;
  voteVisibility: 'none' | 'count' | 'full';
  tieRule: 'narrator' | 'no_eject';

  inspectionEnabled: boolean;
  inspectionQuota: number;
  inspectionThreshold: number;
  inspectionThresholdMode: 'fixed' | 'percent' | 'none';
  inspectionShowRequesters: boolean;
  inspectionAllowSingleGroup: boolean;

  announceRoleOnDeath: boolean;
  announceDeathNames: boolean;
  deadChannel: boolean;
  autoMode: boolean;

  audioBitrate: number;
  audioLowBandwidth: boolean;
  jitterMs: number;

  seatOrder: 'asc' | 'random' | 'afterLastEliminated' | 'startFrom';
  startSeat: number;
  defenseOrder: 'seat' | 'votes';

  maxNegotiations: number;
  sniperBullets: number;
  doctorSelfHealMax: number;
  doctorDoubleNights: number;
}

export interface GameState {
  phase: Phase;
  nightStep: NightStep;
  day: number;
  night: number;
  players: Player[];
  settings: Settings;
  nightActions: NightActions;
  /** شبی که مذاکره در آن انتخاب شده (حتی ناموفق) */
  negotiationUsedNight: number | null;
  lastNightResult: NightResult | null;
  vote: VoteState;
  inspection: InspectionState;
  events: GameEvent[];
  winner: Team | null;
  /** افرادی که در چرخه‌ی اخیر (رأی دیروز + شب گذشته) خارج شده‌اند */
  cycleEliminated: string[];
  startedAt: number;
  phaseStartedAt: number;
  /** شماره‌ی نوبت صحبت فعلی */
  speechIndex: number;
  /** چالش‌های باقی‌مانده در نوبت جاری */
  challengesThisSpeech: number;
  /** چالش‌های مصرف‌شده‌ی هر بازیکن در روز جاری */
  challengesToday: Record<string, number>;
  /** بازیکنی که در حال صحبت است */
  speakingId: string | null;
  /** چالش‌گیرنده‌ی فعلی (اگر چالش فعال باشد) */
  challengerId: string | null;
  /** کاندیداهای دفاعیه که هنوز دفاع نکرده‌اند */
  defenseQueue: string[];
  defenseIndex: number;
  /** نفری که در حال دفاع یا حرف آخر است */
  spotlightId: string | null;
  /** درخواست‌های چالش در نوبت جاری */
  challengeRequests: string[];
  /** آخرین اقدام قابل بازگشت (برای Undo راوی) */
  lastAction: { type: string; snapshot: string } | null;
}
