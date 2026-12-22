import sharp from 'sharp';
import { Problem } from './files.ts';

export const imageBudget = 1500000;
export async function board(inputs: Buffer[], labels: string[], size: number) {
  const cols = Math.ceil(Math.sqrt(inputs.length));
  const rows = Math.ceil(inputs.length / cols);
  const background = '#15122b';
  const tiles = [];
  let width = 0,
    height = 0;
  for (const input of inputs) {
    if (!input.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
      throw new Problem('Expected PNG preview');
    const image = sharp(input, { limitInputPixels: 1024 * 1024 });
    if ((await image.metadata()).format !== 'png') throw new Problem('Invalid PNG preview');
    const { data, info } = await image
      .resize(size, size, { fit: 'inside' })
      .png()
      .toBuffer({ resolveWithObject: true });
    width = Math.max(width, info.width);
    height = Math.max(height, info.height);
    tiles.push(data);
  }
  if (labels.length) height += 26;
  const overlays = tiles.flatMap((input, i) => {
    const left = (i % cols) * width,
      top = Math.floor(i / cols) * height;
    const result = [{ input, left, top }];
    if (labels.length)
      result.push({
        left,
        top: top + height - 26,
        input: Buffer.from(
          `<svg width="${width}" height="26"><text x="6" y="18" fill="#ffdf83" font-family="monospace" font-size="14">${labels[i]}</text></svg>`
        )
      });
    return result;
  });
  const { data, info } = await sharp({
    create: { width: width * cols, height: height * rows, channels: 3, background }
  })
    .composite(overlays)
    .png()
    .toBuffer({ resolveWithObject: true });
  if (data.length > imageBudget) throw new Problem('Preview exceeds 1.5 MB. Reduce size or count.');
  return { data, width: info.width, height: info.height };
}
