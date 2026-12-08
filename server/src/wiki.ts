import fs from 'node:fs';
import path from 'node:path';
import { WIKI_DIR } from './config';

const strip = (md: string) => md.replace(/^---\n[\s\S]*?\n---\n/, '').trim();

function readContextPage(name: string): string {
  const file = path.join(WIKI_DIR, 'wiki', 'context', `${name}.md`);
  try {
    return strip(fs.readFileSync(file, 'utf8'));
  } catch {
    return `(${name} not found at ${file})`;
  }
}

/** The two pages the Boss routes by. Read fresh each time, so a Diary session's edits show up on the next call. */
export function readRoutingPages(): { playbook: string; repoMap: string } {
  return { playbook: readContextPage('boss-playbook'), repoMap: readContextPage('repo-map') };
}
