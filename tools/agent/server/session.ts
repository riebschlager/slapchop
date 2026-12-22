import { randomUUID } from 'node:crypto';
import type { Browser, Page } from 'playwright';
import { bundle, launchStudio, loadStudio } from '../browser.ts';
import { Problem } from './files.ts';
import { validate } from './project.ts';

type Study = Window['slapchopStudy'];
type Summary = Awaited<ReturnType<Study['open']>>;
type Ref = { projectId?: string; expectedRevision?: number };

export class Session {
  private browser?: Browser;
  private page?: Page;
  private files?: Awaited<ReturnType<typeof bundle>>;
  private blank: string;
  private backend?: string;
  private revision = 0;
  private queue = Promise.resolve();
  private project?: { projectId: string; revision: number; saved: boolean; state: Summary };
  private loss?: string;
  private stopping = new AbortController();
  private starts = 0;
  private forced = process.argv.includes('--2d');

  status() {
    const p = this.project;
    return {
      running: !!this.page,
      starts: this.starts,
      requested: this.forced ? 'canvas2d' : 'default',
      backend: this.backend,
      lastLoss: this.loss,
      projectId: p?.projectId,
      revision: p?.revision,
      saved: p?.saved
    };
  }

  async shutdown() {
    this.stopping.abort();
    await this.queue;
    await this.reset();
  }

  async reset(reason?: string) {
    const browser = this.browser;
    const p = this.project;
    if (p && reason)
      this.loss =
        reason + ' lost ' + (p.saved ? 'saved' : 'unsaved') + ' ' + p.projectId + ' revision ' + p.revision;
    this.browser = this.page = this.project = this.backend = undefined;
    await browser?.close();
  }

  // Keep the queue occupied until interrupted work has actually stopped.
  run<T>(signal: AbortSignal, work: () => Promise<T>, timeout = 45000): Promise<T> {
    const job = this.queue.then(async () => {
      signal.throwIfAborted();
      this.stopping.signal.throwIfAborted();
      const deadline = AbortSignal.any([this.stopping.signal, signal, AbortSignal.timeout(timeout)]);
      let cleanup: Promise<void>;
      const interrupt = () => {
        cleanup = this.reset('Interrupted');
      };
      deadline.addEventListener('abort', interrupt, { once: true });
      try {
        return await work();
      } finally {
        deadline.removeEventListener('abort', interrupt);
        if (deadline.aborted) {
          await cleanup;
          await this.reset('Interrupted');
          throw new Problem('Cancelled or timed out. Check get_status before retrying.');
        }
      }
    });
    this.queue = job.then(
      () => {},
      () => {}
    );
    return job;
  }

  async start() {
    if (this.page) return this.page;
    try {
      this.files ??= await bundle();
      this.stopping.signal.throwIfAborted();
      const browser = (this.browser = await launchStudio());
      this.stopping.signal.throwIfAborted();
      const page = await browser.newPage({ serviceWorkers: 'block' });
      const lost = () => {
        if (browser === this.browser) void this.reset('Browser or page closed');
      };
      browser.on('disconnected', lost);
      page.on('close', lost);
      page.on('crash', lost);
      page.on('pageerror', lost);
      this.backend = await loadStudio(page, this.files, this.forced);
      if (!['canvas2d', 'webgl', 'webgpu'].includes(this.backend)) throw Error();
      this.blank = await page.evaluate(async () => {
        window.slapchopStudy.blank('9:16');
        return window.slapchopStudy.save();
      });
      if (browser !== this.browser || page.isClosed()) throw Error();
      this.starts++;
      return (this.page = page);
    } catch {
      await this.reset('Startup failed');
      throw new Problem(
        'Chromium failed. Install Playwright Chromium, check permissions or try --2d. See MCP.md.'
      );
    }
  }

  async create(aspect: Parameters<Study['blank']>[0], json?: string) {
    if (this.project) throw new Problem('Save and close the active project first');
    const page = await this.start();
    if (json !== undefined) validate(json, this.blank);
    try {
      const state = await page.evaluate(
        async ({ json, aspect }) =>
          json === undefined ? window.slapchopStudy.blank(aspect) : window.slapchopStudy.open(json),
        { json, aspect }
      );
      this.project = { projectId: randomUUID(), revision: ++this.revision, saved: json !== undefined, state };
      return this.get({});
    } catch {
      await this.reset('Open failed');
      throw new Problem('Studio could not decode this project. Try a supported GIF study.');
    }
  }

  get(ref: Ref) {
    const p = this.project;
    if (!p) throw new Problem(this.loss || 'Create or open a project first');
    if (
      (ref.projectId && ref.projectId !== p.projectId) ||
      (ref.expectedRevision !== undefined && ref.expectedRevision !== p.revision)
    )
      throw new Problem('Stale project or revision. Call get_project.');
    const { state, ...meta } = p;
    return {
      ...meta,
      ...state,
      layers: state.layers.map(({ delays, ...l }) => ({
        ...l,
        frames: delays.length,
        durationMs: delays.reduce((a, b) => a + b, 0)
      }))
    };
  }

  async save(ref: Ref, write: (data: string) => Promise<string>) {
    this.get(ref);
    const data = await this.page.evaluate(() => window.slapchopStudy.save());
    validate(data, this.blank);
    const filename = await write(data);
    if (this.project) this.project.saved = true;
    return { filename, ...ref };
  }

  async close(ref: Ref, discard: boolean) {
    const p = this.get(ref);
    if (!p.saved && !discard) throw new Problem('Save first or pass discard:true');
    await this.page.evaluate((json) => window.slapchopStudy.open(json), this.blank);
    this.project = undefined;
    return { closed: p.projectId };
  }

  async frames(ref: Ref, seconds: number[]) {
    this.get(ref);
    const { urls, backend } = await this.page.evaluate(
      (times) => ({
        urls: window.slapchopStudy.frames(times),
        backend: window.slapchopStudy.status()
      }),
      seconds
    );
    this.backend = backend;
    return urls.map((url) => Buffer.from(url.split(',')[1], 'base64'));
  }
}
