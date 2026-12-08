import { Fragment, useEffect, useState, type DragEvent, type ReactNode } from 'react';
import { CommandBar } from './components/CommandBar';
import { ErrorBoundary } from './components/ErrorBoundary';
import { NewSessionDialog } from './components/NewSessionDialog';
import { OfficeView } from './components/OfficeView';
import { Sidebar } from './components/Sidebar';
import { PanelStack } from './components/PanelStack';
import { Splitter } from './components/Splitter';
import { TerminalDock, TerminalView } from './components/TerminalDock';
import { usePanels } from './usePanels';
import { usePersisted } from './usePersisted';
import { useSessions } from './useSessions';
import { useAlerts } from './useAlerts';
import { BossBar, type WrapPhase } from './components/BossBar';
import { useBossChat } from './useBossChat';
import { useUsage } from './useUsage';
import { api } from './api';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** The map never gets narrower than this when the window shrinks; the dock gives way first. */
const MIN_OFFICE = 320;

function useWindowWidth(): number {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return w;
}

type PaneId = 'sessions' | 'office' | 'dock';
const DEFAULT_ORDER: PaneId[] = ['sessions', 'office', 'dock'];
const PANE_LABEL: Record<PaneId, string> = { sessions: 'sessions', office: 'office map', dock: 'terminals' };
const validOrder = (o: unknown): o is PaneId[] =>
  Array.isArray(o) && o.length === 3 && DEFAULT_ORDER.every((id) => o.includes(id));

