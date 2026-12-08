import { Container, Graphics } from 'pixi.js';
import { BOSS_SLOT, BRIDGE, DECKS, ROOF_H, SEAT_OFFSET, SLOTS, STATION_BOTTOM, STATION_W, floorY, roomTop, type Slot, type ZoneId } from './decks';
import { mix, pseudo, shade } from './color';
import { makeText } from './text';

const HULL = 0x2a3144;
const HULL_EDGE = 0x56637f;
const INTERIOR = 0x141a27;
const FLOOR = 0x3a4459;
const GLOW = 0x9be7ff;

type Tick = (t: number) => void;

/** The station's drawn scene and the parts that move. */
export interface Station {
  /** One screen per desk, by slot id: the office redraws it in the colour of its occupant's status. */
  monitors: Map<string, Graphics>;
  /** Moves the lights, screens, reactor and thrusters to `time` (seconds). */
  tick(time: number): void;
}

/** Where the Boss sits: the command chair on the Bridge. */
export const BOSS_SEAT_X = BOSS_SLOT.x;

/**
 * Draws the station into `layer`, behind the crew: the hull, one room per deck, desks, the Bridge and the props of each
 * deck. Returns the desk screens and a tick for the animated parts.
 */
export function buildStation(layer: Container): Station {
  const ticks: Tick[] = [];
  const add = (c: Container) => layer.addChild(c);
  add(drawHull(ticks));
  DECKS.forEach((_, d) => add(drawRoom(d)));
  add(drawBridge(ticks));
  DECKS.forEach((deck, d) => {
    const draw = DECK_PROPS[deck.zone.id];
    if (draw) add(draw(floorY(d), roomTop(d), ticks));
  });
  const furniture = new Graphics();
  const monitors = new Map<string, Graphics>();
  for (const slot of SLOTS) {
    if (slot.id !== 'boss') drawDesk(furniture, slot);
    monitors.set(slot.id, new Graphics());
  }
  add(furniture);
  for (const m of monitors.values()) add(m);
  DECKS.forEach((_, d) => add(deckTab(d)));
  return { monitors, tick: (t) => ticks.forEach((f) => f(t)) };
}

/** Draws a desk's screen in `color`; for the Boss, the panel on the command chair's armrest. */
export function drawMonitor(g: Graphics, slot: Slot, color: number, on: boolean): void {
  const f = floorY(slot.deck);
  g.clear();
  if (slot.id === 'boss') {
    g.roundRect(slot.x + 10, f - 34, 22, 7, 2).fill(on ? mix(color, 0xffffff, 0.2) : color).stroke({ color: 0x1b202b, width: 1.5 });
    return;
  }
  const w = 24, h = 17, x = slot.x - 4, y = f - 60;
  g.rect(x + w / 2 - 1.5, y + h, 3, 7).fill(0x2b3242);
  g.roundRect(x - 2, y - 2, w + 4, h + 4, 3).fill(0x1b202b);
  g.roundRect(x, y, w, h, 2).fill(on ? mix(color, 0xffffff, 0.15) : color);
  if (on) g.rect(x + 3, y + 4, w * 0.55, 2).fill({ color: 0xffffff, alpha: 0.5 }).rect(x + 3, y + 9, w * 0.35, 2).fill({ color: 0xffffff, alpha: 0.35 });
}

// ------------------------------------------------------------------ hull

