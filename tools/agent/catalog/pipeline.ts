import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { index, json, validateManifest } from './storage.ts';
import { enrich } from './vision.ts';
import { watchLibrary } from './watch.ts';
import { withWriter } from './writer.ts';

async function settings() {
  const env = process.env;
  if (env.SLAP_SOURCE || env.SLAP_CATALOG) {
    if (!env.SLAP_SOURCE || !env.SLAP_CATALOG) throw Error('Set both SLAP_SOURCE and SLAP_CATALOG');
    return { source: env.SLAP_SOURCE, dir: env.SLAP_CATALOG };
  }
  const file = new URL('../../../.codex/config.toml', import.meta.url);
  const text = await readFile(file, 'utf8').catch(() => {
    throw Error('Configure .codex/config.toml or set SLAP_SOURCE and SLAP_CATALOG');
  });
  const config = parse(text) as {
    mcp_servers?: { slapchop?: { env?: Record<string, string>; args?: string[] } };
  };
  const server = config.mcp_servers?.slapchop;
  const source = server?.env?.SLAP_SOURCE,
    dir = server?.env?.SLAP_CATALOG;
  if (!source || !dir) throw Error('Missing SlapChop MCP source or catalog');
  if (server.args?.includes('--single-process')) process.argv.push('--single-process');
  return { source, dir };
}

async function main() {
  const command = process.argv[2];
  if (!['sync', 'watch', 'enrich'].includes(command)) throw Error('Expected sync, watch or enrich');
  const { source, dir } = await settings();
  const port = Number(process.env.SLAP_PORT ?? 1234);
  const model = process.env.SLAP_MODEL ?? (process.platform === 'darwin' ? 'apple-vision' : 'auto');
  if (!model || !Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid model or port');
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  await withWriter(dir, async () => {
    const saved = await json(join(dir, 'manifest.json'));
    const folders =
      process.env.SLAP_FOLDERS?.split(',').map((s) => s.trim()) ??
      (saved === undefined ? ['.'] : validateManifest(saved).folders);
    if (!Array.isArray(folders) || !folders.length || folders.some((f) => !f))
      throw Error('Expected a nonempty folder list');
    const library = { source, dir, folders, model, port };
    if (command === 'watch') {
      console.log('Watching GIFs. Press Ctrl-C to stop.', library);
      return watchLibrary(library, controller.signal);
    }
    if (command === 'enrich' && model === 'off') throw Error('SLAP_MODEL=off disables enrichment');
    const result =
      command === 'sync'
        ? await index(source, dir, folders, controller.signal)
        : await enrich(dir, port, model, Infinity, false, { signal: controller.signal });
    console.log(JSON.stringify(result, null, 2));
    if (result.errors.length) process.exitCode = 2;
  });
}

main().catch((error) => {
  if (error.name !== 'AbortError') {
    console.error(String(error));
    process.exitCode = 1;
  }
});
