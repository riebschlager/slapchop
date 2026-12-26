import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { z } from 'zod';
import type { connect } from './client.ts';

type Connection = Awaited<ReturnType<typeof connect>>;
const ref = (data: Record<string, unknown>) => ({
  projectId: z.uuid().parse(data.projectId),
  expectedRevision: z.int().parse(data.revision)
});

export async function author(
  connection: Connection,
  output: string,
  imports: string,
  changeFixture: () => Promise<string>
) {
  const { client } = connection;
  const profile = { calls: 0, jsonBytes: 0, pngBytes: 0, peakJsonBytes: 0 };
  const call: Connection['call'] = async (name, args, error) => {
    const result = await connection.call(name, args, error);
    const bytes = Buffer.byteLength(JSON.stringify(result.data ?? null));
    profile.calls++;
    profile.jsonBytes += bytes;
    profile.peakJsonBytes = Math.max(profile.peakJsonBytes, bytes);
    profile.pngBytes += result.png?.length ?? 0;
    return result;
  };
  const tools = (await client.listTools()).tools;
  for (const name of ['apply_edits', 'undo', 'redo', 'analyze_loop', 'duplicate_project',
    'list_projects', 'switch_project', 'compare_variations', 'export_animation']) {
    assert(tools.some(t => t.name === name && t.inputSchema.type === 'object'), name);
  }
  const schema = tools.find(t => t.name === 'apply_edits').inputSchema;
  assert.match(JSON.stringify(schema.properties.operations), /motionScale/);
  assert(schema.required.includes('operations'));
  const mode = await call('describe_mode', { mode: 'symmetry' });
  assert.match(JSON.stringify(mode.data), /apply_edits/);
  const asset = async (text: string) => {
    const hits = await call('search_assets', { text, limit: 1 });
    return z.array(z.object({ id: z.string() })).parse(hits.data.items)[0].id;
  };
  const star = await asset('sparkle');
  const plume = await asset('flame');
  const eye = await asset('engraved');
  assert.equal(new Set([star, plume, eye]).size, 3);
  const blank = (await call('create_project', { aspect: '9:16' })).data;
  const b = ref(blank);
  const frame = async (reference: typeof b, seconds: number) =>
    (await call('render_frame', { ...reference, seconds, size: 540 })).png;
  const current = async () => (await call('get_project')).data;
  const edit = async (reference: typeof b, operations: unknown[], fail = false) =>
    (await call('apply_edits', { ...reference, operations }, fail)).data;
  const add = { op: 'addLayer', assetId: star, ref: 'halo' };
  await edit({ ...b, projectId: randomUUID() }, [add], true);
  await edit(b, [add, add], true);
  await edit(b, [{ ...add, patch: { src: 'file:///tmp/image' } }], true);
  const invalid = await edit(b, [add, { op: 'setLayer', target: 'halo', patch: { opacity: 2 } }], true);
  assert.equal(invalid.index, 1);
  assert.equal(invalid.field, 'patch.opacity');
  assert(invalid.reason && invalid.recovery);
  await edit(b, [{ ...add, assetId: '0'.repeat(64) }], true);
  await edit(b, Array.from({ length: 17 }, (_, i) => ({ ...add, ref: 'layer' + i })), true);
  await edit(b, Array.from({ length: 5 }, (_, i) => ({
    ...add, ref: 'layer' + i, patch: { symmetry: 'radial', radialSegments: 64 }
  })), true);
  assert.deepEqual(await current(), blank);
  await call('undo', b, true);

  const motion = { type: 'sine', speed: 0.5, amplitude: 30, phase: 1 };
  const patch = {
    name: 'Pulse', rotation: 8, x: 310, y: 10, scaleX: 1.7, scaleY: 1.2, gifSpeed: 2,
    symmetry: 'radial', symmetryParams: { originX: -12 }, radialSegments: 7,
    opacity: 0.85, blendMode: 'screen', motionX: motion,
    motionScale: { ...motion, amplitude: 0.2 }, motionRotation: { ...motion, phase: 0 }
  };
  const made = await edit(b, [
    { op: 'setCanvas', aspect: '1:1', background: '#190621' },
    add,
    { op: 'setLayer', target: 'halo', patch },
    { op: 'addLayer', assetId: plume, ref: 'icon', patch: { scaleX: 2, scaleY: 2 } },
    { op: 'duplicateLayer', target: 'icon', ref: 'echo', patch: { hidden: true } },
    { op: 'moveLayer', target: 'echo', index: 0 },
    { op: 'setEffects', patch: { enabled: true, rgbSplitEnabled: true, rgbSplitOffset: 5 } }
  ]);
  const ids = z.object({ icon: z.uuid(), halo: z.uuid(), echo: z.uuid() }).parse(made.refs);
  const a = ref(made);
  assert.equal(a.expectedRevision, b.expectedRevision + 1);
  const initial = await current();
  const layers = z.array(z.looseObject({ id: z.uuid() })).parse(initial.layers);
  assert.equal(layers.length, 3);
  assert.equal(layers[0].id, ids.echo);
  assert.equal(layers[0].hidden, true);
  const halo = layers.find(l => l.id === ids.halo);
  for (const [field, value] of Object.entries(patch)) {
    if (field === 'symmetryParams') assert.equal(z.object({ originX: z.number() }).parse(halo[field]).originX, -12);
    else assert.deepEqual(halo[field], value);
  }
  const first = await frame(a, 0);
  assert.notDeepEqual(first, await frame(a, 0.2));
  const solo = await call('render_frame', { ...a, layerId: ids.echo, seconds: 0 });
  assert.notDeepEqual(first, solo.png);
  assert.deepEqual(solo.png, (await call('render_frame', { ...a, layerId: ids.icon, seconds: 0 })).png);
  const uniform = await call('render_contact_sheet', { ...a, samples: 4, duration: 2, size: 160 });
  assert.deepEqual(uniform.data.seconds, [0, 0.5, 1, 1.5]);
  assert.deepEqual(await frame(a, 0), first);
  assert.equal((await call('analyze_loop', { ...a, duration: 2 })).data.compatible, true);
  assert.equal((await call('analyze_loop', { ...a, duration: 0.3 })).data.compatible, false);
  await edit(b, [add], true);
  const remove = { op: 'removeLayer', target: ids.halo };
  const failure = await edit(a, [remove, remove], true);
  assert.equal(failure.index, 1);
  assert.equal(failure.field, 'target');
  assert(failure.reason && failure.recovery);
  assert.deepEqual(await current(), initial);
  assert.deepEqual(await frame(a, 0), first);
  const undone = ref((await call('undo', a)).data);
  assert.equal(undone.expectedRevision, a.expectedRevision + 1);
  assert.deepEqual((await current()).layers, []);
  assert.equal((await current()).canvasAspect, '9:16');
  await call('undo', undone, true);
  await call('redo', a, true);
  const original = ref((await call('redo', undone)).data);
  assert.equal(original.expectedRevision, undone.expectedRevision + 1);
  assert.deepEqual((await current()).layers, initial.layers);
  assert.deepEqual(await frame(original, 0), first);

  const branch = ref((await call('duplicate_project', { ...original, name: 'Echo' })).data);
  assert.notEqual(branch.projectId, original.projectId);
  assert.deepEqual(await frame(branch, 0), first);
  const wide = ref(await edit(branch, [{ op: 'setCanvas', aspect: '16:9' }]));
  assert.deepEqual((await current()).layers, initial.layers);
  const alternate = ref(await edit(wide, [
    { op: 'replaceAsset', target: ids.icon, assetId: eye },
    remove,
    { op: 'setLayer', target: ids.echo, patch: { hidden: false, motionY: { ...motion, type: 'noise' } } }
  ]));
  const changed = await current();
  assert.equal(z.array(z.unknown()).parse(changed.layers).length, 2);
  const before = ref((await call('undo', alternate)).data);
  assert.deepEqual((await current()).layers, initial.layers);
  const again = ref((await call('redo', before)).data);
  assert.deepEqual((await current()).layers, changed.layers);
  const back = ref((await call('undo', again)).data);
  const revised = ref(await edit(back, [remove]));
  await call('redo', revised, true);
  await call('switch_project', branch, true);
  const third = (await call('duplicate_project', { ...revised, name: 'Echo' })).data;
  assert.notEqual(third.name, 'Echo');
  const compare = { projects: [original, revised, ref(third)], seconds: [0, 0.2], size: 192 };
  const sheet = await call('compare_variations', compare);
  assert(sheet.png);
  assert.deepEqual((await call('compare_variations', compare)).png, sheet.png);
  assert.deepEqual(ref(await current()), ref(third));
  await call('close_project', { ...ref(third), discard: true });
  assert.equal(z.array(z.unknown()).parse((await call('list_projects')).data.projects).length, 2);
  await call('switch_project', original);
  assert.deepEqual(await frame(original, 0), first);
  const stale = await changeFixture();
  await edit(original, [remove, { ...add, assetId: stale }], true);
  assert.deepEqual(ref(await current()), original);
  const saved = await call('save_project', { ...original, stem: 'Pulse' });
  await call('reset_session', {}, true);
  await call('switch_project', revised);
  await call('close_project', { ...revised, discard: true });
  await call('switch_project', original);
  await call('close_project', original);
  const opened = ref((await call('open_project', { filename: saved.data.filename })).data);
  assert.deepEqual((await current()).layers, initial.layers);
  assert.deepEqual((await current()).masterFx, initial.masterFx);
  assert.deepEqual(await frame(opened, 0), first);
  await verifyExport({ client, call }, output, opened);
  const continued = ref(await edit(opened, [remove]));
  await call('close_project', { ...continued, discard: true });

  // A v21 static image fixture, independent of the animated-only catalog.
  const doc = JSON.parse(await readFile(imports + '/Oracle.slapchop', 'utf8'));
  const layer = { ...doc.layers[0], name: 'Red.png', symmetry: 'none', x: 0, motionX: undefined, motionRotation: undefined };
  const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: '#FF0000' } })
    .png().toBuffer();
  doc.layers = [layer];
  doc.assets = { [layer.assetId]: {
    type: 'image/png', name: 'Red.png', dataUrl: 'data:image/png;base64,' + png.toString('base64')
  } };
  await writeFile(imports + '/Static.slapchop', JSON.stringify(doc));
  const still = ref((await call('open_project', { filename: 'Static.slapchop', directory: 'import' })).data);
  const red = await frame(still, 0);
  assert.deepEqual(await frame(still, 1), red);
  const center = await sharp(red).extract({ top: 270, left: 270, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
  assert.deepEqual([...center], [255, 0, 0]);
  const copy = (await call('save_project', still)).data;
  await call('close_project', still);
  const restored = ref((await call('open_project', { filename: copy.filename })).data);
  assert.deepEqual(await frame(restored, 0), red);
  await call('close_project', restored);
  console.log('Authoring checks (structured payloads and raw PNGs, excluding cancellation)', profile);
}

export async function verifyExport({ client, call }: Connection, output: string, project: ReturnType<typeof ref>, frames = 5) {
  const options = { ...project, format: 'gif', size: 'compact', duration: frames / 10, fps: 10, stem: 'Pulse' };
  await call('export_animation', { ...options, stem: '../Pulse' }, true);
  await call('export_animation', { ...options, expectedRevision: 1 }, true);
  await call('export_animation', { ...options, duration: 10, size: 'full', fps: 50 }, true);
  const movie = (await call('export_animation', { ...options, format: 'webm' })).data;
  assert.equal(movie.frames, frames);
  assert.equal(movie.revision, project.expectedRevision);
  assert.equal((await readFile(output + '/' + movie.filename)).length, movie.bytes);
  const result = (await call('export_animation', options)).data;
  assert.equal(result.projectId, project.projectId);
  assert.equal(result.revision, project.expectedRevision);
  const file = await readFile(output + '/' + result.filename);
  assert.equal(file.length, result.bytes);
  const gif = await sharp(file, { animated: true }).metadata();
  assert.equal(gif.pages, frames);
  assert.equal(gif.pageHeight, 540);
  assert.deepEqual(gif.delay, Array(frames).fill(100));
  const references: { time: number; png: string }[] = [];
  for (const i of new Set([0, 2, 4, Math.floor(frames / 2), frames - 2, frames - 1])) {
    const rendered = await call('render_frame', { ...project, size: 540, seconds: i / 10 });
    references.push({ time: i / 10, png: rendered.png.toString('base64') });
    const expected = await sharp(rendered.png).removeAlpha().raw().toBuffer();
    const decoded = await sharp(file, { page: i }).removeAlpha().raw().toBuffer();
    assert.equal(decoded.length, expected.length);
    const mae = decoded.reduce((sum, v, j) => sum + Math.abs(v - expected[j]), 0) / decoded.length;
    assert(mae < 6, 'GIF channel error ' + mae);
  }
  const steps: number[] = [];
  const progress = await client.callTool({ name: 'export_animation', arguments: options }, undefined, {
    onprogress: update => steps.push(update.progress)
  });
  assert(!progress.isError);
  assert.deepEqual(steps, [0, 1, 2]);
  const files = await readdir(output);
  const cancel = new AbortController();
  const pending = client.callTool({
    name: 'export_animation', arguments: { ...options, duration: 10 }
  }, undefined, { signal: cancel.signal });
  setTimeout(() => cancel.abort(), 80);
  await assert.rejects(pending);
  // get_project waits for the studio queue to finish cleanup.
  assert.deepEqual(ref((await call('get_project')).data), project);
  assert.deepEqual(await readdir(output), files);
  assert((await call('render_frame', { ...project, seconds: 0 })).png);
  return { movie: z.string().parse(movie.filename), references };
}
