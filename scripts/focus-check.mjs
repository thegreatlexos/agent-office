// Browser check of keyboard focus on a session switch, and of copy from a Claude terminal, against an isolated Agent Office.
// Needs Playwright: set AO_PLAYWRIGHT_DIR to a folder with node_modules/playwright, or have one in the npx cache.
// It is not a dependency of the repo, so without it the check says so and exits 0.
/* global document -- used inside the callbacks that run in the browser page */
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, sleep, startStack, tmuxScreen } from './lib.mjs';

function findPlaywright() {
  const dirs = [process.env.AO_PLAYWRIGHT_DIR].filter(Boolean);
  const npx = path.join(os.homedir(), '.npm', '_npx');
  if (fs.existsSync(npx)) for (const d of fs.readdirSync(npx)) dirs.push(path.join(npx, d));
  return dirs.find((d) => fs.existsSync(path.join(d, 'node_modules', 'playwright')));
}
const pwDir = findPlaywright();
if (!pwDir) {
  console.log('SKIP focus-check: no Playwright found (set AO_PLAYWRIGHT_DIR)');
  process.exit(0);
}
const { chromium } = createRequire(path.join(pwDir, 'noop.js'))('playwright');

const port = 4394;
const socket = 'ao-focus-test';
const stack = await startStack({ port, socket });
const web = spawn('pnpm', ['--filter', './web', 'exec', 'vite', '--port', String(port + 1), '--host', '127.0.0.1'], {
  cwd: ROOT, env: { ...process.env, AO_PORT: String(port), AO_WEB_PORT: String(port + 1) }, stdio: 'ignore', detached: true,
});
let failed = 0;
const check = (name, ok, got) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  got ${JSON.stringify(got)}`}`);
  if (!ok) failed++;
};
const tmuxName = (id) => execFileSync('tmux', ['-L', socket, 'list-sessions', '-F', '#{session_name}']).toString()
  .split('\n').find((n) => n.endsWith(id));

try {
  await sleep(4000);
  const a = await stack.api('POST', '/api/sessions', { cwd: '/tmp', name: 'focus-a', archetype: 'coder' });
  const b = await stack.api('POST', '/api/sessions', { cwd: '/tmp', name: 'focus-b', archetype: 'coder' });
  await sleep(1500);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  await page.addInitScript(() => { if (!localStorage.getItem('ao.workerView')) localStorage.setItem('ao.workerView', JSON.stringify('terminal')); });
  await page.goto(`http://127.0.0.1:${port + 1}/`);
  await sleep(2500);

  /** Where keyboard focus is: an xterm in the visible dock, the Read view's message box, or something else. */
  const focusIn = () => page.evaluate(() => {
    const el = document.activeElement;
    if (el?.closest('.dock .term') && el.closest('.term').style.display !== 'none') return 'terminal';
    if (el?.closest('.dock .boss-input')) return 'message box';
    return el?.tagName ?? 'none';
  });
  const select = async (name) => { await page.locator('.sidebar').getByText(name).first().click(); await sleep(800); };

  await select('focus-a');
  check('opening a session focuses its terminal', await focusIn() === 'terminal', await focusIn());
  await page.keyboard.type('typed-into-a');
  await sleep(800);
  check('typing right after the switch reaches that session', tmuxScreen(socket, tmuxName(a.id)).includes('typed-into-a'), tmuxScreen(socket, tmuxName(a.id)));

  await select('focus-b');
  check('switching to another session focuses its terminal', await focusIn() === 'terminal', await focusIn());

  await page.locator('.sidebar').click({ position: { x: 5, y: 5 } }); // focus leaves the terminal
  await select('focus-b');
  check('selecting the session that is already open focuses it again', await focusIn() === 'terminal', await focusIn());

  await page.evaluate(() => localStorage.setItem('ao.workerView', JSON.stringify('read')));
  await page.reload();
  await sleep(2500);
  await select('focus-a');
  check('the Read view focuses its message box on a switch', await focusIn() === 'message box', await focusIn());
  await page.evaluate(() => localStorage.setItem('ao.workerView', JSON.stringify('terminal')));
  await page.reload();
  await sleep(2500);

  // A drag in a Claude terminal is a tmux selection; tmux sends it as OSC 52 on release, which must reach the clipboard.
  await select('focus-b');
  execFileSync('tmux', ['-L', socket, 'send-keys', '-t', tmuxName(b.id), 'copy-me-0123456789']);
  await sleep(1000);
  const row = page.locator('.dock .term:visible .xterm-rows > div', { hasText: 'copy-me-0123456789' }).first();
  const box = await row.boundingBox();
  await page.evaluate(() => navigator.clipboard.writeText('before'));
  if (box) {
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, y, { steps: 8 });
    await page.mouse.move(box.x + box.width - 2, y, { steps: 8 });
    await page.mouse.up();
    await sleep(1200);
  }
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  check('a drag in a Claude terminal copies the text to the clipboard', clip.includes('copy-me-0123456789'), { box, clip });

  await browser.close();
} finally {
  try { process.kill(-web.pid, 'SIGTERM'); } catch { /* gone */ }
  stack.stop();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall focus checks passed');
process.exit(failed ? 1 : 0);
