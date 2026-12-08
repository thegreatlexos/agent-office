import fs from 'node:fs';
import type { BossContext, ChatMessage } from '@ao/shared';
import { BOSS_CONTEXT_WINDOW, BOSS_SOFT_LIMIT } from './config';
import { findTranscript } from './history';

const TAIL_BYTES = 800_000;

/** Typed into the Boss before a reset; shown in the chat as a one-line note instead of the whole prompt. */
export const WRAPUP_PROMPT =
  'I am about to start a fresh Boss session, so this conversation will be dropped. Before that: did this conversation show a recurring request, or a correction from me, that belongs in the playbook? Propose each as one playbook row in the table format and ask me yes or no, and follow your playbook rules if I say yes. Do not start or message any sessions now. If there is nothing worth keeping, reply with exactly: NOTHING TO ADD';
const trunc = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function toolLine(name: string, input: unknown): string {
  const short = name.replace(/^mcp__agent-office__/, '');
  const args = input && typeof input === 'object'
    ? Object.entries(input as Record<string, unknown>)
        .filter(([k]) => k !== 'prompt' && k !== 'text')
        .map(([k, v]) => `${k}=${typeof v === 'string' ? trunc(v, 40) : JSON.stringify(v)}`)
        .join(' ')
    : '';
  return trunc(`${short} ${args}`.trim(), 140);
}

function readTail(file: string, bytes: number): string[] {
  const size = fs.statSync(file).size;
  const start = Math.max(0, size - bytes);
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift(); // first line is cut mid-way
    return lines;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * How full a session's context is: input side of the last assistant turn (what the next turn must re-read). Works for any
 * session with a transcript; `window` and `softLimit` are the Boss's.
 */
export function readContext(claudeSessionId: string | undefined): BossContext {
  const empty: BossContext = { tokens: null, window: BOSS_CONTEXT_WINDOW, softLimit: BOSS_SOFT_LIMIT };
  const file = claudeSessionId ? findTranscript(claudeSessionId) : undefined;
  if (!file) return empty;
  const lines = readTail(file, 400_000);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (line.includes('"compact_boundary"')) return { tokens: null, window: BOSS_CONTEXT_WINDOW, softLimit: BOSS_SOFT_LIMIT, compacted: true };
    if (!line.includes('"usage"') || !line.includes('"type":"assistant"')) continue;
    try {
      const o = JSON.parse(line) as { message?: { model?: string; usage?: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } } };
      const u = o.message?.usage;
      if (!u || o.message?.model === '<synthetic>') continue;
      return { tokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), window: BOSS_CONTEXT_WINDOW, softLimit: BOSS_SOFT_LIMIT };
    } catch {
      /* partial line */
    }
  }
  return empty;
}

/** Text of a session's last assistant message, to spot a question that was left unanswered. */
export function lastAssistantText(claudeSessionId: string | undefined): string | undefined {
  const file = claudeSessionId ? findTranscript(claudeSessionId) : undefined;
  if (!file) return undefined;
  const lines = readTail(file, 300_000);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"type":"assistant"') || !line.includes('"type":"text"')) continue;
    try {
      const o = JSON.parse(line) as { message?: { content?: unknown } };
      const parts = Array.isArray(o.message?.content) ? (o.message.content as { type?: string; text?: string }[]) : [];
      const text = parts.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n');
      if (text.trim()) return text;
    } catch {
      /* partial line */
    }
  }
  return undefined;
}

export interface WorkerResult {
  /** The worker's last message (assistant text) since the latest prompt it received. */
  lastMessage?: string;
  /** Parsed final line: DONE / QUESTION per the worker note, a trailing question, or nothing recognisable. */
  ending: 'done' | 'question' | 'none';
  /** The DONE or QUESTION line, or the trailing question. */
  endingText?: string;
  /** The prompt this result answers (as the worker received it). */
  prompt?: string;
  tools: Record<string, number>;
  filesChanged: string[];
  /** Set when lastMessage was cut: the length of the whole message. */
  fullLength?: number;
}

