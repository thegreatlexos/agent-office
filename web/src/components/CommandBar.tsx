import { useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '@ao/shared';
import { api } from '../api';

interface Props {
  messages: ChatMessage[];
  /** Replies up to this one are old news and never shown as a bubble. */
  baselineId: string | null | undefined;
  /** Hide the speech bubble while the Boss chat is already on screen. */
  chatVisible: boolean;
  onSent(): void;
  onOpenBoss(): void;
}

/** Cmd+K: talk to the Boss from anywhere. The latest reply shows as a bubble until dismissed. */
export function CommandBar({ messages, baselineId, chatVisible, onSent, onOpenBoss }: Props) {
  const [text, setText] = useState('');
  const [dismissed, setDismissed] = useState('');
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const last = [...messages].reverse().find((m) => m.role === 'assistant');
  const fresh = last && baselineId !== undefined && last.id !== baselineId && last.id !== dismissed;

  const send = () => {
    const t = text.trim();
    if (!t) return;
    setText('');
    setError('');
    void api.bossSend(t).then(onSent).catch((e: Error) => setError(e.message));
  };

  return (
    <div className="cmdbar" onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      {!chatVisible && fresh && (
        <div className="cmd-bubble" onClick={onOpenBoss}>
          <strong>Boss</strong> {last.text.length > 260 ? `${last.text.slice(0, 259)}…` : last.text}
          <button className="x" onClick={(e) => { e.stopPropagation(); setDismissed(last.id); }} title="Dismiss">✕</button>
        </div>
      )}
      {error && <div className="cmd-bubble error">{error}</div>}
      <form onSubmit={(e) => { e.preventDefault(); send(); }}>
        <input ref={input} value={text} placeholder="Ask the Boss…  (Cmd+K)" onChange={(e) => setText(e.target.value)} />
        <button type="submit" disabled={!text.trim()}>Send</button>
      </form>
    </div>
  );
}
