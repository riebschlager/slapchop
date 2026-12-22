type Pixels = Uint8ClampedArray;
const round = (n: number) => Math.round(n * 1e6) / 1e6;

// Full resolution, two retained snapshots. Weight exposure by time, transitions by rate.
export function measure(width: number, height: number, delays: number[], read: (i: number) => Pixels) {
  const area = width * height;
  const duration = delays.reduce((a, b) => a + b, 0);
  let mass = 0,
    sx = 0,
    sy = 0,
    luma = 0,
    sat = 0,
    edges = 0;
  let left = width,
    top = height,
    right = -1,
    bottom = -1;
  const colors = new Map<number, number[]>();
  const activity = Array(9).fill(0) as number[];
  const steps: number[] = [],
    coverage: number[] = [];
  const first = read(0);
  let prev = first;
  for (let i = 0; i <= delays.length; i++) {
    const pixels = i && i < delays.length ? read(i) : first;
    const ms = delays[i] ?? 0;
    let change = 0,
      count = 0,
      last = 0;
    for (let j = 0; j < area; j++) {
      const k = j * 4,
        x = j % width,
        y = Math.floor(j / width);
      const a = pixels[k + 3] / 255,
        b = prev[k + 3] / 255;
      const r = pixels[k],
        g = pixels[k + 1],
        blue = pixels[k + 2];
      const d = Math.max(
        Math.abs(a - b),
        Math.abs(r * a - prev[k] * b) / 255,
        Math.abs(g * a - prev[k + 1] * b) / 255,
        Math.abs(blue * a - prev[k + 2] * b) / 255
      );
      if (d) {
        change += d;
        activity[Math.floor((y * 3) / height) * 3 + Math.floor((x * 3) / width)] += d;
      }
      if (!ms) continue;
      const lum = (0.2126 * r + 0.7152 * g + 0.0722 * blue) / 255;
      if (x && Math.abs(lum * a - last) > 0.1) edges += ms;
      last = lum * a;
      if (!a) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
      const w = a * ms;
      count += a;
      mass += w;
      sx += (x + 0.5) * w;
      sy += (y + 0.5) * w;
      luma += lum * w;
      const max = Math.max(r, g, blue);
      if (max) sat += (1 - Math.min(r, g, blue) / max) * w;
      const key = (r >> 5) * 64 + (g >> 5) * 8 + (blue >> 5);
      let bin = colors.get(key);
      if (!bin) colors.set(key, (bin = [0, 0, 0, 0]));
      bin[0] += w;
      bin[1] += r * w;
      bin[2] += g * w;
      bin[3] += blue * w;
    }
    if (ms) coverage.push(count / area);
    if (i) steps.push(change / area);
    prev = pixels;
  }
  const sum = steps.reduce((a, b) => a + b, 0);
  const wrap = steps.at(-1)!;
  const normal = (sum - wrap) / Math.max(1, steps.length - 1);
  const palette = [...colors.values()]
    .sort((a, b) => b[0] - a[0])
    .slice(0, 8)
    .map(([weight, ...rgb]) => ({
      hex:
        '#' +
        rgb
          .map((c) =>
            Math.round(c / weight)
              .toString(16)
              .padStart(2, '0')
          )
          .join(''),
      share: round(weight / mass)
    }));
  const starts: number[] = [];
  let time = 0;
  for (const delay of delays) {
    starts.push(time);
    time += delay;
  }
  const picks = new Set([0, delays.length - 1]);
  for (let j = 1; j < 8; j++) picks.add(starts.filter((t) => t <= (duration * j) / 8).length - 1);
  const events = starts
    .map((_, i) => i)
    .sort(
      (a, b) => steps[(b + steps.length - 1) % steps.length] - steps[(a + steps.length - 1) % steps.length]
    );
  for (const i of events) {
    if (picks.size >= 12) break;
    picks.add(i);
  }
  const samples = [...picks].sort((a, b) => a - b).map((index) => ({ index, ms: starts[index] }));
  const thumb = starts.reduce(
    (best, _, i) =>
      coverage[i] * Math.sqrt(delays[i]) > coverage[best] * Math.sqrt(delays[best]) ? i : best,
    0
  );
  return {
    width,
    height,
    aspect: round(width / height),
    frames: delays.length,
    delays,
    duration,
    samples,
    thumb,
    transparent: coverage.some((v) => v < 1),
    coverage: round(mass / (area * duration)),
    bounds: mass ? [left, top, right + 1, bottom + 1] : null,
    center: mass ? [round(sx / mass / width), round(sy / mass / height)] : null,
    palette,
    luminance: mass ? round(luma / mass) : null,
    saturation: mass ? round(sat / mass) : null,
    density: round(edges / (area * duration)),
    motion: round((sum * 1000) / duration),
    activity: activity.map((v) => round(v / (sum * area || 1))),
    peak: round(Math.max(...steps)),
    variation: round(Math.sqrt(steps.reduce((s, v) => s + (v - sum / steps.length) ** 2, 0) / steps.length)),
    wrap: round(wrap),
    normal: round(normal),
    discontinuity: wrap > 0.025 && wrap > normal * 2
  };
}
export type Metrics = ReturnType<typeof measure>;