function drawHull(ticks: Tick[]): Container {
  const c = new Container();
  const g = new Graphics();
  const top = ROOF_H - 12;
  g.poly([30, top, STATION_W - 30, top, STATION_W / 2 + 170, top - 40, STATION_W / 2 - 170, top - 40]).fill(0x343c52).stroke({ color: HULL_EDGE, width: 2 });
  g.rect(STATION_W / 2 - 2, top - 88, 4, 48).fill(0x8b97b0);
  g.rect(STATION_W / 2 - 26, top - 52, 52, 4).fill(0x8b97b0);
  g.roundRect(-24, top, STATION_W + 48, STATION_BOTTOM - top, 16).fill(HULL).stroke({ color: HULL_EDGE, width: 3 });
  for (const ex of [STATION_W * 0.28, STATION_W * 0.72]) {
    g.poly([ex - 50, STATION_BOTTOM - 2, ex + 50, STATION_BOTTOM - 2, ex + 34, STATION_BOTTOM + 26, ex - 34, STATION_BOTTOM + 26]).fill(0x3b4459).stroke({ color: HULL_EDGE, width: 2 });
  }
  c.addChild(g);
  const name = makeText('AGENT OFFICE', 20, 0xffe3f6, true, 14);
  name.anchor.set(0.5);
  name.position.set(STATION_W / 2, top - 20);
  name.style.stroke = { color: 0xff5fd2, width: 3 };
  const beacon = new Graphics().circle(STATION_W / 2, top - 92, 6).fill(0xff4d6d).circle(STATION_W / 2, top - 92, 13).fill({ color: 0xff4d6d, alpha: 0.25 });
  const flame = new Graphics();
  for (const ex of [STATION_W * 0.28, STATION_W * 0.72]) {
    flame.ellipse(ex, STATION_BOTTOM + 44, 30, 22).fill({ color: 0x38bdf8, alpha: 0.25 });
    flame.ellipse(ex, STATION_BOTTOM + 38, 18, 13).fill({ color: GLOW, alpha: 0.55 });
    flame.ellipse(ex, STATION_BOTTOM + 32, 8, 6).fill({ color: 0xffffff, alpha: 0.9 });
  }
  c.addChild(name, beacon, flame);
  ticks.push((t) => {
    beacon.alpha = Math.sin(t * 3) > 0.4 ? 1 : 0.25;
    flame.alpha = 0.6 + 0.25 * Math.sin(t * 7);
  });
  return c;
}

// ----------------------------------------------------------------- rooms

function drawRoom(d: number): Graphics {
  const g = new Graphics();
  const f = floorY(d), top = roomTop(d), z = DECKS[d]!.zone;
  g.rect(0, top, STATION_W, f - top).fill(d === BRIDGE ? 0x0e1320 : INTERIOR);
  g.rect(0, top, STATION_W, f - top).fill({ color: z.color, alpha: 0.07 });
  for (let x = 80; x < STATION_W; x += 80) g.rect(x, top + 14, 1, f - top - 14).fill({ color: 0xffffff, alpha: 0.035 });
  g.rect(24, top + 4, STATION_W - 48, 3).fill({ color: GLOW, alpha: 0.3 });
  g.rect(0, f, STATION_W, d === DECKS.length - 1 ? STATION_BOTTOM - f - 12 : 8).fill(FLOOR);
  g.rect(0, f, STATION_W, 2).fill({ color: z.color, alpha: 0.75 });
  return g;
}

function deckTab(d: number): Container {
  const c = new Container();
  const top = roomTop(d), color = DECKS[d]!.zone.color;
  const h = floorY(d) - top - 22;
  c.addChild(new Graphics().roundRect(-54, top + 6, 26, h, 7).fill(shade(color, 0.42)).stroke({ color, width: 1.5 }));
  const t = makeText(`${String(d + 1).padStart(2, '0')} · ${DECKS[d]!.name}`, 10, 0xffffff, true, 4);
  t.anchor.set(0.5);
  t.rotation = -Math.PI / 2;
  t.position.set(-41, top + 6 + h / 2);
  c.addChild(t);
  return c;
}

/** A window in the back wall with stars behind it. */
function porthole(g: Graphics, x: number, y: number, w: number, h: number, seed: number): void {
  g.roundRect(x, y, w, h, 10).fill(0x05070d).stroke({ color: 0x4b5872, width: 3 });
  for (let i = 0; i < Math.round((w * h) / 900); i++) {
    g.circle(x + 6 + pseudo(seed + i) * (w - 12), y + 6 + pseudo(seed + i * 7) * (h - 12), pseudo(i + seed * 3) > 0.8 ? 1.6 : 0.9).fill({ color: 0xffffff, alpha: 0.85 });
  }
}

// ------------------------------------------------------------- furniture

function drawChair(g: Graphics, x: number, f: number): void {
  g.roundRect(x - 17, f - 44, 5, 26, 2).fill(0x3f4656);
  g.roundRect(x - 15, f - 21, 28, 5, 2).fill(0x4b5366);
  g.rect(x - 1, f - 16, 3, 12).fill(0x2b3242);
  g.roundRect(x - 11, f - 4, 24, 3, 1.5).fill(0x2b3242);
}

