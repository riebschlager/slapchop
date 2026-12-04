import type { ReactNode } from 'react';
import { Camera, Circle, CloudFog, Dices, Image as ImageIcon, RotateCcw, Route, Waves } from 'lucide-react';
import ControlSection from '../../components/controls/ControlSection';
import MotionControl from '../../components/controls/MotionControl';
import Slider from '../../components/controls/Slider';
import Toggle from '../../components/controls/Toggle';
import XYPad from '../../components/controls/XYPad';
import MasterFxPanel from '../../components/panels/MasterFxPanel';
import { formatRate } from '../../lib/sliderScale';
import { pauseHistory, resumeHistory, useStore } from '../../store';
import type { RingsPositionNoise, RingsSizeMotion } from './model';

function SectionTitle({ icon: Icon, children }: { icon: typeof Circle; children: string }) {
  return (
    <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-ui-text-muted">
      <Icon className="size-3" />
      {children}
    </span>
  );
}

function ModulatorCard({
  title,
  enabled,
  onToggle,
  toggleTitle,
  children
}: {
  title: string;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  toggleTitle: string;
  children: ReactNode;
}) {
  return (
    <div className="rounded border border-ui-border bg-ui-surface/40">
      <div className="flex items-center justify-between px-2.5 py-2">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-ui-text-muted">{title}</span>
        <Toggle checked={enabled} onChange={onToggle} title={toggleTitle} />
      </div>
      {enabled && (
        <div className="grid grid-cols-2 gap-2 border-t border-ui-border/60 px-2.5 pb-2.5 pt-2">
          {children}
        </div>
      )}
    </div>
  );
}

