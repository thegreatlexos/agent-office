import { Application, Container, Graphics, Rectangle } from 'pixi.js';
import { ARCHETYPES, LIVE_STATUSES, type Session } from '@ao/shared';
import { STATUS_COLOR } from '../status';
import { buildAnimal, speciesFor, type AnimalRig } from './animals';
import { pseudo } from './color';
import {
  BREAK_SPOTS, BRIDGE, BRIEFING, LOUNGE, LOUNGE_SEATS, QUEUE, ROOF_H, SEAT_OFFSET, SLOTS, STATION_BOTTOM, STATION_W, floorY,
  type BreakSpot, type LoungeSeat, type Slot,
} from './decks';
import { BOSS_SEAT_X, buildStation, drawMonitor, type Station } from './station';

/** Walking speed on a deck, in world pixels per second. */
const WALK_SPEED = 120;
/** Farther than this on the same deck, a character beams instead of walking. */
const MAX_WALK = 320;
/** Seconds for each half of a beam: dissolving, then forming again. */
const BEAM_S = 0.8;
/** Height of the beam column, in world pixels. */
const BEAM_H = 112;
/** Height of the bands a character dissolves in during a beam, in its own (unscaled) pixels. */
const BAND = 3;
/** A new session stands next to the Boss this long (its brief) before it beams to its deck. */
const BRIEF_S = 1.8;
const CHAR_SCALE = 1.6;
/** The Boss is larger than everyone else. */
const BOSS_SCALE = 1.3;
const BEAM_COLOR = 0x9be7ff;
/** The part of the world the view shows: the station with its deck tabs, antenna and thrusters. */
const VIEW = { minX: -64, maxX: STATION_W + 32, minY: ROOF_H - 120, maxY: STATION_BOTTOM + 72 };
/** At most this many inactive sessions nap in the lounge: the most recently active ones. */
const MAX_NAPPING = LOUNGE_SEATS.length;
/** A Ready session goes on a break (and stays there) only after this long without activity. */
const IDLE_BREAK_MS = 5 * 60_000;
/** How long the green check stays up after a session finished a turn. */
const DONE_BADGE_MS = 60_000;

type Kind = 'run' | 'edit' | 'read' | 'find' | 'web' | 'sub' | 'mcp' | 'think' | 'done' | 'error' | 'break';

/** What the character is doing, derived from the hook-driven status and activity text; it sets the seated pose. */
function kindOf(s: Session, onBreak: boolean): Kind | null {
  if (s.status === 'error') return 'error';
  if (s.status === 'working') {
    const a = s.activity;
    if (a.startsWith('Running')) return 'run';
    if (a.startsWith('Editing')) return 'edit';
    if (a.startsWith('Reading')) return 'read';
    if (a.startsWith('Searching')) return 'find';
    if (a.startsWith('Browsing')) return 'web';
    if (a.startsWith('Subagent')) return 'sub';
    if (a.startsWith('Calling')) return 'mcp';
    return 'think';
  }
  if (s.status === 'stale') return 'break';
  if (s.status === 'idle') {
    if (onBreak) return 'break';
    if (s.activity.startsWith('Done') && Date.now() - s.lastEventAt < DONE_BADGE_MS) return 'done';
  }
  return null;
}

const hashId = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0);

export interface OfficeHandlers {
  onSelect(id: string): void;
}

/** Where a character wants to be: a deck, a place on it, and whether it sits there. */
interface Goal {
  key: string;
  deck: number;
  x: number;
  sit: boolean;
  facing: 1 | -1;
  /** Pixels to raise a sitting character onto a cushion. */
  lift: number;
}

interface AgentView {
  id: string;
  session: Session;
  root: Container;
  body: Container;
  legs: [Graphics, Graphics];
  ring: Graphics;
  /** The beam column, drawn while the character teleports. */
  beamFx: Graphics;
  /** Masks the character into bands while it dissolves or forms. */
  beamMask: Graphics;
  deck: number;
  x: number;
  facing: 1 | -1;
  goal?: Goal;
  walking: boolean;
  beam?: { phase: 'out' | 'in'; t: number };
  seated: boolean;
  slot?: Slot;
  leaving: boolean;
  wander?: BreakSpot;
  /** Lounge seat of a stale session (inactive for hours, process still alive). */
  lounge?: LoungeSeat;
  briefUntil: number;
  celebrateUntil: number;
}

