import { useEffect, useState } from 'react';
import type { ChatMessage } from '@ao/shared';
import { api } from './api';

/** Polls one session's conversation while its readable view is on screen. */
export function useSessionChat(id: string, enabled: boolean, version: number): ChatMessage[] {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = () => api.sessionChat(id).then((c) => alive && setMessages(c.messages)).catch(() => undefined);
    void load();
    const t = window.setInterval(load, 3000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [id, enabled, version]); // version = the session's lastEventAt, so a new turn shows up right away
  return messages;
}
