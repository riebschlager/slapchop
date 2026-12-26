import { editPaint } from './paint.ts';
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

const paintBlank = JSON.stringify({ ...JSON.parse(blank), appMode: 'gif-paint' });
const source = { op: 'addSource', ref: 'ink', assetId };
const start = { x: 0, y: 0, time: 0 };
const path = [start, { x: 410, y: -20, time: 2 }];
const mark = { op: 'addStroke', ref: 'line', source: 'ink', points: path };
const manual = await editPaint(paintBlank, blank, [
  source, mark, { op: 'duplicateStroke', target: 'line', ref: 'copy', patch: { points: [start], opacity: 0.25 } },
  { op: 'moveStroke', target: 'copy', index: 0 }, { op: 'setCanvas', aspect: '16:9' }
], read);
const saved = validate(manual.json, blank).paint;
assert.equal(saved.version, 1);
assert.deepEqual(saved.strokes.map(s => s.id), [manual.refs.copy, manual.refs.line]);
assert.deepEqual(saved.strokes[1].points, path);
assert.equal(saved.strokes[1].opacity, 1);
const replacement = Buffer.from(Object.values(fixtures())[1].data, 'base64');
const hash = createHash('sha256').update(replacement).digest('hex');
const auto = await editPaint(manual.json, blank, [
  { ...source, ref: 'new' }, { op: 'moveSource', target: 'new', index: 0 },
  { op: 'replaceSource', target: 'new', assetId: hash },
  { op: 'removeStroke', target: manual.refs.copy },
  { op: 'setStroke', target: manual.refs.line, patch: { source: 'new', direction: 'ping-pong', replay: true } },
  { op: 'removeSource', target: manual.refs.ink },
  { op: 'setAutopaint', patch: { enabled: true, seed: 42, brush: { pattern: 'flat' } } },
  { op: 'setAutopaint', patch: { brush: { lifetime: 2 } } }
], async key => key === hash ? replacement : bytes);
const changed = validate(auto.json, blank);
assert.equal(Object.keys(changed.assets).length, 1);
assert.equal(changed.paint.assets[0].id, auto.refs.new);
assert.equal(changed.paint.strokes[0].assetId, auto.refs.new);
assert.equal(changed.paint.autopaint.brush.pattern, 'flat');
assert.equal(changed.paint.autopaint.seed, 42);
const periods = analyze(auto.json, 4, timing);
assert.equal(periods.components.find(c => c.field === 'path').period, 4);
assert.equal(periods.compatible, false);
for (const bad of [
  { ...saved, version: 2 }, { ...saved, autopaint: changed.paint.autopaint },
  { ...saved, assets: [...saved.assets, ...saved.assets] },
  { ...saved, strokes: [...saved.strokes, ...saved.strokes] },
  { ...saved, strokes: Array(33).fill(saved.strokes[0]) },
  { ...saved, unknown: true }
]) assert.throws(() => validate(JSON.stringify({ ...JSON.parse(manual.json), paint: bad }), blank), Problem);
for (const points of [
  [], [{ ...start, x: 961 }], [start, { ...start, time: 121 }], [...path, start],
  Array(10001).fill(start), Array.from({ length: 60 }, (_, n) => ({ ...start, x: n % 2 ? -960 : 960 }))
]) await assert.rejects(editPaint(paintBlank, blank, [source, { ...mark, points }], read), EditError);
await assert.rejects(editPaint(paintBlank, blank, [source], async () => replacement), EditError);
await assert.rejects(editPaint(paintBlank, blank, [source, { ...mark, ref: 'ink' }], read), EditError);
await assert.rejects(editPaint(paintBlank, blank, [source, ...Array(3).fill({ ...mark, points: Array(8000).fill(start) })], read), /point limit/);
await assert.rejects(editPaint(blank, blank, [source], read), Problem);
await assert.rejects(edit(paintBlank, blank, [add], read), Problem);
console.log('Paint adapter checks passed');
