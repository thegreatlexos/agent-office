import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AllowedKey, PaneInfo } from '@ao/shared';
import { TMUX_SOCKET } from './config';

const run = promisify(execFile);

/** Global tmux args, e.g. the test socket. Also used when attaching a pty. */
export const tmuxBase: string[] = TMUX_SOCKET ? ['-L', TMUX_SOCKET] : [];
const tmux = (args: string[]) => run('tmux', [...tmuxBase, ...args]);

export async function listSessionNames(): Promise<Set<string>> {
  try {
    const { stdout } = await tmux(['list-sessions', '-F', '#{session_name}']);
    return new Set(stdout.split('\n').filter(Boolean));
  } catch {
    return new Set(); // no tmux server running
  }
}

export async function newSession(opts: {
  name: string;
  cwd: string;
  env: Record<string, string>;
  command: string[];
}): Promise<void> {
  const envArgs = Object.entries(opts.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  await tmux([
    'new-session', '-d', '-s', opts.name, '-c', opts.cwd, '-x', '200', '-y', '50',
    ...envArgs,
    ...opts.command,
  ]);
  await tmux(['set-option', '-t', opts.name, 'status', 'off']);
  await tmux(['set-option', '-t', opts.name, 'mouse', 'on']);
}

/**
 * A plain login shell in `cwd`, in a tmux session of its own (so it survives a page reload, like Claude does). It is a
 * separate session from the Claude one: the pane capture and key sending target `ao-<id>` and never reach it.
 * The server's own AO_*, npm_* and AGENT_OFFICE_* variables are not passed on.
 */
export async function ensureShell(name: string, cwd: string): Promise<void> {
  if (!(await listSessionNames()).has(name)) {
    const unset = Object.keys(process.env).filter((k) => /^(AO_|npm_|AGENT_OFFICE)/.test(k)).flatMap((k) => ['-u', k]);
    await tmux(['new-session', '-d', '-s', name, '-c', cwd, '-x', '200', '-y', '50', 'env', ...unset, process.env.SHELL || '/bin/zsh', '-l']);
  }
  // `=name:` (exact session, any window): the bare `=name` is not accepted as a target by set-option.
  // Mouse off, unlike the Claude sessions: tmux would take the mouse, and the browser could not select, copy or open links.
  // Set on every open, so shells made before this was decided get it too.
  await tmux(['set-option', '-t', `=${name}:`, 'status', 'off']);
  await tmux(['set-option', '-t', `=${name}:`, 'mouse', 'off']);
}

/** Make the window exactly the size of the terminal that is being looked at (other attached views do not shrink it). */
export async function resizeWindow(name: string, cols: number, rows: number): Promise<void> {
  try {
    await tmux(['resize-window', '-t', name, '-x', String(cols), '-y', String(rows)]);
  } catch {
    /* window gone */
  }
}

export async function killSession(name: string): Promise<void> {
  try {
    await tmux(['kill-session', '-t', name]);
  } catch {
    /* already gone */
  }
}

const OPTION_RE = /^[\s│|]*(?:[❯>›]\s*)?(\d{1,2})[.)]\s+(.+?)[\s│|]*$/;

const recentCaptures = new Map<string, { at: number; result: Promise<PaneInfo> }>();

/** Rapid repeats (several cards, several tabs) share one `tmux capture-pane` for a second. Any keystroke invalidates. */
export function capturePane(name: string, lines = 40): Promise<PaneInfo> {
  const key = `${name}:${lines}`;
  const hit = recentCaptures.get(key);
  if (hit && Date.now() - hit.at < 1000) return hit.result;
  const result = capturePaneNow(name, lines);
  recentCaptures.set(key, { at: Date.now(), result });
  result.catch(() => recentCaptures.delete(key));
  return result;
}

/** Last lines of the visible pane plus any numbered choices at the bottom of it. */
async function capturePaneNow(name: string, lines: number): Promise<PaneInfo> {
  const { stdout } = await tmux(['capture-pane', '-p', '-t', name, '-S', `-${lines}`]);
  const all = stdout.split('\n');
  while (all.length && !all[all.length - 1]!.trim()) all.pop();
  const tail = all.slice(-lines);
  const options = new Map<string, string>();
  for (const line of tail.slice(-14)) {
    const m = OPTION_RE.exec(line);
    if (m) options.set(m[1]!, m[2]!.slice(0, 120));
  }
  const text = tail.join('\n');
  // Claude Code's first-run folder trust menu is not numbered: the default is "No, exit", the second item is "Yes".
  if (/Yes, I trust this folder/.test(text)) {
    return {
      text,
      options: [
        { key: 'trust', label: 'Yes, I trust this folder', keys: ['Down', 'Enter'] },
        { key: 'exit', label: 'No, exit', keys: ['Enter'] },
      ],
    };
  }
  return {
    text,
    options: [...options].map(([key, label]) => ({ key, label })).sort((a, b) => Number(a.key) - Number(b.key)),
  };
}

const KEY_MAP: Record<AllowedKey, string> = {
  '1': '1', '2': '2', '3': '3', '4': '4', '5': '5', '6': '6', '7': '7', '8': '8', '9': '9',
  Enter: 'Enter', Escape: 'Escape', Up: 'Up', Down: 'Down', Tab: 'Tab', Space: 'Space',
};

export async function sendKeys(name: string, keys: AllowedKey[]): Promise<void> {
  recentCaptures.clear();
  for (const k of keys) await tmux(['send-keys', '-t', name, KEY_MAP[k]]);
}

/**
 * Pastes text, then presses Enter. A paste (tmux buffer, bracketed when the app asks for it) arrives as one event, the
 * way a user's own paste does. Typed keystrokes (`send-keys -l`) arrive as a stream that Claude's input box splits
 * into several pastes, and the start of a long brief was lost that way.
 */
export async function sendText(name: string, text: string): Promise<void> {
  recentCaptures.clear();
  const file = path.join(os.tmpdir(), `ao-paste-${process.pid}-${name}-${Date.now()}`);
  fs.writeFileSync(file, text, { mode: 0o600 });
  const buffer = `ao-${name}`;
  try {
    await tmux(['load-buffer', '-b', buffer, file]);
    await tmux(['paste-buffer', '-p', '-d', '-b', buffer, '-t', name]);
  } finally {
    fs.rmSync(file, { force: true });
  }
  // An Enter right behind typed text is read as part of a paste by Claude's input box and gets swallowed.
  await new Promise((r) => setTimeout(r, 300));
  await tmux(['send-keys', '-t', name, 'Enter']);
}
