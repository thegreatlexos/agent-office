import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { EDITOR_BIN } from './config';

const run = promisify(execFile);

/** True when `folder` is an absolute path to an existing directory. A relative path or one starting with "-" is refused. */
export function isOpenableFolder(folder: string): boolean {
  return path.isAbsolute(folder) && !!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory();
}

/**
 * Opens a folder in VS Code (macOS `open -a`), or runs AO_EDITOR_BIN with the folder in tests.
 * The folder goes to the program as one argument; no shell reads it. Check it with `isOpenableFolder` first.
 */
export async function openInEditor(folder: string): Promise<void> {
  const [bin, ...args] = EDITOR_BIN ? [EDITOR_BIN, folder] : ['open', '-a', 'Visual Studio Code', folder];
  await run(bin, args, { timeout: 15_000 });
}
