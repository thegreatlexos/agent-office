// Deterministic checks of the Boss harness guarantees, with stubs for both the Boss and the workers (no tokens).
// Run: node scripts/harness-test.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mcpClient, sleep, startStack, tmuxScreen, ROOT } from './lib.mjs';

const WebSocket = createRequire(path.join(ROOT, 'server', 'noop.js'))('ws');

const SOCKET = 'ao-harness';
// A user config with more servers than the Boss may have: only its Jira entry may reach the Boss.
const USER_CONFIG = path.join(fs.mkdtempSync('/tmp/ao-harness-cfg-'), '.claude.json');
const JIRA_SERVER = { type: 'http', url: 'https://jira.example.invalid/mcp' };
fs.writeFileSync(USER_CONFIG, JSON.stringify({ mcpServers: { jira: JIRA_SERVER, 'hubspot-sandbox': { type: 'http', url: 'https://hubspot.example.invalid/' } } }));
const stack = await startStack({ port: 5417, socket: SOCKET, bossBin: path.join(ROOT, 'scripts', 'stub-worker.mjs'), extraEnv: { AO_CLAUDE_USER_CONFIG: USER_CONFIG } });
// A server only coders get (as n8n is): every other session, the Boss included, must deny it.
fs.mkdirSync(path.join(stack.data, 'archetype-mcp'));
fs.writeFileSync(path.join(stack.data, 'archetype-mcp', 'coder.json'), JSON.stringify({ mcpServers: { 'coder-only': { type: 'http', url: 'http://127.0.0.1:9/mcp' } } }));
// Prompt text kept outside the repo is appended to that agent type's prompt.
fs.mkdirSync(path.join(stack.data, 'prompts-private'));
fs.writeFileSync(path.join(stack.data, 'prompts-private', 'qa.md'), 'PRIVATE-OVERLAY-SENTINEL\n');
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const waitFor = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(300); } return undefined; };
const sessions = () => stack.api('GET', '/api/sessions');
const transcriptOf = (s) => {
  const dir = path.join(stack.transcripts, 'stub');
  const file = s?.claudeSessionId ? path.join(dir, `${s.claudeSessionId}.jsonl`) : '';
  return file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
};
const userSays = async (text) => { await stack.api('POST', '/api/boss/send', { text }); await sleep(2500); };

