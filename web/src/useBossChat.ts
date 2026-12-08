import { useEffect, useRef, useState } from 'react';
import type { BossContext, ChatMessage } from '@ao/shared';
import { api } from './api';

interface BossChatState {
  messages: ChatMessage[];
  context: BossContext | null;
  /** Claude conversation id; changes when the Boss gets a fresh session. */
  conversationId: string | null;
  baselineId: string | null | undefined;
}

/** Polls the Boss conversation (tail of its transcript). Faster while the chat is on screen. */
export function useBossChat(enabled: boolean, fast: boolean): BossChatState {
  const [state, setState] = useState<Omit<BossChatState, 'baselineId'>>({ messages: [], context: null, conversationId: null });
  /** Id of the last Boss reply when the page first loaded; older replies never pop up as a bubble. */
  const [baselineId, setBaselineId] = useState<string | null | undefined>(undefined);
  /** The last response as text: an unchanged poll keeps the old state, so the chat does not re-render every 1.5 s. */
  const lastResponse = useRef('');
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = () =>
      api.bossChat()
        .then((c) => {
          if (!alive) return;
          const key = JSON.stringify(c);
          if (key === lastResponse.current) return;
          lastResponse.current = key;
          setState({ messages: c.messages, context: c.context, conversationId: c.conversationId });
          setBaselineId((b) => b ?? [...c.messages].reverse().find((m) => m.role === 'assistant')?.id ?? null);
        })
        .catch(() => undefined);
    void load();
    const t = window.setInterval(load, fast ? 1500 : 4000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [enabled, fast]);
  return { ...state, baselineId };
}