const seatX = (slot: Slot) => (slot.id === 'boss' ? BOSS_SEAT_X : slot.x - SEAT_OFFSET);

/**
 * The office map: a space station seen from the side, one deck per group of agent types, the Boss on the Bridge at
 * the top and the lounge at the bottom. Characters walk short distances on a deck and beam between decks. A new
 * session beams in next to the Boss for its brief, and a session that waits on the user beams to the Bridge queue.
 */
export class Office {
  private app = new Application();
  private world = new Container();
  private floater = new Container();
  private sceneLayer = new Container();
  private fxLayer = new Container();
  private agentLayer = new Container();
  private agents = new Map<string, AgentView>();
  private station!: Station;
  private queueIndex = new Map<string, number>();
  private selectedId: string | null = null;
  private time = 0;
  private destroyed = false;
  private ready = false;
  private paused = false;
  /** False until the first sessions arrive: those are placed at once, later ones beam in for a brief. */
  private synced = false;
  private pending: Session[] = [];
  private bossNpc!: { root: Container; rig: AnimalRig };
  private resizeObs?: ResizeObserver;

  // view state
  private baseScale = 1;
  private userAdjusted = false;
  private lastW = 0;
  private suppressTapUntil = 0;
  private cleanup: (() => void)[] = [];

  constructor(private host: HTMLElement, private handlers: OfficeHandlers) {}

  async init(): Promise<void> {
    await this.app.init({
      resizeTo: this.host, backgroundAlpha: 0, antialias: true, autoDensity: true,
      resolution: Math.min(2, window.devicePixelRatio || 1),
    });
    if (this.destroyed) {
      this.app.destroy(true, { children: true });
      return;
    }
    this.host.appendChild(this.app.canvas);
    this.floater.addChild(this.sceneLayer, this.agentLayer, this.fxLayer);
    this.fxLayer.blendMode = 'add';
    this.world.addChild(this.floater);
    this.app.stage.addChild(this.world);
    this.station = buildStation(this.sceneLayer);
    this.bossNpc = this.buildBossNpc();
    this.refreshMonitors();
    this.fit();
    // Pixi's resizeTo only follows window resizes. Panes change size on their own (dividers, dock), so resize the
    // renderer to the host here too, or the map gets clipped to its old size.
    this.resizeObs = new ResizeObserver(() => {
      if (!this.host.clientWidth || !this.host.clientHeight) return; // minimized: host is display:none
      this.app.resize();
      this.fit();
    });
    this.resizeObs.observe(this.host);
    this.bindPanZoom();
    this.app.ticker.add((t) => this.update(Math.min(t.deltaMS, 100) / 1000));
    this.ready = true;
    if (this.paused) this.app.ticker.stop();
    this.setSessions(this.pending);
  }

