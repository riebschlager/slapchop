import { watchLibrary } from './watch.ts';
import { withWriter } from './writer.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GifWriter } from 'omggif';
import { fixtures, print } from '../fixtures.ts';
import { measure } from './measure.ts';
import { preflight, maxBytes } from './preflight.ts';
import { index, snapshot, load, atomic, preview, resolveAsset } from './storage.ts';
import { effective, search } from './search.ts';
import { enrich, notes, overrides } from './vision.ts';
import { fields, type Asset } from './types.ts';

const red = [255, 0, 0, 255],
  invisible = [0, 255, 0, 0];
const pixel = (...values: number[][]) => new Uint8ClampedArray(values.flat());
const metrics = measure(2, 1, [100, 300], (i) =>
  i ? pixel(invisible, [0, 0, 255, 255]) : pixel(red, invisible)
);

test('time-weighted colors, hidden RGB, mass, wrap, brief transients', () => {
  assert.deepEqual(metrics.palette, [
    { hex: '#0000ff', share: 0.75 },
    { hex: '#ff0000', share: 0.25 }
  ]);
  assert.deepEqual(metrics.center, [0.625, 0.5]);
  assert.equal(metrics.coverage, 0.5);
  assert.equal(metrics.motion, 5);
  assert.equal(metrics.wrap, 1);
  assert.equal(metrics.discontinuity, false);
  assert.deepEqual(metrics.bounds, [0, 0, 2, 1]);
  const empty = measure(1, 1, [30, 30], (i) => pixel(i ? invisible : [1, 2, 3, 0]));
  assert.equal(empty.center, null);
  assert.equal(empty.motion, 0);
  const event = measure(1, 1, Array(20).fill(100), (i) => pixel(i === 13 ? red : invisible));
  assert.ok(event.samples.some((s) => s.index === 13));
  assert.equal(event.thumb, 13);
  assert.equal(
    measure(1, 1, Array(20).fill(100), (i) => pixel(i === 19 ? red : invisible)).discontinuity,
    true
  );
});

test('rank, explain, paginate, filter and contrast', () => {
  const asset: Asset = {
    id: 'a'.repeat(64),
    paths: ['red.gif'],
    aliases: ['red.gif'],
    bytes: 100,
    measured: metrics,
    analyzer: 1
  };
  const b = {
    ...asset,
    id: 'b'.repeat(64),
    measured: { ...metrics, transparent: false, motion: 0.02, palette: [{ hex: '#ffff00', share: 1 }] }
  };
  const manual = { [b.id]: { roles: ['comic counterpoint', 'office oracle'], mood: ['solemn'] } };
  assert.equal(search([asset, b], manual, { text: 'corporate' }).items[0].id, b.id);
  assert.equal(search([asset, b], manual, { text: 'ridiculous' }).items[0].id, b.id);
  assert.equal(search([asset, b], manual, { text: 'transparent frantic red' }).total, 1);
  assert.equal(search([b, asset], manual, { filters: { mood: 'solemn', maxMotion: 1 } }).total, 1);
  assert.equal(search([b, asset], manual, { offset: 1, limit: 1 }).items[0].id, b.id);
  assert.equal(search([asset, b], manual, { contrast: asset.id }).items[0].id, b.id);
  assert.throws(() => search([], {}, { limit: 0 }));
  assert.throws(() => search([], {}, { filters: JSON.parse('{"fake":1}') }));
});

test('bounded preflight and structured annotation rejection', () => {
  assert.throws(() => preflight(Buffer.alloc(maxBytes + 1)), /Oversized/);
  assert.throws(() => preflight(Buffer.from('GIF89a')), /bounds|range/);
  assert.throws(() => preflight(Buffer.from(print('still', [10], () => 1).data, 'base64')), /Single-frame/);
  assert.throws(() => notes({ description: 'unknown' }));
  assert.throws(() => preview('tmp', '../unsafe', 'sheet'));
});

