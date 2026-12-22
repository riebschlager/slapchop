import { GifWriter } from 'omggif';

const palette = [
  0, 0x100b29, 0xff4868, 0xff9a58, 0xffdf83, 0xfff5cb, 0x38e2d3, 0x097a92,
  0x263fa1, 0x6034b8, 0xaa3fcc, 0xea3987, 0x68184e, 0x31145f, 0x144059, 0x82ffe6
];

type Ink = (x: number, y: number, phase: number) => number;

// Coordinates run from -1 to 1. Each frame clears back to transparent ink.
export function print(name: string, delays: number[], ink: Ink) {
  const size = 192;
  const bytes = Buffer.alloc(size * size * delays.length * 2);
  const writer = new GifWriter(bytes, size, size, { loop: 0, palette });
  const pixels = new Array<number>(size * size);
  for (const [i, delay] of delays.entries()) {
    const phase = i * 2 * Math.PI / delays.length;
    for (let n = 0; n < pixels.length; n++) {
      const x = (n % size + 0.5) / size * 2 - 1;
      const y = (Math.floor(n / size) + 0.5) / size * 2 - 1;
      pixels[n] = ink(x, y, phase);
    }
    writer.addFrame(0, 0, size, size, pixels, { delay, transparent: 0, disposal: 2 });
  }
  return { name: name + '.gif', delays: delays.map(d => d * 10), data: bytes.subarray(0, writer.end()).toString('base64') };
}

export function fixtures() {
  const plume = print('Solar plume', [10, 10, 15, 15, 10, 10, 15, 15], (x, y, p) => {
    const w = (1 - x * x) * (0.32 + 0.09 * x);
    const bend = y - w * 0.6 * Math.sin(4 * x + p);
    const d = Math.abs(bend) / w;
    if (d > 1) return 0;
    if (d > 0.93 || d < 0.055) return 4;
    if (d > 0.8) return 2;
    if (d > 0.7) return 12;
    if (Math.cos(44 * x - 7 * d - p) > 0.74) return 3;
    return d > 0.4 ? 11 : 9;
  });
  const star = print('Tidal star', [8, 12, 8, 12, 8, 12, 8, 12, 8, 12], (x, y, p) => {
    const r = Math.hypot(x, y);
    const d = Math.sqrt(Math.abs(x)) + Math.sqrt(Math.abs(y));
    if (Math.abs(r - 0.62 - 0.14 * Math.sin(p)) < 0.018) return 7;
    if (d > 0.88 + 0.11 * Math.cos(p)) return 0;
    return d > 0.73 ? 6 : d > 0.6 ? 8 : 5;
  });
  const eye = print('Oracle', [35, 20, 15, 10, 8, 6, 6, 6, 6, 8, 10, 15, 20, 35], (x, y, p) => {
    const lid = 0.5 - 0.48 * Math.pow((1 - Math.cos(p)) / 2, 12);
    const edge = Math.abs(y) - lid * (1 - x * x);
    if (Math.abs(x) > 0.99 || edge > 0.09 * (1 - x * x)) return 0;
    if (edge > 0.046 * (1 - x * x)) return 4;
    if (edge > -0.035) return 1;
    x -= 0.15 * Math.sin(p);
    const r = Math.hypot(x, y);
    if (r > 0.45) return 5;
    if (Math.hypot(x + 0.1, y + 0.12) < 0.075) return 5;
    if (r < 0.2 || r > 0.41) return 1;
    if (r < 0.23) return 4;
    return Math.cos(Math.atan2(y, x) * 32 + p) > 0 ? 6 : 7;
  });
  return { plume, star, eye };
}