  /** Stops the render loop while the map is minimized; scene state keeps updating and pan/zoom is kept. */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (!this.ready) return;
    if (paused) this.app.ticker.stop();
    else this.app.ticker.start();
  }

  destroy(): void {
    this.destroyed = true;
    this.resizeObs?.disconnect();
    for (const c of this.cleanup) c();
    if (this.ready) this.app.destroy(true, { children: true });
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
  }

  zoomBy(k: number): void {
    this.zoomAt(this.host.clientWidth / 2, this.host.clientHeight / 2, k);
  }

  resetView(): void {
    this.userAdjusted = false;
    this.fit();
  }

  setSessions(sessions: Session[]): void {
    this.pending = sessions;
    if (!this.ready) return;
    // Errors stay visible (slumped, red '!') so a session that died mid-work is noticed. Stale sessions (inactive for
    // hours, still alive) nap in the lounge, only the most recent few; ended ones beam out.
    const napping = new Set(sessions.filter((s) => s.status === 'stale').sort((a, b) => b.lastEventAt - a.lastEventAt).slice(0, MAX_NAPPING).map((s) => s.id));
    const live = new Map(sessions.filter((s) => LIVE_STATUSES.includes(s.status) || s.status === 'error' || napping.has(s.id)).map((s) => [s.id, s]));

    for (const a of this.agents.values()) {
      const s = live.get(a.id);
      if (s) {
        if (s.status !== 'idle' && a.wander) a.wander = undefined;
        if (a.session.status === 'working' && s.status === 'idle') a.celebrateUntil = this.time + 1.4; // finished a turn
        a.session = s;
        if (s.status === 'stale') a.slot = undefined; // give the desk back
      } else if (!a.leaving) this.sendOff(a);
    }
    for (const s of live.values()) if (!this.agents.has(s.id)) this.spawn(s, this.synced);
    this.synced = true;

    const queue = [...this.agents.values()]
      .filter((a) => !a.leaving && a.session.status === 'question')
      .sort((a, b) => a.session.lastEventAt - b.session.lastEventAt);
    this.queueIndex = new Map(queue.map((a, i) => [a.id, i]));
    this.assignLoungeSeats();
    for (const a of this.agents.values()) this.retarget(a);
    this.refreshMonitors();
    const bossHere = [...this.agents.values()].some((a) => a.slot?.id === 'boss' && !a.leaving);
    this.bossNpc.root.visible = !bossHere;
  }

  // ------------------------------------------------------------ view

  /** Fits the station's width to the pane, top first; a tall station scrolls. */
  private fit(): void {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    const s = Math.min(1.6, (w / (VIEW.maxX - VIEW.minX)) * 0.98);
    this.baseScale = s;
    if (!this.userAdjusted) {
      this.world.scale.set(s);
      this.world.position.set(w / 2 - ((VIEW.minX + VIEW.maxX) / 2) * s, 8 - VIEW.minY * s);
    } else {
      this.world.position.x += (w - this.lastW) / 2;
      this.clampScroll();
    }
    this.lastW = w;
  }

  /** Keeps the station on screen vertically: no scrolling past its top or bottom. */
  private clampScroll(): void {
    const h = this.host.clientHeight, s = this.world.scale.x;
    const top = VIEW.minY * s, bottom = VIEW.maxY * s;
    const hi = 8 - top, lo = h - 8 - bottom;
    this.world.position.y = lo > hi ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, this.world.position.y));
  }

  private zoomAt(px: number, py: number, k: number): void {
    const s = this.world.scale.x;
    const ns = Math.max(this.baseScale * 0.4, Math.min(this.baseScale * 5, s * k));
    const r = ns / s;
    this.world.position.set(px - (px - this.world.position.x) * r, py - (py - this.world.position.y) * r);
    this.world.scale.set(ns);
    this.userAdjusted = true;
    this.clampScroll();
  }

  private bindPanZoom(): void {
    const host = this.host;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey) { // a pinch, or Ctrl with the wheel: zoom
        const rect = host.getBoundingClientRect();
        this.zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.01));
        return;
      }
      this.world.position.x -= e.deltaX;
      this.world.position.y -= e.deltaY;
      this.userAdjusted = true;
      this.clampScroll();
    };
    let down: { x: number; y: number } | null = null;
    let moved = false;
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      down = { x: e.clientX, y: e.clientY };
      moved = false;
    };
    const onMove = (e: PointerEvent) => {
      if (!down) return;
      const dx = e.clientX - down.x, dy = e.clientY - down.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      host.style.cursor = 'grabbing';
      this.world.position.x += dx;
      this.world.position.y += dy;
      down = { x: e.clientX, y: e.clientY };
      this.userAdjusted = true;
      this.clampScroll();
    };
    const onUp = () => {
      if (moved) this.suppressTapUntil = performance.now() + 120;
      down = null;
      moved = false;
      host.style.cursor = '';
    };
    host.addEventListener('wheel', onWheel, { passive: false });
    host.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    this.cleanup.push(() => {
      host.removeEventListener('wheel', onWheel);
      host.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    });
  }

  private tappable(c: Container, id: string, hit: Rectangle): void {
    c.eventMode = 'static';
    c.cursor = 'pointer';
    c.hitArea = hit;
    c.on('pointertap', () => {
      if (performance.now() > this.suppressTapUntil) this.handlers.onSelect(id);
    });
  }

  /** A crowned goat in the command chair, shown until a real Boss session sits there. A click opens the Boss. */
  private buildBossNpc(): { root: Container; rig: AnimalRig } {
    const root = new Container();
    const rig = buildAnimal('goat', ARCHETYPES.boss.color, { crown: true });
    rig.legs[0].visible = rig.legs[1].visible = false;
    root.addChild(rig.body);
    root.scale.set(CHAR_SCALE * BOSS_SCALE);
    this.tappable(root, 'boss', new Rectangle(-18, -50, 40, 58));
    root.position.set(BOSS_SEAT_X, floorY(BRIDGE));
    this.agentLayer.addChild(root);
    return { root, rig };
  }

  private refreshMonitors(): void {
    const occupant = new Map<string, AgentView>();
    for (const a of this.agents.values()) if (a.slot && !a.leaving) occupant.set(a.slot.id, a);
    for (const [slotId, g] of this.station.monitors) {
      const slot = SLOTS.find((s) => s.id === slotId)!;
      const a = occupant.get(slotId);
      const on = Boolean(a?.seated);
      drawMonitor(g, slot, on && a ? STATUS_COLOR[a.session.status] : 0x2b2f36, on);
      g.alpha = 1;
    }
  }

  // ---------------------------------------------------------- agents

  /** Creates a character. With `brief`, it beams in next to the Boss first; otherwise it appears at its place. */
  private spawn(session: Session, brief: boolean): void {
    const isBoss = session.archetype === 'boss';
    const root = new Container();
    const shadow = new Graphics().ellipse(0, 0, 12, 4).fill({ color: 0x000000, alpha: 0.3 });
    const ring = new Graphics().ellipse(0, 0, 18, 6).stroke({ color: 0xffffff, width: 2 });
    ring.visible = false;
    const rig = buildAnimal(isBoss ? 'goat' : speciesFor(session.id), ARCHETYPES[session.archetype].color, { crown: isBoss });
    root.addChild(shadow, ring, rig.legs[0], rig.legs[1], rig.body);
    root.scale.set(isBoss ? CHAR_SCALE * BOSS_SCALE : CHAR_SCALE);
    this.tappable(root, session.id, new Rectangle(-18, -46, 38, 54));
    const beamFx = new Graphics();
    const beamMask = new Graphics();
    root.addChild(beamMask);
    this.fxLayer.addChild(beamFx);
    this.agentLayer.addChild(root);

    const a: AgentView = {
      id: session.id, session, root, body: rig.body, legs: rig.legs, ring, beamFx, beamMask, deck: BRIDGE, x: 0, facing: 1, walking: false, seated: false,
      leaving: false, briefUntil: 0, celebrateUntil: 0,
    };
    this.agents.set(session.id, a);
    if (session.status !== 'stale') a.slot = this.claimSlot(a);
    if (this.dueForBreak(a)) this.assignBreak(a); // long idle at load: straight to the lounge
    const goal = brief && !isBoss ? this.briefingGoal() : this.desiredGoal(a);
    if (goal.key.startsWith('b:')) a.briefUntil = this.time + BRIEF_S;
    a.goal = goal;
    a.deck = goal.deck;
    a.x = goal.x;
    a.facing = goal.facing;
    a.beam = { phase: 'in', t: 0 };
  }

  private briefingGoal(): Goal {
    const busy = [...this.agents.values()].filter((o) => o.briefUntil > this.time).length;
    const spot = BRIEFING[busy % BRIEFING.length]!;
    return { key: `b:${spot.x}`, deck: spot.deck, x: spot.x, sit: false, facing: -1, lift: 0 };
  }

  private claimSlot(a: AgentView): Slot | undefined {
    const taken = new Set([...this.agents.values()].filter((o) => o !== a && !o.leaving && o.slot).map((o) => o.slot!.id));
    const zoneId = a.session.archetype;
    return SLOTS.find((s) => s.zone === zoneId && !taken.has(s.id)) ?? SLOTS.find((s) => s.zone === 'hot' && !taken.has(s.id));
  }

  /** Lounge seats for stale sessions. A seat is kept while valid; with more sleepers than seats, the extras beam out. */
  private assignLoungeSeats(): void {
    const taken = new Set<string>();
    for (const a of this.agents.values()) {
      if (a.leaving || a.session.status !== 'stale') a.lounge = undefined;
      else if (a.lounge) taken.add(a.lounge.key);
    }
    for (const a of [...this.agents.values()].filter((x) => !x.leaving && x.session.status === 'stale' && !x.lounge).sort((p, q) => p.id.localeCompare(q.id))) {
      const seat = LOUNGE_SEATS.find((l) => !taken.has(l.key));
      if (seat) {
        a.lounge = seat;
        taken.add(seat.key);
      } else this.sendOff(a);
    }
  }

  private desiredGoal(a: AgentView): Goal {
    const s = a.session;
    if (s.status === 'stale' && a.lounge) return { key: `l:${a.lounge.key}`, deck: a.lounge.deck, x: a.lounge.x, sit: true, facing: 1, lift: a.lounge.lift };
    const qi = this.queueIndex.get(a.id);
    if (s.status === 'question' && qi !== undefined) {
      const spot = QUEUE[Math.min(qi, QUEUE.length - 1)]!;
      return { key: `q:${qi}`, deck: spot.deck, x: spot.x, sit: false, facing: 1, lift: 0 };
    }
    if (s.status === 'idle' && a.wander) return { key: `w:${a.wander.key}`, deck: a.wander.deck, x: a.wander.x, sit: false, facing: a.wander.facing, lift: 0 };
    a.slot ??= this.claimSlot(a);
    if (!a.slot) return { key: 'standby', deck: LOUNGE, x: 420 + (hashId(a.id) % 5) * 12, sit: false, facing: 1, lift: 0 };
    return { key: `s:${a.slot.id}`, deck: a.slot.deck, x: seatX(a.slot), sit: true, facing: 1, lift: 0 };
  }

  /** Points the character at its current goal, unless it is leaving or still being briefed. */
  private retarget(a: AgentView): void {
    if (a.leaving || a.briefUntil > this.time) return;
    const goal = this.desiredGoal(a);
    if (goal.key === a.goal?.key) return;
    a.goal = goal;
    a.seated = false;
    if (!a.beam) this.startMove(a);
  }

  /** Walks to the goal when it is close on the same deck, otherwise beams there. */
  private startMove(a: AgentView): void {
    const g = a.goal;
    if (!g) return;
    if (g.deck === a.deck && Math.abs(g.x - a.x) <= MAX_WALK) a.walking = true;
    else a.beam = { phase: 'out', t: 0 };
  }

  private sendOff(a: AgentView): void {
    a.leaving = true;
    a.slot = undefined;
    a.wander = undefined;
    a.walking = false;
    a.seated = false;
    if (a.beam?.phase !== 'out') a.beam = { phase: 'out', t: 0 };
    this.refreshMonitors();
  }

  private removeAgent(a: AgentView): void {
    for (const c of [a.root, a.beamFx]) {
      c.parent?.removeChild(c);
      c.destroy({ children: true });
    }
    this.agents.delete(a.id);
  }

  // ------------------------------------------------------------ loop

  private dueForBreak(a: AgentView): boolean {
    // The Boss never leaves the Bridge.
    return a.session.archetype !== 'boss' && a.session.status === 'idle' && !a.leaving && !a.wander && Date.now() - a.session.lastEventAt > IDLE_BREAK_MS;
  }

  /** Pick a break spot, spread by id so characters on a break do not stack up. */
  private assignBreak(a: AgentView): void {
    const taken = new Set([...this.agents.values()].filter((o) => o !== a && o.wander).map((o) => o.wander!.key));
    const start = hashId(a.id) % BREAK_SPOTS.length;
    a.wander = BREAK_SPOTS.map((_, i) => BREAK_SPOTS[(start + i) % BREAK_SPOTS.length]!).find((p) => !taken.has(p.key)) ?? BREAK_SPOTS[start]!;
  }

  /** Movement is an event: a Ready character leaves its desk once, after a long idle, and stays on its break. */
  private maybeTakeBreak(a: AgentView): void {
    if (!a.seated || !this.dueForBreak(a)) return;
    this.assignBreak(a);
    this.retarget(a);
  }

  /**
   * The teleport: a column of light with rings running along it and sparks rising, drawn additively, while the
   * character dissolves into bands (or forms from them). Forming starts with a flash.
   */
  private drawBeam(a: AgentView, p: number): void {
    const g = a.beamFx;
    g.clear();
    a.beamMask.clear();
    if (!a.beam) {
      a.root.mask = null;
      return;
    }
    const k = Math.min(1, p);
    const glow = a.beam.phase === 'out' ? Math.sin(Math.min(1, k * 1.4) * Math.PI * 0.5) * (1 - k * 0.6) : Math.sin((1 - k) * Math.PI * 0.5 + 0.35);
    for (let i = 0; i < 5; i++) {
      const w = 8 + i * 9;
      for (let j = 0; j < 8; j++) {
        const fall = 1 - Math.abs(j - 3.5) / 4.5; // softer at both ends
        g.rect(-w / 2, -BEAM_H + j * (BEAM_H / 8), w, BEAM_H / 8).fill({ color: BEAM_COLOR, alpha: 0.1 * glow * fall });
      }
    }
    g.rect(-2, -BEAM_H, 4, BEAM_H).fill({ color: 0xffffff, alpha: 0.5 * glow });
    g.ellipse(0, -BEAM_H, 24, 5).fill({ color: BEAM_COLOR, alpha: 0.6 * glow });
    for (let r = 0; r < 3; r++) {
      const y = -BEAM_H * ((this.time * 1.3 + r / 3) % 1);
      g.ellipse(0, y, 21, 4.5).stroke({ color: 0xffffff, width: 1.5, alpha: 0.7 * glow });
    }
    const seed = hashId(a.id);
    for (let i = 0; i < 22; i++) {
      const rise = (this.time * (70 + pseudo(seed + i) * 90) + pseudo(seed + i * 3) * BEAM_H) % BEAM_H;
      const x = Math.sin(this.time * 3 + i) * 13 * pseudo(seed + i * 5);
      const twinkle = 0.8 + Math.abs(Math.sin(this.time * 9 + i)) * 1.4;
      g.circle(x, -rise, twinkle).fill({ color: 0xffffff, alpha: glow });
    }
    g.ellipse(0, 0, 26, 6).fill({ color: BEAM_COLOR, alpha: 0.45 * glow });
    if (a.beam.phase === 'in' && k < 0.18) g.ellipse(0, -48, 36, 60).fill({ color: 0xffffff, alpha: 0.5 * (1 - k / 0.18) });
    g.position.set(a.x, floorY(a.deck));

    // Bands of the character, in its own pixels: dissolving removes them at random, forming adds them back.
    for (let y = -56; y < 6; y += BAND) {
      const r = pseudo(seed + y * 7);
      if (a.beam.phase === 'out' ? r > k : r < k) a.beamMask.rect(-30, y, 60, BAND);
    }
    a.beamMask.fill(0xffffff);
    a.root.mask = a.beamMask;
  }

  /** Advances a beam. Returns false when the character beamed out for good and was removed. */
  private stepBeam(a: AgentView, dt: number): boolean {
    const b = a.beam!;
    b.t += dt;
    if (b.t < BEAM_S) return true;
    if (b.phase === 'out') {
      if (a.leaving || !a.goal) {
        this.removeAgent(a);
        return false;
      }
      a.deck = a.goal.deck;
      a.x = a.goal.x;
      a.beam = { phase: 'in', t: 0 };
      return true;
    }
    a.beam = undefined;
    a.beamFx.clear();
    this.arrive(a);
    return true;
  }

  private stepWalk(a: AgentView, dt: number): void {
    const g = a.goal!;
    const dx = g.x - a.x;
    const step = WALK_SPEED * dt;
    if (Math.abs(dx) > 0.5) a.facing = dx > 0 ? 1 : -1;
    if (Math.abs(dx) <= step) {
      a.x = g.x;
      a.walking = false;
      this.arrive(a);
    } else a.x += Math.sign(dx) * step;
  }

  /** At the goal: sit or stand facing the right way. Not there (the goal changed while beaming): move on. */
  private arrive(a: AgentView): void {
    const g = a.goal;
    if (!g) return;
    if (g.deck !== a.deck || Math.abs(g.x - a.x) > 1) {
      this.startMove(a);
      return;
    }
    a.seated = g.sit;
    a.facing = g.facing;
    this.refreshMonitors();
  }

  private update(dt: number): void {
    this.time += dt;
    this.floater.y = Math.sin(this.time * 0.9) * 5;
    this.station.tick(this.time);
    this.bossNpc.rig.body.y = 6 + Math.sin(this.time * 2) * 0.5;

    for (const a of [...this.agents.values()]) {
      if (a.briefUntil && a.briefUntil <= this.time) {
        a.briefUntil = 0;
        this.retarget(a);
      }
      this.maybeTakeBreak(a);
      if (a.beam && !this.stepBeam(a, dt)) continue;
      else if (!a.beam && a.walking) this.stepWalk(a, dt);
      this.render(a);
    }
  }

  /** Puts a character on screen: position, the pose for what its session does, and the beam fade. */
  private render(a: AgentView): void {
    const s = a.session;
    const moving = a.walking;
    const sitting = a.seated && !moving && !a.beam;
    const onBreak = Boolean(a.wander) && !moving && a.goal?.key.startsWith('w:') === true;
    const kind = moving || a.beam ? null : kindOf(s, onBreak);
    // Seated motion follows what the session is doing: hammering keys for edits and commands, small nods while
    // reading, slow sway while thinking, a slump on error, a few hops right after finishing a turn.
    const t = this.time + a.x / 40;
    let bob = 0;
    let tilt = 0;
    if (sitting) {
      if (kind === 'run' || kind === 'edit') bob = Math.sin(t * 17) * 1.4;
      else if (kind === 'read' || kind === 'find' || kind === 'web' || kind === 'mcp' || kind === 'sub') { bob = Math.sin(t * 6) * 0.7; tilt = Math.sin(t * 1.5) * 0.05; }
      else if (kind === 'think') { bob = Math.sin(t * 2) * 0.5; tilt = Math.sin(t * 1.1) * 0.06; }
      else if (kind === 'error') { bob = 3; tilt = 0.14; }
      else bob = Math.sin(t * 1.3) * 0.3; // Ready: relaxed
    } else if (!moving) bob = Math.sin(t * 2) * 0.8; // standing in the queue, at a brief or on a break
    const hop = moving ? Math.abs(Math.sin(this.time * 12)) * 3 : this.time < a.celebrateUntil ? Math.abs(Math.sin(this.time * 14)) * 5 : 0;
    a.body.y = (sitting ? 6 : 0) - hop + bob;
    a.body.rotation = tilt * a.facing;
    a.body.scale.x = a.facing;
    a.legs[0].visible = a.legs[1].visible = !sitting;
    a.legs[0].y = moving ? Math.sin(this.time * 12) * 2.5 : 0;
    a.legs[1].y = moving ? -Math.sin(this.time * 12) * 2.5 : 0;
    a.legs[0].scale.x = a.legs[1].scale.x = a.facing;
    if (a.slot && sitting) {
      const m = this.station.monitors.get(a.slot.id);
      if (m) m.alpha = kind === 'run' || kind === 'edit' ? 0.7 + 0.3 * Math.abs(Math.sin(this.time * 9)) : 1;
    }

    const p = a.beam ? a.beam.t / BEAM_S : 1;
    const fade = a.beam ? (a.beam.phase === 'out' ? 1 - p : p) : 1;
    this.drawBeam(a, p);
    const lift = sitting ? (a.goal?.lift ?? 0) : 0;
    const floor = floorY(a.deck);
    a.root.position.set(a.x, floor - lift);
    a.root.alpha = (0.35 + 0.65 * fade) * (s.status === 'stale' ? 0.72 : 1);
    a.ring.visible = this.selectedId === a.id;
  }
}
