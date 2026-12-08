import { useEffect, useRef, type ReactNode } from 'react';
import { Terminal, type ILink } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { ARCHETYPES, type ChatMessage, type Session, type TermClientMessage, type UsageSummary } from '@ao/shared';
import { api } from '../api';
import { fmtUsage, fmtUsageFull, shortModel } from '../format';
import { STATUS_COLOR, css } from '../status';
import { BossChat } from './BossChat';
import { useSessionChat } from '../useSessionChat';

/** macOS editing keys mapped the way native terminals do (iTerm2 "Natural text editing").
 *  xterm.js sends nothing for Cmd+arrows, ignores Cmd on Backspace, and sends Esc+DEL for Option+Backspace,
 *  which Claude Code does not read as delete-word. Everything else falls through to xterm and the browser. */
const MAC_EDIT_KEYS: Record<string, string> = {
  'meta+ArrowLeft': '\x01', // Ctrl+A: start of line
  'meta+ArrowRight': '\x05', // Ctrl+E: end of line
  'meta+Backspace': '\x15', // Ctrl+U: delete to start of line
  'meta+Delete': '\x0b', // Ctrl+K: delete to end of line
  'alt+ArrowLeft': '\x1bb', // Esc b: word back
  'alt+ArrowRight': '\x1bf', // Esc f: word forward
  'alt+Backspace': '\x17', // Ctrl+W: delete previous word
  'shift+Enter': '\x1b\r', // Esc+Enter: new line in the prompt (what Claude Code's /terminal-setup configures)
};
const IS_MAC = /Mac/.test(navigator.userAgent);

/**
 * Puts text that tmux copied on the system clipboard. tmux sends it as OSC 52 when a mouse drag ends.
 * Write only: a request to read the clipboard ("?") is ignored, so nothing in the terminal can read it.
 * Pass it to `term.parser.registerOscHandler(52, …)`.
 */
function writeClipboard(data: string): boolean {
  const b64 = data.slice(data.indexOf(';') + 1);
  if (b64 === '?') return true;
  try {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    // Fails without page focus or a user gesture (Safari). Option+drag then still makes a selection for Cmd+C.
    void navigator.clipboard.writeText(new TextDecoder().decode(bytes)).catch(() => {});
  } catch {
    /* not base64 */
  }
  return true;
}

const URL_RE = /https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]}]/g;

/**
 * The http(s) links that touch buffer line `y` (1-based). A line that fills the whole width continues on the next one,
 * whether or not the terminal marked it as wrapped (tmux redraws lines itself), so a link is looked for in the joined
 * lines. Assumes one character per cell, which holds for URLs.
 */
function urlLinks(term: Terminal, y: number): ILink[] {
  const buf = term.buffer.active;
  const text = (n: number) => buf.getLine(n - 1)?.translateToString(true) ?? '';
  const full = (n: number) => text(n).length >= term.cols;
  let first = y;
  while (first > 1 && y - first < 10 && full(first - 1)) first--;
  let last = y;
  while (last - y < 10 && full(last) && buf.getLine(last)) last++;
  let joined = '';
  for (let n = first; n <= last; n++) joined += text(n).padEnd(term.cols);
  const cell = (i: number) => ({ x: (i % term.cols) + 1, y: first + Math.floor(i / term.cols) });
  return [...joined.matchAll(URL_RE)]
    .map((m) => ({
      range: { start: cell(m.index), end: cell(m.index + m[0].length - 1) },
      text: m[0],
      activate: (_e: MouseEvent, url: string) => { window.open(url, '_blank', 'noopener'); },
    }))
    .filter((l) => l.range.start.y <= y && y <= l.range.end.y);
}

/**
 * `shell` = the plain shell in the session's folder (the rail's Shell button) instead of the Claude terminal.
 * `focusKey`: while active, the terminal takes keyboard focus whenever this changes. Leave it out to never take focus.
 */
