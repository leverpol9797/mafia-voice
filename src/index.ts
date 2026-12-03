import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { RoomManager } from './server/rooms.js';
import type { Room } from './server/room.js';
import type { Client } from './server/types.js';
import { parseClientMessage } from './server/protocol.js';
import { normalizeRoomCode } from './server/ids.js';
import { narratorKeyOk } from './server/auth.js';

const PORT = Number(process.env.PORT ?? 3000);
const HOST = '0.0.0.0';
const DATA_DIR = resolve(process.env.DATA_DIR ?? './data');
const MAX_ROOMS = Number(process.env.MAX_ROOMS ?? 3);
const NARRATOR_KEY = process.env.NARRATOR_KEY ?? ''; // کلید صرفاً برای ساخت اتاق (بدون حساب کاربری)
const NARRATOR_RATE_LIMIT = 5;
const NARRATOR_RATE_WINDOW_MS = 60_000;

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const manager = new RoomManager(DATA_DIR, MAX_ROOMS);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

const PAGES: Record<string, string> = {
  '/': 'index.html',
  '/play': 'play.html',
  '/narrator': 'narrator.html',
  '/audio-test': 'audio-test.html',
  '/help': 'help.html',
  '/manifest.webmanifest': 'manifest.webmanifest',
  '/sw.js': 'sw.js',
};

function securityHeaders(res: ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; media-src 'self' blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  );
}

async function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
  let rel = PAGES[pathname];
  if (!rel) {
    if (pathname.startsWith('/css/') || pathname.startsWith('/js/') || pathname.startsWith('/assets/') || pathname.startsWith('/vendor/')) {
      rel = pathname.slice(1);
    } else {
      res.statusCode = 404;
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.end('404');
      return;
    }
  }
  const full = normalize(join(PUBLIC_DIR, rel));
  if (!full.startsWith(PUBLIC_DIR)) {
    res.statusCode = 403;
    res.end('403');
    return;
  }
  try {
    const st = await stat(full);
    if (!st.isFile()) throw new Error('not file');
    const data = await readFile(full);
    securityHeaders(res);
    res.setHeader('content-type', MIME[extname(full)] ?? 'application/octet-stream');
    const ext = extname(full);
    const cache =
      ext === '.html'
        ? 'no-store'
        : ext === '.woff2'
          ? 'public, max-age=86400'
          : 'no-cache';
    res.setHeader('cache-control', cache);
    res.statusCode = 200;
    res.end(data);
  } catch {
    res.statusCode = 404;
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.end('404');
  }
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  if (url.pathname === '/health') {
    const mem = process.memoryUsage();
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(
      JSON.stringify({
        ok: true,
        uptime: Math.round(process.uptime()),
        rooms: manager.stats().rooms,
        memMb: Math.round(mem.rss / 1024 / 1024),
        version: 1,
      }),
    );
    return;
  }
  if (url.pathname === '/stats') {
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(manager.stats()));
    return;
  }
  void serveStatic(req, res, url.pathname);
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

const ipCounts = new Map<string, number>();
const MAX_CONN_PER_IP = 40;
const narratorAttempts = new Map<string, { count: number; resetAt: number }>();
const joinAttempts = new Map<string, { count: number; resetAt: number }>();
const JOIN_RATE_LIMIT = 10;

// محافظت در برابر brute-force کد اتاق / توکن: شمارش تلاش‌های ناموفق به‌ازای هر IP
function joinRateBlocked(ip: string): boolean {
  const att = joinAttempts.get(ip);
  if (!att) return false;
  if (Date.now() > att.resetAt) { joinAttempts.delete(ip); return false; }
  return att.count >= JOIN_RATE_LIMIT;
}
function joinRateFail(ip: string): void {
  const att = joinAttempts.get(ip);
  if (!att || Date.now() > att.resetAt) joinAttempts.set(ip, { count: 1, resetAt: Date.now() + NARRATOR_RATE_WINDOW_MS });
  else att.count++;
}
function joinRateReset(ip: string): void { joinAttempts.delete(ip); }

function clientIp(req: IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.length) return xff.split(',')[0].trim();
  return req.socket.remoteAddress ?? 'unknown';
}

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

interface ConnState {
  room: Room | null;
  client: Client | null;
  ip: string;
  alive: boolean;
}

wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
  const ip = clientIp(req);
  const n = (ipCounts.get(ip) ?? 0) + 1;
  if (n > MAX_CONN_PER_IP) {
    ws.close(4029, 'too many connections');
    return;
  }
  ipCounts.set(ip, n);
  const state: ConnState = { room: null, client: null, ip, alive: true };

  const fail = (message: string) => {
    try {
      ws.send(JSON.stringify({ t: 'error', message }));
    } catch {
      /* ignore */
    }
  };

  ws.on('pong', () => {
    state.alive = true;
  });

  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      if (state.room && state.client) state.room.handleAudio(state.client, Buffer.from(data as Buffer));
      return;
    }
    const text = data.toString();
    if (text.length > 8192) return;
    const msg = parseClientMessage(text);
    if (!msg) return fail('پیام نامعتبر است.');

    if (state.room && state.client) {
      state.room.handleMessage(state.client, msg);
      return;
    }

    if (msg.t === 'narrator.create') {
      if (NARRATOR_KEY) {
        const key = typeof msg.key === 'string' ? msg.key : '';
        const ok = key.length === NARRATOR_KEY.length && narratorKeyOk(NARRATOR_KEY, key);
        const att = narratorAttempts.get(ip);
        const count = ok ? 0 : (att?.count ?? 0) + 1;
        if (!ok) {
          narratorAttempts.set(ip, { count, resetAt: Date.now() + NARRATOR_RATE_WINDOW_MS });
          if (count > NARRATOR_RATE_LIMIT) return fail('تعداد دفعات تلاش برای ساخت اتاق بیش از حد شد؛ بعداً امتحان کنید.');
          return fail('کلید راوی اشتباه است.');
        }
        narratorAttempts.delete(ip);
      }
      const room = manager.createRoom();
      if (!room) return fail('ظرفیت ساخت اتاق پر است؛ کمی بعد تلاش کنید.');
      const r = room.joinNarrator(ws, room.narratorToken, ip);
      if (!r.ok) return fail(r.error ?? 'خطا');
      state.room = room;
      state.client = room.narrator;
      ws.send(
        JSON.stringify({
          t: 'room.created',
          code: room.code,
          token: room.narratorToken,
          narratorUrl: `/narrator?code=${room.code}&token=${room.narratorToken}`,
          joinUrl: `/?room=${room.code}`,
        }),
      );
      return;
    }

    if (msg.t === 'narrator.join') {
      if (joinRateBlocked(ip)) return fail('تعداد دفعات تلاش بیش از حد شد؛ بعداً امتحان کنید.');
      const code = normalizeRoomCode(msg.code);
      const room = manager.get(code);
      if (!room) { joinRateFail(ip); return fail('اتاق پیدا نشد.'); }
      const r = room.joinNarrator(ws, msg.token, ip);
      if (!r.ok) { joinRateFail(ip); return fail(r.error ?? 'خطا'); }
      joinRateReset(ip);
      state.room = room;
      state.client = room.narrator;
      return;
    }

    if (msg.t === 'player.join') {
      if (joinRateBlocked(ip)) return fail('تعداد دفعات تلاش بیش از حد شد؛ بعداً امتحان کنید.');
      const code = normalizeRoomCode(msg.code);
      const room = manager.get(code);
      if (!room) { joinRateFail(ip); return fail('اتاق پیدا نشد. کد را بررسی کنید.'); }
      const r = room.joinPlayer(ws, msg.name, msg.token, ip);
      if (!r.ok) { joinRateFail(ip); return fail(r.error ?? 'ورود ممکن نشد.'); }
      joinRateReset(ip);
      state.room = room;
      state.client = [...room.clients.values()].find((c) => c.playerId === r.playerId) ?? null;
      return;
    }

    if (msg.t === 'resume') {
      if (joinRateBlocked(ip)) return fail('تعداد دفعات تلاش بیش از حد شد؛ بعداً امتحان کنید.');
      const found = manager.findByToken(msg.token);
      if (!found) { joinRateFail(ip); return fail('نشست پیدا نشد؛ دوباره با کد اتاق وارد شوید.'); }
      const member = found.room.members.get(found.playerId);
      if (!member) { joinRateFail(ip); return fail('نشست منقضی شده است.'); }
      const r = found.room.joinPlayer(ws, member.name, msg.token, ip);
      if (!r.ok) { joinRateFail(ip); return fail(r.error ?? 'اتصال مجدد ممکن نشد.'); }
      joinRateReset(ip);
      state.room = found.room;
      state.client = [...found.room.clients.values()].find((c) => c.playerId === r.playerId) ?? null;
      return;
    }

    fail('ابتدا وارد اتاق شوید.');
  });

  ws.on('close', () => {
    const left = (ipCounts.get(ip) ?? 1) - 1;
    if (left <= 0) ipCounts.delete(ip);
    else ipCounts.set(ip, left);
    if (state.room && state.client) state.room.disconnect(state.client);
  });

  ws.on('error', () => {
    /* ignore */
  });
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    const anyWs = ws as unknown as { __alive?: boolean };
    if (anyWs.__alive === false) {
      ws.terminate();
      continue;
    }
    anyWs.__alive = false;
    try {
      ws.ping();
    } catch {
      /* ignore */
    }
  }
}, 30_000);
heartbeat.unref();

const ticker = setInterval(() => manager.tick(Date.now()), 1000);
ticker.unref();

server.listen(PORT, HOST, () => {
  console.log(`[server] listening on ${HOST}:${PORT} (public=${PUBLIC_DIR}, data=${DATA_DIR})`);
});

function shutdown(sig: string): void {
  console.log(`[server] ${sig} received, saving snapshot`);
  try {
    manager.save();
  } catch {
    /* ignore */
  }
  clearInterval(ticker);
  clearInterval(heartbeat);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
