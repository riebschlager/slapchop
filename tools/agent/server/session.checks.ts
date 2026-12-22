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
  await studio.create('1:1');
  await page.close();
  assert.match(studio.status().lastLoss, /unsaved.*revision 1/);
  const recovered = await studio.create('9:16');
  assert.equal(recovered.revision, 2);
  const resumed = await studio.start();
  await assert.rejects(
    studio.run(signal, () => resumed.waitForTimeout(5000), 40),
    /timed out/
  );
  assert(!studio.status().running);
  assert.match(studio.status().lastLoss, /unsaved.*revision 2/);
  const cancel = new AbortController();
  const restarted = await studio.start();
  const pending = studio.run(cancel.signal, () => restarted.waitForTimeout(5000));
  setTimeout(() => cancel.abort(), 40);
  await assert.rejects(pending, /Cancelled/);
  assert(!studio.status().running);
  console.log('Queue, unexpected page closure, recovery, timeout and cancellation passed');
} finally {
  await studio.shutdown();
}