function drawDesk(g: Graphics, slot: Slot): void {
  const f = floorY(slot.deck), x = slot.x;
  drawChair(g, x - SEAT_OFFSET, f);
  g.roundRect(x - 26, f - 36, 58, 5, 2).fill(0x8892a6);
  g.rect(x + 22, f - 31, 6, 31).fill(0x5b6476);
  g.roundRect(x - 2, f - 31, 22, 14, 2).fill(0x6b7487);
  if (pseudo(x + slot.deck * 13) > 0.55) g.roundRect(x + 20, f - 44, 6, 8, 1.5).fill(0xf472b6); // a mug
}

function plant(g: Graphics, x: number, f: number): void {
  g.roundRect(x - 9, f - 16, 18, 16, 3).fill(0x64748b);
  g.circle(x, f - 26, 11).fill(0x3f9d57).circle(x - 8, f - 21, 8).fill(0x4cb868).circle(x + 8, f - 22, 8).fill(0x358a4a);
}

/** A wall screen with a few bars, in `color`. */
function wallScreen(g: Graphics, x: number, y: number, w: number, h: number, color: number, seed: number): void {
  g.roundRect(x, y, w, h, 4).fill(0x0b1220).stroke({ color, width: 1.5 });
  const n = Math.max(3, Math.floor(w / 12));
  for (let i = 0; i < n; i++) {
    const bh = (0.25 + pseudo(seed + i) * 0.6) * (h - 10);
    g.rect(x + 6 + i * ((w - 12) / n), y + h - 5 - bh, (w - 12) / n - 3, bh).fill({ color, alpha: 0.75 });
  }
}

// ---------------------------------------------------------------- bridge

/**
 * The Bridge, the ship's front to the right: a raised rear platform with stations and a railing, the command chair on
 * its dais, two helm consoles, and the main viewscreen with star streaks.
 */
