import { useRef } from 'react';

/** Vertical drag handle; reports incremental horizontal movement in px. */
export function Splitter({ onDrag }: { onDrag(dx: number): void }) {
  const last = useRef<number | null>(null);
  return (
    <div
      className="splitter"
      onPointerDown={(e) => {
        last.current = e.clientX;
        e.currentTarget.setPointerCapture(e.pointerId);
        document.body.classList.add('resizing');
      }}
      onPointerMove={(e) => {
        if (last.current === null) return;
        onDrag(e.clientX - last.current);
        last.current = e.clientX;
      }}
      onPointerUp={() => {
        last.current = null;
        document.body.classList.remove('resizing');
      }}
    />
  );
}
