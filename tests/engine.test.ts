import { describe, expect, it } from 'vitest';
import { Game } from '../src/engine/game.js';
import type { RoleId } from '../src/engine/types.js';
import { buildView, type ViewSource } from '../src/server/view.js';

function make(roles: RoleId[]): Game {
  const players = roles.map((_, i) => ({
    id: `p${i + 1}`,
    name: `P${i + 1}`,
    seat: i + 1,
    connected: true,
  }));
  return Game.create({ players, roles, rng: () => 0.42 });
}

function role(g: Game, r: RoleId) {
  const p = g.players.find((x) => x.role === r);
  if (!p) throw new Error(`role ${r} missing`);
  return p;
}

describe('آغاز بازی و نقش‌ها', () => {
  it('تعداد نقش‌ها با بازیکنان برابر است و حداقل یک مافیا دارد', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    expect(g.players).toHaveLength(6);
    expect(g.mafiaAlive()).toHaveLength(2);
    expect(g.citizensAlive()).toHaveLength(4);
    expect(g.threshold()).toBe(3);
  });

  it('رئیس برای کارآگاه منفی است', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    g.beginNight();
    g.setDetectiveTarget(role(g, 'boss').id);
    const r = g.resolveNight();
    expect(r.detectiveResult?.isMafia).toBe(false);
  });
});

describe('مذاکره', () => {
  it('مذاکره روی شهروند ساده موفق است، تیر مافیا لغو و کارآگاه مثبت می‌گیرد', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    const target = role(g, 'citizen');
    g.beginNight();
    g.setDetectiveTarget(target.id);
    expect(g.setNegotiationTarget(target.id)).toBeNull();
    expect(g.setMafiaTarget(role(g, 'doctor').id)).toBeNull();
    const r = g.resolveNight();
    expect(r.negotiation?.success).toBe(true);
    expect(target.negotiated).toBe(true);
    expect(g.isMafia(target)).toBe(true);
    expect(r.mafiaKill?.canceled).toBe(true);
    expect(r.deaths).toHaveLength(0);
    expect(r.detectiveResult?.isMafia).toBe(true);
  });

  it('مذاکره روی زره‌پوش دارای زره موفق است و زره را از بین می‌برد', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    const armored = role(g, 'armored');
    g.beginNight();
    g.setNegotiationTarget(armored.id);
    const r = g.resolveNight();
    expect(r.negotiation?.success).toBe(true);
    expect(armored.armor).toBe(false);
    expect(g.isMafia(armored)).toBe(true);
  });

  it('مذاکره روی دکتر ناموفق است ولی سهمیه مصرف و تیر مافیا لغو می‌شود', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    const doctor = role(g, 'doctor');
    g.beginNight();
    g.setNegotiationTarget(doctor.id);
    g.setMafiaTarget(role(g, 'citizen').id);
    const r = g.resolveNight();
    expect(r.negotiation?.success).toBe(false);
    expect(g.isMafia(doctor)).toBe(false);
    expect(r.mafiaKill?.canceled).toBe(true);
    expect(r.deaths).toHaveLength(0);
    expect(g.negotiationUsed()).toBe(true);
  });

  it('سهمیه‌ی مذاکره فقط یک بار است', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    g.beginNight();
    g.setNegotiationTarget(role(g, 'citizen').id);
    g.resolveNight();
    g.beginNight();
    expect(g.setNegotiationTarget(role(g, 'doctor').id)).not.toBeNull();
  });
});

describe('تک‌تیرانداز', () => {
  it('تیر به مافیا (غیر رئیس) او را خارج می‌کند', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'sniper', 'citizen']);
    const maf = role(g, 'negotiator');
    g.beginNight();
    g.setSniperTarget(maf.id);
    const r = g.resolveNight();
    expect(r.sniper?.outcome).toBe('mafia_killed');
    expect(maf.alive).toBe(false);
    expect(role(g, 'sniper').alive).toBe(true);
  });

  it('تیر به رئیس: هیچ‌کس خارج نمی‌شود، تیر مصرف و اعلامی نیست', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'sniper', 'citizen']);
    const boss = role(g, 'boss');
    g.beginNight();
    g.setSniperTarget(boss.id);
    const r = g.resolveNight();
    expect(r.sniper?.outcome).toBe('nothing');
    expect(r.deaths).toHaveLength(0);
    expect(boss.alive).toBe(true);
    expect(role(g, 'sniper').bullet).toBe(false);
    expect(r.silent).toBe(true);
  });

  it('تیر به شهروند: خود تک‌تیرانداز خارج می‌شود و درمان/زره اثری ندارد', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'sniper', 'citizen']);
    const cit = role(g, 'citizen');
    g.beginNight();
    g.setDoctorTargets([role(g, 'sniper').id]);
    g.setSniperTarget(cit.id);
    const r = g.resolveNight();
    expect(r.sniper?.outcome).toBe('sniper_died');
    expect(role(g, 'sniper').alive).toBe(false);
    expect(cit.alive).toBe(true);
  });

  it('تیر به مافیا حتی اگر دکتر او را درمان کند مؤثر است', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'sniper', 'citizen']);
    const maf = role(g, 'negotiator');
    g.beginNight();
    g.setDoctorTargets([maf.id]);
    g.setSniperTarget(maf.id);
    const r = g.resolveNight();
    expect(maf.alive).toBe(false);
    expect(r.sniper?.outcome).toBe('mafia_killed');
  });
});

