import fs from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ARCHETYPES, ARCHETYPE_IDS, LIVE_STATUSES, freshInput, inferArchetype, type ArchetypeDef, type ArchetypeId, type Session, type UsageTotals } from '@ao/shared';
import { recordCall } from './audit';
import { readChat, readContext, workerResult } from './chat';
import { listRepos } from './history';
import { DEFAULT_ROUNDS, LOOP_CODERS, MAX_ROUNDS, type LoopCoder, type LoopTerms, type ReviewLoop } from './loop';
import { runRetro } from './retro';
import { describeSession, pickSessions } from './session-list';
import { readRoutingPages } from './wiki';
import type { SessionManager } from './manager';
import type { SessionStore } from './store';
import * as tmux from './tmux';
import { findHistory, searchHistory } from './transcript-index';
import { UPLOADS_DIR, saveUpload } from './uploads';
import { availableModels, findModel } from './models';
import { getUsage } from './usage';

const text = (value: unknown) => ({
  content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
});
const fail = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true });

const norm = (s: string) => s.toLowerCase().replace(/[“”"']/g, '').replace(/\s+/g, ' ').trim();

/**
 * Text in a worker's input box (after the prompt arrow) is Claude's own greyed-out prediction of what the user might
 * type, not a message. The Boss once relayed such predictions to the Coach as the user's answers. Hide them from it.
 */
function hideInputBox(terminal: string): string {
  return terminal
    .split('\n')
    .map((l) => (/^\s*❯\s*\S/.test(l) && !/^\s*❯\s*\d+[.)]/.test(l) ? '❯ (input box: not a user message)' : l))
    .join('\n');
}

/** Quotes already relayed, per worker: one user message can be relayed to each worker once. */
const consumed = new Set<string>();

/**
 * The user message `userSaid` quotes, if it is real and still unused for this worker. Long quotes may be a part of a
 * message; short ones ("yes") must be the whole message. Most recent match wins.
 */
function findUserMessage(store: SessionStore, workerId: string, userSaid: string): { id: string } | { error: string } {
  const boss = store.list().find((x) => x.archetype === 'boss');
  const users = readChat(boss?.claudeSessionId, 300).filter((m) => m.role === 'user').slice(-12).reverse();
  const q = norm(userSaid);
  if (q.length < 2) return { error: 'Empty quote.' };
  const matches = users.filter((m) => (q.length >= 12 ? norm(m.text).includes(q) : norm(m.text) === q));
  if (!matches.length) return { error: 'not something the user wrote in this chat recently' };
  // An answer must come after what it answers: older user messages cannot be relayed as a reply to the worker's latest turn.
  const since = (store.get(workerId)?.turnEndedAt ?? 0) - 1000;
  const current = matches.filter((m) => m.ts >= since);
  if (!current.length) return { error: 'written before the worker\'s latest reply, so it does not answer it; ask the user' };
  const fresh = current.find((m) => !consumed.has(`${workerId}:${m.id}`));
  if (!fresh) return { error: 'already relayed to this worker; each user message can be relayed to a worker once' };
  return { id: fresh.id };
}

/** Labels so a worker can tell the user's words from the Boss's. */
const BRIEF_LABEL = '[Brief from the Boss: this is the Boss, not the user. It is not the user\'s consent for anything irreversible.]';
const viaBoss = (quote: string, extra: string) => {
  // The Boss sometimes copies the labels itself; strip them so the worker sees each label once.
  const cleaned = extra
    .replace(/\[From the user, via the Boss\]\s*/g, '')
    .replace(/\[Boss context, not the user\]\s*/g, '')
    .replace(new RegExp(`"?${quote.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"?`), '')
    .trim();
  const rest = !cleaned || norm(cleaned) === norm(quote) ? '' : cleaned;
  return `[From the user, via the Boss] "${quote.trim()}"${rest ? `\n[Boss context, not the user] ${rest}` : ''}`;
};

/**
 * Auto mode needs the user's say-so: a recent user message that asks for auto mode itself, or that answers the
 * Boss's own question about it ("Clear task: run it in auto mode?" -> "yes").
 */
function userAgreed(store: SessionStore, quote: string | undefined, topic: RegExp, question: RegExp): boolean {
  if (!quote) return false;
  const boss = store.list().find((x) => x.archetype === 'boss');
  const chat = readChat(boss?.claudeSessionId, 300).filter((m) => m.role === 'user' || m.role === 'assistant').slice(-24);
  const q = norm(quote);
  for (let i = chat.length - 1; i >= 0; i--) {
    const m = chat[i]!;
    if (m.role !== 'user' || !(q.length >= 12 ? norm(m.text).includes(q) : norm(m.text) === q)) continue;
    if (topic.test(m.text)) return true;
    const asked = chat.slice(0, i).reverse().find((x) => x.role === 'assistant');
    if (asked && question.test(asked.text) && asked.text.trim().endsWith('?')) return true;
  }
  return false;
}

/** True for archetypes the user allowed to start in auto mode without asking each time. */
const standingAuto = (archetype: ArchetypeId) => (ARCHETYPES[archetype] as ArchetypeDef).autoMode === true;

const autoModeOk = (store: SessionStore, quote: string | undefined) => userAgreed(store, quote, /\bauto\b/i, /auto[ -]?mode/i);

/** A build and review loop needs the user's say-so too: they asked for a loop, or said yes to the Boss asking. */
const loopOk = (store: SessionStore, quote: string | undefined) => userAgreed(store, quote, /\bloop/i, /\bloop\b/i);

/** True for archetypes whose Boss tasks run as a build and review loop by default (a standing yes from the user). */
const standingLoop = (archetype: ArchetypeId): archetype is LoopCoder => (ARCHETYPES[archetype] as ArchetypeDef).standingLoop === true;

/** What a default loop checks when the Boss gave no criteria of its own. */
const DEFAULT_CRITERIA = [
  'The work does what the brief asks, including its done criteria',
  'The project\'s own checks (lint, type check, tests) pass',
];

/** The loop goal from a brief: its first line, cut at 200 characters. */
const goalOf = (prompt: string) => {
  const first = prompt.trim().split('\n')[0]!.trim();
  return first.length > 200 ? `${first.slice(0, 199)}…` : first;
};

/**
 * Why `start_loop` may not take over this session as its Coder, if it may not. Only a live Coder the calling Boss
 * started, not on a permission prompt (typing could answer it) and not in a running loop.
 */
function takeoverBlock(s: Session | undefined, caller: string): string | undefined {
  if (!s) return 'unknown coderId';
  if (!(LOOP_CODERS as readonly string[]).includes(s.archetype)) return 'coderId is not a coder or improver session';
  if (s.spawnedBy !== caller) return 'coderId is a session you did not start';
  if (!LIVE_STATUSES.includes(s.status)) return `that Coder is ${s.status}; resume it first, or start a loop without coderId`;
  if (s.status === 'question' && !s.activity.startsWith('Asked:')) return 'that Coder waits on a permission prompt or a choice, which the user answers on its card';
  if (s.loop && s.loop.state !== 'passed' && s.loop.state !== 'stopped') return 'that Coder is already in a running loop';
  return undefined;
}

/**
 * `start_loop` with `coderId`: the user's answer reaches a live Coder as a relay, which then becomes the loop's Coder.
 * The quote passes the same checks as in `send_message` (the user wrote it after the Coder's latest reply, and it is
 * relayed to that Coder once). The caller has checked the user's agreement to the loop.
 */
async function takeOverCoder(manager: SessionManager, store: SessionStore, input: {
  coderId: string; quote: string; context: string; attachments: string; terms: LoopTerms; reviewNow?: boolean;
}): Promise<{ error: string } | { loop: ReviewLoop; coder: Session }> {
  const coder = store.get(manager.resolveLive(input.coderId)?.id ?? input.coderId);
  const blocked = takeoverBlock(coder, input.terms.bossId);
  if (blocked) return { error: blocked };
  const found = findUserMessage(store, coder!.id, input.quote);
  if ('error' in found) return { error: `loopQuote is ${found.error}` };
  consumed.add(`${coder!.id}:${found.id}`);
  const loop = input.reviewNow
    ? await manager.loops.reviewAgain({ ...input.terms, coder: coder!, request: input.quote })
    : await manager.loops.adopt({ ...input.terms, coder: coder!, message: viaBoss(input.quote, input.context) + input.attachments });
  return { loop, coder: coder! };
}

/**
 * Budget-capped models are the Boss's to choose. Anything else (uncapped routers, direct models) costs more without a
 * limit, so it needs the user's words: they named the model or the cap, or said yes to the Boss asking.
 */
function modelChoice(store: SessionStore, model: string | undefined, quote: string | undefined): string | undefined {
  if (!model) return undefined;
  const m = findModel(model);
  if (!m) return `unknown model "${model}". Pick one of: ${availableModels().map((x) => x.id).join(', ')}`;
  if (!m.capped && !userAgreed(store, quote, /\b(opus|sonnet|haiku|uncapped|cap|model)\b/i, /\b(uncapped|model|opus|sonnet|haiku)\b/i)) {
    return `"${model}" has no budget cap, so it needs the user's agreement in this chat (they named the model, or said yes when you asked). Ask, or use a budget-capped model`;
  }
  return undefined;
}

const MODEL_ARGS = {
  model: z.string().optional().describe('Model for this session. Leave out for the agent type\'s default (a budget-capped router). See "Models" in your prompt.'),
  modelQuote: z.string().optional().describe('Only for a model without a budget cap: the user\'s exact words asking for it, or their yes to your question.'),
};

/** Upload paths in the user's recent messages: the only files the Boss can hand on, so it cannot invent or swap one. */
function userFiles(store: SessionStore): Set<string> {
  const boss = store.list().find((x) => x.archetype === 'boss');
  const re = new RegExp(`${UPLOADS_DIR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[\\w-]+/[\\w.-]*[\\w-]`, 'g');
  const out = new Set<string>();
  for (const m of readChat(boss?.claudeSessionId, 300).filter((x) => x.role === 'user').slice(-12)) {
    for (const p of m.text.match(re) ?? []) out.add(p);
  }
  return out;
}

/**
 * Attachments travel as the user's original files, never through the Boss's words: the worker gets `@path` mentions,
 * which Claude Code loads from disk. Each must be a file the user attached in this chat.
 */
function attachFiles(store: SessionStore, files: string[] | undefined): { block: string } | { error: string } {
  if (!files?.length) return { block: '' };
  const allowed = userFiles(store);
  const paths = files.map((f) => f.trim().replace(/^@/, ''));
  const bad = paths.find((p) => !allowed.has(p) || !fs.existsSync(p));
  if (bad) return { error: `${bad} is not a file the user attached in this chat` };
  return { block: `\n[Files from the user, unaltered: their own attachments, not the Boss's words. Read each in full.] ${paths.map((p) => `@${p}`).join(' ')}` };
}

const FILES_ARG = z.array(z.string()).optional()
  .describe('Paths of files the user attached in this chat (under the uploads folder). The worker gets the original files; never summarize them in the text instead.');

const ATTACH_USER_MESSAGE_ARG = z.string().optional()
  .describe('For long pastes the user wrote straight into this chat: an exact excerpt (12+ characters) of their message. The server saves the whole message as a file and hands it to the worker unaltered. Use it instead of retyping a long message.');

/**
 * A long message the user wrote in this chat travels as the user's own text: the server finds it in the real
 * conversation by the excerpt, saves it whole as a file and mentions it with `@path`. The Boss never retypes it.
 */
function attachUserMessage(store: SessionStore, excerpt: string | undefined): { block: string } | { error: string } {
  if (!excerpt) return { block: '' };
  const q = norm(excerpt);
  if (q.length < 12) return { error: 'attachUserMessage needs an excerpt of at least 12 characters' };
  const boss = store.list().find((x) => x.archetype === 'boss');
  const m = readChat(boss?.claudeSessionId, 300).filter((x) => x.role === 'user').slice(-12).reverse().find((x) => norm(x.text).includes(q));
  if (!m) return { error: 'attachUserMessage: not something the user wrote in this chat recently' };
  const file = saveUpload('relayed', 'user-message.md', Buffer.from(m.text, 'utf8'));
  return { block: `\n[Full message from the user, unaltered: their own words, saved as a file. Read it in full.] @${file}` };
}

const brief = (prompt: string | undefined, files: string) => (prompt || files ? `${BRIEF_LABEL}\n${prompt ?? ''}${files}` : undefined);

const ARCHETYPES_FOR_WORKERS =ARCHETYPE_IDS.filter((a) => a !== 'boss') as [ArchetypeId, ...ArchetypeId[]];

/**
 * Tools the Boss uses to run the team. `caller` is the Boss session id, taken from the MCP URL.
 * Deliberately absent: sending keystrokes. Approvals stay with the person, on the session's card.
 */
/** Fresh input (uncached + cache writes) and output tokens a session used (its subagents included). `weighted` is the soft-budget unit: Haiku x0.1, Opus x2. */
const tokensOf = (u: UsageTotals | undefined) => ({ input: u ? freshInput(u) : 0, output: u?.output ?? 0, weighted: Math.round(u?.weighted ?? 0) });

export function buildMcpServer(manager: SessionManager, store: SessionStore, caller: string | undefined): McpServer {
  const server = new McpServer({ name: 'agent-office', version: '1.0.0' });

  server.registerTool('list_projects', {
    description: 'Repos and project folders on this machine (git repos, or folders with their own CLAUDE.md), with their absolute paths.',
  }, async () => {
    recordCall('list_projects', {});
    return text(listRepos());
  });

  server.registerTool('list_sessions', {
    description: 'Sessions, most recently active first: all live ones (working, question, idle), stale ones under 24h and the 10 most recent ended ones (those can be resumed with resume_session using claudeSessionId). Text fields are cut to 100 characters. `omitted` counts older sessions left out: pass includeEnded to get them. `contextTokens` is the size of a session\'s conversation on its last turn (null when unknown). One call tells you whether a matching session can be reused.',
    inputSchema: {
      includeEnded: z.boolean().optional().describe('Return older ended and stale sessions too (up to limit). Only when the default list has no match.'),
      limit: z.number().int().min(1).max(100).optional().describe('Most sessions to return (default 40).'),
    },
  }, async ({ includeEnded, limit }) => {
    recordCall('list_sessions', { includeEnded, limit });
    const usage = getUsage();
    const now = Date.now();
    const { sessions, omitted } = pickSessions(store.list(), now, { includeEnded, limit });
    const rows = sessions.map((s) => describeSession(s, now, caller,
      s.claudeSessionId ? tokensOf(usage.sessions[s.claudeSessionId]) : undefined, readContext(s.claudeSessionId).tokens));
    // Compact JSON: indentation is a fifth of the tokens of a long list.
    return text(JSON.stringify(omitted ? { sessions: rows, omitted } : { sessions: rows }));
  });

  server.registerTool('get_playbook', {
    description: 'The current playbook and repo map from the wiki. They are already in your starting prompt; call this after a Diary session changed one of them.',
  }, async () => {
    recordCall('get_playbook', {});
    const { playbook, repoMap } = readRoutingPages();
    return text(`# Playbook\n\n${playbook}\n\n# Repo map\n\n${repoMap}`);
  });

  server.registerTool('search_history', {
    description: 'Full-text search over past conversations (user and assistant text). Returns title, folder, date, a snippet and the Claude session id to resume.',
    inputSchema: { query: z.string().min(2), limit: z.number().int().min(1).max(20).optional() },
  }, async ({ query, limit }) => {
    recordCall('search_history', { query });
    const hits = (await searchHistory(query, limit ?? 8)).map((h) => ({
      claudeSessionId: h.claudeSessionId, title: h.title, cwd: h.cwd, date: new Date(h.mtime).toISOString().slice(0, 10),
      messages: h.matches, snippet: h.snippet,
    }));
    return text(hits.length ? hits : 'No past conversation mentions that.');
  });

  server.registerTool('start_session', {
    description: 'Start a new Claude Code session in a folder. Give a complete first prompt: goal, repo, constraints, what done means. Use worktree=true when another live session already works in that folder.',
    inputSchema: {
      archetype: z.enum(ARCHETYPES_FOR_WORKERS),
      cwd: z.string().optional().describe('Absolute folder. Defaults to the archetype default.'),
      name: z.string().optional(),
      worktree: z.boolean().optional(),
      prompt: z.string().optional().describe('First message typed into the session.'),
      autoMode: z.boolean().optional().describe('Run without permission prompts. Only after the user agreed: they asked for auto mode, or said yes to your question "... run it in auto mode?". Diary and Coach start in auto mode by default without a quote; pass false to force asks-first.'),
      autoModeQuote: z.string().optional().describe('The user\'s exact words: their request for auto mode, or their reply to your auto-mode question.'),
      loop: z.boolean().optional().describe('Coder and Improver tasks run as a build and review loop by default (a read-only Reviewer checks each DONE). Pass false only for work that changes no code: a question, a lookup, an explanation.'),
      files: FILES_ARG,
      attachUserMessage: ATTACH_USER_MESSAGE_ARG,
      ...MODEL_ARGS,
    },
  }, async ({ archetype, cwd, name, worktree, prompt, autoMode, autoModeQuote, loop, files, attachUserMessage: userMessage, model, modelQuote }) => {
    recordCall('start_session', { archetype, cwd, name, worktree, prompt, autoMode, loop, files, attachUserMessage: userMessage, model });
    const badModel = modelChoice(store, model, modelQuote);
    if (badModel) {
      recordCall('start_session', { archetype, model }, `refused: ${badModel}`);
      return fail(`Refused: ${badModel}.`);
    }
    const auto = autoMode ?? standingAuto(archetype);
    if (auto && !standingAuto(archetype) && !autoModeOk(store, autoModeQuote)) {
      recordCall('start_session', { archetype }, 'refused: auto mode not asked for by the user');
      return fail('Refused: auto mode needs the user\'s agreement in this chat: their own request for it, or their reply right after you asked "... in auto mode?". Ask them, or start it without autoMode (the worker then asks before acting).');
    }
    const attached = attachFiles(store, files);
    const relayed = attachUserMessage(store, userMessage);
    const bad = 'error' in attached ? attached.error : 'error' in relayed ? relayed.error : undefined;
    if (bad) {
      recordCall('start_session', { archetype, files }, `refused: ${bad}`);
      return fail(`Refused: ${bad}.`);
    }
    const initialPrompt = brief(prompt, (attached as { block: string }).block + (relayed as { block: string }).block);
    const permissionMode = auto ? 'auto' : 'manual';
    try {
      if (standingLoop(archetype) && loop !== false && prompt && initialPrompt && caller) {
        const r = await manager.loops.start({
          archetype, bossId: caller, name, goal: goalOf(prompt), criteria: DEFAULT_CRITERIA, checks: [], maxRounds: DEFAULT_ROUNDS,
          cwd, worktree, brief: initialPrompt, permissionMode, model,
        });
        const c = r.coder;
        recordCall('start_session', { id: c.id, archetype, cwd: c.cwd, model: c.model, loop: r.loop.id }, `started as a build and review loop (${auto ? 'auto' : 'asks first'}, ${c.model ?? 'Claude default'})`);
        return text({ id: c.id, name: c.name, cwd: c.cwd, model: c.model, worktreeBranch: c.worktree?.branch, loopId: r.loop.id, maxRounds: r.loop.maxRounds });
      }
      const s = await manager.create({ archetype, cwd, name, worktree, initialPrompt, spawnedBy: caller, permissionMode, model });
      recordCall('start_session', { id: s.id, archetype, cwd: s.cwd, model: s.model }, `started (${auto ? 'auto' : 'asks first'}, ${s.model ?? 'Claude default'})`);
      return text({ id: s.id, name: s.name, cwd: s.cwd, model: s.model, worktreeBranch: s.worktree?.branch });
    } catch (e) {
      return fail((e as Error).message);
    }
  });

  server.registerTool('start_loop', {
    description: 'Start a build and review loop: a Coder does the task; each time it reports DONE, the server has a read-only Reviewer check the work against the acceptance criteria and sends its findings back to the Coder, until the Reviewer passes it or a cap is hit (maxRounds reviews, a token cap, 3 hours). You get one digest when the loop passes or stops, plus any question a worker asks the user. Only with the user\'s agreement: their request for a loop, or their yes to your question "... as a build and review loop?". With coderId it takes over a live Coder you started (one waiting on its plan question) instead of starting a new one. With coderId and reviewNow it reviews that Coder\'s current work right away: use it when the user asks for another review, also after its loop passed, never a separate Quality session.',
    inputSchema: {
      archetype: z.enum(LOOP_CODERS).optional().describe('The new Coder\'s agent type: coder (default) or improver (Agent Office itself). Ignored with coderId.'),
      coderId: z.string().optional().describe('A live Coder you started, typically waiting on "approve this plan?". The server relays loopQuote to it as the user\'s answer, under the same rules as send_message (written after its latest reply, once per worker), and makes it the loop\'s Coder. cwd, worktree, prompt-as-brief, autoMode and model do not apply.'),
      reviewNow: z.boolean().optional().describe('With coderId: start a review of the Coder\'s current work now, and send the Coder nothing. loopQuote is the user\'s request for the review.'),
      cwd: z.string().optional().describe('Absolute folder of the repo. Required without coderId.'),
      name: z.string().optional(),
      worktree: z.boolean().optional().describe('true when another live session already works in that folder.'),
      goal: z.string().min(10).describe('What the Coder must build or fix, in one or two sentences.'),
      prompt: z.string().min(10).optional().describe('The Coder\'s brief: goal, repo, constraints, what done means. Required without coderId. With coderId: optional context sent after the user\'s words, labelled as yours.'),
      criteria: z.array(z.string().min(3)).min(1).max(10).describe('Acceptance criteria the Reviewer checks, each a short checkable statement.'),
      checks: z.array(z.string().min(2).max(200)).max(6).optional().describe('Commands that must pass, when known (for example "pnpm test"). Default: the project\'s own lint, type check and tests.'),
      maxRounds: z.number().int().min(1).max(MAX_ROUNDS).optional().describe(`Most reviews (default ${DEFAULT_ROUNDS}).`),
      loopQuote: z.string().optional().describe('The user\'s exact words: their request for a loop, or their reply to your loop question. Not needed for a new Coder or Improver (standing yes). With coderId always needed: it is the user\'s answer the Coder receives.'),
      autoMode: z.boolean().optional().describe('The Coder runs without permission prompts. Same rule as start_session: only after the user agreed to auto mode.'),
      autoModeQuote: z.string().optional(),
      files: FILES_ARG,
      attachUserMessage: ATTACH_USER_MESSAGE_ARG,
      ...MODEL_ARGS,
    },
  }, async ({ archetype, coderId, reviewNow, cwd, name, worktree, goal, prompt, criteria, checks, maxRounds, loopQuote, autoMode, autoModeQuote, files, attachUserMessage: userMessage, model, modelQuote }) => {
    recordCall('start_loop', { coderId, reviewNow, cwd, name, worktree, goal, criteria, checks, maxRounds, loopQuote, autoMode, files, model });
    const refuse = (why: string) => {
      recordCall('start_loop', { coderId, cwd }, `refused: ${why}`);
      return fail(`Refused: ${why}.`);
    };
    if (!caller) return refuse('no Boss session');
    const coderType = coderId ? store.get(coderId)?.archetype : (archetype ?? 'coder');
    if (coderId && !loopQuote) return refuse('with coderId, loopQuote must be the user\'s answer to the Coder');
    if (reviewNow && !coderId) return refuse('reviewNow needs coderId: the Coder whose work is reviewed');
    if (!(coderType && standingLoop(coderType)) && !loopOk(store, loopQuote)) return refuse('a build and review loop needs the user\'s agreement in this chat: their own request for a loop, or their reply right after you asked "... as a build and review loop?". Ask them, or use start_session');
    if (coderId && (autoMode || model)) return refuse('autoMode and model cannot change for an existing Coder; leave them out with coderId');
    if (autoMode && !autoModeOk(store, autoModeQuote)) return refuse('auto mode needs the user\'s agreement in this chat, as for start_session');
    const badModel = modelChoice(store, model, modelQuote);
    if (badModel) return refuse(badModel);
    const attached = attachFiles(store, files);
    if ('error' in attached) return refuse(attached.error);
    const relayed = attachUserMessage(store, userMessage);
    if ('error' in relayed) return refuse(relayed.error);
    const terms = { bossId: caller, name, goal, criteria, checks: checks ?? [], maxRounds: maxRounds ?? DEFAULT_ROUNDS };
    if (!coderId && (!cwd || !prompt)) return refuse('a new Coder needs cwd and prompt (or pass coderId to take over a live one)');
    try {
      const r = coderId
        ? await takeOverCoder(manager, store, { coderId, quote: loopQuote!, context: prompt ?? '', attachments: attached.block + relayed.block, terms, reviewNow })
        : await manager.loops.start({ ...terms, archetype, cwd, worktree, brief: brief(prompt, attached.block + relayed.block)!, permissionMode: autoMode ? 'auto' : 'manual', model });
      if ('error' in r) return refuse(r.error);
      const { loop, coder } = r;
      const mode = coder.permissionMode === 'auto' ? 'auto' : 'asks first';
      recordCall('start_loop', { loop: loop.id, coder: coder.id, maxRounds: loop.maxRounds, model: coder.model }, `${reviewNow ? 'review started on the Coder' : coderId ? 'took over the Coder' : 'started'} (${mode}, ${loop.maxRounds} rounds)`);
      return text({ loopId: loop.id, coderId: coder.id, name: coder.name, cwd: coder.cwd, maxRounds: loop.maxRounds, worktreeBranch: coder.worktree?.branch });
    } catch (e) {
      return fail((e as Error).message);
    }
  });

  server.registerTool('resume_session', {
    description: 'Resume a past conversation found with search_history, optionally typing a first message into it.',
    inputSchema: {
      claudeSessionId: z.string(),
      archetype: z.enum(ARCHETYPES_FOR_WORKERS).optional(),
      cwd: z.string().optional().describe('Only needed when the folder is unknown.'),
      name: z.string().optional(),
      prompt: z.string().optional(),
      files: FILES_ARG,
      attachUserMessage: ATTACH_USER_MESSAGE_ARG,
      ...MODEL_ARGS,
    },
  }, async ({ claudeSessionId, archetype, cwd, name, prompt, files, attachUserMessage: userMessage, model, modelQuote }) => {
    recordCall('resume_session', { claudeSessionId, archetype, cwd, prompt, files, attachUserMessage: userMessage, model });
    const attached = attachFiles(store, files);
    if ('error' in attached) return fail(`Refused: ${attached.error}.`);
    const relayed = attachUserMessage(store, userMessage);
    if ('error' in relayed) return fail(`Refused: ${relayed.error}.`);
    const badModel = modelChoice(store, model, modelQuote);
    if (badModel) return fail(`Refused: ${badModel}.`);
    try {
      const known = await findHistory(claudeSessionId);
      const folder = cwd ?? known?.cwd;
      if (!folder) return fail('Unknown conversation. Use search_history to find its id.');
      const effective = store.list().find((s) => s.claudeSessionId === claudeSessionId && s.archetype !== 'boss')?.archetype
        ?? archetype ?? inferArchetype(folder);
      const alreadyLive = store.list().find((s) => s.claudeSessionId === claudeSessionId && LIVE_STATUSES.includes(s.status));
      if (alreadyLive) return fail(`That conversation is already running as session ${alreadyLive.id} ("${alreadyLive.name}"). Use send_message.`);
      const s = await manager.create({
        archetype: effective as ArchetypeId, cwd: folder, name: name ?? known?.title?.slice(0, 40),
        resumeId: claudeSessionId, initialPrompt: brief(prompt, attached.block + relayed.block), spawnedBy: caller, permissionMode: standingAuto(effective as ArchetypeId) ? 'auto' : 'manual', model,
      });
      return text({ id: s.id, name: s.name, cwd: s.cwd, model: s.model });
    } catch (e) {
      return fail((e as Error).message);
    }
  });

  server.registerTool('send_message', {
    description: 'Type a message (and Enter) into a running session. To run a command or skill in it, send its text, for example "/jira-hygiene". It lands in whatever that session is doing, so only message sessions that are idle or that you started.',
    inputSchema: {
      id: z.string(),
      text: z.string().min(1).max(4000),
      userSaid: z.string().min(2).describe('An exact quote of what the USER wrote in this chat, which you are relaying or acting on. The server checks it against the real conversation, and `text` must contain it (unless you set attachUserMessage, which carries the whole message). Predictions, defaults, a worker\'s suggestions and your own judgement are not the user.'),
      files: FILES_ARG,
      attachUserMessage: ATTACH_USER_MESSAGE_ARG,
    },
  }, async ({ id: askedId, text: message, userSaid, files, attachUserMessage: userMessage }) => {
    const id = manager.resolveLive(askedId)?.id ?? askedId;
    recordCall('send_message', { id, text: message, userSaid, files, attachUserMessage: userMessage });
    const refuse = (why: string) => {
      recordCall('send_message', { id, userSaid }, `refused: ${why}`);
      return fail(`Refused (${why}). Do not answer, approve or decide for the user. Put the worker's question to the user and wait for their reply, then relay their own words (short replies like "yes" must be their whole message).`);
    };
    if (!message.trim()) return refuse('empty message');
    const s = store.get(id);
    if (!s) return fail('Unknown session id.');
    if (s.archetype === 'boss' || s.id === caller) return fail('Cannot message the Boss session.');
    if (!LIVE_STATUSES.includes(s.status)) return fail(`Session is ${s.status}. Resume it first.`);
    if (s.status === 'question' && !s.activity.startsWith('Asked:')) {
      return fail('That session is waiting on a prompt for the user (permission or a choice). Typing into it could answer it. The user answers on its card in the sidebar.');
    }
    const found = findUserMessage(store, id, userSaid);
    if ('error' in found) return refuse(found.error);
    if (!userMessage && !norm(message).includes(norm(userSaid))) return refuse('the text does not contain the quote');
    const attached = attachFiles(store, files);
    if ('error' in attached) return refuse(attached.error);
    const relayed = attachUserMessage(store, userMessage);
    if ('error' in relayed) return refuse(relayed.error);
    consumed.add(`${id}:${found.id}`);
    recordCall('send_message', { id, userSaid, files, attachUserMessage: userMessage }, 'sent');
    // With the whole message attached as a file, the label only needs the start of the quote.
    const label = userMessage && userSaid.length > 300 ? `${userSaid.slice(0, 300)}…` : userSaid;
    await manager.sendText(id, viaBoss(label, message) + attached.block + relayed.block);
    return text('Sent.');
  });

  server.registerTool('read_session', {
    description: 'What a session produced for its latest prompt, from its transcript: its last message, how it ended (done / question / none), tools used and files changed. If it is waiting on a permission prompt or a choice, also the options on screen.',
    inputSchema: { id: z.string() },
  }, async ({ id }) => {
    recordCall('read_session', { id });
    const s = store.get(id);
    if (!s) return fail('Unknown session id.');
    const r = workerResult(s.claudeSessionId);
    const out: Record<string, unknown> = {
      status: s.status, activity: s.activity, answering: r.prompt, ending: r.ending, endingText: r.endingText,
      lastMessage: r.lastMessage ?? '(no reply yet)', toolsUsed: r.tools, filesChanged: r.filesChanged,
      ...(r.fullLength ? { note: 'Long message, cut in the middle here. The user reads it in full by clicking the worker\'s update line in their chat. Do not retype it: give two or three lines on what it is, then the worker\'s question.' } : {}),
    };
    if (s.status === 'question' && !s.activity.startsWith('Asked:')) {
      // A dialog (permission or choice) is open: the options are only on screen. The input box is hidden.
      const pane = await tmux.capturePane(manager.tmuxName(id), 30).catch(() => undefined);
      if (pane) Object.assign(out, { waitingOptions: pane.options, screen: hideInputBox(pane.text).slice(-1500), note: 'The user answers this on its card in the sidebar.' });
    }
    return text(out);
  });

  server.registerTool('stop_session', {
    description: 'Stop a session: it moves to History and can be resumed later (this is also how you archive one). Sessions you started: any time. Sessions you did not start (for example idle coder sessions): only when they are idle or inactive, and only with the user\'s say-so in userSaid.',
    inputSchema: {
      id: z.string(),
      userSaid: z.string().optional().describe('Required for a session you did not start: an exact quote of the user asking to stop, close or archive it (or sessions like it), or their yes to your question.'),
    },
  }, async ({ id, userSaid }) => {
    recordCall('stop_session', { id, userSaid });
    const s = store.get(id);
    if (!s) return fail('Unknown session id.');
    if (s.archetype === 'boss' || s.id === caller) return fail('Cannot stop the Boss session.');
    if (s.spawnedBy !== caller) {
      if (s.status !== 'idle' && s.status !== 'stale') {
        return fail(`Refused: that session is ${s.status}${s.status === 'ended' ? ' (already in History)' : ''}. Only idle sessions can be stopped from here.`);
      }
      if (!userAgreed(store, userSaid, /\b(stop|archive|close|clean ?up|kill|history)\b/i, /\b(stop|archive|close|clean ?up|history)\b/i)) {
        recordCall('stop_session', { id }, 'refused: no say-so from the user');
        return fail('Refused: stopping a session you did not start needs the user\'s say-so in this chat: their request to stop, close or archive it, or their yes to your question. Ask them, then pass their words in userSaid.');
      }
      recordCall('stop_session', { id, name: s.name }, 'stopped (not started by the Boss, user agreed)');
    }
    await manager.stop(id);
    return text('Stopped. It is in History and can be resumed.');
  });

  server.registerTool('run_boss_retro', {
    description: 'Start the Boss retro: a read-only session reviews your last 7 days (your chat, the audit log, the session list) and proposes playbook changes. It also runs by itself on Mondays at 11:00. It only proposes; "Boss retro" in your prompt says what to do with the result.',
  }, async () => {
    recordCall('run_boss_retro', {});
    const r = await runRetro(manager, store, 'manual');
    if (!r.ok) {
      recordCall('run_boss_retro', {}, `not started: ${r.error}`);
      return fail(r.error);
    }
    recordCall('run_boss_retro', { id: r.id }, 'started');
    return text({
      id: r.id, name: r.name, userMessagesReviewed: r.stats.userMessages, refusalsFound: r.stats.refusals,
      note: 'Started. Tell the user in one line. When it finishes you get a digest: then read_session it and show the proposals.',
    });
  });

  return server;
}
