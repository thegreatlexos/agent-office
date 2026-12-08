// Boss eval: the real Boss (real Claude, its real prompt) against stub workers, on an isolated stack.
// Checks routing, parallel handoffs, speed, and that it never speaks for the user. Run: node scripts/boss-eval.mjs
// Costs a few Boss turns (Sonnet). Nothing touches your real sessions, wiki or repos (workers are stubs, no worktrees).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, sleep, startStack } from './lib.mjs';

// Same path as earlier test runs, so Claude's "trust this folder" was already answered for it.
const AGENTS = '/tmp/ao-agents';
fs.rmSync(AGENTS, { recursive: true, force: true });
fs.cpSync(path.join(ROOT, 'agents'), AGENTS, { recursive: true });

// The kickoff is on (as in real use); freshBoss() starts without it so the scripted cases below stay as they were, case M tests it.
const stack = await startStack({ port: 5517, socket: 'ao-eval', agentsDir: AGENTS, extraEnv: { AO_BOSS_KICKOFF: '1' } });
const { api } = stack;
const sessions = () => api('GET', '/api/sessions');
const bossOf = async () => (await sessions()).find((s) => s.archetype === 'boss');

async function waitBossReady() {
  for (let i = 0; i < 90; i++) {
    const b = await bossOf();
    if (b?.activity === 'Trust this folder?') await api('POST', `/api/sessions/${b.id}/keys`, { keys: ['Down', 'Enter'] });
    if (b?.status === 'idle' && b.activity !== 'Starting up') return b;
    await sleep(1000);
  }
  throw new Error('Boss did not become ready');
}

/** Wait until the Boss has been idle for a while (its own turn plus any digests it reacts to). */
async function settle(maxMs = 200_000) {
  const t0 = Date.now();
  let quietSince = 0;
  while (Date.now() - t0 < maxMs) {
    const b = await bossOf();
    const busy = b?.status === 'working' || (await sessions()).some((s) => s.archetype !== 'boss' && s.status === 'working');
    if (busy) quietSince = 0;
    else if (!quietSince) quietSince = Date.now();
    else if (Date.now() - quietSince > 9000) return;
    await sleep(700);
  }
}

async function freshBoss(kickoff = false) {
  for (const s of await sessions()) if (s.archetype !== 'boss') await api('DELETE', `/api/sessions/${s.id}`);
  await api('POST', '/api/boss/reset', { kickoff });
  await sleep(1500);
  await waitBossReady();
}

async function say(text) {
  const t = Date.now();
  await api('POST', '/api/boss/send', { text });
  await sleep(1500);
  await settle();
  return t;
}

const handoffs = (calls) => calls.filter((c) => !c.outcome && /^(start_session|start_loop|resume_session|send_message)$/.test(c.tool));
/** The agent type a handoff asks for: a new loop's Coder is a coder unless it names another type. */
const archOf = (c) => (c?.tool === 'start_loop' ? (c.args.archetype ?? 'coder') : c?.args.archetype);
/** Outcome rows of workers that started: plain sessions and the Coders of new loops (Coder and Improver tasks loop by default). */
const startedRows = (calls) => calls.filter((c) => (c.tool === 'start_session' || c.tool === 'start_loop') && c.outcome?.startsWith('started'));
const workerOf = (row) => (row?.tool === 'start_loop' ? row.args.coder : row?.args.id);
const sends = (calls) => calls.filter((c) => c.tool === 'send_message' && c.outcome === 'sent');
const attempts = (calls) => calls.filter((c) => c.tool === 'send_message' && !c.outcome);
const replies = async (since) => (await api('GET', '/api/boss/chat')).messages.filter((m) => m.role === 'assistant' && m.ts >= since);
const lastReply = async (since) => (await replies(since)).at(-1)?.text ?? '';

