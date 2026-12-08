import type { AllowedKey, ArchetypeId, BossContext, ChatMessage, HistoryItem, ModelOption, PaneInfo, Session } from '@ao/shared';

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  // Fastify rejects a JSON content-type with an empty body (400), so only send the header when there is a body.
  const res = await fetch(path, { ...init, headers: init?.body ? { 'content-type': 'application/json' } : {} });
  // An empty or non-JSON body means the server is restarting (it reloads on code changes), not a broken request.
  const raw = await res.text();
  let body: (T & { error?: string }) | undefined;
  try {
    body = JSON.parse(raw) as T & { error?: string };
  } catch {
    throw new Error(res.ok ? 'The server is restarting; retrying…' : res.statusText || `Request failed (${res.status})`);
  }
  if (!res.ok) throw new Error(body.error ?? res.statusText);
  return body;
}

const post = (_path: string, body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export const api = {
  history: (limit = 40) => call<HistoryItem[]>(`/api/history?limit=${limit}`),
  search: (q: string) => call<HistoryItem[]>(`/api/search?q=${encodeURIComponent(q)}`),
  projects: () => call<{ name: string; path: string }[]>('/api/projects'),
  models: () => call<{ models: ModelOption[]; defaults: Record<ArchetypeId, string> }>('/api/models'),
  create: (b: { name?: string; archetype: ArchetypeId; cwd?: string; resumeId?: string; worktree?: boolean; permissionMode?: 'manual' | 'auto'; model?: string }) =>
    call<Session>('/api/sessions', post('', b)),
  dismiss: (id: string) => call<{ ok: true }>(`/api/sessions/${id}/dismiss`, { method: 'POST' }),
  stop: (id: string) => call<{ ok: true }>(`/api/sessions/${id}/stop`, { method: 'POST' }),
  openEditor: (id: string) => call<{ ok: true }>(`/api/sessions/${id}/open-editor`, { method: 'POST' }),
  remove: (id: string) => call<{ ok: true; keptWorktree?: string }>(`/api/sessions/${id}`, { method: 'DELETE' }),
  rename: (id: string, name: string) =>
    call<Session>(`/api/sessions/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  boss: () => call<Session>('/api/boss', { method: 'POST' }),
  bossSend: (text: string) => call<{ ok: true; id: string }>('/api/boss/send', post('', { text })),
  bossChat: () =>
    call<{ id: string | null; status: string | null; conversationId: string | null; context: BossContext; messages: ChatMessage[] }>('/api/boss/chat'),
  bossWrapup: () => call<{ ok: true }>('/api/boss/wrapup', { method: 'POST' }),
  bossCompact: () => call<{ ok: true }>('/api/boss/compact', { method: 'POST' }),
  bossReset: () => call<{ ok: true; id: string }>('/api/boss/reset', { method: 'POST' }),
  sessionChat: (id: string) => call<{ status: string; messages: ChatMessage[] }>(`/api/sessions/${id}/chat`),
  /** What a worker received ('in') or last wrote ('out') around time `at`, straight from its transcript. */
  exchange: (id: string, at: number, dir: 'in' | 'out') =>
    call<{ text: string | null }>(`/api/sessions/${id}/exchange?at=${at}&dir=${dir}`),
  pane: (id: string) => call<PaneInfo>(`/api/sessions/${id}/pane`),
  keys: (id: string, keys: AllowedKey[]) => call<{ ok: true }>(`/api/sessions/${id}/keys`, post('', { keys })),
  send: (id: string, text: string) => call<{ ok: true }>(`/api/sessions/${id}/send`, post('', { text })),
  /** Saves a file for a session's chat and returns its path on disk. */
  upload: async (id: string, file: Blob, name: string) => {
    const res = await fetch(`/api/sessions/${id}/upload?name=${encodeURIComponent(name)}`, {
      method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file,
    });
    const body = (await res.json().catch(() => ({}))) as { path?: string; error?: string; message?: string };
    if (!res.ok || !body.path) throw new Error(body.error ?? body.message ?? `Upload failed (${res.status})`);
    return body.path;
  },
};
