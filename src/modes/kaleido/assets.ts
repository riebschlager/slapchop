import type { KaleidoAsset } from './model';

// Resolve stills before publishing the library. A lazy image load can miss
// step zero or even an entire generation during a synchronous export seek.
export async function decodeKaleidoStills(assets: KaleidoAsset[]): Promise<KaleidoAsset[]> {
  return Promise.all(assets.map(async asset => {
    if (asset.gifData) return asset;
    const image = new Image();
    image.src = asset.src;
    try {
      await image.decode();
    } catch {
      throw new Error(`Could not decode Kaleidoscope source “${asset.name}”.`);
    }
    return { ...asset, image, width: image.naturalWidth, height: image.naturalHeight };
  }));
}
