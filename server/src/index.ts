import Fastify, { type FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as pty from 'node-pty';
import {
  ALLOWED_KEYS, ARCHETYPE_IDS, type AllowedKey, type ArchetypeId, type ServerEvent, type Session, type TermClientMessage,
} from '@ao/shared';
import type { WebSocket } from 'ws';
import fs from 'node:fs';
import { ALLOWED_HOSTS, PORT, SHELL_ENABLED } from './config';
import { WRAPUP_PROMPT, lastAssistantText, readBossChat, readSessionChat, workerExchange } from './chat';
import { listProjects } from './history';
import { buildMcpServer } from './mcp';
import { mcpToken } from './mcp-token';
import { recentCalls, recordCall } from './audit';
import { startDayLogSchedule } from './daylog';
import { AutonomyMeter } from './autonomy';
import { startGitWatch } from './git-status';
import { isOpenableFolder, openInEditor } from './editor';
import { runRetro, startRetroSchedule } from './retro';
import { recentHistory, searchHistory, startTranscriptIndex } from './transcript-index';
import { SessionManager } from './manager';
import { SessionStore } from './store';
import * as tmux from './tmux';
import { UPLOAD_LIMIT, saveUpload } from './uploads';
import { availableModels, defaultModels } from './models';
import { getUsage, startUsageScanner } from './usage';

const store = new SessionStore();
const manager = new SessionManager(store);
// No per-request lines: the UI polls, so they flood the terminal (and the pnpm wrapper's memory). A summary by route follows.
const app = Fastify({ logger: { level: 'info' }, disableRequestLogging: true });
await app.register(websocket);

// The server can spawn shells: only answer to our own UI (blocks DNS rebinding and cross-site WebSockets).
app.addHook('onRequest', async (req, reply) => {
  if (!ALLOWED_HOSTS.has(req.headers.host ?? '')) return reply.code(403).send({ error: 'bad host' });
  const origin = req.headers.origin;
  if (origin && !ALLOWED_HOSTS.has(origin.replace(/^https?:\/\//, ''))) {
    return reply.code(403).send({ error: 'bad origin' });
  }
});

const hits = new Map<string, number>();
app.addHook('onResponse', async (req) => {
  const key = `${req.method} ${req.routeOptions?.url ?? req.url.split('?')[0]}`;
  hits.set(key, (hits.get(key) ?? 0) + 1);
});
setInterval(() => {
  if (!hits.size) return;
  const rows = [...hits].sort((a, b) => b[1] - a[1]);
  const total = rows.reduce((n, [, c]) => n + c, 0);
  app.log.info(`requests in the last 10s: ${total} (${(total / 10).toFixed(1)}/s) | ${rows.slice(0, 6).map(([k, c]) => `${k} ${c}`).join(' | ')}`);
  hits.clear();
}, 10_000);

const clients = new Set<WebSocket>();
const broadcast = (e: ServerEvent) => {
  const msg = JSON.stringify(e);
  for (const c of clients) if (c.readyState === c.OPEN) c.send(msg);
};
store.on('upsert', (session) => broadcast({ type: 'upsert', session }));
store.on('remove', (id: string) => broadcast({ type: 'remove', id }));
const autonomy = new AutonomyMeter();
for (const s of store.list()) autonomy.observe(s);
store.on('upsert', (session: Session) => autonomy.observe(session));
store.on('remove', (id: string) => autonomy.forget(id));

app.get('/ws/events', { websocket: true }, (socket) => {
  clients.add(socket);
  socket.send(JSON.stringify({ type: 'snapshot', sessions: store.list() } satisfies ServerEvent));
  socket.on('close', () => clients.delete(socket));
});

app.get('/ws/term/:id', { websocket: true }, async (socket, req: FastifyRequest<{ Params: { id: string } }>) => {
  const { id } = req.params;
  // Start at the size the browser measured, so the first frame already fills the panel.
  const q = req.query as { cols?: string; rows?: string };
  const cols = Math.min(500, Math.max(20, Number(q.cols) || 120));
  const rows = Math.min(300, Math.max(5, Number(q.rows) || 32));
  let term: pty.IPty;
  try {
    await manager.ensureRunning(id);
    if (q.cols && q.rows) await tmux.resizeWindow(manager.tmuxName(id), cols, rows);
    term = pty.spawn('tmux', [...tmux.tmuxBase, 'attach-session', '-t', manager.tmuxName(id)], {
      name: 'xterm-256color',
      cols,
      rows,
      env: process.env as Record<string, string>,
    });
  } catch (err) {
    app.log.error(err);
    socket.send(`\r\n\x1b[31m${(err as Error).message}\x1b[0m\r\n`);
    socket.close();
    return;
  }
  term.onData((d) => socket.send(d));
  term.onExit(() => socket.close());
  socket.on('message', (raw) => {
    const msg = JSON.parse(raw.toString()) as TermClientMessage;
    if (msg.t === 'i') {
      manager.noteInput(id);
      term.write(msg.d);
    }
    else {
      const c = Math.max(2, msg.cols), r = Math.max(2, msg.rows);
      term.resize(c, r);
      void tmux.resizeWindow(manager.tmuxName(id), c, r); // the view in front wins, whatever else is attached
    }
  });
  // Killing the attach client only detaches; the tmux session (and claude) keeps running.
  socket.on('close', () => term.kill());
});

// A plain shell in a worker session's folder (the rail's Shell button). Same Host/Origin guard as every route; it is a
// full shell, so it is worker sessions only (not the Boss), can be switched off (AO_SHELL=0), and every open is logged.
app.get('/ws/shell/:id', { websocket: true }, async (socket, req: FastifyRequest<{ Params: { id: string } }>) => {
  const { id } = req.params;
  const fail = (text: string) => { socket.send(`\r\n\x1b[31m${text}\x1b[0m\r\n`); socket.close(); };
  const session = store.get(id);
  if (!SHELL_ENABLED) return fail('The shell is switched off (AO_SHELL=0).');
  if (!session || session.archetype === 'boss') return fail('No shell for this session.');
  if (!fs.statSync(session.cwd, { throwIfNoEntry: false })?.isDirectory()) return fail(`Folder is gone: ${session.cwd}`);
  const q = req.query as { cols?: string; rows?: string };
  const cols = Math.min(500, Math.max(20, Number(q.cols) || 120));
  const rows = Math.min(300, Math.max(5, Number(q.rows) || 32));
  const name = manager.shellName(id);
  let term: pty.IPty;
  try {
    await tmux.ensureShell(name, session.cwd);
    recordCall('ui_shell_open', { session: id, cwd: session.cwd }, 'opened');
    term = pty.spawn('tmux', [...tmux.tmuxBase, 'attach-session', '-t', `=${name}`], {
      name: 'xterm-256color', cols, rows, env: process.env as Record<string, string>,
    });
  } catch (err) {
    app.log.error(err);
    return fail((err as Error).message);
  }
  term.onData((d) => socket.send(d));
  term.onExit(() => socket.close());
  socket.on('message', (raw) => {
    let msg: TermClientMessage;
    try { msg = JSON.parse(raw.toString()) as TermClientMessage; } catch { return; }
    if (msg.t === 'i' && typeof msg.d === 'string') term.write(msg.d);
    else if (msg.t === 'r') term.resize(Math.max(2, Number(msg.cols) || 2), Math.max(2, Number(msg.rows) || 2));
  });
  // Killing the attach client only detaches; the shell keeps running until the session is removed.
  socket.on('close', () => term.kill());
});

app.get('/api/sessions', async () => store.list());
app.get('/api/history', async (req) => {
  const limit = Number((req.query as { limit?: string }).limit ?? 40);
  return await recentHistory(Math.min(Math.max(limit || 40, 1), 500));
});
app.get('/api/search', async (req) => searchHistory(String((req.query as { q?: string }).q ?? '')));
app.get('/api/projects', async () => listProjects());
app.get('/api/usage', async () => getUsage());
app.get('/api/autonomy', async () => autonomy.summary());

app.post('/api/sessions', async (req, reply) => {
  const b = req.body as { name?: string; archetype?: string; cwd?: string; resumeId?: string; worktree?: boolean; permissionMode?: string; model?: unknown };
  if (!b.archetype || !ARCHETYPE_IDS.includes(b.archetype as ArchetypeId)) {
    return reply.code(400).send({ error: 'unknown archetype' });
  }
  try {
    const permissionMode = b.permissionMode === 'manual' || b.permissionMode === 'auto' ? b.permissionMode : undefined;
    const model = typeof b.model === 'string' ? b.model : undefined;
    return await manager.create({ ...b, archetype: b.archetype as ArchetypeId, permissionMode, model });
  } catch (err) {
    return reply.code(400).send({ error: (err as Error).message });
  }
});

/** Models a session can run on, and the default per agent type. */
app.get('/api/models', async () => ({ models: availableModels(), defaults: defaultModels() }));

app.patch('/api/sessions/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const b = req.body as { name?: string; archetype?: ArchetypeId };
  const next = store.patch(id, {
    ...(b.name ? { name: b.name } : {}),
    ...(b.archetype && ARCHETYPE_IDS.includes(b.archetype) ? { archetype: b.archetype } : {}),
  });
  return next ?? reply.code(404).send({ error: 'not found' });
});

/** Dismiss a plain-text question: the session goes back to Ready and stays quiet until its next event. */
app.post('/api/sessions/:id/dismiss', async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const next = store.patch(id, { status: 'idle', activity: 'Done, waiting for you', quiet: true, waitingOn: undefined });
  return next ? { ok: true } : reply.code(404).send({ error: 'not found' });
});

app.post('/api/sessions/:id/stop', async (req) => {
  await manager.stop((req.params as { id: string }).id);
  return { ok: true };
});

/** Opens a worker session's folder (a worktree session: its worktree) in VS Code. The folder comes from the session record, never from the request. */
app.post('/api/sessions/:id/open-editor', async (req, reply) => {
  const session = store.get((req.params as { id: string }).id);
  if (!session || session.archetype === 'boss') return reply.code(404).send({ error: 'not found' });
  if (!isOpenableFolder(session.cwd)) return reply.code(409).send({ error: `Folder is gone: ${session.cwd}` });
  try {
    await openInEditor(session.cwd);
  } catch (err) {
    return reply.code(500).send({ error: `Could not open VS Code: ${(err as Error).message.split('\n')[0]}` });
  }
  recordCall('ui_open_editor', { session: session.id, cwd: session.cwd }, 'opened');
  return { ok: true };
});

app.delete('/api/sessions/:id', async (req) => ({ ok: true, ...(await manager.remove((req.params as { id: string }).id)) }));

/** Last lines of the session's terminal and any numbered choices, for answering from the inbox. */
app.get('/api/sessions/:id/pane', async (req, reply) => {
  const asked = (req.params as { id: string }).id;
  if (!store.get(asked)) return reply.code(404).send({ error: 'not found' });
  const id = manager.resolveLive(asked)!.id;
  try {
    const pane = { ...(await tmux.capturePane(manager.tmuxName(id))) }; // copy: the capture is shared between callers
    const s = store.get(id);
    if (s?.status === 'question') {
      const msg = lastAssistantText(s.claudeSessionId);
      if (msg) pane.lastMessage = msg.length > 1800 ? `…${msg.slice(-1800)}` : msg;
    }
    return pane;
  } catch {
    return reply.code(409).send({ error: 'session is not running' });
  }
});

/** A session's conversation for the readable view (markdown), instead of the terminal. */
app.get('/api/sessions/:id/chat', async (req, reply) => {
  const s = store.get((req.params as { id: string }).id);
  if (!s) return reply.code(404).send({ error: 'not found' });
  return { status: s.status, messages: readSessionChat(s.claudeSessionId) };
});

/** What a worker received from the Boss ('in', at the Boss's call) or last wrote ('out', at a digest), unaltered. */
app.get('/api/sessions/:id/exchange', async (req, reply) => {
  const s = store.get((req.params as { id: string }).id);
  if (!s) return reply.code(404).send({ error: 'not found' });
  const q = req.query as { at?: string; dir?: string };
  const at = Number(q.at);
  if (!Number.isFinite(at) || (q.dir !== 'in' && q.dir !== 'out')) return reply.code(400).send({ error: 'need at (ms) and dir=in|out' });
  return { text: workerExchange(s.claudeSessionId, at, q.dir) ?? null };
});

app.post('/api/sessions/:id/keys', async (req, reply) => {
  const asked = (req.params as { id: string }).id;
  const keys = (req.body as { keys?: unknown }).keys;
  if (!store.get(asked)) return reply.code(404).send({ error: 'not found' });
  const id = manager.resolveLive(asked)!.id;
  if (!Array.isArray(keys) || keys.length > 8 || !keys.every((k) => ALLOWED_KEYS.includes(k as AllowedKey))) {
    return reply.code(400).send({ error: 'keys not allowed' });
  }
  const s = store.get(id);
  await tmux.sendKeys(manager.tmuxName(id), keys as AllowedKey[]);
  recordCall('ui_keys', { id, keys, status: s?.status, activity: s?.activity, tool: s?.pendingTools?.at(-1)?.tool }, 'sent by the user');
  return { ok: true };
});

const badText = (text: unknown) =>
  typeof text === 'string' && text.length > 4000 ? 'Message too long for the input box: attach it as a file (+) instead' : 'Empty message';

app.post('/api/sessions/:id/send', async (req, reply) => {
  const asked = (req.params as { id: string }).id;
  const text = (req.body as { text?: unknown }).text;
  if (!store.get(asked)) return reply.code(404).send({ error: 'not found' });
  // An answer meant for an old entry of a conversation goes to the entry that is running it now.
  const id = manager.resolveLive(asked)!.id;
  if (typeof text !== 'string' || !text.trim() || text.length > 4000) return reply.code(400).send({ error: badText(text) });
  const s = store.get(id);
  recordCall('ui_send', { id, text, answering: s?.status === 'question' ? s.activity : undefined }, 'sent by the user');
  manager.noteDirectAnswer(id, text);
  // Through the manager: serialized with digests and relays, and checked for delivery like every other send.
  await manager.sendText(id, text);
  return { ok: true };
});

// Attachments arrive as the raw file; the name goes in the query.
app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: UPLOAD_LIMIT }, (_req, body, done) => done(null, body));