function drawBridge(ticks: Tick[]): Container {
  const c = new Container();
  const g = new Graphics();
  const f = floorY(BRIDGE), top = roomTop(BRIDGE);
  // ceiling: a curved panel with a light ring above the command chair
  g.poly([0, top, STATION_W, top, STATION_W, top + 26, STATION_W * 0.62, top + 44, STATION_W * 0.3, top + 44, 0, top + 26]).fill(0x1b2233);
  g.ellipse(BOSS_SLOT.x, top + 44, 150, 6).fill({ color: GLOW, alpha: 0.35 });
  // rear platform with stations and a railing
  const px0 = 24, px1 = 262, ph = 28;
  g.rect(px0, f - ph, px1 - px0, ph).fill(0x262e40);
  g.rect(px0, f - ph, px1 - px0, 3).fill({ color: 0xf59e0b, alpha: 0.7 });
  [0x38bdf8, 0x22c55e, 0xf59e0b].forEach((color, i) => {
    const sx = 66 + i * 76;
    wallScreen(g, sx - 30, top + 64, 60, 40, color, sx);
    g.poly([sx - 26, f - ph, sx + 26, f - ph, sx + 20, f - ph - 34, sx - 20, f - ph - 34]).fill(0x3b4459);
    g.rect(sx - 20, f - ph - 38, 40, 4).fill(0x6b7690);
    for (let k = 0; k < 4; k++) g.circle(sx - 12 + k * 8, f - ph - 24, 2).fill([0x22c55e, 0xef4444, 0x38bdf8, 0xfbbf24][k]!);
  });
  g.rect(px0 + 6, f - ph - 40, px1 - px0 - 6, 4).fill(0x8b97b0);
  for (let x = px0 + 10; x <= px1; x += 38) g.rect(x, f - ph - 40, 3, 40).fill(0x6b7690);
  g.rect(px1 - 3, f - ph, 6, ph).fill(0x8b97b0);
  // command dais and chair
  g.ellipse(BOSS_SLOT.x + 4, f - 1, 74, 7).fill(0x3b2f4f).ellipse(BOSS_SLOT.x + 4, f - 3, 62, 4).fill({ color: 0xa78bfa, alpha: 0.35 });
  const cx = BOSS_SLOT.x;
  g.roundRect(cx - 24, f - 82, 12, 64, 5).fill(0x7c2d3a);
  g.roundRect(cx - 22, f - 86, 8, 8, 3).fill(0x9f3a4b);
  g.roundRect(cx - 22, f - 26, 44, 9, 3).fill(0x9f3a4b);
  g.roundRect(cx + 6, f - 36, 30, 6, 3).fill(0x6b2532);
  g.rect(cx - 3, f - 17, 7, 14).fill(0x2b3242);
  g.roundRect(cx - 16, f - 5, 34, 5, 2).fill(0x2b3242);
  // helm consoles, low so the chair sees the viewscreen
  for (const hx of [700, 752]) {
    g.poly([hx - 24, f, hx + 24, f, hx + 18, f - 30, hx - 18, f - 30]).fill(0x3b4459).stroke({ color: 0x8b97b0, width: 1 });
    g.poly([hx - 22, f - 30, hx + 22, f - 30, hx + 26, f - 38, hx - 14, f - 40]).fill(0x4b5570);
    for (let i = 0; i < 4; i++) g.rect(hx - 14 + i * 8, f - 37, 5, 3).fill([0x38bdf8, 0x22c55e, 0xfbbf24, 0xef4444][i]!);
  }
  // main viewscreen
  const vx = 786, vy = top + 56, vw = 158, vh = f - top - 92;
  g.roundRect(vx - 8, vy - 8, vw + 16, vh + 16, 14).fill(0x2b3346).stroke({ color: 0x8b97b0, width: 2 });
  g.roundRect(vx, vy, vw, vh, 8).fill(0x03050b);
  c.addChild(g);

  const streaks = new Graphics();
  const lights = new Graphics();
  c.addChild(streaks, lights);
  ticks.push((t) => {
    streaks.clear();
    for (let i = 0; i < 26; i++) {
      const speed = 60 + pseudo(i) * 140;
      const len = 8 + pseudo(i + 9) * 30;
      const x = vx + vw - ((t * speed + pseudo(i + 3) * vw) % (vw + len));
      const y = vy + 6 + pseudo(i + 17) * (vh - 12);
      const x0 = Math.max(vx + 2, x), x1 = Math.min(vx + vw - 2, x + len);
      if (x1 > x0) streaks.rect(x0, y, x1 - x0, pseudo(i + 5) > 0.7 ? 2 : 1).fill({ color: 0xffffff, alpha: 0.4 + pseudo(i + 7) * 0.6 });
    }
    lights.clear();
    for (let i = 0; i < 6; i++) lights.circle(110 + i * 150, top + 16, 2.5).fill({ color: GLOW, alpha: 0.3 + 0.7 * Math.max(0, Math.sin(t * 2 + i)) });
  });
  return c;
}

// ----------------------------------------------------------------- props

type DrawProps = (f: number, top: number, ticks: Tick[]) => Container;

const props = (draw: (g: Graphics, f: number, top: number) => void): DrawProps => (f, top) => {
  const g = new Graphics();
  draw(g, f, top);
  return g;
};

function serverRack(g: Graphics, x: number, f: number): Graphics {
  g.roundRect(x, f - 118, 48, 118, 4).fill(0x1f2533).stroke({ color: 0x4b5872, width: 1.5 });
  const leds = new Graphics();
  for (let r = 0; r < 9; r++) for (let k = 0; k < 3; k++) leds.circle(x + 12 + k * 12, f - 106 + r * 12, 2).fill(pseudo(r * 3 + k + x) > 0.5 ? 0x22c55e : 0x38bdf8);
  return leds;
}

