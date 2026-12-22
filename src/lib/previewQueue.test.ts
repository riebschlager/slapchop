import { expect, it, vi } from 'vitest';
import { createPreviewQueue } from './previewQueue';

it('bounds work, promotes shared requests and drops obsolete consumers', async () => {
  const load = createPreviewQueue<number>(1);
  const order: number[] = [];
  let finish: (n: number) => void;
  const shared = vi.fn(async () => order.push(3));
  const a = new AbortController();
  const b = new AbortController();
  const first = load('a', a.signal, false, () => new Promise((resolve) => { finish = resolve; }));
  const second = load('b', a.signal, false, async () => order.push(2));
  const third = load('c', b.signal, false, shared);
  const duplicate = load('c', a.signal, true, shared);
  const obsolete = load('d', b.signal, false, async () => order.push(4));
  b.abort();
  await expect(obsolete).rejects.toMatchObject({ name: 'AbortError' });
  expect(order).toEqual([]);
  finish(1);
  await Promise.all([first, second, third, duplicate]);
  expect(shared).toHaveBeenCalledOnce();
  expect(order).toEqual([3, 2]);
});

it('aborts active work when the last consumer leaves', async () => {
  const load = createPreviewQueue<void>(2);
  const a = new AbortController();
  const done = load('a', a.signal, false, (signal) => new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve());
  }));
  a.abort();
  await done;
});
