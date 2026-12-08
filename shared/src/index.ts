export type SessionStatus =
  | 'working' // tool calls / thinking in progress
  | 'question' // needs the user (permission prompt, AskUserQuestion)
  | 'idle' // finished a turn, waiting for next prompt
  | 'stale' // idle for a long time
  | 'ended' // claude exited / tmux session gone
  | 'error'; // died while working

export interface ArchetypeDef {
  label: string;
  color: number;
  blurb: string;
  /** Default model for new sessions of this type (--model). Workers default to budget-capped LiteLLM routers. */
  model?: string;
  /** Slash-command skills this archetype is expected to use (added to the system prompt). */
  skills: string[];
  /** MCP servers this archetype relies on (informational, shown in the UI). */
  mcps: string[];
  defaultCwd?: string;
  /** The user gave a standing yes: the Boss starts and resumes this type in auto mode without a quote. */
  autoMode?: boolean;
  /** The user gave a standing yes: a Boss task of this type runs as a build and review loop unless the Boss opts out. */
  standingLoop?: boolean;
}

export const ARCHETYPES = {
  boss: {
    label: 'Boss',
    // Always Opus: the Boss's job is judgement (routing, never speaking for the user), not volume.
    model: 'opus',
    color: 0xe8604c,
    blurb: 'Owns the goal, delegates, checks requirements, reports back',
    skills: ['status-update', 'progress', 'okr-status', 'product-strategy', 'jira-hygiene', 'eng-toolkit:jira'],
    mcps: ['jira'],
  },
  coder: {
    label: 'Coder',
    model: 'claude-router-sonnet-leaning-budget-capped[1m]',
    standingLoop: true,
    color: 0x8b5cf6,
    blurb: 'Executes coding work',
    // ponytail = DietrichGebert/ponytail plugin; install: /plugin marketplace add DietrichGebert/ponytail, then /plugin install ponytail@ponytail
    skills: ['build-feature', 'simplify', 'ponytail', 'eng-toolkit:code-validate', 'eng-toolkit:debug', 'eng-toolkit:code-commit', 'eng-toolkit:gitlab'],
    mcps: ['codebase', 'context7', 'n8n'],
  },
  quality: {
    label: 'Quality',
    model: 'claude-router-opus-leaning-budget-capped[1m]',
    color: 0xf472b6,
    blurb: 'Reviews work against quality standards',
    skills: ['code-review', 'security-review', 'simplify'],
    mcps: ['codebase'],
  },
  designer: {
    label: 'Design',
    model: 'claude-router-sonnet-leaning-budget-capped[1m]',
    color: 0x2dd4bf,
    blurb: 'Slides, visuals and artifacts',
    skills: ['artifact-design', 'dataviz'],
    mcps: [],
  },
  qa: {
    label: 'Q&A',
    model: 'claude-router-haiku-leaning-budget-capped[1m]',
    color: 0x38bdf8,
    blurb: 'Quick questions and answers',
    skills: [],
    mcps: [],
  },
  sports: {
    label: 'Coach',
    model: 'claude-router-sonnet-leaning-budget-capped[1m]',
    color: 0x4ade80,
    blurb: 'Personal sports coach (Garmin + sports wiki)',
    skills: [],
    mcps: ['garmin'],
    defaultCwd: '~/Documents/llm-wiki',
    autoMode: true,
  },
  diary: {
    label: 'Diary',
    model: 'claude-router-sonnet-leaning-budget-capped[1m]',
    color: 0xfacc15,
    blurb: 'Daily diary, planning and the llm-wiki (Obsidian)',
    skills: ['day-start', 'day-close', 'status-update', 'okr-status', 'progress', 'jira-hygiene', 'eng-toolkit:jira'],
    mcps: ['jira'],
    defaultCwd: '~/Documents/llm-wiki',
    autoMode: true,
  },
  improver: {
    label: 'Improver',
    standingLoop: true,
    // Opus direct (no router, no cap): it changes the system everything else runs on.
    model: 'opus',
    color: 0xa78bfa,
    blurb: 'Improves Agent Office itself: code, agents, prompts, tests, wiki',
    skills: ['simplify', 'code-review', 'security-review'],
    mcps: [],
    defaultCwd: '~/Documents/Personal/Repository/agent-office',
  },
  finance: {
    label: 'Finance',
    model: 'claude-router-haiku-leaning-budget-capped[1m]',
    color: 0xfb923c,
    blurb: 'Data & AI team cost (AWS Data account)',
    skills: ['data-cost-explorer'],
    mcps: [],
    defaultCwd: '~/Documents/llm-wiki',
  },
} as const satisfies Record<string, ArchetypeDef>;

