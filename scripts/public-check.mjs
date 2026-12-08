// Fails when tracked files, or commits made since the history cut, hold terms that must stay out of the public repo.
// Run: node scripts/public-check.mjs
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { ROOT } from './lib.mjs';

const FORBIDDEN = [
  { name: 'employer name', re: /silver\s?flow/i },
  { name: 'internal ticket key', re: /\bDAE-\d+/ },
  { name: 'personal email', re: /@gmail\./i },
  { name: 'real name', re: /alexander\s?groot/i },
  { name: 'home path', re: /\/Users\/(?!x\/)[A-Za-z]/ },
];
const SKIP_FILES = new Set(['pnpm-lock.yaml', 'scripts/public-check.mjs']);

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const hits = [];
const scan = (where, text) => {
  text.split('\n').forEach((line, i) => {
    for (const { name, re } of FORBIDDEN) if (re.test(line)) hits.push(`${where}:${i + 1}  ${name}`);
  });
};

for (const file of git('ls-files', '-z').split('\0').filter(Boolean)) {
  if (SKIP_FILES.has(file)) continue;
  scan(file, git('show', `:${file}`));
}

// The old private history is out of scope: only commits after the tag `private-tip` are checked. Without the tag, only files are.
const hasCut = (() => { try { git('rev-parse', '-q', '--verify', 'refs/tags/private-tip'); return true; } catch { return false; } })();
if (hasCut) {
  scan('commit messages and authors', git('log', 'private-tip..HEAD', '--format=%an <%ae>%n%cn <%ce>%n%B'));
}

for (const h of hits) console.log(`FAIL  ${h}`);
console.log(hits.length ? `\n${hits.length} problem(s)` : `PASS  no private terms in tracked files${hasCut ? ' or new commits' : ''} (${path.basename(ROOT)})`);
process.exit(hits.length ? 1 : 0);
