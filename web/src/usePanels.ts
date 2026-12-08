import { useState } from 'react';
import { usePersisted } from './usePersisted';

/** The panels of the right-hand pane, top to bottom. */
export type PanelKey = 'map' | 'shell';
export type PanelOpen = Record<PanelKey, boolean>;

interface Saved {
  open: PanelOpen;
  /** What was open before a panel was enlarged, so enlarging again puts it back. */
  prev?: PanelOpen;
  /** Relative heights of the open panels. */
  sizes: Record<PanelKey, number>;
}

const MIN_SIZE = 0.15;
const KEYS: PanelKey[] = ['map', 'shell'];

/** Settings from before the panels existed (the map minimized to a rail, the Shell alone in the freed pane). */
function legacy(): Saved {
  const read = <T,>(key: string, fallback: T): T => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : (JSON.parse(raw) as T);
    } catch {
      return fallback;
    }
  };
  const mapMin = read('ao.officeMin', false);
  // The Shell starts closed: opening it starts a login shell for the active session.
  const open: PanelOpen = mapMin
    ? { map: false, shell: read('ao.officeShell', false) }
    : { map: true, shell: false };
  return { open, sizes: { map: 1, shell: 1 } };
}

const valid = (v: unknown): v is Saved => {
  const s = v as Saved | null;
  return Boolean(s && typeof s === 'object' && KEYS.every((k) => typeof s.open?.[k] === 'boolean' && s.sizes?.[k] > 0));
};

export function usePanels() {
  const [initial] = useState(legacy);
  const [saved, setSaved] = usePersisted<Saved>('ao.panels', initial);
  const s = valid(saved) ? saved : initial;
  const update = (f: (p: Saved) => Saved) => setSaved((p) => f(valid(p) ? p : initial));

  return {
    open: s.open,
    sizes: s.sizes,
    /** Show or hide one panel. */
    set: (k: PanelKey, on: boolean) => update((p) => ({ ...p, open: { ...p.open, [k]: on }, prev: undefined })),
    /** Show this panel alone (the rail buttons). */
    only: (k: PanelKey) => update((p) => ({ ...p, open: { map: k === 'map', shell: k === 'shell' }, prev: undefined })),
    /** Enlarge: hide the other panel. On a panel that is already alone, put back what was there before. */
    enlarge: (k: PanelKey) => update((p) => {
      const alone = KEYS.every((o) => o === k ? p.open[o] : !p.open[o]);
      if (alone) return { ...p, open: p.prev ?? { ...p.open, map: true }, prev: undefined };
      return { ...p, prev: p.open, open: { map: k === 'map', shell: k === 'shell' } };
    }),
    /** Move the boundary between two open panels by `delta` size units (the panel above grows by it). */
    resize: (a: PanelKey, b: PanelKey, delta: number) => update((p) => {
      const d = Math.min(Math.max(delta, MIN_SIZE - p.sizes[a]), p.sizes[b] - MIN_SIZE);
      return { ...p, sizes: { ...p.sizes, [a]: p.sizes[a] + d, [b]: p.sizes[b] - d } };
    }),
  };
}
