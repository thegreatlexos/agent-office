// Checks the git status parser behind the session cards, without a server, git repo or Claude.
//   node scripts/git-status-check.mjs
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { ROOT } from './lib.mjs';

const require = createRequire(path.join(ROOT, 'server', 'noop.js'));
const { tsImport } = await import(pathToFileURL(require.resolve('tsx/esm/api')).href);
const { parseGitStatus } = await tsImport(path.join(ROOT, 'server', 'src', 'git-status.ts'), import.meta.url);

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};

const out = [
  '# branch.oid 36d0657', '# branch.head ao/ui-cards', '# branch.upstream origin/ao/ui-cards', '# branch.ab +2 -1',
  '1 .M N... 100644 100644 100644 a b web/src/styles.css', '1 A. N... 000000 100644 100644 0 c server/src/git-status.ts',
  '? scripts/git-status-check.mjs', '',
].join('\n');
const g = parseGitStatus(out);
check('branch, changed files and ahead/behind are read', g.branch === 'ao/ui-cards' && g.changed === 3 && g.ahead === 2 && g.behind === 1, JSON.stringify(g));
const clean = parseGitStatus('# branch.oid abc\n# branch.head main\n');
check('a clean branch without upstream has zero counts', clean.branch === 'main' && clean.changed === 0 && clean.ahead === 0 && clean.behind === 0, JSON.stringify(clean));
const detached = parseGitStatus('# branch.oid abc\n# branch.head (detached)\n');
check('a detached head keeps the git label', detached.branch === '(detached)');

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
