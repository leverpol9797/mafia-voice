import type { RoleDef, RoleId, Settings } from './types.js';

export const ROLES: Record<RoleId, RoleDef> = {
  boss: {
    id: 'boss',
    team: 'mafia',
    nameFa: 'رئیس مافیا',
    nameEn: 'Mafia Boss',
    descFa: 'استعلام کارآگاه منفی است. تیر تک‌تیرانداز به او بی‌اثر است و هیچ اعلامی ندارد.',
    max: 1,
  },
  negotiator: {
    id: 'negotiator',
    team: 'mafia',
    nameFa: 'مذاکره‌کننده',
    nameEn: 'Negotiator',
    descFa: 'یک بار در کل بازی می‌تواند یک شهروند ساده یا زره‌پوش دارای زره را جذب کند؛ آن شب مافیا تیر ندارد.',
    max: 1,
  },
  mafia: {
    id: 'mafia',
    team: 'mafia',
    nameFa: 'مافیای ساده',
    nameEn: 'Mafia',
    descFa: 'بدون توانایی ویژه.',
  },
  doctor: {
    id: 'doctor',
    team: 'citizen',
    nameFa: 'دکتر',
    nameEn: 'Doctor',
    descFa: 'دو شب اول می‌تواند دو نفر متفاوت را درمان کند؛ از شب سوم یک نفر. درمان خود حداکثر دو شب.',
    max: 1,
  },
  detective: {
    id: 'detective',
    team: 'citizen',
    nameFa: 'کارآگاه',
    nameEn: 'Detective',
    descFa: 'هر شب یک استعلام مافیا/شهروند. رئیس منفی است؛ مذاکره‌شده مثبت است.',
    max: 1,
  },
  armored: {
    id: 'armored',
    team: 'citizen',
    nameFa: 'زره‌پوش',
    nameEn: 'Armored',
    descFa: 'از تیر شبانه جان سالم به در می‌برد. زره فقط با رأی می‌شکند.',
    max: 1,
  },
  sniper: {
    id: 'sniper',
    team: 'citizen',
    nameFa: 'تک‌تیرانداز',
    nameEn: 'Sniper',
    descFa: 'یک تیر در کل بازی. مافیا را می‌زند؛ اگر شهروند بزند خودش خارج می‌شود؛ تیر به رئیس بی‌اثر است.',
    max: 1,
  },
  reporter: {
    id: 'reporter',
    team: 'citizen',
    nameFa: 'خبرنگار',
    nameEn: 'Reporter',
    descFa: 'از شب مذاکره به بعد بیدار می‌شود و می‌فهمد آیا هدف مذاکره شده است یا نه.',
    max: 1,
  },
  citizen: {
    id: 'citizen',
    team: 'citizen',
    nameFa: 'شهروند ساده',
    nameEn: 'Citizen',
    descFa: 'بحث و رأی.',
  },
};

export const MAFIA_ROLES: RoleId[] = ['boss', 'negotiator', 'mafia'];
export const CITIZEN_ROLES: RoleId[] = [
  'doctor',
  'detective',
  'armored',
  'sniper',
  'reporter',
  'citizen',
];

/** جدول پیش‌فرض نقش‌ها بر اساس تعداد بازیکن */
export const DEFAULT_PRESETS: Record<number, RoleId[]> = {
  4: ['boss', 'doctor', 'detective', 'citizen'],
  5: ['boss', 'negotiator', 'doctor', 'detective', 'citizen'],
  6: ['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen'],
  7: ['boss', 'negotiator', 'doctor', 'detective', 'armored', 'reporter', 'citizen'],
  8: [
    'boss',
    'negotiator',
    'doctor',
    'detective',
    'armored',
    'sniper',
    'reporter',
    'citizen',
  ],
  9: [
    'boss',
    'negotiator',
    'mafia',
    'doctor',
    'detective',
    'armored',
    'sniper',
    'reporter',
    'citizen',
  ],
  10: [
    'boss',
    'negotiator',
    'mafia',
    'doctor',
    'detective',
    'armored',
    'sniper',
    'reporter',
    'citizen',
    'citizen',
  ],
};

export const ROLE_ORDER: RoleId[] = [
  'boss',
  'negotiator',
  'mafia',
  'doctor',
  'detective',
  'armored',
  'sniper',
  'reporter',
  'citizen',
];

/** ترتیب بیدار شدن در شب */
export const NIGHT_WAKE_ORDER: RoleId[] = [
  'boss',
  'negotiator',
  'mafia',
  'doctor',
  'detective',
  'sniper',
  'reporter',
];

