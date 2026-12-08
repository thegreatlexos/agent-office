import { LIVE_STATUSES, type Session } from '@ao/shared';

/** Stale sessions younger than this stay in the Boss's default list: it offers them for review at the opening. */
export const STALE_LISTED_MINUTES = 1440;
/** Ended sessions in the default list, most recent first: enough to resume what was just stopped. */
export const ENDED_LISTED = 10;
const TEXT_MAX = 100;

const cut = (s: string | undefined) => (s && s.length > TEXT_MAX ? `${s.slice(0, TEXT_MAX - 1)}…` : s);

export interface Picked {
  sessions: Session[];
  /** Sessions left out of the default list (older ended and stale ones). */
  omitted: number;
}

/**
 * What `list_sessions` returns, most recently active first. Default: every live session (working, question, idle), stale
 * ones under 24h and the most recent few ended ones, so the Boss's context stays small as History grows. `includeEnded`
 * returns everything, up to `limit`. Live sessions are never cut by the default view.
 */
export function pickSessions(all: readonly Session[], now: number, opts: { includeEnded?: boolean; limit?: number } = {}): Picked {
  const limit = Math.min(Math.max(opts.limit ?? 40, 1), 100);
  const sorted = [...all].sort((a, b) => b.lastEventAt - a.lastEventAt);
  if (opts.includeEnded) return { sessions: sorted.slice(0, limit), omitted: Math.max(sorted.length - limit, 0) };
  let ended = 0;
  const kept = sorted.filter((s) => {
    if (LIVE_STATUSES.includes(s.status)) return true;
    if (s.status === 'stale') return (now - s.lastEventAt) / 60000 < STALE_LISTED_MINUTES;
    return ended++ < ENDED_LISTED;
  });
  return { sessions: kept.slice(0, limit), omitted: sorted.length - Math.min(kept.length, limit) };
}

/**
 * The fields the Boss sees. Free text is cut: it is context the Boss pays for on every turn. `contextTokens` is the
 * conversation size on the session's last turn (null when unknown): what a resume re-reads, and writes to the cache again
 * after the cache has expired.
 */
export function describeSession(s: Session, now: number, caller: string | undefined, tokens: unknown, contextTokens: number | null = null) {
  return {
    id: s.id, claudeSessionId: s.claudeSessionId, minutesSinceActive: Math.round((now - s.lastEventAt) / 60000), contextTokens,
    name: s.name, archetype: s.archetype, model: s.model ?? 'Claude default', cwd: s.cwd, status: s.status, activity: cut(s.activity),
    lastPrompt: cut(s.lastPrompt), startedByBoss: s.spawnedBy === caller, worktreeBranch: s.worktree?.branch, tokens, isYou: s.id === caller,
  };
}
