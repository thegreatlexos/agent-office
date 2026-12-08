import { useState } from 'react';
import type { BossContext, ChatMessage, Session } from '@ao/shared';
import { api } from '../api';
import { fmtTok } from '../format';

export type WrapPhase = 'none' | 'wrapup';

interface Props {
  boss: Session;
  context: BossContext | null;
  messages: ChatMessage[];
  phase: WrapPhase;
  onPhase(p: WrapPhase): void;
  mode: 'chat' | 'terminal';
  onMode(m: 'chat' | 'terminal'): void;
}

const NOTHING = /NOTHING TO ADD/;

/** Context meter plus the Compact and New-session controls for the Boss tab. */
export function BossBar({ boss, context, messages, phase, onPhase, mode, onMode }: Props) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);

  // Against the suggested size, not the (1M) window: a router should reset long before the window matters.
  const pct = context?.tokens != null ? context.tokens / context.softLimit : null;
  const level = pct == null ? '' : pct >= 1 ? 'high' : pct >= 0.7 ? 'mid' : '';
  // Anything but busy or waiting on a prompt: an inactive or ended Boss can still be compacted or reset.
  const free = boss.status !== 'working' && boss.status !== 'question';
  const lastReply = [...messages].reverse().find((m) => m.role === 'assistant');
  const lastWasUser = messages.length > 0 && messages[messages.length - 1]!.role !== 'assistant';
  const nothingToKeep = phase === 'wrapup' && free && !lastWasUser && Boolean(lastReply && NOTHING.test(lastReply.text));
  const suggest = phase === 'none' && free && pct != null && pct >= 1 && dismissedFor !== boss.claudeSessionId;

  const run = (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError('');
    void fn().then(after).catch((e: Error) => setError(e.message)).finally(() => setBusy(false));
  };
  const startWrapup = () => run(() => api.bossWrapup(), () => {
    onPhase('wrapup');
    onMode('chat');
  });
  const startFresh = () => run(() => api.bossReset(), () => onPhase('none'));

  return (
    <div className="bossbar">
      <div className="bossbar-row">
        <div className={`ctx ${level}`} title={`Tokens the Boss re-reads on every turn. Model window: ${context ? fmtTok(context.window) : '?'}. A new session is suggested at ${context ? fmtTok(context.softLimit) : '?'}.`}>
          <div className="ctx-track"><div className="ctx-fill" style={{ width: `${Math.min(100, (pct ?? 0) * 100)}%` }} /></div>
          <span className="small">
            {context?.tokens != null ? `${fmtTok(context.tokens)} · ${Math.round((pct ?? 0) * 100)}% of the suggested ${fmtTok(context.softLimit)}` : context?.compacted ? 'compacted · updates on next reply' : 'context: new'}
          </span>
        </div>
        <span className="spacer" />
        <button className="ghost small" disabled={!free || busy || phase === 'wrapup' || boss.status === 'ended' || boss.status === 'error'} onClick={() => run(() => api.bossCompact())}
          title="Summarize the conversation and keep going (/compact)">Compact</button>
        <button className="ghost small" disabled={!free || busy || phase === 'wrapup'} onClick={startWrapup}
          title="Ask the Boss what is worth keeping in the playbook, then start a fresh conversation">New session</button>
        <button className="ghost small" onClick={() => onMode(mode === 'chat' ? 'terminal' : 'chat')}>{mode === 'chat' ? 'Terminal' : 'Chat'}</button>
      </div>

      {phase === 'wrapup' && (
        <div className="bossbar-banner wrap">
          <div>
            {boss.status === 'working' && 'Asking the Boss what is worth keeping in the playbook…'}
            {boss.status !== 'working' && (nothingToKeep
              ? 'Nothing to keep. Start the fresh session when you are ready.'
              : 'Answer the Boss’s playbook proposals (yes or no). If you say yes, wait until the Diary session has written them. Then start the fresh session.')}
          </div>
          <div className="bossbar-actions">
            <button disabled={busy || boss.status === 'working'} onClick={startFresh}>Start fresh session</button>
            <button className="ghost" disabled={busy} onClick={() => onPhase('none')}>Cancel</button>
          </div>
        </div>
      )}

      {suggest && (
        <div className="bossbar-banner">
          <div>The Boss’s conversation is past the suggested size ({context ? fmtTok(context.tokens ?? 0) : ''} tokens). A smaller context is cheaper per turn and keeps routing sharp. Start a new session?</div>
          <div className="bossbar-actions">
            <button disabled={busy} onClick={startWrapup}>New session</button>
            <button className="ghost" disabled={busy} onClick={() => run(() => api.bossCompact())}>Compact</button>
            <button className="ghost" onClick={() => setDismissedFor(boss.claudeSessionId ?? '')}>Not now</button>
          </div>
        </div>
      )}
      {error && <div className="bossbar-banner error">{error}</div>}
    </div>
  );
}
