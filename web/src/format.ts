import { freshInput, type AutonomyTotals, type Session, type UsageTotals } from '@ao/shared';

export function fmtTok(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 2 : 1)}M`;
}

/** "claude-router-sonnet-leaning-budget-capped[1m]" -> "sonnet-leaning · capped"; aliases stay as they are. */
export function shortModel(id: string): string {
  const m = /router-(\w+)-leaning(-budget-capped)?/.exec(id);
  return m ? `${m[1]}-leaning${m[2] ? ' · capped' : ''}` : id;
}

/** What the UI shows as one number: billable tokens, i.e. fresh input (uncached + cache writes) plus output. */
export const shownTokens = (t: UsageTotals): number => freshInput(t) + t.output;

export function fmtUsage(t: UsageTotals | undefined): string {
  if (!t) return '';
  return `${fmtTok(freshInput(t))} in · ${fmtTok(t.output)} out`;
}

/** Tooltip: the same plus what is not counted in "in" (cache reads) and the soft-budget unit. */
export function fmtUsageFull(t: UsageTotals | undefined): string {
  if (!t) return '';
  return `${fmtUsage(t)} · ${fmtTok(t.cacheRead)} cache read (not counted in "in") · ${fmtTok(t.weighted)} weighted`;
}

/** How long ago, short: "<1 min", "42 min", "3 h", "2 d". */
export function fmtAge(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return '<1 min';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return h < 48 ? `${h} h` : `${Math.floor(h / 24)} d`;
}

/** The project a session works on: the repo of its worktree, otherwise the last folder of its working directory. */
export function projectOf(s: Pick<Session, 'cwd' | 'worktree'>): string {
  return (s.worktree?.repo ?? s.cwd).replace(/\/+$/, '').split('/').pop() || s.cwd;
}

/** A duration, short: "<1 min", "35 min", "3 h 10 min". */
export function fmtDuration(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return '<1 min';
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
}

/** Share of worker time spent working rather than waiting on the user, as "84%"; undefined below one minute in total. */
export function autonomyShare(t: AutonomyTotals): string | undefined {
  const total = t.workingMs + t.waitingMs;
  return total < 60_000 ? undefined : `${Math.round((t.workingMs / total) * 100)}%`;
}
