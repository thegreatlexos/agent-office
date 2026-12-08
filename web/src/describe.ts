import type { PendingTool, Session } from '@ao/shared';

export type Risk = 'reads' | 'changes files' | 'deletes' | 'external' | 'runs code';

export interface Described {
  /** "wants to edit training-log.md" (the agent name goes in front). */
  action: string;
  /** One line that names the exact thing: a file, a command's purpose, an id. */
  object?: string;
  risk?: Risk;
}

const base = (p: unknown) => (typeof p === 'string' ? p.split('/').pop() : undefined);
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const SERVER_NAME: Record<string, string> = { garmin: 'Garmin', jira: 'Jira', slack: 'Slack', n8n: 'n8n', hubspot: 'HubSpot' };

/** Words that mark a shell command as destructive, as a change, or as reaching out. */
function bashRisk(cmd: string): Risk {
  if (/\b(rm|rmdir|unlink|shred)\b|git\s+(reset|clean|push\s+-f|branch\s+-D)|\bdrop\s+table\b|-delete\b/i.test(cmd)) return 'deletes';
  if (/\b(curl|wget|ssh|scp|git\s+push|gh\s+(pr|issue|release))\b/.test(cmd)) return 'external';
  if (/\bsed\s+-i|>>?|\btee\b|\bmv\b|\bcp\b|\bmkdir\b|\btouch\b|\bchmod\b|git\s+(commit|checkout|merge|rebase)/.test(cmd)) return 'changes files';
  return 'runs code';
}

/** Short ids and names from MCP arguments, so "delete workout" becomes "delete workout · id 1749624927". */
function keyFields(input: Record<string, unknown>): string | undefined {
  const keys = ['workout_name', 'name', 'title', 'summary', 'issueKey', 'workout_id', 'scheduled_workout_id', 'activity_id', 'calendar_date', 'date', 'jql'];
  const parts = keys.filter((k) => input[k] !== undefined && typeof input[k] !== 'object').map((k) => `${k.replace(/_/g, ' ')} ${String(input[k]).slice(0, 60)}`);
  const lists = Object.entries(input).filter(([, v]) => Array.isArray(v)).map(([k, v]) => `${(v as unknown[]).length} ${k.replace(/_/g, ' ')}`);
  return [...parts.slice(0, 3), ...lists.slice(0, 1)].join(' · ') || undefined;
}

export function describeCall(call: PendingTool): Described {
  const { tool, input } = call;
  switch (tool) {
    case 'Bash': return { action: 'wants to run a command', object: str(input.description) ?? str(input.command)?.slice(0, 120), risk: bashRisk(str(input.command) ?? '') };
    case 'Edit': case 'MultiEdit': return { action: `wants to edit ${base(input.file_path) ?? 'a file'}`, object: str(input.file_path), risk: 'changes files' };
    case 'Write': return { action: `wants to write ${base(input.file_path) ?? 'a file'}`, object: str(input.file_path), risk: 'changes files' };
    case 'NotebookEdit': return { action: `wants to edit ${base(input.notebook_path) ?? 'a notebook'}`, risk: 'changes files' };
    case 'WebFetch': return { action: 'wants to open a web page', object: str(input.url), risk: 'reads' };
    case 'WebSearch': return { action: 'wants to search the web', object: str(input.query), risk: 'reads' };
    case 'Read': case 'Grep': case 'Glob': return { action: `wants to ${tool === 'Read' ? 'read' : 'search'} files`, object: str(input.file_path) ?? str(input.pattern), risk: 'reads' };
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (mcp) {
    const server = SERVER_NAME[mcp[1]!] ?? mcp[1]!;
    const words = mcp[2]!.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
    const risk: Risk = /^(get|list|count|search|lookup|fetch|read|query)\b/.test(words) ? 'reads'
      : /\b(delete|remove|unschedule|archive|cancel)\b/.test(words) ? 'deletes' : 'external';
    return { action: `wants to ${words} in ${server}`, object: keyFields(input), risk };
  }
  return { action: `wants to use ${tool}`, risk: 'runs code' };
}

/** The headline for a waiting session: from its tool call when known, else from what Claude printed. */
export function describeWaiting(s: Session, call: PendingTool | undefined): Described {
  if (s.activity === 'Trust this folder?') return { action: 'asks you to trust its folder', object: s.cwd, risk: 'runs code' };
  if (call?.tool === 'AskUserQuestion') {
    const q = Array.isArray(call.input.questions) ? (call.input.questions[0] as { question?: string } | undefined)?.question : undefined;
    return { action: 'asks you to choose', object: q };
  }
  if (call) return describeCall(call);
  const tool = /permission to use ([\w:.-]+)/i.exec(s.activity)?.[1];
  return { action: tool ? `wants permission to use ${tool}` : 'needs your permission', object: undefined };
}

export const RISK_CLASS: Record<Risk, string> = {
  reads: 'risk-read', 'changes files': 'risk-change', deletes: 'risk-delete', external: 'risk-external', 'runs code': 'risk-code',
};
