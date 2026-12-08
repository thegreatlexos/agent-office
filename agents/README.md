# Agent definitions

One folder per archetype. `prompt.md` is appended to the session's system prompt at launch, so edits apply to the next session you start, without restarting the app. Skills and MCP servers per archetype are listed in `shared/src/index.ts`. An MCP server only one archetype may use goes in `~/.agent-office/archetype-mcp/<archetype>.json` (outside the repo, it can name internal hosts): that archetype launches with it as `--mcp-config`, and every other session, the Boss included, denies it (`scopedMcp` in `server/src/manager.ts`).

`boss/` is also the Boss's working directory. The Boss runs with every built-in tool disabled (`--tools ""`), so it can only route through the Agent Office MCP tools; its playbook and repo map are put into its starting prompt from the wiki (`AO_WIKI_DIR`). `AO_BOSS_LOCKDOWN=0` gives it the normal toolset back.

Do not add a `CLAUDE.md` to the repo root: Claude Code loads parent-folder CLAUDE.md files, and it would leak into the Boss's context. Put development notes in the main README.