export default function RingsInspector() {
  const config = useStore(s => s.rings);
  const assets = useStore(s => s.ringsAssets);
  const update = useStore(s => s.updateRings);
  const reseed = useStore(s => s.reseedRings);

  const sizeMotion = config.sizeMotion;
  const updateSizeMotion = (updates: Partial<RingsSizeMotion>) =>
    update({ sizeMotion: { ...sizeMotion, ...updates } });

  const positionNoise = config.positionNoise;
  const updatePositionNoise = (updates: Partial<RingsPositionNoise>) =>
    update({ positionNoise: { ...positionNoise, ...updates } });

  const hasCameraRotation = config.cameraPitch !== 0 || config.cameraYaw !== 0 || config.cameraRoll !== 0 || config.cameraRollSpeed !== 0;
  const hasModulation = sizeMotion.sweep || sizeMotion.noise || positionNoise.enabled;

  return (
    <div className="flex flex-col">
      <div className="border-b border-ui-border bg-ui-surface px-3 py-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-1.5 text-ui-text">
              <Circle className="size-3.5" />
              <h2 className="text-xs font-bold uppercase tracking-[0.16em]">Ring Flight</h2>
            </div>
            <p className="mt-1 text-[10px] text-ui-text-subtle">
              {assets.length} GIF source{assets.length === 1 ? '' : 's'} · {config.gifsPerRing}×{config.ringCount} corridor
            </p>
          </div>
          {config.shuffle && (
            <button
              type="button"
              onClick={reseed}
              className="flex items-center gap-1 rounded border border-ui-border bg-ui-surface-raised px-2 py-1 text-[10px] font-semibold text-ui-text-muted transition-colors hover:border-ui-accent hover:text-ui-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
              title="Generate a new deterministic ring sequence"
            >
              <Dices className="size-3" />
              Reseed
            </button>
          )}
        </div>
      </div>

      <ControlSection sectionKey="Corridor Geometry" title={<SectionTitle icon={Circle}>Corridor Geometry</SectionTitle>}>
        <div className="grid grid-cols-2 gap-3">
          <Slider
            size="sm"
            label="GIFs per Ring"
            display={Math.round(config.gifsPerRing)}
            value={config.gifsPerRing}
            min={1}
            max={48}
            step={1}
            onChange={gifsPerRing => update({ gifsPerRing })}
          />
          <Slider
            size="sm"
            label="Visible Rings"
            display={Math.round(config.ringCount)}
            value={config.ringCount}
            min={4}
            max={48}
            step={1}
            onChange={ringCount => update({ ringCount })}
          />
          <Slider
            size="sm"
            label="Ring Radius"
            display={`${Math.round(config.radius)} u`}
            value={config.radius}
            min={100}
            max={2400}
            step={10}
            onChange={radius => update({ radius })}
          />
          <Slider
            size="sm"
            label="Ring Spacing"
            display={`${Math.round(config.spacing)} u`}
            value={config.spacing}
            min={100}
            max={2400}
            step={10}
            onChange={spacing => update({ spacing })}
          />
          <Slider
            size="sm"
            label="Ring Aspect"
            display={config.ringAspect.toFixed(2)}
            value={config.ringAspect}
            min={0.25}
            max={4}
            step={0.05}
            onChange={ringAspect => update({ ringAspect })}
          />
          <Slider
            size="sm"
            label="Depth Taper"
            display={config.taper.toFixed(2)}
            value={config.taper}
            min={-0.5}
            max={1.5}
            step={0.05}
            onChange={taper => update({ taper })}
          />
        </div>
        <XYPad
          label="Tunnel Curve"
          x={config.curveX}
          y={config.curveY}
          minX={-120}
          maxX={120}
          minY={-120}
          maxY={120}
          step={1}
          onDragStart={pauseHistory}
          onDragEnd={resumeHistory}
          onChange={(curveX, curveY) => update({ curveX, curveY })}
        />
        <div>
          <MotionControl label="Curve X" config={config.motionCurveX} onChange={motionCurveX => update({ motionCurveX })} maxAmplitude={120} stepAmplitude={1} />
          <MotionControl label="Curve Y" config={config.motionCurveY} onChange={motionCurveY => update({ motionCurveY })} maxAmplitude={120} stepAmplitude={1} />
        </div>
        <div className="flex items-center justify-between text-[11px] text-ui-text-muted">
          Invert Z stacking
          <Toggle
            checked={config.invertZ}
            onChange={invertZ => update({ invertZ })}
            title="Draw smaller distant rings on top of larger closer rings"
          />
        </div>
      </ControlSection>

      <ControlSection sectionKey="Flight & Twist" title={<SectionTitle icon={Route}>Flight &amp; Twist</SectionTitle>}>
        <Slider
          size="sm"
          label="Travel Speed"
          display={`${Math.round(config.speed)} u/s`}
          value={config.speed}
          min={-2400}
          max={2400}
          step={10}
          onChange={speed => update({ speed })}
        />
        <div className="grid grid-cols-2 gap-3">
          <Slider
            size="sm"
            label="Twist per Ring"
            display={`${Math.round(config.twist)}°`}
            value={config.twist}
            min={-180}
            max={180}
            step={1}
            onChange={twist => update({ twist })}
          />
          <Slider
            size="sm"
            label="Ring Rotation"
            display={`${config.rotationSpeed.toFixed(1)}°/s`}
            value={config.rotationSpeed}
            min={-90}
            max={90}
            step={0.5}
            onChange={rotationSpeed => update({ rotationSpeed })}
          />
        </div>
      </ControlSection>

      <ControlSection sectionKey="Camera" title={<SectionTitle icon={Camera}>Camera</SectionTitle>}>
        <Slider
          size="sm"
          label="Field of View"
          display={`${Math.round(config.fov)}°`}
          value={config.fov}
          min={30}
          max={120}
          step={1}
          onChange={fov => update({ fov })}
        />
        <div className="grid grid-cols-2 gap-2">
          <XYPad
            label="Camera Offset"
            x={config.cameraX}
            y={config.cameraY}
            minX={-1600}
            maxX={1600}
            minY={-1600}
            maxY={1600}
            step={10}
            onDragStart={pauseHistory}
            onDragEnd={resumeHistory}
            onChange={(cameraX, cameraY) => update({ cameraX, cameraY })}
          />
          <XYPad
            label="Vanishing Point"
            x={config.vanishingX}
            y={config.vanishingY}
            minX={-1600}
            maxX={1600}
            minY={-1600}
            maxY={1600}
            step={10}
            onDragStart={pauseHistory}
            onDragEnd={resumeHistory}
            onChange={(vanishingX, vanishingY) => update({ vanishingX, vanishingY })}
          />
        </div>
        <div className="flex flex-col gap-1.5 rounded border border-ui-border bg-ui-surface/40 p-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-medium text-ui-text-muted">Camera Rotation</span>
            <button
              type="button"
              disabled={!hasCameraRotation}
              onClick={() => update({ cameraPitch: 0, cameraYaw: 0, cameraRoll: 0, cameraRollSpeed: 0 })}
              title="Reset camera rotation to 0°"
              aria-label="Reset camera rotation"
              className="rounded p-0.5 text-ui-text-subtle transition-colors hover:bg-ui-surface-raised hover:text-ui-text disabled:pointer-events-none disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
            >
              <RotateCcw className="size-2.5" />
            </button>
          </div>
          <Slider size="xs" label="Pitch (X)" display={`${Math.round(config.cameraPitch)}°`} value={config.cameraPitch} min={-90} max={90} step={1} onChange={cameraPitch => update({ cameraPitch })} />
          <Slider size="xs" label="Yaw (Y)" display={`${Math.round(config.cameraYaw)}°`} value={config.cameraYaw} min={-180} max={180} step={1} onChange={cameraYaw => update({ cameraYaw })} />
          <Slider size="xs" label="Roll (Z)" display={`${Math.round(config.cameraRoll)}°`} value={config.cameraRoll} min={-180} max={180} step={1} onChange={cameraRoll => update({ cameraRoll })} />
          <Slider size="xs" label="Roll Speed" display={`${config.cameraRollSpeed.toFixed(1)}°/s`} value={config.cameraRollSpeed} min={-90} max={90} step={0.5} onChange={cameraRollSpeed => update({ cameraRollSpeed })} />
        </div>
        <div>
          <MotionControl label="Camera X" config={config.motionCameraX} onChange={motionCameraX => update({ motionCameraX })} maxAmplitude={1600} stepAmplitude={10} />
          <MotionControl label="Camera Y" config={config.motionCameraY} onChange={motionCameraY => update({ motionCameraY })} maxAmplitude={1600} stepAmplitude={10} />
          <MotionControl label="Vanishing X" config={config.motionVanishingX} onChange={motionVanishingX => update({ motionVanishingX })} maxAmplitude={1600} stepAmplitude={10} />
          <MotionControl label="Vanishing Y" config={config.motionVanishingY} onChange={motionVanishingY => update({ motionVanishingY })} maxAmplitude={1600} stepAmplitude={10} />
          <MotionControl label="Pitch" config={config.motionCameraPitch} onChange={motionCameraPitch => update({ motionCameraPitch })} maxAmplitude={45} stepAmplitude={1} />
          <MotionControl label="Yaw" config={config.motionCameraYaw} onChange={motionCameraYaw => update({ motionCameraYaw })} maxAmplitude={90} stepAmplitude={1} />
          <MotionControl label="Roll" config={config.motionCameraRoll} onChange={motionCameraRoll => update({ motionCameraRoll })} maxAmplitude={180} stepAmplitude={1} />
        </div>
        <p className="text-[10px] text-ui-text-subtle">Drag canvas to pan · Shift-drag or drag reticle to aim vanishing point.</p>
      </ControlSection>

      <ControlSection sectionKey="GIF Cards & Playback" title={<SectionTitle icon={ImageIcon}>GIF Cards &amp; Playback</SectionTitle>}>
        {sizeMotion.sweep ? (
          <div className="flex items-center justify-between rounded border border-ui-border/60 bg-ui-surface/40 px-2 py-1.5 text-[10px]">
            <span className="text-ui-text-muted">GIF Size</span>
            <span className="font-medium text-ui-accent">Driven by Size Sweep</span>
          </div>
        ) : (
          <Slider
            size="sm"
            label="GIF Size"
            display={`${Math.round(config.gifSize)} u`}
            value={config.gifSize}
            min={20}
            max={1600}
            step={10}
            onChange={gifSize => update({ gifSize })}
          />
        )}
        <Slider
          size="sm"
          label="GIF Rotation"
          display={`${Math.round(config.gifRotation)}°`}
          value={config.gifRotation}
          min={-180}
          max={180}
          step={1}
          onChange={gifRotation => update({ gifRotation })}
        />
        <div className="flex items-center justify-between text-[11px] text-ui-text-muted">
          Radial GIF orientation
          <Toggle checked={config.radialOrientation} onChange={radialOrientation => update({ radialOrientation })} title="Orient GIFs around the ring" />
        </div>
        <div className="grid grid-cols-2 gap-3 border-t border-ui-border/60 pt-2">
          <Slider
            size="sm"
            label="Playback Speed"
            display={`${formatRate(config.gifSpeed)}×`}
            value={config.gifSpeed}
            min={0}
            max={4}
            step={0.001}
            scale="log"
            onChange={gifSpeed => update({ gifSpeed })}
          />
          <Slider
            size="sm"
            label="Phase per Ring"
            display={config.ringPhase.toFixed(2)}
            value={config.ringPhase}
            min={0}
            max={1}
            step={0.01}
            onChange={ringPhase => update({ ringPhase })}
          />
        </div>
        <div className="flex items-center justify-between text-[11px] text-ui-text-muted">
          Seeded shuffle
          <Toggle checked={config.shuffle} onChange={shuffle => update({ shuffle })} title="Shuffle the ring sequence" />
        </div>
        <p className="text-[10px] text-ui-text-subtle">
          {config.shuffle ? 'Rings pick GIFs in a seeded random order.' : 'Rings cycle through your library in order.'} Copies within a ring play in sync.
        </p>
      </ControlSection>

      <ControlSection
        sectionKey="Card Modulation"
        title={<SectionTitle icon={Waves}>Card Modulation</SectionTitle>}
        defaultOpen={hasModulation}
      >
        <ModulatorCard
          title="Size Sweep"
          enabled={sizeMotion.sweep}
          onToggle={sweep => updateSizeMotion({ sweep })}
          toggleTitle="Toggle sine GIF size sweep"
        >
          <Slider size="xs" label="From" display={Math.round(sizeMotion.min)} value={sizeMotion.min} min={20} max={1600} step={10} onChange={min => updateSizeMotion({ min })} />
          <Slider size="xs" label="To" display={Math.round(sizeMotion.max)} value={sizeMotion.max} min={20} max={1600} step={10} onChange={max => updateSizeMotion({ max })} />
          <Slider size="xs" label="Speed" display={formatRate(sizeMotion.speed)} value={sizeMotion.speed} min={0} max={10} step={0.001} scale="log" minPositive={0.001} onChange={speed => updateSizeMotion({ speed })} />
          <Slider size="xs" label="Ring Spread" display={sizeMotion.ringSpread.toFixed(2)} value={sizeMotion.ringSpread} min={-0.5} max={0.5} step={0.01} onChange={ringSpread => updateSizeMotion({ ringSpread })} />
        </ModulatorCard>
        <ModulatorCard
          title="Size Noise"
          enabled={sizeMotion.noise}
          onToggle={noise => updateSizeMotion({ noise })}
          toggleTitle="Toggle per-GIF size noise"
        >
          <Slider size="xs" label="Amplitude" display={`±${Math.round(sizeMotion.noiseAmplitude)}`} value={sizeMotion.noiseAmplitude} min={0} max={800} step={5} onChange={noiseAmplitude => updateSizeMotion({ noiseAmplitude })} />
          <Slider size="xs" label="Period" display={`${sizeMotion.noisePeriod.toFixed(2)}s`} value={sizeMotion.noisePeriod} min={0.05} max={10} step={0.05} onChange={noisePeriod => updateSizeMotion({ noisePeriod })} />
        </ModulatorCard>
        <ModulatorCard
          title="Position Noise"
          enabled={positionNoise.enabled}
          onToggle={enabled => updatePositionNoise({ enabled })}
          toggleTitle="Toggle per-GIF X/Y position noise"
        >
          <Slider size="xs" label="Amplitude" display={`±${Math.round(positionNoise.amplitude)}`} value={positionNoise.amplitude} min={0} max={1600} step={5} onChange={amplitude => updatePositionNoise({ amplitude })} />
          <Slider size="xs" label="Period" display={Math.round(positionNoise.period)} value={positionNoise.period} min={50} max={5000} step={10} onChange={period => updatePositionNoise({ period })} />
          <Slider size="xs" label="Speed" display={formatRate(positionNoise.speed)} value={positionNoise.speed} min={0} max={10} step={0.001} scale="log" minPositive={0.001} onChange={speed => updatePositionNoise({ speed })} />
        </ModulatorCard>
        <p className="text-[10px] text-ui-text-subtle">Position period is wavelength in world units: long periods sway neighbors together, short ones scatter them.</p>
      </ControlSection>

      <ControlSection sectionKey="Void & Depth" title={<SectionTitle icon={CloudFog}>Void &amp; Depth</SectionTitle>} defaultOpen={false}>
        <Slider size="sm" label="Depth Fog" value={config.fog} display={config.fog === 0 ? 'Off' : config.fog.toFixed(5)} min={0} max={0.001} step={0.00001} onChange={fog => update({ fog })} />
        <label className="flex items-center justify-between text-[11px] text-ui-text-muted">Void Color
          <input type="color" value={config.backgroundColor} onChange={e => update({ backgroundColor: e.target.value })} className="h-7 w-12 cursor-pointer rounded border border-ui-border bg-ui-canvas p-0.5" />
        </label>
      </ControlSection>

      <MasterFxPanel />
    </div>
  );
}
