import ControlSection from '../../components/controls/ControlSection';
import Slider from '../../components/controls/Slider';
import Select from '../../components/controls/Select';
import Toggle from '../../components/controls/Toggle';
import MasterFxPanel from '../../components/panels/MasterFxPanel';
import { Dices } from 'lucide-react';
import { useRendererStatus } from '../../hooks/useRendererStatus';
import { useStore } from '../../store';
import Segmented from '../../components/controls/Segmented';

export default function KaleidoInspector() {
  const c = useStore(s => s.kaleido);
  const update = useStore(s => s.updateKaleido);
  const reseed = useStore(s => s.reseedKaleido);
  const assets = useStore(s => s.kaleidoAssets);
  const hybrid = c.stampSymmetry === 'hybrid';
  const rendererStatus = useRendererStatus();

  return (
    <div>
      <div className="border-b border-ui-border bg-ui-surface px-3 py-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-xs font-bold uppercase tracking-[0.16em] text-ui-text">GIF Kaleidoscope</h2>
            <p className="mt-1 text-[10px] leading-relaxed text-ui-text-subtle">
              {assets.length} source{assets.length === 1 ? '' : 's'} · {c.segments * (c.mirror ? 2 : 1)} feedback wedges
              {hybrid && <span className="block">{c.copies} copies per ring · up to {c.copies * c.generations} live</span>}
            </p>
          </div>
          <button
            type="button"
            onClick={reseed}
            className="flex items-center gap-1 rounded border border-ui-border bg-ui-surface-raised px-2 py-1 text-[10px] font-semibold text-ui-text-muted transition-colors hover:border-ui-accent hover:text-ui-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
            title="Generate a new deterministic source sequence"
          >
            <Dices className="size-3" />
            Reseed
          </button>
        </div>
        {rendererStatus === 'canvas2d' && (
          <p role="status" className="mt-2 rounded border border-amber-900/50 bg-amber-950/30 px-2 py-1.5 text-[11px] leading-snug text-amber-400/80">
            Lite trail: cleaner feedback needs GPU rendering.
          </p>
        )}
      </div>

      <ControlSection sectionKey="Kaleido symmetry" title={<span>Symmetry</span>}>
        <div>
          <p className="mb-1 text-[11px] text-ui-text-muted">Stamp symmetry</p>
          <Segmented label="Stamp symmetry" variant="mode" value={c.stampSymmetry}
            options={[{ value: 'slice', label: 'Slice' }, { value: 'hybrid', label: 'Hybrid' }]}
            onChange={stampSymmetry => update({ stampSymmetry })} />
        </div>
        <Slider size="sm" label="Segments" display={Math.round(c.segments)} value={c.segments} min={2} max={32} step={1} onChange={segments => update({ segments })} />
        <div className="flex items-center justify-between text-[11px] text-ui-text-muted">
          Mirror wedges
          <Toggle checked={c.mirror} onChange={mirror => update({ mirror })} title="Mirror each wedge across its bisector" />
        </div>
        <Slider size="sm" label="Spiral · °" value={c.spiral} min={-180} max={180} step={1} onChange={spiral => update({ spiral })} />
        <Slider size="sm" label="Spin · °/s" value={c.spin} min={-180} max={180} step={1} onChange={spin => update({ spin })} />
      </ControlSection>

      <ControlSection sectionKey="Kaleido source" title={<span>Source</span>}>
        {hybrid ? (
          <>
            <div>
              <h3 className="text-xs font-semibold text-ui-text">Infinite Bloom</h3>
              <p className="mt-1 text-[10px] leading-relaxed text-ui-text-subtle">
                Each ring plays one source. Older rings drift outward and fade into folded echoes.
              </p>
            </div>
            <Slider size="sm" label="Copies" value={c.copies} min={2} max={12} step={1} onChange={copies => update({ copies })} />
            <Slider size="sm" label="Inner radius" value={c.innerRadius} min={0.01} max={0.6} step={0.01} onChange={innerRadius => update({ innerRadius })} />
            <Select label="Orientation" value={c.orientation} onChange={orientation => update({ orientation })}
              options={[{ value: 'upright', label: 'Upright' }, { value: 'radial', label: 'Radial · top faces out' }]} />
            <Slider size="sm" label="Active generations" value={c.generations} min={1} max={4} step={1} onChange={generations => update({ generations })} />
            <Slider size="sm" label="Generation interval · s" value={c.generationInterval} min={0.1} max={10} step={0.05} onChange={generationInterval => update({ generationInterval })} />
            <div className="flex items-center justify-between text-[11px] text-ui-text-muted">
              Fit
              <Toggle checked={c.fit} onChange={fit => update({ fit })} title="Shrink stamps to avoid overlap within each ring" />
            </div>
          </>
        ) : (
          <Select label="Stamping" value={c.sourceMode} onChange={sourceMode => update({ sourceMode })}
            options={[{ value: 'center', label: 'Fixed center stamp' }, { value: 'drift', label: 'Drifting sources' }]} />
        )}
        <Slider size="sm" label="Stamp size" value={hybrid ? c.hybridScale : c.sourceScale} min={0.05} max={1.5} step={0.01}
          onChange={sourceScale => update(hybrid ? { hybridScale: sourceScale } : { sourceScale })} />
        {!hybrid && <Slider size="sm" label="Size variation" value={c.scaleVariation} min={0} max={1} step={0.01} onChange={scaleVariation => update({ scaleVariation })} />}
        {!hybrid && c.sourceMode === 'drift' && (
          <>
            <Slider size="sm" label="Spawn interval · s" value={c.stampInterval} min={0.05} max={2} step={0.05} onChange={stampInterval => update({ stampInterval })} />
            <Slider size="sm" label="Source lifetime · s" value={c.sourceLife} min={0.5} max={10} step={0.1} onChange={sourceLife => update({ sourceLife })} />
          </>
        )}
        {(hybrid || c.sourceMode === 'drift') && (
          <>
            <Slider size="sm" label="Drift speed" value={hybrid ? c.hybridDrift : c.drift} min={0} max={400} step={5}
              onChange={drift => update(hybrid ? { hybridDrift: drift } : { drift })} />
            <div className="flex items-center justify-between text-[11px] text-ui-text-muted">
              Seeded shuffle
              <Toggle checked={c.shuffle} onChange={shuffle => update({ shuffle })} title={hybrid ? 'Shuffle each pass through the library' : 'Pick sources at random instead of cycling the library'} />
            </div>
          </>
        )}
        <Slider size="sm" label="GIF speed" value={c.gifSpeed} min={0} max={4} step={0.001} scale="log" onChange={gifSpeed => update({ gifSpeed })} />
      </ControlSection>

      <ControlSection sectionKey="Kaleido feedback" title={<span>Feedback</span>}>
        <Slider size="sm" label="Bloom" value={c.bloom} min={0.5} max={1.8} step={0.005} onChange={bloom => update({ bloom })} />
        <Slider size="sm" label="Swirl · °/s" value={c.swirl} min={-180} max={180} step={1} onChange={swirl => update({ swirl })} />
        <Slider size="sm" label="Drift X" value={c.driftX} min={-400} max={400} step={5} onChange={driftX => update({ driftX })} />
        <Slider size="sm" label="Drift Y" value={c.driftY} min={-400} max={400} step={5} onChange={driftY => update({ driftY })} />
        <Slider size="sm" label="Trail" value={c.trail} min={0} max={1} step={0.005} onChange={trail => update({ trail })} />
        <Slider size="sm" label="Source opacity" value={c.sourceOpacity} min={0} max={1} step={0.01} onChange={sourceOpacity => update({ sourceOpacity })} />
      </ControlSection>

      <ControlSection sectionKey="Kaleido motion" title={<span>Motion</span>}>
        <Slider size="sm" label="Bloom swing" value={c.bloomSwing} min={0} max={1} step={0.01} onChange={bloomSwing => update({ bloomSwing })} />
        {c.bloomSwing > 0 && (
          <Slider size="sm" label="Bloom period · s" value={c.bloomPeriod} min={0.5} max={120} step={0.5} scale="log" onChange={bloomPeriod => update({ bloomPeriod })} />
        )}
        <Slider size="sm" label="Swirl swing · °/s" value={c.swirlSwing} min={0} max={180} step={1} onChange={swirlSwing => update({ swirlSwing })} />
        {c.swirlSwing > 0 && (
          <Slider size="sm" label="Swirl period · s" value={c.swirlPeriod} min={0.5} max={120} step={0.5} scale="log" onChange={swirlPeriod => update({ swirlPeriod })} />
        )}
        <Slider size="sm" label="Center orbit" value={c.orbitRadius} min={0} max={400} step={5} onChange={orbitRadius => update({ orbitRadius })} />
        {c.orbitRadius > 0 && (
          <Slider size="sm" label="Orbit period · s" value={c.orbitPeriod} min={0.5} max={120} step={0.5} scale="log" onChange={orbitPeriod => update({ orbitPeriod })} />
        )}
        {(c.bloomSwing > 0 || c.swirlSwing > 0 || c.orbitRadius > 0) && (
          <Slider size="sm" label="Wander" value={c.motionWander} min={0} max={1} step={0.01} onChange={motionWander => update({ motionWander })} />
        )}
      </ControlSection>

      <ControlSection sectionKey="Kaleido look" title={<span>Look</span>}>
        <label className="flex items-center justify-between text-[11px] text-ui-text-muted">
          Background
          <input type="color" value={c.backgroundColor} onChange={e => update({ backgroundColor: e.target.value })} className="h-7 w-12 rounded border border-ui-border bg-ui-canvas" />
        </label>
        <label className="flex items-center justify-between text-[11px] text-ui-text-muted">
          Trail tint
          <input type="color" value={c.tintColor} onChange={e => update({ tintColor: e.target.value })} className="h-7 w-12 rounded border border-ui-border bg-ui-canvas" />
        </label>
        <Slider size="sm" label="Tint strength" value={c.tintStrength} min={0} max={1} step={0.01} onChange={tintStrength => update({ tintStrength })} />
        <Slider size="sm" label="Trail desaturation" value={c.trailDesaturate} min={0} max={1} step={0.01} onChange={trailDesaturate => update({ trailDesaturate })} />
        <Slider size="sm" label="Seed" value={c.seed} min={0} max={100000} step={1} onChange={seed => update({ seed })} />
      </ControlSection>

      <MasterFxPanel />
    </div>
  );
}
