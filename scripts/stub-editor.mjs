#!/usr/bin/env node
// Stands in for VS Code in tests (AO_EDITOR_BIN): it appends the arguments it got to editor-calls.jsonl in the data folder.
import fs from 'node:fs';
import path from 'node:path';

fs.appendFileSync(path.join(process.env.AO_DATA_DIR ?? '/tmp', 'editor-calls.jsonl'), `${JSON.stringify(process.argv.slice(2))}\n`);
