// Browser check of the alert rules (sound / desktop pop-up per event) against an isolated Agent Office.
// Needs Playwright: set AO_PLAYWRIGHT_DIR to a folder with node_modules/playwright, or have one in the npx cache.
/* global window, document, OscillatorNode -- used inside the callbacks that run in the browser page */
// It is not a dependency of the repo, so without it the check says so and exits 0.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, sleep, startStack } from './lib.mjs';

function findPlaywright() {
  const dirs = [process.env.AO_PLAYWRIGHT_DIR].filter(Boolean);
  const npx = path.join(os.homedir(), '.npm', '_npx');
  if (fs.existsSync(npx)) for (const d of fs.readdirSync(npx)) dirs.push(path.join(npx, d));
  return dirs.find((d) => fs.existsSync(path.join(d, 'node_modules', 'playwright')));
}
const pwDir = findPlaywright();
if (!pwDir) {
  console.log('SKIP alerts-check: no Playwright found (set AO_PLAYWRIGHT_DIR)');
  process.exit(0);
}
const { chromium } = createRequire(path.join(pwDir, 'noop.js'))('playwright');

const port = 4390;
const stack = await startStack({ port, socket: 'ao-alerts-test' });
const web = spawn('pnpm', ['--filter', './web', 'exec', 'vite', '--port', String(port + 1), '--host', '127.0.0.1'], {
  cwd: ROOT, env: { ...process.env, AO_PORT: String(port), AO_WEB_PORT: String(port + 1) }, stdio: 'ignore', detached: true,
});
let failed = 0;
const check = (name, ok, got) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  got ${JSON.stringify(got)}`}`);
  if (!ok) failed++;
};

try {
  await sleep(4000);
  const s = await stack.api('POST', '/api/sessions', { cwd: '/tmp', name: 'alert-probe', archetype: 'coder' });
  const hook = (body) => stack.api('POST', `/hook?session=${s.id}`, body);
  const browser = await chromium.launch();

  /** One fresh page; runs the done + needs-you transitions and returns what fired after each. */
  async function run({ focused, open = false, storage = {} }) {
    const ctx = await browser.newContext({ permissions: ['notifications'] });
    const page = await ctx.newPage();
    await page.addInitScript(({ focused, storage }) => {
      for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, v);
      window.__n = [];
      window.__chime = 0;
      const Orig = window.Notification;
      window.Notification = class extends Orig { constructor(t, o) { super(t, o); window.__n.push(t); } };
      Object.defineProperty(window.Notification, 'permission', { get: () => 'granted' }); // headless Chromium does not report the context grant
      document.hasFocus = () => focused;
      const st = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (...a) { window.__chime++; return st.apply(this, a); };
    }, { focused, storage });
    await page.goto(`http://127.0.0.1:${port + 1}/`);
    await sleep(2500);
    if (open) { await page.getByText('alert-probe').first().click(); await sleep(500); }
    const snap = () => page.evaluate(() => ({ n: [...window.__n], chime: window.__chime / 2 }));
    const base = await snap();
    await hook({ hook_event_name: 'UserPromptSubmit' }); await sleep(1500);
    await hook({ hook_event_name: 'Stop' }); await sleep(2500);
    const done = await snap();
    await hook({ hook_event_name: 'UserPromptSubmit' }); await sleep(1500);
    await hook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }); await sleep(2500);
    const needs = await snap();
    await hook({ hook_event_name: 'Stop' });
    await ctx.close();
    return { base, done, needs };
  }
  const popups = (a, b) => b.n.slice(a.n.length);
  const chimes = (a, b) => b.chime - a.chime;

  const unfocused = await run({ focused: false });
  check('unfocused: done pop-up shows', popups(unfocused.base, unfocused.done).join() === 'alert-probe is done', unfocused);
  check('unfocused: done is silent by default', chimes(unfocused.base, unfocused.done) === 0, unfocused);
  check('unfocused: needs-you pop-up + chime', popups(unfocused.done, unfocused.needs).join() === 'alert-probe needs you' && chimes(unfocused.done, unfocused.needs) === 1, unfocused);

  const focusedElsewhere = await run({ focused: true });
  check('focused on another tab: pop-up still shows', popups(focusedElsewhere.base, focusedElsewhere.needs).length === 2, focusedElsewhere);

  const watching = await run({ focused: true, open: true });
  check('focused on that session: no pop-up', popups(watching.base, watching.needs).length === 0, watching);
  check('focused on that session: chime still plays', chimes(watching.done, watching.needs) === 1, watching);

  const off = await run({ focused: false, storage: { 'ao.alerts': JSON.stringify({ needs: { sound: false, popup: false }, done: { sound: true, popup: false } }) } });
  check('prefs off/on per event are honoured', popups(off.base, off.needs).length === 0 && chimes(off.base, off.done) === 1 && chimes(off.done, off.needs) === 0, off);

  const legacy = await run({ focused: false, storage: { 'ao.alertSound': 'false', 'ao.alertDone': 'false' } });
  check('old toggles migrate (sound off, done off)', chimes(legacy.base, legacy.needs) === 0 && popups(legacy.base, legacy.done).length === 0 && popups(legacy.done, legacy.needs).length === 1, legacy);

  await browser.close();
} finally {
  try { process.kill(-web.pid, 'SIGTERM'); } catch { /* gone */ }
  stack.stop();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall alert checks passed');
process.exit(failed ? 1 : 0);
