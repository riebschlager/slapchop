import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { artistEdit } from './paintStudio.checks.ts';
import { demo } from '../catalog/demo.ts';
import { connect } from './client.ts';
import { verifyExport } from './author.checks.ts';

await mkdir('tmp', { recursive: true });
const dir = await mkdtemp(resolve('tmp/paint-'));
console.log(dir);
await demo(dir);
const output = dir + '/out';
const connection = await connect({
  SLAP_OUTPUT: output, SLAP_SOURCE: dir + '/demo-source', SLAP_CATALOG: dir + '/demo-catalog'
});
const { client, call } = connection;
const ref = (data: Record<string, unknown>) => ({
  projectId: z.uuid().parse(data.projectId), expectedRevision: z.int().parse(data.revision)
});
const frame = async (project: ReturnType<typeof ref>, seconds: number) =>
  (await call('render_frame', { ...project, seconds })).png;
let filename: string, before: Buffer, state: unknown;
try {
  assert.deepEqual((await call('list_modes')).data.modes, ['symmetry', 'gif-paint']);
  const mode = 'gif-paint';
  assert.match(JSON.stringify((await call('describe_mode', { mode })).data), /setAutopaint/);
  await call('describe_mode', { mode, topic: 'layer' }, true);
  assert.match(JSON.stringify((await client.listTools()).tools.find(t => t.name === 'apply_edits')), /addStroke/);
  const asset = async (text: string) => {
    const hits = await call('search_assets', { text, limit: 1 });
    return z.array(z.object({ id: z.string() })).parse(hits.data.items)[0].id;
  };
  const eye = await asset('engraved'), star = await asset('sparkle');
  assert.notEqual(eye, star);
  const blank = ref((await call('create_project', { mode, aspect: '1:1' })).data);
  const points = [{ x: -410, y: 260, time: 0 }, { x: -200, y: -310, time: 0.3 },
    { x: 100, y: 240, time: 0.7 }, { x: 380, y: -200, time: 1 }];
  const add = { op: 'addSource', assetId: star, ref: 'ink' };
  const stroke = { op: 'addStroke', ref: 'sweep', source: 'ink', points };
  const manual = (await call('apply_edits', { ...blank, operations: [
    { op: 'setCanvas', background: '#170c2b' }, add,
    { op: 'addSource', assetId: eye, ref: 'eye' },
    { op: 'addSource', assetId: eye, ref: 'spare' },
    { op: 'setSource', target: 'spare', patch: { retired: true } },
    { op: 'setSource', target: 'eye', patch: { retired: true } },
    { ...stroke, patch: { pattern: 'bristle', size: 210, scatter: 0.24, spacing: 0.16 } },
    { op: 'addStroke', source: 'eye', ref: 'watch', points: [{ x: 0, y: 0, time: 0 }], patch: { size: 420 } }
  ] })).data;
  const a = ref(manual);
  const ids = z.object({ sweep: z.uuid(), watch: z.uuid(), ink: z.uuid() }).parse(manual.refs);
  const target = ids.sweep;
  assert.deepEqual((await call('get_stroke', { ...a, strokeId: target, offset: 1, limit: 2 })).data.points, points.slice(1, 3));
  assert.deepEqual(await frame(a, 0), await frame(a, 1));
  const baseline = (await call('get_project')).data;
  for (const bad of [
    { op: 'removeSource', target: ids.ink }, { op: 'addLayer', assetId: star, ref: 'bad' },
    { op: 'setStroke', target, patch: { points: points.slice(1) } },
    { op: 'setStroke', target, patch: { size: 601 } },
    { op: 'setStroke', target, patch: { replay: true, speed: 4, points: points.map(p => ({ ...p, time: 0 })) } },
    { op: 'setAutopaint', patch: { brush: { replay: true } } },
    { op: 'setAutopaint', patch: { enabled: true, duration: 0.15, pause: 0, reach: 1800, brush: { size: 24, spacing: 0.1 } } }
  ]) {
    const failure = await call('apply_edits', { ...a, operations: [{ op: 'removeStroke', target: ids.watch }, bad] }, true);
    assert.equal(failure.data.index, 1);
    assert.deepEqual((await call('get_project')).data, baseline);
  }
  await call('render_frame', { ...a, seconds: 61 }, true);
  const fork = async (project: typeof a, name: string) => ref((await call('duplicate_project', { ...project, name })).data);
  const b = ref((await call('apply_edits', { ...await fork(a, 'Trace'), operations: [
    { op: 'setStroke', target, patch: { pattern: 'stripes', direction: 'ping-pong', replay: true, lifetime: 0.54 } }
  ] })).data);
  const c = ref((await call('apply_edits', { ...await fork(b, 'Rain'), operations: [
    { op: 'setStroke', target, patch: { hidden: true } },
    { op: 'setAutopaint', patch: { enabled: true, seed: 42, gesture: 'arcs', duration: 0.5,
      pause: 0.1, reach: 900, brush: { pattern: 'dots', size: 290, spacing: 0.11 } } }
  ] })).data);
  const compare = await call('compare_variations', { projects: [a, b, c], seconds: [0, 0.4, 1.8] });
  await writeFile(dir + '/studies.png', compare.png);
  const revised = ref((await call('apply_edits', { ...await fork(c, 'Veil'), operations: [
    { op: 'setStroke', target, patch: { hidden: false } },
    { op: 'setAutopaint', patch: { brush: { lifetime: 0.8 } } }
  ] })).data);
  const match = await call('compare_variations', { projects: [c, revised], seconds: [0.4, 1, 1.8] });
  await writeFile(dir + '/matched.png', match.png);
  const first = await frame(revised, 0);
  before = await frame(revised, 1.8);
  assert.notDeepEqual(first, before);
  assert.deepEqual(await frame(revised, 0), first);
  const undo = ref((await call('undo', revised)).data);
  assert.notDeepEqual(await frame(undo, 1.8), before);
  const r = ref((await call('redo', undo)).data);
  await call('render_frame', { ...revised, seconds: 0 }, true);
  assert.deepEqual(before, await frame(r, 1.8));
  assert.equal((await call('analyze_loop', { ...r, duration: 2 })).data.compatible, false);
  const sheet = await call('render_contact_sheet', { ...r, seconds: [1.8, 0, 0.4, 1.8] });
  console.log(sheet.data.backend);
  assert.equal(sheet.data.backend, process.argv.includes('--2d') ? 'canvas2d' : 'webgl');
  await writeFile(dir + '/revision.png', sheet.png);
  const solo = await call('render_frame', { ...r, seconds: 1.8, strokeId: target });
  assert.notDeepEqual(solo.png, (await call('render_frame', { ...r, seconds: 1.8, autopaintOnly: true })).png);
  state = (await call('get_project')).data.paint;
  filename = z.string().parse((await call('save_project', r)).data.filename);
  const saved = JSON.parse(await readFile(output + '/' + filename, 'utf8'));
  assert.equal(saved.paint.version, 2);
  assert.equal(saved.paint.assets.length, 3);
  assert.equal(Object.keys(saved.assets).length, 2);
  saved.paint.strokes[0].assetId = saved.paint.strokes[0].id;
  await writeFile(output + '/invalid.slapchop', JSON.stringify(saved));
  const { movie, references } = await verifyExport(connection, output, r, 20);
  if (process.argv.includes('--studio')) await artistEdit(output, filename, movie, references);
  assert.deepEqual(before, await frame(r, 1.8));
} finally {
  await client.close();
}

