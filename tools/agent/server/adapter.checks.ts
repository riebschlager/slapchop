import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fixtures } from '../fixtures.ts';
import { analyze, edit, EditError, operations } from './adapter.ts';
import { Problem } from './files.ts';
import { copies, validate } from './project.ts';

// Derive a blank from the smoke fixture to exercise the actual v21 defaults.
const oracle = await readFile('tmp/Oracle.slapchop', 'utf8');
const blank = JSON.stringify({ ...JSON.parse(oracle), assets: {}, layers: [] });
validate(oracle, blank);
const bytes = Buffer.from(Object.values(fixtures())[0].data, 'base64');
const assetId = createHash('sha256').update(bytes).digest('hex');
const read = async () => bytes;
const add = { op: 'addLayer', ref: 'halo', assetId };
const motion = { type: 'sine', speed: 0.5, phase: Math.PI, amplitude: 3 };
const ops = operations.parse([
  { ...add, patch: { symmetry: 'poincare', symmetryParams: { originX: 80 }, motionX: motion } },
  { op: 'setLayer', target: 'halo', patch: { symmetryParams: { poincareRings: 3 } } },
  { op: 'duplicateLayer', target: 'halo', ref: 'echo', patch: { symmetry: 'spiral', motionY: { ...motion, type: 'noise' } } },
  { op: 'setLayer', target: 'halo', patch: { motionX: { ...motion, phase: 0 } } }
]);
const { json, refs } = await edit(blank, blank, ops, read);
const doc = validate(json, blank);
assert.equal(doc.layers[0].id, refs.halo);
assert.equal(doc.layers[1].id, refs.echo);
assert.equal(Object.keys(doc.assets).length, 1);
assert.equal(doc.layers[0].symmetryParams.originX, 80);
assert.equal(doc.layers[1].motionX.phase, Math.PI);
assert.equal(copies(doc.layers[0]), 19);
assert.equal(copies(doc.layers[1]), 10);

const timing = Array(2).fill({ frames: 2, durationMs: 1000 });
const loop = analyze(json, 2, timing);
assert.equal(loop.compatible, false);
assert.equal(loop.components.find(c => c.field === 'motionY').period, 40 * Math.PI);
doc.layers[1].hidden = true;
assert.equal(analyze(JSON.stringify(doc), 2, timing).compatible, true);
assert.equal(analyze(JSON.stringify(doc), 1, timing).suggestedDuration, 2);
doc.masterFx.enabled = doc.masterFx.smudgeEnabled = true;
assert.equal(analyze(JSON.stringify(doc), 2, timing).compatible, false);
doc.masterFx.smudgeSmear = 100;
assert.throws(() => validate(JSON.stringify(doc), blank), Problem);

for (const patch of [{ src: 'file://a' }, { motionX: { ...motion, type: 'unknown' } }, { symmetryParams: { voronoiSeed: Infinity } }])
  assert(!operations.safeParse([{ ...add, patch }]).success);
await assert.rejects(edit(blank, blank, ops, async () => Buffer.alloc(10)), EditError);
await assert.rejects(edit(blank, blank, operations.parse([add, add]), read),
  (e: unknown) => e instanceof EditError && e.details.index === 1 && e.details.field === 'ref');
const unsafe = JSON.parse(json);
unsafe.assets.extra = { dataUrl: 'https://example.invalid/' };
assert.throws(() => validate(JSON.stringify(unsafe), blank), Problem);
console.log('Symmetry adapter checks passed');
