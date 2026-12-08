import { useEffect, useRef } from 'react';

const hash = (n: number) => {
  const v = Math.sin(n * 12.9898) * 43758.5453;
  return v - Math.floor(v);
};

interface PlanetSpec {
  fx: number;
  fy: number;
  r: number; // fraction of min(w,h)
  light: string;
  mid: string;
  dark: string;
  bands?: string[];
  ring?: string;
  clouds?: boolean;
}

const PLANETS: PlanetSpec[] = [
  { fx: 0.1, fy: 0.25, r: 0.055, light: '#f3cf9a', mid: '#c9824a', dark: '#5b2f1c', bands: ['#a3623a', '#e1b07a', '#8a4e2e', '#efc58f'], ring: '#d9b98a' },
  { fx: 0.17, fy: 0.8, r: 0.034, light: '#7fd6ff', mid: '#1e88e5', dark: '#0a2350', clouds: true },
  { fx: 0.72, fy: 0.88, r: 0.032, light: '#ffab91', mid: '#d84315', dark: '#3c1408' },
  { fx: 0.52, fy: 0.09, r: 0.022, light: '#f0fdff', mid: '#8fdcea', dark: '#173748' },
];

/** Animated space scene drawn on a 2D canvas behind the (transparent) office canvas. */
export function SpaceBackdrop() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d')!;
    let w = 0, h = 0, raf = 0;
    const stars = Array.from({ length: 280 }, (_, i) => ({
      x: hash(i * 1.7), y: hash(i * 3.1 + 5), r: 0.4 + hash(i * 7.7) * 1.4, p: hash(i * 2.3) * 6.28, s: 0.5 + hash(i * 5.1) * 2.2,
    }));

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const obs = new ResizeObserver(resize);
    obs.observe(canvas);
    resize();

    const glow = (x: number, y: number, r: number, color: string) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, color);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    };

    const planet = (spec: PlanetSpec, i: number, t: number) => {
      const m = Math.min(w, h);
      const r = spec.r * m;
      const x = spec.fx * w + Math.sin(t * 0.1 + i) * 6;
      const y = spec.fy * h + Math.cos(t * 0.13 + i * 2) * 4;
      if (spec.ring) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(-0.35);
        ctx.strokeStyle = spec.ring;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = r * 0.28;
        ctx.beginPath();
        ctx.ellipse(0, 0, r * 1.9, r * 0.5, 0, Math.PI, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.clip();
      const base = ctx.createRadialGradient(x - r * 0.4, y - r * 0.4, r * 0.1, x, y, r);
      base.addColorStop(0, spec.light);
      base.addColorStop(0.55, spec.mid);
      base.addColorStop(1, spec.dark);
      ctx.fillStyle = base;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
      spec.bands?.forEach((c, k) => {
        ctx.fillStyle = c;
        ctx.globalAlpha = 0.35;
        ctx.fillRect(x - r, y - r + (k + 0.6) * (r * 0.42), r * 2, r * 0.2);
      });
      if (spec.clouds) {
        ctx.globalAlpha = 0.55;
        ctx.fillStyle = '#3fae5a';
        ctx.beginPath();
        ctx.ellipse(x - r * 0.2, y + r * 0.1, r * 0.45, r * 0.25, 0.5, 0, 7);
        ctx.ellipse(x + r * 0.35, y - r * 0.3, r * 0.25, r * 0.16, -0.3, 0, 7);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.globalAlpha = 0.35;
        ctx.beginPath();
        ctx.ellipse(x + r * 0.1, y - r * 0.5, r * 0.5, r * 0.08, 0.1, 0, 7);
        ctx.ellipse(x - r * 0.3, y + r * 0.45, r * 0.4, r * 0.07, -0.2, 0, 7);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      const shade = ctx.createRadialGradient(x - r * 0.5, y - r * 0.5, r * 0.4, x + r * 0.3, y + r * 0.3, r * 1.25);
      shade.addColorStop(0, 'rgba(0,0,0,0)');
      shade.addColorStop(1, 'rgba(2,3,18,0.5)');
      ctx.fillStyle = shade;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
      ctx.restore();
      if (spec.ring) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(-0.35);
        ctx.strokeStyle = spec.ring;
        ctx.globalAlpha = 0.8;
        ctx.lineWidth = r * 0.28;
        ctx.beginPath();
        ctx.ellipse(0, 0, r * 1.9, r * 0.5, 0, 0, Math.PI);
        ctx.stroke();
        ctx.restore();
      }
    };

    const blackHole = (t: number) => {
      const m = Math.min(w, h);
      const R = m * 0.032;
      const cx = w * 0.82, cy = h * 0.2;
      glow(cx, cy, R * 5.5, 'rgba(255,140,40,0.32)');
      const tilt = -0.28;
      const ring = (inner: number, outer: number, ry: number, half?: 'front') => {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(tilt);
        if (half === 'front') {
          ctx.beginPath();
          ctx.rect(-R * 6, 0, R * 12, R * 6);
          ctx.clip();
        }
        ctx.beginPath();
        ctx.ellipse(0, 0, R * outer, R * outer * ry, 0, 0, Math.PI * 2);
        ctx.ellipse(0, 0, R * inner, R * inner * ry, 0, 0, Math.PI * 2, true);
        const g = ctx.createConicGradient(t * 0.6, 0, 0);
        g.addColorStop(0, '#fff1d6');
        g.addColorStop(0.2, '#ff9d2e');
        g.addColorStop(0.45, '#8a2be2');
        g.addColorStop(0.7, '#ff7a18');
        g.addColorStop(1, '#fff1d6');
        ctx.fillStyle = g;
        ctx.globalAlpha = 0.92;
        ctx.fill('evenodd');
        ctx.restore();
      };
      ring(1.25, 3.4, 0.3); // back of the disk
      ctx.fillStyle = '#000';
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,200,140,0.75)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      // light bent over the top of the hole
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(tilt);
      ctx.strokeStyle = 'rgba(255,170,80,0.7)';
      ctx.lineWidth = R * 0.12;
      ctx.beginPath();
      ctx.ellipse(0, 0, R * 1.18, R * 1.18, 0, Math.PI * 1.08, Math.PI * 1.92);
      ctx.stroke();
      ctx.restore();
      ring(1.25, 3.4, 0.3, 'front'); // front of the disk crosses the hole
    };

    let shoot = { t0: -100, x: 0, y: 0 };

    let lastDraw = 0;
    const frame = (ms: number) => {
      raf = requestAnimationFrame(frame);
      if (ms - lastDraw < 33) return; // 30 fps is plenty for slow space
      lastDraw = ms;
      const t = ms / 1000;
      const bg = ctx.createRadialGradient(w * 0.5, h * 0.4, 0, w * 0.5, h * 0.4, Math.max(w, h) * 0.9);
      bg.addColorStop(0, '#180d3d');
      bg.addColorStop(0.6, '#0a0620');
      bg.addColorStop(1, '#02030a');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);
      glow(w * 0.3, h * 0.35, Math.max(w, h) * 0.45, 'rgba(120,60,210,0.16)');
      glow(w * 0.75, h * 0.7, Math.max(w, h) * 0.4, 'rgba(30,150,200,0.12)');
      glow(w * 0.55, h * 0.12, Math.max(w, h) * 0.35, 'rgba(230,60,150,0.10)');

      for (const s of stars) {
        const tw = 0.55 + 0.45 * Math.sin(t * s.s + s.p);
        ctx.globalAlpha = tw;
        ctx.fillStyle = s.r > 1.3 ? '#cfe3ff' : '#ffffff';
        const x = (s.x * w + t * s.r * 1.5) % w;
        ctx.fillRect(x, s.y * h, s.r, s.r);
      }
      ctx.globalAlpha = 1;

      blackHole(t);
      PLANETS.forEach((p, i) => planet(p, i, t));

      if (t - shoot.t0 > 8 + hash(Math.floor(t / 8)) * 6) shoot = { t0: t, x: hash(t) * w * 0.6 + w * 0.2, y: hash(t + 3) * h * 0.4 };
      const k = (t - shoot.t0) / 0.9;
      if (k >= 0 && k <= 1) {
        const x = shoot.x + k * 260, y = shoot.y + k * 120;
        const g = ctx.createLinearGradient(x - 90, y - 42, x, y);
        g.addColorStop(0, 'rgba(255,255,255,0)');
        g.addColorStop(1, `rgba(255,255,255,${1 - k})`);
        ctx.strokeStyle = g;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x - 90, y - 42);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      obs.disconnect();
    };
  }, []);

  return <canvas ref={ref} className="space" />;
}
