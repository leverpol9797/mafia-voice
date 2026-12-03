/**
 * بنچ رله‌ی صدا: N بازیکن، چند گوینده‌ی هم‌زمان، اندازه‌گیری CPU/RAM و نرخ تحویل.
 * اجرا: npx tsx bots/audioload.ts [players] [seconds] [fps]
 * سرور باید روی localhost:3000 بالا باشد (DATA_DIR دلخواه).
 */
import WebSocket from 'ws';
import { readFileSync } from 'node:fs';

const BASE = process.env.BASE || 'ws://127.0.0.1:3000/ws';
const PLAYERS = Number(process.argv[2] || 10);
const SECONDS = Number(process.argv[3] || 20);
const FPS = Number(process.argv[4] || 50);
const FRAME_BYTES = Number(process.env.FRAME_BYTES || 70); // Opus 24kbps @20ms + 10B header
const SERVER_PID = process.env.SERVER_PID || '';

interface Bot {
  ws: WebSocket;
  seat: number;
  id: string;
  received: number;
  bytes: number;
  errors: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function frame(seat: number, seq: number): Buffer {
  const buf = Buffer.alloc(FRAME_BYTES);
  buf[0] = 0xa1;
  buf[1] = 1;
  buf[2] = seat & 0xff;
  buf[3] = 0;
  buf.writeUInt16BE(seq & 0xffff, 4);
  buf.writeUInt32BE(Date.now() & 0xffffffff, 6);
  buf.fill(7, 10);
  return buf;
}

function cpuTimes(pid: string): { cpu: number; rss: number } | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8').split(' ');
    const cpu = (Number(stat[13]) + Number(stat[14])) / 100; // seconds
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    const rss = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] || 0) / 1024;
    return { cpu, rss };
  } catch {
    return null;
  }
}

async function main() {
  const narrator = new WebSocket(BASE);
  const created = await new Promise<any>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('create timeout')), 5000);
    narrator.on('open', () => narrator.send(JSON.stringify({ t: 'narrator.create', key: process.env.NARRATOR_KEY || undefined })));
    narrator.on('message', (d, bin) => {
      if (bin) return;
      const m = JSON.parse(d.toString());
      if (m.t === 'room.created') {
        clearTimeout(t);
        resolve(m);
      }
    });
  });

  let latest: any = null;
  narrator.on('message', (d, bin) => {
    if (bin) return;
    const m = JSON.parse(d.toString());
    if (m.t === 'state') latest = m;
  });

  const bots: Bot[] = [];
  for (let i = 0; i < PLAYERS; i++) {
    const ws = new WebSocket(BASE);
    const bot: Bot = { ws, seat: 0, id: '', received: 0, bytes: 0, errors: 0 };
    ws.on('message', (d, bin) => {
      if (bin) {
        bot.received++;
        bot.bytes += (d as Buffer).length;
        return;
      }
      const m = JSON.parse(d.toString());
      if (m.t === 'hello') bot.seat = m.seat;
      if (m.t === 'state') {
        const me = m.you?.playerId;
        if (me) bot.id = me;
      }
      if (m.t === 'error') bot.errors++;
    });
    await new Promise<void>((res, rej) => {
      ws.on('open', () => res());
      ws.on('error', rej);
    });
    ws.send(JSON.stringify({ t: 'player.join', code: created.code, name: `L${i + 1}` }));
    bots.push(bot);
    await sleep(60);
  }
  await sleep(300);
  narrator.send(JSON.stringify({ t: 'narrator.cmd', cmd: 'start' }));
  await sleep(300);
  narrator.send(JSON.stringify({ t: 'narrator.cmd', cmd: 'night.step', value: { step: 'mafia' } }));
  await sleep(200);

  const mafia = latest?.god?.roles?.filter((r: any) => r.team === 'mafia') || [];
  const speakers = bots.filter((b) => mafia.some((m: any) => m.seat === b.seat));
  const listeners = bots.filter((b) => !speakers.includes(b));
  console.log(
    `[bench] room=${created.code} players=${PLAYERS} mafiaSpeakers=${speakers.length} listeners=${listeners.length} ${SECONDS}s @${FPS}fps`,
  );

  const before = SERVER_PID ? cpuTimes(SERVER_PID) : null;
  const start = Date.now();
  const sentPer = { count: 0 };
  const timers = speakers.map((b) => {
    let seq = 0;
    return setInterval(() => {
      if (b.ws.readyState !== WebSocket.OPEN) return;
      b.ws.send(frame(b.seat, seq++));
      sentPer.count++;
    }, Math.round(1000 / FPS));
  });

  await sleep(SECONDS * 1000);
  timers.forEach(clearInterval);
  await sleep(500);

  const elapsed = (Date.now() - start) / 1000;
  const after = SERVER_PID ? cpuTimes(SERVER_PID) : null;
  const received = bots.reduce((a, b) => a + b.received, 0);
  const bytes = bots.reduce((a, b) => a + b.bytes, 0);
  const cpuPct = before && after ? ((after.cpu - before.cpu) / elapsed) * 100 : null;
  const rss = after?.rss ?? null;

  console.log(`[bench] frames sent=${sentPer.count} delivered=${received} bytes=${(bytes / 1024).toFixed(1)}KB`);
  console.log(
    `[bench] throughput=${(received / elapsed).toFixed(0)} frames/s egress=${((bytes * 8) / elapsed / 1000).toFixed(0)} kbps`,
  );
  if (cpuPct !== null) console.log(`[bench] server cpu=${cpuPct.toFixed(1)}% rss=${rss?.toFixed(1)}MB`);
  if (received === 0) console.log('[bench] WARN: no audio delivered (check phase/channel)');

  narrator.close();
  for (const b of bots) b.ws.close();
  process.exit(0);
}

main().catch((e) => {
  console.error('[bench] failed', e);
  process.exit(1);
});
