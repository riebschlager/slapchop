import { withWriter } from './writer.ts';
import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Analyzer } from './browser.ts';
import { atomic, index, load, preview } from './storage.ts';
import { effective, search } from './search.ts';
import { enrich, models, overrides } from './vision.ts';
import { briefs, demo } from './demo.ts';

const {
  positionals: [command, arg],
  values: v
} = parseArgs({
  allowPositionals: true,
  options: {
    source: { type: 'string' },
    catalog: { type: 'string' },
    folders: { type: 'string' },
    port: { type: 'string' },
    model: { type: 'string' },
    limit: { type: 'string' },
    offset: { type: 'string' },
    filters: { type: 'string' },
    contrast: { type: 'string' },
    force: { type: 'boolean' },
    sheet: { type: 'boolean' },
    'single-process': { type: 'boolean' }
  }
});
const dir = command === 'demo' ? 'tmp/demo-catalog' : v.catalog;
const port = Number(v.port ?? 1234);
const limit = Number(v.limit ?? (command === 'enrich' ? 10 : 5));

async function main() {
  if (command === 'models') return models(port);
  if (!dir) throw Error('Specify --catalog DIR or run demo');
  if (!Number.isInteger(limit) || limit < 1) throw Error('Expected positive limit');
  if (command === 'index') {
    if (!v.source) throw Error('Specify --source DIR');
    return withWriter(dir, () => index(v.source, dir, v.folders?.split(',')));
  }
  if (command === 'enrich') {
    if (!v.model) throw Error('Specify --model INSTANCE');
    return withWriter(dir, () => enrich(dir, port, v.model, limit, v.force));
  }
  if (command === 'demo') console.error(await demo());
  const { assets } = await load(dir);
  const notes = await overrides(dir);
  if (command === 'inspect') {
    const a = assets.find((a) => a.id === arg);
    if (!a) throw Error('Unknown asset ID');
    return {
      ...a,
      manual: notes[a.id],
      effective: effective(a, notes),
      previews: a.measured ? [preview(dir, a.id, 'thumb'), preview(dir, a.id, 'sheet')] : []
    };
  }
  if (!['demo', 'search', 'board'].includes(command))
    throw Error('Use index, models, enrich, inspect, search, board or demo');
  const queries = command === 'search' ? [arg ?? ''] : command === 'board' && arg ? arg.split('|') : briefs;
  if (queries.length > 10) throw Error('At most ten briefs');
  const results = queries.map((text) => ({
    text,
    ...search(assets, notes, {
      text,
      limit,
      offset: Number(v.offset ?? 0),
      filters: v.filters ? JSON.parse(v.filters) : {},
      contrast: v.contrast
    })
  }));
  if (command === 'search' && !v.sheet) return results[0];
  const driver = new Analyzer();
  try {
    const rows = await Promise.all(
      results.map(async (r) => ({
        title: r.text || 'Shortlist',
        items: await Promise.all(
          r.items.slice(0, 5).map(async (item) => ({
            label: item.id.slice(0, 8) + '   ' + item.score,
            png: await readFile(preview(dir, item.id, 'thumb'), 'base64')
          }))
        )
      }))
    );
    const file = join(dir, 'shortlist.png');
    await atomic(file, await driver.board(rows));
    return { file, results };
  } finally {
    await driver.close();
  }
}

try {
  const start = performance.now();
  const result = await main();
  console.log(JSON.stringify(result, null, 2));
  if (result && 'errors' in result && result.errors.length) process.exitCode = 2;
  console.error(
    JSON.stringify({
      seconds: +((performance.now() - start) / 1000).toFixed(2),
      nodePeakMiB: Math.round(process.resourceUsage().maxRSS / 1024)
    })
  );
} catch (error) {
  console.error(String(error));
  process.exitCode = 1;
}