const LONG_MESSAGE = 8000;

/** What a worker produced for its latest prompt, read from its transcript (not from the screen). */
export function workerResult(claudeSessionId: string | undefined): WorkerResult {
  const empty: WorkerResult = { ending: 'none', tools: {}, filesChanged: [] };
  const file = claudeSessionId ? findTranscript(claudeSessionId) : undefined;
  if (!file) return empty;
  let cur: WorkerResult = { ...empty, tools: {}, filesChanged: [] };
  for (const line of readTail(file, 600_000)) {
    if (!line.startsWith('{')) continue;
    let o: { type?: string; isMeta?: boolean; message?: { content?: unknown } };
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const c = o.message?.content;
    if (o.type === 'user' && !o.isMeta) {
      const promptText = typeof c === 'string' ? c : Array.isArray(c) ? (c as { type?: string; text?: string }[]).filter((p) => p?.type === 'text').map((p) => p.text).join('\n') : '';
      if (promptText.trim() && !promptText.startsWith('<')) cur = { ending: 'none', tools: {}, filesChanged: [], prompt: promptText.trim().slice(0, 400) };
      continue;
    }
    if (o.type !== 'assistant' || !Array.isArray(c)) continue;
    for (const p of c as { type?: string; text?: string; name?: string; input?: { file_path?: string } }[]) {
      if (p?.type === 'text' && p.text?.trim()) cur.lastMessage = p.text.trim();
      if (p?.type === 'tool_use' && p.name) {
        cur.tools[p.name] = (cur.tools[p.name] ?? 0) + 1;
        if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(p.name) && p.input?.file_path && !cur.filesChanged.includes(p.input.file_path)) cur.filesChanged.push(p.input.file_path);
      }
    }
  }
  const last = cur.lastMessage?.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '';
  if (/^DONE:/i.test(last)) Object.assign(cur, { ending: 'done', endingText: last });
  else if (/^QUESTION:/i.test(last)) Object.assign(cur, { ending: 'question', endingText: last });
  else if (cur.lastMessage && pendingQuestion(cur.lastMessage)) Object.assign(cur, { ending: 'question', endingText: pendingQuestion(cur.lastMessage) });
  // A long draft is cut in the middle, not at the start: the Boss needs the opening and the closing question. The user
  // reads the whole message from the worker's card in the Boss chat.
  if (cur.lastMessage && cur.lastMessage.length > LONG_MESSAGE) {
    cur.fullLength = cur.lastMessage.length;
    cur.lastMessage = `${cur.lastMessage.slice(0, LONG_MESSAGE / 2)}\n\n[… middle cut: ${cur.fullLength.toLocaleString('en')} characters in all …]\n\n${cur.lastMessage.slice(-LONG_MESSAGE / 2)}`;
  }
  return cur;
}

const CHECK_WORDS = /\b(tests?|\w*lint|typecheck|type[- ]?checks?|tsc|pytest|ruff|vet|eval)\b/i;

/** True when the worker edited files for its latest prompt but its last message names no check (tests, lint, type check). */
export function namesNoCheck(r: WorkerResult): boolean {
  return r.filesChanged.length > 0 && !CHECK_WORDS.test(r.lastMessage ?? '');
}

