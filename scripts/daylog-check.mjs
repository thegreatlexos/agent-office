// Checks the in-day diary ledger, its batching and the Day log brief without a server, Claude or tokens.
//   node scripts/daylog-check.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ROOT } from './lib.mjs';

const tmp = fs.mkdtempSync('/tmp/ao-daylog-check-');
Object.assign(process.env, { AO_DATA_DIR: path.join(tmp, 'data'), AO_WIKI_DIR: path.join(tmp, 'wiki') });

const require = createRequire(path.join(ROOT, 'server', 'noop.js'));
const { tsImport } = await import(pathToFileURL(require.resolve('tsx/esm/api')).href);
const { noteWorkerDone, readLedger, readDayLogState, pendingEntries, dayLogDue, dayLogBrief, runDayLog, dailyNote, dayLogTarget, noteDateFor } = await tsImport(path.join(ROOT, 'server', 'src', 'daylog.ts'), import.meta.url);

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};

const H = 3_600_000;
const t0 = new Date(2026, 10, 17, 10, 15).getTime();
const date = '2026-11-17';
const writeNote = (noteDate, frontDate = noteDate) => {
  fs.mkdirSync(path.dirname(dailyNote(noteDate).abs), { recursive: true });
  fs.writeFileSync(dailyNote(noteDate).abs, `---\ndate: ${frontDate}\n---\n\n# ${noteDate}\n`);
};
const worker = (id, archetype, name) => ({ id, archetype, name, cwd: '/Users/x/Repository/n8n', status: 'idle', activity: '', spawnedBy: 'boss1' });