/** A file (or a long paste) for a session's chat. The client puts the returned path in the message. */
app.post('/api/sessions/:id/upload', async (req, reply) => {
  const { id } = req.params as { id: string };
  if (!store.get(id)) return reply.code(404).send({ error: 'not found' });
  if (!Buffer.isBuffer(req.body) || !req.body.length) return reply.code(400).send({ error: 'empty file' });
  return { path: saveUpload(id, String((req.query as { name?: string }).name ?? 'file'), req.body) };
});

// The Boss's control surface (MCP over HTTP, stateless). Bearer token plus the usual Host/Origin guard.
app.post('/mcp', async (req, reply) => {
  if (req.headers.authorization !== `Bearer ${mcpToken()}`) return reply.code(401).send({ error: 'unauthorized' });
  const caller = (req.query as { session?: string }).session;
  const server = buildMcpServer(manager, store, caller);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  reply.hijack();
  reply.raw.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req.raw, reply.raw, req.body);
});
app.get('/mcp', async (_req, reply) => reply.code(405).send({ error: 'use POST' }));

app.post('/api/boss', async () => manager.ensureBoss());

/** The Boss's tool calls and the server's decisions on them (audit trail; also used by the Boss eval). */
app.get('/api/boss/calls', async (req) => recentCalls(Number((req.query as { since?: string }).since ?? 0)));

