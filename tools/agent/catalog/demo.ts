import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fixtures, print } from '../fixtures.ts';
import { index } from './storage.ts';
import type { Overrides, Override } from './types.ts';

export const briefs = [
  'religious experience on the internet in 1997',
  'quiet mundane counterpoint',
  'hypnotic seamless loop with a dark background',
  'transparent frantic red movement',
  'ridiculous centerpiece'
];

export async function demo(base = 'tmp') {
  const { eye, star, plume } = fixtures();
  const alarm = print('Alarm', Array(12).fill(4), (x, y, p) => {
    const a = Math.atan2(y, x) + p * 5;
    return Math.hypot(x, y) < 0.68 + 0.28 * Math.cos(11 * a) ? 2 : 0;
  });
  const portal = print('Well', Array(24).fill(6), (x, y, p) =>
    Math.cos(32 * Math.hypot(x, y) - p) > 0.78 ? 7 : 1
  );
  const mug = print('Break', [60, 2, 60, 60], (x, y, p) => {
    if (x > -0.28 && x < 0.23 && y > -0.1 && y < 0.36) return y < -0.04 ? 12 : 5;
    if (Math.abs(Math.hypot(x - 0.24, y - 0.1) - 0.13) < 0.04) return 5;
    return p > 1 && p < 2 && Math.abs(x) < 0.04 && y < -0.18 && y > -0.5 ? 4 : 0;
  });
  const materials: [typeof eye, Override][] = [
    [
      eye,
      {
        description: 'An engraved eye blinks once between two long stares.',
        subjects: ['eye'],
        roles: ['devotional centerpiece', 'silent witness'],
        keywords: ['religious', 'surreal']
      }
    ],
    [
      star,
      {
        description: 'A four-point sparkle breathes inside a blue ring.',
        style: ['1997 personal web page'],
        roles: ['radial halo', 'internet relic']
      }
    ],
    [plume, { description: 'A striped flame ripples sideways.', roles: ['restless fringe', 'radial ray'] }],
    [
      mug,
      {
        description: 'A coffee cup emits one brief puff.',
        subjects: ['coffee cup'],
        humor: ['mundane office ritual'],
        roles: ['deadpan counterpoint', 'ridiculous centerpiece at cathedral scale']
      }
    ],
    [
      alarm,
      {
        description: 'A coral burst jitters around a fixed center.',
        energy: ['frantic'],
        roles: ['warning flare']
      }
    ],
    [
      portal,
      {
        description: 'Concentric rings flow out into darkness.',
        mood: ['hypnotic'],
        roles: ['tunnel background']
      }
    ]
  ];
  const source = base + '/demo-source',
    out = base + '/demo-catalog';
  await mkdir(source, { recursive: true });
  const overrides: Overrides = {};
  for (const [item, note] of materials) {
    const bytes = Buffer.from(item.data, 'base64');
    const path = source + '/' + item.name;
    await writeFile(path, bytes, { flag: 'wx' }).catch((e) => {
      if (e.code !== 'EEXIST') throw e;
    });
    overrides[createHash('sha256').update(bytes).digest('hex')] = {
      ...note,
      source: 'Original agent fixture'
    };
  }
  const result = await index(source, out);
  const path = out + '/overrides.json';
  await writeFile(path, JSON.stringify(overrides, null, 2) + '\n', { flag: 'wx' }).catch((e) => {
    if (e.code !== 'EEXIST') throw e;
  });
  return result;
}
