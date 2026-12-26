import { getDocumentSnapshot, useStore } from '../../src/store';
import { createProjectBlob, openProject } from '../../src/lib/project';
import { exportGif } from '../../src/lib/gifExport';
import { getExportSize, type CanvasAspect } from '../../src/lib/canvasSize';
import { getRendererStatus, releaseExportPaint, renderExportFrame, startRenderLoop } from '../../src/renderer/loop';
import { suspendLivePreviewRendering } from '../../src/renderer/livePreviewSuspension';
import { exportVideo } from '../../src/lib/videoExport';
import { planVideoExport } from '../../src/lib/videoCapabilities';
import type { GifData, Layer } from '../../src/types';

// Static studio images load asynchronously on first draw. Pin a single decoded
// frame in the render snapshot so even the first offline sample is complete.
const stills = new Map<string, GifData>();
async function decodeStills() {
  for (const { src, gifData } of state().layers) {
    if (gifData || stills.has(src)) continue;
    if (!src.startsWith('blob:')) throw Error('Missing embedded image');
    const blob = await (await fetch(src)).blob();
    if (blob.type !== 'image/png') throw Error('GIF could not be decoded');
    const image = await createImageBitmap(blob);
    stills.set(src, {
      width: image.width, height: image.height, totalDurationMs: 1,
      frames: [{ image, delayMs: 0, startTimeMs: 0, endTimeMs: 1 }]
    });
  }
}

const state = useStore.getState;
const canvas = document.createElement('canvas');
document.body.append(canvas);
const resume = suspendLivePreviewRendering();
const stop = startRenderLoop(document.createElement('canvas'));
window.addEventListener('pagehide', () => {
  stop();
  resume();
  release(state().layers);
}, { once: true });

function release(layers: Layer[]) {
  for (const still of stills.values()) {
    const { image } = still.frames[0];
    if (image instanceof ImageBitmap) image.close();
  }
  stills.clear();
  for (const layer of layers) {
    URL.revokeObjectURL(layer.src);
    for (const { image } of layer.gifData?.frames ?? []) {
      if (image instanceof ImageBitmap) image.close();
    }
  }
}

export type Patch = Partial<Omit<Layer, 'src' | 'gifData' | 'id' | 'name'>>;
type Source = { name: string; data: string };

function snapshot() {
  const doc = getDocumentSnapshot();
  const layers = doc.layers.map(layer => layer.gifData ? layer : { ...layer, gifData: stills.get(layer.src) });
  return { appMode: state().appMode, ...doc, layers };
}

function describe() {
  const { appMode, canvasAspect, canvasBg, layers, masterFx } = snapshot();
  return {
    appMode, canvasAspect, canvasBg, masterFx,
    ...(appMode === 'gif-paint' && { paint: {
      ...state().paint,
      assets: state().paint.assets.map(({ id, name, retired, gifData }) => ({
        id, name, retired, frames: gifData.frames.length, durationMs: gifData.totalDurationMs,
        width: gifData.width, height: gifData.height
      }))
    } }),
    layers: layers.map(({ src, gifData, ...layer }) => {
      if (!src || !gifData) throw new Error('Missing animated source for ' + layer.name);
      return { ...layer, delays: gifData.frames.map(f => f.delayMs) };
    })
  };
}

function frame(time: number) {
  if (!Number.isFinite(time) || time < 0) throw new Error('Expected seconds >= 0');
  const doc = snapshot();
  const { width, height } = getExportSize(doc.canvasAspect, 'compact');
  try {
    renderExportFrame(canvas, time, doc, width, height);
  } finally {
    if (doc.appMode === 'gif-paint') releaseExportPaint(canvas);
  }
  return canvas;
}

