import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { GifReader } from 'omggif';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { bundle, session } from './browser.ts';
import { fixtures } from './fixtures.ts';
import type { Patch } from './page.ts';
import type { MotionConfig } from '../../src/types.ts';

const files = await bundle();
const { plume, star, eye } = fixtures();
const sine = (amplitude: number, speed = 0.5, phase = 0): MotionConfig => ({ type: 'sine', amplitude, speed, phase });
// The first pass lets the plumes overlap and uses screen blending throughout the halo.
const draft = [
  { source: plume, patch: {
    x: 283, rotation: 18, scaleX: 2.6, scaleY: 2.4,
    symmetry: 'radial', radialSegments: 20, motionRotation: sine(12), motionX: sine(25)
  } },
  { source: star, patch: {
    x: 420, scaleX: 1.5, scaleY: 1.5,
    symmetry: 'radial', radialSegments: 10, motionY: sine(42), motionScale: sine(0.18, 1)
  } },
  { source: eye, patch: { blendMode: 'normal', scaleX: 1.45, scaleY: 1.45, motionScale: sine(0.12) } }
] as const;

await mkdir('tmp', { recursive: true });
for (const { source } of draft) {
  const reader = new GifReader(Buffer.from(source.data, 'base64'));
  assert.equal(reader.numFrames(), source.delays.length);
  for (let i = 0; i < reader.numFrames(); i++) assert.equal(reader.frameInfo(i).transparent_index, 0);
}
const image = (name: string, url: string) => writeFile('tmp/' + name, Buffer.from(url.split(',')[1], 'base64'));
const times = [0, 0.35, 1, 1.55, 0, 2];
const hash = (url: string) => createHash('sha256').update(url).digest('hex');

async function verify(forced: boolean) {
  const prefix = forced ? 'canvas-' : '';
  const project = 'tmp/' + prefix + 'Oracle.slapchop';
  const first = await session(files, forced, async page => {
    const { layers } = await page.evaluate(items => window.slapchopStudy.compose(items), [...draft]);
    assert.deepEqual(layers.map(l => l.delays), draft.map(item => item.source.delays));
    const before = await page.evaluate(() => window.slapchopStudy.frames([0])[0]);
    await image(prefix + 'before.png', before);
    if (process.argv.includes('--headed')) await page.waitForTimeout(2500);

    // Leave a gap between each pair of rays and put a star halfway into that gap.
    const edits: { id: string; patch: Patch }[] = [
      { id: layers[0].id, patch: {
        x: 320, radialSegments: 12, scaleX: 2.04, scaleY: 1.7, rotation: 0,
        motionRotation: sine(7), motionX: sine(14), blendMode: 'normal'
      } },
      { id: layers[1].id, patch: {
        x: 403, y: 108, radialSegments: 12, scaleX: 1.04, scaleY: 1.04,
        motionY: sine(14, 0.5, 1)
      } },
      { id: layers[2].id, patch: { scaleX: 2.3, scaleY: 2.3 } }
    ];
    const doc = await page.evaluate(changes => window.slapchopStudy.edit(changes), edits);
    const frames = await page.evaluate(ts => window.slapchopStudy.frames(ts), times);
    const hashes = frames.map(hash);
    assert.notEqual(hash(before), hashes[0], 'Revision did not change the frame');
    assert.equal(new Set(hashes.slice(0, 4)).size, 4, 'Expected motion');
    assert.equal(hashes[0], hashes[4], 'Seek to zero changed the frame');
    assert.equal(hashes[0], hashes[5], 'Loop endpoint changed');
    await image(prefix + 'after.png', frames[0]);
    await image(prefix + 'sheet.png', await page.evaluate(() => window.slapchopStudy.sheet()));
    const preview = await page.evaluate(() => window.slapchopStudy.preview());
    const reader = new GifReader(Buffer.from(preview.split(',')[1], 'base64'));
    assert.equal(reader.numFrames(), 40);
    for (let i = 0; i < reader.numFrames(); i++) assert.equal(reader.frameInfo(i).delay, 5);
    await image(prefix + 'Oracle.gif', preview);
    await writeFile(project, await page.evaluate(() => window.slapchopStudy.save()));
    if (process.argv.includes('--headed')) await page.waitForTimeout(6000);
    return { doc, hashes };
  });

  // The authoring browser (including all its blob URLs) is gone before this launch.
  const reopened = await session(files, forced, async page => {
    const doc = await page.evaluate(json => window.slapchopStudy.open(json), await readFile(project, 'utf8'));
    assert.deepEqual(doc, first.value.doc);
    const frames = await page.evaluate(ts => window.slapchopStudy.frames(ts), times);
    assert.deepEqual(frames.map(hash), first.value.hashes);
  });
  assert.equal(first.backend, reopened.backend);
  return { requested: forced ? '2d' : 'default', ...first };
}

const results = [await verify(false), await verify(true)];
await writeFile('tmp/report.json', JSON.stringify({ times, results }, null, 2));
console.log('Both renderers passed. See tools/agent/tmp/');
