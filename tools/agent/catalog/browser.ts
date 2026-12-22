import { chromium, type Browser, type Page } from 'playwright';
import { bundle, routeBundle } from '../browser.ts';
import type { Row } from './page.ts';

export const png = (url: string) => Buffer.from(url.split(',')[1], 'base64');

export class AnalysisError extends Error {}
export class Analyzer {
  private files?: Awaited<ReturnType<typeof bundle>>;
  private browser?: Browser;
  private page?: Page;
  private jobs = 0;

  async close() {
    const browser = this.browser;
    this.page = this.browser = undefined;
    await browser?.close();
  }

  private async run<T>(task: (page: Page) => Promise<T>) {
    if (!this.page || ++this.jobs >= 20) {
      await this.close();
      this.jobs = 0;
      this.files ??= await bundle('catalog/page.ts');
      this.browser = await chromium.launch({
        args: process.argv.includes('--single-process')
          ? ['--single-process', '--no-zygote', '--in-process-gpu']
          : []
      });
      const page = await this.browser.newPage({ serviceWorkers: 'block' });
      await page.goto(await routeBundle(page, this.files));
      await page.waitForFunction(() => !!window.gifCatalog);
      this.page = page;
    }
    const page = this.page;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        task(page),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('Analysis timeout')), 30000);
        })
      ]);
    } catch (error) {
      await this.close();
      throw new AnalysisError(String(error), { cause: error });
    } finally {
      clearTimeout(timer);
    }
  }

  analyze(bytes: Buffer) {
    return this.run(async (page) => {
      let warning = false;
      const listen = (msg: { text(): string }) => {
        if (/Warning, gif stream/.test(msg.text())) warning = true;
      };
      page.on('console', listen);
      try {
        const result = await page.evaluate(
          (data) => window.gifCatalog.analyze(data),
          bytes.toString('base64')
        );
        if (warning) throw Error('Corrupt GIF pixel stream');
        return result;
      } finally {
        page.off('console', listen);
      }
    });
  }

  board(rows: Row[]) {
    return this.run((page) => page.evaluate((items) => window.gifCatalog.board(items), rows)).then(png);
  }
}