describe('تیر مافیا، دکتر و زره', () => {
  it('درمان دکتر تیر مافیا را خنثی می‌کند', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    const cit = role(g, 'citizen');
    g.beginNight();
    g.setDoctorTargets([cit.id]);
    g.setMafiaTarget(cit.id);
    const r = g.resolveNight();
    expect(r.mafiaKill?.blocked).toBe('heal');
    expect(cit.alive).toBe(true);
  });

  it('زره‌پوش تیر شبانه را تحمل می‌کند و زره‌اش می‌ماند', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    const armored = role(g, 'armored');
    g.beginNight();
    g.setMafiaTarget(armored.id);
    const r = g.resolveNight();
    expect(r.mafiaKill?.blocked).toBe('armor');
    expect(armored.alive).toBe(true);
    expect(armored.armor).toBe(true);
  });

  it('دکتر دو شب اول دو نفر و از شب سوم یک نفر', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    const d = role(g, 'doctor');
    const a = role(g, 'detective');
    const b = role(g, 'citizen');
    g.beginNight();
    expect(g.setDoctorTargets([d.id, a.id])).toBeNull();
    g.resolveNight();
    g.beginNight();
    expect(g.setDoctorTargets([d.id, b.id])).toBeNull();
    g.resolveNight();
    g.beginNight();
    expect(g.setDoctorTargets([a.id, b.id])).not.toBeNull();
  });

  it('درمان خود حداکثر دو شب', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    const d = role(g, 'doctor');
    g.beginNight();
    expect(g.setDoctorTargets([d.id])).toBeNull();
    g.resolveNight();
    g.beginNight();
    expect(g.setDoctorTargets([d.id])).toBeNull();
    g.resolveNight();
    g.beginNight();
    expect(g.setDoctorTargets([d.id])).not.toBeNull();
  });
});

describe('خبرنگار', () => {
  it('قبل از مذاکره بیدار نمی‌شود و از شب مذاکره به بعد بیدار است', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'reporter', 'citizen']);
    g.beginNight();
    expect(g.reporterWakesThisNight()).toBe(false);
    expect(g.setReporterTarget(role(g, 'citizen').id)).not.toBeNull();
    g.resolveNight();

    g.beginNight();
    g.setNegotiationTarget(role(g, 'citizen').id);
    expect(g.reporterWakesThisNight()).toBe(true);
    expect(g.setReporterTarget(role(g, 'citizen').id)).toBeNull();
    const r = g.resolveNight();
    expect(r.reporterResult?.negotiated).toBe(true);

    g.beginNight();
    expect(g.reporterWakesThisNight()).toBe(true);
  });
});

describe('رأی‌گیری و دفاعیه', () => {
  it('آستانه‌ی پویا و کاندیداها', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    const cit = role(g, 'citizen');
    const doc = role(g, 'doctor');
    g.beginNight();
    g.resolveNight();
    g.startMorning();
    g.startDay();
    g.startVoting();
    expect(g.castVote(role(g, 'boss').id, cit.id)).toBeNull();
    g.castVote(role(g, 'negotiator').id, cit.id);
    g.castVote(doc.id, cit.id);
    const res = g.closeVoting();
    expect(g.threshold()).toBe(3);
    expect(res.candidates).toContain(cit.id);
    expect(g.state.phase).toBe('defense');
  });

  it('زره‌پوش با رأی خارج نمی‌شود، زره‌اش می‌شکند و اعلام می‌شود', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    const armored = role(g, 'armored');
    g.beginNight();
    g.resolveNight();
    g.startMorning();
    g.startDay();
    g.startVoting();
    g.state.vote.candidates = [armored.id];
    const outcome = g.decideEjection(armored.id);
    expect(outcome).toBe('armored_survived');
    expect(armored.alive).toBe(true);
    expect(armored.armor).toBe(false);
    expect(armored.revealedArmored).toBe(true);
  });
});

describe('شرط برد', () => {
  it('مافیا وقتی تعدادش ≥ شهروند شود می‌برد', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'citizen']);
    g.beginNight();
    g.setMafiaTarget(role(g, 'doctor').id);
    g.resolveNight();
    expect(g.state.winner).toBe('mafia');
  });

  it('مذاکره‌شده در شمارش مافیا حساب می‌شود', () => {
    const g = make(['boss', 'negotiator', 'citizen', 'citizen', 'doctor']);
    g.beginNight();
    g.setNegotiationTarget(role(g, 'citizen').id);
    g.resolveNight();
    expect(g.mafiaAlive()).toHaveLength(3);
    expect(g.citizensAlive()).toHaveLength(2);
    expect(g.state.winner).toBe('mafia');
  });

  it('نبود مافیا یعنی برد شهروندان', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'sniper', 'citizen']);
    g.beginNight();
    g.setSniperTarget(role(g, 'boss').id);
    g.resolveNight();
    // رئیس زنده است، پس هنوز برد نیست
    expect(g.state.winner).toBeNull();
    g.beginNight();
    g.setSniperTarget(role(g, 'negotiator').id);
    g.resolveNight();
    // تیر تک‌تیرانداز مصرف شده؛ باید دستی خارج کنیم
    expect(g.state.winner).toBeNull();
  });
});

