import fs from 'node:fs';
import path from 'node:path';

/**
 * Tools a worker that "asks first" may use without a prompt: they only read. Everything else (edits, writes, deletes,
 * scheduling, posting, other shell commands) still prompts, so the prompts that reach the user are the ones that matter.
 * MCP names are exact: Claude Code permission rules match MCP tools by full name.
 */
const GARMIN_READ = [
  'get_acclimation', 'get_activities', 'get_activities_by_date', 'get_activities_fordate', 'get_activity', 'get_activity_exercise_sets',
  'get_activity_fit_data', 'get_activity_fit_messages', 'get_activity_gear', 'get_activity_hr_in_timezones', 'get_activity_power_in_timezones',
  'get_activity_split_summaries', 'get_activity_splits', 'get_activity_typed_splits', 'get_activity_types', 'get_activity_weather',
  'get_all_day_events', 'get_all_day_stress', 'get_blood_pressure', 'get_body_battery', 'get_body_battery_events', 'get_body_composition',
  'get_calendar_events', 'get_course_details', 'get_courses', 'get_cycling_ftp', 'get_daily_steps', 'get_daily_weigh_ins', 'get_devices',
  'get_device_last_used', 'get_device_settings', 'get_endurance_score', 'get_energy_balance', 'get_fitnessage_data', 'get_floors',
  'get_garmin_coach_workouts', 'get_gear', 'get_goals', 'get_heart_rate_zones', 'get_heart_rates', 'get_heart_rates_summary', 'get_hill_score',
  'get_hrv_data', 'get_hrv_trend', 'get_hydration_data', 'get_lactate_threshold', 'get_morning_training_readiness', 'get_personal_record',
  'get_power_duration_curve', 'get_primary_training_device', 'get_progress_summary_between_dates', 'get_race_predictions',
  'get_recovery_time_remaining', 'get_respiration_data', 'get_respiration_summary', 'get_respiration_trend', 'get_rhr_day',
  'get_running_tolerance', 'get_running_tolerance_trend', 'get_scheduled_workouts', 'get_sleep_data', 'get_sleep_summary',
  'get_sleep_summary_range', 'get_spo2_data', 'get_stats', 'get_stats_and_body', 'get_stats_range', 'get_steps_data', 'get_stress_data',
  'get_stress_summary', 'get_training_effect', 'get_training_load_balance', 'get_training_load_trend', 'get_training_plan_workouts',
  'get_training_readiness', 'get_training_status', 'get_unit_system', 'get_user_profile', 'get_user_summary', 'get_userprofile_settings',
  'get_vo2max_trend', 'get_weekly_intensity_minutes', 'get_weekly_steps', 'get_weekly_stress', 'get_weigh_ins', 'get_workout_by_id',
  'get_workouts', 'count_activities',
].map((t) => `mcp__garmin__${t}`);

export const JIRA_READ = [
  'atlassianUserInfo', 'getAccessibleAtlassianResources', 'getJiraIssue', 'getJiraIssueRemoteIssueLinks', 'getJiraIssueTypeMetaWithFields',
  'getJiraProjectIssueTypesMetadata', 'getIssueLinkTypes', 'getTransitionsForJiraIssue', 'getVisibleJiraProjects', 'lookupJiraAccountId',
  'search', 'searchJiraIssuesUsingJql', 'getConfluencePage', 'getConfluencePageDescendants', 'getConfluencePageFooterComments',
  'getConfluencePageInlineComments', 'getConfluenceSpaces', 'getPagesInConfluenceSpace', 'searchConfluenceUsingCql', 'fetch',
].map((t) => `mcp__jira__${t}`);

/** Jira and Confluence tools that change things. The Boss never uses them (writes go to a worker), so it does not load them: their definitions cost ~10k tokens at start. */
export const JIRA_WRITE = [
  'addCommentToJiraIssue', 'addWorklogToJiraIssue', 'createConfluenceFooterComment', 'createConfluenceInlineComment', 'createConfluencePage',
  'createIssueLink', 'createJiraIssue', 'editJiraIssue', 'transitionJiraIssue', 'updateConfluencePage',
].map((t) => `mcp__jira__${t}`);

/** The Jira reads the Boss loads: quick lookups of a ticket or of the user's work. Confluence, wider reads and writes go to a worker. */
export const BOSS_JIRA_READ = [
  'atlassianUserInfo', 'getAccessibleAtlassianResources', 'getJiraIssue', 'searchJiraIssuesUsingJql', 'getVisibleJiraProjects', 'lookupJiraAccountId',
].map((t) => `mcp__jira__${t}`);

/** Jira server tools that are in neither list above. */
const JIRA_OTHER = ['getContentFormatGuide', 'getConfluenceCommentChildren'].map((t) => `mcp__jira__${t}`);

/** Every known Jira tool the Boss does not load. A deny rule removes its definition from the Boss's starting context. */
export const BOSS_JIRA_DENIED = [...JIRA_READ, ...JIRA_WRITE, ...JIRA_OTHER].filter((t) => !BOSS_JIRA_READ.includes(t));

