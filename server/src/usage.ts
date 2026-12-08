import fs from 'node:fs';
import path from 'node:path';
import type { UsageSummary, UsageTotals } from '@ao/shared';
import { CLAUDE_PROJECTS_DIR, EXTRA_TRANSCRIPT_DIRS } from './config';
import { findTranscript, safeReaddir } from './history';

const BUCKET_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Weight of a model class in the soft budget. No prices: only how much a token of that class counts. Matched as
 * substrings, so a LiteLLM router (`claude-router-opus-leaning…`) counts as the model it leans toward: the transcript
 * only names the router, not the model it picked. Unknown models count as Sonnet.
 */
export const CLASS_WEIGHTS: { match: string; weight: number }[] = [
  { match: 'opus', weight: 2 },
  { match: 'sonnet', weight: 1 },
  { match: 'haiku', weight: 0.1 },
];
const weightFor = (model: string): number => CLASS_WEIGHTS.find((w) => model.includes(w.match))?.weight ?? 1;

/** 1234567 -> "1.2M", 85000 -> "85k". */
export function fmtTok(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`;
}

const zero = (): UsageTotals => ({ input: 0, output: 0, cacheRead: 0, cacheCreate: 0, weighted: 0 });
function add(a: UsageTotals, b: UsageTotals): void {
  a.input += b.input;
  a.output += b.output;
  a.cacheRead += b.cacheRead;
  a.cacheCreate += b.cacheCreate;
  a.weighted += b.weighted;
}

interface Entry {
  bucket: number;
  totals: UsageTotals;
}

interface FileState {
  offset: number;
  /** message.id:requestId -> final usage (streaming writes repeat a message; last one wins). */
  entries: Map<string, Entry>;
  total: UsageTotals;
  buckets: Map<number, UsageTotals>;
  dirty: boolean;
}

const files = new Map<string, FileState>();
let scanning = true;
let cache: { at: number; value: UsageSummary } | undefined;

interface Line {
  type?: string;
  timestamp?: string;
  requestId?: string;
  uuid?: string;
  message?: {
    id?: string;
    model?: string;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
    };
  };
}

function ingest(state: FileState, line: string): void {
  if (!line.includes('"usage"')) return;
  let o: Line;
  try {
    o = JSON.parse(line) as Line;
  } catch {
    return;
  }
  const u = o.message?.usage;
  const model = o.message?.model ?? '';
  if (o.type !== 'assistant' || !u || model === '<synthetic>') return;
  const ts = Date.parse(o.timestamp ?? '');
  if (Number.isNaN(ts)) return;
  const t: UsageTotals = {
    input: u.input_tokens ?? 0,
    output: u.output_tokens ?? 0,
    cacheRead: u.cache_read_input_tokens ?? 0,
    cacheCreate: u.cache_creation_input_tokens ?? 0,
    weighted: 0,
  };
  // Cache reads are shown but not counted: they are ~90% of all tokens and would swamp the budget.
  t.weighted = weightFor(model) * (t.input + t.output + t.cacheCreate);
  const key = o.message?.id ? `${o.message.id}:${o.requestId ?? ''}` : (o.uuid ?? `${ts}`);
  state.entries.set(key, { bucket: Math.floor(ts / BUCKET_MS) * BUCKET_MS, totals: t });
  state.dirty = true;
}

function rebuild(state: FileState): void {
  state.total = zero();
  state.buckets = new Map();
  for (const e of state.entries.values()) {
    add(state.total, e.totals);
    const b = state.buckets.get(e.bucket) ?? zero();
    add(b, e.totals);
    state.buckets.set(e.bucket, b);
  }
  state.dirty = false;
}

/** Reads only the bytes appended since the last pass. */
function readNew(file: string, state: FileState): void {
  const size = fs.statSync(file).size;
  if (size < state.offset) {
    state.offset = 0; // truncated/rewritten
    state.entries.clear();
  }
  if (size === state.offset) return;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(size - state.offset);
    fs.readSync(fd, buf, 0, buf.length, state.offset);
    const text = buf.toString('utf8');
    const lastNl = text.lastIndexOf('\n');
    if (lastNl < 0) return; // incomplete line, wait for more
    state.offset += Buffer.byteLength(text.slice(0, lastNl + 1));
    for (const line of text.slice(0, lastNl).split('\n')) ingest(state, line);
  } finally {
    fs.closeSync(fd);
  }
  if (state.dirty) rebuild(state);
}

/** `<project>/<session>/subagents/agent-*.jsonl`: what a session's subagents used. It counts toward that session. */
const subagentFiles = (sessionDir: string): string[] => safeReaddir(path.join(sessionDir, 'subagents')).filter((n) => n.endsWith('.jsonl')).map((n) => path.join(sessionDir, 'subagents', n));

function* transcriptFiles(maxAgeMs: number): Generator<string> {
  const cutoff = Date.now() - maxAgeMs;
  const fresh = (file: string): boolean => {
    try {
      return fs.statSync(file).mtimeMs >= cutoff;
    } catch {
      return false; // vanished
    }
  };
  for (const root of [CLAUDE_PROJECTS_DIR, ...EXTRA_TRANSCRIPT_DIRS]) {
    for (const d of safeReaddir(root)) {
      const dir = path.join(root, d);
      for (const n of safeReaddir(dir)) {
        const file = path.join(dir, n);
        if (n.endsWith('.jsonl')) {
          if (fresh(file)) yield file;
        } else {
          for (const sub of subagentFiles(file)) if (fresh(sub)) yield sub;
        }
      }
    }
  }
}

/** The Claude session a transcript counts toward: a subagent's file belongs to the session folder it sits in. */
const sessionOf = (file: string): string =>
  path.basename(path.dirname(file)) === 'subagents' ? path.basename(path.dirname(path.dirname(file))) : path.basename(file, '.jsonl');

/** Yields to the event loop between files so the first scan never blocks requests. */
async function scan(): Promise<void> {
  for (const file of transcriptFiles(30 * DAY_MS)) {
    let state = files.get(file);
    if (!state) {
      state = { offset: 0, entries: new Map(), total: zero(), buckets: new Map(), dirty: false };
      files.set(file, state);
    }
    try {
      readNew(file, state);
    } catch {
      /* file mid-write */
    }
    await new Promise((r) => setImmediate(r));
  }
  scanning = false;
  cache = undefined;
}

export function startUsageScanner(): void {
  void scan();
  setInterval(() => void scan(), 10_000);
}

/** Reads one conversation's new lines now (and its subagents'), so the tokens shown in a digest are not up to a scan interval old. */
export function refreshUsageFor(claudeSessionId: string): void {
  const main = findTranscript(claudeSessionId);
  if (!main) return;
  for (const file of [main, ...subagentFiles(path.join(path.dirname(main), claudeSessionId))]) {
    let state = files.get(file);
    if (!state) {
      state = { offset: 0, entries: new Map(), total: zero(), buckets: new Map(), dirty: false };
      files.set(file, state);
    }
    try {
      readNew(file, state);
    } catch {
      /* file mid-write */
    }
  }
  cache = undefined;
}

export function getUsage(): UsageSummary {
  if (cache && Date.now() - cache.at < 4000) return cache.value;
  const now = Date.now();
  const midnight = new Date().setHours(0, 0, 0, 0);
  const windows = { h5: zero(), today: zero(), d7: zero(), d30: zero() };
  const sessions: Record<string, UsageTotals> = {};
  for (const [file, state] of files) {
    add((sessions[sessionOf(file)] ??= zero()), state.total);
    for (const [bucket, t] of state.buckets) {
      if (bucket >= now - 5 * 3600_000) add(windows.h5, t);
      if (bucket >= midnight) add(windows.today, t);
      if (bucket >= now - 7 * DAY_MS) add(windows.d7, t);
      if (bucket >= now - 30 * DAY_MS) add(windows.d30, t);
    }
  }
  const value = { scanning, sessions, windows };
  cache = { at: now, value };
  return value;
}
