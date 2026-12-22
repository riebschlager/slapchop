import { z } from 'zod';
import { connect } from './client.ts';
import { mkdir, writeFile } from 'node:fs/promises';
const briefs = [
  'A religious experience on the internet in 1997',
  'An unsettling corporate training video from another dimension',
  'A cosmic event interrupted by something incredibly mundane',
  'A hypnotic, psychedelic celebration of obsolete technology',
  'Something that feels simultaneously sacred and completely stupid'
];
if (!process.env.SLAP_SOURCE || !process.env.SLAP_CATALOG) throw Error('Set SLAP_SOURCE and SLAP_CATALOG');
const { client, call } = await connect({
  SLAP_SOURCE: process.env.SLAP_SOURCE,
  SLAP_CATALOG: process.env.SLAP_CATALOG
});
const dir = 'tmp/review-' + Date.now();
await mkdir(dir, { mode: 0o700 });
console.log(dir);
try {
  console.log((await call('get_catalog_stats')).data);
  const seen = new Set<string>();
  for (const [i, text] of briefs.entries()) {
    const { data, png } = await call('search_assets', { text, preview: true });
    const items = z
      .array(z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), description: z.string().optional() }))
      .parse(data.items);
    console.log(
      i,
      JSON.stringify(data).length,
      png?.length,
      items.map((a) => a.id.slice(0, 8) + ' ' + (a.description || ''))
    );
    if (!png) continue;
    await writeFile(dir + '/' + i + '.png', png);
    await writeFile(dir + '/' + i + '.json', JSON.stringify(data));
    for (const { id } of items.slice(0, 2)) {
      if (seen.has(id)) continue;
      seen.add(id);
      const sheet = await call('inspect_asset', { id });
      await writeFile(dir + '/' + id.slice(0, 8) + '.png', sheet.png);
      await writeFile(dir + '/' + id.slice(0, 8) + '.json', JSON.stringify(sheet.data));
    }
  }
} finally {
  await client.close();
}
