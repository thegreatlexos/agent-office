import { useRef } from 'react';

/** Horizontal drag handle; reports incremental vertical movement in px. */
export function HSplitter({ onDrag }: { onDrag(dy: number): void }) {
  const last = useRef<number | null>(null);
  return (
    <div
      className="hsplitter"
      onPointerDown={(e) => {
        last.current = e.clientY;
        e.currentTarget.setPointerCapture(e.pointerId);
        document.body.classList.add('resizing-v');
      }}
      onPointerMove={(e) => {
        if (last.current === null) return;
        onDrag(e.clientY - last.current);
        last.current = e.clientY;
      }}
      onPointerUp={() => {
        last.current = null;
        document.body.classList.remove('resizing-v');
      }}
    />
  );
}
