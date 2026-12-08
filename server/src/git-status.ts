import { execFile } from 'node:child_process';
import { LIVE_STATUSES, type GitInfo, type Session } from '@ao/shared';
import type { SessionStore } from './store';

/** Reads `git status --porcelain=v2 --branch` output: branch, changed files (untracked included), and commits ahead and behind. */
export function parseGitStatus(out: string): GitInfo {
  const info: GitInfo = { branch: '', changed: 0, ahead: 0, behind: 0 };
  for (const line of out.split('\n')) {
    if (line.startsWith('# branch.head ')) info.branch = line.slice(14).trim();
    else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) Object.assign(info, { ahead: Number(m[1]), behind: Number(m[2]) });
    } else if (line.trim() && !line.startsWith('#')) info.changed++;
  }
  return info;
}

const git = (cwd: string, args: string[]): Promise<string | undefined> => new Promise((resolve) => {
  execFile('git', ['--no-optional-locks', '-C', cwd, ...args], { timeout: 3000 }, (err, stdout) => resolve(err ? undefined : stdout));
});

/** Git state of a folder, or undefined when it is not in a git repo. `--no-optional-locks` keeps the read from touching the index. */
/** The git state of `cwd`, or undefined when it is not a git folder or git fails. */
export async function readGit(cwd: string): Promise<GitInfo | undefined> {
  const status = await git(cwd, ['status', '--porcelain=v2', '--branch']);
  if (status === undefined) return undefined;
  const subject = (await git(cwd, ['log', '-1', '--format=%s']))?.trim();
  return { ...parseGitStatus(status), ...(subject ? { lastCommit: subject.slice(0, 120) } : {}) };
}

const same = (a: GitInfo | undefined, b: GitInfo | undefined) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Keeps `Session.git` current for live worker sessions: reads each one's folder every `everyMs` and patches the
 * session only when something changed, so an unchanged repo sends no update to the browser.
 */
export function startGitWatch(store: SessionStore, everyMs = 15_000): () => void {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const live = store.list().filter((s: Session) => s.archetype !== 'boss' && LIVE_STATUSES.includes(s.status));
      for (const s of live) {
        const info = await readGit(s.cwd);
        const cur = store.get(s.id);
        if (cur && !same(cur.git, info)) store.patch(s.id, { git: info });
      }
    } finally {
      busy = false;
    }
  };
  void tick();
  const t = setInterval(() => void tick(), everyMs);
  return () => clearInterval(t);
}
