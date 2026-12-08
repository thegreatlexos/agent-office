import { Fragment, useEffect, useState } from 'react';
import { ARCHETYPES, LIVE_STATUSES, MAX_BOSS_SESSIONS, inferArchetype, freshInput, type AutonomySummary, type HistoryItem, type Session, type SessionStatus, type UsageSummary } from '@ao/shared';
import { api } from '../api';
import { autonomyShare, fmtDuration, fmtTok, projectOf, shownTokens } from '../format';
import { STATUS_COLOR, STATUS_LABEL, css } from '../status';
import type { Alerts } from '../useAlerts';
import { useNow } from '../useNow';
import { usePersisted } from '../usePersisted';
import { usePolled } from '../usePolled';
import { useListPrefs, type ListPrefs } from '../useListPrefs';
import { Highlight, SessionRow } from './SessionRow';
import { Switch } from './Switch';

const NEEDS_YOU: SessionStatus[] = ['question', 'error'];
/** Rows History shows before "Show all". */
const HISTORY_SHOWN = 8;
const GROUPS: { title: string; statuses: SessionStatus[]; byProject?: boolean }[] = [
  { title: 'Needs you', statuses: NEEDS_YOU },
  { title: 'Working', statuses: ['working'], byProject: true },
  { title: 'Ready', statuses: ['idle'], byProject: true },
  { title: 'History', statuses: ['stale', 'ended'] },
];

/** Splits `items` by project, keeping their order: projects in order of first appearance. */
function groupByProject(items: Session[]): { project: string; items: Session[] }[] {
  const groups = new Map<string, Session[]>();
  for (const s of items) {
    const p = projectOf(s);
    groups.set(p, [...(groups.get(p) ?? []), s]);
  }
  return [...groups].map(([project, list]) => ({ project, items: list }));
}

/** The one line at the top: how many workers need you, work and are ready, and how much of their time they ran on their own. */
function Summary({ workers, autonomy }: { workers: Session[]; autonomy: AutonomySummary | null }) {
  const count = (statuses: SessionStatus[]) => workers.filter((w) => statuses.includes(w.status)).length;
  const needs = count(NEEDS_YOU);
  const today = autonomy && autonomyShare(autonomy.today);
  const week = autonomy && autonomyShare(autonomy.d7);
  const tip = autonomy
    ? `Worker time today: ${fmtDuration(autonomy.today.workingMs)} working, ${fmtDuration(autonomy.today.waitingMs)} waiting on you.\nLast 7 days: ${fmtDuration(autonomy.d7.workingMs)} working, ${fmtDuration(autonomy.d7.waitingMs)} waiting.\nCounted while Agent Office runs. The Boss is not counted.`
    : '';
  return (
    <div className="summary">
      <div className="summary-line">
        <span className={needs ? 'needs' : ''}><strong>{needs}</strong> need{needs === 1 ? 's' : ''} you</span>
        <span className="sep">·</span><span><strong>{count(['working'])}</strong> working</span>
        <span className="sep">·</span><span><strong>{count(['idle'])}</strong> ready</span>
      </div>
      {autonomy && (
        <div className="summary-auto" title={tip}>
          {today ? <>On their own <strong>{today}</strong> today</> : 'No worker time yet today'}
          {week && <span className="muted"> · {week} over 7 days</span>}
        </div>
      )}
    </div>
  );
}

interface Props {
  sessions: Session[];
  selectedId: string | null;
  connected: boolean;
  usage: UsageSummary | null;
  alerts: Alerts;
  bossOnly: boolean;
  onBossOnly(v: boolean): void;
  onOpenBoss(): void;
  onSelect(id: string): void;
  onRename(id: string): void;
  onNew(): void;
  onCollapse(): void;
}

/** Hidden-count / show-hidden / reset-order controls shown in a group header. */
function ListTools({ prefs, hiddenCount }: { prefs: ListPrefs; hiddenCount: number }) {
  return (
    <span className="list-tools">
      {hiddenCount > 0 && (
        <button className="link" onClick={() => (prefs.showHidden ? prefs.unhideAll() : prefs.setShowHidden(true))}
          title={prefs.showHidden ? 'Put all hidden items back' : 'Show the hidden items'}>
          {prefs.showHidden ? 'unhide all' : `${hiddenCount} hidden`}
        </button>
      )}
      {prefs.custom && <button className="link" onClick={prefs.resetOrder} title="Back to newest first">reset order</button>}
    </span>
  );
}

