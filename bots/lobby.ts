/**
 * ساخت اتاق + اتصال چند بازیکن فیک و نگه‌داشتن اتصال (برای تست دستی UI).
 * اجرا: npx tsx bots/lobby.ts [count]
 */
import WebSocket from 'ws';

const BASE = process.env.BASE || 'ws://127.0.0.1:3000/ws';
const COUNT = Number(process.argv[2] || 6);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const narrator = new WebSocket(BASE);
  const created = await new Promise<any>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), 5000);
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

  const sockets: WebSocket[] = [narrator];
  for (let i = 1; i <= COUNT; i++) {
    const ws = new WebSocket(BASE);
    await new Promise<void>((res, rej) => {
      ws.on('open', () => res());
      ws.on('error', rej);
    });
    ws.send(JSON.stringify({ t: 'player.join', code: created.code, name: `بازیکن ${i}` }));
    sockets.push(ws);
    await sleep(80);
  }

  console.log(
    JSON.stringify({
      code: created.code,
      token: created.token,
      narratorUrl: `http://localhost:3000${created.narratorUrl}`,
      playUrl: `http://localhost:3000${created.joinUrl}`,
    }),
  );

  setInterval(() => {
    for (const ws of sockets) {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'ping', at: Date.now() }));
    }
  }, 15000);

  process.on('SIGTERM', () => process.exit(0));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
