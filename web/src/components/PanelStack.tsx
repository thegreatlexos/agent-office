import { Fragment, useRef, type ReactNode } from 'react';
import type { PanelKey } from '../usePanels';
import { HSplitter } from './HSplitter';

const TITLE: Record<PanelKey, string> = { map: 'Map', shell: 'Shell' };

interface Props {
  /** The pane is a rail: the panels stay mounted (the map keeps its state) but are not shown. */
  hidden?: boolean;
  /** Top to bottom. */
  order: PanelKey[];
  open: Record<PanelKey, boolean>;
  sizes: Record<PanelKey, number>;
  /** The panel that is open alone: its enlarge button turns into "put back". */
  alone?: PanelKey;
  map: ReactNode;
  shell: ReactNode;
  /** Shown next to "Shell" in its title bar: the session it belongs to. */
  shellLabel: string;
  onOpen(k: PanelKey, on: boolean): void;
  onEnlarge(k: PanelKey): void;
  onResize(a: PanelKey, b: PanelKey, delta: number): void;
}

/**
 * The right-hand pane: map and Shell stacked. Each can be minimized to a title bar or enlarged to fill the pane, and
 * the boundary between them is draggable. The map brings its own minimize button; the bars and the enlarge buttons
 * come from here.
 */
export function PanelStack({ hidden, order, open, sizes, alone, map, shell, shellLabel, onOpen, onEnlarge, onResize }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = order.filter((k) => open[k]);
  const total = shown.reduce((n, k) => n + sizes[k], 0);
  const enlarge = (k: PanelKey, cls: string) => (
    <button
      className={`ghost panel-max ${cls}`} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onEnlarge(k); }}
      title={alone === k ? 'Put the other panels back' : `Make the ${TITLE[k]} fill the pane`}
    >{alone === k ? '⤡' : '⤢'}</button>
  );
  const bar = (k: PanelKey, extra?: ReactNode) => (
    <div className="panel-bar" onClick={() => onOpen(k, !open[k])} title={open[k] ? undefined : `Show the ${TITLE[k]}`}>
      <button className="ghost small" title={open[k] ? `Minimize the ${TITLE[k]}` : `Show the ${TITLE[k]}`}>{open[k] ? '▾' : '▸'}</button>
      <strong>{TITLE[k]}</strong>
      {extra}
      <span className="spacer" />
      {open[k] && enlarge(k, 'in-bar')}
    </div>
  );

  return (
    <div className="office-stack" ref={ref} style={hidden ? { display: 'none' } : undefined}>
      {order.map((k) => {
        const above = shown[shown.indexOf(k) - 1];
        const style = open[k] ? { flex: `${sizes[k]} 1 0` } : { flex: '0 0 auto' };
        return (
          <Fragment key={k}>
            {open[k] && above && (
              <HSplitter onDrag={(dy) => onResize(above, k, (dy / Math.max(1, ref.current?.clientHeight ?? 1)) * (total || 1))} />
            )}
            <div className={`panel panel-${k} ${open[k] ? '' : 'min'}`} style={style}>
              {k === 'map' && (
                <>
                  {!open.map && bar('map')}
                  <div className="map-block" style={{ display: open.map ? 'flex' : 'none' }}>
                    {map}
                    {open.map && enlarge('map', 'on-map')}
                  </div>
                </>
              )}
              {k === 'shell' && (
                <>
                  {bar('shell', <span className="muted small">{shellLabel}</span>)}
                  {open.shell && <div className="shell-body">{shell}</div>}
                </>
              )}
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}