/** n8n: looking at workflows, executions, nodes and data tables. Creating, updating, publishing, executing and archiving still prompt. */
export const N8N_READ = [
  'search_workflows', 'get_workflow_details', 'search_workflow_executions', 'get_workflow_execution', 'get_workflow_history',
  'get_workflow_version', 'get_workflow_versions_diff', 'validate_workflow', 'validate_node_config', 'search_nodes', 'get_node_types',
  'explore_node_resources', 'get_workflow_sdk_reference', 'get_workflow_best_practices', 'search_data_tables', 'get_data_table_rows',
  'search_projects', 'search_folders', 'list_workflow_tags',
].map((t) => `mcp__n8n__${t}`);

/** codebase: read-only code search over other repositories. submit_feedback sends a message out, so it still prompts. */
export const CODEBASE_READ = [
  'search_text', 'search_semantic', 'search_symbol', 'read_resource', 'trace_dataflow', 'search_mr_examples',
  'search_mrs_for_file', 'search_review_comments',
].map((t) => `mcp__codebase__${t}`);

const BUILTIN_READ = ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch', 'TodoWrite'];

const SHELL_READ = [
  'obsidian read', 'obsidian search', 'obsidian search:context', 'obsidian outline', 'obsidian links', 'obsidian backlinks',
  'obsidian tags', 'obsidian files', 'obsidian properties', 'git status', 'git diff', 'git log', 'git show', 'ls', 'date', 'pwd', 'wc',
].map((c) => `Bash(${c}:*)`);

/**
 * AWS calls that only say which account and profiles are in use. Other read commands (cat, grep, du, cd, git branch)
 * need no rule: Claude Code runs them without a prompt inside the working folders, and a rule does not lift its prompt
 * for paths outside them or for a redirect to a file (tested on 2.1.337).
 */
const AWS_READ = ['aws sts get-caller-identity', 'aws configure list-profiles'].map((c) => `Bash(${c}:*)`);

const READ_ONLY_TOOLS = [...BUILTIN_READ, ...SHELL_READ, ...AWS_READ, ...GARMIN_READ, ...JIRA_READ, ...N8N_READ, ...CODEBASE_READ];

/**
 * The project checks a code worker runs before it reports done (lint, type check, tests), plus `sleep` while it waits
 * on one. They were the most common Bash prompts the user answered. They run the project's own scripts, so they are only as
 * safe as those scripts; edits to scripts and tests still prompt. Claude Code splits compound commands, so
 * `pnpm test && rm x` still prompts for `rm x`.
 */
export const CHECK_COMMANDS = [
  ...['typecheck', 'lint', 'test'].flatMap((s) => [`pnpm ${s}`, `pnpm run ${s}`, `npm run ${s}`]),
  'npm test', 'tsc --noEmit', 'npx tsc --noEmit', 'pnpm exec tsc --noEmit', 'pnpm exec eslint', 'npx eslint',
  'uv run ruff check', 'uv run ruff format --check', 'uv run pytest', 'uv run mypy', 'ruff check', 'ruff format --check',
  'go test', 'go vet', 'make test', 'make lint', 'sleep',
].map((c) => `Bash(${c}*)`);

/** Archetypes that write and check code. */
const CODE_WORKERS: readonly string[] = ['coder', 'improver', 'quality'];

/**
 * Edits to the wiki's pages. `raw/` (source documents, never modified) is not included, and neither are deletes
 * (no edit tool deletes). The `//` prefix is Claude Code's syntax for an absolute path.
 */
const wikiEdits = (wikiDir: string) => [`Edit(/${wikiDir}/wiki/**)`, `Write(/${wikiDir}/wiki/**)`];

/** Archetypes whose job is writing wiki pages. Everything else still asks before it edits. */
const WIKI_WRITERS: readonly string[] = ['diary', 'sports'];

/**
 * Extra allow rules for one repo, from `allow/<repo folder name>.json` in the data folder (`{"allow": ["Bash(uv run x*)"]}`).
 * The file is the user's, outside the repo, so a repo cannot grant itself anything. A missing or broken file adds nothing.
 */
export function repoAllowRules(allowDir: string, repo: string): string[] {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(allowDir, `${path.basename(repo)}.json`), 'utf8')) as { allow?: unknown };
    return Array.isArray(raw.allow) ? raw.allow.filter((r): r is string => typeof r === 'string' && r.trim() !== '') : [];
  } catch {
    return [];
  }
}

/** What a worker that asks first may do without a prompt: the shared read-only set plus its archetype's extras. */
export function allowedToolsFor(archetype: string, wikiDir: string): string[] {
  return [
    ...READ_ONLY_TOOLS,
    ...(WIKI_WRITERS.includes(archetype) ? wikiEdits(wikiDir) : []),
    ...(CODE_WORKERS.includes(archetype) ? CHECK_COMMANDS : []),
  ];
}
