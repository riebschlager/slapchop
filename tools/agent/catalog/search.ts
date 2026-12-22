import type { Asset, Overrides, Override } from './types.ts';
import type { Metrics } from './measure.ts';

const stop = new Set(
  'a an the and or to of me for find something like with on in is that it would well work could be feels movement moving gif loop by as some'.split(
    ' '
  )
);
const words = (s: string) =>
  s
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
    ?.filter((w) => !stop.has(w)) ?? [];
const groups = [
  'frantic chaotic wild fast frenetic restless energetic intense',
  'quiet calm subtle slow gentle still',
  'corporate office workplace work',
  'technology computers software technological',
  'cosmic space galaxy celestial',
  'mundane banal ordinary everyday',
  'ridiculous absurd absurdity silly comic funny humor stupid',
  'religious devotional sacred spiritual divine worship',
  'internet web online website webpage',
  '1997 90s nineties 1990s',
  'hypnotic trance mesmerizing',
  'radial mandala kaleidoscope',
  'centerpiece focal hero',
  'dancing dance dances',
  'centered centred'
].map((g) => g.split(' '));

function color(hex: string) {
  const [r, g, b] = hex
    .slice(1)
    .match(/../g)!
    .map((s) => parseInt(s, 16));
  const max = Math.max(r, g, b),
    delta = max - Math.min(r, g, b);
  if (max < 38 || delta < max * 0.22)
    return { name: max < 60 ? 'black' : max > 205 ? 'white' : 'gray', hue: null };
  const hue =
    ((max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4) * 60 + 360) % 360;
  return {
    name: ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink', 'red'][
      [16, 45, 72, 163, 196, 253, 292, 342, 361].findIndex((n) => hue < n)
    ],
    hue
  };
}

function tags(m: Metrics) {
  const result = m.palette.filter((c) => c.share >= 0.025).map((c) => color(c.hex).name);
  if (m.transparent) result.push('transparent');
  if (m.coverage < 0.3) result.push('sparse');
  if (m.width * m.height < 40000) result.push('small');
  if (m.luminance !== null && m.luminance < 0.28) result.push('dark');
  if (m.motion > 2) result.push('frantic');
  if (m.motion < 0.3) result.push('quiet');
  if (m.motion > 0.03 && m.wrap <= Math.max(0.005, m.normal * 1.25)) result.push('seamless');
  if (m.center && m.coverage < 0.95 && Math.hypot(m.center[0] - 0.5, m.center[1] - 0.5) < 0.09)
    result.push('centered');
  return result;
}

export function effective(a: Asset, overrides: Overrides): Override {
  return { ...(a.vision?.analyzer === a.analyzer ? a.vision.notes : {}), ...overrides[a.id] };
}

export interface Query {
  text?: string;
  offset?: number;
  limit?: number;
  contrast?: string;
  filters?: {
    transparent?: boolean;
    discontinuity?: boolean;
    color?: string;
    minMotion?: number;
    maxMotion?: number;
    maxCoverage?: number;
    maxLuminance?: number;
    minDuration?: number;
    maxDuration?: number;
    mood?: string;
    roles?: string;
    subjects?: string;
    style?: string;
  };
}

function validateFilters(filters: Query['filters']) {
  if (!filters || typeof filters !== 'object' || Array.isArray(filters))
    throw Error('Expected filter object');
  for (const [k, v] of Object.entries(filters)) {
    if (['transparent', 'discontinuity'].includes(k) && typeof v === 'boolean') continue;
    if (
      ['minMotion', 'maxMotion', 'maxCoverage', 'maxLuminance', 'minDuration', 'maxDuration'].includes(k) &&
      typeof v === 'number' &&
      Number.isFinite(v) &&
      v >= 0
    )
      continue;
    if (['mood', 'roles', 'subjects', 'style', 'color'].includes(k) && typeof v === 'string' && v.trim())
      continue;
    throw Error('Unknown or invalid filter ' + k);
  }
}

function accepts(m: Metrics, n: Override, f: Query['filters']) {
  for (const [k, v] of Object.entries(f ?? {})) {
    switch (k) {
      case 'color':
        if (!m.palette.some((c) => c.share >= 0.025 && color(c.hex).name === v)) return false;
        break;
      case 'transparent':
      case 'discontinuity':
        if (m[k] !== v) return false;
        break;
      case 'minMotion':
        if (m.motion < Number(v)) return false;
        break;
      case 'maxMotion':
        if (m.motion > Number(v)) return false;
        break;
      case 'maxCoverage':
        if (m.coverage > Number(v)) return false;
        break;
      case 'maxLuminance':
        if (m.luminance === null || m.luminance > Number(v)) return false;
        break;
      case 'minDuration':
        if (m.duration < Number(v)) return false;
        break;
      case 'maxDuration':
        if (m.duration > Number(v)) return false;
        break;
      case 'roles':
      case 'mood':
      case 'subjects':
      case 'style':
        if (!n[k]?.some((s) => s.toLowerCase().includes(String(v).toLowerCase()))) return false;
        break;
      default:
        throw Error('Unknown filter ' + k);
    }
  }
  return true;
}

