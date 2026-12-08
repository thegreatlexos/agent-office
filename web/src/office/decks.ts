import { ARCHETYPES, type ArchetypeId } from '@ao/shared';

/** Width of every deck, in world pixels. */
export const STATION_W = 960;
/** Height of a work deck, floor to floor. The Bridge is taller. */
export const DECK_H = 150;
export const BRIDGE_H = 250;
/** Room above the top deck for the roof and its antenna. */
export const ROOF_H = 70;
/** How far a seated character sits to the left of its desk's centre. */
export const SEAT_OFFSET = 34;

export type ZoneId = ArchetypeId | 'lounge' | 'hot';

/** A part of a deck that belongs to one agent type (or the lounge and hot desks), from x0 to x1. */
export interface Zone {
  id: ZoneId;
  label: string;
  color: number;
  x0: number;
  x1: number;
}

/** One floor of the station, for one agent type (or the hot desks, or the lounge). Deck 0, the Bridge, is on top. */
export interface Deck {
  name: string;
  zone: Zone;
  height: number;
}

/** A place on a deck. */
export interface Spot {
  deck: number;
  x: number;
}

/** A desk on a deck; `x` is its centre and the character sits at `x - SEAT_OFFSET`, facing right. */
export interface Slot extends Spot {
  id: string;
  zone: ZoneId;
}

/** A seat in the lounge for a session that is inactive for hours: `lift` raises the character onto the cushion. */
export interface LoungeSeat extends Spot {
  key: string;
  lift: number;
}

/** A spot to stand at during a break, with the way the character faces there. */
export interface BreakSpot extends Spot {
  key: string;
  facing: 1 | -1;
}

const deck = (id: ArchetypeId, height = DECK_H): Deck => {
  const label = ARCHETYPES[id].label.toUpperCase();
  return { name: id === 'boss' ? 'BRIDGE' : label, height, zone: { id, label, color: ARCHETYPES[id].color, x0: 0, x1: STATION_W } };
};

export const DECKS: Deck[] = [
  deck('boss', BRIDGE_H),
  deck('coder'),
  deck('improver'),
  deck('quality'),
  deck('designer'),
  deck('diary'),
  deck('sports'),
  deck('qa'),
  deck('finance'),
  { name: 'HOT DESKS', height: DECK_H, zone: { id: 'hot', label: 'HOT DESKS', color: 0x9aa5b1, x0: 0, x1: STATION_W } },
  { name: 'LOUNGE', height: DECK_H, zone: { id: 'lounge', label: 'LOUNGE', color: 0xd9a066, x0: 0, x1: STATION_W } },
];

export const BRIDGE = 0;
export const LOUNGE = DECKS.length - 1;
/** The deck an agent type works on. */
export const deckOf = (zone: ZoneId): number => DECKS.findIndex((d) => d.zone.id === zone);

const floors = DECKS.reduce<number[]>((acc, d, i) => [...acc, (acc[i - 1] ?? ROOF_H) + d.height], []);

/** World y of a deck's floor. */
export const floorY = (d: number): number => floors[d]!;
/** World y of the top of a deck's room, below the slab of the deck above. */
export const roomTop = (d: number): number => floorY(d) - DECKS[d]!.height + 8;
/** World y of the bottom of the hull. */
export const STATION_BOTTOM = floorY(LOUNGE) + 36;

const desks = (zoneId: ZoneId, xs: number[]): Slot[] => xs.map((x) => ({ id: `${zoneId}-${x}`, zone: zoneId, deck: deckOf(zoneId), x }));

/** The Boss's place on the Bridge: the command chair. */
export const BOSS_SLOT: Slot = { id: 'boss', zone: 'boss', deck: BRIDGE, x: 520 };

const WORK = [120, 250, 380];

export const SLOTS: Slot[] = [
  BOSS_SLOT,
  ...desks('coder', [110, 220, 330, 440, 550, 660]),
  ...desks('improver', WORK),
  ...desks('quality', WORK),
  ...desks('designer', WORK),
  ...desks('diary', WORK),
  ...desks('sports', WORK),
  ...desks('qa', WORK),
  ...desks('finance', WORK),
  ...desks('hot', [120, 240, 360, 480]),
];

/** Where sessions that wait on the user stand on the Bridge, behind the command chair and facing it: first in line nearest. */
export const QUEUE: Spot[] = [440, 400, 360, 320, 280].map((x) => ({ deck: BRIDGE, x }));

/** Where a new session beams in for its brief: in front of the command chair, facing it. */
export const BRIEFING: Spot[] = [610, 648].map((x) => ({ deck: BRIDGE, x }));

export const LOUNGE_SEATS: LoungeSeat[] = [
  { key: 'sofa-a', deck: LOUNGE, x: 140, lift: 10 },
  { key: 'sofa-b', deck: LOUNGE, x: 190, lift: 10 },
  { key: 'sofa-c', deck: LOUNGE, x: 240, lift: 10 },
  { key: 'pod-a', deck: LOUNGE, x: 330, lift: 6 },
  { key: 'pod-b', deck: LOUNGE, x: 375, lift: 6 },
];

export const BREAK_SPOTS: BreakSpot[] = [
  { key: 'bar-a', deck: LOUNGE, x: 450, facing: 1 },
  { key: 'bar-b', deck: LOUNGE, x: 500, facing: 1 },
  { key: 'arcade', deck: LOUNGE, x: 560, facing: 1 },
  { key: 'window', deck: LOUNGE, x: 60, facing: -1 },
  { key: 'holo', deck: LOUNGE, x: 292, facing: 1 },
];