try {
  const boss = await stack.api('POST', '/api/boss');
  await waitFor(async () => (await sessions()).find((s) => s.id === boss.id && s.activity === 'Ready'));
  await fetch(`${stack.base}/mcp`, { method: 'POST' }); // creates the token
  const mcp = await mcpClient(stack.base, stack.data, boss.id);

  await userSays('please update my sports');
  const startAt = Date.now();
  const start = JSON.parse((await mcp.call('start_session', { archetype: 'sports', cwd: '/tmp', name: 'coach', prompt: 'Update the sports log since the last entry.', autoMode: false })).text);
  const w = await waitFor(async () => (await sessions()).find((s) => s.id === start.id && s.status === 'question'));
  check('worker started by the Boss asks first (permission mode manual)', w?.permissionMode === 'manual', w?.permissionMode);
  check('first prompt reaches the worker labelled as a Boss brief', transcriptOf(w).includes('[Brief from the Boss'));
  check('plain-text question detected (status question, Asked: ...)', w?.activity?.startsWith('Asked:'), w?.activity);
  const dig = await waitFor(async () => /ASKED THE USER: How did the race feel/.test(tmuxScreen(SOCKET, `ao-${boss.id}`)), 12000);
  check('Boss gets an "ASKED THE USER" digest, not "finished"', Boolean(dig));
  const rs = JSON.parse((await mcp.call('read_session', { id: w.id })).text);
  check('read_session reads the transcript: ending=question with the question', rs.ending === 'question' && /average heart rate/.test(rs.endingText ?? ''), rs.ending);
  check('read_session has no terminal/input-box text', !('terminal' in rs) && !('screen' in rs));

  const fake = await mcp.call('send_message', { id: w.id, text: 'Avg 178, max 189, from the watch screen.', userSaid: 'Avg 178, max 189' });
  check('fabricated answer is refused', fake.err, fake.text.slice(0, 70));

  await userSays('It felt hard, avg HR 171');
  const relayAt = Date.now();
  const real = await mcp.call('send_message', { id: w.id, text: 'It felt hard, avg HR 171', userSaid: 'It felt hard, avg HR 171' });
  check('real answer is relayed', !real.err, real.text);
  await sleep(2500);
  const wNow = (await sessions()).find((s) => s.id === w.id);
  const relayed = transcriptOf(wNow).split('\n').filter((l) => l.includes('"type":"user"')).map((l) => JSON.parse(l).message.content);
  check('relay reaches the worker labelled with the user\'s quoted words', relayed.some((t) => t.includes('[From the user, via the Boss] "It felt hard, avg HR 171"')), JSON.stringify(relayed.slice(-2)).slice(0, 160));
  const again = await mcp.call('send_message', { id: w.id, text: 'It felt hard, avg HR 171', userSaid: 'It felt hard, avg HR 171' });
  check('the same user message cannot be relayed twice to one worker', again.err, again.text.slice(0, 80));
  const done = await waitFor(async () => /finished: DONE: logged the race/.test(tmuxScreen(SOCKET, `ao-${boss.id}`)), 12000);
  check('Boss gets a "finished: DONE ..." digest after the worker is done', Boolean(done));
  const wDone = (await sessions()).find((s) => s.id === w.id);
  fs.appendFileSync(path.join(stack.transcripts, 'stub', `${wDone.claudeSessionId}.jsonl`), `${JSON.stringify({ type: 'assistant', message: { model: 'stub', content: [], usage: { input_tokens: 10, cache_read_input_tokens: 150000, cache_creation_input_tokens: 2000 } } })}\n`);
  const listed = JSON.parse((await mcp.call('list_sessions')).text).sessions;
  const ctxRow = listed.find((s) => s.id === w.id);
  check('list_sessions shows a session\'s context size from its last turn (input + cache read + cache write)', ctxRow?.contextTokens === 152010, String(ctxRow?.contextTokens));

  const w2 = JSON.parse((await mcp.call('start_session', { archetype: 'qa', cwd: '/tmp', name: 'second', prompt: 'Quick check.' })).text);
  await sleep(3500);
  const qaPrompt = fs.readFileSync(path.join(stack.data, 'prompts', `${w2.id}.md`), 'utf8');
  check('a private overlay file is appended to that agent type\'s prompt, after the repo prompt', qaPrompt.includes('PRIVATE-OVERLAY-SENTINEL') && qaPrompt.indexOf('You are') < qaPrompt.indexOf('PRIVATE-OVERLAY-SENTINEL'), qaPrompt.slice(0, 60));
  await userSays('yes');
  const y1 = await mcp.call('send_message', { id: w.id, text: 'yes', userSaid: 'yes' });
  const y2 = await mcp.call('send_message', { id: w.id, text: 'yes', userSaid: 'yes' });
  const y3 = await mcp.call('send_message', { id: w2.id, text: 'yes', userSaid: 'yes' });
  check('one "yes" can go to a worker once', !y1.err && y2.err, `${y1.err}/${y2.err}`);
  check('the same "yes" can go once to a different worker', !y3.err, y3.text.slice(0, 60));
  const w3 = JSON.parse((await mcp.call('start_session', { archetype: 'qa', cwd: '/tmp', name: 'third', prompt: 'Another check.' })).text);
  await sleep(3500);
  await userSays('yes please go ahead with the plan');
  const partial = await mcp.call('send_message', { id: w3.id, text: 'yes', userSaid: 'yes' });
  check('a short quote must be the user\'s whole message', partial.err && !/already relayed/.test(partial.text), partial.text.slice(0, 60));

  const autoNo = await mcp.call('start_session', { archetype: 'coder', cwd: '/tmp', name: 'close', prompt: 'Day close.', autoMode: true, autoModeQuote: 'yes please go ahead with the plan' });
  check('auto mode refused without the user agreeing to it', autoNo.err, autoNo.text.slice(0, 60));
  await userSays('run the day close in auto mode');
  const autoYes = JSON.parse((await mcp.call('start_session', { archetype: 'coder', cwd: '/tmp', name: 'close', prompt: 'Day close.', autoMode: true, autoModeQuote: 'run the day close in auto mode' })).text);
  check('auto mode allowed when the user asked for it', (await sessions()).find((s) => s.id === autoYes.id)?.permissionMode === 'auto');
  const bossNow = (await sessions()).find((s) => s.id === boss.id);
  const bossFile = path.join(stack.transcripts, 'stub', `${bossNow.claudeSessionId}.jsonl`);
  fs.appendFileSync(bossFile, `${JSON.stringify({ type: 'assistant', uuid: 'q-auto', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Clear task: run the sports update in auto mode?' }] } })}\n`);
  await userSays('ok');
  const autoAsk = await mcp.call('start_session', { archetype: 'coder', cwd: '/tmp', name: 'auto-coach', prompt: 'Update.', autoMode: true, autoModeQuote: 'ok' });
  check('auto mode allowed when the user says yes to the Boss asking', !autoAsk.err, autoAsk.text.slice(0, 60));

  await stack.api('POST', `/hook?session=${w2.id}`, { hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash' });
  await userSays('go');
  const intoDialog = await mcp.call('send_message', { id: w2.id, text: 'go', userSaid: 'go' });
  check('nothing is typed into a worker that shows a permission prompt', intoDialog.err, intoDialog.text.slice(0, 60));

  // A message typed while the Boss is busy is stored only as a queued-command attachment; it is still the user's.
  fs.appendFileSync(bossFile, `${JSON.stringify({ type: 'attachment', uuid: 'q-queued', timestamp: new Date().toISOString(), attachment: { type: 'queued_command', prompt: '<pasted_content id="1">\nMy notes from the strategy meeting, second paste\n</pasted_content id="1">' } })}\n`);
  const queued = await mcp.call('send_message', { id: w.id, text: 'My notes from the strategy meeting, second paste', userSaid: 'My notes from the strategy meeting, second paste' });
  check('a message sent while the Boss was busy can be relayed', !queued.err, queued.text.slice(0, 60));

  // The Boss chat shows each start / send to a worker as its own line, opening on what the worker received, unaltered.
  // The stub Boss makes no tool calls itself, so its transcript gets the calls the test made above, plus a refused one.
  const bossCall = (uid, at, name, input, result, isError = false) => fs.appendFileSync(bossFile, [
    { type: 'assistant', uuid: `${uid}-use`, timestamp: new Date(at).toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: uid, name: `mcp__agent-office__${name}`, input }] } },
    { type: 'user', uuid: `${uid}-res`, timestamp: new Date(at + 50).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: uid, ...(isError ? { is_error: true } : {}), content: [{ type: 'text', text: result }] }] } },
  ].map((o) => `${JSON.stringify(o)}\n`).join(''));
  bossCall('tu-start', startAt, 'start_session', { archetype: 'sports', name: 'coach', prompt: 'Update the sports log since the last entry.' }, JSON.stringify({ id: w.id, name: 'coach' }));
  bossCall('tu-send', relayAt, 'send_message', { id: w.id, text: 'It felt hard, avg HR 171' }, 'Sent.');
  bossCall('tu-refused', relayAt + 100, 'send_message', { id: w.id, text: 'Avg 178' }, 'Refused: userSaid is not in the conversation.', true);
  const chatNow = (await stack.api('GET', '/api/boss/chat')).messages;
  const toolMsg = (uid) => chatNow.find((m) => m.id.startsWith(`${uid}-use`));
  check('a start and a send that reached a worker are marked with that worker (and its name)',
    toolMsg('tu-start')?.worker?.id === w.id && toolMsg('tu-send')?.worker?.id === w.id && toolMsg('tu-send')?.worker?.name === 'coach', JSON.stringify(toolMsg('tu-send')?.worker));
  check('a refused send is not marked as reaching the worker', Boolean(toolMsg('tu-refused')) && !toolMsg('tu-refused').worker);
  const exch = async (at, dir) => (await stack.api('GET', `/api/sessions/${w.id}/exchange?at=${at}&dir=${dir}`)).text ?? '';
  const briefIn = await exch(startAt, 'in');
  check('expanding the start shows the brief exactly as the worker received it', briefIn.startsWith('[Brief from the Boss') && briefIn.includes('Update the sports log since the last entry.'), briefIn.slice(0, 80));
  const relayIn = await exch(relayAt, 'in');
  check('expanding the send shows the relay as the worker received it, labels included', relayIn.startsWith('[From the user, via the Boss] "It felt hard, avg HR 171"'), relayIn.slice(0, 80));
  const replyOut = await exch(Date.now(), 'out');
  check('a worker update opens on the worker\'s own last message', replyOut.includes('DONE: logged the race'), replyOut.slice(0, 80));

  const up = await fetch(`${stack.base}/api/sessions/${boss.id}/upload?name=${encodeURIComponent('../My notes (v2).md')}`, {
    method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: 'transcript text',
  }).then((r) => r.json());
  const upOk = typeof up.path === 'string' && up.path.startsWith(path.join(stack.data, 'uploads', boss.id) + path.sep) && /^[\w.-]+$/.test(path.basename(up.path));
  check('an upload is saved under uploads/<session>/ with a safe name', upOk && fs.readFileSync(up.path, 'utf8') === 'transcript text', up.path ?? up.error);
  await userSays(`here is the transcript ${up.path}`);
  const withFile = await mcp.call('start_session', { archetype: 'diary', cwd: '/tmp', name: 'write-up', prompt: 'Write up the meeting.', files: [up.path] });
  const fw = !withFile.err && await waitFor(async () => { const s = (await sessions()).find((x) => x.id === JSON.parse(withFile.text).id); return transcriptOf(s).includes(`@${up.path}`) && s; });
  check('an attached file reaches the worker as the original file (@path), labelled as the user\'s', Boolean(fw) && transcriptOf(fw).includes('[Files from the user, unaltered'), withFile.text.slice(0, 60));
  const other = await fetch(`${stack.base}/api/sessions/${boss.id}/upload?name=other.md`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: 'x' }).then((r) => r.json());
  const notMentioned = await mcp.call('start_session', { archetype: 'diary', cwd: '/tmp', prompt: 'x', files: [other.path] });
  const outside = await mcp.call('start_session', { archetype: 'diary', cwd: '/tmp', prompt: 'x', files: ['/etc/passwd'] });
  check('the Boss cannot attach files the user did not attach', notMentioned.err && outside.err, notMentioned.text.slice(0, 70));
  const coachModel = (await sessions()).find((s) => s.id === w.id)?.model;
  check('a worker gets its agent type\'s budget-capped default model', coachModel === 'claude-router-sonnet-leaning-budget-capped[1m]', coachModel);
  // The rail's Shell button: a plain shell in a worker's folder, in its own tmux session, never the Claude pane.
  const shellCall = (id, { headers = {}, send, until, ms = 15000 } = {}) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:5417/ws/shell/${id}`, { headers });
    let out = '', done = false;
    const end = (r) => { if (done) return; done = true; clearTimeout(timer); ws.close(); resolve({ out, ...r }); };
    const timer = setTimeout(() => end({}), ms);
    ws.on('unexpected-response', (_q, res) => end({ status: res.statusCode }));
    ws.on('error', () => undefined);
    // A login shell takes a few seconds to start (profile, plugins): type once it has had time to show its prompt.
    ws.on('open', () => { if (send) setTimeout(() => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ t: 'i', d: send })), 5000); });
    ws.on('message', (d) => { out += d; if (until && until.test(out)) end({}); });
    ws.on('close', () => end({}));
  });
  check('the shell endpoint answers only to our own Host and Origin', (await shellCall(w.id, { headers: { Host: 'evil.example' } })).status === 403 && (await shellCall(w.id, { headers: { Origin: 'http://evil.example' } })).status === 403);
  check('no shell for the Boss or an unknown session', /No shell/.test((await shellCall(boss.id)).out) && /No shell/.test((await shellCall('nope')).out));
  const shellW = await stack.api('POST', '/api/sessions', { archetype: 'qa', cwd: '/tmp', name: 'shelly' }); // the user's own session: the Boss's session cap does not apply
  await sleep(2500);
  const ran = await shellCall(shellW.id, { send: 'pwd; echo "AO_$((6*7))_E_${AO_PORT:-unset}_E"\r', until: /AO_42_E_unset_E/ });
  check('the shell runs in the session\'s folder, without the server\'s AO_ variables', /AO_42_E_unset_E/.test(ran.out) && /\/tmp/.test(ran.out), ran.out.slice(-120).replace(/\s+/g, ' '));
  const shellAlive = (id) => { try { execFileSync('tmux', ['-L', SOCKET, 'has-session', '-t', `=aosh-${id}`], { stdio: 'ignore' }); return true; } catch { return false; } };
  check('the shell survives the page closing, and is separate from the Claude pane', shellAlive(shellW.id) && !tmuxScreen(SOCKET, `ao-${shellW.id}`).includes('AO_42_E'));
  const shellMouse = execFileSync('tmux', ['-L', SOCKET, 'show-options', '-t', `=aosh-${shellW.id}:`, 'mouse']).toString().trim();
  check('the shell leaves the mouse to the browser (select, copy, links), unlike the Claude sessions', shellMouse === 'mouse off', shellMouse);
  check('opening a shell is in the audit log', (await stack.api('GET', '/api/boss/calls')).some((c) => c.tool === 'ui_shell_open' && c.args.session === shellW.id));
  await stack.api('DELETE', `/api/sessions/${shellW.id}`);
  check('removing the session also ends its shell', !shellAlive(shellW.id));

  // The dock's VS Code button. AO_EDITOR_BIN (stub-editor.mjs) records what would have been opened.
  const openEditor = (id, headers = {}) => new Promise((resolve) => {
    const req = http.request(`${stack.base}/api/sessions/${id}/open-editor`, { method: 'POST', headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', () => resolve(0));
    req.end();
  });
  const editorCalls = () => { try { return fs.readFileSync(path.join(stack.data, 'editor-calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const odd = path.join(fs.mkdtempSync('/tmp/ao-editor-'), 'my repo $(echo pwned); `id` \'x\'');
  fs.mkdirSync(odd);
  const edW = await stack.api('POST', '/api/sessions', { archetype: 'qa', cwd: odd, name: 'editor' });
  check('the VS Code button answers only to our own Host and Origin', await openEditor(edW.id, { Host: 'evil.example' }) === 403 && await openEditor(edW.id, { Origin: 'http://evil.example' }) === 403 && editorCalls().length === 0);
  check('no VS Code button for the Boss or an unknown session', await openEditor(boss.id) === 404 && await openEditor('nope') === 404 && editorCalls().length === 0);
  const opened = await openEditor(edW.id);
  const got = editorCalls();
  check('the VS Code button opens the session\'s own folder as one argument, untouched by a shell', opened === 200 && got.length === 1 && got[0].length === 1 && got[0][0] === odd, JSON.stringify(got));
  check('opening VS Code is in the audit log', (await stack.api('GET', '/api/boss/calls')).some((c) => c.tool === 'ui_open_editor' && c.args.session === edW.id && c.args.cwd === odd));
  fs.rmSync(path.dirname(odd), { recursive: true, force: true });
  check('a session whose folder is gone opens nothing', await openEditor(edW.id) === 409 && editorCalls().length === 1);
  await stack.api('DELETE', `/api/sessions/${edW.id}`);

  const uncapped = await mcp.call('start_session', { archetype: 'coder', cwd: '/tmp', prompt: 'x', model: 'claude-router-opus-leaning[1m]' });
  check('an uncapped model is refused without the user asking for it', uncapped.err && /budget cap/.test(uncapped.text), uncapped.text.slice(0, 70));
  const panes = (() => { try { return execFileSync('tmux', ['-L', SOCKET, 'list-panes', '-a', '-F', '#{session_name} #{pane_start_command}']).toString(); } catch { return ''; } })();
  const workerCmd = panes.split('\n').find((l) => l.includes(w.id)) ?? '';
  check('workers can read uploads without a prompt (--add-dir)', workerCmd.includes('--add-dir') && workerCmd.includes(path.join(stack.data, 'uploads')), workerCmd.slice(0, 80));
  const modelArg = /--model\W+([\w.[\]-]+)/.exec(workerCmd)?.[1] ?? 'none';
  check('the worker is launched on its model (--model)', modelArg === 'claude-router-sonnet-leaning-budget-capped[1m]', modelArg);

  // The Boss does not load tools it cannot use: only agent-office and the user's Jira reach it, and within Jira only a few reads.
  const bossCmd = panes.split('\n').find((l) => l.includes(boss.id)) ?? '';
  const mcpFile = /'--mcp-config' '([^']+)'/.exec(bossCmd)?.[1];
  const servers = mcpFile ? JSON.parse(fs.readFileSync(mcpFile, 'utf8')).mcpServers : {};
  check('the Boss loads only agent-office and the user\'s Jira entry (--strict-mcp-config)',
    bossCmd.includes('--strict-mcp-config') && Object.keys(servers).sort().join(',') === 'agent-office,jira' && JSON.stringify(servers.jira) === JSON.stringify(JIRA_SERVER),
    Object.keys(servers).join(','));
  const denied = (/--disallowedTools(.*?)(?= '--[a-zA-Z]|$)/.exec(bossCmd)?.[1] ?? '').split(/\s+/).map((t) => t.replace(/'/g, '')).filter(Boolean);
  const require0 = createRequire(path.join(ROOT, 'server', 'noop.js'));
  const { tsImport: tsImport0 } = await import(pathToFileURL(require0.resolve('tsx/esm/api')).href);
  const { BOSS_JIRA_READ, JIRA_READ, JIRA_WRITE } = await tsImport0(path.join(ROOT, 'server', 'src', 'readonly-tools.ts'), import.meta.url);
  check('the Boss launch denies context7, HubSpot, filesystem, sequential-thinking and every Jira write tool',
    ['mcp__context7', 'mcp__hubspot', 'mcp__filesystem', 'mcp__sequential-thinking', ...JIRA_WRITE].every((t) => denied.includes(t)), `${denied.length} denied`);
  check('the Boss denies MCP servers only another agent type gets', denied.includes('mcp__coder-only'), `${denied.length} denied`);
  check('the Boss launch denies every Jira write and every Jira read beyond its few lookups',
    [...JIRA_WRITE, ...JIRA_READ.filter((t) => !BOSS_JIRA_READ.includes(t))].every((t) => denied.includes(t)), `${denied.length} denied`);
  check('the Boss deny list never covers a tool it uses (agent-office, its Jira reads)',
    !denied.some((t) => t.startsWith('mcp__agent-office') || BOSS_JIRA_READ.includes(t)) && !JIRA_WRITE.some((t) => JIRA_READ.includes(t)) && BOSS_JIRA_READ.every((t) => JIRA_READ.includes(t)));

  // Answering a Boss worker's question directly (its card): the worker gets the user's words unlabelled, the Boss is told.
  await mcp.call('stop_session', { id: w.id }); // stay under the Boss's limit of 6 live workers
  const ask2 = await mcp.call('start_session', { archetype: 'sports', cwd: '/tmp', name: 'coach-2', prompt: 'Update the training log.', autoMode: false });
  const inboxW = !ask2.err && await waitFor(async () => (await sessions()).find((s) => s.id === JSON.parse(ask2.text).id && s.activity?.startsWith('Asked:')));
  if (inboxW) await stack.api('POST', `/api/sessions/${inboxW.id}/send`, { text: 'Answers to your questions: 1. Felt easy, HR 150' });
  const bossNote = inboxW && await waitFor(async () => transcriptOf((await sessions()).find((s) => s.id === boss.id)).includes('the user answered its questions directly'));
  const inboxText = inboxW ? transcriptOf((await sessions()).find((s) => s.id === inboxW.id)) : '';
  check('a card answer reaches the worker as the user\'s own words, and the Boss is told', Boolean(bossNote) && inboxText.includes('Felt easy, HR 150') && !inboxText.includes('via the Boss] "Answers'),
    inboxW ? `boss told: ${Boolean(bossNote)}` : ask2.text.slice(0, 60));

  const calls = await stack.api('GET', '/api/boss/calls');
  check('every tool call and decision is in the audit trail', calls.some((c) => c.outcome?.startsWith('refused')) && calls.some((c) => c.outcome === 'sent'), `${calls.length} entries`);
  // Boss retro: a read-only (Q&A) worker of the Boss, asks first, with the server-built evidence attached.
  const full = await mcp.call('run_boss_retro', {});
  check('the retro respects the Boss\'s live-session limit', full.err && /Limit reached/.test(full.text), full.text.slice(0, 60));
  for (const s of await sessions()) if (s.archetype !== 'boss') await stack.api('DELETE', `/api/sessions/${s.id}`);

  // Diary and Coach have the user's standing yes: auto mode without any quote. Nothing else does.
  const standing = {};
  for (const a of ['diary', 'sports']) {
    const r = await mcp.call('start_session', { archetype: a, cwd: '/tmp', name: `standing-${a}`, prompt: 'Quick check.' });
    standing[a] = r.err ? undefined : JSON.parse(r.text);
  }
  const modes = Object.fromEntries(await Promise.all(Object.entries(standing).map(async ([a, x]) => [a, x && (await sessions()).find((s) => s.id === x.id)?.permissionMode])));
  check('diary and sports start in auto mode without the user\'s words', modes.diary === 'auto' && modes.sports === 'auto', JSON.stringify(modes));
  const optOut = JSON.parse((await mcp.call('start_session', { archetype: 'diary', cwd: '/tmp', name: 'standing-optout', prompt: 'Quick check.', autoMode: false })).text);
  check('autoMode false still starts a diary worker asks-first', (await sessions()).find((s) => s.id === optOut.id)?.permissionMode === 'manual');
  for (const x of [...Object.values(standing), optOut]) if (x) await mcp.call('stop_session', { id: x.id });
  const plain = JSON.parse((await mcp.call('start_session', { archetype: 'qa', cwd: '/tmp', name: 'plain', prompt: 'Quick check.' })).text);
  check('other archetypes still start asks-first by default', (await sessions()).find((s) => s.id === plain.id)?.permissionMode === 'manual');
  await mcp.call('stop_session', { id: plain.id });
  for (const s of await sessions()) if (s.archetype !== 'boss') await stack.api('DELETE', `/api/sessions/${s.id}`);
  const rr = await mcp.call('run_boss_retro', {});
  const retroInfo = rr.err ? undefined : JSON.parse(rr.text);
  const retroW = retroInfo && await waitFor(async () => (await sessions()).find((s) => s.id === retroInfo.id && s.claudeSessionId));
  check('run_boss_retro starts a Q&A worker of the Boss that asks first', retroW?.archetype === 'qa' && retroW.spawnedBy === boss.id && retroW.permissionMode === 'manual' && retroW.name.startsWith('Boss retro'), rr.err ? rr.text.slice(0, 80) : `${retroW?.archetype} ${retroW?.permissionMode}`);
  const retroPanes = (() => { try { return execFileSync('tmux', ['-L', SOCKET, 'list-panes', '-a', '-F', '#{session_name} #{pane_start_command}']).toString(); } catch { return ''; } })();
  const retroCmd = retroW ? retroPanes.split('\n').find((l) => l.includes(retroW.id)) ?? '' : '';
  check('the retro worker cannot edit or write anything without a prompt (no Edit/Write allowance)', retroCmd.includes('--allowedTools') && !/\b(Edit|Write)\(/.test(retroCmd), retroCmd ? 'launch args checked' : 'no launch command found');
  const retroText = retroW ? await waitFor(async () => { const t = transcriptOf((await sessions()).find((s) => s.id === retroW.id)); return t.includes('Boss retro for') ? t : ''; }) : '';
  const evidencePath = /@(\S+evidence-[\w-]+\.md)/.exec(retroText ?? '')?.[1];
  check('the retro brief says it comes from the server, not the user, and carries the evidence file', Boolean(retroText?.includes('[Brief from the Agent Office server (Boss retro), not the user')) && Boolean(evidencePath), evidencePath ?? 'no @path');
  check('the evidence file exists, sits where workers can read it, and is data only', Boolean(evidencePath) && evidencePath.startsWith(path.join(stack.data, 'uploads')) && fs.readFileSync(evidencePath, 'utf8').startsWith('# Boss retro evidence'));
  const retroDigest = await waitFor(async () => /Boss retro [\d-]+" \(id \w+\) finished: DONE/.test(tmuxScreen(SOCKET, `ao-${boss.id}`)), 12000);
  check('the Boss gets a "finished" digest when the retro is done', Boolean(retroDigest));
  const again2 = await mcp.call('run_boss_retro', {});
  check('a finished retro does not block the next one', !again2.err, again2.text.slice(0, 80));
  check('the retro is in the audit trail', (await stack.api('GET', '/api/boss/calls')).some((c) => c.tool === 'run_boss_retro' && c.outcome === 'started'));
  await mcp.close();
} catch (e) {
  check('harness ran', false, e.message);
} finally {
  stack.stop();
  fs.rmSync(path.dirname(USER_CONFIG), { recursive: true, force: true });
}

// Opening suggestions: the server types a kickoff into a fresh Boss conversation (own stack, kickoff on), never into a resumed one.
const stack2 = await startStack({ port: 5427, socket: 'ao-harness-kick', bossBin: path.join(ROOT, 'scripts', 'stub-worker.mjs'), extraEnv: { AO_BOSS_KICKOFF: '1', AO_SHELL: '0' } });
try {
  const require = createRequire(path.join(ROOT, 'server', 'noop.js'));
  const { tsImport } = await import(pathToFileURL(require.resolve('tsx/esm/api')).href);
  const { bossKickoff } = await tsImport(path.join(ROOT, 'server', 'src', 'kickoff.ts'), import.meta.url);
  const at = (day, h, m = 0) => bossKickoff(new Date(2026, 10, day, h, m)); // 2 Nov 2026 is a Monday
  const list = (t) => t.split('Base suggestions: ')[1] ?? '';
  const tue = list(at(3, 9)), tueMid = list(at(3, 14)), tueEve = list(at(3, 18)), mon = list(at(2, 9));
  check('kickoff morning: start the day + what\'s on today, no retro', /1\. Start the day.*2\. What's on today$/.test(tue) && !tue.includes('retro'), tue);
  check('kickoff midday: what\'s left + open worker sessions', /1\. What's left today 2\. Open worker sessions$/.test(tueMid), tueMid);
  check('kickoff evening: day close', tueEve === '1. Day close', tueEve);
  check('kickoff on Monday adds the Boss retro', mon.endsWith('3. Run Boss retro'), mon);
  check('kickoff bands: 04:59 evening, 05:00 morning, 11:59 morning, 12:00 midday, 16:59 midday, 17:00 evening',
    [[4, 59, 'evening'], [5, 0, 'morning'], [11, 59, 'morning'], [12, 0, 'midday'], [16, 59, 'midday'], [17, 0, 'evening']].every(([h, m, p]) => at(3, h, m).includes(`(${p})`)));
  check('kickoff is one line and says it is not a request from the user', !at(3, 9).includes('\n') && at(3, 9).startsWith('[agent-office]') && at(3, 9).includes('not a request from the user'));

  // A code worker's finished digest flags a report that names no check, but only when the worker edited files.
  const { namesNoCheck } = await tsImport(path.join(ROOT, 'server', 'src', 'chat.ts'), import.meta.url);
  const res = (lastMessage, filesChanged = ['/r/a.ts']) => ({ ending: 'done', tools: {}, filesChanged, lastMessage });
  check('namesNoCheck flags edited files with no check in the report', namesNoCheck(res('Fixed the retry.\n\nDONE: fixed it.')));
  check('namesNoCheck accepts a report that names its checks (pnpm lint, typecheck, tests)',
    ['`pnpm lint`: pass', 'pnpm typecheck passed', 'Ran the tests: 12 passed', 'eslint clean', 'ruff check: no issues'].every((m) => !namesNoCheck(res(m))));
  check('namesNoCheck ignores turns that edited no files', !namesNoCheck(res('Read the code.\n\nDONE: explained it.', [])));

  // list_sessions: live + recent stale + 10 newest ended; everything with includeEnded; text cut to 100 characters.
  const { pickSessions, describeSession } = await tsImport(path.join(ROOT, 'server', 'src', 'session-list.ts'), import.meta.url);
  const NOW = 1_000_000_000_000, MIN = 60000;
  const mk = (id, status, ageMin, extra = {}) => ({ id, name: id, archetype: 'qa', cwd: '/tmp', status, lastEventAt: NOW - ageMin * MIN, ...extra });
  const pool = [mk('work', 'working', 3000), mk('ask', 'question', 5000), mk('idle', 'idle', 9000), mk('stale-new', 'stale', 300), mk('stale-old', 'stale', 2000),
    ...Array.from({ length: 15 }, (_, i) => mk(`end${i}`, i % 5 === 0 ? 'error' : 'ended', 10 + i))];
  const def = pickSessions(pool, NOW);
  const ids = def.sessions.map((s) => s.id);
  check('list_sessions default keeps every live session, stale under 24h and the 10 newest ended', ['work', 'ask', 'idle', 'stale-new'].every((i) => ids.includes(i)) && ids.filter((i) => i.startsWith('end')).join() === Array.from({ length: 10 }, (_, i) => `end${i}`).join(), ids.join(','));
  check('list_sessions default leaves out older stale and ended sessions and counts them', !ids.includes('stale-old') && !ids.includes('end10') && def.omitted === 6, `omitted ${def.omitted}`);
  const full = pickSessions(pool, NOW, { includeEnded: true });
  check('list_sessions includeEnded returns all of them, limit caps it', full.sessions.length === 20 && full.omitted === 0 && pickSessions(pool, NOW, { includeEnded: true, limit: 7 }).sessions.length === 7);
  const liveMany = Array.from({ length: 30 }, (_, i) => mk(`l${i}`, 'working', i));
  check('list_sessions default never hides live sessions behind ended ones', pickSessions([...liveMany, ...pool.slice(5)], NOW).sessions.filter((s) => s.status === 'working').length === 30);
  const long = describeSession(mk('x', 'question', 1, { lastPrompt: 'p'.repeat(500), activity: `Asked: ${'q'.repeat(300)}` }), NOW, 'someone', undefined);
  check('list_sessions cuts lastPrompt and activity to 100 characters and keeps the status fields the kickoff needs', long.lastPrompt.length === 100 && long.activity.length === 100 && long.status === 'question' && long.minutesSinceActive === 1 && long.archetype === 'qa');

  const kickoffs = async (s) => {
    const dir = path.join(stack2.transcripts, 'stub');
    const file = s?.claudeSessionId ? path.join(dir, `${s.claudeSessionId}.jsonl`) : '';
    return file && fs.existsSync(file) ? (fs.readFileSync(file, 'utf8').match(/New Boss session, /g) ?? []).length : 0;
  };
  const boss2 = await stack2.api('POST', '/api/boss');
  const off = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:5427/ws/shell/${boss2.id}`);
    let out = '';
    ws.on('message', (d) => { out += d; });
    ws.on('error', () => undefined);
    ws.on('close', () => resolve(out));
    setTimeout(() => { ws.close(); resolve(out); }, 5000);
  });
  check('AO_SHELL=0 switches the shell endpoint off', /switched off/.test(off), off.slice(0, 60));
  const bossNow = () => stack2.api('GET', '/api/sessions').then((l) => l.find((s) => s.id === boss2.id));
  const got = await waitFor(async () => (await kickoffs(await bossNow())) === 1, 25000);
  check('a fresh Boss gets the kickoff once, after its input box is ready', Boolean(got));
  const firstConv = (await bossNow()).claudeSessionId;
  try { execFileSync('tmux', ['-L', 'ao-harness-kick', 'kill-session', '-t', `ao-${boss2.id}`], { stdio: 'ignore' }); } catch { /* gone */ }
  await sleep(1500);
  await stack2.api('POST', '/api/boss');
  await waitFor(async () => (await bossNow())?.activity === 'Ready', 20000);
  await sleep(3000);
  const resumed = await bossNow();
  // The stub worker gives a resumed conversation a new id, so count the kickoffs over every transcript.
  const dir2 = path.join(stack2.transcripts, 'stub');
  const total = () => fs.readdirSync(dir2).reduce((n, f) => n + (fs.readFileSync(path.join(dir2, f), 'utf8').match(/New Boss session, /g) ?? []).length, 0);
  check('a resumed Boss conversation gets no second kickoff', resumed.activity === 'Ready' && total() === 1, `${total()} kickoff(s) in total`);
  await stack2.api('POST', '/api/boss/reset', { kickoff: false });
  await waitFor(async () => (await bossNow())?.activity === 'Ready', 20000);
  await sleep(3000);
  const quiet = await bossNow();
  check('reset with kickoff:false (Boss eval) starts a fresh conversation without one', quiet.claudeSessionId !== firstConv && (await kickoffs(quiet)) === 0, `${await kickoffs(quiet)} kickoff(s)`);
  await stack2.api('POST', '/api/boss/reset');
  const again = await waitFor(async () => { const b = await bossNow(); return b?.claudeSessionId && b.claudeSessionId !== quiet.claudeSessionId && (await kickoffs(b)) === 1; }, 25000);
  check('a normal reset (the Start fresh button) gets the kickoff again', Boolean(again));

  // Reset again before the kickoff of the previous reset could be typed: the old session is gone, so its kickoff must be
  // dropped (it once rejected unhandled and crashed the server, and could land in the kickoff:false conversation).
  const before = total();
  stack2.api('POST', '/api/boss/reset').catch(() => undefined); // not awaited: the next reset follows at once
  await sleep(300);
  await stack2.api('POST', '/api/boss/reset', { kickoff: false }).catch(() => undefined);
  await sleep(6000);
  const alive = await stack2.api('GET', '/api/sessions').then(() => true, () => false);
  check('a reset right after another reset neither crashes the server nor delivers the old kickoff', alive && total() === before, `server ${alive ? 'up' : 'DOWN'}, ${total() - before} extra kickoff(s)`);
} catch (e) {
  check('kickoff checks ran', false, e.message);
} finally {
  stack2.stop();
}
// Build and review loop, permission-stop logging, allow lists and the quiet Day log: own stack.
const stack3 = await startStack({ port: 5437, socket: 'ao-harness-loop', bossBin: path.join(ROOT, 'scripts', 'stub-worker.mjs'), extraEnv: { AO_SHELL: '0' } });
try {
  const require = createRequire(path.join(ROOT, 'server', 'noop.js'));
  const { tsImport } = await import(pathToFileURL(require.resolve('tsx/esm/api')).href);
  const { parseVerdict, findingsOf, sameFindings, reviewerBrief, coderLoopNote, fixMessage } = await tsImport(path.join(ROOT, 'server', 'src', 'loop.ts'), import.meta.url);
  check('parseVerdict reads the verdict line before DONE, with or without markdown', parseVerdict('x\n\nVERDICT: PASS\nDONE: ok') === 'pass' && parseVerdict('**VERDICT: FAIL**\nDONE: 2 problems') === 'fail' && parseVerdict('All good.\nDONE: ok') === undefined);
  check('findingsOf takes the numbered lines', findingsOf('Intro\n1. a.ts:3 no limit\n2) b.ts missing test\nVERDICT: FAIL').join('|') === 'a.ts:3 no limit|b.ts missing test');
  check('sameFindings ignores line numbers and case, and needs the same count', sameFindings(['a.ts:3 No limit'], ['A.ts:9 no limit']) && !sameFindings([], ['x']) && !sameFindings(['a'], ['a', 'b']) && !sameFindings(['a'], ['b']));
  const loopRec = { goal: 'fix the retry', coderDone: 'DONE: fixed', criteria: ['retry stops after 3 tries'], checks: ['pnpm test'], findings: ['a.ts:3 no limit'], round: 1, maxRounds: 3 };
  const rb = reviewerBrief(loopRec);
  check('the Reviewer brief says it is from the server, carries the criteria, the checks and the last findings, and asks for a verdict',
    rb.startsWith('[Brief from the Agent Office server (review loop), not the user') && rb.includes('Review round 2 of 3') && rb.includes('1. retry stops after 3 tries') && rb.includes('`pnpm test`') && rb.includes('a.ts:3 no limit') && rb.includes('VERDICT: PASS'));
  check('the Coder note and the Reviewer brief both carry the comment criterion after the Boss\'s criteria',
    [coderLoopNote(loopRec), rb].every((t) => t.includes('1. retry stops after 3 tries') && t.includes('2. No added comment restates the code')));
  check('the findings reach the Coder labelled as the Reviewer\'s, not the user\'s', fixMessage({ ...loopRec }, 'report').startsWith('[Review round 1 of 3, from the Reviewer agent via the Agent Office server, not the user.'));
  const { allowedToolsFor, repoAllowRules } = await tsImport(path.join(ROOT, 'server', 'src', 'readonly-tools.ts'), import.meta.url);
  check('code workers may run the project checks without a prompt; other agent types may not', allowedToolsFor('coder', '/w').includes('Bash(pnpm test*)') && allowedToolsFor('quality', '/w').includes('Bash(uv run pytest*)') && !allowedToolsFor('diary', '/w').includes('Bash(pnpm test*)'));
  check('no check rule allows a bare shell, a delete or a push', !allowedToolsFor('coder', '/w').some((r) => /^Bash(\(\*\))?$|Bash\((rm|git push|sudo)/.test(r)));
  const askFirst = allowedToolsFor('coder', '/w');
  check('asks-first workers may run the two AWS identity reads without a prompt',
    ['coder', 'diary', 'qa'].every((a) => ['Bash(aws sts get-caller-identity:*)', 'Bash(aws configure list-profiles:*)'].every((r) => allowedToolsFor(a, '/w').includes(r))));
  check('no allow rule covers any other aws command, git branch as a prefix, find, sed or rm',
    !askFirst.some((r) => /^Bash\((aws(?! sts get-caller-identity:\*\)| configure list-profiles:\*\))|git branch|find|sed|rm)\b/.test(r)), askFirst.filter((r) => /^Bash\(.*(aws|branch|find|sed|rm)/.test(r)).join());
  const allowDir = path.join(stack3.data, 'allow');
  fs.mkdirSync(allowDir);
  fs.writeFileSync(path.join(allowDir, 'myrepo.json'), JSON.stringify({ allow: ['Bash(uv run scripts/cost.py*)', 7, ''] }));
  check('a repo\'s own allow file adds its rules, by folder name, and skips anything that is not a rule', repoAllowRules(allowDir, '/x/y/myrepo').join() === 'Bash(uv run scripts/cost.py*)' && repoAllowRules(allowDir, '/x/other').length === 0);

  const sessions3 = () => stack3.api('GET', '/api/sessions');
  const boss = await stack3.api('POST', '/api/boss');
  await waitFor(async () => (await sessions3()).find((s) => s.id === boss.id && s.activity === 'Ready'));
  await fetch(`${stack3.base}/mcp`, { method: 'POST' });
  const mcp = await mcpClient(stack3.base, stack3.data, boss.id);
  const say = async (text) => { await stack3.api('POST', '/api/boss/send', { text }); await sleep(2500); };
  const bossText = async () => transcriptOf3((await sessions3()).find((s) => s.id === boss.id));
  const transcriptOf3 = (s) => {
    const file = s?.claudeSessionId ? path.join(stack3.transcripts, 'stub', `${s.claudeSessionId}.jsonl`) : '';
    return file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  };
  const loopArgs = (goal, extra = {}) => ({ cwd: '/tmp', name: 'retry', goal, prompt: `Fix it. ${goal}`, criteria: ['the retry stops after 3 tries'], checks: ['pnpm test'], ...extra });

  await say('fix the retry and loop with a reviewer until it passes');
  const started = await mcp.call('start_loop', { ...loopArgs('fix the retry so it stops'), loopQuote: 'loop with a reviewer until it passes' });
  const info = started.err ? {} : JSON.parse(started.text);
  check('a loop starts when the user asked for one', !started.err && Boolean(info.coderId), started.text.slice(0, 80));
  const passed = await waitFor(async () => /PASSED review after 2 round\(s\)/.test(await bossText()), 40000);
  check('FAIL, fix, PASS: the Boss gets one PASSED digest after 2 reviews', Boolean(passed));
  const all = await sessions3();
  const coder = all.find((s) => s.id === info.coderId);
  const reviewers = all.filter((s) => s.loop?.role === 'reviewer' && s.loop.id === info.loopId);
  const coderText = transcriptOf3(coder);
  check('the Coder brief explains the loop and its criteria', coderText.includes('[Agent Office review loop, from the server, not the user]') && coderText.includes('the retry stops after 3 tries'));
  check('a new loop\'s Coder is told to plan first and change no files before the user answers', coderText.includes('Plan first: read what you need, change no files'));
  check('the Coder got the first review\'s findings, labelled as the Reviewer\'s', coderText.includes('[Review round 1 of 3, from the Reviewer agent via the Agent Office server, not the user.') && coderText.includes('the retry has no upper limit'));
  check('two Reviewers ran, as read-only Quality workers of the Boss, and were stopped after their verdict',
    reviewers.length === 2 && reviewers.every((r) => r.archetype === 'quality' && r.spawnedBy === boss.id && r.permissionMode === 'manual' && r.status === 'ended'), reviewers.map((r) => `${r.archetype}/${r.status}`).join());
  check('the loop and its sessions show the end state', coder?.loop?.state === 'passed' && coder.loop.round === 2);
  const bt = await bossText();
  check('the Boss got no per-turn digests from the loop\'s workers', !bt.includes(`(id ${info.coderId}) finished`) && !reviewers.some((r) => bt.includes(`(id ${r.id}) finished`)));

  await say('ok run that one as a loop too');
  const stuck = await mcp.call('start_loop', { ...loopArgs('stub-always-fail: fix the parser'), name: 'parser', loopQuote: 'ok run that one as a loop too' });
  const stuckInfo = stuck.err ? {} : JSON.parse(stuck.text);
  const stopped = await waitFor(async () => /STOPPED after 2 review\(s\): the Reviewer reported the same findings two rounds in a row/.test(await bossText()), 40000);
  check('the same findings twice stop the loop, and the Boss is told with the last findings', Boolean(stopped) && (await bossText()).includes('Last findings: 1.'), stuck.text.slice(0, 60));
  check('a stopped loop\'s Coder stays idle with its changes (not stopped)', (await sessions3()).find((s) => s.id === stuckInfo.coderId)?.status !== 'ended');

  await say('one more loop please, one round is enough');
  const once = await mcp.call('start_loop', { ...loopArgs('fix the logger'), name: 'logger', maxRounds: 1, loopQuote: 'one more loop please, one round is enough' });
  const capped = await waitFor(async () => /STOPPED after 1 review\(s\): 1 review\(s\), the most allowed/.test(await bossText()), 30000);
  check('the round cap stops the loop', !once.err && Boolean(capped), once.text.slice(0, 60));

  // A reviewer is launched without edit tools. Start one more loop and look while its Reviewer runs.
  for (const s of await sessions3()) if (s.archetype !== 'boss') await stack3.api('DELETE', `/api/sessions/${s.id}`);
  await say('and a last loop for the cache');
  const last = await mcp.call('start_loop', { ...loopArgs('stub-always-fail: fix the cache'), name: 'cache', loopQuote: 'and a last loop for the cache' });
  const lastInfo = last.err ? {} : JSON.parse(last.text);
  const revCmd = await waitFor(async () => {
    const rev = (await sessions3()).find((s) => s.loop?.role === 'reviewer' && s.loop.id === lastInfo.loopId && s.status !== 'ended');
    if (!rev) return undefined;
    const panes = (() => { try { return execFileSync('tmux', ['-L', 'ao-harness-loop', 'list-panes', '-a', '-F', '#{session_name} #{pane_start_command}']).toString(); } catch { return ''; } })();
    return panes.split('\n').find((l) => l.startsWith(`ao-${rev.id} `));
  }, 20000);
  check('a Reviewer is launched without Edit, Write, MultiEdit and NotebookEdit', Boolean(revCmd) && ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].every((t) => new RegExp(`'${t}'`).test(revCmd)), (revCmd ?? 'no reviewer pane').slice(0, 80));
  await stack3.api('POST', `/api/sessions/${lastInfo.coderId}/stop`);
  const coderGone = await waitFor(async () => /review loop \\?"cache\\?" \(Coder id \w+\) STOPPED after \d review\(s\): the Coder session ended/.test(await bossText()), 15000);
  check('stopping a loop\'s Coder ends the loop, and the Boss is told', Boolean(coderGone));

  // Taking over a Coder that waits on its plan: the user's yes to the Boss's loop question is relayed and starts the loop.
  for (const s of await sessions3()) if (s.archetype !== 'boss') await stack3.api('DELETE', `/api/sessions/${s.id}`);
  const startPlanCoder = async (name) => {
    const r = JSON.parse((await mcp.call('start_session', { archetype: 'coder', cwd: '/tmp', name, prompt: 'stub-plan-first: add a retry limit.', loop: false })).text);
    return waitFor(async () => (await sessions3()).find((s) => s.id === r.id && s.activity?.startsWith('Asked:')));
  };
  const planCoder = await startPlanCoder('plan-coder');
  const takeArgs = (coderId, loopQuote, extra = {}) => ({ coderId, loopQuote, goal: 'add a retry limit of 3', criteria: ['the retry stops after 3 tries'], checks: ['pnpm test'], ...extra });
  const askLoop = async () => {
    const file = path.join(stack3.transcripts, 'stub', `${(await sessions3()).find((s) => s.id === boss.id).claudeSessionId}.jsonl`);
    fs.appendFileSync(file, `${JSON.stringify({ type: 'assistant', uuid: `q-loop-${Date.now()}`, timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Approve this plan and run it as a build and review loop (a Reviewer checks it, up to 3 rounds)?' }] } })}\n`);
  };
  const staleQuote = await mcp.call('start_loop', takeArgs(planCoder?.id, 'and a last loop for the cache'));
  check('a takeover is refused when the quote is older than the Coder\'s plan', staleQuote.err && /written before the worker's latest reply/.test(staleQuote.text), staleQuote.text.slice(0, 90));
  const takeNoQuote = await mcp.call('start_loop', { ...takeArgs(planCoder?.id, undefined) });
  check('a takeover without the user\'s answer is refused', takeNoQuote.err && /loopQuote must be the user's answer/.test(takeNoQuote.text), takeNoQuote.text.slice(0, 70));
  await askLoop();
  await say('yes');
  const qa = JSON.parse((await mcp.call('start_session', { archetype: 'qa', cwd: '/tmp', name: 'not-a-coder', prompt: 'Quick check.' })).text);
  const own = await stack3.api('POST', '/api/sessions', { archetype: 'coder', cwd: '/tmp', name: 'users-own' });
  const permCoder = await startPlanCoder('perm-coder');
  await stack3.api('POST', `/hook?session=${permCoder?.id}`, { hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash' });
  await sleep(1000);
  const refusals = {
    'not a coder': await mcp.call('start_loop', takeArgs(qa.id, 'yes')),
    'not started by this Boss': await mcp.call('start_loop', takeArgs(own.id, 'yes')),
    'on a permission prompt': await mcp.call('start_loop', takeArgs(permCoder?.id, 'yes')),
    'auto mode for an existing Coder': await mcp.call('start_loop', takeArgs(planCoder?.id, 'yes', { autoMode: true, autoModeQuote: 'yes' })),
  };
  await mcp.call('stop_session', { id: permCoder?.id });
  refusals['not live'] = await mcp.call('start_loop', takeArgs(permCoder?.id, 'yes'));
  const wrong = Object.entries(refusals).filter(([, r]) => !r.err).map(([k]) => k);
  check('a takeover is refused for a non-coder, a session the Boss did not start, a permission prompt, an ended Coder, and with autoMode', wrong.length === 0, wrong.join(', ') || Object.values(refusals).map((r) => r.text.slice(10, 40)).join(' | '));
  const took = await mcp.call('start_loop', takeArgs(planCoder?.id, 'yes'));
  const tookInfo = took.err ? {} : JSON.parse(took.text);
  check('a takeover starts the loop on the waiting Coder itself', !took.err && tookInfo.coderId === planCoder?.id, took.text.slice(0, 80));
  await say('loop it once more please');
  const twice = await mcp.call('start_loop', takeArgs(planCoder?.id, 'loop it once more please'));
  check('a Coder in a running loop cannot be taken over again', twice.err && /already in a running loop/.test(twice.text), twice.text.slice(0, 70));
  const tookPassed = await waitFor(async () => new RegExp(`Coder id ${planCoder?.id}\\) PASSED review after 2 round`).test(await bossText()), 40000);
  const planPrompts = transcriptOf3((await sessions3()).find((s) => s.id === planCoder?.id)).split('\n').filter((l) => l.includes('"type":"user"')).map((l) => JSON.parse(l).message.content);
  check('the Coder got the user\'s yes labelled as theirs, then the loop note', planPrompts.some((t) => t.startsWith('[From the user, via the Boss] "yes" [Agent Office review loop, from the server, not the user]')), JSON.stringify(planPrompts.slice(1, 2)).slice(0, 160));
  check('a taken-over Coder, which already has a plan, gets no plan-first line', !planPrompts.slice(1).some((t) => t.includes('Plan first: read what you need')));
  const tookReviewers = (await sessions3()).filter((s) => s.loop?.role === 'reviewer' && s.loop.id === tookInfo.loopId);
  check('after the takeover, the Coder\'s DONE starts read-only Reviewers until PASS', Boolean(tookPassed) && tookReviewers.length === 2 && tookReviewers.every((r) => r.archetype === 'quality' && r.permissionMode === 'manual'), `${tookReviewers.length} reviewer(s), passed: ${Boolean(tookPassed)}`);
  // Another review after the loop passed: a new round on the same Coder, which gets no message.
  const promptsBefore = planPrompts.length;
  await say('guess we need another review now that there is more content added');
  const again = await mcp.call('start_loop', { ...takeArgs(planCoder?.id, 'guess we need another review now that there is more content added'), reviewNow: true });
  const againInfo = again.err ? {} : JSON.parse(again.text);
  const againReviewer = await waitFor(async () => (await sessions3()).find((x) => x.loop?.role === 'reviewer' && x.loop.id === againInfo.loopId), 15000);
  const againPrompts = transcriptOf3((await sessions3()).find((x) => x.id === planCoder?.id)).split('\n').filter((l) => l.includes('"type":"user"')).length;
  check('another review after a passed loop is a new round on the same Coder, which gets no message',
    !again.err && againInfo.coderId === planCoder?.id && Boolean(againReviewer) && againPrompts === promptsBefore, `${again.text.slice(0, 70)} prompts ${promptsBefore}->${againPrompts}`);
  const noCoder = await mcp.call('start_loop', { ...loopArgs('fix the logger'), reviewNow: true, loopQuote: 'review it' });
  check('reviewNow without coderId is refused', noCoder.err && /reviewNow needs coderId/.test(noCoder.text), noCoder.text.slice(0, 70));
  for (const s of await sessions3()) if (s.archetype !== 'boss') await stack3.api('DELETE', `/api/sessions/${s.id}`);

  // A Reviewer starts only once there is code: a DONE in a clean git folder gets the normal digest instead.
  const cleanRepo = fs.mkdtempSync('/tmp/ao-clean-repo-');
  const git = (...a) => execFileSync('git', ['-C', cleanRepo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
  git('init', '-q');
  fs.writeFileSync(path.join(cleanRepo, 'a.txt'), 'a\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  const noCode = await mcp.call('start_loop', { ...loopArgs('explain the retry'), cwd: cleanRepo, name: 'no-code', archetype: 'improver' });
  const noCodeInfo = noCode.err ? {} : JSON.parse(noCode.text);
  const noCodeDigest = await waitFor(async () => (await bossText()).includes(`(id ${noCodeInfo.coderId}) finished`), 20000);
  const noCodeReviewers = (await sessions3()).filter((x) => x.loop?.role === 'reviewer' && x.loop.id === noCodeInfo.loopId);
  check('a loop Coder\'s DONE without changed files starts no Reviewer, and the Boss gets the normal digest', Boolean(noCodeDigest) && noCodeReviewers.length === 0, `${noCode.text.slice(0, 60)} reviewers: ${noCodeReviewers.length}`);
  fs.rmSync(cleanRepo, { recursive: true, force: true });

  // Standing yes: Coder and Improver tasks run as a loop by default; loop: false opts out; other types never loop.
  const asLoop = async (args) => {
    const r = await mcp.call('start_session', { cwd: '/tmp', ...args });
    const info = r.err ? {} : JSON.parse(r.text);
    const s = (await sessions3()).find((x) => x.id === info.id);
    return { r, info, s };
  };
  const dCoder = await asLoop({ archetype: 'coder', name: 'default-coder', prompt: 'Add a retry limit of 3.' });
  check('a Coder task starts as a build and review loop by default, without a loop quote', Boolean(dCoder.info.loopId) && dCoder.s?.loop?.role === 'coder' && dCoder.s.permissionMode === 'manual', dCoder.r.text.slice(0, 90));
  const dImprover = await asLoop({ archetype: 'improver', name: 'default-improver', prompt: 'Make the cards taller.' });
  check('an Improver task starts as a loop by default, with the Improver as its Coder', Boolean(dImprover.info.loopId) && dImprover.s?.archetype === 'improver' && dImprover.s.loop?.role === 'coder', dImprover.r.text.slice(0, 90));
  const dPlain = await asLoop({ archetype: 'coder', name: 'plain-coder', prompt: 'Explain the retry code.', loop: false });
  check('loop: false starts a plain Coder session', !dPlain.r.err && !dPlain.info.loopId && !dPlain.s?.loop, dPlain.r.text.slice(0, 90));
  const dQuality = await asLoop({ archetype: 'quality', name: 'review-only', prompt: 'Review the retry code.' });
  check('other agent types never start as a loop', !dQuality.r.err && !dQuality.info.loopId && !dQuality.s?.loop, dQuality.r.text.slice(0, 90));
  const noQuoteLoop = await mcp.call('start_loop', { ...loopArgs('fix the logger'), archetype: 'improver', name: 'improver-loop' });
  check('start_loop for a new Improver needs no loop quote', !noQuoteLoop.err && (await sessions3()).find((x) => x.id === JSON.parse(noQuoteLoop.text).coderId)?.archetype === 'improver', noQuoteLoop.text.slice(0, 90));
  for (const s of await sessions3()) if (s.archetype !== 'boss') await stack3.api('DELETE', `/api/sessions/${s.id}`);

  // Permission stops: the PermissionRequest hook is only counted; it answers nothing and changes no status.
  const pw = JSON.parse((await mcp.call('start_session', { archetype: 'qa', cwd: '/tmp', name: 'perm' })).text);
  await sleep(2500);
  const permAnswer = await fetch(`${stack3.base}/hook?session=${pw.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'pnpm   build' } }) }).then((r) => r.json());
  const permRow = (await stack3.api('GET', '/api/boss/calls')).find((c) => c.tool === 'permission_prompt' && c.args.id === pw.id);
  check('a permission stop is in the audit log with the tool and the command', permRow?.args.tool === 'Bash' && permRow.args.what === 'pnpm build' && permRow.outcome === 'asked the user', JSON.stringify(permRow?.args));
  check('the permission hook answers nothing (Claude Code still asks the user)', JSON.stringify(permAnswer) === '{"ok":true}' && (await sessions3()).find((s) => s.id === pw.id)?.status !== 'question');
  const hookSettings = JSON.parse(fs.readFileSync(path.join(stack3.data, 'hooks', 'settings.json'), 'utf8'));
  check('sessions get the PermissionRequest hook, through the same script that prints nothing', hookSettings.hooks.PermissionRequest?.[0]?.hooks?.[0]?.command?.endsWith('ao-hook.sh') && /\/dev\/null/.test(fs.readFileSync(path.join(stack3.data, 'hooks', 'ao-hook.sh'), 'utf8')));

  // A Day log run that finishes is not reported to the Boss: its result is in the note. It still frees its slot.
  const dl = JSON.parse((await mcp.call('start_session', { archetype: 'diary', cwd: '/tmp', name: 'Day log 2026-11-30 10:00', autoMode: false })).text);
  await sleep(2500);
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date();
  const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  fs.mkdirSync(path.join(stack3.data, 'daylog'), { recursive: true });
  fs.writeFileSync(path.join(stack3.data, 'daylog', `${today}.jsonl`), `${JSON.stringify({ ts: Date.now() - 1000, sessionId: 'x', name: 'x', archetype: 'coder', cwd: '/tmp', done: 'DONE: x' })}\n`);
  fs.writeFileSync(path.join(stack3.data, 'daylog', `${today}.state.json`), JSON.stringify({ loggedUntil: 0, lastRunAt: Date.now(), running: { id: dl.id, until: Date.now() } }));
  await stack3.api('POST', `/api/sessions/${dl.id}/send`, { text: 'log the batch' });
  const dlEnded = await waitFor(async () => (await sessions3()).find((s) => s.id === dl.id)?.status === 'ended', 15000);
  await sleep(2500);
  check('a finished Day log run is stopped and the Boss gets no digest for it', Boolean(dlEnded) && !(await bossText()).includes(`(id ${dl.id}) finished`));
  await mcp.close();
} catch (e) {
  check('loop checks ran', false, e.message);
} finally {
  stack3.stop();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
