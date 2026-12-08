import type { ReactNode } from 'react';
import { ARCHETYPES, freshInput, type GitInfo, type PendingTool, type Session, type SessionLoop, type UsageTotals } from '@ao/shared';
import { describeCall } from '../describe';
import { pendingCall } from '../useDecision';
import { DecisionStrip } from './DecisionStrip';
import { fmtAge, fmtTok, fmtUsageFull, projectOf, shortModel } from '../format';
import { STATUS_COLOR, STATUS_LABEL, css } from '../status';

/** Wraps the first case-insensitive match of `q` in <mark>. */
export function Highlight({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return <>{text}</>;
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

/** "auto" or "asks first", with what it means: the same labels as the dock header. */
export function ModeChip({ mode }: { mode: Session['permissionMode'] }) {
  if (!mode) return null;
  return (
    <span className={`chip perm ${mode}`} title={mode === 'auto' ? 'Auto mode: runs without permission prompts' : 'Asks before acting: answer on its card'}>
      {mode === 'auto' ? 'auto' : 'asks first'}
    </span>
  );
}

/** Reviews done of the most allowed, as a full-width bar of segments, plus where the loop is. */
const finished = (l: SessionLoop) => l.state === 'passed' || l.state === 'stopped';
const reviews = (n: number) => `${n} review${n === 1 ? '' : 's'}`;

/** The loop's state in words. `round` counts finished reviews, so the one under way is `round + 1`. */
function loopLabel(l: SessionLoop): string {
  if (l.state === 'passed') return `passed after ${reviews(l.round)}`;
  if (l.state === 'stopped') return `stopped after ${reviews(l.round)}`;
  return `${l.state === 'building' ? 'building for' : 'in'} review ${l.round + 1} of max ${l.maxRounds}`;
}

/**
 * One segment per review round: filled for a finished review, pulsing for the one under way. A finished loop shows only
 * the rounds it used, so a full green bar means it passed.
 */
function LoopBar({ loop }: { loop: SessionLoop }) {
  const segs = finished(loop) ? Math.max(1, loop.round) : loop.maxRounds;
  const label = loopLabel(loop);
  return (
    <span className={`loop-bar ${loop.state}`} title={`Build and review loop${loop.role === 'reviewer' ? ' (this is its Reviewer)' : ''}: ${label}. Each segment is one round: the Coder builds, a Reviewer checks, and a failed check starts the next round, up to ${loop.maxRounds}.`}>
      <span className="loop-segs">
        {Array.from({ length: segs }, (_, i) => <span key={i} className={i < loop.round ? 'done' : i === loop.round && !finished(loop) ? 'now' : ''} />)}
      </span>
      {loop.role === 'reviewer' ? 'reviewer, ' : ''}{label}
    </span>
  );
}

/** The branch, then a badge per count that is not zero (changed files, ahead, behind); the last commit is in the tooltip. */
function GitLine({ git, worktree }: { git: GitInfo; worktree?: Session['worktree'] }) {
  return (
    <div className="row-git" title={`${worktree ? `Worktree of ${worktree.repo}\n` : ''}Branch ${git.branch}: ${git.changed} changed or untracked, ${git.ahead} ahead, ${git.behind} behind the upstream${git.lastCommit ? `\nLast commit: ${git.lastCommit}` : ''}`}>
      <span className="git-branch">{worktree ? '⑂' : '⎇'} {git.branch}</span>
      {git.changed > 0 && <span className="badge changed">● {git.changed}</span>}
      {git.ahead > 0 && <span className="badge ahead">↑ {git.ahead}</span>}
      {git.behind > 0 && <span className="badge behind">↓ {git.behind}</span>}
      {!git.changed && !git.ahead && !git.behind && <span className="badge clean">✓ clean</span>}
    </div>
  );
}

const searching = (q: string) => q.length > 0;
const isAgent = (t: PendingTool) => t.tool === 'Agent' || t.tool === 'Task';

/**
 * What runs right now, one line each: subagents (unfinished Agent or Task calls) first, then other tool calls with
 * the file or command they are about. At most three lines.
 */
function Threads({ tools }: { tools: PendingTool[] }) {
  const shown = [...tools.filter(isAgent), ...tools.filter((t) => !isAgent(t))].slice(0, 3);
  if (!shown.length) return null;
  return (
    <div className="row-threads">
      {shown.map((t, i) => isAgent(t) ? (
        <div key={t.id ?? i} className="thread agent" title={String(t.input.prompt ?? t.input.description ?? '')}>
          <span className="thread-type">{String(t.input.subagent_type ?? 'subagent')}</span> {String(t.input.description ?? '')}
        </div>
      ) : (
        <div key={t.id ?? i} className="thread" title={describeCall(t).object ?? t.tool}>
          <span className="thread-type tool">{t.tool.replace(/^mcp__(.+?)__/, '$1 ')}</span> {describeCall(t).object ?? ''}
        </div>
      ))}
    </div>
  );
}

interface Props {
  session: Session;
  /** The search text: matches in the name and activity are marked. */
  q: string;
  selected: boolean;
  usage?: UsageTotals;
  now: number;
  /** Shown under another row: a loop's Reviewer under its Coder. */
  nested?: boolean;
  /** One muted line (finished work in History): name, agent type and age only. */
  compact?: boolean;
  dragOver?: boolean;
  /** The hover button on the right (hide or move to history). */
  action?: ReactNode;
  /** Drag-to-reorder handlers for the row element. */
  drag?: Record<string, unknown>;
  onSelect(id: string): void;
  onRename(id: string): void;
}

/**
 * One worker in the session list, as a card of visual cues: status and age, the question when it needs you, git
 * branch with change badges, the subagents and tools running now, the loop rounds, then project, permission mode,
 * model and tokens. The full activity text is in the tooltip. `compact` gives one muted line.
 */
export function SessionRow({ session: s, q, selected, usage, now, nested, compact, dragOver, action, drag, onSelect, onRename }: Props) {
  const running = (s.pendingTools ?? []).length > 0;
  const deciding = s.status === 'question';
  const cls = `row ${compact ? 'compact' : 'card'} ${selected ? 'sel' : ''} ${nested ? 'nested' : ''} ${dragOver ? 'drag-over' : ''}`;
  const dot = <span className={`dot ${s.status}`} style={{ background: css(STATUS_COLOR[s.status]) }} title={STATUS_LABEL[s.status]} />;
  if (compact) {
    return (
      <div className={cls} onClick={() => onSelect(s.id)} onDoubleClick={() => onRename(s.id)} title={`${s.activity} · ${s.cwd}`} {...drag}>
        {dot}
        <span className="row-title"><Highlight text={s.name} q={q} /></span>
        <span className="compact-side">{ARCHETYPES[s.archetype].label} · {fmtAge(now - s.lastEventAt)}</span>
        {action}
      </div>
    );
  }
  return (
    <div className={cls} onClick={() => onSelect(s.id)} onDoubleClick={() => onRename(s.id)} title={`${s.activity}\n(double-click to rename)`} {...drag}>
      {dot}
      <div className="row-main">
        <div className="row-head">
          <span className="row-title">
            <Highlight text={s.name} q={q} />
          </span>
          <span className="tag" style={{ color: css(ARCHETYPES[s.archetype].color) }}>{ARCHETYPES[s.archetype].label}</span>
        </div>
        <div className="row-status">
          <span className={`status-pill ${s.status}`}>{STATUS_LABEL[s.status]}{s.status !== 'working' && ` · ${fmtAge(now - s.lastEventAt)}`}</span>
          {s.spawnedBy && <span className="via-boss" title="Started by the Boss">via Boss</span>}
        </div>
        {deciding && <DecisionStrip session={s} />}
        {(s.status === 'error' || (searching(q) && !running && !deciding)) && (
          <div className="row-sub" title={s.activity}><Highlight text={s.activity.replace(/^Asked:\s*/, '')} q={q} /></div>
        )}
        {s.git && <GitLine git={s.git} worktree={s.worktree} />}
        <Threads tools={deciding ? (s.pendingTools ?? []).filter((t) => t !== pendingCall(s)) : s.pendingTools ?? []} />
        {s.loop && <LoopBar loop={s.loop} />}
        <div className="row-chips">
          <span className="chip where" title={s.worktree ? `Worktree of ${s.worktree.repo}, branch ${s.worktree.branch}` : s.cwd}>
            {projectOf(s)}{s.worktree && !s.git && <span className="wt"> ⑂ {s.worktree.branch}</span>}
          </span>
          <ModeChip mode={s.permissionMode} />
          {s.model && <span className={`chip model ${/budget-capped/.test(s.model) ? 'capped' : ''}`} title={s.model}>{shortModel(s.model).replace(' · capped', '')}</span>}
          {usage && <span className="row-usage" title={fmtUsageFull(usage)}>{fmtTok(freshInput(usage))} in · {fmtTok(usage.output)} out</span>}
        </div>
      </div>
      {action}
    </div>
  );
}
