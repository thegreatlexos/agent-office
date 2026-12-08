import { useEffect, useState } from 'react';

/** The current time, refreshed every `ms` milliseconds, for ages that move on without a session event. */
export function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}
