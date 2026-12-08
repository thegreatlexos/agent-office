import fs from 'node:fs';
import path from 'node:path';
import type { BossCall } from '@ao/shared';
import { DATA_DIR } from './config';

const FILE = path.join(DATA_DIR, 'boss-calls.jsonl');
const recent: BossCall[] = [];

const clip = (v: unknown): unknown => (typeof v === 'string' && v.length > 600 ? `${v.slice(0, 599)}…` : v);

/** Every Agent Office tool call the Boss makes, plus the server's decisions on them. Kept in memory and on disk. */
export function recordCall(tool: string, args: Record<string, unknown>, outcome?: string): void {
  const entry: BossCall = { ts: Date.now(), tool, args: Object.fromEntries(Object.entries(args ?? {}).map(([k, v]) => [k, clip(v)])), outcome };
  recent.push(entry);
  if (recent.length > 500) recent.shift();
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(FILE, `${JSON.stringify(entry)}\n`);
  } catch {
    /* audit must never break a tool call */
  }
}

export function recentCalls(since = 0): BossCall[] {
  return recent.filter((c) => c.ts >= since);
}