const fresh = await connect({ SLAP_OUTPUT: output });
try {
  await fresh.call('open_project', { filename: 'invalid.slapchop' }, true);
  const opened = (await fresh.call('open_project', { filename })).data;
  assert.deepEqual(opened.paint, state);
  assert.deepEqual(before, (await fresh.call('render_frame', { ...ref(opened), seconds: 1.8 })).png);
  await fresh.call('apply_edits', { ...ref(opened), operations: [{ op: 'setAutopaint', patch: { seed: 99 } }] });
  if (process.argv.includes('--studio')) {
    await fresh.call('close_project', { ...ref((await fresh.call('get_project')).data), discard: true });
    const artist = (await fresh.call('open_project', { filename: 'ArtistEdit.slapchop' })).data;
    const paint = z.object({ strokes: z.array(z.object({ hidden: z.boolean() })) });
    assert.equal(paint.parse(artist.paint).strokes[0].hidden, true);
    const revised = ref((await fresh.call('apply_edits', { ...ref(artist), operations: [
      { op: 'setAutopaint', patch: { pause: 1 } }
    ] })).data);
    assert.equal(paint.parse((await fresh.call('get_project')).data.paint).strokes[0].hidden, true);
    await fresh.call('save_project', revised);
  }
  console.log('Paint acceptance passed', filename);
} finally {
  await fresh.client.close();
}