export type ArchetypeId = keyof typeof ARCHETYPES;
export const ARCHETYPE_IDS = Object.keys(ARCHETYPES) as ArchetypeId[];

export interface Session {
  id: string;
  name: string;
  archetype: ArchetypeId;
  cwd: string;
  /** Claude Code's own session id (for --resume), learned from hooks. */
  claudeSessionId?: string;
  /** Set when this session runs in its own git worktree. */
  worktree?: { repo: string; branch: string; /** Root directory of the worktree (cwd may be a subfolder of it). */ path: string };
  /** Model passed as --model when it was started. Unset = the user's Claude default. */
  model?: string;
  /** 'manual' = asks before tool use (Boss workers by default); 'auto' = auto mode. Unset = the user's Claude default. */
  permissionMode?: 'manual' | 'auto';
  /** Tool calls that started and have not finished (newest last): what a permission prompt is about. */
  pendingTools?: PendingTool[];
  /** When the session last finished a turn: only user messages after this can answer it. */
  turnEndedAt?: number;
  /** Id of the Boss session that started this one. */
  spawnedBy?: string;
  /**
   * Set while status is 'question': what must happen to clear it. A tool name (its PostToolUse answers it), '*' (any
   * PostToolUse), or 'reply' (a plain-text question: only the user's next prompt answers it).
   */
  waitingOn?: string;
  /** Highest multiple of the soft budget the Boss was already warned about for this worker. */
  budgetLevel?: number;
  /** The user dismissed a pending question; the session stays quiet until its next hook event. */
  quiet?: boolean;
  /** True while the name is still the folder default; the first prompt then renames it. */
  autoName?: boolean;
  /** Set on the Coder and the Reviewers of a build and review loop. */
  loop?: SessionLoop;
  /** Git state of the session's folder, refreshed while it is live. Unset outside a git repo. */
  git?: GitInfo;
  status: SessionStatus;
  /** Human-readable "what is it doing right now". */
  activity: string;
  lastPrompt?: string;
  createdAt: number;
  lastEventAt: number;
}

/** A folder's git state: the branch, files changed or untracked, and commits ahead of and behind the upstream. */
export interface GitInfo {
  branch: string;
  changed: number;
  ahead: number;
  behind: number;
  /** Subject of the newest commit on the branch, cut at 120 characters. */
  lastCommit?: string;
}

/** Where a build and review loop is: the Coder builds or fixes, a Reviewer checks, or it ended. */
export type LoopState = 'building' | 'reviewing' | 'passed' | 'stopped';

/** A session's part in a build and review loop, and how far the loop is (reviews done of the most allowed). */
export interface SessionLoop {
  id: string;
  role: 'coder' | 'reviewer';
  round: number;
  maxRounds: number;
  state: LoopState;
}

/** A model a session can run on: a LiteLLM router from the user's Claude settings, or a direct model alias. */
export interface ModelOption {
  id: string;
  label: string;
  description?: string;
  /** Budget-capped routers: the Boss may pick these freely; anything else needs the user's say-so. */
  capped: boolean;
}

export interface PendingTool {
  id?: string;
  tool: string;
  /** The tool's input as Claude sent it; long strings are cut. */
  input: Record<string, unknown>;
  at: number;
}

