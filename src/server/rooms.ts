import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Room } from './room.js';
import { roomCode, token } from './ids.js';
import type { RoomSnapshot } from './types.js';

const IDLE_MS = 30 * 60 * 1000; // ۳۰ دقیقه بی‌استفاده → حذف خودکار اتاق

export class RoomManager {
  rooms = new Map<string, Room>();
  private saveTimer: NodeJS.Timeout | null = null;
  private file: string;
  private lastSave = 0;

  constructor(
    private dataDir: string,
    private maxRooms = Number(process.env.MAX_ROOMS ?? 3),
  ) {
    this.file = join(dataDir, 'rooms.json');
    try {
      mkdirSync(dataDir, { recursive: true });
    } catch {
      /* ignore */
    }
    console.log(`[rooms] data=${dataDir} file=${this.file} exists=${existsSync(this.file)}`);
    this.load();
  }

  load(): void {
    if (!existsSync(this.file)) return;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as { rooms: RoomSnapshot[] };
      for (const snap of raw.rooms ?? []) {
        const room = Room.fromSnapshot(snap);
        room.onDirty = () => this.scheduleSave();
        this.rooms.set(room.code, room);
      }
      console.log(`[rooms] restored ${this.rooms.size}`);
    } catch (e) {
      console.error('[rooms] snapshot load failed', (e as Error).message);
    }
  }

  scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save();
    }, 400);
  }

  save(): void {
    try {
      const payload = JSON.stringify({
        savedAt: Date.now(),
        rooms: [...this.rooms.values()].map((r) => r.snapshot()),
      });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, payload);
      renameSync(tmp, this.file);
      this.lastSave = Date.now();
    } catch (e) {
      console.error('[rooms] save failed', (e as Error).message);
    }
  }

  createRoom(): Room | null {
    if (this.rooms.size >= this.maxRooms) {
      // پاک‌سازی اتاق‌های خالی قدیمی
      for (const [code, r] of this.rooms) {
        if (r.clients.size === 0 && Date.now() - r.lastActivity > 60_000) this.rooms.delete(code);
      }
      if (this.rooms.size >= this.maxRooms) return null;
    }
    let code = roomCode();
    let guard = 0;
    while (this.rooms.has(code) && guard++ < 20) code = roomCode();
    const room = new Room(code, token(24));
    room.onDirty = () => this.scheduleSave();
    this.rooms.set(code, room);
    this.scheduleSave();
    return room;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code);
  }

  findByToken(tok: string): { room: Room; playerId: string } | null {
    for (const room of this.rooms.values()) {
      for (const m of room.members.values()) {
        if (m.token === tok) return { room, playerId: m.id };
      }
    }
    return null;
  }

  tick(now: number): void {
    for (const [code, room] of this.rooms) {
      room.tick(now);
      if (room.clients.size === 0 && now - room.lastActivity > IDLE_MS) {
        this.rooms.delete(code);
        this.scheduleSave();
      }
    }
  }

  stats() {
    return {
      rooms: this.rooms.size,
      detail: [...this.rooms.values()].map((r) => r.stats()),
      lastSave: this.lastSave,
    };
  }
}