app.post('/api/boss/send', async (req, reply) => {
  const text = (req.body as { text?: unknown }).text;
  if (typeof text !== 'string' || !text.trim() || text.length > 4000) return reply.code(400).send({ error: badText(text) });
  const boss = await manager.ensureBoss();
  await manager.sendText(boss.id, text.trim());
  return { ok: true, id: boss.id };
});

app.get('/api/boss/chat', async () => {
  const boss = store.list().find((s) => s.archetype === 'boss');
  const chat = readBossChat(boss?.claudeSessionId);
  // Names are looked up per request (not cached with the chat): a worker can be renamed.
  const messages = chat.messages.map((m) => (m.worker ? { ...m, worker: { ...m.worker, name: store.get(m.worker.id)?.name } } : m));
  return { id: boss?.id ?? null, status: boss?.status ?? null, conversationId: boss?.claudeSessionId ?? null, ...chat, messages };
});

app.post('/api/boss/wrapup', async () => {
  const boss = await manager.ensureBoss();
  await manager.sendText(boss.id, WRAPUP_PROMPT);
  return { ok: true };
});

app.post('/api/boss/compact', async () => {
  const boss = await manager.ensureBoss();
  await manager.sendText(boss.id, '/compact');
  return { ok: true };
});

app.post('/api/boss/retro', async (_req, reply) => {
  const r = await runRetro(manager, store, 'manual');
  return r.ok ? r : reply.code(409).send(r);
});

app.post('/api/boss/reset', async (req) => {
  // `kickoff: false` is for the Boss eval only; the UI sends no body and gets the opening suggestions.
  const boss = await manager.resetBoss((req.body as { kickoff?: unknown } | null)?.kickoff !== false);
  return { ok: true, id: boss.id };
});

app.post('/hook', async (req) => {
  const { session } = req.query as { session?: string };
  if (session) manager.applyHook(session, (req.body ?? {}) as Record<string, unknown>);
  return { ok: true };
});

if (process.env.AO_AUTOSTART_BOSS !== '0') {
  void manager.ensureBoss().catch((e: Error) => app.log.warn(`Boss not started: ${e.message}`));
  startRetroSchedule(manager, store, (msg) => app.log.info(msg));
  startDayLogSchedule(manager, store, (msg) => app.log.info(msg));
}
if (process.env.AO_GIT_WATCH !== '0') startGitWatch(store);
startUsageScanner();
startTranscriptIndex();
setInterval(() => void manager.reconcile(), 5000);
await manager.reconcile();
void manager.backfillQuestions();
await app.listen({ host: '127.0.0.1', port: PORT });
