// Deterministic checks of the worker lifecycle: digests (progress vs done, tokens, budget), duplicate sessions,
// stopping idle sessions, auto-archive, relaying a long user message, per-archetype tool allowlists. Stubs only, no tokens.
// Run: node scripts/lifecycle-test.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { mcpClient, sleep, startStack, ROOT } from './lib.mjs';

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const waitFor = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(300); } return undefined; };
const stubBoss = path.join(ROOT, 'scripts', 'stub-worker.mjs');

async function withStack(opts, run) {
  const stack = await startStack({ bossBin: stubBoss, ...opts });
  const sessions = () => stack.api('GET', '/api/sessions');
  const byId = async (id) => (await sessions()).find((s) => s.id === id);
  const transcriptFile = (cid) => path.join(stack.transcripts, 'stub', `${cid}.jsonl`);
  const raw = (cid) => (cid && fs.existsSync(transcriptFile(cid)) ? fs.readFileSync(transcriptFile(cid), 'utf8') : '');
  // The transcript is JSON lines: decode the message texts so quotes are not escaped.
  const read = (cid) => raw(cid).split('\n').filter(Boolean).map((l) => { try { const c = JSON.parse(l).message?.content; return typeof c === 'string' ? c : ''; } catch { return ''; } }).join('\n');
  const userSays = async (text) => { await stack.api('POST', '/api/boss/send', { text }); await sleep(2500); };
  try {
    const boss = await stack.api('POST', '/api/boss');
    await waitFor(async () => (await byId(boss.id))?.activity === 'Ready');
    await fetch(`${stack.base}/mcp`, { method: 'POST' });
    const mcp = await mcpClient(stack.base, stack.data, boss.id);
    await userSays('hello'); // the stub Boss only leaves "Starting up" after its first message; digests wait for that
    const bossText = async () => read((await byId(boss.id))?.claudeSessionId);
    await run({ stack, boss, mcp, sessions, byId, read, bossText, userSays, transcriptFile });
    await mcp.close();
  } catch (e) {
    check('lifecycle ran', false, e.stack?.split('\n').slice(0, 3).join(' | '));
  } finally {
    stack.stop();
  }
}