export function Sidebar({ sessions, selectedId, connected, usage, alerts, bossOnly, onBossOnly, onOpenBoss, onSelect, onRename, onNew, onCollapse }: Props) {
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [showUsage, setShowUsage] = useState(false);
  const [showAlerts, setShowAlerts] = usePersisted('ao.alertsOpen', true);
  const [query, setQuery] = useState('');
  const [showWorkers, setShowWorkers] = useState(false);
  const [allHistory, setAllHistory] = useState(false);
  const readyPrefs = useListPrefs('ready');
  const endedPrefs = useListPrefs('ended');
  const historyPrefs = useListPrefs('history');
  const [found, setFound] = useState<{ q: string; items: HistoryItem[] } | null>(null);
  // Ages in the Ready rows ("Ready · 42 min") move on without a session event.
  const now = useNow(60_000);
  const autonomy = usePolled<AutonomySummary>('/api/autonomy', 60_000);

  const q = query.trim();
  const searching = q.length > 0;

  // The history list is only fetched when it is shown or searched.
  useEffect(() => {
    if (showHistory || searching) void api.history(300).then(setHistory);
  }, [showHistory, searching]);

  // Debounced full-text search over conversation content.
  useEffect(() => {
    if (q.length < 2) return;
    let alive = true;
    const t = window.setTimeout(() => {
      void api.search(q).then((items) => alive && setFound({ q, items })).catch(() => alive && setFound({ q, items: [] }));
    }, 250);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [q]);

  const known = new Set(sessions.map((s) => s.claudeSessionId));
  const resume = async (h: HistoryItem) => {
    const s = await api.create({ archetype: inferArchetype(h.cwd), cwd: h.cwd, resumeId: h.claudeSessionId, name: h.cwd.split('/').pop() });
    onSelect(s.id);
  };

  const boss = sessions.find((s) => s.archetype === 'boss');
  const workers = sessions.filter((s) => s.archetype !== 'boss');
  // The same count the server checks before the Boss may start another session.
  const bossLive = boss ? workers.filter((s) => s.spawnedBy === boss.id && LIVE_STATUSES.includes(s.status)) : [];
  const liveLevel = bossLive.length >= MAX_BOSS_SESSIONS ? 'full' : bossLive.length >= MAX_BOSS_SESSIONS - 1 ? 'near' : '';
  // A loop's Reviewer shows under its live Coder, as one task, also when it needs the user: its card holds the decision.
  const loopCoders = new Map(workers.filter((w) => w.loop?.role === 'coder' && LIVE_STATUSES.includes(w.status)).map((w) => [w.loop!.id, w]));
  const nestedUnder = (s: Session) =>
    !searching && s.loop?.role === 'reviewer' ? loopCoders.get(s.loop.id) : undefined;
  const reviewersOf = (coder: Session) => workers.filter((r) => nestedUnder(r)?.id === coder.id);
  const lq = q.toLowerCase();
  const matches = (s: Session) =>
    !searching || [s.name, s.cwd, s.activity, s.lastPrompt ?? '', ARCHETYPES[s.archetype].label].some((f) => f.toLowerCase().includes(lq));
  const historyItems = history
    .filter((h) => !known.has(h.claudeSessionId))
    .filter((h) => !searching || `${h.title} ${h.cwd}`.toLowerCase().includes(lq));
  const historyArranged = historyPrefs.arrange(historyItems, (h) => h.claudeSessionId);
  const titleIds = new Set(historyItems.map((h) => h.claudeSessionId));
  const contentItems = (found && found.q === q ? found.items : []).filter((h) => !known.has(h.claudeSessionId) && !titleIds.has(h.claudeSessionId));
  const searchPending = q.length >= 2 && found?.q !== q;

  return (
    <aside className="sidebar">
      <header>
        <h1>Agent Office</h1>
        <span className={connected ? 'conn on' : 'conn'} title={connected ? 'Connected' : 'Reconnecting…'} />
        {boss && (
          <span className={`live-chip ${liveLevel}`}
            title={`Live sessions the Boss started: ${bossLive.length} of its limit of ${MAX_BOSS_SESSIONS}${bossLive.length ? `\n${bossLive.map((s) => `${s.name} (${s.status})`).join('\n')}` : ''}`}>
            Live {bossLive.length}/{MAX_BOSS_SESSIONS}
          </span>
        )}
        <button onClick={onNew}>+ New</button>
        <button className="ghost" onClick={onCollapse} title="Collapse sidebar">«</button>
      </header>
      <Summary workers={workers} autonomy={autonomy} />
      {usage && (
        <div className="usage">
          <div className="usage-row" onClick={() => setShowUsage((v) => !v)}>
            <span>Today <strong>{fmtTok(shownTokens(usage.windows.today))}</strong> tok</span>
            <span className="muted">5h {fmtTok(shownTokens(usage.windows.h5))}</span>
            <span className="muted">{showUsage ? '▾' : '▸'}</span>
          </div>
          {showUsage && (
            <table>
              <thead><tr><th /><th>in</th><th>out</th></tr></thead>
              <tbody>
                {(['h5', 'today', 'd7', 'd30'] as const).map((k) => (
                  <tr key={k}>
                    <td>{{ h5: '5h', today: 'Today', d7: '7 days', d30: '30 days' }[k]}</td>
                    <td>{fmtTok(freshInput(usage.windows[k]))}</td>
                    <td>{fmtTok(usage.windows[k].output)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {showUsage && <div className="muted small usage-note">billable tokens of all Claude Code sessions, subagents included: input (uncached + cache writes) and output. Cache reads not counted{usage.scanning ? ' (scanning…)' : ''}</div>}
        </div>
      )}
      <div className="alerts">
        <div className="alerts-head" onClick={() => setShowAlerts((v) => !v)} title={showAlerts ? 'Fold the alert settings' : 'Show the alert settings'}>
          <span className="muted small">Alerts</span>
          {!showAlerts && alerts.permission === 'denied' && <span className="small warn">pop-ups blocked</span>}
          <span className="muted">{showAlerts ? '▾' : '▸'}</span>
        </div>
        {showAlerts && <div className="small alerts-status">
          {alerts.permission === 'default' && <button className="ghost small" onClick={alerts.enable}>Enable pop-ups</button>}
          {alerts.permission === 'granted' && <span className="ok" title="Shown unless you are looking at that very session">Pop-ups on</span>}
          {alerts.permission === 'denied' && <span className="warn">Pop-ups blocked in the browser: click the lock next to the address, allow Notifications</span>}
          {alerts.permission === 'unsupported' && <span className="warn">This browser or address cannot show pop-ups (needs https or localhost)</span>}
        </div>}
        {showAlerts && <div className="alerts-grid small">
          <span /><span className="muted">Sound</span><span className="muted">Pop-up</span>
          {([['needs', 'Needs you'], ['done', 'Done']] as const).map(([ev, name]) => (
            <Fragment key={ev}>
              <span>{name}</span>
              <Switch on={alerts.prefs[ev].sound} onChange={(v) => alerts.setPref(ev, 'sound', v)} label="" title={`Chime when a session ${ev === 'needs' ? 'needs you' : 'finishes a turn'}`} />
              <Switch on={alerts.prefs[ev].popup} onChange={(v) => alerts.setPref(ev, 'popup', v)} label="" title={`Desktop pop-up when a session ${ev === 'needs' ? 'needs you' : 'finishes a turn'}`} />
            </Fragment>
          ))}
        </div>}
      </div>
      <div className="search">
        <input
          value={query}
          placeholder="Search sessions and past conversations"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
        />
        {searching && <button className="ghost small" onClick={() => setQuery('')} title="Clear (Esc)">✕</button>}
      </div>
      {boss && (
        <div className={`row boss-row ${boss.id === selectedId ? 'sel' : ''}`} onClick={onOpenBoss}>
          <span className={`dot ${boss.status}`} style={{ background: css(STATUS_COLOR[boss.status]) }} title={STATUS_LABEL[boss.status]} />
          <div className="row-main">
            <div className="row-title">Boss</div>
            <div className="row-sub">{boss.activity}</div>
          </div>
          <span onClick={(e) => e.stopPropagation()}>
            <Switch on={bossOnly} onChange={onBossOnly} label="Boss only" title="Collapse the workers in this list and talk to the Boss" />
          </span>
        </div>
      )}
      <div className="groups">
        {bossOnly && !searching && !showWorkers && (
          <div className="workers-summary" onClick={() => setShowWorkers(true)}>
            Show the <strong>{workers.length}</strong> workers
          </div>
        )}
        {(!bossOnly || searching || showWorkers) && GROUPS.map((g) => {
          const all = workers.filter((s) => g.statuses.includes(s.status) && matches(s) && !nestedUnder(s)).sort((a, b) => b.lastEventAt - a.lastEventAt);
          // Waiting and working sessions always show, newest first. Ready and ended ones can be hidden and reordered.
          const prefs = g.title === 'Ready' ? readyPrefs : g.title === 'History' ? endedPrefs : undefined;
          const { shown: arranged, hiddenCount } = prefs && !searching ? prefs.arrange(all, (s) => s.id) : { shown: all, hiddenCount: 0 };
          if (!all.length) return null;
          // History is finished work: the newest few, the rest one click away, so the live cards keep the room.
          const capped = g.title === 'History' && !searching && !allHistory && arranged.length > HISTORY_SHOWN;
          const items = capped ? arranged.slice(0, HISTORY_SHOWN) : arranged;
          const ids = items.map((x) => x.id);
          const row = (s: Session, nested = false) => (
            <SessionRow
              key={s.id} session={s} q={q} selected={s.id === selectedId} now={now} nested={nested} compact={g.title === 'History'}
              usage={s.claudeSessionId ? usage?.sessions[s.claudeSessionId] : undefined}
              dragOver={prefs?.dragOver === s.id}
              drag={prefs && !searching && !nested ? prefs.dragProps(s.id, ids) : undefined}
              action={nested ? undefined : g.title === 'Ready'
                ? <button className="row-hide" title="Move to history (stops the session; resume it from there)" onClick={(e) => { e.stopPropagation(); void api.stop(s.id); }}>✕</button>
                : prefs && <button className="row-hide" title="Hide from this list" onClick={(e) => { e.stopPropagation(); prefs.hide(s.id); }}>✕</button>}
              onSelect={onSelect} onRename={onRename}
            />
          );
          const withReviewers = (list: Session[]) => list.flatMap((s) => [row(s), ...reviewersOf(s).map((r) => row(r, true))]);
          const projects = g.byProject ? groupByProject(items) : [];
          return (
            <section key={g.title} className={g.title === 'History' ? 'history' : ''}>
              <h2>{g.title} <span className="muted">{arranged.length}</span>{prefs && <ListTools prefs={prefs} hiddenCount={hiddenCount} />}</h2>
              {projects.length > 1
                ? projects.map((p) => (
                  <Fragment key={p.project}>
                    <div className="proj">{p.project} <span className="muted">{p.items.length}</span></div>
                    {withReviewers(p.items)}
                  </Fragment>
                ))
                : withReviewers(items)}
              {g.title === 'History' && !searching && (capped || allHistory) && arranged.length > HISTORY_SHOWN && (
                <button className="link history-more" onClick={() => setAllHistory((v) => !v)}>
                  {capped ? `Show all ${arranged.length}` : `Show the newest ${HISTORY_SHOWN}`}
                </button>
              )}
            </section>
          );
        })}
        {!workers.length && !searching && <p className="muted pad">No sessions yet. Start one with “+ New”.</p>}
        <section>
          <h2 className="clickable" onClick={() => setShowHistory((v) => !v)}>
            {showHistory || searching ? '▾' : '▸'} Claude history {searching && <span className="muted">{historyItems.length}</span>}
            <span className="h2-hint" title="Claude Code conversations Agent Office has not opened, for example from VS Code. Click one to resume it here."> · not opened here</span>
            {showHistory && !searching && <span onClick={(e) => e.stopPropagation()}><ListTools prefs={historyPrefs} hiddenCount={historyArranged.hiddenCount} /></span>}
          </h2>
          {(showHistory || searching) &&
            (searching ? historyItems : historyArranged.shown).map((h) => (
              <div key={h.claudeSessionId} className={`row ${historyPrefs.dragOver === h.claudeSessionId ? 'drag-over' : ''}`} onClick={() => void resume(h)} title="Resume this conversation"
                {...(!searching ? historyPrefs.dragProps(h.claudeSessionId, historyArranged.shown.map((x) => x.claudeSessionId)) : {})}>
                <span className="dot" style={{ background: css(STATUS_COLOR.stale) }} />
                <div className="row-main">
                  <div className="row-title"><Highlight text={h.title} q={q} /></div>
                  <div className="row-sub"><Highlight text={h.cwd} q={q} /></div>
                </div>
                {!searching && <button className="row-hide" title="Hide from this list" onClick={(e) => { e.stopPropagation(); historyPrefs.hide(h.claudeSessionId); }}>✕</button>}
              </div>
            ))}
        </section>
        {q.length >= 2 && (
          <section>
            <h2>In conversations {!searchPending && <span className="muted">{contentItems.length}</span>}</h2>
            {searchPending && <p className="muted small pad">Searching…</p>}
            {!searchPending && contentItems.length === 0 && <p className="muted small pad">No other conversation mentions “{q}”.</p>}
            {contentItems.map((h) => (
              <div key={h.claudeSessionId} className="row hit" onClick={() => void resume(h)} title="Resume this conversation">
                <span className="dot" style={{ background: css(STATUS_COLOR.stale) }} />
                <div className="row-main">
                  <div className="row-title">{h.title}</div>
                  <div className="hit-snippet"><Highlight text={h.snippet ?? ''} q={q} /></div>
                  <div className="row-sub">{h.cwd.split('/').slice(-2).join('/')} · {new Date(h.mtime).toLocaleDateString()} · {h.matches} msg</div>
                </div>
              </div>
            ))}
          </section>
        )}
      </div>
    </aside>
  );
}
