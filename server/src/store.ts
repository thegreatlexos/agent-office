import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { Session } from '@ao/shared';
import { DATA_DIR } from './config';

const FILE = path.join(DATA_DIR, 'sessions.json');

export class SessionStore extends EventEmitter {
  private sessions = new Map<string, Session>();
  private saveTimer: NodeJS.Timeout | undefined;

  constructor() {
    super();
    try {
      const raw = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Session[];
      for (const s of raw) this.sessions.set(s.id, s);
    } catch {
      /* first run */
    }
  }

  list(): Session[] {
    return [...this.sessions.values()];
  }

  get(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  upsert(session: Session): void {
    this.sessions.set(session.id, session);
    this.emit('upsert', session);
    this.scheduleSave();
  }

  patch(id: string, changes: Partial<Session>): Session | undefined {
    const cur = this.sessions.get(id);
    if (!cur) return undefined;
    const next = { ...cur, ...changes };
    this.upsert(next);
    return next;
  }

  remove(id: string): void {
    if (this.sessions.delete(id)) {
      this.emit('remove', id);
      this.scheduleSave();
    }
  }

  private scheduleSave(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(FILE, JSON.stringify(this.list(), null, 2));
    }, 300);
  }
}