// ---- Stack A: digests, cost, budget, duplicates, stopping, relaying, allowlists (auto-archive off)
await withStack(
  { port: 5517, socket: 'ao-lifecycle', extraEnv: { AO_AUTO_ARCHIVE_MINUTES: '0', AO_WORKER_BUDGET_TOKENS: '300000', AO_STUB_COST_TOKENS: '1000000' } },
  async ({ stack, boss, mcp, sessions, byId, read, bossText, userSays }) => {
    const start = async (args) => JSON.parse((await mcp.call('start_session', { cwd: '/tmp', ...args })).text);

    // 2. progress vs done, empty text
    const prog = await start({ archetype: 'qa', name: 'prog', prompt: 'progress-only: do the first part.' });
    const done = await start({ archetype: 'qa', name: 'doner', prompt: 'Quick check.' });
    const empty = await start({ archetype: 'qa', name: 'empty', prompt: 'empty-reply please.' });
    const progSeen = await waitFor(async () => (await bossText()).includes(`worker "prog" (id ${prog.id}) progress, NOT finished`));
    check('a turn without DONE:/QUESTION: is labelled progress, not finished', Boolean(progSeen));
    check('...and never "finished"', !(await bossText()).includes(`worker "prog" (id ${prog.id}) finished`));
    const doneSeen = await waitFor(async () => /finished: DONE: finished the task\. \(tokens so far: 1\.0M in, 0 out; 1\.0M of 300k weighted budget, OVER the soft budget/.test(await bossText()));
    check('a DONE: digest says finished and shows the worker\'s tokens against the budget', Boolean(doneSeen), (await bossText()).match(/finished: DONE: finished the task\.[^|]{0,160}/)?.[0] ?? 'no digest');
    await sleep(6000);
    // A budget digest for this worker is expected (the stub reports 1.0M tokens); only a turn digest would be wrong.
    const emptyTurn = (await bossText()).match(new RegExp(`\\(id ${empty.id}\\) (finished|progress|ASKED)[^"]{0,120}`))?.[0];
    check('an empty reply produces no turn digest', !emptyTurn, emptyTurn);

    // 6. budget
    const text = await bossText();
    const budgetHits = text.split(`worker "doner" (id ${done.id}) has used`).length - 1;
    check('crossing the soft budget sends one budget digest per level', budgetHits === 1 && /has used 1\.0M weighted tokens so far, past the soft budget of 300k \(x3\)/.test(text), `hits=${budgetHits}`);
    check('a budget warning never stops the worker', (await byId(done.id))?.status !== 'ended');

    // 4. stop idle sessions the Boss did not start
    const mine = await stack.api('POST', '/api/sessions', { archetype: 'coder', cwd: '/tmp', name: 'user-coder' });
    await waitFor(async () => (await byId(mine.id))?.activity === 'Ready');
    const noQuote = await mcp.call('stop_session', { id: mine.id });
    check('stopping a session the Boss did not start is refused without the user\'s say-so', noQuote.err, noQuote.text.slice(0, 60));
    await userSays('hello there');
    const wrongQuote = await mcp.call('stop_session', { id: mine.id, userSaid: 'hello there' });
    check('...and with a quote that is not about stopping', wrongQuote.err);
    const bossStop = await mcp.call('stop_session', { id: boss.id, userSaid: 'hello there' });
    check('the Boss session cannot be stopped', bossStop.err);
    await userSays('please close the idle user-coder session');
    const stopped = await mcp.call('stop_session', { id: mine.id, userSaid: 'please close the idle user-coder session' });
    check('with the user\'s say-so an idle session moves to History', !stopped.err && (await byId(mine.id))?.status === 'ended', `${stopped.text.slice(0, 40)} | boss saw: ${(await bossText()).split('\n').slice(-3).join(' / ').slice(-160)}`);

    // 3. duplicates: resume reuses the entry
    await stack.api('POST', `/api/sessions/${done.id}/stop`);
    const doneEnded = await byId(done.id);
    const before = (await sessions()).length;
    const resumed = await stack.api('POST', '/api/sessions', { archetype: 'qa', cwd: '/tmp', resumeId: doneEnded.claudeSessionId });
    check('resuming a conversation reuses its entry instead of adding one', resumed.id === done.id && (await sessions()).length === before, `${resumed.id} vs ${done.id}`);

    // 3. duplicates: two entries on one conversation merge; a direct answer goes to the live one
    const x = await stack.api('POST', '/api/sessions', { archetype: 'coder', cwd: '/tmp', name: 'dup-old' });
    const y = await stack.api('POST', '/api/sessions', { archetype: 'coder', cwd: '/tmp', name: 'dup-live' });
    const xs = await waitFor(async () => { const s = await byId(x.id); return s?.claudeSessionId && s; });
    const ys = await waitFor(async () => { const s = await byId(y.id); return s?.claudeSessionId && s; });
    await waitFor(async () => (await byId(y.id))?.activity === 'Ready');
    await stack.api('POST', `/api/sessions/${x.id}/stop`);
    await stack.api('POST', `/hook?session=${y.id}`, { hook_event_name: 'Notification', notification_type: 'idle_prompt', session_id: xs.claudeSessionId });
    const sent = await stack.api('POST', `/api/sessions/${x.id}/send`, { text: 'direct answer ping' });
    const reached = await waitFor(async () => read(ys.claudeSessionId).includes('direct answer ping'));
    check('a direct answer for an old entry reaches the live entry of that conversation', sent.ok && Boolean(reached));
    await sleep(1500); // the live stub reports its own conversation id again after handling the message
    await stack.api('POST', `/hook?session=${y.id}`, { hook_event_name: 'Notification', notification_type: 'idle_prompt', session_id: xs.claudeSessionId });
    const merged = await waitFor(async () => !(await byId(x.id)), 12000);
    check('the superseded duplicate entry disappears from the list', Boolean(merged) && Boolean(await byId(y.id)));

    // 7. relaying a long user message
    const att = await start({ archetype: 'qa', name: 'att', prompt: 'Quick check.' });
    await waitFor(async () => { const s = await byId(att.id); return s?.status === 'idle' && s.turnEndedAt; });
    const longText = `LONGPASTE meeting notes: ${'lorem ipsum dolor sit amet. '.repeat(300)}END-OF-NOTES`;
    const bossNow = await byId(boss.id);
    fs.appendFileSync(path.join(stack.transcripts, 'stub', `${bossNow.claudeSessionId}.jsonl`), `${JSON.stringify({ type: 'user', uuid: 'long-paste', timestamp: new Date().toISOString(), message: { role: 'user', content: longText } })}\n`);
    const bad = await mcp.call('send_message', { id: att.id, text: 'notes', userSaid: 'LONGPASTE meeting notes: lorem', attachUserMessage: 'something the user never wrote' });
    check('attachUserMessage refuses text the user did not write', bad.err, bad.text.slice(0, 70));
    const attSession = await byId(att.id);
    const sentLong = await mcp.call('send_message', { id: att.id, text: 'Here are my notes.', userSaid: 'LONGPASTE meeting notes: lorem', attachUserMessage: 'LONGPASTE meeting notes: lorem' });
    const arrived = await waitFor(async () => /@(\S+user-message\.md)/.exec(read((await byId(att.id)).claudeSessionId))?.[1]);
    const relayedFile = typeof arrived === 'string' ? arrived : '';
    check('a long user message reaches the worker as the whole original text in a file', !sentLong.err && relayedFile.startsWith(path.join(stack.data, 'uploads')) && fs.readFileSync(relayedFile, 'utf8') === longText && longText.length > 4000, sentLong.text.slice(0, 70));
    void attSession;

    // 1. allowlists
    fs.mkdirSync(path.join(stack.data, 'archetype-mcp'));
    fs.writeFileSync(path.join(stack.data, 'archetype-mcp', 'coder.json'), JSON.stringify({ mcpServers: { 'coder-only': { type: 'http', url: 'http://127.0.0.1:9/mcp' } } }));
    const diary = await start({ archetype: 'diary', name: 'wiki', prompt: 'Quick check.', autoMode: false });
    const coder = await start({ archetype: 'coder', name: 'code', prompt: 'Quick check.' });
    const panes = () => { try { return execFileSync('tmux', ['-L', 'ao-lifecycle', 'list-panes', '-a', '-F', '#{session_name} #{pane_start_command}']).toString(); } catch { return ''; } };
    const allowed = (id) => { const line = panes().split('\n').find((l) => l.includes(id)) ?? ''; const at = line.indexOf('--allowedTools'); return at < 0 ? [] : [...line.slice(at - 1).matchAll(/'([^']*)'/g)].map((m) => m[1]).slice(1).filter((t, i, a) => !a.slice(0, i + 1).some((x) => x.startsWith('--'))); };
    const diaryTools = allowed(diary.id);
    const cmdOf = (id) => panes().split('\n').find((l) => l.includes(id)) ?? '';
    const coderMcp = path.join(stack.data, 'archetype-mcp', 'coder.json');
    check('a coder gets the coder-only MCP servers and does not deny them', cmdOf(coder.id).includes(`--mcp-config' '${coderMcp}'`) && !cmdOf(coder.id).includes('mcp__coder-only'), cmdOf(coder.id).slice(0, 60));
    check('a non-coder denies the coder-only MCP servers and does not load their config', /--disallowedTools' 'mcp__coder-only'/.test(cmdOf(diary.id)) && !cmdOf(diary.id).includes(coderMcp), cmdOf(diary.id).slice(0, 60));
    const coderTools = allowed(coder.id);
    check('a diary worker may edit wiki pages without a prompt, but not raw/', diaryTools.some((t) => /^Edit\(\/\/.*\/wiki\/\*\*\)$/.test(t)) && !diaryTools.some((t) => /raw/.test(t)), `${diaryTools.length} tools; ${diaryTools.filter((t) => /^(Edit|Write)/.test(t)).join(',')}`);
    check('a coder worker gets no edit rules', coderTools.length > 0 && !coderTools.some((t) => /^(Edit|Write)\(/.test(t)), `${coderTools.length} tools`);
    check('n8n and Garmin reads are allowed', coderTools.includes('mcp__n8n__get_workflow_details') && coderTools.includes('mcp__garmin__get_activities'), `${coderTools.slice(-3).join(',')}`);
    const outward = [...diaryTools, ...coderTools].filter((t) => /^mcp__[a-z0-9-]+__(create|update|delete|post|send|transition|add|edit|publish|execute|archive|unpublish|restore|rename|move|test|prepare)/i.test(t));
    check('no outward or irreversible MCP tool is ever allowed', outward.length === 0, outward.join(','));
    const autoCoder = await mcp.call('start_session', { archetype: 'coder', cwd: '/tmp', prompt: 'x', autoMode: true });
    check('auto mode stays opt-in for a coder (refused without the user\'s words)', autoCoder.err);

    // 8. resume keeps the entry, its name and its parent, and comes back asks-first
    await mcp.call('stop_session', { id: diary.id }); // stay under the Boss's limit of live workers
    await mcp.call('stop_session', { id: coder.id });
    const modeOf = (id) => /--permission-mode'?\s+'?(auto|manual)/.exec(panes().split('\n').find((l) => l.includes(id)) ?? '')?.[1];
    await userSays('run the resume check in auto mode');
    const auto = await start({ archetype: 'coder', name: 'resume-me', prompt: 'Quick check.', autoMode: true, autoModeQuote: 'run the resume check in auto mode' });
    const autoLive = await waitFor(async () => { const s = await byId(auto.id); return s?.claudeSessionId && s.status === 'idle' && s; });
    check('a worker started with the user\'s auto-mode words runs in auto mode', modeOf(auto.id) === 'auto', modeOf(auto.id) ?? 'no pane');
    await mcp.call('stop_session', { id: auto.id });
    const back = JSON.parse((await mcp.call('resume_session', { claudeSessionId: autoLive.claudeSessionId, cwd: '/tmp' })).text);
    const revived = await waitFor(async () => { const s = await byId(back.id); return s?.status === 'idle' && modeOf(back.id) && s; });
    check('resuming reuses the entry and keeps its name and parent', back.id === auto.id && revived?.name === 'resume-me' && revived?.spawnedBy === boss.id, `${back.id} ${revived?.name}`);
    check('a resumed worker comes back asks-first (auto mode is not carried over)', modeOf(back.id) === 'manual', modeOf(back.id) ?? 'no pane');
    const wiki = await start({ archetype: 'diary', name: 'resume-wiki', prompt: 'Quick check.' });
    const wikiLive = await waitFor(async () => { const s = await byId(wiki.id); return s?.claudeSessionId && s.status === 'idle' && s; });
    check('a diary worker starts in auto mode without the user\'s words', modeOf(wiki.id) === 'auto', modeOf(wiki.id) ?? 'no pane');
    await mcp.call('stop_session', { id: wiki.id });
    const wikiBack = JSON.parse((await mcp.call('resume_session', { claudeSessionId: wikiLive.claudeSessionId, cwd: '/tmp' })).text);
    await waitFor(async () => { const s = await byId(wikiBack.id); return s?.status === 'idle' && modeOf(wikiBack.id) && s; });
    check('a resumed diary worker comes back in auto mode', modeOf(wikiBack.id) === 'auto', modeOf(wikiBack.id) ?? 'no pane');

    // 9. answers outside the Boss chat are in the audit log
    await stack.api('POST', `/api/sessions/${back.id}/keys`, { keys: ['Escape'] });
    await stack.api('POST', `/api/sessions/${back.id}/send`, { text: 'inbox answer ping' });
    const ws = new WebSocket(`${stack.base.replace('http', 'ws')}/ws/term/${back.id}?cols=80&rows=24`);
    // The server reads input only once the terminal is attached: its first output says so.
    await new Promise((r) => ws.addEventListener('message', r, { once: true }));
    ws.send(JSON.stringify({ t: 'i', d: 'a' }));
    ws.send(JSON.stringify({ t: 'i', d: 'b' }));
    await sleep(500);
    ws.close();
    const ui = (await stack.api('GET', '/api/boss/calls')).filter((c) => c.args.id === back.id);
    check('a card key answer is logged', ui.some((c) => c.tool === 'ui_keys' && c.args.keys?.[0] === 'Escape'));
    check('a direct answer is logged with its exact words', ui.some((c) => c.tool === 'ui_send' && c.args.text === 'inbox answer ping'));
    check('terminal typing is logged once per burst', ui.filter((c) => c.tool === 'ui_terminal').length === 1, `${ui.filter((c) => c.tool === 'ui_terminal').length} rows`);

    // 10. an ended session that is still running is logged when it counts as live again: by reconcile, or by a later hook
    await waitFor(async () => (await byId(back.id))?.status === 'idle');
    await sleep(2000); // the turn the direct answer started has finished its hooks
    const reattached = async () => (await stack.api('GET', '/api/boss/calls')).filter((c) => c.tool === 'reattach' && c.args.id === back.id);
    await stack.api('POST', `/hook?session=${back.id}`, { hook_event_name: 'SessionEnd' });
    const byReconcile = await waitFor(async () => (await reattached()).find((c) => !c.args.event), 12000);
    check('an ended session whose tmux is alive is logged when reconcile makes it idle', Boolean(byReconcile) && (await byId(back.id))?.status === 'idle', byReconcile?.outcome ?? 'no row');
    await stack.api('POST', `/hook?session=${back.id}`, { hook_event_name: 'SessionEnd' });
    await stack.api('POST', `/hook?session=${back.id}`, { hook_event_name: 'Stop' });
    const byHook = await waitFor(async () => (await reattached()).find((c) => c.args.event === 'Stop'), 5000);
    check('...and when a later hook makes it live again', Boolean(byHook), byHook?.outcome ?? 'no row');
  },
);

// ---- Stack B: auto-archive after 6 idle seconds, only for workers the Boss started
await withStack(
  { port: 5617, socket: 'ao-lifecycle2', extraEnv: { AO_AUTO_ARCHIVE_MINUTES: '0.1', AO_WORKER_BUDGET_TOKENS: '0' } },
  async ({ stack, mcp, byId }) => {
    const old = JSON.parse((await mcp.call('start_session', { archetype: 'qa', cwd: '/tmp', name: 'old', prompt: 'Quick check.' })).text);
    const mine = await stack.api('POST', '/api/sessions', { archetype: 'coder', cwd: '/tmp', name: 'mine' });
    const archived = await waitFor(async () => (await byId(old.id))?.status === 'ended', 40000);
    check('an idle worker the Boss started moves to History after the configured minutes', Boolean(archived));
    check('a session the user started is left alone', (await byId(mine.id))?.status === 'idle');
    const calls = await stack.api('GET', '/api/boss/calls');
    check('the auto-archive is in the audit trail', calls.some((c) => c.tool === 'auto_archive'));
  },
);

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
