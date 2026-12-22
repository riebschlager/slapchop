import { parseGifFile } from '../../../src/lib/gifUtils';
import { measure } from './measure';

function canvas(w: number, h: number) {
  const el = document.createElement('canvas');
  el.width = w;
  el.height = h;
  const c = el.getContext('2d', { willReadFrequently: true });
  if (!c) throw Error('Canvas unavailable');
  return c;
}

function tile(
  c: CanvasRenderingContext2D,
  image: CanvasImageSource,
  w: number,
  h: number,
  x: number,
  y: number,
  size: number
) {
  for (let i = 0; i < size; i += 8)
    for (let j = 0; j < size; j += 8) {
      c.fillStyle = (i + j) % 16 ? '#aaa' : '#ccc';
      c.fillRect(x + i, y + j, 8, 8);
    }
  const scale = size / Math.max(w, h);
  c.imageSmoothingQuality = 'high';
  c.drawImage(image, x + (size - w * scale) / 2, y + (size - h * scale) / 2, w * scale, h * scale);
}

async function analyze(data: string) {
  const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
  const gif = await parseGifFile(new File([bytes], 'asset.gif', { type: 'image/gif' }));
  if (!gif) throw Error('Studio decoder rejected GIF');
  const { frames, width, height } = gif;
  try {
    const c = canvas(width, height);
    const metrics = measure(
      width,
      height,
      frames.map((f) => f.delayMs),
      (i) => {
        c.clearRect(0, 0, width, height);
        c.drawImage(frames[i].image, 0, 0);
        return c.getImageData(0, 0, width, height).data;
      }
    );
    const thumb = canvas(192, 192);
    tile(thumb, frames[metrics.thumb].image, width, height, 0, 0, 192);
    const sheet = canvas(
      168 * Math.min(4, metrics.samples.length),
      192 * Math.ceil(metrics.samples.length / 4)
    );
    sheet.fillStyle = '#161621';
    sheet.fillRect(0, 0, sheet.canvas.width, sheet.canvas.height);
    sheet.font = '13px monospace';
    sheet.fillStyle = '#ffffff';
    metrics.samples.forEach(({ index, ms }, i) => {
      const x = (i % 4) * 168 + 4,
        y = Math.floor(i / 4) * 192 + 4;
      tile(sheet, frames[index].image, width, height, x, y, 160);
      sheet.fillText('#' + index + '   ' + ms + ' ms', x, y + 179);
    });
    return { metrics, thumb: thumb.canvas.toDataURL(), sheet: sheet.canvas.toDataURL() };
  } finally {
    for (const { image } of frames) if (image instanceof ImageBitmap) image.close();
  }
}

export type Row = { title: string; items: { label: string; png: string }[] };
async function board(rows: Row[]) {
  const c = canvas(1024, rows.length * 260);
  c.fillStyle = '#141421';
  c.fillRect(0, 0, 1024, c.canvas.height);
  for (const [n, row] of rows.entries()) {
    const y = n * 260;
    c.fillStyle = '#9ff4dd';
    c.font = 'bold 20px sans-serif';
    c.fillText(row.title, 16, y + 28, 990);
    if (!row.items.length) {
      c.font = '16px sans-serif';
      c.fillStyle = '#ccc';
      c.fillText('No matches on this page', 16, y + 68);
    }
    for (const [i, item] of row.items.entries()) {
      const image = new Image();
      image.src = 'data:image/png;base64,' + item.png;
      await image.decode();
      const x = i * 200 + 16;
      c.drawImage(image, x, y + 40, 192, 192);
      c.fillStyle = '#fff';
      c.font = '14px monospace';
      c.fillText(i + 1 + '  ' + item.label, x, y + 251, 190);
    }
  }
  return c.canvas.toDataURL();
}
declare global {
  interface Window {
    gifCatalog: { analyze: typeof analyze; board: typeof board };
  }
}
window.gifCatalog = { analyze, board };