test('checkpoint, restore, aliases, studio timing and compositing, vision cache and overrides', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'catalog-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, 'src'),
    out = join(dir, 'out');
  await mkdir(join(src, 'nested'), { recursive: true });
  await symlink(src, join(dir, 'link'));
  await assert.rejects(index(src, join(dir, 'link', 'new', 'out')), /separate/);
  const { eye, star } = fixtures();
  const a = join(src, 'a.GIF'),
    b = join(src, 'nested', 'b.gif');
  const original = Buffer.from(eye.data, 'base64');
  await writeFile(a, original);
  await writeFile(b, original);
  await writeFile(join(src, 'bad.gif'), 'not an image');
  await symlink(a, join(src, 'link.gif'));
  const controller = new AbortController();
  // Interrupt after the first durable checkpoint, before a second decode finishes.
  await writeFile(join(src, 'c.gif'), Buffer.from(star.data, 'base64'));
  await assert.rejects(
    index(src, out, ['.'], controller.signal, () => controller.abort()),
    /abort/i
  );
  await assert.rejects(load(out), /Missing/);
  const resumed = await index(src, out);
  assert.equal(resumed.files, 4);
  assert.equal(resumed.errors.length, 1);
  assert.ok(resumed.reused >= 1);
  const item = (await load(out)).assets.find((x) => x.paths.includes('a.GIF'))!;
  assert.deepEqual(item.paths, ['a.GIF', 'nested/b.gif']);
  assert.deepEqual(item.measured.delays, eye.delays);
  assert.equal(item.measured.duration, 2000);
  assert.ok(item.measured.transparent);
  assert.equal((await index(src, out)).analyzed, 0);
  await rm(preview(out, item.id, 'thumb'));
  assert.equal((await index(src, out)).analyzed, 1);
  assert.equal((await load(out)).assets.filter((x) => x.measured).length, 2);
  await rename(a, join(src, 'z.gif'));
  await rm(b);
  await index(src, out);
  const renamed = (await load(out)).assets.find((x) => x.id === item.id)!;
  assert.equal(renamed.aliases.length, 3);
  assert.deepEqual(await resolveAsset(src, renamed), original);
  const patch = Buffer.alloc(1024);
  const writer = new GifWriter(patch, 2, 1, { palette: [0, 0xff0000, 0xff, 0xffffff] });
  writer.addFrame(0, 0, 1, 1, [1], { delay: 1, disposal: 1 });
  writer.addFrame(1, 0, 1, 1, [2], { delay: 30 });
  await writeFile(join(src, 'z.gif'), patch.subarray(0, writer.end()));
  await assert.rejects(resolveAsset(src, renamed), /Changed/);
  const changed = await index(src, out);
  assert.equal(changed.missing, 1);
  assert.equal(changed.analyzed, 1);
  const active = (await load(out)).assets.find((x) => x.paths.includes('z.gif'))!;
  assert.deepEqual(active.measured.delays, [100, 300]);
  assert.equal(active.measured.coverage, 0.875);
  assert.deepEqual(active.measured.bounds, [0, 0, 2, 1]);
  await atomic(join(out, 'overrides.json'), { [active.id]: { description: 'artist', license: 'unknown' } });
  const valid = { ...Object.fromEntries(fields.map((f) => [f, []])), description: 'model', confidence: null };
  assert.throws(() => notes({ ...valid, confidence: 2 }));
  assert.throws(() => notes({ ...valid, roles: [7] }));
  let calls = 0;
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push(url);
    if (url.endsWith('/models'))
      return Response.json({
        models: [{ capabilities: { vision: true }, key: 'local', loaded_instances: [{ id: 'test' }] }]
      });
    calls++;
    assert.equal(init.redirect, 'error');
    assert.match(String(init.body), /data:image\/png;base64/);
    assert.ok(!String(init.body).includes('z.gif'));
    return Response.json({ choices: [{ message: { content: JSON.stringify(calls === 1 ? {} : valid) } }] });
  });
  await assert.rejects(enrich(out, 1234, 'missing', 1), /loaded vision/);
  assert.equal(calls, 0);
  assert.equal((await enrich(out, 1234, 'test', 10)).completed, 2);
  assert.equal(calls, 3);
  assert.equal((await enrich(out, 1234, 'test', 10)).completed, 0);
  assert.equal(calls, 3);
  assert.equal((await enrich(out, 1234, 'test', 1, true)).completed, 1);
  assert.ok(requests.every((u) => u.startsWith('http://127.0.0.1:1234/')));
  await index(src, out);
  const enriched = (await load(out)).assets.find((x) => x.id === active.id)!;
  assert.equal(enriched.vision.notes.description, 'model');
  assert.equal(effective(enriched, await overrides(out)).description, 'artist');
  assert.deepEqual(await readFile(join(src, 'c.gif')), Buffer.from(star.data, 'base64'));
});

test(
  'watcher waits for stable GIFs, serializes writes and survives an offline model',
  { timeout: 30000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'slap-watch-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = join(root, 'src'),
      dir = join(root, 'catalog');
    const folder = join(source, 'chosen');
    await mkdir(folder, { recursive: true });
    const file = join(folder, 'test.GIF');
    const data = Buffer.from(fixtures().eye.data, 'base64');
    await writeFile(join(source, 'ignored.gif'), data);
    const folders = ['chosen'];
    const initial = await snapshot(source, folders);
    await writeFile(file, 'partial');
    await assert.rejects(index(source, dir, folders, undefined, undefined, initial), /changed during/);
    await assert.rejects(load(dir), /Missing/);
    const controller = new AbortController();
    const reports: object[] = [];
    let online = false,
      posts = 0;
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (!online) throw Error('offline');
      if (url.endsWith('/models'))
        return Response.json({
          models: [{ capabilities: { vision: true }, key: 'local', loaded_instances: [{ id: 'test' }] }]
        });
      posts++;
      const content = JSON.stringify({
        ...Object.fromEntries(fields.map((k) => [k, []])),
        description: 'eye',
        confidence: null
      });
      return Response.json({ choices: [{ message: { content } }] });
    });
    const waitFor = async (key: string, count: number) => {
      for (let i = 0; i < 500; i++) {
        if (reports.filter((r) => key in r).length >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.fail(JSON.stringify(reports));
    };
    await withWriter(dir, async () => {
      await assert.rejects(
        withWriter(dir, async () => {}),
        /busy/
      );
      const running = watchLibrary(
        { source, dir, folders, model: 'auto', port: 1234 },
        controller.signal,
        40,
        (message) => reports.push(message)
      );
      try {
        await new Promise((resolve) => setTimeout(resolve, 10));
        await writeFile(file, data);
        await waitFor('waiting', 1);
        assert.deepEqual(
          (await load(dir)).assets.map((a) => a.paths),
          [['chosen/test.GIF']]
        );
        online = true;
        await rename(file, join(folder, 'renamed.gif'));
        await waitFor('completed', 1);
        assert.equal((await load(dir)).assets[0].vision.model, 'test');
        await writeFile(file, data);
        await waitFor('indexed', 3);
        assert.equal((await load(dir)).assets[0].paths.length, 2);
        await rm(file);
        await rm(join(folder, 'renamed.gif'));
        await waitFor('indexed', 4);
        assert.equal((await load(dir)).assets[0].paths.length, 0);
        assert.equal(posts, 1);
      } finally {
        controller.abort();
        await running;
      }
    });
    await withWriter(dir, async () => assert.equal((await load(dir)).assets.length, 1));
  }
);
