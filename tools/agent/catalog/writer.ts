import { mkdir } from 'node:fs/promises';
import { lock } from 'proper-lockfile';

export async function withWriter<T>(dir: string, run: () => Promise<T>) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const release = await lock(dir, { stale: 60000 }).catch((error) => {
    if (error.code === 'ELOCKED')
      throw Error('Catalog busy. Stop the watcher or wait for the current writer.');
    throw error;
  });
  try {
    return await run();
  } finally {
    await release();
  }
}