export function defaultSettings(maxPlayers = 10): Settings {
  return {
    maxPlayers,
    speechSeconds: 30,
    challengeSeconds: 10,
    defenseSeconds: 10,
    lastWordsSeconds: 10,
    mafiaDiscussionSeconds: 60,
    nightActionSeconds: 30,
    voteSeconds: 20,
    inspectionWindowSeconds: 20,
    fakeWakeSeconds: 15,

    challengeEnabled: true,
    challengesPerSpeech: 2,
    challengesPerDay: 3,

    allowAbstain: true,
    thresholdMode: 'auto',
    fixedThreshold: 3,
    thresholdPublic: true,
    voteVisibility: 'count',
    tieRule: 'narrator',

    inspectionEnabled: true,
    inspectionQuota: 3,
    inspectionThreshold: 2,
    inspectionThresholdMode: 'fixed',
    inspectionShowRequesters: false,
    inspectionAllowSingleGroup: true,

    announceRoleOnDeath: false,
    announceDeathNames: true,
    deadChannel: true,
    autoMode: true,

    audioBitrate: 24000,
    audioLowBandwidth: false,
    jitterMs: 90,

    seatOrder: 'asc',
    startSeat: 1,
    defenseOrder: 'seat',

    maxNegotiations: 1,
    sniperBullets: 1,
    doctorSelfHealMax: 2,
    doctorDoubleNights: 2,
  };
}

export function presetFor(count: number): RoleId[] {
  if (DEFAULT_PRESETS[count]) return [...DEFAULT_PRESETS[count]];
  if (count < 4) {
    // برای اعداد کم که پیش‌نمایش اختصاصی ندارند: مافیا + چند شهروند
    const mafiaCount = Math.max(1, Math.ceil(count / 2));
    const roles: RoleId[] = [];
    for (let i = 0; i < mafiaCount; i++) roles.push('mafia');
    while (roles.length < count) roles.push('citizen');
    return roles;
  }
  // بالاتر از ۱۰: به ازای هر بازیکن اضافه یک شهروند ساده
  const base = [...DEFAULT_PRESETS[10]];
  for (let i = 10; i < count; i++) base.push('citizen');
  return base;
}

export interface RoleValidation {
  errors: string[];
  warnings: string[];
}

/** اعتبارسنجی فهرست نقش‌ها در برابر تعداد بازیکن */
export function validateRoleList(roles: RoleId[], playerCount: number): RoleValidation {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (roles.length !== playerCount) {
    errors.push(`تعداد نقش‌ها (${roles.length}) با تعداد بازیکنان (${playerCount}) برابر نیست.`);
  }
  const mafiaCount = roles.filter((r) => ROLES[r].team === 'mafia').length;
  const citizenCount = roles.length - mafiaCount;
  if (mafiaCount === 0) errors.push('حداقل یک نقش مافیا لازم است.');
  if (citizenCount === 0) errors.push('حداقل یک نقش شهروند لازم است.');
  if (mafiaCount >= citizenCount) {
    warnings.push('تعداد مافیا از شهروندان بیشتر یا مساوی است؛ بازی ممکن است در همان شب اول تمام شود.');
  }
  for (const id of ['boss', 'negotiator', 'doctor', 'detective', 'armored', 'sniper', 'reporter'] as RoleId[]) {
    const n = roles.filter((r) => r === id).length;
    if (n > 1) errors.push(`نقش «${ROLES[id].nameFa}» فقط یک بار مجاز است.`);
  }
  if (roles.includes('reporter') && !roles.includes('negotiator')) {
    warnings.push('خبرنگار بدون مذاکره‌کننده هیچ‌وقت بیدار نمی‌شود و عملاً بی‌اثر است.');
  }
  if (roles.includes('boss') && !roles.some((r) => r === 'mafia' || r === 'negotiator')) {
    warnings.push('فقط رئیس در تیم مافیا هست؛ بازی بسیار سخت می‌شود.');
  }
  if (playerCount > 10) {
    warnings.push('بیش از ۱۰ بازیکن: کیفیت صدا و مصرف پهنای باند افت می‌کند.');
  }
  if (playerCount > 15) errors.push('سقف سخت ۱۵ بازیکن است.');
  return { errors, warnings };
}

/** Fisher–Yates با rng تزریق‌شده برای تست‌پذیری */
export function shuffle<T>(items: T[], rng: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