function hue(m: Metrics) {
  return m.palette.map((c) => color(c.hex).hue).find((h) => h !== null);
}

export function search(assets: Asset[], overrides: Overrides, query: Query) {
  const { text = '', offset = 0, limit = 5, filters, contrast } = query;
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100)
    throw Error('Invalid page');
  if (filters !== undefined) validateFilters(filters);
  const terms = [...new Set(words(text))];
  const ref = assets.find((a) => a.id === contrast && a.paths.length)?.measured;
  if (contrast !== undefined && (!ref || hue(ref) === undefined))
    throw Error('Expected an available chromatic reference');
  const literalCounts = new Map<string, number>();
  const ranked = assets.flatMap((a) => {
    const m = a.measured;
    const n = effective(a, overrides);
    if (!m || !a.paths.length || a.id === contrast || !accepts(m, n, filters)) return [];
    if (terms.includes('transparent') && !m.transparent) return [];
    const index = new Map<string, { weight: number; field: string }>();
    function add(s: string, weight: number, field: string) {
      for (const w of words(s)) if ((index.get(w)?.weight ?? 0) < weight) index.set(w, { weight, field });
    }
    add(a.aliases.join(' '), 1, 'filename');
    add(tags(m).join(' '), 4, 'estimate');
    for (const [key, v] of Object.entries(n)) {
      if (['uncertainty', 'source', 'license', 'credit', 'confidence'].includes(key)) continue;
      add(
        Array.isArray(v) ? v.join(' ') : String(v),
        ['subjects', 'roles', 'keywords'].includes(key) ? 5 : 3,
        key
      );
    }
    const reasons: string[] = [],
      literal: string[] = [];
    let score = 0;
    for (const t of terms) {
      const candidates = groups.find((g) => g.includes(t)) ?? [t];
      const best = candidates
        .map((w) => ({ w, weight: (index.get(w)?.weight ?? 0) * (t === w ? 1 : 0.8) }))
        .sort((a, b) => b.weight - a.weight)[0];
      if (!best.weight) continue;
      score += best.weight;
      if ((index.get(t)?.weight ?? 0) >= 3 && index.get(t)?.field !== 'estimate') literal.push(t);
      reasons.push(best.w + ' (' + index.get(best.w)!.field + ')');
    }
    if (terms.length && !score) return [];
    // A lone technical qualifier is weak evidence for a compound brief.
    if (terms.length > 1 && reasons.length === 1 && /^(transparent|seamless) /.test(reasons[0])) return [];
    for (const t of literal) literalCounts.set(t, (literalCounts.get(t) ?? 0) + 1);
    if (ref) {
      const h = hue(m);
      if (h === undefined) return [];
      const opposite = 1 - Math.abs(180 - Math.abs(h - hue(ref)!)) / 180;
      const speed = Math.abs(m.motion - ref.motion) / (m.motion + ref.motion + 0.01);
      score += 10 * opposite * speed;
      reasons.push('hue opposition ' + opposite.toFixed(2), 'motion contrast ' + speed.toFixed(2));
    }
    return [
      {
        literal,
        id: a.id,
        score: +score.toFixed(3),
        reasons: [...new Set(reasons)].slice(0, 6),
        description: n.description?.slice(0, 160),
        size: [m.width, m.height],
        ms: m.duration,
        motion: m.motion,
        alpha: m.coverage,
        colors: m.palette.slice(0, 3).map((c) => c.hex),
        jump: m.discontinuity
      }
    ];
  });
  // Surface distinctive literal interpretations even when a common motif dominates synonyms.
  for (const hit of ranked) {
    for (const term of hit.literal) {
      const count = literalCounts.get(term)!;
      if (count === 1 && terms.length > 1) {
        hit.score = +(hit.score + 4).toFixed(3);
        hit.reasons.push(term + ' (distinctive)');
      }
    }
  }
  ranked.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return {
    total: ranked.length,
    offset,
    items: ranked.slice(offset, offset + limit).map(({ literal, ...hit }) => hit)
  };
}
