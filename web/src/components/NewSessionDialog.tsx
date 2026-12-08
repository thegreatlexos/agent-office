import { useEffect, useState } from 'react';
import { ARCHETYPES, ARCHETYPE_IDS, LIVE_STATUSES, inferArchetype, type ArchetypeDef, type ArchetypeId, type ModelOption, type Session } from '@ao/shared';
import { api } from '../api';

interface Props {
  sessions: Session[];
  onClose(): void;
  onCreated(s: Session): void;
}

export function NewSessionDialog({ sessions, onClose, onCreated }: Props) {
  const [picked, setPicked] = useState<ArchetypeId | null>(null); // null = follow the folder
  const [cwd, setCwd] = useState('');
  const [name, setName] = useState('');
  const [worktreeChoice, setWorktreeChoice] = useState<boolean | null>(null);
  const [auto, setAuto] = useState(true); // you start it yourself, so your usual Claude default (auto mode)
  const [projects, setProjects] = useState<{ name: string; path: string }[]>([]);
  const [models, setModels] = useState<{ models: ModelOption[]; defaults: Record<ArchetypeId, string> } | null>(null);
  const [modelChoice, setModelChoice] = useState<string | null>(null); // null = the agent type's default
  const [error, setError] = useState('');

  useEffect(() => void api.projects().then(setProjects), []);
  useEffect(() => void api.models().then(setModels).catch(() => undefined), []);

  const inferred = inferArchetype(cwd || '~/x');
  const archetype = picked ?? inferred;
  const defaultCwd = (ARCHETYPES[archetype] as ArchetypeDef).defaultCwd;
  const folder = cwd || defaultCwd || '';
  // Another live session already works in this folder: a worktree avoids two agents editing one checkout.
  const busy = Boolean(folder) && sessions.some((s) => s.cwd === folder && LIVE_STATUSES.includes(s.status));
  const worktree = worktreeChoice ?? busy;
  const defaultModel = models?.defaults[archetype] ?? '';
  const model = modelChoice ?? defaultModel; // '' = the Claude default from your settings

  const submit = async () => {
    try {
      const s = await api.create({ archetype, name: name || undefined, cwd: cwd || undefined, worktree, permissionMode: auto ? 'auto' : 'manual', model });
      onCreated(s);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <h3>New session</h3>
        <label>Folder
          <input list="projects" value={cwd} placeholder={defaultCwd ?? '~/Repository/my-repo'} onChange={(e) => setCwd(e.target.value)} autoFocus />
          <datalist id="projects">{projects.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}</datalist>
        </label>
        <label>Archetype {picked === null && <span className="small">(auto from folder, change to overrule)</span>}
          <select value={archetype} onChange={(e) => setPicked(e.target.value as ArchetypeId)}>
            {ARCHETYPE_IDS.map((id) => <option key={id} value={id}>{ARCHETYPES[id].label} — {ARCHETYPES[id].blurb}</option>)}
          </select>
        </label>
        <div className="muted small">
          {ARCHETYPES[archetype].skills.length > 0 && <>Skills: {ARCHETYPES[archetype].skills.map((k) => `/${k}`).join(' ')}</>}
          {ARCHETYPES[archetype].mcps.length > 0 && <> · MCP: {ARCHETYPES[archetype].mcps.join(', ')}</>}
          {!ARCHETYPES[archetype].skills.length && !ARCHETYPES[archetype].mcps.length && 'No dedicated skills yet'}
        </div>
        {archetype !== 'boss' && (
          <label>Model {modelChoice === null && <span className="small">(default for {ARCHETYPES[archetype].label})</span>}
            <select value={model} onChange={(e) => setModelChoice(e.target.value)}>
              {(models?.models ?? []).map((m) => (
                <option key={m.id} value={m.id}>{m.label}{m.capped ? '' : ' (no budget cap)'}{m.id === defaultModel ? ' · default' : ''}</option>
              ))}
              <option value="">Claude default (your settings)</option>
            </select>
          </label>
        )}
        <label>Name (optional, otherwise named from the first prompt)
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={worktree} onChange={(e) => setWorktreeChoice(e.target.checked)} />
          <span>Own git worktree and branch {busy && <strong className="warn">(recommended: another session is active in this folder)</strong>}</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
          <span>Auto mode (no permission prompts). Off: it asks before acting, in the Inbox.</span>
        </label>
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button type="submit">Start</button>
        </div>
      </form>
    </div>
  );
}
