import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config';

let cached: string | undefined;

/** Shared secret for the /mcp endpoint, created once and kept private to the user. */
export function mcpToken(): string {
  if (cached) return cached;
  const file = path.join(DATA_DIR, 'mcp-token');
  try {
    cached = fs.readFileSync(file, 'utf8').trim();
  } catch {
    cached = randomBytes(24).toString('hex');
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(file, cached, { mode: 0o600 });
  }
  return cached;
}
