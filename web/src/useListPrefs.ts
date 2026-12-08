import { useRef, useState } from 'react';
import { usePersisted } from './usePersisted';

export interface ListPrefs {
  /** Apply hiding and the custom order to items that are already sorted newest first. */
  arrange<T>(items: T[], keyOf: (t: T) => string): { shown: T[]; hiddenCount: number };
  hide(key: string): void;
  showHidden: boolean;
  setShowHidden(v: boolean): void;
  unhideAll(): void;
  custom: boolean;
  resetOrder(): void;
  /** Drag-and-drop reordering. `visibleKeys` is the list as shown, so new items keep their place. */
  dragProps(key: string, visibleKeys: string[]): Record<string, unknown>;
  dragOver: string | null;
}

/**
 * Per-list "hide" and "drag to reorder", kept in this browser. The default order is the one passed in (newest first);
 * a custom order applies to the items you moved, anything new still appears at the top.
 */
export function useListPrefs(name: string): ListPrefs {
  const [hidden, setHidden] = usePersisted<string[]>(`ao.hidden.${name}`, []);
  const [order, setOrder] = usePersisted<string[]>(`ao.order.${name}`, []);
  const [showHidden, setShowHidden] = useState(false);
  // A ref, not state: dragover and drop must see the dragged key right away, not after a re-render.
  const dragging = useRef<string | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);

  const arrange = <T,>(items: T[], keyOf: (t: T) => string) => {
    const hid = new Set(hidden);
    const visible = showHidden ? items : items.filter((t) => !hid.has(keyOf(t)));
    if (!order.length) return { shown: visible, hiddenCount: items.length - items.filter((t) => !hid.has(keyOf(t))).length };
    const rank = new Map(order.map((k, i) => [k, i]));
    const fresh = visible.filter((t) => !rank.has(keyOf(t)));
    const placed = visible.filter((t) => rank.has(keyOf(t))).sort((a, b) => rank.get(keyOf(a))! - rank.get(keyOf(b))!);
    return { shown: [...fresh, ...placed], hiddenCount: items.filter((t) => hid.has(keyOf(t))).length };
  };

  return {
    arrange,
    hide: (key) => setHidden((h) => (h.includes(key) ? h : [...h, key])),
    showHidden,
    setShowHidden,
    unhideAll: () => {
      setHidden([]);
      setShowHidden(false);
    },
    custom: order.length > 0,
    resetOrder: () => setOrder([]),
    dragOver,
    dragProps: (key, visibleKeys) => ({
      draggable: true,
      onDragStart: (e: React.DragEvent) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', key);
        dragging.current = key;
      },
      onDragOver: (e: React.DragEvent) => {
        if (!dragging.current || dragging.current === key) return;
        e.preventDefault();
        setDragOver(key);
      },
      onDragLeave: () => setDragOver((k) => (k === key ? null : k)),
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        const from = dragging.current;
        if (from && from !== key) {
          const next = visibleKeys.filter((k) => k !== from);
          next.splice(next.indexOf(key), 0, from);
          setOrder(next);
        }
        dragging.current = null;
        setDragOver(null);
      },
      onDragEnd: () => {
        dragging.current = null;
        setDragOver(null);
      },
    }),
  };
}
