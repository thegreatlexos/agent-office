// Checks the token accounting without a server, Claude or tokens: weights per model class, cache reads shown but not
// counted, router names, streaming duplicates, and subagent transcripts counted toward their session.
// Run: node scripts/usage-check.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ROOT, sleep } from './lib.mjs';

const tmp = fs.mkdtempSync('/tmp/ao-usage-check-');
const proj = path.join(tmp, 'tx', '-some-project');
const sid = 'aaaaaaaa-0000-0000-0000-000000000001';
fs.mkdirSync(path.join(proj, sid, 'subagents'), { recursive: true });
// HOME points at the temp folder, so ~/.claude/projects (your real transcripts) is not scanned.
Object.assign(process.env, { HOME: tmp, AO_DATA_DIR: path.join(tmp, 'data'), AO_EXTRA_TRANSCRIPT_DIRS: path.join(tmp, 'tx') });

const now = new Date().toISOString();
const line = (model, id, u) => JSON.stringify({ type: 'assistant', timestamp: now, requestId: `r-${id}`, message: { id, model, usage: u } });
const u = (input, output, cache_read_input_tokens = 0, cache_creation_input_tokens = 0) => ({ input_tokens: input, output_tokens: output, cache_read_input_tokens, cache_creation_input_tokens });
fs.writeFileSync(path.join(proj, `${sid}.jsonl`), [
  line('claude-router-opus-leaning-budget-capped', 'm1', u(1000, 500, 90_000, 2000)), // opus x2: (1000+500+2000) * 2 = 7000
  line('claude-router-opus-leaning-budget-capped', 'm1', u(1000, 500, 90_000, 2000)), // streaming repeat of m1: counted once
  line('claude-router-haiku-leaning-budget-capped', 'm2', u(10_000, 0)), // haiku x0.1 = 1000
  line('claude-llm-router', 'm3', u(100, 0)), // unknown x1 = 100
  line('<synthetic>', 'm4', u(5, 5)), // ignored
].join('\n') + '\n');
fs.writeFileSync(path.join(proj, sid, 'subagents', 'agent-abc.jsonl'), line('claude-sonnet-5-5', 's1', u(2000, 1000, 5000, 0)) + '\n'); // sonnet x1 = 3000

const require = createRequire(path.join(ROOT, 'server', 'noop.js'));
const { tsImport } = await import(pathToFileURL(require.resolve('tsx/esm/api')).href);
const { startUsageScanner, getUsage } = await tsImport(path.join(ROOT, 'server', 'src', 'usage.ts'), import.meta.url);

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };

startUsageScanner();
let t;
for (let i = 0; i < 40; i++) { await sleep(100); t = getUsage(); if (!t.scanning) break; }
const s = getUsage().sessions[sid];
check('the session has totals', Boolean(s), JSON.stringify(s));
if (s) {
  check('input, output and cache tokens add up over main and subagent files, a streamed repeat counted once', s.input === 13_100 && s.output === 1500 && s.cacheRead === 95_000 && s.cacheCreate === 2000, JSON.stringify(s));
  check('weighted = class weight x (in + out + cache write): opus 7000 + haiku 1000 + unknown 100 + subagent sonnet 3000', Math.round(s.weighted) === 11_100, String(s.weighted));
  check('cache reads are not in the weighted total', s.weighted < s.cacheRead);
}
check('the subagent file is not a session of its own', !('agent-abc' in getUsage().sessions) && Object.keys(getUsage().sessions).length === 1, Object.keys(getUsage().sessions).join(','));
check('the usage windows carry the same tokens', Math.round(getUsage().windows.today.weighted) === 11_100);
check('no cost field is left', !('cost' in getUsage().windows.today));

fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
