import { randomUUID } from 'node:crypto';
import type { Browser, Page } from 'playwright';
import { bundle, launchStudio, loadStudio } from '../browser.ts';
import { Problem } from './files.ts';
import { validate } from './project.ts';

type Study = Window['slapchopStudy'];
type Summary = Awaited<ReturnType<Study['open']>>;
type Ref = { projectId?: string; expectedRevision?: number };

type Project = {
  projectId: string;
  name: string;
  revision: number;
  saved: boolean;
  state: Summary;
  json: string;
  past: string[];
  future: string[];
};

export class Session {
  private browser?: Browser;
  private page?: Page;
  private files?: Awaited<ReturnType<typeof bundle>>;
  private blank: string;
  private backend?: string;
  private revision = 0;
  private queue = Promise.resolve();
  // Only the mounted snapshot owns browser resources. History never holds decoded frames.
  private projects = new Map<string, Project>();
  private project?: Project;
  private mounted?: string;
  private deadline?: AbortSignal;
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
    if (!reason) {
      this.projects.clear();
      this.project = undefined;
    }
    const browser = this.browser;
    const p = this.project;
    if (p && reason)
      this.loss =
        reason + ' during ' + (p.saved ? 'saved' : 'unsaved') + ' ' + p.projectId + ' revision ' + p.revision;
    this.browser = this.page = this.mounted = this.backend = undefined;
    await browser?.close();
  }

  // Keep the queue occupied until interrupted work has actually stopped.
  run<T>(signal: AbortSignal, work: (deadline: AbortSignal) => Promise<T>, timeout = 45000): Promise<T> {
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
        this.deadline = deadline;
        return await work(deadline);
      } finally {
        this.deadline = undefined;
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

  private check(page?: Page) {
    this.deadline?.throwIfAborted();
    if (page && (this.page !== page || page.isClosed())) throw new Problem('Browser lost. Retry the operation.');
  }

  // A failed loader can own partially materialized URLs/bitmaps. Drop the whole
  // disposable browser and remount the last committed bytes on demand.
  private async mount(json: string) {
    this.check();
    const page = await this.start();
    this.check(page);
    if (this.mounted === json && this.project?.json === json) return this.project.state;
    try {
      const state = await page.evaluate(data => window.slapchopStudy.open(data), json);
      this.check(page);
      this.mounted = json;
      return state;
    } catch {
      await this.reset('Open failed');
      throw new Problem('Studio could not decode this study. Check embedded images and retry.');
    }
  }

  list() {
    return [...this.projects.values()].map(p => ({
      projectId: p.projectId, name: p.name, revision: p.revision, saved: p.saved,
      active: p === this.project, undo: p.past.length, redo: p.future.length
    }));
  }

  private name(requested: string) {
    if (this.projects.size >= 6) throw new Problem('Six projects open. Close one before creating another.');
    let name = requested;
    for (let n = 2; this.list().some(p => p.name === name); n++) name = requested + '-' + n;
    return name;
  }

  async create(aspect: Parameters<Study['blank']>[0], json?: string, requested = 'Study') {
    if (this.project) throw new Problem('Save and close the active project first or duplicate_project');
    const name = this.name(requested);
    await this.start();
    const data = json ?? JSON.stringify({ ...JSON.parse(this.blank), canvasAspect: aspect });
    validate(data, this.blank);
    const state = await this.mount(data);
    this.check();
    this.project = { projectId: randomUUID(), name, revision: ++this.revision, saved: json !== undefined,
      state, json: data, past: [], future: [] };
    this.projects.set(this.project.projectId, this.project);
    this.trim();
    return this.get({});
  }

  private resolve(ref: Ref, active = true) {
    const p = active ? this.project : this.projects.get(ref.projectId);
    if (!p || (ref.projectId && ref.projectId !== p.projectId) ||
        (ref.expectedRevision !== undefined && ref.expectedRevision !== p.revision))
      throw new Problem('Missing, inactive or stale project or revision. Call list_projects or get_project.');
    return p;
  }

  get(ref: Ref) {
    const { state, json, past, future, ...meta } = this.resolve(ref);
    return {
      ...meta, undo: past.length, redo: future.length, ...state,
      layers: state.layers.map(({ delays, ...l }) => ({
        ...l, frames: delays.length, durationMs: delays.reduce((a, b) => a + b, 0)
      }))
    };
  }

  duplicate(ref: Ref, requested: string) {
    const source = this.resolve(ref);
    const name = this.name(requested);
    this.project = { ...source, name, projectId: randomUUID(), revision: ++this.revision,
      saved: false, past: [], future: [] };
    this.projects.set(this.project.projectId, this.project);
    this.trim();
    return this.get({});
  }

  async switch(ref: Ref) {
    const p = this.resolve(ref, false);
    await this.mount(p.json);
    this.check();
    this.project = p;
    return this.get({});
  }

  // Bound history independently per branch. Only v21 document fields enter
  // history, including aspect and masterFx as in the store's partialize().
  private trim() {
    const p = this.project;
    let bytes = 0;
    const stack = p.past.length ? p.past : p.future;
    while (p.past.length + p.future.length > 12) stack.shift();
    for (const data of [...p.past, ...p.future]) bytes += Buffer.byteLength(data);
    while (bytes > 32 * 1024 ** 2) {
      const removed = (p.past.length > p.future.length ? p.past : p.future).shift();
      bytes -= Buffer.byteLength(removed);
    }
  }

  json(ref: Ref) { return this.resolve(ref).json; }
  template() { return this.blank; }

  async commit(ref: Ref, change: 'undo' | 'redo' | 'edit', data?: string) {
    const p = this.resolve(ref);
    const from = change === 'undo' ? p.past : p.future;
    const to = change === 'undo' ? p.future : p.past;
    const next = change === 'edit' ? data : from.at(-1);
    if (!next) throw new Problem('Nothing to ' + change);
    const state = await this.mount(next);
    this.check();
    if (change === 'edit') from.length = 0;
    else from.pop();
    to.push(p.json);
    Object.assign(p, { json: next, state, saved: false, revision: ++this.revision });
    this.trim();
    return { projectId: p.projectId, revision: p.revision, undo: p.past.length, redo: p.future.length };
  }

  async activePage(ref: Ref) {
    await this.mount(this.resolve(ref).json);
    this.check();
    return this.page;
  }

  async save(ref: Ref, write: (data: string) => Promise<string>) {
    const page = await this.activePage(ref);
    const data = await page.evaluate(() => window.slapchopStudy.save());
    validate(data, this.blank);
    this.check(page);
    const filename = await write(data);
    this.check();
    this.project.saved = true;
    return { filename, ...ref, revision: this.project.revision };
  }

  async close(ref: Ref, discard: boolean) {
    const p = this.resolve(ref);
    if (!p.saved && !discard) throw new Problem('Save first or pass discard:true');
    if (this.page) await this.mount(this.blank);
    this.check();
    this.projects.delete(p.projectId);
    this.project = undefined;
    return { closed: p.projectId };
  }

  async frames(ref: Ref, seconds: number[], layerId?: string, inactive = false) {
    const p = this.resolve(ref, !inactive);
    let json = p.json;
    if (layerId) {
      const doc = JSON.parse(json);
      const index = p.state.layers.findIndex(l => l.id === layerId);
      if (index < 0) throw new Problem('Unknown layer. Call get_project.');
      const layer = doc.layers[index];
      doc.layers = [{ ...layer, hidden: false }];
      doc.assets = { [layer.assetId]: doc.assets[layer.assetId] };
      json = JSON.stringify(doc);
    }
    await this.mount(json);
    const page = this.page;
    const { urls, backend } = await page.evaluate(
      times => ({ urls: window.slapchopStudy.frames(times), backend: window.slapchopStudy.status() }), seconds
    );
    this.check(page);
    this.backend = backend;
    return urls.map(url => Buffer.from(url.split(',')[1], 'base64'));
  }
}
