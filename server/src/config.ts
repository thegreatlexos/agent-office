import os from 'node:os';
import path from 'node:path';

const home = os.homedir();

export const PORT = Number(process.env.AO_PORT ?? 4317);
export const WEB_PORT = Number(process.env.AO_WEB_PORT ?? 5173);
/** Separate tmux server for tests, so they never touch real sessions. */
export const TMUX_SOCKET = process.env.AO_TMUX_SOCKET;
export const DATA_DIR = process.env.AO_DATA_DIR ?? path.join(home, '.agent-office');
export const CLAUDE_BIN = process.env.AO_CLAUDE_BIN ?? 'claude';
export const CLAUDE_PROJECTS_DIR = path.join(home, '.claude', 'projects');
/** Claude Code's user config, where the user's MCP servers live. AO_CLAUDE_USER_CONFIG points tests at a fixture. */
export const CLAUDE_USER_CONFIG = process.env.AO_CLAUDE_USER_CONFIG ?? path.join(home, '.claude.json');
export const TMUX_PREFIX = 'ao-';
/** A plain shell per worker session (the rail's Shell button). Its own tmux sessions, never the Claude pane. AO_SHELL=0 turns it off. */
export const SHELL_ENABLED = process.env.AO_SHELL !== '0';
export const SHELL_PREFIX = 'aosh-';
/** Per-archetype prompts live in the repo, so they are versioned and editable without a restart. */
export const AGENTS_DIR = process.env.AO_AGENTS_DIR ?? path.resolve(import.meta.dirname, '../../agents');
/** Window of the Boss's model (1M on this setup). Shown for information; override with AO_CONTEXT_WINDOW. */
export const BOSS_CONTEXT_WINDOW = Number(process.env.AO_CONTEXT_WINDOW ?? 1_000_000);
/** Size at which a new Boss session is suggested. A router stays sharper and cheaper small, long before the window fills. */
export const BOSS_SOFT_LIMIT = Number(process.env.AO_BOSS_SOFT_LIMIT ?? 150_000);
/** The llm-wiki vault. The Boss's playbook and repo map are read from here and put in its starting prompt. */
export const WIKI_DIR = expandHome(process.env.AO_WIKI_DIR ?? '~/Documents/llm-wiki');
/** The Boss gets no work tools (no shell, no files, no interactive questions), so it can only route. AO_BOSS_LOCKDOWN=0 undoes it. */
export const BOSS_LOCKDOWN = process.env.AO_BOSS_LOCKDOWN !== '0';
/** A fresh Boss conversation opens with suggestions (the server types a kickoff into it). AO_BOSS_KICKOFF=0 turns it off; the harness test does. */
export const BOSS_KICKOFF = process.env.AO_BOSS_KICKOFF !== '0';
/** Test and eval only: run non-Boss sessions with a stub instead of claude, never create git worktrees, look for transcripts in extra folders. */
export const WORKER_BIN = process.env.AO_WORKER_BIN;
export const DISABLE_WORKTREES = process.env.AO_DISABLE_WORKTREES === '1';
/** Test only: the "VS Code" button runs this program with the folder as its only argument, instead of opening VS Code. */
export const EDITOR_BIN = process.env.AO_EDITOR_BIN;
export const EXTRA_TRANSCRIPT_DIRS = (process.env.AO_EXTRA_TRANSCRIPT_DIRS ?? '').split(':').filter(Boolean);
export { MAX_BOSS_SESSIONS } from '@ao/shared';
/** Default 10. Only the eval stack raises it: its 11+ scripted requests would otherwise hit the real limit. */
export const MAX_BOSS_SPAWNS_PER_HOUR = Number(process.env.AO_MAX_BOSS_SPAWNS_PER_HOUR ?? 10);
export const STALE_AFTER_MS = 6 * 60 * 60 * 1000;
/** Idle workers the Boss started are moved to History (stopped, resumable) after this many minutes. 0 = never. */
export const AUTO_ARCHIVE_MS = Math.max(0, Number(process.env.AO_AUTO_ARCHIVE_MINUTES ?? 60)) * 60_000;
/** Soft budget per worker in weighted tokens (see CLASS_WEIGHTS in usage.ts): digests flag a worker over it, and warn again at each multiple. Never stops anything. 0 = off. */
export const WORKER_BUDGET_TOKENS = Math.max(0, Number(process.env.AO_WORKER_BUDGET_TOKENS ?? 6_000_000));

/** Folders whose direct children are offered as project directories. */
export const PROJECT_ROOTS = (
  process.env.AO_PROJECT_ROOTS?.split(':') ?? [
    path.join(home, 'Repository'), // work repos
    path.join(home, 'Documents', 'Personal', 'Repository'),
    path.join(home, 'Documents', 'Data'),
    path.join(home, 'Documents'),
  ]
).filter(Boolean);

export const ALLOWED_HOSTS = new Set(
  [
    ...['localhost', '127.0.0.1', 'agent-office.localhost', 'agent-office'].flatMap((h) => [`${h}:${PORT}`, `${h}:${WEB_PORT}`]),
    // Port 80 forwarded to the web port (see README): the browser then sends the bare name.
    'agent-office', 'agent-office.localhost',
  ],
);

export function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') ? path.join(home, p.slice(1)) : p;
}
