import ControlSection from '../../components/controls/ControlSection';
import Slider from '../../components/controls/Slider';
import Select from '../../components/controls/Select';
import Toggle from '../../components/controls/Toggle';
import MasterFxPanel from '../../components/panels/MasterFxPanel';
import { useRendererStatus } from '../../hooks/useRendererStatus';
import { useStore } from '../../store';
import { glitchLook, isGpuGlitchEnabled } from './look';
import type { GlitchRecoveryPattern } from './model';

export default function GlitchInspector() {
  const c = useStore(s => s.glitch);
  const update = useStore(s => s.updateGlitch);
  const rendererStatus = useRendererStatus();
  const look = glitchLook(rendererStatus, isGpuGlitchEnabled());

  return (
    <div>
      <div className="border-b border-ui-border bg-ui-surface p-3">
        <h2 className="text-xs font-bold uppercase tracking-[0.16em] text-ui-text">GIF Glitch</h2>
        <p className="mt-1 text-[10px] leading-relaxed text-ui-text-subtle">
          Layer GIFs that datamosh in — distorting the frozen scene with incoming motion before correcting themselves.
        </p>
        {/* Only Canvas 2D can't draw the full look. A GPU session that asked
            for the lite look with ?glitch=lite isn't degraded, so no warning. */}
        {rendererStatus === 'canvas2d' && (
          <p role="status" className="mt-2 rounded border border-amber-900/50 bg-amber-950/30 px-2 py-1.5 text-[11px] leading-snug text-amber-400/80">
            Lite glitch: full quality needs GPU rendering.
          </p>
        )}
      </div>

      <ControlSection sectionKey="Glitch collage" title={<span>Collage &amp; timing</span>}>
        <Slider size="sm" label="Spawn interval · s" value={c.spawnInterval} min={0.2} max={6} step={0.05} onChange={spawnInterval => update({ spawnInterval })} />
        <Slider size="sm" label="Glitch-in duration · s" value={c.glitchDuration} min={0.2} max={5} step={0.05} onChange={glitchDuration => update({ glitchDuration })} />
        <Slider size="sm" label="Tile size" value={c.tileScale} min={0.25} max={1.5} step={0.01} onChange={tileScale => update({ tileScale })} />
        <Slider size="sm" label="Size variation" value={c.scaleVariation} min={0} max={1} step={0.01} onChange={scaleVariation => update({ scaleVariation })} />
        <Slider size="sm" label="Max tilt · °" value={c.rotation} min={0} max={45} step={1} onChange={rotation => update({ rotation })} />
      </ControlSection>

      <ControlSection sectionKey="Datamosh" title={<span>Datamosh</span>}>
        <Slider size="sm" label="Motion displacement" value={c.motionDisplacement} min={0} max={3} step={0.01} onChange={motionDisplacement => update({ motionDisplacement })} />
        <Slider size="sm" label="Block size · px" value={c.blockSize} min={8} max={64} step={4} onChange={blockSize => update({ blockSize })} />
        <Slider size="sm" label="Block corruption" value={c.corruption} min={0} max={1} step={0.01} onChange={corruption => update({ corruption })} />
        <Slider size="sm" label="Feedback decay" value={c.feedbackDecay} min={0} max={0.95} step={0.01} onChange={feedbackDecay => update({ feedbackDecay })} />
        {/* Residual exists only in the GPU renderer's datamosh step. */}
        {look === 'full' && (
          <Slider size="sm" label="Residual" value={c.residualGain} min={0} max={1} step={0.01} onChange={residualGain => update({ residualGain })} />
        )}
        <Select
          label="Recovery pattern"
          value={c.recoveryPattern}
          onChange={recoveryPattern => update({ recoveryPattern: recoveryPattern as GlitchRecoveryPattern })}
          options={[
            { value: 'clustered', label: 'Clustered patches' },
            { value: 'scattered', label: 'Scattered blocks' },
            { value: 'motion', label: 'Motion weighted' },
            { value: 'sweep', label: 'Directional sweep' }
          ]}
        />
      </ControlSection>

      <ControlSection sectionKey="Glitch playback" title={<span>Playback &amp; library</span>}>
        <Slider size="sm" label="GIF speed" value={c.gifSpeed} min={0} max={4} step={0.001} scale="log" onChange={gifSpeed => update({ gifSpeed })} />
        <div className="flex items-center justify-between text-[11px] text-ui-text-muted">
          Seeded shuffle
          <Toggle checked={c.shuffle} onChange={shuffle => update({ shuffle })} title="Shuffle GIF selection" />
        </div>
        <Slider size="sm" label="Seed" value={c.seed} min={0} max={100000} step={1} onChange={seed => update({ seed })} />
        <label className="flex items-center justify-between text-[11px] text-ui-text-muted">
          Background
          <input type="color" value={c.backgroundColor} onChange={e => update({ backgroundColor: e.target.value })} className="h-7 w-12 rounded border border-ui-border bg-ui-canvas" />
        </label>
      </ControlSection>

      <MasterFxPanel />
    </div>
  );
}
