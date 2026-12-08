// Real-Claude check that a long first prompt arrives whole (it once lost its start while the session was loading).
// Costs one short turn on the Haiku-leaning budget-capped router. Run: node scripts/delivery-check.mjs
import fs from 'node:fs';
import path from 'node:path';
import { mcpClient, sleep, startStack } from './lib.mjs';

const CWD = '/tmp/ao-repo3'; // a folder Claude already trusts, so no trust dialog
fs.mkdirSync(CWD, { recursive: true });
const stack = await startStack({ port: 5717, socket: 'ao-delivery', realWorkers: true });
let ok = false;
try {
  await fetch(`${stack.base}/mcp`, { method: 'POST' }); // creates the token
  const mcp = await mcpClient(stack.base, stack.data, 'delivery-check');
  const words = Array.from({ length: 450 }, (_, i) => `w${i}`).join(' ');
  const prompt = `FIRST-WORDS-ARRIVED. Reply with only the word OK. ${words} LAST-WORDS-ARRIVED`;
  const r = await mcp.call('start_session', { archetype: 'qa', cwd: CWD, name: 'delivery', prompt, model: 'claude-router-haiku-leaning-budget-capped[1m]' });
  if (r.err) throw new Error(r.text);
  const { id } = JSON.parse(r.text);
  let got = '';
  for (let i = 0; i < 90 && !got; i++) {
    await sleep(1000);
    const chat = await stack.api('GET', `/api/sessions/${id}/chat`);
    got = chat.messages?.find((m) => m.role === 'user')?.text ?? '';
  }
  const calls = await stack.api('GET', '/api/boss/calls');
  const resent = calls.some((c) => c.tool === 'delivery');
  ok = got.includes('FIRST-WORDS-ARRIVED') && got.includes('LAST-WORDS-ARRIVED');
  console.log(`${ok ? 'PASS' : 'FAIL'}  long first prompt arrived whole  (sent ${prompt.length + 100} chars incl. label, received ${got.length}${resent ? ', after a resend' : ''})`);
  await mcp.close();
} catch (e) {
  console.log(`FAIL  delivery check ran  (${e.message})`);
} finally {
  stack.stop();
  // Real Claude wrote this test conversation under ~/.claude/projects: remove it.
  for (const d of ['-private-tmp-ao-repo3', '-tmp-ao-repo3']) fs.rmSync(path.join(process.env.HOME, '.claude', 'projects', d), { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
