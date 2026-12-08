import { useEffect, useRef, useState } from 'react';
import type { ServerEvent, Session } from '@ao/shared';

export function useSessions(): {
  sessions: Session[];
  connected: boolean;
  loaded: boolean;
} {
  const [byId, setById] = useState<Map<string, Session>>(new Map());
  const [connected, setConnected] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const latest = useRef<Map<string, Session>>(new Map());

  useEffect(() => {
    let ws: WebSocket | undefined;
    let timer: number | undefined;
    let closed = false;

    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/events`);
      ws.onopen = () => setConnected(true);
      ws.onclose = () => {
        setConnected(false);
        if (!closed) timer = window.setTimeout(connect, 1500);
      };
      ws.onmessage = (m) => {
        const e = JSON.parse(m.data as string) as ServerEvent;
        if (e.type === 'snapshot') setLoaded(true);
        const before = latest.current;
        const next = e.type === 'snapshot' ? new Map<string, Session>() : new Map(before);
        if (e.type === 'snapshot') for (const s of e.sessions) next.set(s.id, s);
        else if (e.type === 'upsert') next.set(e.session.id, e.session);
        else next.delete(e.id);

        latest.current = next;
        setById(next);
      };
    };
    connect();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      ws?.close();
    };
  }, []);

  return {
    sessions: [...byId.values()],
    connected,
    loaded,
  };
}
