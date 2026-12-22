import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, symlink, writeFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { connect } from './client.ts';
import { author } from './author.checks.ts';
import { demo } from '../catalog/demo.ts';

await mkdir('tmp', { recursive: true });
const dir = await mkdtemp(resolve('tmp/accept-'));
await demo(dir);
const output = dir + '/out';
const imports = dir + '/in';
await mkdir(imports);
await copyFile('tmp/Oracle.slapchop', imports + '/Oracle.slapchop');
await symlink(imports + '/Oracle.slapchop', imports + '/link.slapchop');
const oracle = JSON.parse(await readFile(imports + '/Oracle.slapchop', 'utf8'));
await writeFile(imports + '/future.slapchop', JSON.stringify({ ...oracle, version: 99 }));
oracle.assets[oracle.layers[0].assetId].dataUrl = 'https://example.invalid';
await writeFile(imports + '/url.slapchop', JSON.stringify(oracle));
const source = dir + '/demo-source',
  catalog = dir + '/demo-catalog';
const manifest = JSON.parse(await readFile(catalog + '/manifest.json', 'utf8'));
await writeFile(imports + '/invalid.slapchop', '{');
await writeFile(imports + '/huge.slapchop', Buffer.alloc(16 * 1024 ** 2 + 1));
const empty = await connect({ SLAP_OUTPUT: output });
try {
  assert.equal((await empty.call('get_catalog_stats')).data.available, false);
  await empty.call('search_assets', {}, true);
} finally {
  await empty.client.close();
}
const { client, call } = await connect({
  SLAP_OUTPUT: output,
  SLAP_IMPORT: imports,
  SLAP_SOURCE: source,
  SLAP_CATALOG: catalog
});
const ref = (data: Record<string, unknown>) => ({
  projectId: z.uuid().parse(data.projectId),
  expectedRevision: z.int().parse(data.revision)
});
const status = async () => (await call('get_status')).data.browser;
try {
  const tools = (await client.listTools()).tools;
  console.log(tools.map((t) => t.name));
  assert(tools.some((t) => t.name === 'create_project'));
  assert.equal(z.object({ running: z.boolean() }).parse(await status()).running, false);
  await call('inspect_asset', { id: '../bad' }, true);
  await call('search_assets', { limit: 21 }, true);
  const hits = await call('search_assets', { text: 'religious internet 1997', preview: true });
  assert(hits.png);
  const ids = z
    .array(z.object({ id: z.string() }))
    .parse(hits.data.items)
    .map((a) => a.id);
  assert((await call('preview_assets', { ids })).png);
  assert((await call('inspect_asset', { id: ids[0] })).png);
  const fallback = await call('inspect_asset', { id: ids[0], view: 'thumb', inline: false });
  assert(!fallback.png);
  assert((await readFile(output + '/' + fallback.data.artifact)).length > 0);
  await call('search_assets', { contrast: ids[0], filters: { minDuration: 10 } });
  await call('inspect_asset', { id: 'f'.repeat(64) }, true);
  const stale = manifest.assets.find((asset: { id: string }) => asset.id === ids[0]);

  const blank = await call('create_project');
  console.log(await status());
  assert.deepEqual(blank.data.layers, []);
  const b = ref(blank.data);
  await call('close_project', b, true);
  await call('render_frame', { ...b, seconds: 0, expectedRevision: 42 }, true);
  await call('save_project', { ...b, stem: '../x' }, true);
  await call('save_project', { ...b, projectId: 'bad' }, true);
  const saved = await call('save_project', b);
  assert.notEqual(saved.data.filename, (await call('save_project', b)).data.filename);
  await call('close_project', b);
  const restoredBlank = await call('open_project', { filename: saved.data.filename });
  assert.deepEqual(restoredBlank.data.layers, []);
  await call('close_project', ref(restoredBlank.data));
  for (const filename of [
    '../bad.slapchop',
    '/tmp/x.slapchop',
    'link.slapchop',
    'future.slapchop',
    'invalid.slapchop',
    'huge.slapchop',
    'url.slapchop'
  ]) {
    await call('open_project', { filename, directory: 'import' }, true);
  }
  const opened = await call('open_project', { filename: 'Oracle.slapchop', directory: 'import' });
  const r = ref(opened.data);
  assert(r.expectedRevision > b.expectedRevision);
  assert.deepEqual((await call('get_project')).data, opened.data);
  const frame = async (reference: typeof r, seconds: number) =>
    (await call('render_frame', { ...reference, seconds })).png;
  const first = await frame(r, 0);
  assert(first);
  const second = await frame(r, 0.35);
  assert.notDeepEqual(first, second);
  assert.deepEqual(first, await frame(r, 0));
  assert((await call('render_contact_sheet', { ...r, seconds: [0, 0.35, 1, 1.55], artifact: true })).png);
  const file = await call('save_project', r);
  await call('close_project', r);
  const reopened = await call('open_project', { filename: file.data.filename });
  assert.deepEqual(reopened.data.layers, opened.data.layers);
  assert.deepEqual(first, await frame(ref(reopened.data), 0));
  assert.deepEqual(second, await frame(ref(reopened.data), 0.35));
  assert.equal(z.object({ starts: z.number() }).parse(await status()).starts, 1);
  await call('close_project', ref(reopened.data));
  await author({ client, call }, output, imports, async () => {
    for (const name of stale.paths) await writeFile(source + '/' + name, 'changed');
    await call('inspect_asset', { id: ids[0] }, true);
    return ids[0];
  });
  const starts = z.object({ starts: z.number() }).parse(await status()).starts;
  await call('reset_session');
  await call('create_project', { aspect: '16:9' });
  assert.equal(z.object({ starts: z.number() }).parse(await status()).starts, starts + 1);
  await call('reset_session', { discard: true });
  const cancel = new AbortController();
  const request = client.callTool({ name: 'create_project', arguments: {} }, undefined, {
    signal: cancel.signal
  });
  setTimeout(() => cancel.abort(), 30);
  await assert.rejects(request);
  await call('reset_session');
  assert.equal(z.object({ running: z.boolean() }).parse(await status()).running, false);
  console.log('Verified studio round-trip', dir);
} finally {
  await client.close();
}
