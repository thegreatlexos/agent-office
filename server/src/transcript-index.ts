import fs from 'node:fs';
import path from 'node:path';
import type { HistoryItem } from '@ao/shared';
import { AGENTS_DIR } from './config';
import { transcripts } from './history';

/**
 * In-memory index of what was actually said in past sessions. Tool output is ~98% of a transcript, so
 * only user/assistant text is kept (a few MB in total). Files are read incrementally by byte offset.
 */
interface Doc {
  id: string;
  mtime: number;
  offset: number;
  cwd?: string;
  title?: string;
  msgs: string[];
}

const docs = new Map<string, Doc>();
let ready: Promise<void> = Promise.resolve();

function textBlocks(content: unknown): string[] {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  const out: string[] = [];
  for (const part of content) {
    if (part && typeof part === 'object' && 'type' in part && part.type === 'text' && 'text' in part && typeof part.text === 'string') {
      out.push(part.text);
    }
  }
  return out;
}

const CWD_RE = /"cwd":"((?:[^"\\]|\\.)*)"/;

function ingest(doc: Doc, line: string): void {
  if (!line.startsWith('{')) return;
  if (!doc.cwd) {
    const m = CWD_RE.exec(line);
    if (m) doc.cwd = JSON.parse(`"${m[1]}"`) as string;
  }
  // Cheap pre-filter, so tool results and thinking blocks are never parsed.
  if (!line.includes('"type":"text"') && !line.includes('"role":"user","content":"')) return;
  let o: { type?: string; isMeta?: boolean; message?: { content?: unknown } };
  try {
    o = JSON.parse(line);
  } catch {
    return;
  }
  if ((o.type !== 'user' && o.type !== 'assistant') || o.isMeta) return;
  for (const text of textBlocks(o.message?.content)) {
    if (!text.trim() || text.startsWith('<')) continue; // injected context and command wrappers
    doc.msgs.push(text);
    if (!doc.title && o.type === 'user') doc.title = text.trim().slice(0, 80);
  }
}

function readNew(file: string, doc: Doc): void {
  const stat = fs.statSync(file);
  doc.mtime = stat.mtimeMs;
  if (stat.size < doc.offset) Object.assign(doc, { offset: 0, msgs: [], title: undefined, cwd: undefined });
  if (stat.size === doc.offset) return;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(stat.size - doc.offset);
    fs.readSync(fd, buf, 0, buf.length, doc.offset);
    const text = buf.toString('utf8');
    const lastNl = text.lastIndexOf('\n');
    if (lastNl < 0) return; // incomplete line, wait for more
    doc.offset += Buffer.byteLength(text.slice(0, lastNl + 1));
    for (const line of text.slice(0, lastNl).split('\n')) ingest(doc, line);
  } finally {
    fs.closeSync(fd);
  }
}

async function refresh(): Promise<void> {
  for (const t of transcripts()) {
    let doc = docs.get(t.file);
    if (!doc) {
      doc = { id: t.id, mtime: t.mtime, offset: 0, msgs: [] };
      docs.set(t.file, doc);
    }
    try {
      readNew(t.file, doc);
    } catch {
      /* file mid-write */
    }
    await new Promise((r) => setImmediate(r)); // never block requests for long
  }
}

export function startTranscriptIndex(): void {
  ready = refresh();
  setInterval(() => void refresh(), 15_000);
}

/** Conversations run from temp folders are test and eval runs, not the user's: keep them out of history and search. */
const isScratch = (cwd: string) => /^\/(private\/)?(tmp|var\/folders)(\/|$)/.test(cwd);
/** Boss conversations belong to the Boss (it resumes its own); resuming one as a worker would be wrong. */
const isBossFolder = (cwd: string) => cwd === path.join(AGENTS_DIR, 'boss');
const byRecent = () => [...docs.values()].filter((d) => d.cwd && !isScratch(d.cwd) && !isBossFolder(d.cwd)).sort((a, b) => b.mtime - a.mtime);

export async function recentHistory(limit = 40): Promise<HistoryItem[]> {
  await ready;
  return byRecent().slice(0, limit).map((d) => ({
    claudeSessionId: d.id, cwd: d.cwd!, title: d.title ?? path.basename(d.cwd!), mtime: d.mtime,
  }));
}

/** Newest-first full-text search over conversation text. */
export async function searchHistory(query: string, limit = 30): Promise<HistoryItem[]> {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  await ready;
  const out: HistoryItem[] = [];
  for (const d of byRecent()) {
    if (out.length >= limit) break;
    let matches = 0;
    let snippet = '';
    for (const text of d.msgs) {
      const idx = text.toLowerCase().indexOf(q);
      if (idx < 0) continue;
      matches++;
      if (!snippet) {
        const start = Math.max(0, idx - 60), end = Math.min(text.length, idx + q.length + 90);
        snippet = `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ')}${end < text.length ? '…' : ''}`;
      }
    }
    if (matches) out.push({ claudeSessionId: d.id, cwd: d.cwd!, title: d.title ?? path.basename(d.cwd!), mtime: d.mtime, snippet, matches });
  }
  return out;
}

/** Folder and title of a past session, if it is in the index. */
export async function findHistory(claudeSessionId: string): Promise<{ cwd: string; title: string } | undefined> {
  await ready;
  const d = [...docs.values()].find((x) => x.id === claudeSessionId && x.cwd);
  return d ? { cwd: d.cwd!, title: d.title ?? path.basename(d.cwd!) } : undefined;
}
