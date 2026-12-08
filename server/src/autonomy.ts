import fs from 'node:fs';
import path from 'node:path';
import type { AutonomySummary, AutonomyTotals, Session } from '@ao/shared';
import { DATA_DIR } from './config';

/** The statuses that count: a worker running on its own, or a worker waiting on the user. */
type Counted = 'working' | 'question';
type Days = Record<string, AutonomyTotals>;

const KEEP_DAYS = 30;

const counted = (s: Session): Counted | undefined =>
  s.archetype !== 'boss' && (s.status === 'working' || s.status === 'question') ? s.status : undefined;

/** Local date as YYYY-MM-DD, the same day boundary the daily notes use. */
export const dayKey = (t: number): string => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const nextMidnight = (t: number): number => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
};

/** The keys of the last `n` local days, today first. Calendar arithmetic, so a 23- or 25-hour day is still one day. */
const lastDays = (now: number, n: number): string[] => {
  const d = new Date(now);
  return Array.from({ length: n }, (_, i) => dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - i).getTime()));
};

/** Adds the span [from, to) to `days`, split at local midnight so each part lands on its own day. */
export function addSpan(days: Days, status: Counted, from: number, to: number): void {
  for (let t = from; t < to;) {
    const end = Math.min(to, nextMidnight(t));
    const day = (days[dayKey(t)] ??= { workingMs: 0, waitingMs: 0 });
    if (status === 'working') day.workingMs += end - t;
    else day.waitingMs += end - t;
    t = end;
  }
}

/**
 * Measures how long workers run on their own versus wait on the user, per local day. Feed it every session change
 * with `observe`; it counts the time a session spent in its previous status. Time while the server was down is not
 * counted: a session seen for the first time starts counting from that moment.
 */
export class AutonomyMeter {
  private open = new Map<string, { status: Counted; since: number }>();
  private days: Days;

  constructor(private file = path.join(DATA_DIR, 'autonomy.json')) {
    try {
      this.days = JSON.parse(fs.readFileSync(file, 'utf8')) as Days;
    } catch {
      this.days = {};
    }
  }

  observe(s: Session, now = Date.now()): void {
    this.track(s.id, counted(s), now);
  }

  /** A removed session: closes its open span. */
  forget(id: string, now = Date.now()): void {
    this.track(id, undefined, now);
  }

  summary(now = Date.now()): AutonomySummary {
    const days: Days = structuredClone(this.days);
    for (const o of this.open.values()) addSpan(days, o.status, o.since, now);
    const sum = (keys: string[]): AutonomyTotals => keys.reduce(
      (t, k) => ({ workingMs: t.workingMs + (days[k]?.workingMs ?? 0), waitingMs: t.waitingMs + (days[k]?.waitingMs ?? 0) }),
      { workingMs: 0, waitingMs: 0 },
    );
    return { today: sum(lastDays(now, 1)), d7: sum(lastDays(now, 7)) };
  }

  private track(id: string, next: Counted | undefined, now: number): void {
    const cur = this.open.get(id);
    if (cur?.status === next) return;
    if (cur) {
      addSpan(this.days, cur.status, cur.since, now);
      this.save(now);
    }
    if (next) this.open.set(id, { status: next, since: now });
    else this.open.delete(id);
  }

  private save(now: number): void {
    const oldest = lastDays(now, KEEP_DAYS).at(-1)!;
    for (const k of Object.keys(this.days)) if (k < oldest) delete this.days[k];
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.days));
  }
}
