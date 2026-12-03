/**
 * شبیه‌سازی کامل بازی با بات‌ها.
 * راوی و بازیکنان همه بات هستند؛ هدف، تست end-to-end سرور واقعی است:
 *  - چرخه‌ی کامل شب/روز/رأی/دفاعیه/برد
 *  - مسیریابی صدا (فریم مافیا نباید به شهروند برسد)
 *  - reconnect
 *
 * اجرا:  npm run simulate   (سرور باید روی localhost:3000 بالا باشد)
 *        BASE=ws://host:port/ws npm run simulate
 */
import WebSocket from 'ws';

const BASE = process.env.BASE || 'ws://127.0.0.1:3000/ws';
const PLAYERS = Number(process.env.PLAYERS || 6);

interface Msg {
  t: string;
  [k: string]: unknown;
}

class Bot {
  ws: WebSocket;
  latest: Record<string, any> | null = null;
  private waiters: { pred: (s: any) => boolean; resolve: (s: any) => void; timer: NodeJS.Timeout }[] = [];
  binaryCount = 0;
  errors: string[] = [];
  token = '';
  seat = 0;
  name: string;

  constructor(name: string, private onBinary?: (b: Buffer) => void) {
    this.name = name;
    this.ws = new WebSocket(BASE);
    this.ws.on('message', (data, isBinary) => {
      if (isBinary) {
        this.binaryCount++;
        this.onBinary?.(data as Buffer);
        return;
      }
      let msg: any;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg.t === 'state') {
        this.latest = msg;
        for (const w of [...this.waiters]) {
          if (w.pred(msg)) {
            clearTimeout(w.timer);
            this.waiters = this.waiters.filter((x) => x !== w);
            w.resolve(msg);
          }
        }
      } else if (msg.t === 'hello') {
        this.token = msg.token || '';
        this.seat = msg.seat || 0;
      } else if (msg.t === 'error') {
        this.errors.push(msg.message);
      }
    });
  }

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('open timeout')), 5000);
      this.ws.once('open', () => {
        clearTimeout(t);
        resolve();
      });
      this.ws.once('error', (e) => {
        clearTimeout(t);
        reject(e);
      });
    });
  }

  send(obj: unknown): void {
    this.ws.send(JSON.stringify(obj));
  }

  waitState(pred: (s: any) => boolean, ms = 5000): Promise<any> {
    if (this.latest && pred(this.latest)) return Promise.resolve(this.latest);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new Error(`state timeout (${this.name})`));
      }, ms);
      this.waiters.push({ pred, resolve, timer });
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

