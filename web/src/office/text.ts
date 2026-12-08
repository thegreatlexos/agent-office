import { Text } from 'pixi.js';

/** A Pixi text with an explicit font stack and padding: system-ui measured narrower than it rendered, which clipped the right edge. */
export function makeText(text: string, size: number, fill: number, bold = false, padding = 6): Text {
  return new Text({
    text, resolution: 2,
    style: { fontFamily: 'Helvetica Neue, Arial, sans-serif', fontSize: size, fill, fontWeight: bold ? '700' : '400', padding },
  });
}
