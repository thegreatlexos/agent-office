import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config';

/** Files attached in a chat, and long pastes. Every worker gets this folder via --add-dir, so it reads them without a prompt. */
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const UPLOAD_LIMIT = 25 * 1024 * 1024;

/** Saves a file under uploads/<session>/ with a time prefix and a shell- and @-mention-safe name; returns its path. */
export function saveUpload(sessionId: string, name: string, data: Buffer): string {
  const safe = path.basename(name).replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '').slice(-80) || 'file';
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\.(\d+)Z$/, '$1');
  const dir = path.join(UPLOADS_DIR, sessionId.replace(/[^\w-]/g, ''));
  fs.mkdirSync(dir, { recursive: true });
  for (let n = 0; ; n++) {
    const file = path.join(dir, `${stamp}${n ? `-${n}` : ''}-${safe}`);
    try {
      fs.writeFileSync(file, data, { flag: 'wx' });
      return file;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || n > 20) throw err;
    }
  }
}