/** Props per deck, by zone. They stand against the back wall, behind the crew. */
const DECK_PROPS: Partial<Record<ZoneId, DrawProps>> = {
  coder: (f, top, ticks) => {
    const c = new Container();
    const g = new Graphics();
    const leds = serverRack(g, 760, f);
    const leds2 = serverRack(g, 816, f);
    wallScreen(g, 470, top + 22, 110, 44, 0xa78bfa, 3);
    plant(g, 910, f);
    c.addChild(g, leds, leds2);
    ticks.push((t) => {
      leds.alpha = 0.55 + 0.45 * Math.abs(Math.sin(t * 2.3));
      leds2.alpha = 0.55 + 0.45 * Math.abs(Math.cos(t * 1.7));
    });
    return c;
  },
  improver: (f, top, ticks) => {
    const c = new Container();
    const g = new Graphics();
    g.roundRect(540, f - 40, 150, 6, 2).fill(0x8892a6).rect(550, f - 34, 6, 34).fill(0x5b6476).rect(674, f - 34, 6, 34).fill(0x5b6476);
    for (let i = 0; i < 5; i++) g.rect(560 + i * 24, top + 40, 4, 30 + pseudo(i) * 20).fill(0x94a3b8);
    g.rect(548, top + 36, 136, 4).fill(0x64748b);
    g.roundRect(890, top + 10, 40, f - top - 10, 14).fill(0x0b1220).stroke({ color: 0x8b97b0, width: 2 });
    const core = new Graphics();
    c.addChild(g, core);
    ticks.push((t) => {
      core.clear();
      const span = f - top - 30;
      for (let i = 0; i < 5; i++) core.roundRect(896, top + 18 + ((t * 40 + i * (span / 5)) % span), 28, 8, 4).fill({ color: GLOW, alpha: 0.5 });
      core.roundRect(901, top + 14, 18, f - top - 18, 9).fill({ color: 0x38bdf8, alpha: 0.25 + 0.15 * Math.sin(t * 4) });
    });
    return c;
  },
  quality: (f, top, ticks) => {
    const c = new Container();
    const g = new Graphics();
    g.roundRect(520, top + 30, 70, 52, 4).fill(0xe2e8f0).stroke({ color: 0x64748b, width: 2 });
    for (let i = 0; i < 4; i++) g.rect(530, top + 40 + i * 10, 24 + pseudo(i) * 24, 4).fill(i === 2 ? 0xef4444 : 0x22c55e);
    g.rect(740, f - 104, 10, 104).fill(0x64748b).rect(850, f - 104, 10, 104).fill(0x64748b).rect(740, f - 110, 120, 8).fill(0x8b97b0);
    const scan = new Graphics();
    c.addChild(g, scan);
    ticks.push((t) => {
      const y = f - 100 + ((Math.sin(t * 1.6) + 1) / 2) * 96;
      scan.clear().rect(750, y, 100, 2).fill({ color: 0xf43f5e, alpha: 0.85 }).rect(750, y - 6, 100, 12).fill({ color: 0xf43f5e, alpha: 0.12 });
    });
    return c;
  },
  designer: (f, top, ticks) => {
    const c = new Container();
    const g = new Graphics();
    g.poly([560, f, 590, f - 96, 620, f]).stroke({ color: 0xb98b5a, width: 3 });
    g.roundRect(562, f - 104, 56, 44, 2).fill(0xf8fafc).circle(580, f - 86, 8).fill(0xf472b6).rect(592, f - 78, 18, 10).fill(0x38bdf8);
    g.roundRect(760, f - 30, 70, 30, 4).fill(0x334155);
    g.poly([770, f - 30, 820, f - 30, 850, f - 110, 740, f - 110]).fill({ color: 0x67e8f9, alpha: 0.1 });
    const ring = new Graphics();
    c.addChild(g, ring);
    ticks.push((t) => {
      ring.clear().ellipse(795, f - 80, 22 * Math.abs(Math.cos(t * 1.2)) + 3, 22).stroke({ color: 0x67e8f9, width: 1.8, alpha: 0.85 });
    });
    return c;
  },
  diary: props((g, f) => {
    for (const x0 of [560, 820]) {
      g.roundRect(x0, f - 104, 62, 104, 3).fill(0x1f2533).stroke({ color: 0x4b5872, width: 1.5 });
      for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) g.roundRect(x0 + 6 + k * 14, f - 96 + r * 24, 10, 14, 2).fill(mix(0x7c3aed, 0x22d3ee, pseudo(r * 4 + k + x0)));
    }
    plant(g, 720, f);
  }),
  sports: (f, top, ticks) => {
    const c = new Container();
    const g = new Graphics();
    g.poly([560, f - 4, 700, f - 4, 690, f - 18, 570, f - 18]).fill(0x334155).rect(680, f - 70, 6, 52).fill(0x64748b).roundRect(670, f - 76, 26, 8, 3).fill(0x94a3b8);
    g.roundRect(780, top + 26, 150, 66, 6).fill(0x0b1220).stroke({ color: 0x22c55e, width: 1.5 });
    const pulse = new Graphics();
    c.addChild(g, pulse);
    ticks.push((t) => {
      pulse.clear();
      const y0 = top + 60;
      pulse.moveTo(788, y0);
      for (let x = 0; x <= 134; x += 4) {
        const ph = (x / 134 + t * 0.6) % 1;
        const spike = ph > 0.45 && ph < 0.5 ? -24 : ph >= 0.5 && ph < 0.55 ? 14 : 0;
        pulse.lineTo(788 + x, y0 + spike);
      }
      pulse.stroke({ color: 0x4ade80, width: 2 });
    });
    return c;
  },
  qa: (f, top, ticks) => {
    const c = new Container();
    const g = new Graphics();
    g.circle(580, top + 64, 32).fill(0x052e16).stroke({ color: 0x22c55e, width: 2 }).circle(580, top + 64, 19).stroke({ color: 0x22c55e, width: 1, alpha: 0.6 });
    g.roundRect(740, f - 40, 180, 40, 4).fill(0x374151);
    for (let i = 0; i < 6; i++) g.roundRect(752 + i * 28, f - 60, 20, 20, 3).fill(0x1f2937).circle(762 + i * 28, f - 50, 3).fill(i === 4 ? 0xef4444 : 0x22c55e);
    const sweep = new Graphics();
    c.addChild(g, sweep);
    ticks.push((t) => {
      const a = t * 1.8;
      sweep.clear().moveTo(580, top + 64).lineTo(580 + Math.cos(a) * 30, top + 64 + Math.sin(a) * 30).stroke({ color: 0x86efac, width: 2 });
    });
    return c;
  },
  finance: props((g, f, top) => {
    wallScreen(g, 540, top + 26, 140, 66, 0xfbbf24, 11);
    g.roundRect(820, f - 76, 72, 76, 6).fill(0x475569).stroke({ color: 0x94a3b8, width: 2 });
    g.circle(856, f - 40, 16).stroke({ color: 0xcbd5e1, width: 3 }).circle(856, f - 40, 3).fill(0xcbd5e1);
  }),
  hot: props((g, f, top) => {
    plant(g, 600, f);
    g.roundRect(690, f - 64, 34, 64, 4).fill(0x475569).roundRect(696, f - 56, 22, 14, 2).fill(0x0ea5e9).roundRect(700, f - 30, 14, 10, 2).fill(0xf8fafc);
    porthole(g, 780, top + 30, 150, 82, 19);
  }),
  lounge: props((g, f, top) => {
    porthole(g, 16, top + 34, 86, 78, 7);
    g.roundRect(108, f - 46, 166, 26, 9).fill(0x6d28d9);
    g.roundRect(104, f - 24, 174, 18, 6).fill(0x7c3aed);
    g.rect(116, f - 6, 6, 6).fill(0x2b3242).rect(260, f - 6, 6, 6).fill(0x2b3242);
    for (const px of [330, 375]) g.ellipse(px, f - 9, 21, 11).fill(0xf59e0b);
    g.roundRect(282, f - 18, 20, 18, 3).fill(0x334155);
    g.poly([292, f - 18, 284, f - 46, 300, f - 46]).fill({ color: 0x67e8f9, alpha: 0.3 });
    g.rect(286, f - 58, 12, 12).stroke({ color: 0x67e8f9, width: 1.5 });
    g.roundRect(468, top + 30, 92, 8, 2).fill(0x4b5872);
    for (let i = 0; i < 6; i++) g.roundRect(474 + i * 14, top + 14, 8, 16, 2).fill([0x22c55e, 0xef4444, 0x38bdf8][i % 3]!);
    g.roundRect(470, f - 40, 92, 40, 4).fill(0x374151);
    g.rect(470, f - 40, 92, 4).fill(0xd9a066);
    g.roundRect(582, f - 74, 30, 74, 4).fill(0x1e1b4b).stroke({ color: 0xa78bfa, width: 1.5 });
    g.roundRect(587, f - 66, 20, 18, 2).fill(0x22d3ee);
    plant(g, 642, f);
    porthole(g, 700, top + 30, 230, 84, 23);
  }),
};
