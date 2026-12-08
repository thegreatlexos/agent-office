// Checks the Boss retro's evidence builder and schedule maths without a server, Claude or tokens.
//   node scripts/retro-check.mjs          fixtures in /tmp (default)
//   node scripts/retro-check.mjs --real   builds the evidence from your real transcripts and audit log, prints the counts,
//                                         writes /tmp/ao-retro-real-evidence.md. Starts nothing.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ROOT } from './lib.mjs';

const real = process.argv.includes('--real');
const tmp = fs.mkdtempSync('/tmp/ao-retro-check-');
const agents = path.join(tmp, 'agents');
const data = path.join(tmp, 'data');
const bossDir = path.join(tmp, 'tx', path.join(agents, 'boss').replace(/[^A-Za-z0-9]/g, '-'));
if (!real) {
  fs.mkdirSync(bossDir, { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  Object.assign(process.env, { AO_DATA_DIR: data, AO_AGENTS_DIR: agents, AO_EXTRA_TRANSCRIPT_DIRS: path.join(tmp, 'tx') });
}

const require = createRequire(path.join(ROOT, 'server', 'noop.js'));
const { tsImport } = await import(pathToFileURL(require.resolve('tsx/esm/api')).href);
const { buildEvidence, lastMondaySlot, retroDue } = await tsImport(path.join(ROOT, 'server', 'src', 'retro.ts'), import.meta.url);

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};

try {
  if (real) {
    const sessions = (() => { try { return JSON.parse(fs.readFileSync(path.join(process.env.HOME, '.agent-office', 'sessions.json'), 'utf8')); } catch { return []; } })();
    const { markdown, stats } = buildEvidence({ list: () => sessions });
    fs.writeFileSync('/tmp/ao-retro-real-evidence.md', markdown);
    console.log(markdown.split('\n## The conversation')[0]);
    console.log(JSON.stringify({ ...stats, from: new Date(stats.from).toISOString(), to: new Date(stats.to).toISOString() }, null, 2));
    check('real evidence has messages and fits the cap', stats.userMessages > 0 && stats.bytes <= 61_000, `${stats.userMessages} messages, ${stats.bytes} bytes`);
  } else {
    const now = Date.UTC(2026, 10, 3, 14, 0);
    const at = (msAgo) => new Date(now - msAgo).toISOString();
    const D = 86_400_000;
    const line = (o) => JSON.stringify(o);
    const user = (msAgo, content, extra = {}) => line({ type: 'user', timestamp: at(msAgo), message: { role: 'user', content }, ...extra });
    const assistant = (msAgo, text) => line({ type: 'assistant', timestamp: at(msAgo), message: { role: 'assistant', content: [{ type: 'text', text }] } });
    const wait = 'worker "sports update" (id abc12345) is waiting for the user: Claude needs your permission. The user answers on its card in the sidebar.';
    const lines = [
      user(2 * D, 'Update my sports'),
      assistant(2 * D - 60_000, 'Started the Coach in the llm-wiki.'),
      user(2 * D - 300_000, 'No, that is wrong, this belongs to the diary'),
      line({ type: 'attachment', timestamp: at(D), attachment: { type: 'queued_command', prompt: 'Also check Jira for me' } }),
      user(D - 60_000, '<pasted_content id="x">Long pasted brief about the strategy</pasted_content>'),
      user(9 * D, 'Too old to count'),
      user(D / 2, 'I am about to start a fresh Boss session, so this conversation will be dropped. Before that: did this conversation show'),
      user(D / 2, 'meta text', { isMeta: true }),
      line({ type: 'user', timestamp: at(D), message: { role: 'user', content: [{ type: 'tool_result', content: 'SECRET-TOOL-OUTPUT' }] } }),
      user(3_000_000, `[agent-office] ${wait} | ${wait.replace('abc12345', 'abc12345')}`),
      user(2_000_000, `[agent-office] ${wait}`),
      user(1_000_000, '[agent-office] worker "sports update" (id abc12345) finished: DONE: logged. Tell the user the result; do not send the worker follow-ups on your own.'),
    ];
    fs.writeFileSync(path.join(bossDir, 'a.jsonl'), `${lines.join('\n')}\n`);
    const call = (msAgo, tool, args, outcome) => line({ ts: now - msAgo, tool, args, ...(outcome ? { outcome } : {}) });
    const audit = [
      call(2 * D - 30_000, 'start_session', { archetype: 'sports', cwd: '/Users/x/llm-wiki' }),
      call(2 * D - 29_000, 'start_session', { id: 'aaaa1111', archetype: 'sports', cwd: '/Users/x/llm-wiki' }, 'started (asks first, m)'),
      call(2 * D - 280_000, 'send_message', { id: 'aaaa1111', userSaid: 'yes' }, 'refused: written before the worker\'s latest reply, so it does not answer it; ask the user'),
      call(2 * D - 270_000, 'send_message', { id: 'bbbb2222', userSaid: 'yes' }, 'refused: written before the worker\'s latest reply, so it does not answer it; ask the user'),
      call(D, 'resume_session', { claudeSessionId: 'c', archetype: 'diary', cwd: '/Users/x/llm-wiki' }),
      call(9 * D, 'start_session', { archetype: 'coder' }, 'started (asks first, m)'),
    ];
    fs.writeFileSync(path.join(data, 'boss-calls.jsonl'), `${audit.join('\n')}\n`);

    const { markdown, stats } = buildEvidence({ list: () => [] }, now);
    check('counts only in-window user messages (typed, queued, pasted)', stats.userMessages === 4, `got ${stats.userMessages}`);
    check('the old, meta, wrap-up and tool-result lines are left out', !/Too old|meta text|about to start a fresh Boss|SECRET-TOOL-OUTPUT/.test(markdown));
    check('pasted wrapper tags are removed, text kept', markdown.includes('Long pasted brief') && !markdown.includes('pasted_content'));
    check('two identical refusals are grouped', /x2 send_message: refused: written before/.test(markdown) && stats.refusals === 2);
    check('a permission storm is found (3 waits, one worker, one day)', stats.storms.length === 1 && /sports update on .*: 3 waits/.test(stats.storms[0]), stats.storms.join(';'));
    check('worker starts counted from the decision entries, not the attempts', stats.starts === 1 && /sports in /.test(markdown));
    check('the correction is shown with what the Boss said and did before/after', /USER: No, that is wrong/.test(markdown) && /Boss before: Started the Coach/.test(markdown));
    check('digests are summarised, not copied', /finished 1/.test(markdown) && !markdown.includes('Tell the user the result'));

    const big = Array.from({ length: 500 }, (_, i) => user(D / 2 + i * 1000, `request ${i} ${'x'.repeat(480)}`));
    fs.writeFileSync(path.join(bossDir, 'b.jsonl'), `${big.join('\n')}\n`);
    const capped = buildEvidence({ list: () => [] }, now);
    check('a big week is cut to fit the size cap', capped.stats.bytes <= 61_000 && capped.stats.userMessages === 504, `${capped.stats.bytes} bytes, ${capped.stats.droppedMessages} dropped`);
    check('the newest messages survive the cut', capped.markdown.includes('USER: request 0 ') && !capped.markdown.includes('USER: request 499 '));

    const hm = (hour, minute = 0) => ({ hour, minute });
    const slot = (y, m, d, h, min, when = hm(11)) => new Date(lastMondaySlot(new Date(y, m, d, h, min), when));
    const ymd = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
    check('Tuesday 14:50 -> Monday 11:00 of that week', ymd(slot(2026, 10, 3, 14, 50)) === '2026-11-2 11:00', ymd(slot(2026, 10, 3, 14, 50)));
    check('Monday 10:59 -> Monday 11:00 a week earlier', ymd(slot(2026, 10, 2, 10, 59)) === '2026-10-26 11:00', ymd(slot(2026, 10, 2, 10, 59)));
    check('Monday 11:00 sharp -> itself', ymd(slot(2026, 10, 2, 11, 0)) === '2026-11-2 11:00');
    check('Sunday 23:59 -> Monday 11:00 six days earlier', ymd(slot(2026, 10, 8, 23, 59)) === '2026-11-2 11:00');
    check('the slot time is configurable (08:30)', ymd(slot(2026, 10, 3, 14, 50, hm(8, 30))) === '2026-11-2 8:30');

    const t = (y, m, d, h, min) => new Date(y, m, d, h, min);
    const ran = (y, m, d, h, min) => t(y, m, d, h, min).getTime();
    check('due on Monday 11:05 when last week\'s run was a week ago', retroDue(t(2026, 10, 2, 11, 5), ran(2026, 9, 26, 11, 5)));
    check('not due on Monday 10:59 (the last slot already ran)', !retroDue(t(2026, 10, 2, 10, 59), ran(2026, 9, 26, 11, 5)));
    check('missed Monday, laptop opened Tuesday 09:00: due now, not next week', retroDue(t(2026, 10, 3, 9, 0), ran(2026, 9, 26, 11, 5)));
    check('missed all week, opened Friday: still due', retroDue(t(2026, 10, 6, 16, 0), ran(2026, 9, 26, 11, 5)));
    check('not due again after it ran on Monday 11:05', !retroDue(t(2026, 10, 2, 11, 30), ran(2026, 10, 2, 11, 5)) && !retroDue(t(2026, 10, 5, 12, 0), ran(2026, 10, 2, 11, 5)));
    check('a manual run on Monday 10:00 counts for that Monday\'s slot', !retroDue(t(2026, 10, 2, 11, 5), ran(2026, 10, 2, 10, 0)));
    check('a manual run on the previous Wednesday does not', retroDue(t(2026, 10, 2, 11, 5), ran(2026, 9, 28, 10, 0)));
  }
} catch (e) {
  check('check ran', false, e.stack ?? String(e));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed.`);
  process.exit(failed ? 1 : 0);
}