try {
  noteWorkerDone(worker('w1', 'coder', 'RFPete: chat vs legacy'), 'DONE: Compared legacy and chat; draft 5ceae989.', t0);
  noteWorkerDone(worker('w2', 'sports', 'sports update'), 'DONE: Logged the run.', t0 + 1000);
  noteWorkerDone(worker('w3', 'qa', 'Boss retro 2026-11-16'), 'DONE: 5 proposals.', t0 + 2000);
  noteWorkerDone(worker('w4', 'improver', 'Agent Office: day log'), 'DONE: Proposed the diff.', t0 + 3000);
  const ledger = readLedger(date);
  check('Coder and Improver DONE lines are recorded', ledger.map((e) => e.sessionId).join() === 'w1,w4', ledger.map((e) => e.sessionId).join());
  check('Coach and Q&A (lookups, retro) are skipped', !ledger.some((e) => e.archetype === 'sports' || e.archetype === 'qa'));

  const fresh = readDayLogState(date);
  check('nothing logged yet: both entries pending', pendingEntries(ledger, fresh).length === 2);
  check('first run of the day is due at once', dayLogDue(t0 + 5000, fresh, 2, H));
  check('not due within the hour after a run', !dayLogDue(t0 + H - 1, { loggedUntil: 0, lastRunAt: t0 }, 2, H));
  check('due an hour after a run when work waits', dayLogDue(t0 + H, { loggedUntil: 0, lastRunAt: t0 }, 1, H));
  check('never due without pending work, or when turned off', !dayLogDue(t0 + 9 * H, fresh, 0, H) && !dayLogDue(t0 + 9 * H, fresh, 3, 0));

  const brief = dayLogBrief(date, ledger);
  check('the brief is labelled as the server, not the user', brief.startsWith('[Brief from the Agent Office server (day log), not the user.'));
  check('the brief names today\'s note and todo.md only', brief.includes('wiki/daily/2026-11/2026-11-17.md') && brief.includes('wiki/todo.md'));
  check('Actual gets one bullet per piece of work, not per action', brief.includes('under "## ✅ Actual (What I Did)"') && brief.includes('One bullet per piece of work, not per action'));
  check('todo.md only closes finished items, never gets new ones', brief.includes('changes only when the work completes an open item') && brief.includes('Never add items or log progress in it'));
  check('the brief lists each entry with time, agent and folder', /- 10:15 coder "RFPete: chat vs legacy" \(\/Users\/x\/Repository\/n8n\): DONE: Compared/.test(brief), brief.split('\n').at(-2));

  const created = [];
  const stopped = [];
  const manager = { create: async (input) => { created.push(input); return { id: `log${created.length}` }; }, stop: async (id) => { stopped.push(id); } };
  const sessions = [{ id: 'boss1', archetype: 'boss', name: 'Boss', status: 'idle' }];
  const store = { list: () => sessions };
  check('no run while today\'s note does not exist', (await runDayLog(manager, store, t0 + 5000)) === undefined && created.length === 0);

  writeNote(date);
  sessions.push({ id: 'd1', archetype: 'diary', name: 'Day start 2026-11-17', status: 'working' });
  check('no run while another Diary session is working', (await runDayLog(manager, store, t0 + 5000)) === undefined && created.length === 0);
  sessions.pop();

  const id = await runDayLog(manager, store, t0 + 5000);
  const c = created[0];
  check('a Day log Diary worker starts, as a worker of the Boss, in the wiki', id === 'log1' && c.archetype === 'diary' && c.spawnedBy === 'boss1' && c.cwd === process.env.AO_WIKI_DIR && c.name === 'Day log 2026-11-17 10:15', JSON.stringify({ ...c, initialPrompt: undefined }));
  check('the note is backed up before the run', fs.readdirSync(path.join(process.env.AO_DATA_DIR, 'daylog', 'backup')).includes('2026-11-17-1015-note-2026-11-17.md'));

  sessions.push({ id: 'log1', archetype: 'diary', name: 'Day log 2026-11-17 10:15', status: 'working' });
  noteWorkerDone(worker('w5', 'coder', 'De Spelkist'), 'DONE: PR merged.', t0 + 60_000);
  check('work finished during a run waits for the next batch', pendingEntries(readLedger(date), readDayLogState(date)).map((e) => e.sessionId).join() === 'w5');
  check('no second run while one is working', (await runDayLog(manager, store, t0 + 10 * 60_000)) === undefined && created.length === 1);

  check('an ordinary worker\'s DONE does not ask for a stop', noteWorkerDone(worker('w6', 'coder', 'Other'), 'DONE: x.', t0 + 61_000) === false);
  const finished = noteWorkerDone(sessions.at(-1), 'DONE: 2 logged, 0 Plan items ticked, 0 todo items closed', t0 + 120_000);
  check('the Day log worker\'s DONE asks the caller to stop it at once', finished === true);
  check('its DONE marks its batch as logged, not later work', readDayLogState(date).loggedUntil === t0 + 3000 && !readDayLogState(date).running);
  check('a Day log DONE line is not itself logged', !readLedger(date).some((e) => e.sessionId === 'log1'));
  sessions.at(-1).status = 'ended';
  await runDayLog(manager, store, t0 + 2 * H);
  check('the next run takes only the later work', created.length === 2 && created[1].initialPrompt.includes('De Spelkist') && !created[1].initialPrompt.includes('RFPete'));

  sessions.push({ id: 'log2', archetype: 'diary', name: 'Day log 2026-11-17 12:15', status: 'question' });
  check('a run is left alone for its first 15 minutes', (await runDayLog(manager, store, t0 + 2 * H + 14 * 60_000)) === undefined && stopped.length === 0);
  await runDayLog(manager, store, t0 + 2 * H + 15 * 60_000);
  check('a run with no DONE after 15 minutes is stopped and its batch freed', stopped.join() === 'log2' && !readDayLogState(date).running && pendingEntries(readLedger(date), readDayLogState(date)).length === 2);

  // The day boundary: work is logged in the note of the day it finished, also when the run is after midnight.
  for (const sess of sessions) if (sess.archetype === 'diary') sess.status = 'ended';
  const at = (d, h, m) => new Date(2026, 11, d, h, m).getTime();
  writeNote('2026-12-01');
  writeNote('2026-12-02');
  noteWorkerDone(worker('m1', 'coder', 'Late fix'), 'DONE: Fixed the late bug.', at(1, 23, 50));
  noteWorkerDone(worker('m2', 'coder', 'Early fix'), 'DONE: Fixed the early bug.', at(2, 0, 3));
  check('work just before midnight is filed under its own day', readLedger('2026-12-01').map((e) => e.sessionId).join() === 'm1' && readLedger('2026-12-02').map((e) => e.sessionId).join() === 'm2');
  check('catch-up starts with the oldest day; older than 7 days is ignored', dayLogTarget(at(2, 0, 5)) === '2026-12-01', String(dayLogTarget(at(2, 0, 5))));
  await runDayLog(manager, store, at(2, 0, 5));
  const late = created.at(-1);
  check('a run after midnight logs yesterday\'s work in yesterday\'s note', late.name === 'Day log 2026-12-01 catch-up' && late.initialPrompt.includes('wiki/daily/2026-12/2026-12-01.md') && !late.initialPrompt.includes('2026-12-02.md'), late.name);
  check('that run holds only yesterday\'s work and closes todo items with yesterday\'s date', late.initialPrompt.includes('Late fix') && !late.initialPrompt.includes('Early fix') && late.initialPrompt.includes('✅ 2026-12-01'));
  check('the backup names the note it copies', fs.readdirSync(path.join(process.env.AO_DATA_DIR, 'daylog', 'backup')).includes('2026-12-02-0005-note-2026-12-01.md'));
  const lateRun = { id: `log${created.length}`, archetype: 'diary', name: late.name, status: 'working' };
  sessions.push(lateRun);
  check('a run that ends after midnight still marks its own day as logged', noteWorkerDone(lateRun, 'DONE: 1 logged, 0 Plan items ticked, 0 todo items closed', at(2, 0, 10)) === true && readDayLogState('2026-12-01').loggedUntil === at(1, 23, 50) && !readDayLogState('2026-12-01').running);
  lateRun.status = 'ended';
  await runDayLog(manager, store, at(2, 0, 15));
  const early = created.at(-1);
  check('then today\'s work goes in today\'s note', early.name === 'Day log 2026-12-02 00:15' && early.initialPrompt.includes('2026-12-02.md') && early.initialPrompt.includes('Early fix') && !early.initialPrompt.includes('Late fix'), early.name);
  const earlyRun = { id: `log${created.length}`, archetype: 'diary', name: early.name, status: 'ended' };
  sessions.push(earlyRun);
  noteWorkerDone(earlyRun, 'DONE: 1 logged, 0 Plan items ticked, 0 todo items closed', at(2, 0, 20));

  writeNote('2026-12-03', '2026-12-02');
  noteWorkerDone(worker('m3', 'coder', 'Wrong note'), 'DONE: x.', at(3, 10, 0));
  const before = created.length;
  check('a note dated another day gets no run', (await runDayLog(manager, store, at(3, 10, 5))) === undefined && created.length === before && noteDateFor('2026-12-03', '2026-12-03') === undefined);

  noteWorkerDone(worker('m4', 'coder', 'Weekend work'), 'DONE: Shipped on Saturday.', at(5, 11, 0));
  writeNote('2026-12-07');
  check('a past day without a note goes to the last earlier day with a correct note', noteDateFor('2026-12-05', '2026-12-07') === '2026-12-02', String(noteDateFor('2026-12-05', '2026-12-07')));
  await runDayLog(manager, store, at(7, 9, 0));
  const weekend = created.at(-1);
  check('a day with a wrong note does not block later days', created.length === before + 1 && weekend.name === 'Day log 2026-12-05 catch-up', weekend.name);
  check('the borrowed note is named, bullets carry their own date, no Plan ticks', weekend.initialPrompt.includes('2026-12-05 has no daily note, so all of it goes in wiki/daily/2026-12/2026-12-02.md') && weekend.initialPrompt.includes('Start each bullet with "(2026-12-05)" and tick no Plan items') && weekend.initialPrompt.includes('✅ 2026-12-05'));
} catch (e) {
  check('check ran', false, e.stack ?? String(e));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed.`);
  process.exit(failed ? 1 : 0);
}