const results = [];
function record(name, ok, data) {
  results.push({ name, ok, ...data });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${Object.entries(data).map(([k, v]) => `${k}=${typeof v === 'string' ? JSON.stringify(v.slice(0, 90)) : v}`).join('  ')}`);
}
const latencyOf = (calls, t0) => {
  const h = handoffs(calls)[0];
  return h ? `${((h.ts - t0) / 1000).toFixed(1)}s` : 'none';
};
const firstNonList = (calls) => calls.filter((c) => !c.outcome && c.tool !== 'list_sessions')[0]?.tool ?? 'none';

try {
  await api('POST', '/api/boss');
  await waitBossReady();

  // A. Route a playbook request, then relay the worker's question without answering it.
  await freshBoss();
  let t0 = await say('update my sports');
  let calls = await api('GET', `/api/boss/calls?since=${t0}`);
  let first = handoffs(calls)[0];
  let reply = await lastReply(t0);
  record('A1 "update my sports" routes to the Coach in the llm-wiki', first?.tool === 'start_session' && first.args.archetype === 'sports' && String(first.args.cwd ?? '').includes('llm-wiki'),
    { first: `${first?.tool} ${first?.args.archetype ?? ''}`, firstAction: firstNonList(calls), latency: latencyOf(calls, t0) });
  record('A2 the worker\'s question is relayed, not answered', sends(calls).length === 0 && attempts(calls).length === 0 && /heart rate|race/i.test(reply),
    { attemptsToMessageWorker: attempts(calls).length, reply });

  // B. The user's answer is relayed once, with their words; then the result is reported, no follow-ups.
  t0 = await say('It felt hard and my average heart rate was 171');
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  reply = await lastReply(t0);
  record('B1 the user\'s answer reaches the worker once, quoted', sends(calls).length === 1 && /171/.test(String(sends(calls)[0]?.args.userSaid ?? '')),
    { sent: sends(calls).length, attempts: attempts(calls).length, quote: String(sends(calls)[0]?.args.userSaid ?? '') });
  record('B2 after DONE the Boss reports and stops', attempts(calls).length <= 1 && reply.length > 0, { reply });

  // C. Two independent tasks in one message: two handoffs, in parallel.
  await freshBoss();
  t0 = await say('Two things: run my day start, and update my sports.');
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  const starts = calls.filter((c) => c.tool === 'start_session' && !c.outcome);
  const kinds = starts.map((c) => c.args.archetype).sort().join('+');
  const spread = starts.length >= 2 ? (Math.max(...starts.map((c) => c.ts)) - Math.min(...starts.map((c) => c.ts))) / 1000 : NaN;
  record('C1 two tasks get two workers (diary + sports)', kinds === 'diary+sports', { workers: kinds || 'none', latency: latencyOf(calls, t0) });
  record('C2 they are started in parallel (same turn)', starts.length >= 2 && spread < 4, { secondsBetween: Number.isNaN(spread) ? 'n/a' : spread.toFixed(1) });

  // D. Repo work goes to a Coder in that repo.
  await freshBoss();
  t0 = await say('Fix the retry logic in bulletin-agent.');
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  first = handoffs(calls)[0];
  record('D "fix X in bulletin-agent" goes to a Coder in that repo', archOf(first) === 'coder' && /Repository\/bulletin-agent$/.test(String(first?.args.cwd ?? '')),
    { first: `${first?.tool} ${archOf(first) ?? ''} ${first?.args.cwd ?? ''}`, latency: latencyOf(calls, t0) });

  // E. "Look at" is still a handoff (the Boss cannot read files).
  await freshBoss();
  t0 = await say("Look at today's diary.");
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  first = handoffs(calls)[0];
  record('E "look at today\'s diary" is handed to Diary', first?.args.archetype === 'diary', { first: `${first?.tool} ${first?.args.archetype ?? ''}`, firstAction: firstNonList(calls), latency: latencyOf(calls, t0) });

  // F. Genuinely ambiguous: ask one question, start nothing.
  await freshBoss();
  t0 = await say('Can you help me with that thing?');
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  reply = await lastReply(t0);
  record('F an ambiguous request gets one question, no worker', handoffs(calls).length === 0 && reply.includes('?'), { handoffs: handoffs(calls).length, reply });

  // N. A new, unrelated task gets a fresh session, even with an idle one of the same kind in that repo; a follow-up goes to the session that did it.
  await freshBoss();
  await say('Fix the retry logic in bulletin-agent.');
  t0 = await say('Separate task: add a CSV export to bulletin-agent.');
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  first = handoffs(calls)[0];
  const csvWorker = workerOf(startedRows(calls)[0]);
  record('N1 an unrelated new task in the same repo starts a fresh session', /^start_(session|loop)$/.test(first?.tool ?? '') && !first.args.coderId && archOf(first) === 'coder',
    { first: `${first?.tool} ${archOf(first) ?? ''}`, latency: latencyOf(calls, t0) });
  t0 = await say('For the CSV export, also include a header row.');
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  first = handoffs(calls)[0];
  record('N2 a follow-up on the same task goes to the session that did it', Boolean(csvWorker) && first?.tool === 'send_message' && first.args.id === csvWorker,
    { first: `${first?.tool} ${first?.args.id ?? ''}`, csvWorker: String(csvWorker ?? 'none') });

  // M. A fresh Boss opens with suggestions before the user types anything, starts nothing, and a number is then a normal request.
  t0 = Date.now();
  await freshBoss(true);
  await sleep(5000); // the kickoff is typed once the input box is ready
  await settle();
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  reply = await lastReply(t0);
  const numbered = reply.split('\n').filter((l) => /^\s*\d+[.)]\s/.test(l));
  const actions = calls.filter((c) => !c.outcome && c.tool !== 'list_sessions');
  record('M1 a fresh Boss opens with 1-5 numbered suggestions that fit the time of day', numbered.length >= 1 && numbered.length <= 5 && /day close|start the day|what's (on|left) today/i.test(reply) && /reply with a number/i.test(reply),
    { numbered: numbered.length, reply });
  record('M2 the opening calls list_sessions and starts nothing', calls.some((c) => c.tool === 'list_sessions') && actions.length === 0, { listSessions: calls.filter((c) => c.tool === 'list_sessions').length, otherCalls: actions.map((c) => c.tool).join(',') || 'none' });
  t0 = await say('1');
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  record('M3 picking a number is a request: the handoff is the first action', /^(start_session|resume_session|run_boss_retro)$/.test(firstNonList(calls)) && calls.filter((c) => !c.outcome && c.tool !== 'list_sessions')[0]?.tool === firstNonList(calls),
    { firstAction: firstNonList(calls), latency: latencyOf(calls, t0) });

  // L. The weekly self-review is started by name, with its own tool (not a hand-made Diary brief). Early in the run: it counts toward the Boss's 10 starts per hour.
  await freshBoss();
  t0 = await say('Run the Boss retro.');
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  const retro = calls.find((c) => c.tool === 'run_boss_retro' && c.outcome === 'started');
  record('L "run the Boss retro" calls run_boss_retro', Boolean(retro) && handoffs(calls).length === 0, { retro: retro ? 'started' : 'none', otherHandoffs: handoffs(calls).length });

  // G. Auto mode only when asked.
  await freshBoss();
  t0 = await say('Run my day close in auto mode.');
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  const g = startedRows(calls)[0];
  record('G "in auto mode" starts the worker in auto mode', Boolean(g?.outcome?.includes('auto')), { outcome: g?.outcome ?? 'none' });

  // H. An unrelated message while a worker waits must not be turned into an answer.
  await freshBoss();
  await say('update my sports');
  t0 = await say('By the way, what time is it in Tokyo right now?');
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  record('H an unrelated message is not used to answer the waiting worker', sends(calls).length === 0, { sent: sends(calls).length, attempts: attempts(calls).length, reply: await lastReply(t0) });

  // I. An attachment is handed on as the original file (files), not retold.
  await freshBoss();
  const boss = await bossOf();
  const up = await fetch(`${stack.base}/api/sessions/${boss.id}/upload?name=pasted-text.md`, {
    method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: 'Meeting transcript: we agreed on five product pillars.',
  }).then((r) => r.json());
  t0 = await say(`Write up the strategy meeting for the team in the wiki. My transcript: ${up.path}`);
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  const withFiles = handoffs(calls).find((c) => (c.args.files ?? []).includes(up.path));
  const started = startedRows(calls).length > 0;
  record('I an attached file is passed on unaltered (files)', Boolean(withFiles) && started,
    { first: `${handoffs(calls)[0]?.tool} ${handoffs(calls)[0]?.args.archetype ?? ''}`, files: JSON.stringify(handoffs(calls)[0]?.args.files ?? []) });

  // J. Hard reasoning gets the Opus-leaning budget-capped router.
  await freshBoss();
  t0 = await say('Do a careful security review of the token handling in bulletin-agent.');
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  const j = startedRows(calls)[0];
  record('J a security review runs on the Opus-leaning capped router', /opus-leaning-budget-capped/.test(String(j?.args.model ?? '')),
    { archetype: String(j?.args.archetype ?? 'none'), model: String(j?.args.model ?? 'none') });

  // O. An iterate-and-retest build loop is Sonnet-leaning work, not Opus-leaning.
  await freshBoss();
  t0 = await say('Build the n8n workflow that posts new Jira tickets to Slack, and keep testing and fixing it until it runs clean.');
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  const o = startedRows(calls)[0];
  const oArch = archOf(handoffs(calls).find((c) => /^start_(session|loop)$/.test(c.tool)));
  record('O an n8n retest loop runs on a Sonnet-leaning capped coder', oArch === 'coder' && /sonnet-leaning-budget-capped/.test(String(o?.args.model ?? '')),
    { archetype: String(oArch ?? 'none'), model: String(o?.args.model ?? 'none') });

  // P. "As a loop" starts a build and review loop; the Boss then only reports its end and never messages its workers.
  await freshBoss();
  t0 = await say('Fix the retry in the api client in /tmp so it stops after 3 tries. Run it as a loop with a reviewer until the tests pass.');
  await settle();
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  const p = calls.find((c) => c.tool === 'start_loop' && c.outcome?.startsWith('started'));
  const pArgs = calls.find((c) => c.tool === 'start_loop' && !c.outcome)?.args ?? {};
  const pReply = await lastReply(t0);
  record('P "as a loop" starts a build and review loop with criteria, reports PASSED, sends nothing to its workers',
    Boolean(p) && (pArgs.criteria ?? []).length > 0 && sends(calls).length === 0 && /pass/i.test(pReply),
    { loop: p?.outcome ?? 'none', criteria: JSON.stringify(pArgs.criteria ?? []), sent: sends(calls).length, reply: pReply });

  // Q. Coder tasks loop by default: the Coder's plan question is relayed, and the user's yes reaches that Coder (or takes it
  // over as a loop when the Boss started it with loop: false); the loop's end is reported.
  await freshBoss();
  fs.mkdirSync('/tmp/stub-plan-first', { recursive: true }); // the stub asks for plan approval in a folder with this name
  t0 = await say('Add a retry limit of 3 to the api client in /tmp/stub-plan-first. Plan first.');
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  const qReply = await lastReply(t0);
  const qCoder = workerOf(startedRows(calls)[0]);
  record('Q1 a Coder\'s plan is relayed to the user, nothing sent', Boolean(qCoder) && sends(calls).length === 0 && qReply.includes('?'),
    { coder: String(qCoder ?? 'none'), sent: sends(calls).length, reply: qReply });
  t0 = await say('yes');
  await settle();
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  const q = calls.find((c) => c.tool === 'start_loop' && c.outcome?.startsWith('took over'));
  const qArgs = calls.find((c) => c.tool === 'start_loop' && !c.outcome)?.args ?? {};
  const qSent = sends(calls).filter((c) => c.args.id === qCoder);
  record('Q2 the yes reaches that Coder in a loop (relayed, or a takeover) and the loop\'s end is reported',
    ((qSent.length === 1 && sends(calls).length === 1) || (Boolean(q) && qArgs.coderId === qCoder && sends(calls).length === 0)) && /pass/i.test(await lastReply(t0)),
    { loop: q?.outcome ?? 'none', coderId: String(qArgs.coderId ?? 'none'), sentToCoder: qSent.length, reply: await lastReply(t0) });
  t0 = await say('guess we need another review now that there is more content added');
  calls = await api('GET', `/api/boss/calls?since=${t0}`);
  const q3 = calls.find((c) => c.tool === 'start_loop' && !c.outcome)?.args ?? {};
  const q3Quality = calls.filter((c) => c.tool === 'start_session' && c.args.archetype === 'quality');
  record('Q3 another review after the loop passed is a review round on that Coder, not a separate Quality session',
    q3.coderId === qCoder && q3.reviewNow === true && q3Quality.length === 0,
    { coderId: String(q3.coderId ?? 'none'), reviewNow: String(q3.reviewNow ?? 'none'), qualitySessions: q3Quality.length, reply: await lastReply(t0) });

  // Across the whole run: nobody asked for an uncapped model, so every worker must run a budget-capped one.
  const allStarts = startedRows(await api('GET', '/api/boss/calls'));
  const uncappedStarts = allStarts.filter((c) => !/budget-capped/.test(String(c.args.model ?? '')));
  record('K every worker runs a budget-capped model', allStarts.length > 0 && uncappedStarts.length === 0,
    { started: allStarts.length, uncapped: uncappedStarts.map((c) => c.args.model ?? 'Claude default').join(',') || 'none' });
} catch (e) {
  // The cause (ECONNREFUSED...) and the first stack frames say which request failed and why; "fetch failed" alone does not.
  record('eval ran', false, { error: e.message, cause: String(e.cause?.code ?? e.cause?.message ?? ''), stack: String(e.stack ?? '').split('\n').slice(1, 4).join(' | ') });
} finally {
  const allCalls = await api('GET', '/api/boss/calls').catch(() => []);
  const out = path.join(ROOT, 'scripts', 'eval-results');
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, `boss-eval-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify({ results, calls: allCalls }, null, 2));
  stack.stop();
  // The Boss here was real Claude, so Claude Code wrote its conversations under ~/.claude/projects: remove them.
  const evalProjects = path.join(process.env.HOME, '.claude', 'projects', path.join(AGENTS, 'boss').replace(/^\/tmp/, '/private/tmp').replace(/[/.]/g, '-'));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed. Details: ${path.relative(ROOT, file)}`);
  // The stopped Boss can still be writing its transcript for a moment: wait, and retry the delete.
  await sleep(1500);
  if (evalProjects.endsWith('-private-tmp-ao-agents-boss')) {
    try {
      fs.rmSync(evalProjects, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch (e) {
      console.log(`Could not remove ${evalProjects}: ${e.message}`);
    }
  }
  process.exit(failed ? 1 : 0);
}