export interface HistoryItem {
  claudeSessionId: string;
  cwd: string;
  title: string;
  mtime: number;
  /** Full-text search only: text around the first match, and how many messages matched. */
  snippet?: string;
  matches?: number;
}

export type ServerEvent =
  | { type: 'snapshot'; sessions: Session[] }
  | { type: 'upsert'; session: Session }
  | { type: 'remove'; id: string };

export type TermClientMessage =
  | { t: 'i'; d: string } // input
  | { t: 'r'; cols: number; rows: number }; // resize

export const LIVE_STATUSES: readonly SessionStatus[] = ['working', 'question', 'idle'];

/** Most live sessions (status in LIVE_STATUSES) the Boss may have started at once. */
export const MAX_BOSS_SESSIONS = 6;

export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate: number;
  /** Soft-budget unit: model-class weight x (input + output + cache write). Cache reads are not counted. */
  weighted: number;
}

export interface UsageSummary {
  scanning: boolean;
  /** Keyed by Claude session id. */
  sessions: Record<string, UsageTotals>;
  windows: { h5: UsageTotals; today: UsageTotals; d7: UsageTotals; d30: UsageTotals };
}

/**
 * Input that is billed at full rate: uncached input plus cache writes. `input` alone is only the uncached remainder
 * (tens of tokens per session once the prompt is cached). Cache reads (the same context re-read each turn) are left out.
 */
export const freshInput = (t: UsageTotals): number => t.input + t.cacheCreate;

/** Guess the archetype from the folder. The user can always overrule it by starting a new session. */
export function inferArchetype(cwd: string): ArchetypeId {
  const p = cwd.toLowerCase();
  if (/(^|\/)llm-wiki(\/|$)/.test(p)) return 'diary';
  if (/(^|\/)(sport|garmin)[^/]*(\/|$)/.test(p)) return 'sports';
  if (/(^|\/)finance(\/|$)/.test(p)) return 'finance';
  if (/(^|\/)agent-office(\/|$)/.test(p)) return 'improver';
  if (p === '~' || /^\/users\/[^/]+\/?$/.test(p)) return 'qa';
  return 'coder';
}

export interface PaneOption {
  key: string;
  label: string;
  /** Keys to send instead of `key` (menus that are not numbered). */
  keys?: AllowedKey[];
}

export interface PaneInfo {
  text: string;
  /** For a plain-text question: the message that asked it (the pane tail is mostly footer). */
  lastMessage?: string;
  /** Numbered choices found at the bottom of the pane (permission prompts, AskUserQuestion). */
  options: PaneOption[];
}

export const ALLOWED_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Enter', 'Escape', 'Up', 'Down', 'Tab', 'Space'] as const;
export type AllowedKey = (typeof ALLOWED_KEYS)[number];

export interface BossContext {
  /** Tokens in the conversation on the last turn (input + cached input), or null before the first reply. */
  tokens: number | null;
  window: number;
  /** Size at which a fresh session is suggested (the meter and the banner use this, not the window). */
  softLimit: number;
  /** The conversation was just compacted; the real size shows after the next reply. */
  compacted?: boolean;
}

/** One Agent Office tool call made by the Boss, for the audit trail and the eval. */
export interface BossCall {
  ts: number;
  tool: string;
  args: Record<string, unknown>;
  /** Set for decisions the server made: a refused or sent message, a started session. */
  outcome?: string;
}

export interface ChatMessage {
  id: string;
  ts: number;
  /** system = a digest the backend typed into the Boss; tool = a tool call the Boss made. */
  role: 'user' | 'assistant' | 'system' | 'tool';
  text: string;
  /** On a Boss tool call that delivered a message to a worker (start, resume, send): which worker. */
  worker?: { id: string; name?: string };
}

/** Worker time in one period: how long workers ran on their own and how long they waited on the user. */
export interface AutonomyTotals {
  workingMs: number;
  waitingMs: number;
}

/** Worker time today and over the last 7 days (today included). The Boss is not counted. */
export interface AutonomySummary {
  today: AutonomyTotals;
  d7: AutonomyTotals;
}