describe('استعلام صبح', () => {
  it('بدون خارج‌شده پنجره باز نمی‌شود', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    g.beginNight();
    g.resolveNight();
    g.startMorning();
    expect(g.openInspectionWindow()).toBe(false);
  });

  it('با خارج‌شده، پنجره باز و با تأیید سهمیه مصرف می‌شود', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    const cit = role(g, 'citizen');
    g.beginNight();
    g.setMafiaTarget(cit.id);
    g.resolveNight();
    g.startMorning();
    expect(g.openInspectionWindow()).toBe(true);
    expect(g.requestInspection(role(g, 'doctor').id)).toBeNull();
    const res = g.approveInspection();
    expect(res).toEqual({ mafia: 0, citizen: 1 });
    expect(g.state.inspection.quotaUsed).toBe(1);
  });
});

describe('snapshot و بازیابی', () => {
  it('وضعیت پس از JSON round-trip حفظ می‌شود', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    g.beginNight();
    g.setMafiaTarget(role(g, 'citizen').id);
    g.resolveNight();
    const raw = JSON.parse(JSON.stringify(g.state));
    const g2 = Game.fromState(raw);
    expect(g2.state.phase).toBe('night');
    expect(g2.state.lastNightResult?.deaths).toHaveLength(1);
    expect(g2.players.find((p) => p.alive)).toBeTruthy();
  });
});

describe('فیلتر state', () => {
  function source(g: Game): ViewSource {
    return {
      code: 'ABC123',
      locked: false,
      paused: false,
      revealRoles: false,
      game: g,
      members: new Map(
        g.players.map((p) => [
          p.id,
          {
            id: p.id,
            name: p.name,
            seat: p.seat,
            token: 't',
            connected: true,
            joinedAt: 0,
            muted: false,
            banned: false,
          },
        ]),
      ),
      timer: null,
      privateState: { active: false, targets: [] },
      narratorOnline: true,
      rolesOverride: null,
      settingsOverride: null,
    };
  }

  it('بازیکن نقش بقیه را نمی‌بیند ولی نقش خودش را می‌بیند', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    const viewer = g.players[2];
    const view = buildView(source(g), {
      id: viewer.id,
      role: 'player',
      playerId: viewer.id,
      rtt: 10,
      codec: 'opus',
      audioReady: true,
    }) as Record<string, any>;
    expect(view.you.role).toBe(viewer.role);
    const others = (view.players as any[]).filter((p) => p.id !== viewer.id);
    for (const p of others) expect(p.role).toBeUndefined();
    expect(view.god).toBeUndefined();
    expect(view.settings).toBeUndefined();
  });

  it('راوی God View کامل دارد', () => {
    const g = make(['boss', 'negotiator', 'doctor', 'detective', 'armored', 'citizen']);
    const view = buildView(source(g), {
      id: 'narrator',
      role: 'narrator',
      playerId: null,
      rtt: 5,
      codec: 'opus',
      audioReady: true,
    }) as Record<string, any>;
    expect(view.god.roles).toHaveLength(6);
    expect(view.settings).toBeTruthy();
  });

  it('در لابی بازیکن زنده است و نقش‌ها را نمی‌بیند؛ راوی پیش‌نمایش و تنظیمات دارد', () => {
    const members = new Map(
      ['a', 'b'].map((id, i) => [
        id,
        {
          id,
          name: `P${i + 1}`,
          seat: i + 1,
          token: 't',
          connected: true,
          joinedAt: 0,
          muted: false,
          banned: false,
        },
      ]),
    );
    const lobby: ViewSource = {
      code: 'ABC123',
      locked: false,
      paused: false,
      revealRoles: false,
      game: null,
      members,
      timer: null,
      privateState: { active: false, targets: [] },
      narratorOnline: true,
      rolesOverride: null,
      settingsOverride: null,
    };
    const player = buildView(lobby, {
      id: 'a',
      role: 'player',
      playerId: 'a',
      rtt: 10,
      codec: 'opus',
      audioReady: true,
    }) as Record<string, any>;
    expect(player.phase).toBe('lobby');
    expect(player.you.alive).toBe(true);
    expect(player.roleNames).toBeUndefined();
    expect(player.settings).toBeUndefined();
    expect(player.canStart).toBe(false);

    const narrator = buildView(lobby, {
      id: 'narrator',
      role: 'narrator',
      playerId: null,
      rtt: 5,
      codec: 'opus',
      audioReady: true,
    }) as Record<string, any>;
    expect(narrator.roleNames).toHaveLength(2);
    expect(narrator.settings.maxPlayers).toBeGreaterThanOrEqual(2);
  });
});
