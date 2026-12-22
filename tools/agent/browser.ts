import { build } from 'vite';
import { chromium, type Page } from 'playwright';
import { resolve } from 'node:path';

export async function bundle(input = 'page.ts') {
  const result = await build({
    configFile: false, publicDir: false, logLevel: 'error',
    resolve: { alias: { '@': resolve('../../src') } },
    build: { write: false, target: 'esnext', rollupOptions: { input } }
  });
  if (Array.isArray(result) || !('output' in result)) throw new Error('Expected a single agent build');
  const files = new Map<string, string | Buffer>();
  for (const chunk of result.output) {
    files.set('/' + chunk.fileName, chunk.type === 'chunk' ? chunk.code : Buffer.from(chunk.source));
    if (chunk.type === 'chunk' && chunk.isEntry) {
      files.set('/', `<!doctype html><title>Slapchop study</title>
        <body style="background:#09061e;display:grid;place-items:center;margin:0;height:100vh">
        <script type="module" src="/${chunk.fileName}"></script>`);
    }
  }
  return files;
}

export async function routeBundle(page: Page, files: Awaited<ReturnType<typeof bundle>>) {
  const origin = 'http://127.0.0.1';
  // Fulfill only this build in memory. No listening socket or Vite dev server.
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const body = files.get(url.pathname);
    if (url.origin !== origin || !body) return route.abort();
    return route.fulfill({ body, contentType: url.pathname === '/' ? 'text/html' : 'text/javascript' });
  });
  return origin;
}

export function launchStudio() {
  return chromium.launch({
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => ['HOME','PATH','TMPDIR','LANG','DISPLAY','XAUTHORITY'].includes(key))),
    headless: !process.argv.includes('--headed'),
    args: process.argv.includes('--single-process') ? ['--single-process', '--no-zygote', '--in-process-gpu'] : []
  });
}

export async function loadStudio(page: Page, files: Awaited<ReturnType<typeof bundle>>, forced: boolean) {
  const origin = await routeBundle(page, files);
  const url = new URL(origin);
  if (forced) url.searchParams.set('renderer', '2d');
  if (process.argv.includes('--headed')) url.searchParams.set('show', '1');
  await page.goto(url.href);
  await page.waitForFunction(() => window.slapchopStudy && window.slapchopStudy.status() !== 'pending');
  const backend = await page.evaluate(() => window.slapchopStudy.status());
  return backend;
}

export async function session<T>(files: Awaited<ReturnType<typeof bundle>>, forced: boolean, run: (page: Page) => Promise<T>) {
  const browser = await launchStudio();
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const errors: Error[] = [];
    page.on('pageerror', error => errors.push(error));
    const backend = await loadStudio(page, files, forced);
    const system = await (await browser.newBrowserCDPSession()).send('SystemInfo.getInfo');
    const device = system.gpu.auxAttributes?.glRenderer;
    console.log({ requested: forced ? '2d' : 'default', backend, device, chromium: browser.version() });
    if (forced ? backend !== 'canvas2d' : !['webgl', 'webgpu'].includes(backend)) {
      throw new Error('Unexpected renderer ' + backend);
    }
    const timeout = setTimeout(() => void browser.close({ reason: 'Study exceeded two minutes' }), 120_000);
    const value = await run(page).finally(() => clearTimeout(timeout));
    if (errors.length) throw new AggregateError(errors, 'Uncaught errors in the study page');
    if (backend !== await page.evaluate(() => window.slapchopStudy.status())) throw new Error('Renderer changed');
    return { backend, device, chromium: browser.version(), value };
  } finally {
    await browser.close();
  }
}