/** The question a message ends with, if any: a final line ending in '?' or a `QUESTION:` line from a Boss worker. */
export function pendingQuestion(text: string): string | undefined {
  const last = text.split('\n').map((l) => l.trim()).filter(Boolean).pop();
  if (!last) return undefined;
  if (/^QUESTION:/i.test(last)) return last.replace(/^QUESTION:\s*/i, '');
  return /\?[\s*_`"')\]]*$/.test(last) ? last.replace(/^[-*>#\s]+/, '') : undefined;
}

const sessionChatCache = new Map<string, { key: string; messages: ChatMessage[] }>();

/** Any session's conversation as readable messages, reused until its transcript changes. */
export function readSessionChat(claudeSessionId: string | undefined): ChatMessage[] {
  const file = claudeSessionId ? findTranscript(claudeSessionId) : undefined;
  if (!file || !claudeSessionId) return [];
  const st = fs.statSync(file);
  const key = `${st.size}:${st.mtimeMs}`;
  const hit = sessionChatCache.get(claudeSessionId);
  if (hit?.key === key) return hit.messages;
  const messages = readChat(claudeSessionId, 120);
  sessionChatCache.set(claudeSessionId, { key, messages });
  return messages;
}

let chatCache: { key: string; value: { messages: ChatMessage[]; context: BossContext } } | undefined;

/** Messages and context size in one read, reused until the transcript file changes (the UI polls this). */
export function readBossChat(claudeSessionId: string | undefined): { messages: ChatMessage[]; context: BossContext } {
  const file = claudeSessionId ? findTranscript(claudeSessionId) : undefined;
  if (!file) return { messages: [], context: { tokens: null, window: BOSS_CONTEXT_WINDOW, softLimit: BOSS_SOFT_LIMIT } };
  const st = fs.statSync(file);
  const key = `${file}:${st.size}:${st.mtimeMs}`;
  if (chatCache?.key === key) return chatCache.value;
  const value = { messages: readChat(claudeSessionId), context: readContext(claudeSessionId) };
  chatCache = { key, value };
  return value;
}

const unwrapPaste = (text: string) => text.replace(/<\/?pasted_content[^>]*>/g, '').trim();

/** Boss tools that type a message into a worker. The call counts only once its result shows it got through. */
const WORKER_SENDS = new Set(['start_session', 'resume_session', 'send_message']);

/** The worker a successful start / resume / send reached, from its input and result; undefined when it was refused. */
function deliveredTo(tool: string, input: unknown, result: string): string | undefined {
  if (tool === 'send_message') {
    const id = (input as { id?: unknown } | undefined)?.id;
    return result.trim() === 'Sent.' && typeof id === 'string' ? id : undefined;
  }
  try {
    const id = (JSON.parse(result) as { id?: unknown }).id;
    return typeof id === 'string' ? id : undefined;
  } catch {
    return undefined; // a refusal is plain text
  }
}

const resultText = (content: unknown) =>
  typeof content === 'string' ? content
    : Array.isArray(content) ? (content as { type?: string; text?: string }[]).filter((p) => p?.type === 'text').map((p) => p.text ?? '').join('\n') : '';

/** The Boss conversation as readable messages, taken from the tail of its transcript. */
export function readChat(claudeSessionId: string | undefined, limit = 60): ChatMessage[] {
  if (!claudeSessionId) return [];
  const file = findTranscript(claudeSessionId);
  if (!file) return [];
  const lines = readTail(file, TAIL_BYTES);
  const out: ChatMessage[] = [];
  const sends = new Map<string, { msg: ChatMessage; tool: string; input: unknown }>();
  for (const line of lines) {
    if (!line.startsWith('{') || (!line.includes('"type":"text"') && !line.includes('"type":"tool_use"') && !line.includes('"type":"tool_result"') && !line.includes('"role":"user","content":"') && !line.includes('"queued_command"'))) continue;
    let o: {
      type?: string; isMeta?: boolean; isCompactSummary?: boolean; timestamp?: string; uuid?: string; message?: { content?: unknown };
      attachment?: { type?: string; prompt?: unknown };
    };
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    // A message sent while Claude was busy is stored only as a queued-command attachment, never as a user line.
    if (o.type === 'attachment' && o.attachment?.type === 'queued_command' && typeof o.attachment.prompt === 'string') {
      o = { ...o, type: 'user', message: { content: o.attachment.prompt } };
    }
    if ((o.type !== 'user' && o.type !== 'assistant') || o.isMeta) continue;
    const ts = Date.parse(o.timestamp ?? '') || 0;
    const content = o.message?.content;
    const raw = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    // Claude Code wraps large pastes in <pasted_content> tags; the text inside is what the user wrote.
    const parts = raw.map((p) => (o.type === 'user' && p?.type === 'text' && typeof p.text === 'string' ? { ...p, text: unwrapPaste(p.text) } : p));
    parts.forEach((p, i) => {
      if (!p || typeof p !== 'object') return;
      const id = `${o.uuid ?? ts}:${i}`;
      if (p.type === 'text' && typeof p.text === 'string' && p.text.trim() && !p.text.startsWith('<')) {
        if (o.isCompactSummary) {
          out.push({ id, ts, role: 'system', text: 'Conversation compacted: older messages were replaced by a summary' });
        } else if (o.type === 'user' && p.text.startsWith(WRAPUP_PROMPT.slice(0, 60))) {
          out.push({ id, ts, role: 'system', text: 'Asked the Boss what is worth keeping in the playbook before a reset' });
        } else {
          const system = o.type === 'user' && p.text.startsWith('[agent-office]');
          out.push({ id, ts, role: o.type === 'user' ? (system ? 'system' : 'user') : 'assistant', text: p.text.trim() });
        }
      } else if (p.type === 'tool_use' && typeof p.name === 'string') {
        const msg: ChatMessage = { id, ts, role: 'tool', text: toolLine(p.name, p.input) };
        out.push(msg);
        const tool = p.name.replace(/^mcp__agent-office__/, '');
        if (WORKER_SENDS.has(tool) && typeof p.id === 'string') sends.set(p.id, { msg, tool, input: p.input });
      } else if (p.type === 'tool_result' && typeof p.tool_use_id === 'string') {
        const sent = sends.get(p.tool_use_id);
        const worker = sent && !p.is_error ? deliveredTo(sent.tool, sent.input, resultText(p.content)) : undefined;
        if (sent && worker) sent.msg.worker = { id: worker };
      }
    });
  }
  // In order of when things were said: a message sent while Claude was busy is written to the transcript later, when
  // Claude picks it up, but it belongs where the user sent it. (Stable sort: same-time parts keep their order.)
  out.sort((a, b) => a.ts - b.ts);
  return out.slice(-limit);
}

/**
 * One message of a worker's conversation, exactly as its transcript holds it, for the Boss chat's folded lines:
 * 'in' = the first message it received from `at` (the Boss's call; it lands a few seconds later), 'out' = the last thing
 * it wrote up to `at` (the digest). Reads the whole transcript, so an old exchange is found too.
 */
export function workerExchange(claudeSessionId: string | undefined, at: number, dir: 'in' | 'out'): string | undefined {
  const file = claudeSessionId ? findTranscript(claudeSessionId) : undefined;
  if (!file) return undefined;
  let found: string | undefined;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.startsWith('{') || (dir === 'out' ? !line.includes('"type":"assistant"') : !line.includes('"type":"user"') && !line.includes('"queued_command"'))) continue;
    let o: { type?: string; isMeta?: boolean; timestamp?: string; message?: { content?: unknown }; attachment?: { type?: string; prompt?: unknown } };
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = Date.parse(o.timestamp ?? '') || 0;
    if (dir === 'out') {
      if (ts > at + 2000) break;
      if (o.type !== 'assistant' || !Array.isArray(o.message?.content)) continue;
      for (const p of o.message.content as { type?: string; text?: string }[]) if (p?.type === 'text' && p.text?.trim()) found = p.text.trim();
      continue;
    }
    if (ts < at - 2000) continue;
    if (ts > at + 120_000) break;
    // A message typed while the worker was busy is stored first as a queued-command attachment.
    const text = o.type === 'attachment' && o.attachment?.type === 'queued_command' ? o.attachment.prompt
      : o.type === 'user' && !o.isMeta ? o.message?.content : undefined;
    const t = unwrapPaste(resultText(text));
    if (t && !t.startsWith('<')) return t;
  }
  return found;
}
