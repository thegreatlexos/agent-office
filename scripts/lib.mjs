// Shared helpers for the harness test and the Boss eval: an isolated Agent Office on its own ports, tmux socket and
// data folder, so a run never touches your real sessions.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'server', 'noop.js'));
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function startStack({ port, socket, bossBin, agentsDir, realWorkers = false, extraEnv = {} }) {
  const data = fs.mkdtempSync('/tmp/ao-harness-');
  const transcripts = path.join(data, 'transcripts');
  const env = {
    ...process.env,
    AO_PORT: String(port), AO_WEB_PORT: String(port + 1), AO_TMUX_SOCKET: socket, AO_DATA_DIR: data,
    AO_AUTOSTART_BOSS: '0', AO_BOSS_KICKOFF: '0', AO_DAYLOG_MINUTES: '0', AO_DISABLE_WORKTREES: '1', AO_MAX_BOSS_SPAWNS_PER_HOUR: '40',
    ...(realWorkers ? {} : { AO_WORKER_BIN: path.join(ROOT, 'scripts', 'stub-worker.mjs') }),
    AO_EDITOR_BIN: path.join(ROOT, 'scripts', 'stub-editor.mjs'), // a test run never opens the real VS Code
    AO_EXTRA_TRANSCRIPT_DIRS: transcripts, AO_EVAL_TRANSCRIPTS: transcripts,
    ...(bossBin ? { AO_CLAUDE_BIN: bossBin } : {}), ...(agentsDir ? { AO_AGENTS_DIR: agentsDir } : {}),
    ...extraEnv,
  };
  const log = fs.openSync(path.join(data, 'server.log'), 'a');
  const proc = spawn('pnpm', ['--filter', '@ao/server', 'start'], { cwd: ROOT, env, stdio: ['ignore', log, log], detached: true });
  const base = `http://127.0.0.1:${port}`;
  const api = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return res.json();
  };
  for (let i = 0; i < 80; i++) {
    try { await api('GET', '/api/sessions'); break; } catch { await sleep(250); }
  }
  const stop = () => {
    try { process.kill(-proc.pid, 'SIGTERM'); } catch { /* gone */ }
    try { execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }); } catch { /* none */ }
    fs.rmSync(data, { recursive: true, force: true });
  };
  return { base, api, data, transcripts, stop };
}

export async function mcpClient(base, data, caller) {
  const token = fs.readFileSync(path.join(data, 'mcp-token'), 'utf8').trim();
  const c = new Client({ name: 'harness', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp?session=${caller}`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const call = async (name, args = {}) => {
    const r = await c.callTool({ name, arguments: args });
    return { err: Boolean(r.isError), text: r.content[0]?.text ?? '' };
  };
  return { call, close: () => c.close() };
}

export function tmuxScreen(socket, name) {
  try { return execFileSync('tmux', ['-L', socket, 'capture-pane', '-p', '-t', name]).toString(); } catch { return ''; }
}
