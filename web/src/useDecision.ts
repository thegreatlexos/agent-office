import { useEffect, useState } from 'react';
import type { AllowedKey, PaneInfo, PaneOption, PendingTool, Session } from '@ao/shared';
import { api } from './api';
import { describeWaiting, type Described } from './describe';

/** The useful part of the screen: with numbered options, just the question above them (the buttons show the rest). */
function excerpt(pane: PaneInfo): string {
  const lines = pane.text.split('\n').filter((l) => l.trim() !== '' && !/^[─━\s]*$/.test(l));
  if (pane.options.length && /^\d+$/.test(pane.options[0]!.key)) {
    const first = lines.findIndex((l) => /^[\s│|]*(?:[❯>›]\s*)?\d{1,2}[.)]\s+/.test(l));
    if (first > 0) return lines.slice(Math.max(0, first - 4), first).join('\n');
  }
  return lines.slice(-14).join('\n');
}

/** The tool call a permission prompt is about: the newest unfinished one, preferring the tool the prompt names. */
export function pendingCall(s: Session): PendingTool | undefined {
  if (s.status !== 'question' || s.activity.startsWith('Asked:')) return undefined;
  const pending = s.pendingTools ?? [];
  const named = s.waitingOn && s.waitingOn !== '*' ? pending.filter((c) => c.tool === s.waitingOn) : [];
  return (named.length ? named : pending).at(-1);
}

const isYes = (o: PaneOption) => /^yes\b/i.test(o.label) && !/auto|don.?t ask|always|all\b|for this session/i.test(o.label);
const isNo = (o: PaneOption) => /^no\b/i.test(o.label);

/** What the user saw when deciding: the options on screen and the question above them. */
const promptKey = (p: PaneInfo) => `${p.options.map((o) => `${o.key}:${o.label}`).join('|')}\n${excerpt(p)}`;

/** The keys that pick an option on screen. */
export const keysOf = (o: PaneOption): AllowedKey[] => o.keys ?? [o.key as AllowedKey];

/** A permission prompt or choice as the user sees it, and the safe way to answer it. */
export interface Decision {
  /** The session's screen: null while loading. */
  pane: PaneInfo | null;
  call?: PendingTool;
  described: Described;
  /** An AskUserQuestion choice: answered by its options, not by Approve and Deny. */
  choice: boolean;
  options: PaneOption[];
  /** The plain "yes, once" option when there is one. Approve uses it, else the first option. */
  yes?: PaneOption;
  approveOption?: PaneOption;
  /** What Claude wrote before the prompt. */
  why?: string;
  busy: boolean;
  error: string;
  /**
   * Sends keys after reading the screen again. The shown prompt can be seconds old, and with parallel tool calls
   * another prompt can take its place: if the prompt changed, it shows the new one and sends nothing.
   */
  press(keys: AllowedKey[]): void;
  deny(): void;
}

/**
 * Loads the session's waiting prompt (again on each session event and every 10 s while the page is shown) and answers
 * it with `press`. Every place that shows a decision uses this hook, so the stale-prompt check is the same everywhere.
 */
export function useDecision(session: Session): Decision {
  const [pane, setPane] = useState<PaneInfo | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => void api.pane(session.id).then((p) => { if (alive) { setPane(p); setError(''); } }).catch((e: Error) => alive && setError(e.message));
    load();
    const t = window.setInterval(() => !document.hidden && load(), 10_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [session.id, session.lastEventAt]);

  const call = pendingCall(session);
  const choice = call?.tool === 'AskUserQuestion';
  const options = pane?.options ?? [];
  const yes = choice ? undefined : options.find(isYes);
  const no = choice ? undefined : options.find(isNo);
  const press = (keys: AllowedKey[]) => {
    if (busy) return;
    const shown = pane;
    setError('');
    setBusy(true);
    void api.pane(session.id)
      .then((now) => {
        if (shown && promptKey(now) !== promptKey(shown)) {
          setPane(now);
          setError('The prompt changed since it was shown. Check it and choose again.');
          return;
        }
        return api.keys(session.id, keys).then(() => api.pane(session.id)).then(setPane);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  return {
    pane, call, described: describeWaiting(session, call), choice, options, yes,
    approveOption: yes ?? options[0],
    why: pane?.lastMessage, busy, error, press,
    deny: () => press(no ? keysOf(no) : ['Escape']),
  };
}
