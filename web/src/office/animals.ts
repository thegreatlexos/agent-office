import { Container, Graphics } from 'pixi.js';
import { shade } from './color';

export const SPECIES = ['duck', 'goat', 'croc', 'frog', 'penguin', 'capybara'] as const;
export type Species = (typeof SPECIES)[number];

/** Every other agent gets a stable species from its id. Goats are reserved for the Boss. */
const WORKER_SPECIES = SPECIES.filter((sp) => sp !== 'goat');

export function speciesFor(id: string): Species {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return WORKER_SPECIES[h % WORKER_SPECIES.length]!;
}

export interface AnimalRig {
  body: Container;
  legs: [Graphics, Graphics];
}

const FEET: Record<Species, number> = {
  duck: 0xff8a1f, goat: 0x3c3a36, croc: 0x2f8f3a, frog: 0x3e9a38, penguin: 0xff9f1c, capybara: 0x7a4e30,
};

/** Draws an animal facing +x with its feet at the origin (~38px tall). `accent` is the archetype scarf colour. */
export function buildAnimal(species: Species, accent: number, opts: { crown?: boolean } = {}): AnimalRig {
  const g = new Graphics();
  const scarf = (x: number, y: number, w: number) => {
    g.roundRect(x, y, w, 4.5, 2).fill(accent);
    g.roundRect(x + w - 4, y + 2, 3.5, 7, 1.5).fill(shade(accent, 0.8));
  };

  switch (species) {
    case 'duck':
      g.poly([-10, -16, -18, -21, -12, -10]).fill(0xf2c200);
      g.ellipse(0, -14, 12, 11).fill(0xffd93b);
      g.ellipse(2, -11, 8, 7).fill(0xffe98a);
      g.ellipse(-4, -14, 6, 4).fill(0xf2c200);
      g.circle(7, -28, 8.5).fill(0xffd93b);
      g.ellipse(15.5, -26.5, 5.5, 3).fill(0xff8a1f);
      g.circle(9, -30, 1.9).fill(0x1a1a1a);
      g.circle(9.6, -30.6, 0.6).fill(0xffffff);
      scarf(1, -22, 11);
      break;
    case 'goat':
      g.roundRect(-11, -26, 22, 19, 8).fill(0xf1efe8);
      g.roundRect(-11, -16, 22, 9, 6).fill({ color: 0x000000, alpha: 0.06 });
      g.poly([4, -35, 2, -44, 6.5, -41, 7.5, -36]).fill(0x8a7a5a);
      g.poly([9, -35, 10, -44, 13, -40, 12, -35]).fill(0x8a7a5a);
      g.ellipse(2, -31, 4.5, 2).fill(0xd9d4c4);
      g.ellipse(7, -29, 7, 8.5).fill(0xf1efe8);
      g.ellipse(12.5, -26, 5, 4.2).fill(0xe3dfd2);
      g.circle(15, -26.5, 1).fill(0x6b5f55);
      g.circle(9.5, -31, 1.7).fill(0x1a1a1a);
      g.poly([10, -22, 14.5, -22, 12, -15]).fill(0xd9d4c4);
      scarf(-1, -22, 12);
      break;
    case 'croc':
      g.poly([-10, -12, -25, -7, -27, -12, -12, -20]).fill(0x2f8f3a);
      for (const x of [-8, -3, 2]) g.poly([x, -26, x + 2, -31, x + 4, -26]).fill(0x2f8f3a);
      g.roundRect(-12, -27, 24, 20, 8).fill(0x3fae4a);
      g.roundRect(-4, -22, 15, 13, 6).fill(0xcfe8a8);
      g.roundRect(4, -33, 21, 11, 5).fill(0x3fae4a);
      g.roundRect(6, -24, 18, 4, 2).fill(0x2f8f3a);
      for (const x of [11, 15, 19]) g.poly([x, -23, x + 2, -23, x + 1, -20.5]).fill(0xffffff);
      g.circle(9, -34, 3.3).fill(0xffffff);
      g.circle(9.8, -34, 1.6).fill(0x1a1a1a);
      g.circle(22.5, -30, 1).fill(0x1d5a24);
      scarf(-1, -26, 9);
      break;
    case 'frog':
      g.ellipse(0, -14, 13, 12).fill(0x59c24f);
      g.ellipse(3, -11, 8, 7).fill(0xcdf0a5);
      g.ellipse(5, -27, 10.5, 8).fill(0x59c24f);
      g.circle(2, -34, 4.4).fill(0xffffff);
      g.circle(10, -34, 4.4).fill(0xffffff);
      g.circle(3, -34, 2.1).fill(0x1a1a1a);
      g.circle(11, -34, 2.1).fill(0x1a1a1a);
      g.moveTo(4, -25).quadraticCurveTo(11, -20.5, 17, -25).stroke({ width: 1.6, color: 0x2e6b2a });
      g.circle(13, -26, 2).fill({ color: 0xff8fa3, alpha: 0.6 });
      scarf(0, -22, 11);
      break;
    case 'penguin':
      g.ellipse(0, -16, 11, 16).fill(0x23272e);
      g.ellipse(2.5, -15, 7, 12).fill(0xf4f4f0);
      g.ellipse(-8, -17, 3.2, 8).fill(0x1a1d22);
      g.circle(4, -31, 8.2).fill(0x23272e);
      g.ellipse(7, -30, 4.6, 5).fill(0xf4f4f0);
      g.circle(8, -31.5, 1.6).fill(0x1a1a1a);
      g.poly([11, -29, 17.5, -27.5, 11, -26]).fill(0xff9f1c);
      scarf(-3, -25, 13);
      break;
    case 'capybara':
      g.roundRect(-14, -24, 28, 17, 8).fill(0xa6724a);
      g.roundRect(-14, -14, 28, 7, 5).fill({ color: 0x000000, alpha: 0.08 });
      g.roundRect(6, -31, 15, 13, 6).fill(0xb07c52);
      g.roundRect(17, -27, 6.5, 8, 3).fill(0x8a5a38);
      g.circle(21.5, -24, 1).fill(0x2b1a10);
      g.circle(8.5, -31.5, 2.4).fill(0x8a5a38);
      g.circle(14, -27.5, 1.6).fill(0x1a1a1a);
      scarf(4, -21, 8);
      break;
  }

  if (opts.crown) {
    g.poly([3, -41, 5, -48, 8, -43, 11, -49, 13, -43, 16, -48, 17, -41]).fill(0xffc928);
    g.circle(11, -45, 1.2).fill(0xe8604c);
  }

  const leg = (dx: number) => {
    const l = new Graphics();
    l.roundRect(dx, -5, 6, 7, 2.5).fill(FEET[species]);
    return l;
  };
  const body = new Container();
  body.addChild(g);
  return { body, legs: [leg(-7), leg(1)] };
}
