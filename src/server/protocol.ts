import { z } from 'zod';

/** پیام‌های JSON کلاینت → سرور */
export const clientMessage = z.discriminatedUnion('t', [
  z.object({ t: z.literal('hello'), name: z.string().min(1).max(24) }),
  z.object({ t: z.literal('narrator.create'), name: z.string().max(24).optional(), key: z.string().min(1).max(64).optional() }),
  z.object({ t: z.literal('narrator.join'), code: z.string().min(4).max(12), token: z.string().min(8) }),
  z.object({ t: z.literal('player.join'), code: z.string().min(4).max(12), name: z.string().min(1).max(24), token: z.string().optional() }),
  z.object({ t: z.literal('resume'), token: z.string().min(8) }),
  z.object({ t: z.literal('ping'), ts: z.number() }),
  z.object({ t: z.literal('audio.ready'), codec: z.enum(['opus', 'pcm16']).optional() }),
  z.object({ t: z.literal('audio.mute'), on: z.boolean() }),
  z.object({
    t: z.literal('game.start'),
    roles: z.array(z.string()).optional(),
    settings: z.record(z.unknown()).optional(),
  }),
  z.object({ t: z.literal('game.action'), kind: z.string().max(40), value: z.unknown().optional() }),
  z.object({
    t: z.literal('narrator.cmd'),
    cmd: z.string().max(40),
    value: z.unknown().optional(),
  }),
  z.object({ t: z.literal('settings.update'), settings: z.record(z.unknown()) }),
  z.object({ t: z.literal('report'), targetId: z.string().max(40), reason: z.string().max(120) }),
]);

export type ClientMessage = z.infer<typeof clientMessage>;

export function parseClientMessage(raw: string): ClientMessage | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const res = clientMessage.safeParse(json);
  return res.success ? res.data : null;
}