export function TerminalView({ id, active, focusKey, shell = false }: { id: string; active: boolean; focusKey?: number; shell?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);

  useEffect(() => {
    const el = ref.current!;
    const term = new Terminal({
      fontFamily: 'Menlo, Monaco, monospace', fontSize: 13, cursorBlink: true, scrollback: 5000,
      // tmux has the mouse in Claude sessions; Option+drag makes a browser selection instead, which Cmd+C copies.
      macOptionClickForcesSelection: true,
      theme: { background: '#0d1117', foreground: '#e6edf3' },
    });
    termRef.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    const visible = () => el.clientWidth > 0 && el.clientHeight > 0;
    if (visible()) fit.fit();
    // Attach at the measured size; a hidden tab attaches at a default and reports its real size once shown.
    const size = visible() ? `?cols=${term.cols}&rows=${term.rows}` : '';
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/${shell ? 'shell' : 'term'}/${id}${size}`);
    const send = (m: TermClientMessage) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
    let sent = '';
    // Report the size whenever it may have changed. Re-sending is cheap and recovers from a lost report
    // (a tab that was hidden or still connecting), which left the window at 120x32 with the input mid-panel.
    const resize = (force = false) => {
      if (!visible()) return;
      fit.fit();
      const key = `${term.cols}x${term.rows}`;
      if (!force && key === sent) return;
      if (ws.readyState !== WebSocket.OPEN) return;
      sent = key;
      send({ t: 'r', cols: term.cols, rows: term.rows });
    };
    ws.onopen = () => resize(true);
    ws.onmessage = (m) => term.write(m.data as string);
    ws.onclose = () => term.write('\r\n\x1b[90m[disconnected]\x1b[0m\r\n');
    term.onData((d) => send({ t: 'i', d }));
    term.parser.registerOscHandler(52, writeClipboard);
    // In the shell, http(s) links are clickable, also when they wrap over several lines.
    if (shell) {
      term.registerLinkProvider({
        provideLinks(y, done) {
          const links = urlLinks(term, y);
          done(links.length ? links : undefined);
        },
      });
    }
    term.attachCustomKeyEventHandler((e) => {
      if (!IS_MAC || e.type !== 'keydown' || e.ctrlKey) return true;
      const mods = [e.metaKey && 'meta', e.altKey && 'alt', e.shiftKey && 'shift'].filter(Boolean);
      if (mods.length !== 1) return true;
      const key = `${mods[0]}+${e.key}`;
      if (shell && key === 'shift+Enter') return true; // Esc+Enter is Claude's new line; a shell wants a plain Enter
      const seq = MAC_EDIT_KEYS[key];
      if (!seq) return true;
      e.preventDefault();
      send({ t: 'i', d: seq });
      return false;
    });
    term.textarea?.addEventListener('focus', () => resize(true));
    const obs = new ResizeObserver(() => resize());
    obs.observe(el);
    const tick = window.setInterval(() => resize(), 2000);
    return () => {
      window.clearInterval(tick);
      obs.disconnect();
      ws.close();
      term.dispose();
      termRef.current = null;
    };
  }, [id, shell]);

  useEffect(() => {
    if (active && focusKey !== undefined) termRef.current?.focus();
  }, [active, focusKey]);

  return <div className="term" ref={ref} style={{ display: active ? 'block' : 'none' }} />;
}

/** A worker's conversation as readable markdown, with an input box. The terminal stays one click away. */
function ReadView({ session, active, focusKey, onTerminal }: { session: Session; active: boolean; focusKey: number; onTerminal(): void }) {
  const messages = useSessionChat(session.id, active, session.lastEventAt);
  return (
    <div className="boss-pane" style={{ display: active ? 'flex' : 'none' }}>
      <BossChat
        boss={session} messages={messages} onTerminal={onTerminal} agentName={session.name}
        focusKey={active ? focusKey : undefined}
        onSend={(t) => api.send(session.id, t)}
        emptyHint="Nothing in this conversation yet. Type below, or open the terminal for slash commands and prompts."
      />
    </div>
  );
}

interface Props {
  sessions: Session[];
  openIds: string[];
  activeId: string | null;
  usage: UsageSummary | null;
  fullscreen: boolean;
  visible: boolean;
  /** The Boss tab is pinned first, cannot be closed, and shows a chat view by default. */
  bossId?: string;
  bossMessages: ChatMessage[];
  bossMode: 'chat' | 'terminal';
  onBossMode(m: 'chat' | 'terminal'): void;
  /** Context meter and New session / Compact controls, shown in the Boss tab. */
  bossBar: ReactNode;
  /** How worker tabs show: readable conversation or the real terminal. */
  workerView: 'read' | 'terminal';
  onWorkerView(v: 'read' | 'terminal'): void;
  /** Increased on every switch the user makes: the shown view then takes keyboard focus. */
  focusKey: number;
  onActivate(id: string): void;
  onRename(id: string): void;
  onCloseTab(id: string): void;
  onToggleFullscreen(): void;
  onHide(): void;
}

export function TerminalDock(p: Props) {
  const byId = new Map(p.sessions.map((s) => [s.id, s]));
  const active = p.activeId ? byId.get(p.activeId) : undefined;
  const u = active?.claudeSessionId ? p.usage?.sessions[active.claudeSessionId] : undefined;
  return (
    <div
      className={`dock ${p.fullscreen ? 'full' : ''}`}
      style={{ display: p.visible ? 'flex' : 'none' }}
    >
      <div className="tabs">
        {p.openIds.map((id) => {
          const s = byId.get(id);
          if (!s) return null;
          return (
            <div key={id} className={`tab ${id === p.activeId ? 'active' : ''} ${id === p.bossId ? 'boss' : ''}`} onClick={() => p.onActivate(id)} onDoubleClick={() => p.onRename(id)} title={`${s.cwd}${s.model ? `\nModel: ${s.model}` : ''}${s.permissionMode ? `\n${s.permissionMode === 'auto' ? 'Auto mode' : 'Asks first'}` : ''}\n(double-click to rename)`}>
              <span className={`dot ${s.status}`} style={{ background: css(STATUS_COLOR[s.status]) }} />
              <span className="tab-name">{id === p.bossId ? 'Boss' : s.name}</span>
              {id !== p.bossId && <span className="tab-arch" style={{ color: css(ARCHETYPES[s.archetype].color) }}>{ARCHETYPES[s.archetype].label}</span>}
              {id !== p.bossId && s.permissionMode === 'auto' && <span className="tab-auto" title="Auto mode: runs without permission prompts">auto</span>}
              {id !== p.bossId && <button className="x" onClick={(e) => { e.stopPropagation(); p.onCloseTab(id); }} title="Close tab">✕</button>}
            </div>
          );
        })}
        <span className="spacer" />
        <button className="ghost" onClick={p.onToggleFullscreen} title={p.fullscreen ? 'Exit full screen' : 'Full screen'}>
          {p.fullscreen ? '⤡' : '⤢'}
        </button>
        <button className="ghost" onClick={p.onHide} title="Hide terminal">»</button>
      </div>
      {active && (
        <div className="dock-meta">
          <span className="muted small">{active.cwd}</span>
          {active.id !== p.bossId && active.permissionMode && (
            <span className={`small perm ${active.permissionMode}`} title={active.permissionMode === 'auto' ? 'Runs without permission prompts' : 'Asks before acting; answer in the Inbox'}>
              {active.permissionMode === 'auto' ? 'auto mode' : 'asks first'}
            </span>
          )}
          {(active.model || active.archetype === 'boss') && (
            <span className={`small perm model ${/budget-capped/.test(active.model ?? '') ? 'capped' : ''}`} title={active.model ?? 'opus'}>
              {shortModel(active.archetype === 'boss' ? 'opus' : active.model!)}
            </span>
          )}
          {active.worktree && <span className="small wt-badge" title={`worktree of ${active.worktree.repo}`}>⑂ {active.worktree.branch}</span>}
          <span className="spacer" />
          {u && <span className="small usage-inline" title={fmtUsageFull(u)}>{fmtUsage(u)}</span>}
          {active.id === p.bossId ? null : (
            <>
              <button className="ghost small" title={`Open ${active.cwd} in VS Code`}
                onClick={() => void api.openEditor(active.id).catch((e: Error) => window.alert(e.message))}>
                VS Code
              </button>
              <button className="ghost small" onClick={() => p.onWorkerView(p.workerView === 'read' ? 'terminal' : 'read')}
                title={p.workerView === 'read' ? 'Show the real terminal (slash commands, prompts)' : 'Show the conversation as readable text'}>
                {p.workerView === 'read' ? 'Terminal' : 'Read'}
              </button>
              <button className="ghost small" onClick={() => void api.stop(active.id)}>Stop</button>
              <button className="ghost small" onClick={() => {
                p.onCloseTab(active.id);
                void api.remove(active.id).then((r) => {
                  if (r.keptWorktree) window.alert(`Worktree kept because it has uncommitted changes:\n${r.keptWorktree}`);
                });
              }}>Remove</button>
            </>
          )}
        </div>
      )}
      {active && active.id === p.bossId && p.bossBar}
      <div className="views">
        {p.openIds.filter((id) => byId.has(id)).map((id) =>
          id === p.bossId ? (
            <div key={id} className="boss-pane" style={{ display: id === p.activeId ? 'flex' : 'none' }}>
              {p.bossMode === 'chat'
                ? <BossChat key={byId.get(id)?.claudeSessionId ?? 'new'} boss={byId.get(id)} messages={p.bossMessages} onTerminal={() => p.onBossMode('terminal')}
                    focusKey={id === p.activeId ? p.focusKey : undefined} />
                : <TerminalView id={id} active={id === p.activeId} focusKey={p.focusKey} />}
            </div>
          ) : p.workerView === 'read'
            ? <ReadView key={`${id}:read`} session={byId.get(id)!} active={id === p.activeId} focusKey={p.focusKey} onTerminal={() => p.onWorkerView('terminal')} />
            : <TerminalView key={id} id={id} active={id === p.activeId} focusKey={p.focusKey} />,
        )}
      </div>
    </div>
  );
}
