import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_PROJECTS_DIR, EXTRA_TRANSCRIPT_DIRS, PROJECT_ROOTS } from './config';

export function safeReaddir(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function safeReaddirents(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Every Claude Code transcript on disk (one .jsonl per session). */
export function* transcripts(): Generator<{ file: string; id: string; mtime: number }> {
  for (const d of safeReaddir(CLAUDE_PROJECTS_DIR)) {
    const dir = path.join(CLAUDE_PROJECTS_DIR, d);
    for (const f of safeReaddir(dir).filter((n) => n.endsWith('.jsonl'))) {
      const file = path.join(dir, f);
      try {
        yield { file, id: f.slice(0, -'.jsonl'.length), mtime: fs.statSync(file).mtimeMs };
      } catch {
        /* vanished */
      }
    }
  }
}

const transcriptCache = new Map<string, string>();

export function findTranscript(claudeSessionId: string): string | undefined {
  const cached = transcriptCache.get(claudeSessionId);
  if (cached && fs.existsSync(cached)) return cached;
  for (const root of [CLAUDE_PROJECTS_DIR, ...EXTRA_TRANSCRIPT_DIRS]) {
    for (const d of safeReaddir(root)) {
      const file = path.join(root, d, `${claudeSessionId}.jsonl`);
      if (fs.existsSync(file)) {
        transcriptCache.set(claudeSessionId, file);
        return file;
      }
    }
  }
  return undefined;
}

export function listProjects(): { name: string; path: string }[] {
  const out: { name: string; path: string }[] = [];
  const seen = new Set<string>();
  for (const root of PROJECT_ROOTS) {
    for (const e of safeReaddirents(root)) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const p = path.join(root, e.name);
      if (!seen.has(p)) {
        seen.add(p);
        out.push({ name: e.name, path: p });
      }
    }
  }
  return out;
}

/** Folders that look like projects: a git repo, or a folder with its own CLAUDE.md (like the llm-wiki). */
export function listRepos(): { name: string; path: string; git: boolean }[] {
  return listProjects().flatMap((p) => {
    const git = fs.existsSync(path.join(p.path, '.git'));
    return git || fs.existsSync(path.join(p.path, 'CLAUDE.md')) ? [{ ...p, git }] : [];
  });
}
