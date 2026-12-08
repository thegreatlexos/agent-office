# Agent Office

One browser UI for all your Claude Code sessions, visualized as an isometric office.

- Sessions run as `claude` inside **tmux** (they survive backend restarts), attached to the browser via **node-pty + xterm.js**.
- Status (working / needs you / ready / old / error) comes from Claude Code **hooks**, injected per session with `--settings`. Your `~/.claude/settings.json` is not touched.
- **Archetypes** (Boss, Coder, Quality, Q&A, Coach, Diary, Finance) are config in [shared/src/index.ts](shared/src/index.ts): system prompt, colour, default folder, desk zone.
- Backend binds to `127.0.0.1` only and rejects foreign `Host`/`Origin` headers (it can spawn shells).

## Run

```sh
brew install tmux
pnpm install
pnpm dev          # open http://agent-office.localhost:5173 (server on :4317)
pnpm typecheck && pnpm lint
```

Nicer address (optional, needs sudo once): `http://agent-office` instead of `http://agent-office.localhost:5173`.

```sh
# 1. the name -> http://agent-office:5173
echo "127.0.0.1 agent-office" | sudo tee -a /etc/hosts
# 2. drop the port: forward port 80 to 5173 (lasts until reboot; run again after a restart)
echo "rdr pass on lo0 inet proto tcp from any to 127.0.0.1 port 80 -> 127.0.0.1 port 5173" | sudo pfctl -a com.apple/agent-office -f - && sudo pfctl -E
# undo: sudo pfctl -a com.apple/agent-office -F all ; remove the line from /etc/hosts
```

Deep link to a session: `http://127.0.0.1:5173/?session=<id>`.

Worker lifecycle knobs: `AO_AUTO_ARCHIVE_MINUTES` (default 60, 0 = off) moves idle workers the Boss started to History, the same stop as the sidebar X; `AO_WORKER_BUDGET_TOKENS` (default 6000000, 0 = off) adds a budget warning to the Boss's digests each time a worker's weighted tokens pass another multiple (it never stops anything). Weighted = model class weight (Haiku 0.1, Sonnet 1, Opus 2, other 1; routers count as the model they lean toward) x (input + output + cache write); cache reads are not counted; subagent transcripts count toward their session. The UI, `list_sessions` and the digests show input and output tokens only (no cache numbers, no dollars); the budget figure in them is the weighted number. There is no price table. Workers that ask first may read freely (Garmin, Jira/Confluence, n8n) and diary/sports may edit `llm-wiki/wiki/**` without a prompt (`server/src/readonly-tools.ts`); everything that creates, posts, deletes or edits elsewhere still prompts. `pnpm test:harness` and `pnpm test:lifecycle` run the stub-based checks.

Env: `AO_PORT`, `AO_DATA_DIR` (default `~/.agent-office`), `AO_CLAUDE_BIN`, `AO_PROJECT_ROOTS` (colon-separated; default includes `~/Repository`).

## Scope and safety

Agent Office is a single-user tool for your own machine. The backend can spawn shells and run Claude Code with your permissions, so do not expose it beyond `127.0.0.1`. It has no login of its own.

Text you do not want in the repo (for example internal tool names) goes in `<data dir>/prompts-private/<archetype>.md`. The server appends that file to the prompt of that agent type. `pnpm check:public` fails when tracked files or new commit messages contain terms that should stay private.

## The Boss

A normal Claude session (Sonnet) in `agents/boss`, the one you talk to. It controls the team through an MCP server on the backend (`/mcp`): list, search, start, resume, message, read and stop sessions. It cannot approve prompts; those stay in the Inbox. It auto-starts with the server (`AO_AUTOSTART_BOSS=0` to disable). First start: accept Claude's "trust this folder" dialog in the Inbox. Limits: 6 live sessions started by the Boss, 10 starts per hour. Cmd+K talks to it from anywhere.

**Boss retro** (`server/src/retro.ts`): a weekly self-review. Mondays at 11:00 local (`AO_RETRO_TIME=HH:MM`; a missed slot is caught up on the next 5-minute check once the Boss is ready; the first start only records a baseline) or on "run Boss retro" (`run_boss_retro`, or `POST /api/boss/retro`), the server builds an evidence file from the Boss's last 7 days (transcripts, audit log, session list) and starts a read-only Q&A worker, a worker of the Boss, that proposes playbook rows. It never writes: the Boss shows the numbered proposals, the user picks, a Diary session writes the approved ones. `node scripts/retro-check.mjs` tests the evidence builder and schedule (`--real` runs it on your real data without starting anything).

Agent prompts live in `agents/<archetype>/prompt.md` (see `agents/README.md`). Runtime files (sessions, hook settings, MCP config with the token) stay in `~/.agent-office`.

## Layout

- `server/` Fastify + WebSocket, tmux/pty bridge, hook handler, session store
- `web/` React + PixiJS office (`src/office/`), sidebar, xterm panel
- `shared/` types and archetype definitions (skills, MCPs, colours)
- `agents/` per-archetype prompts, the Boss folder and its librarian subagent