export function App() {
  const { sessions, connected, loaded } = useSessions();
  const usage = useUsage();
  const initial = new URLSearchParams(location.search).get('session');
  const [openIds, setOpenIds] = useState<string[]>(initial ? [initial] : []);
  const [activeId, setActiveId] = useState<string | null>(initial);
  // Increased on every switch the user makes: the view that is shown then takes keyboard focus.
  const [focusKey, setFocusKey] = useState(0);
  const [bossOnly, setBossOnly] = usePersisted('ao.bossOnly', false);
  const [bossMode, setBossMode] = usePersisted<'chat' | 'terminal'>('ao.bossMode', 'chat');
  const [bossPhase, setBossPhase] = usePersisted<WrapPhase>('ao.bossWrap', 'none');
  const [workerView, setWorkerView] = usePersisted<'read' | 'terminal'>('ao.workerView', 'read');
  const [panelOpen, setPanelOpen] = useState(Boolean(initial) || bossOnly);
  const [fullscreen, setFullscreen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [sidebarW, setSidebarW] = usePersisted('ao.sidebarW', 300);
  const [collapsed, setCollapsed] = usePersisted('ao.sidebarCollapsed', false);
  const [termW, setTermW] = usePersisted('ao.termW', 720);
  // The right-hand pane: map and Shell, each shown or minimized. With both minimized it is a rail and the dock gets the width.
  const panels = usePanels();
  const [paneW, setPaneW] = usePersisted('ao.paneW', 480); // its width while the map is minimized but the Shell is shown
  const winW = useWindowWidth();
  // The saved widths come from whichever screen they were set on. On a smaller screen (laptop after an external
  // monitor) cap them to what fits, keeping the map at least MIN_OFFICE wide; the saved values stay for the big screen.
  const sideShown = collapsed ? 40 : Math.min(sidebarW, Math.max(200, winW * 0.3));
  const dockShown = Math.max(320, Math.min(termW, winW - sideShown - MIN_OFFICE - 16));
  const railPaneW = (saved: number) => Math.max(280, Math.min(saved, winW - sideShown - 360)); // the dock keeps at least 320
  const [savedOrder, setPaneOrder] = usePersisted<PaneId[]>('ao.paneOrder', DEFAULT_ORDER);
  const paneOrder = validOrder(savedOrder) ? savedOrder : DEFAULT_ORDER;
  const [dragPane, setDragPane] = useState<PaneId | null>(null);
  const [dropPane, setDropPane] = useState<PaneId | null>(null);

  // Tabs and the active tab are derived, so removed sessions disappear without syncing state in effects.
  const boss = sessions.find((s) => s.archetype === 'boss');
  const liveIds = new Set(sessions.map((s) => s.id));
  const others = (loaded ? openIds.filter((id) => liveIds.has(id)) : openIds).filter((id) => id !== boss?.id);
  const tabs = boss ? [boss.id, ...others] : others; // the Boss tab is pinned first
  const active = activeId && tabs.includes(activeId) ? activeId : (others[others.length - 1] ?? boss?.id ?? null);

  const rename = (id: string) => {
    const cur = sessions.find((s) => s.id === id);
    const next = window.prompt('Rename session', cur?.name ?? '')?.trim();
    if (next) void api.rename(id, next);
  };

  const open = (id: string) => {
    if (id === 'boss') {
      // The goat at the Boss desk: open the Boss tab, starting the Boss first if needed.
      if (boss) open(boss.id);
      else void api.boss().then((b) => open(b.id));
      return;
    }
    setOpenIds((p) => (p.includes(id) ? p : [...p, id]));
    setActiveId(id);
    setPanelOpen(true);
    setFocusKey((k) => k + 1);
  };

  const closeTab = (id: string) => {
    if (id === boss?.id) return;
    const idx = others.indexOf(id);
    const next = others.filter((x) => x !== id);
    setOpenIds(next);
    if (active === id) setActiveId(next[Math.min(idx, next.length - 1)] ?? boss?.id ?? null);
  };

  const alerts = useAlerts(sessions, loaded, open, panelOpen ? active : null);
  const panelShowsBossChat = panelOpen && active === boss?.id && bossMode === 'chat';
  const { messages: bossMessages, context: bossContext, baselineId } = useBossChat(Boolean(boss), panelOpen && active === boss?.id);

  const dockVisible = panelOpen && tabs.length > 0;
  const isFullscreen = fullscreen && dockVisible;
  const shellId = active && active !== boss?.id ? active : undefined; // the Boss gets no shell
  const needsYou = sessions.filter((s) => s.status === 'question').length;
  // Which panels show. Minimizing everything only makes sense when the dock is there to take the freed width.
  const shellOpen = panels.open.shell;
  const mapOpen = panels.open.map || (!dockVisible && !shellOpen);
  const railMode = dockVisible && !mapOpen && !shellOpen;
  const fixedPane = dockVisible && !mapOpen; // the dock fills the space; the pane is a rail or has a width of its own
  const panelShown = { map: mapOpen, shell: shellOpen };
  const alone = mapOpen !== shellOpen ? (mapOpen ? 'map' : 'shell') : undefined;
  // ---- movable panes: drag a pane's grip onto another pane to swap them; double-click a grip to reset.
  const swapPanes = (from: PaneId, to: PaneId) => {
    const next = [...paneOrder];
    const i = next.indexOf(from), j = next.indexOf(to);
    [next[i], next[j]] = [next[j]!, next[i]!];
    setPaneOrder(next);
  };
  const laidOut: Record<PaneId, boolean> = { sessions: true, office: true, dock: dockVisible && !isFullscreen };
  const sizers: Partial<Record<PaneId, { set: (f: (w: number) => number) => void; min: number; max: number }>> = {
    ...(collapsed ? {} : { sessions: { set: setSidebarW, min: 200, max: 520 } }),
    // Drag from the width on screen, not the saved one, or a capped dock would not move until the drag passed the cap.
    // With the map minimized the dock fills the space, so it has no width to drag.
    ...(fixedPane ? {} : { dock: { set: (f: (w: number) => number) => setTermW((w) => f(Math.min(w, dockShown))), min: 360, max: winW - 420 } }),
    // With the map minimized, the Shell pane has a width of its own; the bare rail does not.
    ...(fixedPane && !railMode ? { office: { set: (f: (w: number) => number) => setPaneW((w) => f(railPaneW(w))), min: 280, max: winW - sideShown - 360 } } : {}),
  };
  const splitter = (left: PaneId, right: PaneId) => {
    const l = sizers[left], r = sizers[right];
    if ((left === 'sessions' || right === 'sessions') && collapsed) return null;
    if (!l && !r) return null;
    return (
      <Splitter onDrag={(dx) => {
        if (l) l.set((w) => clamp(w + dx, l.min, l.max));
        else r!.set((w) => clamp(w - dx, r!.min, r!.max));
      }} />
    );
  };
  const dropHandlers = (id: PaneId) => ({
    onDragOver: (e: DragEvent) => {
      if (!dragPane || dragPane === id) return;
      e.preventDefault();
      setDropPane(id);
    },
    onDragLeave: () => setDropPane((p) => (p === id ? null : p)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      if (dragPane && dragPane !== id) swapPanes(dragPane, id);
      setDragPane(null);
      setDropPane(null);
    },
  });
  const grip = (id: PaneId) => (
    <div
      className="pane-grip"
      draggable
      title={`Drag to move the ${PANE_LABEL[id]} pane onto another pane. Double-click to reset the layout.`}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', id);
        e.dataTransfer.effectAllowed = 'move';
        setDragPane(id);
      }}
      onDragEnd={() => {
        setDragPane(null);
        setDropPane(null);
      }}
      onDoubleClick={() => setPaneOrder(DEFAULT_ORDER)}
    />
  );

  const content: Record<PaneId, ReactNode> = {
    sessions: collapsed ? (
      <div className="rail">
        <button className="ghost" onClick={() => setCollapsed(false)} title="Expand sidebar">»</button>
        {needsYou > 0 && <span className="rail-badge" title="Sessions waiting for you">{needsYou}</span>}
      </div>
    ) : (
      <Sidebar
        sessions={sessions} selectedId={active} connected={connected} usage={usage} alerts={alerts}
        bossOnly={bossOnly} onBossOnly={setBossOnly} onOpenBoss={() => open('boss')}
        onSelect={open} onRename={rename} onNew={() => setCreating(true)} onCollapse={() => setCollapsed(true)}
      />
    ),
    office: (
      <>
      {railMode && (
        <div className="map-min-row">
          <div className="rail rail-map">
            <button className="ghost rail-btn" disabled={!shellId} onClick={() => panels.only('shell')}
              title={shellId ? 'A plain shell in this session\'s folder' : 'Select a worker session first (the Boss has no shell)'}>Shell</button>
            <button className="ghost rail-btn" onClick={() => panels.only('map')} title="Show the map">Map</button>
          </div>
        </div>
      )}
      <PanelStack
        hidden={railMode}
        order={['map', 'shell']}
        open={panelShown} sizes={panels.sizes} alone={alone}
        shellLabel={shellId ? (sessions.find((s) => s.id === shellId)?.name ?? '') : 'select a worker session'}
        onOpen={panels.set}
        onEnlarge={panels.enlarge} onResize={panels.resize}
        map={
          <>
            <ErrorBoundary label="office view">
              <OfficeView
                sessions={sessions} selectedId={active} onSelect={open}
                paused={!mapOpen} onMinimize={dockVisible ? () => panels.set('map', false) : undefined}
              />
            </ErrorBoundary>
            <CommandBar
              messages={bossMessages}
              baselineId={baselineId}
              chatVisible={panelShowsBossChat}
              onSent={() => {
                setBossMode('chat');
                if (boss) open(boss.id);
              }}
              onOpenBoss={() => {
                setBossMode('chat');
                open('boss');
              }}
            />
            {!dockVisible && tabs.length > 0 && (
              <button className="dock-reopen" onClick={() => setPanelOpen(true)} title="Show Boss and terminals">« Boss{others.length ? ` +${others.length}` : ''}</button>
            )}
          </>
        }
        shell={shellId
          ? <TerminalView key={shellId} id={shellId} shell active />
          : <div className="panel-hint muted small">Select a worker session to get a shell in its folder.</div>}
      />
      </>
    ),
    dock: (
      <TerminalDock
        sessions={sessions} openIds={tabs} activeId={active} usage={usage}
        fullscreen={isFullscreen} visible={dockVisible}
        bossId={boss?.id} bossMessages={bossMessages} bossMode={bossMode} onBossMode={setBossMode}
        workerView={workerView} onWorkerView={setWorkerView}
        bossBar={boss && (
          <BossBar
            boss={boss} context={bossContext} messages={bossMessages}
            phase={bossPhase} onPhase={setBossPhase} mode={bossMode} onMode={setBossMode}
          />
        )}
        focusKey={focusKey}
        onActivate={(id) => { setActiveId(id); setFocusKey((k) => k + 1); }} onRename={rename} onCloseTab={closeTab}
        onToggleFullscreen={() => setFullscreen((f) => !f)} onHide={() => { setPanelOpen(false); setFullscreen(false); }}
      />
    ),
  };
  const paneStyle = (id: PaneId) =>
    id === 'sessions' ? { flex: `0 0 ${sideShown}px` }
      : id === 'dock' ? { flex: fixedPane && !isFullscreen ? '1 1 0' : `0 0 ${isFullscreen ? 0 : dockShown}px`, minWidth: 0, display: dockVisible ? 'flex' : 'none' }
        : fixedPane ? { flex: `0 0 ${railMode ? 40 : railPaneW(paneW)}px` } : { flex: '1 1 0', minWidth: 0 };
  const shown = paneOrder.filter((id) => laidOut[id]);

  return (
    <div className={`app ${dragPane ? 'pane-dragging' : ''}`}>
      {paneOrder.map((id) => {
        const k = shown.indexOf(id);
        const prev = k > 0 ? shown[k - 1] : undefined;
        return (
          <Fragment key={id}>
            {prev && splitter(prev, id)}
            <div className={`pane pane-${id} ${dropPane === id ? 'drop' : ''}`} style={paneStyle(id)} data-label={PANE_LABEL[dragPane ?? id]} {...dropHandlers(id)}>
              {grip(id)}
              {content[id]}
            </div>
          </Fragment>
        );
      })}
      {creating && (
        <NewSessionDialog
          sessions={sessions}
          onClose={() => setCreating(false)}
          onCreated={(s) => {
            setCreating(false);
            open(s.id);
          }}
        />
      )}
    </div>
  );
}