function frame(seat: number, seq: number): Buffer {
  const buf = Buffer.alloc(10 + 12);
  buf[0] = 0xa1;
  buf[1] = 1; // opus
  buf[2] = seat;
  buf[3] = 0;
  buf.writeUInt16BE(seq & 0xffff, 4);
  buf.writeUInt32BE(Date.now() & 0xffffffff, 6);
  buf.fill(7, 10);
  return buf;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log(`[sim] connecting to ${BASE}`);
  const narrator = new Bot('narrator');
  await narrator.open();
  narrator.send({ t: 'narrator.create', key: process.env.NARRATOR_KEY || undefined });
  const created = await new Promise<any>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('room create timeout')), 5000);
    narrator.ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const m = JSON.parse(data.toString());
      if (m.t === 'room.created') {
        clearTimeout(t);
        resolve(m);
      }
    });
  });
  const code = created.code as string;
  const ntoken = created.token as string;
  console.log(`[sim] room ${code}`);

  // narrator rejoins with token on the same socket is already done; state comes
  await narrator.waitState((s) => s.phase === 'lobby');

  const players: Bot[] = [];
  for (let i = 0; i < PLAYERS; i++) {
    const b = new Bot(`P${i + 1}`);
    await b.open();
    b.send({ t: 'player.join', code, name: `P${i + 1}` });
    await b.waitState((s) => s.phase === 'lobby');
    players.push(b);
  }
  console.log(`[sim] ${players.length} players joined`);

  narrator.send({ t: 'narrator.cmd', cmd: 'start' });
  let st = await narrator.waitState((s) => s.phase === 'night');
  console.log(`[sim] game started — night ${st.night}`);

  let guard = 0;
  while (st.phase !== 'ended' && guard++ < 40) {
    const g = st.god;
    const roles: any[] = g.roles;
    const alive = roles.filter((p) => p.alive);
    const mafia = alive.filter((p) => p.team === 'mafia');
    const citizens = alive.filter((p) => p.team === 'citizen');

    // ---- night ----
    narrator.send({ t: 'narrator.cmd', cmd: 'night.step', value: { step: 'mafia' } });
    await sleep(40);
    if (mafia.length && citizens.length) {
      narrator.send({
        t: 'narrator.cmd',
        cmd: 'night.action',
        value: { kind: 'mafia', targetId: citizens[0].id },
      });
      // فریم صدای مافیا: فقط مافیا و راوی باید دریافت کنند
      const mafiaBot = players.find((p) => p.seat === mafia[0].seat)!;
      const citizenBot = players.find((p) => p.seat === citizens[0].seat)!;
      const beforeCitizen = citizenBot.binaryCount;
      const beforeMafia = mafia.filter((m) => m.seat !== mafia[0].seat).map((m) => players.find((p) => p.seat === m.seat)!);
      const beforeMafiaCounts = beforeMafia.map((b) => b.binaryCount);
      for (let i = 0; i < 5; i++) mafiaBot.ws.send(frame(mafia[0].seat, i));
      await sleep(120);
      const citizenLeak = citizenBot.binaryCount - beforeCitizen;
      const mafiaGot = beforeMafia.map((b, i) => b.binaryCount - beforeMafiaCounts[i]);
      console.log(`[sim] audio: citizen leaked=${citizenLeak} mafiaReceived=${mafiaGot.join(',')}`);
      if (citizenLeak !== 0) throw new Error('AUDIO LEAK: citizen received mafia audio');
    }
    narrator.send({ t: 'narrator.cmd', cmd: 'night.step', value: { step: 'doctor' } });
    await sleep(20);
    if (alive.some((p) => p.role === 'doctor')) {
      narrator.send({ t: 'narrator.cmd', cmd: 'night.action', value: { kind: 'doctor', targets: [] } });
    }
    narrator.send({ t: 'narrator.cmd', cmd: 'night.step', value: { step: 'detective' } });
    await sleep(20);
    if (citizens.length) {
      narrator.send({ t: 'narrator.cmd', cmd: 'night.action', value: { kind: 'detective', targetId: citizens[0].id } });
    }
    narrator.send({ t: 'narrator.cmd', cmd: 'night.resolve' });
    st = await narrator.waitState((s) => s.god?.lastNightResult?.night === st.night);
    console.log(`[sim] night ${st.night} resolved — deaths: ${st.god.lastNightResult.deaths.length}`);
    if (st.winner) {
      narrator.send({ t: 'narrator.cmd', cmd: 'end' });
      st = await narrator.waitState((s) => s.phase === 'ended');
      break;
    }

    // ---- morning ----
    narrator.send({ t: 'narrator.cmd', cmd: 'morning.begin' });
    st = await narrator.waitState((s) => s.phase === 'morning');
    narrator.send({ t: 'narrator.cmd', cmd: 'day.begin' });
    st = await narrator.waitState((s) => s.phase === 'day');

    // همه‌ی نوبت‌ها را رد کن تا رأی‌گیری شروع شود
    let safety = 0;
    while (st.phase === 'day' && safety++ < 20) {
      narrator.send({ t: 'narrator.cmd', cmd: 'day.next' });
      await sleep(30);
      st = narrator.latest!;
    }
    if (st.phase !== 'voting') {
      console.log(`[sim] after day phase=${st.phase}`);
      if (st.phase === 'night') continue;
    }

    // ---- vote ----
    if (st.phase === 'voting') {
      for (const b of players) {
        const me = st.players.find((p: any) => p.seat === b.seat);
        if (!me?.alive) continue;
        const target = st.players.find((p: any) => p.alive && p.id !== me.id);
        if (target) b.send({ t: 'game.action', kind: 'vote', value: { targetId: target.id } });
      }
      await sleep(60);
      narrator.send({ t: 'narrator.cmd', cmd: 'vote.close' });
      await sleep(80);
      st = narrator.latest!;
      console.log(`[sim] vote closed — phase=${st.phase} candidates=${st.god.candidates.length}`);

      if (st.phase === 'defense') {
        let s2 = 0;
        while (st.phase === 'defense' && s2++ < 10) {
          narrator.send({ t: 'narrator.cmd', cmd: 'defense.next' });
          await sleep(40);
          st = narrator.latest!;
        }
      }
      if (st.phase === 'final_vote') {
        for (const b of players) {
          const me = st.players.find((p: any) => p.seat === b.seat);
          if (!me?.alive) continue;
          const cand = st.god.candidates[0];
          if (cand) b.send({ t: 'game.action', kind: 'final.vote', value: { targetId: cand } });
        }
        await sleep(60);
        const cand = st.god.candidates[0];
        narrator.send({ t: 'narrator.cmd', cmd: 'final.decide', value: { targetId: cand ?? null } });
        await sleep(80);
        st = narrator.latest!;
        if (st.phase === 'last_words') {
          narrator.send({ t: 'narrator.cmd', cmd: 'lastwords.end' });
          await sleep(80);
          st = narrator.latest!;
        }
      } else if (st.phase === 'night') {
        // closeVotingFlow خودش شب بعد را شروع کرده است
      }
    }

    if (st.winner) {
      narrator.send({ t: 'narrator.cmd', cmd: 'end' });
      st = await narrator.waitState((s) => s.phase === 'ended');
      break;
    }
  }

  // ---- reconnect test ----
  const p0 = players[0];
  const token0 = p0.token;
  p0.close();
  await sleep(150);
  const p0b = new Bot('P1-reconnect');
  await p0b.open();
  p0b.send({ t: 'player.join', code, name: 'P1', token: token0 });
  const rs = await p0b.waitState((s) => s.phase === 'ended' || s.players.some((p: any) => p.you), 5000).catch(() => null);
  console.log(`[sim] reconnect: ${rs ? 'ok' : 'failed'}`);

  console.log(`[sim] done — winner=${st.winner} phase=${st.phase}`);
  narrator.close();
  for (const b of players) b.close();
  p0b.close();
  process.exit(0);
}

main().catch((e) => {
  console.error('[sim] FAILED', e);
  process.exit(1);
});
