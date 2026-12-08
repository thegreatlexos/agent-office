// Checks the autonomy meter (worker time working versus waiting on the user) without a server, Claude or tokens.
//   node scripts/autonomy-check.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ROOT } from './lib.mjs';

const tmp = fs.mkdtempSync('/tmp/ao-autonomy-check-');
const file = path.join(tmp, 'autonomy.json');
Object.assign(process.env, { AO_DATA_DIR: tmp });

const require = createRequire(path.join(ROOT, 'server', 'noop.js'));
const { tsImport } = await import(pathToFileURL(require.resolve('tsx/esm/api')).href);
const { AutonomyMeter } = await tsImport(path.join(ROOT, 'server', 'src', 'autonomy.ts'), import.meta.url);

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};

const MIN = 60_000;
const t0 = new Date(2026, 11, 7, 10, 0).getTime();
const s = (id, status, archetype = 'coder') => ({ id, archetype, status, name: id, cwd: '/x', activity: '', createdAt: 0, lastEventAt: 0 });

try {
  const m = new AutonomyMeter(file);
  m.observe(s('w1', 'working'), t0);
  m.observe(s('w1', 'working'), t0 + 5 * MIN); // a repeated status does not restart the span
  m.observe(s('w1', 'question'), t0 + 10 * MIN);
  m.observe(s('w1', 'working'), t0 + 14 * MIN);
  m.observe(s('w1', 'idle'), t0 + 20 * MIN);
  m.observe(s('boss', 'working', 'boss'), t0);
  let sum = m.summary(t0 + 30 * MIN);
  check('working and waiting spans add up per status', sum.today.workingMs === 16 * MIN && sum.today.waitingMs === 4 * MIN, JSON.stringify(sum.today));
  check('the Boss is not counted', sum.today.workingMs === 16 * MIN);

  m.observe(s('w2', 'question'), t0 + 30 * MIN);
  sum = m.summary(t0 + 40 * MIN);
  check('an open span counts up to now', sum.today.waitingMs === 14 * MIN, JSON.stringify(sum.today));
  m.forget('w2', t0 + 42 * MIN);
  sum = m.summary(t0 + 60 * MIN);
  check('a removed session stops counting', sum.today.waitingMs === 16 * MIN, JSON.stringify(sum.today));

  const reloaded = new AutonomyMeter(file);
  check('closed spans survive a restart', reloaded.summary(t0 + 60 * MIN).today.workingMs === 16 * MIN);

  const night = new AutonomyMeter(path.join(tmp, 'night.json'));
  const late = new Date(2026, 11, 7, 23, 50).getTime();
  night.observe(s('w3', 'working'), late);
  night.observe(s('w3', 'idle'), late + 20 * MIN);
  const next = night.summary(late + 30 * MIN);
  check('a span across midnight is split over both days', next.today.workingMs === 10 * MIN && next.d7.workingMs === 20 * MIN, JSON.stringify(next));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
