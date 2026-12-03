import { describe, expect, it } from 'vitest';
import {
  canHear,
  channelFor,
  decodeFrame,
  encodeFrame,
  type RoutingView,
} from '../src/server/audio.js';

function view(over: Partial<RoutingView> = {}): RoutingView {
  return {
    phase: 'night',
    nightStep: 'mafia',
    speakingId: null,
    challengerId: null,
    spotlightId: null,
    privateActive: false,
    privateTargets: [],
    deadChannel: true,
    narratorId: 'narrator',
    players: [
      { id: 'boss', alive: true, mafia: true },
      { id: 'maf', alive: true, mafia: true },
      { id: 'doc', alive: true, mafia: false },
      { id: 'dead', alive: false, mafia: false },
    ],
    ...over,
  };
}

describe('هدرفریم صدا', () => {
  it('encode/decode گردش کامل دارد', () => {
    const buf = encodeFrame({
      codec: 'opus',
      seat: 3,
      flags: 1,
      seq: 65530,
      ts: 123456,
      payload: Buffer.from([1, 2, 3, 4]),
    });
    const f = decodeFrame(buf);
    expect(f?.codec).toBe('opus');
    expect(f?.seat).toBe(3);
    expect(f?.seq).toBe(65530);
    expect(f?.ts).toBe(123456);
    expect(f?.payload).toEqual(Buffer.from([1, 2, 3, 4]));
  });

  it('فریم خراب یا بزرگ رد می‌شود', () => {
    expect(decodeFrame(Buffer.from([0, 0, 0]))).toBeNull();
    expect(decodeFrame(Buffer.alloc(2000))).toBeNull();
  });
});

describe('مسیریابی کانال‌ها', () => {
  it('شب: فقط مافیا می‌تواند صحبت کند و فقط مافیا و راوی می‌شنوند', () => {
    const v = view();
    expect(channelFor(v, 'boss')).toBe('mafia');
    expect(channelFor(v, 'doc')).toBe('none');
    expect(canHear(v, 'maf', 'boss', 'mafia')).toBe(true);
    expect(canHear(v, 'narrator', 'boss', 'mafia')).toBe(true);
    expect(canHear(v, 'doc', 'boss', 'mafia')).toBe(false);
    expect(canHear(v, 'dead', 'boss', 'mafia')).toBe(false);
  });

  it('شب: شهروند نمی‌تواند صحبت کند حتی اگر میکروفونش باز باشد', () => {
    expect(channelFor(view(), 'doc')).toBe('none');
  });

  it('روز: فقط نفر نوبت و چالش‌گیرنده', () => {
    const v = view({ phase: 'day', speakingId: 'doc', challengerId: 'maf' });
    expect(channelFor(v, 'doc')).toBe('public');
    expect(channelFor(v, 'maf')).toBe('public');
    expect(channelFor(v, 'boss')).toBe('none');
    expect(canHear(v, 'boss', 'doc', 'public')).toBe(true);
    expect(canHear(v, 'dead', 'doc', 'public')).toBe(true);
  });

  it('کانال مرده‌ها فقط برای مرده‌ها', () => {
    const v = view({ phase: 'day', speakingId: 'boss' });
    expect(channelFor(v, 'dead')).toBe('dead');
    expect(canHear(v, 'boss', 'dead', 'dead')).toBe(false);
    expect(canHear(v, 'doc', 'dead', 'dead')).toBe(false);
    expect(canHear(v, 'narrator', 'dead', 'dead')).toBe(true);
  });

  it('کانال خصوصی راوی فقط به هدف‌ها می‌رسد', () => {
    const v = view({ privateActive: true, privateTargets: ['doc'] });
    expect(channelFor(v, 'narrator')).toBe('private');
    expect(canHear(v, 'doc', 'narrator', 'private')).toBe(true);
    expect(canHear(v, 'boss', 'narrator', 'private')).toBe(false);
  });

  it('راوی در شب برای همه شنیده می‌شود', () => {
    const v = view({ nightStep: 'intro' });
    expect(channelFor(v, 'narrator')).toBe('public');
    expect(canHear(v, 'doc', 'narrator', 'public')).toBe(true);
    expect(canHear(v, 'dead', 'narrator', 'public')).toBe(true);
  });

  it('در رأی‌گیری هیچ‌کس صحبت نمی‌کند', () => {
    const v = view({ phase: 'voting' });
    expect(channelFor(v, 'boss')).toBe('none');
    expect(channelFor(v, 'narrator')).toBe('public');
  });
});
