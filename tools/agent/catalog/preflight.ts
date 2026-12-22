export const maxBytes = 20 * 1024 ** 2;

// Walk blocks without decoding or creating per-frame objects. Bound even malformed input.
export function preflight(data: Buffer) {
  if (data.length > maxBytes) throw Error('Oversized file');
  if (!/^GIF8[79]a$/.test(data.toString('latin1', 0, 6))) throw Error('Unsupported signature');
  const width = data.readUInt16LE(6),
    height = data.readUInt16LE(8);
  if (!width || !height || Math.max(width, height) > 2048) throw Error('Unsupported dimensions');
  const table = (flags: number) => (flags & 128 ? 6 << (flags & 7) : 0);
  let p = 13 + table(data[10]),
    frames = 0;
  while (p < data.length) {
    const marker = data[p++];
    if (marker === 59) {
      if (frames < 2) throw Error(frames ? 'Single-frame GIF' : 'Empty GIF');
      return width * height * frames;
    }
    if (marker === 33) {
      p++;
    } else if (marker === 44) {
      const w = data.readUInt16LE(p + 4),
        h = data.readUInt16LE(p + 6);
      if (!w || !h || data.readUInt16LE(p) + w > width || data.readUInt16LE(p + 2) + h > height)
        throw Error('Invalid frame bounds');
      if (++frames > 600 || width * height * frames > 48 * 1024 ** 2) throw Error('Oversized decoded GIF');
      p += 9 + table(data[p + 8]);
      const code = data[p++];
      if (code < 2 || code > 8 || !data[p]) throw Error('Invalid image data');
    } else throw Error('Unexpected GIF block');
    while (p < data.length && data[p]) p += data[p] + 1;
    p++;
  }
  throw Error('Truncated GIF');
}
