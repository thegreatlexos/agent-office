import { useEffect, useRef } from 'react';
import type { Session } from '@ao/shared';
import { Office } from '../office/office';
import { SpaceBackdrop } from './SpaceBackdrop';

interface Props {
  sessions: Session[];
  selectedId: string | null;
  onSelect(id: string): void;
  /** True while the map is minimized: the render loops stop. */
  paused: boolean;
  /** Shows the minimize button when given. */
  onMinimize?(): void;
}

/** The office map: the station, with zoom buttons and a minimize button. A click on a character opens its session. */
export function OfficeView({ sessions, selectedId, onSelect, paused, onMinimize }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const officeRef = useRef<Office | null>(null);
  const onSelectRef = useRef(onSelect);
  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    const office = new Office(hostRef.current!, { onSelect: (id) => onSelectRef.current(id) });
    officeRef.current = office;
    void office.init();
    return () => {
      office.destroy();
      officeRef.current = null;
    };
  }, []);

  useEffect(() => officeRef.current?.setSessions(sessions), [sessions]);
  useEffect(() => officeRef.current?.setSelected(selectedId), [selectedId]);
  useEffect(() => officeRef.current?.setPaused(paused), [paused]);

  return (
    <div className="office-wrap">
      {!paused && <SpaceBackdrop />}
      <div className="office" ref={hostRef} />
      {onMinimize && (
        <button className="ghost map-min" title="Minimize the map" onPointerDown={(e) => e.stopPropagation()} onClick={onMinimize}>–</button>
      )}
      <div className="zoom" onPointerDown={(e) => e.stopPropagation()}>
        <button className="ghost" title="Zoom in" onClick={() => officeRef.current?.zoomBy(1.3)}>+</button>
        <button className="ghost" title="Zoom out" onClick={() => officeRef.current?.zoomBy(1 / 1.3)}>−</button>
        <button className="ghost" title="Fit the width, back to the top" onClick={() => officeRef.current?.resetView()}>⤢</button>
      </div>
    </div>
  );
}
