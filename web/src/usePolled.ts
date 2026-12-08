import { useEffect, useState } from 'react';

/** Fetches JSON from `url` now and every `ms` milliseconds; null until the first answer. A failed fetch keeps the last value. */
export function usePolled<T>(url: string, ms: number): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch(url)
        .then((r) => r.json() as Promise<T>)
        .then((v) => alive && setValue(v))
        .catch(() => undefined);
    void load();
    const t = window.setInterval(load, ms);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [url, ms]);
  return value;
}