const studio = {
  status: getRendererStatus,
  blank(aspect: CanvasAspect) {
    state().setAppMode('symmetry');
    state().setCanvasAspect(aspect);
    return describe();
  },
  async compose(items: { source: Source; patch: Patch }[]) {
    state().setAppMode('symmetry');
    state().setCanvasAspect('1:1');
    state().setCanvasBg('#09061e');
    for (const { source, patch } of items) {
      const bytes = Uint8Array.from(atob(source.data), c => c.charCodeAt(0));
      await state().addLayerFromFile(new File([bytes], source.name, { type: 'image/gif' }));
      state().updateLayer(state().selectedLayerId, patch);
    }
    return describe();
  },
  edit(changes: { id: string; patch: Patch }[]) {
    for (const { id, patch } of changes) {
      if (!state().layers.some(l => l.id === id)) throw new Error('Unknown layer ' + id);
      state().updateLayer(id, patch);
    }
    return describe();
  },
  async save() {
    return (await createProjectBlob()).text();
  },
  async open(json: string) {
    const old = state().layers;
    await openProject(new File([json], 'Oracle.slapchop', { type: 'application/json' }));
    release(old);
    await decodeStills();
    return describe();
  },
  frames(times: number[]) {
    return times.map(t => frame(t).toDataURL());
  },
  sheet() {
    const sheet = document.createElement('canvas');
    sheet.width = 960;
    sheet.height = 1044;
    const ctx = sheet.getContext('2d');
    ctx.fillStyle = '#15122b';
    ctx.fillRect(0, 0, sheet.width, sheet.height);
    ctx.fillStyle = '#ffdf83';
    ctx.font = '14px monospace';
    for (let i = 0; i < 9; i++) {
      const x = i % 3 * 320;
      const y = Math.floor(i / 3) * 348;
      const t = i / 4;
      ctx.drawImage(frame(t), x, y, 320, 320);
      ctx.fillText(t.toFixed(3) + ' s', x + 12, y + 19);
    }
    return sheet.toDataURL();
  },
  async animation({ format, fps, duration, size }: {
    format: 'gif' | 'webm'; fps: number; duration: number; size: 'compact' | 'hd' | 'full';
  }) {
    const doc = snapshot();
    const { width, height } = getExportSize(doc.canvasAspect, size);
    const frames = Math.round(fps * duration);
    if (width * height * frames > (format === 'gif' ? 64e6 : 320e6))
      return { error: 'Pixel budget exceeded. Reduce duration, fps or size.' };
    let index = 0;
    const options = {
      width, height, duration, fps,
      renderFrame(target: HTMLCanvasElement) {
        renderExportFrame(target, index++ * duration / frames, doc, width, height);
      }
    };
    let blob: Blob | null;
    let codec = 'GIF';
    let bitrate: number | undefined;
    let paintTarget: HTMLCanvasElement;
    const render = options.renderFrame;
    options.renderFrame = target => {
      paintTarget = target;
      render(target);
    };
    try {
    if (format === 'gif') {
      blob = await exportGif(options);
    } else {
      const plan = await planVideoExport({ format, width, height, fps });
      if (plan.path !== 'webcodecs') return { error: 'VP9 unavailable. Try compact or GIF.' };
      codec = plan.encoderConfig.codec;
      bitrate = plan.encoderConfig.bitrate;
      blob = await exportVideo(format, { ...options, encoderConfig: plan.encoderConfig });
    }
    } finally {
      if (doc.appMode === 'gif-paint' && paintTarget) releaseExportPaint(paintTarget);
    }
    if (!blob?.size || index !== frames) return { error: 'Incomplete animation' };
    if (blob.size > 32 * 1024 ** 2) return { error: 'Over 32 MiB. Reduce size, duration or fps.' };
    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    return { url, width, height, codec, bitrate, frames, backend: getRendererStatus() };
  },
  async preview() {
    const output = await studio.animation({ size: 'compact', format: 'gif', duration: 2, fps: 20 });
    if (output.error) throw new Error(output.error);
    if (new URLSearchParams(location.search).has('show')) {
      const animation = new Image();
      animation.src = output.url;
      canvas.replaceWith(animation);
    }
    return output.url;
  }
};

declare global {
  interface Window { slapchopStudy: typeof studio }
}
window.slapchopStudy = studio;
