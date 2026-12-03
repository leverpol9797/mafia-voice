import { describe, it, expect, afterEach } from 'vitest';
import { Room } from '../src/server/room.js';
import type { Client, Member } from '../src/server/types.js';

type FakeWs = { readyState: number; sent: unknown[]; send(s: string): void; close(): void };
const fakeWs = (): FakeWs => ({ readyState: 1, sent: [], send(s: string) { this.sent.push(JSON.parse(s)); }, close() {} });

function setupRoom(playerCount = 6) {
  const room = new Room('ABC123', 'narrator-token-123456');
  const nws = fakeWs();
  room.joinNarrator(nws as unknown as Parameters<Room['joinNarrator']>[0], room.narratorToken, 'narrator-ip');
  const narrator = room.narrator as Client;
  const ids: string[] = [];
  for (let i = 1; i <= playerCount; i++) {
    const ws = fakeWs();
    const r = room.joinPlayer(ws as unknown as Parameters<Room['joinPlayer']>[0], `P${i}`, undefined, `ip-${i}`);
    ids.push(r.playerId!);
  }
  return { room, narrator, ids };
}

describe('انتخاب بازیکن + توزیع رندوم نقش', () => {
  let rooms: Room[] = [];
  afterEach(() => { for (const r of rooms) r.clearTimer(); rooms = []; });

  it('راوی زیرمجموعه انتخاب می‌کند؛ نقش‌های انتخاب‌شده بین آن‌ها رندوم توزیع می‌شود', () => {
    const { room, narrator, ids } = setupRoom(6);
    rooms.push(room);
    const selected = ids.slice(0, 4);
    room.handleMessage(narrator, { t: 'narrator.cmd', cmd: 'players.select', value: { playerIds: selected } });
    expect(room.selectedPlayerIds).toEqual(selected);

    const roles = ['boss', 'mafia', 'doctor', 'citizen'];
    room.handleMessage(narrator, { t: 'narrator.cmd', cmd: 'roles.set', value: { roles } });
    room.handleMessage(narrator, { t: 'narrator.cmd', cmd: 'start' });

    const g = room.game!;
    expect(g).toBeTruthy();
    // فقط ۴ بازیکن انتخاب‌شده در بازی هستند
    expect(g.state.players).toHaveLength(4);
    const inGame = g.state.players.map((p) => p.id).sort();
    expect(inGame).toEqual([...selected].sort());
    // غیر انتخاب‌شده‌ها در بازی نیستند
    for (const id of ids.slice(4)) expect(g.byId(id)).toBeUndefined();
    // مجموعه‌ی نقش‌ها دقیقاً همان نقش‌های انتخاب‌شده است
    const assigned = g.state.players.map((p) => p.role).sort();
    expect(assigned).toEqual([...roles].sort());
    // هر بازیکن نقش خودش را دارد
    for (const p of g.state.players) expect(p.originalRole).toBe(p.role);
  });

  it('بدون انتخاب، همه‌ی اعضا وارد می‌شوند (نقش‌های انتخاب‌شده با تعداد برابر)', () => {
    const { room, narrator } = setupRoom(4);
    rooms.push(room);
    expect(room.selectedPlayerIds).toBeNull();
    expect(room.effectiveMembers()).toHaveLength(4);
    room.handleMessage(narrator, { t: 'narrator.cmd', cmd: 'start' });
    expect(room.game!.state.players).toHaveLength(4);
  });

  it('حداقل ۴ بازیکن انتخاب‌شده لازم است', () => {
    const { room, narrator, ids } = setupRoom(5);
    rooms.push(room);
    room.handleMessage(narrator, { t: 'narrator.cmd', cmd: 'players.select', value: { playerIds: ids.slice(0, 3) } });
    room.handleMessage(narrator, { t: 'narrator.cmd', cmd: 'start' });
    expect(room.game).toBeNull();
  });

  it('توزیع نقش رندوم است (ترتیب صندلی‌ها بین دو بازی می‌تواند عوض شود)', () => {
    const run = () => {
      const { room, narrator } = setupRoom(4);
      rooms.push(room);
      room.handleMessage(narrator, { t: 'narrator.cmd', cmd: 'roles.set', value: { roles: ['boss', 'mafia', 'doctor', 'citizen'] } });
      room.handleMessage(narrator, { t: 'narrator.cmd', cmd: 'start' });
      const order = room.game!.state.players.slice().sort((a, b) => a.seat - b.seat).map((p) => p.role).join(',');
      room.clearTimer();
      return order;
    };
    const orders = new Set<string>();
    for (let i = 0; i < 12; i++) orders.add(run());
    // با ۴! = ۲۴ جایگشت ممکن، چند بار تکرار به یک ترتیب خاص منجر نمی‌شود
    expect(orders.size).toBeGreaterThan(1);
  });
});
