import { getDocumentSnapshot, useStore } from '../../src/store';
import { createProjectBlob, openProject } from '../../src/lib/project';
import { exportGif } from '../../src/lib/gifExport';
import { getExportSize, type CanvasAspect } from '../../src/lib/canvasSize';
import { getRendererStatus, renderExportFrame, startRenderLoop } from '../../src/renderer/loop';
import { suspendLivePreviewRendering } from '../../src/renderer/livePreviewSuspension';
import type { Layer } from '../../src/types';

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
  return { appMode: state().appMode, ...getDocumentSnapshot() };
}

function describe() {
  const { appMode, canvasAspect, canvasBg, layers } = snapshot();
  return {
    appMode, canvasAspect, canvasBg,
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
  renderExportFrame(canvas, time, doc, width, height);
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
  async preview() {
    const doc = snapshot();
    const { width, height } = getExportSize(doc.canvasAspect, 'compact');
    const gif = await exportGif({
      width, height, duration: 2, fps: 20,
      renderFrame: (target, t) => renderExportFrame(target, t, doc, width, height)
    });
    if (!gif) throw new Error('Preview cancelled');
    if (new URLSearchParams(location.search).has('show')) {
      const animation = new Image();
      animation.src = URL.createObjectURL(gif);
      canvas.replaceWith(animation);
      window.addEventListener('pagehide', () => URL.revokeObjectURL(animation.src), { once: true });
    }
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(gif);
    });
  }
};

declare global {
  interface Window { slapchopStudy: typeof studio }
}
window.slapchopStudy = studio;
