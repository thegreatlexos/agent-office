import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';

/** useState backed by localStorage; storage can be unavailable, so every access is guarded. */
export function usePersisted<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* private mode or blocked storage */
    }
  }, [key, value]);
  return [value, setValue];
}
