// Hold the slot through encoding too. Otherwise a slow encoder can accumulate
// an unbounded backlog of completed multi-megabyte downloads.
export function createPreviewQueue<T>(limit: number) {
  interface Job {
    key: string;
    controller: AbortController;
    run: (signal: AbortSignal) => Promise<T>;
    consumers: number;
    result: Promise<T>;
    resolve: (value: T) => void;
    reject: (error: unknown) => void;
  }
  const jobs = new Map<string, Job>();
  const waiting: Job[] = [];
  let running = 0;

  function pump() {
    while (running < limit && waiting.length) {
      const job = waiting.shift()!;
      running++;
      job.run(job.controller.signal).then(job.resolve, job.reject).finally(() => {
        // Header validation can reject before the response body has finished.
        job.controller.abort();
        if (jobs.get(job.key) === job) jobs.delete(job.key);
        running--;
        pump();
      });
    }
  }

  return (key: string, signal: AbortSignal, priority: boolean, run: Job['run']): Promise<T> => {
    if (signal.aborted) return Promise.reject(signal.reason);
    let job = jobs.get(key);
    if (!job) {
      let resolve!: Job['resolve'];
      let reject!: Job['reject'];
      const result = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
      job = { key, controller: new AbortController(), run, consumers: 0, result, resolve, reject };
      jobs.set(key, job);
      waiting.push(job);
    }
    const index = waiting.indexOf(job);
    if (priority && index > 0) waiting.unshift(...waiting.splice(index, 1));
    job.consumers++;
    const release = () => {
      job.consumers--;
      if (job.consumers || jobs.get(key) !== job) return;
      jobs.delete(key);
      job.controller.abort();
      const queued = waiting.indexOf(job);
      if (queued >= 0) {
        waiting.splice(queued, 1);
        job.reject(job.controller.signal.reason);
      }
    };
    signal.addEventListener('abort', release, { once: true });
    pump();
    return job.result.finally(() => signal.removeEventListener('abort', release));
  };
}
