import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Session } from './session.ts';

const studio = new Session();
const signal = new AbortController().signal;
try {
  const order: number[] = [];
  await Promise.all([
    studio.run(signal, async () => {
      await delay(10);
      order.push(1);
    }),
    studio.run(signal, async () => {
      order.push(2);
    })
  ]);
  assert.deepEqual(order, [1, 2]);
  const page = await studio.start();
  const original = await studio.create('1:1');
  await page.close();
  assert.match(studio.status().lastLoss, /unsaved.*revision 1/);
  assert.deepEqual(studio.get({}), original);
  const first = { projectId: original.projectId, expectedRevision: original.revision };
  const [render] = await studio.frames(first, [0]);
  assert(render.length > 0);
  await studio.close(first, true);
  const recovered = await studio.create('9:16');
  assert.equal(recovered.revision, 2);
  const resumed = await studio.start();
  await assert.rejects(
    studio.run(signal, () => resumed.waitForTimeout(5000), 40),
    /timed out/
  );
  assert(!studio.status().running);
  assert.match(studio.status().lastLoss, /unsaved.*revision 2/);
  assert.deepEqual(studio.get({}), recovered);
  const cancel = new AbortController();
  await studio.start();
  const reference = { projectId: recovered.projectId, expectedRevision: recovered.revision };
  // A cancelled caller can still finish non-interruptible asset preparation.
  // The commit must check its deadline before touching history or mounting.
  const pending = studio.run(cancel.signal, async () => {
    const prepared = studio.json(reference);
    cancel.abort();
    await delay(10);
    return studio.commit(reference, 'edit', prepared);
  });
  await assert.rejects(pending, /Cancelled/);
  assert(!studio.status().running);
  assert.deepEqual(studio.get({}), recovered);
  console.log('Queue, unexpected page closure, recovery, timeout and cancellation passed');
} finally {
  await studio.shutdown();
}
