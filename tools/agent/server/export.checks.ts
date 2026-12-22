import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundle, session } from '../browser.ts';
import { fixtures } from '../fixtures.ts';
import { files } from './files.ts';
import { exportAnimation } from './export.ts';

const output = await mkdtemp(join(await realpath(tmpdir()), 'slapchop-export-'));
try {
  const disk = await files({ SLAP_OUTPUT: output });
  const build = await bundle();
  for (const forced of [false, true]) {
    await session(build, forced, async page => {
      await page.evaluate(source => window.slapchopStudy.compose([{
        source, patch: {
          symmetry: 'none', scaleX: 2.8, scaleY: 2.8,
          motionX: { type: 'sine', amplitude: 270, speed: 1, phase: 0 }
        }
      }]), fixtures().eye);
      const metadata = await exportAnimation(page, disk, {
        stem: 'blink', format: 'webm', size: 'compact', duration: 1, fps: 10
      }, new AbortController().signal);
      assert.equal(metadata.frames, 10);
      const bytes = await readFile(join(output, metadata.filename));
      assert.equal(bytes.length, metadata.bytes);
      const result = await page.evaluate(async data => {
        const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: 'video/webm' }));
        try {
          const video = document.createElement('video');
          const wait = (event: string) => new Promise<void>((resolve, reject) => {
            video.addEventListener(event, () => resolve(), { once: true });
            video.onerror = () => reject(Error(video.error?.message));
          });
          const loaded = wait('loadeddata');
          video.src = url;
          await loaded;
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 540;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          const pixels = (source: CanvasImageSource) => {
            ctx.drawImage(source, 0, 0);
            return ctx.getImageData(0, 0, 540, 540).data;
          };
          const errors = [];
          for (const time of [0, 0.3, 0.5, 0.9]) {
            const seek = wait('seeked');
            video.currentTime = time + 0.02;
            await seek;
            const frame = pixels(video);
            const image = new Image();
            image.src = window.slapchopStudy.frames([time])[0];
            await image.decode();
            const target = pixels(image);
            errors.push(frame.reduce((sum, v, i) => sum + Math.abs(v - target[i]), 0) / frame.length);
          }
          return { width: video.videoWidth, duration: video.duration, errors };
        } finally {
          URL.revokeObjectURL(url);
        }
      }, bytes.toString('base64'));
      console.log(metadata.backend, result);
      assert.equal(result.width, metadata.width);
      assert(Math.abs(result.duration - 1) < 0.01);
      assert(result.errors.every(value => value < 5));
    });
  }
} finally {
  await rm(output, { recursive: true, force: true });
}
