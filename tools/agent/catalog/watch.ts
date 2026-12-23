import { setTimeout as delay } from 'node:timers/promises';
import { index, snapshot } from './storage.ts';
import { enrich } from './vision.ts';

export type Library = {
  source: string;
  dir: string;
  folders: string[];
  model: string;
  port: number;
};

export async function watchLibrary(
  library: Library,
  signal: AbortSignal,
  interval = 2000,
  report: (message: object) => void = (message) => console.log(JSON.stringify(message, null, 2))
) {
  const { source, dir, folders, model, port } = library;
  let previous = '',
    published = '',
    nextVision = 0,
    rescan = 0;
  const failed = new Set<string>();
  let lastError = '';
  while (!signal.aborted) {
    try {
      const current = await snapshot(source, folders);
      if (current !== previous) {
        previous = current;
      } else {
        if (published !== current || Date.now() >= rescan) {
          const result = await index(source, dir, folders, signal, undefined, current);
          published = current;
          rescan = Date.now() + 30 * 60_000;
          nextVision = 0;
          report({ indexed: result });
        }
        if (model !== 'off' && Date.now() >= nextVision) {
          // Yield to file changes between assets, even with a large initial backlog.
          nextVision = Date.now() + 60_000;
          const result = await enrich(dir, port, model, 1, false, { signal, skip: failed });
          if (result.completed || result.errors.length) {
            for (const error of result.errors) failed.add(error.id);
            report({ model, ...result });
            nextVision = 0;
          } else if (failed.size) {
            // Retry only after all other assets had a turn, even on slow models.
            failed.clear();
            nextVision = Date.now() + 5 * 60_000;
          }
        }
        lastError = '';
      }
    } catch (error) {
      if (signal.aborted) break;
      if (String(error) !== lastError) report({ waiting: String(error) });
      lastError = String(error);
      previous = '';
    }
    await delay(interval, undefined, { signal }).catch((error) => {
      if (!signal.aborted) throw error;
    });
  }
}
