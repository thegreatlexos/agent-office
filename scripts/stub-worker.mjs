#!/usr/bin/env node
// Stands in for `claude` in tests and the Boss eval: it reports hooks and writes a transcript like Claude Code does,
// so the backend and the Boss see a normal worker, without spending tokens or touching real data.
// Behaviour: a brief about sports/training asks the user a question first; a brief or folder with "stub-plan-first" ends
// its first turn with a plan to approve; a review loop's Reviewer brief gets a verdict; anything else finishes with DONE.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const port = process.env.AGENT_OFFICE_PORT;
const session = process.env.AGENT_OFFICE_SESSION;
const dir = path.join(process.env.AO_EVAL_TRANSCRIPTS ?? '/tmp/ao-stub-transcripts', 'stub');
const sid = randomUUID();
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, `${sid}.jsonl`);
const cwd = process.cwd();

const hook = (event, extra = {}) =>
  fetch(`http://127.0.0.1:${port}/hook?session=${session}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hook_event_name: event, session_id: sid, cwd, ...extra }),
  }).catch(() => undefined);
const write = (entry) => fs.appendFileSync(file, `${JSON.stringify({ ...entry, cwd, sessionId: sid, uuid: randomUUID(), timestamp: new Date().toISOString() })}\n`);

let asked = false;
let askedDay = false;
let askedPlan = false;
function reply(prompt) {
  const fromUser = prompt.includes('[From the user, via the Boss]');
  const sporty = /\bsports?\b|training|garmin|coach-instructions/i.test(prompt);
  if (sporty && !asked && !fromUser) {
    asked = true;
    return 'I pulled the activities since the last log entry, including Sunday\'s race.\n\nQUESTION: How did the race feel, and what was your average heart rate?';
  }
  if (/stub-plan-first/.test(`${prompt} ${cwd}`) && !/\(review loop\)/.test(prompt) && !askedPlan && !fromUser) {
    askedPlan = true;
    return 'Plan:\n1. Add a retry limit of 3 in src/retry.ts.\n2. Add a test for the limit.\n\nQUESTION: approve this plan?';
  }
  // Like the real /day-start skill: it reads first, then asks several questions before it writes the note.
  if (/day[ -]?start/i.test(prompt) && !askedDay && !fromUser) {
    askedDay = true;
    return 'I read the calendar, todo.md and yesterday\'s note.\n\n**Questions:**\n\n1. How many hours do you have for focused work today? The default is 8.\n2. Two meetings are not in meetings-index. For each, is it recurring or one-off, and what are the purpose, prep and impact?\n   - Interchange sync (today 11:00)\n   - Branding guidelines (Wed 14:00)\n3. Should "Recruit follow-up" stay at p1 and XS?\n\nQUESTION: three questions above before I write the note.';
  }
  // A review loop's Reviewer: FAIL in round 1 and PASS after that; a goal with "stub-always-fail" fails with the same finding every time.
  const review = /\(review loop\)/.test(prompt) && /Review round (\d+) of/.exec(prompt);
  if (review) {
    if (/stub-always-fail/.test(prompt) || review[1] === '1') return 'Checked the diff and ran pnpm test.\n\n1. src/retry.ts:12 the retry has no upper limit (criterion 1)\n\nVERDICT: FAIL\nDONE: review found 1 problem.';
    return 'Checked the diff and ran pnpm test: all pass. Nothing blocks the criteria.\n\nVERDICT: PASS\nDONE: review passed.';
  }
  if (/empty-reply/i.test(prompt)) return '';
  if (/progress-only/i.test(prompt)) return 'Still working through the first part, more to follow.';
  if (fromUser) return 'Thanks, that is noted in the log.\n\nDONE: logged the race with your answer.';
  return 'Done with the task as briefed.\n\nDONE: finished the task.';
}

// A terminal in line mode drops input past 1024 bytes; real Claude reads raw, so long briefs must work here too.
if (process.stdin.isTTY) spawnSync('stty', ['-icanon'], { stdio: ['inherit', 'ignore', 'ignore'] });
await hook('SessionStart');
process.stdout.write('stub worker ready\n❯ ');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  const prompt = line.trim();
  if (!prompt) return;
  await hook('UserPromptSubmit', { prompt });
  write({ type: 'user', message: { role: 'user', content: prompt } });
  await new Promise((r) => setTimeout(r, 400));
  const text = reply(prompt);
  // AO_STUB_COST_TOKENS: input tokens reported per reply, so token digests and budget warnings can be tested.
  const usage = process.env.AO_STUB_COST_TOKENS ? { input_tokens: Number(process.env.AO_STUB_COST_TOKENS), output_tokens: 0 } : undefined;
  write({ type: 'assistant', message: { id: randomUUID(), role: 'assistant', model: 'stub', content: [{ type: 'text', text }], ...(usage ? { usage } : {}) } });
  process.stdout.write(`\n${text}\n❯ `);
  await hook('Stop');
});
