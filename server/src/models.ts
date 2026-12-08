import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ARCHETYPES, type ArchetypeDef, type ArchetypeId, type ModelOption } from '@ao/shared';
import { DATA_DIR } from './config';

const SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');
const OVERRIDES = path.join(DATA_DIR, 'models.json');

/** Direct models (no router, no budget cap), as Claude Code's own aliases. */
const DIRECT: ModelOption[] = [
  { id: 'opus', label: 'Opus (direct)', description: 'Claude Opus, no router, no budget cap', capped: false },
  { id: 'sonnet', label: 'Sonnet (direct)', description: 'Claude Sonnet, no router, no budget cap', capped: false },
  { id: 'haiku', label: 'Haiku (direct)', description: 'Claude Haiku, no router, no budget cap', capped: false },
];

let cache: { mtime: number; models: ModelOption[] } | undefined;

/** The routers in the user's Claude model picker (~/.claude/settings.json `modelPicker`), then the direct models. */
export function availableModels(): ModelOption[] {
  const mtime = fs.statSync(SETTINGS, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (cache?.mtime === mtime) return cache.models;
  let routers: ModelOption[] = [];
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')) as { modelPicker?: { options?: { model?: unknown; label?: unknown; description?: unknown }[] } };
    routers = (raw.modelPicker?.options ?? [])
      .filter((o) => typeof o.model === 'string' && /^[\w.[\]-]+$/.test(o.model))
      .map((o) => ({
        id: o.model as string, label: typeof o.label === 'string' ? o.label : (o.model as string),
        description: typeof o.description === 'string' ? o.description : undefined, capped: /budget-capped/.test(o.model as string),
      }));
  } catch {
    /* no settings: direct models only */
  }
  cache = { mtime, models: [...routers, ...DIRECT] };
  return cache.models;
}

export const findModel = (id: string) => availableModels().find((m) => m.id === id);

/** Default model per agent type: ~/.agent-office/models.json overrides the built-in table. The Boss is always Opus. */
export function defaultModel(archetype: ArchetypeId): string | undefined {
  if (archetype === 'boss') return 'opus';
  try {
    const overrides = JSON.parse(fs.readFileSync(OVERRIDES, 'utf8')) as Record<string, string>;
    if (typeof overrides[archetype] === 'string') return overrides[archetype] || undefined;
  } catch {
    /* no overrides */
  }
  return (ARCHETYPES[archetype] as ArchetypeDef).model;
}

export const defaultModels = () =>
  Object.fromEntries((Object.keys(ARCHETYPES) as ArchetypeId[]).map((a) => [a, defaultModel(a) ?? ''])) as Record<ArchetypeId, string>;
