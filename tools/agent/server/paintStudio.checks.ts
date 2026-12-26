import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { launchStudio } from '../browser.ts';

// Serve only the built studio and its hashed resources inside Playwright.
// The artist's browser has no agent bridge and no catalog.
export async function artistEdit(output: string, filename: string, movie: string, references: { time: number; png: string }[]) {
  const browser = await launchStudio();
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(10000);
    const origin = 'http://127.0.0.1';
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/') return route.fulfill({ path: resolve('../../dist/index.html') });
      if (/^\/assets\/[a-zA-Z0-9_.-]+$/.test(url.pathname))
        return route.fulfill({ path: resolve('../../dist' + url.pathname) });
      return route.abort();
    });
    await page.goto(origin + (process.argv.includes('--2d') ? '/?renderer=2d' : '/'));
    await page.getByRole('dialog', { name: 'Welcome to Slapchop' }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('input[accept*=".slapchop"]').setInputFiles(output + '/' + filename);
    await page.getByRole('button', { name: 'Hide sweep' }).click();
    await page.getByRole('button', { name: 'Show sweep' }).waitFor();
    const download = page.waitForEvent('download');
    await page.locator('[title^="Save Project"]').click();
    await (await download).saveAs(output + '/ArtistEdit.slapchop');

    const data = (await readFile(output + '/' + movie)).toString('base64');
    const errors = await page.evaluate(async ({ data, references }) => {
      const video = document.createElement('video');
      const wait = (name: string) => new Promise<void>((resolve, reject) => {
        video.addEventListener(name, () => resolve(), { once: true });
        video.onerror = () => reject(Error(video.error?.message));
      });
      const ready = wait('loadeddata');
      video.src = 'data:video/webm;base64,' + data;
      await ready;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 540;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      const pixels = (source: CanvasImageSource) => {
        context.drawImage(source, 0, 0);
        return context.getImageData(0, 0, 540, 540).data;
      };
      const errors = [];
      for (const { time, png } of references) {
        const seek = wait('seeked');
        video.currentTime = time + 0.02;
        await seek;
        const actual = pixels(video);
        const expected = new Image();
        expected.src = 'data:image/png;base64,' + png;
        await expected.decode();
        const target = pixels(expected);
        errors.push(actual.reduce((sum, v, j) => sum + Math.abs(v - target[j]), 0) / actual.length);
      }
      return errors;
    }, { data, references });
    console.log('VP9 mean channel errors', errors);
    assert(errors.every(value => value < 5));
  } finally {
    await browser.close();
  }
}
