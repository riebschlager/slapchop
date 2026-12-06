import PaintLibrary from '../../modes/paint/PaintLibrary';
import ControlSection, { ControlSections, SectionActions } from '../controls/ControlSection';
import GridLibrary from '../../modes/grid/GridLibrary';
import GlitchLibrary from '../../modes/glitch/GlitchLibrary';
import KaleidoLibrary from '../../modes/kaleido/KaleidoLibrary';
import React, { useRef } from 'react';
import { Image as ImageIcon, Shapes, PenTool, Brush, Sparkles, Undo2, Redo2, Save, FolderOpen, Layers, PanelLeftOpen, Box, Rocket, FolderInput, Trash2, Circle, Grid2X2, Mountain, Sun, Library, Zap, Flower } from 'lucide-react';
import { redo, undo, useStore } from '../../store';
import { cn } from '../../lib/utils';
import { openProject, saveProject } from '../../lib/project';
import { isNative, openProjectViaDialog, pickGifFiles, pickGifFolder, pickImageFolder } from '../../lib/native';
import LibraryFolderButton from '../controls/LibraryFolderButton';
import { keptAfterAppend, keptAfterReplace } from '../../lib/libraryDestinations';
import { DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors, DragEndEvent } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable';
import ModePicker, { ModeOption } from '../controls/ModePicker';
import ResizeHandle from '../controls/ResizeHandle';
import { usePanelState } from '../../hooks/usePanelState';
import LayerRow from './LayerRow';
import PolygonRow from './PolygonRow';
import Mesh3dRow from './Mesh3dRow';
import TunnelAssetRow from './TunnelAssetRow';
import Slider from '../controls/Slider';
import Toggle from '../controls/Toggle';
import GifVoronoiAssetRow from './GifVoronoiAssetRow';
import BrushSettingsFields from './inspector/polygon/BrushSettingsFields';
import { AppMode, Mesh3dPrimitive } from '../../types';
import { MESH3D_PRIMITIVE_EMOJI } from '../../lib/mesh3dUtils';
import { showLibrary } from '../../lib/appEvents';

const STACK_PANEL_DEFAULTS = { storageKey: 'slapchop:panel:stack', defaultWidth: 264, minWidth: 200, maxWidth: 420, side: 'left' as const };

const MODE_OPTIONS: ModeOption<AppMode>[] = [
  { value: 'gif-paint', label: 'GIF Paint', description: 'Frozen GIF brush stamps & looping painted paths', icon: Brush },
  { value: 'symmetry', label: 'Symmetry', description: 'Layered mirrors & radial repeats', icon: Sparkles },
  { value: 'polygon', label: 'Tiled GIF', description: 'Texture-filled polygon mosaics', icon: Shapes },
  { value: '3d', label: '3D Space', description: 'Textured meshes & camera depth', icon: Box },
  { value: 'flythrough', label: 'GIF Flythrough', description: 'Folder-fed planes rushing through space', icon: Rocket },
  { value: 'rings', label: 'GIF Rings', description: 'Fly through endless rings of repeated GIFs', icon: Circle },
  { value: 'tunnel', label: 'GIF Tunnel', description: 'Procedural wallpapered infinite tunnel', icon: Circle },
  { value: 'gif-grid', label: 'GIF Grid', description: 'Elastic rows and columns of animated GIFs', icon: Grid2X2 },
  { value: 'gif-glitch', label: 'GIF Glitch', description: 'Layered GIFs that datamosh into the frame', icon: Zap },
  { value: 'gif-kaleido', label: 'GIF Kaleidoscope', description: 'GIFs blooming into a feedback mandala', icon: Flower },
  { value: 'gif-voronoi', label: 'GIF Voronoi', description: 'Folder-fed animated cell mosaic', icon: Grid2X2 },
  { value: 'landscape', label: 'GIF Landscape', description: 'Noise terrain beneath a concentric GIF sky', icon: Mountain }
];

// [primitive, label] for the "Add Mesh" grid below. Kept as a plain preset
// list (like the polygon shape presets above it) rather than a full geometry
// picker UI, which belongs to the 3D inspector's Geometry tab. Emoji come
// from the shared MESH3D_PRIMITIVE_EMOJI map so this grid and Mesh3dRow's
// thumbnail stay visually consistent.
const MESH3D_PRESETS: [Mesh3dPrimitive, string][] = [
  ['plane', 'Plane'],
  ['box', 'Box'],
  ['cylinder', 'Cylinder'],
  ['torus', 'Torus'],
  ['sphere', 'Sphere'],
  ['ribbon', 'Ribbon'],
  ['extruded-polygon', 'Extruded']
];

// The five source-picker cards below share one recipe, matching the single
// inspector-header treatment Phase 3 settled on: mode identity comes from the
// icon, the card's own copy, and its section vocabulary — not a per-mode hue.
// The rail greens on hover because the card is an action; at rest it is
// neutral structure.
const SOURCE_CARD = 'group relative w-full overflow-hidden rounded-lg border border-ui-border bg-ui-surface px-3 py-3 text-left transition-colors hover:border-ui-border-strong hover:bg-ui-surface-raised focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent focus-visible:ring-offset-1 focus-visible:ring-offset-ui-panel';
const SOURCE_CARD_RAIL = 'absolute inset-y-0 left-0 w-0.5 bg-ui-border-strong transition-colors group-hover:bg-ui-accent';
const SOURCE_CARD_ICON = 'rounded bg-ui-surface-raised p-1.5 text-ui-text-muted transition-colors group-hover:text-ui-accent';
const SOURCE_CARD_TITLE = 'text-xs font-bold text-ui-text';
const SOURCE_CARD_HINT = 'mt-0.5 text-[10px] text-ui-text-subtle';
const SOURCE_CARD_ALT = 'mt-2 w-full rounded py-1 text-[10px] text-ui-text-subtle transition-colors hover:text-ui-text focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent';

// Tunnel and Rings share one source card; read whichever the active mode owns.
function tunnelOrRingsAssetCount(): number {
  const state = useStore.getState();
  return (state.appMode === 'rings' ? state.ringsAssets : state.tunnelAssets).length;
}

export default function StackPanel() {
  const appMode = useStore(s => s.appMode);
  return <ControlSections scope={appMode}><StackPanelContent /></ControlSections>;
}

function StackPanelContent() {
  const appMode = useStore(s => s.appMode);
  const onModeChange = useStore(s => s.setAppMode);
  const layers = useStore(s => s.layers);
  const selectedLayerId = useStore(s => s.selectedLayerId);
  const onSelectLayer = useStore(s => s.selectLayer);
  const onUpdateLayer = useStore(s => s.updateLayer);
  const onDeleteLayer = useStore(s => s.deleteLayer);
  const onDuplicateLayer = useStore(s => s.duplicateLayer);
  const onReorderLayers = useStore(s => s.reorderLayers);
  const onAddLayer = useStore(s => s.addLayerFromFile);
  const polygonLayers = useStore(s => s.polygonLayers);
  const selectedPolygonId = useStore(s => s.selectedPolygonId);
  const onSelectPolygon = useStore(s => s.selectPolygon);
  const onUpdatePolygon = useStore(s => s.updatePolygon);
  const onDeletePolygon = useStore(s => s.deletePolygon);
  const onDuplicatePolygon = useStore(s => s.duplicatePolygon);
  const onReorderPolygons = useStore(s => s.reorderPolygons);
  const onAddPresetPolygon = useStore(s => s.addPresetPolygon);
  const isDrawingPolygon = useStore(s => s.isDrawingPolygon);
  const onToggleDrawPolygon = useStore(s => s.toggleDrawPolygon);
  const isBrushingPolygon = useStore(s => s.isBrushingPolygon);
  const onToggleBrushPolygon = useStore(s => s.toggleBrushPolygon);
  const brushTool = useStore(s => s.brushTool);
  const onUpdateBrushTool = useStore(s => s.updateBrushTool);
  const onUploadPolygonTexture = useStore(s => s.uploadPolygonTexture);
  const polygonUnderpainting = useStore(s => s.polygonUnderpainting);
  const onLoadPolygonUnderpainting = useStore(s => s.loadPolygonUnderpainting);
  const onSetPolygonUnderpainting = useStore(s => s.setPolygonUnderpainting);
  const onUpdatePolygonUnderpainting = useStore(s => s.updatePolygonUnderpainting);
  const polygonTextureFolder = useStore(s => s.polygonTextureFolder);
  const onLoadPolygonTextureFolder = useStore(s => s.loadPolygonTextureFolder);
  const onSetPolygonTextureFolder = useStore(s => s.setPolygonTextureFolder);
  const mesh3dLayers = useStore(s => s.mesh3dLayers);
  const selectedMesh3dId = useStore(s => s.selectedMesh3dId);
  const onSelectMesh3d = useStore(s => s.selectMesh3d);
  const onAddMesh3dPreset = useStore(s => s.addMesh3dPreset);
  const onUpdateMesh3d = useStore(s => s.updateMesh3d);
  const onDeleteMesh3d = useStore(s => s.deleteMesh3d);
  const onDuplicateMesh3d = useStore(s => s.duplicateMesh3d);
  const onReorderMesh3d = useStore(s => s.reorderMesh3d);
  const onUploadMesh3dTexture = useStore(s => s.uploadMesh3dTexture);
  const flythroughAssets = useStore(s => s.flythroughAssets);
  const onReplaceFlythroughAssets = useStore(s => s.replaceFlythroughAssets);
  const onRemoveFlythroughAsset = useStore(s => s.removeFlythroughAsset);
  const onClearFlythroughAssets = useStore(s => s.clearFlythroughAssets);
  const tunnelAssets = useStore(s => s.appMode === 'rings' ? s.ringsAssets : s.tunnelAssets);
  const onReplaceTunnelAssets = useStore(s => s.appMode === 'rings' ? s.replaceRingsAssets : s.replaceTunnelAssets);
  const onAddTunnelAssets = useStore(s => s.appMode === 'rings' ? s.addRingsAssets : s.addTunnelAssets);
  const onRemoveTunnelAsset = useStore(s => s.appMode === 'rings' ? s.removeRingsAsset : s.removeTunnelAsset);
  const onClearTunnelAssets = useStore(s => s.appMode === 'rings' ? s.clearRingsAssets : s.clearTunnelAssets);
  const onReorderTunnelAssets = useStore(s => s.appMode === 'rings' ? s.reorderRingsAssets : s.reorderTunnelAssets);
  const gifVoronoiAssets = useStore(s => s.gifVoronoiAssets);
  const onReplaceGifVoronoiAssets = useStore(s => s.replaceGifVoronoiAssets);
  const onAddGifVoronoiAssets = useStore(s => s.addGifVoronoiAssets);
  const onRemoveGifVoronoiAsset = useStore(s => s.removeGifVoronoiAsset);
  const onClearGifVoronoiAssets = useStore(s => s.clearGifVoronoiAssets);
  const onReorderGifVoronoiAssets = useStore(s => s.reorderGifVoronoiAssets);
  const landscapeTerrainAssets = useStore(s => s.landscapeTerrainAssets);
  const landscapeSkySources = useStore(s => s.landscapeSkySources);
  const selectedLandscapeSkySourceId = useStore(s => s.selectedLandscapeSkySourceId);
  const onReplaceLandscapeTerrainAssets = useStore(s => s.replaceLandscapeTerrainAssets);
  const onClearLandscapeTerrainAssets = useStore(s => s.clearLandscapeTerrainAssets);
  const onAddLandscapeSkySource = useStore(s => s.addLandscapeSkySource);
  const onReplaceLandscapeSkySource = useStore(s => s.replaceLandscapeSkySource);
  const onRemoveLandscapeSkySource = useStore(s => s.removeLandscapeSkySource);
  const onSelectLandscapeSkySource = useStore(s => s.selectLandscapeSkySource);

  const projectFileInputRef = useRef<HTMLInputElement>(null);
  const flythroughFolderInputRef = useRef<HTMLInputElement>(null);
  const flythroughFilesInputRef = useRef<HTMLInputElement>(null);
  const tunnelFolderInputRef = useRef<HTMLInputElement>(null);
  const tunnelFilesInputRef = useRef<HTMLInputElement>(null);
  const gifVoronoiFolderInputRef = useRef<HTMLInputElement>(null);
  const gifVoronoiFilesInputRef = useRef<HTMLInputElement>(null);
  const landscapeTerrainFolderInputRef = useRef<HTMLInputElement>(null);
  const landscapeSkyFolderInputRef = useRef<HTMLInputElement>(null);
  const landscapeSkyReplaceIdRef = useRef<string | null>(null);
  const polygonTextureFolderInputRef = useRef<HTMLInputElement>(null);

  const handleProjectFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      await openProject(file);
    } catch (err) {
      console.error('Failed to open project:', err);
      alert(err instanceof Error ? err.message : 'Failed to open project file.');
    }
  };

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const handleDragEndSymmetry = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      onReorderLayers(active.id as string, over.id as string);
    }
  };

  const handleDragEndPolygon = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      onReorderPolygons(active.id as string, over.id as string);
    }
  };

  const handleDragEndMesh3d = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      onReorderMesh3d(active.id as string, over.id as string);
    }
  };

  const handleDragEndTunnel = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) onReorderTunnelAssets(active.id as string, over.id as string);
  };

  const handleDragEndGifVoronoi = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) onReorderGifVoronoiAssets(active.id as string, over.id as string);
  };

  // Selecting is a synchronous store write, so by the time the async
  // uploadMesh3dTexture reads selectedMesh3dId back out of the store (after
  // the file read and GIF parse), it sees this row's id rather than
  // whatever was selected when the file dialog opened.
  const handleMesh3dRowTextureUpload = (id: string, file: File) => {
    onSelectMesh3d(id);
    onUploadMesh3dTexture(file);
  };

  const handleSymmetryFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const fileList: File[] = Array.from(e.target.files);
      fileList.forEach((file: File) => {
        onAddLayer(file, 0, 0);
      });
      e.target.value = '';
    }
  };

  const handleUnderpaintingFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) onLoadPolygonUnderpainting(file);
  };

  const handlePolygonTextureFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const file = e.target.files[0];
      onUploadPolygonTexture(file);
      e.target.value = '';
    }
  };

  // Every folder input lives inside a mode-gated block, and the whole panel
  // unmounts while collapsed, so the directory attributes are applied at click
  // time rather than on mount: a mount-time effect only ever sees the inputs
  // for whichever mode was active when the panel first rendered. Browsers read
  // the attributes when the chooser opens, so setting them immediately before
  // click() is what makes this a folder picker instead of a multi-file picker.
  const openFolderPicker = (input: HTMLInputElement | null) => {
    if (!input) return;
    // `webkitdirectory` is the attribute Chromium, Firefox, and Safari
    // implement; `directory` is the unprefixed spec name.
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
    input.click();
  };

  // An empty pick keeps the current folder, so say why nothing changed.
  const loadPolygonTextureFolder = async (files: File[]) => {
    const count = await onLoadPolygonTextureFolder(files);
    if (count === 0) alert('That folder has no GIF, PNG, JPEG, or WebP images to use as shape textures.');
  };

  const handlePolygonTextureFolderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files: File[] = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length > 0) void loadPolygonTextureFolder(files);
  };

  const handleChoosePolygonTextureFolder = async () => {
    if (!isNative()) {
      openFolderPicker(polygonTextureFolderInputRef.current);
      return;
    }
    const files = await pickImageFolder();
    if (files) await loadPolygonTextureFolder(files);
  };

  const handleFlythroughFolderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files: File[] = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length > 0) void onReplaceFlythroughAssets(files);
  };

  const handleChooseFlythroughFolder = async () => {
    if (!isNative()) {
      openFolderPicker(flythroughFolderInputRef.current);
      return;
    }
    const files = await pickGifFolder();
    if (files) await onReplaceFlythroughAssets(files);
  };

  const handleTunnelFolderChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files: File[] = Array.from(event.target.files || []);
    event.target.value = '';
    if (files.length > 0) void onReplaceTunnelAssets(files);
  };

  const handleTunnelFilesChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files: File[] = Array.from(event.target.files || []);
    event.target.value = '';
    if (files.length > 0) void onAddTunnelAssets(files);
  };

  const handleChooseTunnelFolder = async () => {
    if (!isNative()) {
      openFolderPicker(tunnelFolderInputRef.current);
      return;
    }
    const files = await pickImageFolder();
    if (files) await onReplaceTunnelAssets(files);
  };

  const handleGifVoronoiFolderChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files: File[] = Array.from(event.target.files || []);
    event.target.value = '';
    if (files.length > 0) void onReplaceGifVoronoiAssets(files);
  };

  const handleGifVoronoiFilesChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files: File[] = Array.from(event.target.files || []);
    event.target.value = '';
    if (files.length > 0) void onAddGifVoronoiAssets(files);
  };

  const handleChooseGifVoronoiFiles = async () => {
    if (!isNative()) {
      gifVoronoiFilesInputRef.current?.click();
      return;
    }
    const files = await pickGifFiles();
    if (files && files.length > 0) await onAddGifVoronoiAssets(files);
  };

  const handleChooseGifVoronoiFolder = async () => {
    if (!isNative()) {
      openFolderPicker(gifVoronoiFolderInputRef.current);
      return;
    }
    const files = await pickGifFolder();
    if (files) await onReplaceGifVoronoiAssets(files);
  };

  const handleLandscapeTerrainFolderChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length > 0) void onReplaceLandscapeTerrainAssets(files);
  };

  const handleChooseLandscapeTerrainFolder = async () => {
    if (!isNative()) {
      openFolderPicker(landscapeTerrainFolderInputRef.current);
      return;
    }
    const files = await pickGifFolder();
    if (files) await onReplaceLandscapeTerrainAssets(files);
  };

  const handleLandscapeSkyFolderChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    const replaceId = landscapeSkyReplaceIdRef.current;
    landscapeSkyReplaceIdRef.current = null;
    if (files.length === 0) return;
    if (replaceId) void onReplaceLandscapeSkySource(replaceId, files);
    else void onAddLandscapeSkySource(files);
  };

  const handleChooseLandscapeSkyFolder = async (replaceId: string | null = null) => {
    if (!isNative()) {
      landscapeSkyReplaceIdRef.current = replaceId;
      openFolderPicker(landscapeSkyFolderInputRef.current);
      return;
    }
    const files = await pickGifFolder();
    if (!files) return;
    if (replaceId) await onReplaceLandscapeSkySource(replaceId, files);
    else await onAddLandscapeSkySource(files);
  };

  const selectedPolygon = polygonLayers.find(p => p.id === selectedPolygonId);
  const isSceneActive = appMode === 'symmetry'
    ? !selectedLayerId
    : appMode === 'polygon'
      ? !selectedPolygonId
      : appMode === '3d'
        ? !selectedMesh3dId
        : appMode === 'landscape' ? !selectedLandscapeSkySourceId : true;
  const selectScene = () => {
    if (appMode === 'symmetry') onSelectLayer(null);
    else if (appMode === 'polygon') onSelectPolygon(null);
    else if (appMode === '3d') onSelectMesh3d(null);
    else if (appMode === 'landscape') onSelectLandscapeSkySource(null);
  };

  const { width, collapsed, toggleCollapsed, startResize } = usePanelState(STACK_PANEL_DEFAULTS);

  if (collapsed) {
    return (
      <div className="w-11 bg-ui-panel border-r border-ui-border flex flex-col items-center h-screen shrink-0 pt-4">
        <button
          onClick={toggleCollapsed}
          className="p-1.5 hover:bg-ui-surface rounded text-ui-text-muted hover:text-ui-text transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
          title="Expand Stack panel"
        >
          <PanelLeftOpen className="w-4 h-4" />
        </button>
      </div>
    );
  }

  return (
    <div className="relative bg-ui-panel border-r border-ui-border flex flex-col h-screen text-ui-text shrink-0" style={{ width }}>
      {/* Header & Mode Switcher */}
      <div className="p-4 border-b border-ui-border shrink-0">
         <div className="flex items-start justify-between">
           <div>
             <h1 className="text-xl font-bold text-ui-text tracking-tight">slapchop</h1>
             <p className="text-xs text-ui-text-muted mt-0.5">Generative Motion Studio</p>
           </div>
           <div className="flex items-center gap-0.5">
             <button onClick={() => undo()} className="p-1.5 hover:bg-ui-surface rounded text-ui-text-muted hover:text-ui-text transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent" title="Undo (⌘Z)">
               <Undo2 className="w-4 h-4" />
             </button>
             <button onClick={() => redo()} className="p-1.5 hover:bg-ui-surface rounded text-ui-text-muted hover:text-ui-text transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent" title="Redo (⇧⌘Z)">
               <Redo2 className="w-4 h-4" />
             </button>
             <button onClick={() => saveProject()} className="p-1.5 hover:bg-ui-surface rounded text-ui-text-muted hover:text-ui-text transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent" title="Save Project (⌘S)">
               <Save className="w-4 h-4" />
             </button>
             <button onClick={() => isNative() ? openProjectViaDialog() : projectFileInputRef.current?.click()} className="p-1.5 hover:bg-ui-surface rounded text-ui-text-muted hover:text-ui-text transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent" title="Open Project (⌘O)">
               <FolderOpen className="w-4 h-4" />
             </button>
             <button onClick={showLibrary} className="p-1.5 hover:bg-ui-surface rounded text-ui-text-muted hover:text-ui-text transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent" title="Library (⇧⌘L)" aria-label="Library">
               <Library className="w-4 h-4" />
             </button>
             <input
               ref={projectFileInputRef}
               type="file"
               accept=".slapchop,application/json"
               className="hidden"
               onChange={handleProjectFileChange}
             />
           </div>
         </div>

         {/* Browser sessions keep the document in memory only; there is no
             autosave or crash recovery, so the warning belongs beside save/open. */}
         {!isNative() && (
           <p className="text-[10px] leading-snug text-amber-300/80 mt-2">
             Browser session — closing or refreshing this tab discards the
             document. Save a <span className="font-mono">.slapchop</span> project to keep it.
           </p>
         )}

         <ModePicker
           label="Editing mode"
           className="mt-3"
           value={appMode}
           onChange={onModeChange}
           options={MODE_OPTIONS}
         />
      </div>

      <SectionActions label="Tools" />

      {/* MODE 1: SYMMETRY LAYERS */}
      {appMode === 'symmetry' && (
        <>
          <ControlSection sectionKey="add-images" title="Add images" className="shrink-0">
            <label className="flex items-center justify-center gap-2 w-full py-2 bg-ui-surface hover:bg-ui-surface-raised rounded-md cursor-pointer transition-colors text-xs font-medium border border-ui-border focus-within:outline-none focus-within:ring-2 focus-within:ring-ui-accent">
              <ImageIcon className="w-4 h-4 text-ui-text-muted" />
              Upload Media / GIF
              <input type="file" multiple accept="image/*" className="hidden" onChange={handleSymmetryFileChange} />
            </label>
          </ControlSection>

          <div className="flex-1 overflow-y-auto min-h-0 relative">
            <div className="sticky top-0 bg-ui-panel/95 backdrop-blur-sm px-4 py-2 border-b border-ui-border z-10 flex items-center justify-between">
               <label className="text-xs font-semibold text-ui-text-muted uppercase tracking-wider">Layers ({layers.length})</label>
            </div>

            <div className="p-2 space-y-1">
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={handleDragEndSymmetry}
              >
                <SortableContext items={layers.map(l => l.id)} strategy={verticalListSortingStrategy}>
                  {layers.map((layer) => (
                    <LayerRow
                      key={layer.id}
                      layer={layer}
                      selectedLayerId={selectedLayerId}
                      onSelectLayer={onSelectLayer}
                      onUpdateLayer={onUpdateLayer}
                      onDeleteLayer={onDeleteLayer}
                      onDuplicateLayer={onDuplicateLayer}
                    />
                  ))}
                </SortableContext>
              </DndContext>
              {layers.length === 0 && (
                 <div className="p-4 text-center text-xs text-ui-text-subtle">No layers added yet. Upload an image or GIF to start.</div>
              )}
            </div>
          </div>
        </>
      )}

      {/* MODE 2: POLYGON GIF TILER */}
      {appMode === 'polygon' && (
        <>
          {/* Polygon Creation Controls */}
          <ControlSection sectionKey="stack-Create shapes" title="Create shapes" className="shrink-0 max-h-[55vh] overflow-y-auto">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                onClick={onToggleDrawPolygon}
                aria-pressed={isDrawingPolygon}
                title="Click to place vertices"
                className={cn(
                  "flex items-center justify-center gap-2 py-2 rounded-md font-semibold text-xs transition-colors border",
                  "focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent focus-visible:ring-offset-1 focus-visible:ring-offset-ui-panel",
                  isDrawingPolygon
                    ? "bg-amber-600 text-white border-amber-500 animate-pulse"
                    : "bg-ui-accent hover:bg-ui-accent-hover text-ui-accent-contrast border-ui-accent-strong"
                )}
              >
                <PenTool className="w-4 h-4" />
                {isDrawingPolygon ? "Drawing…" : "Pen"}
              </button>
              <button
                onClick={onToggleBrushPolygon}
                aria-pressed={isBrushingPolygon}
                title="Paint tapered brush-stroke shapes"
                className={cn(
                  "flex items-center justify-center gap-2 py-2 rounded-md font-semibold text-xs transition-colors border",
                  "focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent focus-visible:ring-offset-1 focus-visible:ring-offset-ui-panel",
                  isBrushingPolygon
                    ? "bg-amber-600 text-white border-amber-500"
                    : "bg-ui-accent hover:bg-ui-accent-hover text-ui-accent-contrast border-ui-accent-strong"
                )}
              >
                <Brush className="w-4 h-4" />
                {isBrushingPolygon ? "Painting…" : "Brush"}
              </button>
            </div>

            {/* Tool settings for the next stroke; a painted stroke is edited
                afterwards in the Inspector's Brush tab. */}
            {isBrushingPolygon && (
              <div className="space-y-3 rounded-md border border-ui-border bg-ui-surface/40 p-2">
                <BrushSettingsFields value={brushTool} onChange={onUpdateBrushTool} size="sm" />
                <Slider
                  size="sm"
                  label="Smoothing"
                  display={`${Math.round(brushTool.smoothing * 100)}%`}
                  value={brushTool.smoothing}
                  min={0} max={1} step={0.01}
                  onChange={(smoothing) => onUpdateBrushTool({ smoothing })}
                />
              </div>
            )}

            <ControlSection sectionKey="Add Shape Presets" title="Add Shape Presets">
              <div className="grid grid-cols-4 gap-1">
                <button
                  onClick={() => onAddPresetPolygon('triangle')}
                  className="py-1.5 px-1 bg-ui-surface hover:bg-ui-surface-raised text-ui-text rounded text-[11px] border border-ui-border flex flex-col items-center gap-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
                  title="Triangle"
                >
                  <span className="text-xs">🔺</span>
                  Triangle
                </button>
                <button
                  onClick={() => onAddPresetPolygon('rectangle')}
                  className="py-1.5 px-1 bg-ui-surface hover:bg-ui-surface-raised text-ui-text rounded text-[11px] border border-ui-border flex flex-col items-center gap-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
                  title="Rectangle"
                >
                  <span className="text-xs">🟩</span>
                  Square
                </button>
                <button
                  onClick={() => onAddPresetPolygon('hexagon')}
                  className="py-1.5 px-1 bg-ui-surface hover:bg-ui-surface-raised text-ui-text rounded text-[11px] border border-ui-border flex flex-col items-center gap-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
                  title="Hexagon"
                >
                  <span className="text-xs">🔷</span>
                  Hexagon
                </button>
                <button
                  onClick={() => onAddPresetPolygon('star')}
                  className="py-1.5 px-1 bg-ui-surface hover:bg-ui-surface-raised text-ui-text rounded text-[11px] border border-ui-border flex flex-col items-center gap-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
                  title="Star"
                >
                  <span className="text-xs">⭐</span>
                  Star
                </button>
              </div>
            </ControlSection>

            <div>
              <label className="flex items-center justify-center gap-2 w-full py-1.5 bg-ui-surface hover:bg-ui-surface-raised rounded-md cursor-pointer transition-colors text-xs text-ui-text border border-ui-border focus-within:outline-none focus-within:ring-2 focus-within:ring-ui-accent">
                <ImageIcon className="w-3.5 h-3.5 text-ui-text-muted" />
                {selectedPolygon ? "Upload Texture for Selected Shape" : "Upload GIF / Texture"}
                <input type="file" accept="image/*" className="hidden" onChange={handlePolygonTextureFileChange} />
              </label>
            </div>

            {/* New shapes each take a random texture from this folder. */}
            <ControlSection sectionKey="Texture Folder" title="Texture Folder" actions={<>
                {polygonTextureFolder && (
                  <button
                    type="button"
                    onClick={() => onSetPolygonTextureFolder(null)}
                    className="p-0.5 rounded text-ui-text-subtle hover:text-red-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
                    title="Stop using this folder for new shapes"
                    aria-label="Remove texture folder"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </>}>
              <LibraryFolderButton
                destination="polygonTextureFolder"
                label="Load texture folder from library"
                onReplace={(files, name) => onLoadPolygonTextureFolder(files, name)}
              >
                <button
                  type="button"
                  onClick={() => void handleChoosePolygonTextureFolder()}
                  className="flex items-center justify-center gap-2 w-full py-1.5 bg-ui-surface hover:bg-ui-surface-raised rounded-md transition-colors text-xs text-ui-text border border-ui-border focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
                  title={polygonTextureFolder ? `Replace ${polygonTextureFolder.name}` : 'Choose a folder; each new shape gets a random texture from it'}
                >
                  <FolderInput className="w-3.5 h-3.5 shrink-0 text-ui-text-muted" />
                  <span className="truncate">{polygonTextureFolder ? polygonTextureFolder.name : 'Choose Texture Folder'}</span>
                  {polygonTextureFolder && (
                    <span className="shrink-0 text-[10px] text-ui-text-subtle">{polygonTextureFolder.assets.length}</span>
                  )}
                </button>
              </LibraryFolderButton>
              <input ref={polygonTextureFolderInputRef} type="file" multiple accept="image/*" className="hidden" onChange={handlePolygonTextureFolderChange} />
              {polygonTextureFolder && (
                <p className="text-[10px] leading-snug text-ui-text-subtle">New shapes get a random texture from this folder.</p>
              )}
            </ControlSection>

            {/* Tracing reference: editor-only, never rendered into exports. */}
            <ControlSection sectionKey="Underpainting" title="Underpainting" actions={<>
                {polygonUnderpainting && (
                  <div className="flex items-center gap-1.5">
                    <Toggle
                      title={polygonUnderpainting.visible ? 'Hide underpainting' : 'Show underpainting'}
                      checked={polygonUnderpainting.visible}
                      onChange={(visible) => onUpdatePolygonUnderpainting({ visible })}
                    />
                    <button
                      type="button"
                      onClick={() => onSetPolygonUnderpainting(null)}
                      className="p-0.5 rounded text-ui-text-subtle hover:text-red-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
                      title="Remove underpainting"
                      aria-label="Remove underpainting"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </>}>
              <label
                className="flex items-center justify-center gap-2 w-full py-1.5 bg-ui-surface hover:bg-ui-surface-raised rounded-md cursor-pointer transition-colors text-xs text-ui-text border border-ui-border focus-within:outline-none focus-within:ring-2 focus-within:ring-ui-accent"
                title={polygonUnderpainting ? `Replace ${polygonUnderpainting.name}` : 'Load a reference image to trace polygons over'}
              >
                <ImageIcon className="w-3.5 h-3.5 shrink-0 text-ui-text-muted" />
                <span className="truncate">{polygonUnderpainting ? polygonUnderpainting.name : 'Load Tracing Image'}</span>
                <input type="file" accept="image/*" className="hidden" onChange={handleUnderpaintingFileChange} />
              </label>
              {polygonUnderpainting?.visible && (
                <Slider
                  size="sm"
                  label="Opacity"
                  display={`${Math.round(polygonUnderpainting.opacity * 100)}%`}
                  value={polygonUnderpainting.opacity}
                  min={0} max={1} step={0.01}
                  onChange={(opacity) => onUpdatePolygonUnderpainting({ opacity })}
                />
              )}
            </ControlSection>
          </ControlSection>

          {/* Polygon Layers List */}
          <div className="flex-1 overflow-y-auto min-h-0 relative">
            <div className="sticky top-0 bg-ui-panel/95 backdrop-blur-sm px-4 py-2 border-b border-ui-border z-10 flex items-center justify-between">
              <label className="text-xs font-semibold text-ui-text-muted uppercase tracking-wider">Polygons ({polygonLayers.length})</label>
            </div>

            <div className="p-2 space-y-1">
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={handleDragEndPolygon}
              >
                <SortableContext items={polygonLayers.map(p => p.id)} strategy={verticalListSortingStrategy}>
                  {polygonLayers.map((polygon) => (
                    <PolygonRow
                      key={polygon.id}
                      polygon={polygon}
                      selectedPolygonId={selectedPolygonId}
                      onSelectPolygon={onSelectPolygon}
                      onUpdatePolygon={onUpdatePolygon}
                      onDeletePolygon={onDeletePolygon}
                      onDuplicatePolygon={onDuplicatePolygon}
                    />
                  ))}
                </SortableContext>
              </DndContext>
              {polygonLayers.length === 0 && (
                <div className="p-4 text-center text-xs text-ui-text-subtle">
                  No polygons created. Draw with the Pen or Brush, or pick a shape preset above!
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* MODE 3: 3D MESH SPACE */}
      {appMode === '3d' && (
        <>
          <ControlSection sectionKey="stack-Add mesh" title="Add mesh" className="shrink-0 max-h-[55vh] overflow-y-auto">
            <div>
              <label className="text-[10px] font-semibold text-ui-text-muted uppercase tracking-wider block mb-1.5">Add Mesh</label>
              <div className="grid grid-cols-4 gap-1">
                {MESH3D_PRESETS.map(([primitive, label]) => (
                  <button
                    key={primitive}
                    onClick={() => onAddMesh3dPreset(primitive)}
                    className="py-1.5 px-1 bg-ui-surface hover:bg-ui-surface-raised text-ui-text rounded text-[11px] border border-ui-border flex flex-col items-center gap-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
                    title={label}
                  >
                    <span className="text-xs">{MESH3D_PRIMITIVE_EMOJI[primitive]}</span>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </ControlSection>

          <div className="flex-1 overflow-y-auto min-h-0 relative">
            <div className="sticky top-0 bg-ui-panel/95 backdrop-blur-sm px-4 py-2 border-b border-ui-border z-10 flex items-center justify-between">
              <label className="text-xs font-semibold text-ui-text-muted uppercase tracking-wider">Meshes ({mesh3dLayers.length})</label>
            </div>

            <div className="p-2 space-y-1">
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={handleDragEndMesh3d}
              >
                <SortableContext items={mesh3dLayers.map(m => m.id)} strategy={verticalListSortingStrategy}>
                  {mesh3dLayers.map((mesh) => (
                    <Mesh3dRow
                      key={mesh.id}
                      mesh={mesh}
                      selectedMesh3dId={selectedMesh3dId}
                      onSelectMesh3d={onSelectMesh3d}
                      onUpdateMesh3d={onUpdateMesh3d}
                      onDeleteMesh3d={onDeleteMesh3d}
                      onDuplicateMesh3d={onDuplicateMesh3d}
                      onUploadTexture={handleMesh3dRowTextureUpload}
                    />
                  ))}
                </SortableContext>
              </DndContext>
              {mesh3dLayers.length === 0 && (
                <div className="p-4 text-center text-xs text-ui-text-subtle">No meshes yet. Add a primitive above to start.</div>
              )}
            </div>
          </div>
        </>
      )}

      {/* MODE 4: GIF FLYTHROUGH */}
      {appMode === 'flythrough' && (
        <>
          <ControlSection sectionKey="stack-Sources" title="Sources" className="shrink-0 max-h-[55vh] overflow-y-auto">
            <LibraryFolderButton
              destination="flythrough"
              label="Load GIF folder from library"
              onReplace={files => keptAfterReplace(() => onReplaceFlythroughAssets(files), () => useStore.getState().flythroughAssets.length)}
            >
              <button
                type="button"
                onClick={() => void handleChooseFlythroughFolder()}
                className={SOURCE_CARD}
              >
                <div className={SOURCE_CARD_RAIL} />
                <div className="flex items-center gap-2.5">
                  <div className={SOURCE_CARD_ICON}>
                    <FolderInput className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className={SOURCE_CARD_TITLE}>Choose GIF folder</div>
                    <div className={SOURCE_CARD_HINT}>Replaces the current flight library</div>
                  </div>
                </div>
              </button>
            </LibraryFolderButton>
            <input ref={flythroughFolderInputRef} type="file" multiple accept="image/gif,.gif" className="hidden" onChange={handleFlythroughFolderChange} />
            <button
              type="button"
              onClick={() => flythroughFilesInputRef.current?.click()}
              className={SOURCE_CARD_ALT}
            >
              Or choose individual GIF files
            </button>
            <input ref={flythroughFilesInputRef} type="file" multiple accept="image/gif,.gif" className="hidden" onChange={handleFlythroughFolderChange} />
          </ControlSection>

          <div className="flex-1 overflow-y-auto min-h-0 relative">
            <div className="sticky top-0 bg-ui-panel/95 backdrop-blur-sm px-4 py-2 border-b border-ui-border z-10 flex items-center justify-between">
              <label className="text-xs font-semibold text-ui-text-muted uppercase tracking-wider">Flight Library ({flythroughAssets.length})</label>
              {flythroughAssets.length > 0 && (
                <button type="button" onClick={onClearFlythroughAssets} className="text-[10px] rounded text-ui-text-subtle transition-colors hover:text-red-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent">Clear</button>
              )}
            </div>
            <div className="p-2 space-y-1">
              {flythroughAssets.map((asset, index) => (
                <div key={asset.id} className="group flex items-center gap-2 p-1.5 rounded border border-transparent hover:border-ui-border hover:bg-ui-surface">
                  <div className="relative w-10 h-10 rounded bg-black overflow-hidden border border-ui-border shrink-0">
                    <img src={asset.src} alt="" className="w-full h-full object-contain" />
                    <span className="absolute bottom-0 right-0 px-1 bg-black/80 text-[8px] font-mono text-ui-text">{String(index + 1).padStart(2, '0')}</span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] text-ui-text truncate" title={asset.name}>{asset.name}</div>
                    <div className="text-[9px] font-mono text-ui-text-subtle">
                      {asset.width ?? asset.gifData?.width ?? '?'}×{asset.height ?? asset.gifData?.height ?? '?'}
                    </div>
                  </div>
                  <button type="button" onClick={() => onRemoveFlythroughAsset(asset.id)} className="p-1 rounded text-ui-text-subtle transition-colors hover:text-red-400 opacity-0 group-hover:opacity-100 focus:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent" title={`Remove ${asset.name}`}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              {flythroughAssets.length === 0 && (
                <div className="px-4 py-8 text-center">
                  <Rocket className="w-6 h-6 mx-auto text-ui-border-strong mb-2" />
                  <p className="text-xs text-ui-text-subtle">Point Slapchop at a folder of GIFs to launch the field.</p>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Tunnel and Rings share ordered image-library interactions. */}
      {(appMode === 'tunnel' || appMode === 'rings') && (
        <>
          <ControlSection sectionKey="stack-Sources" title="Sources" className="shrink-0 max-h-[55vh] overflow-y-auto">
            {/* Keyed by mode: Tunnel and Rings share this block, and a load
                still pending when the mode switches must not land in the other. */}
            <LibraryFolderButton
              key={appMode}
              destination={appMode === 'rings' ? 'rings' : 'tunnel'}
              label="Load folder from library"
              onAdd={files => keptAfterAppend(() => onAddTunnelAssets(files), tunnelOrRingsAssetCount)}
              onReplace={files => keptAfterReplace(() => onReplaceTunnelAssets(files), tunnelOrRingsAssetCount)}
            >
              <button
                type="button"
                onClick={() => void handleChooseTunnelFolder()}
                className={SOURCE_CARD}
              >
                <div className={SOURCE_CARD_RAIL} />
                <div className="flex items-center gap-2.5">
                  <div className={SOURCE_CARD_ICON}>
                    <FolderInput className="size-4" />
                  </div>
                  <div className="min-w-0">
                    <div className={SOURCE_CARD_TITLE}>{appMode === 'rings' ? 'Choose GIF ring folder' : 'Choose wallpaper folder'}</div>
                    <div className={SOURCE_CARD_HINT}>GIF, PNG, JPEG, or WebP · replaces library</div>
                  </div>
                </div>
              </button>
            </LibraryFolderButton>
            <input ref={tunnelFolderInputRef} type="file" multiple accept="image/gif,image/png,image/jpeg,image/webp,.gif,.png,.jpg,.jpeg,.webp" className="hidden" onChange={handleTunnelFolderChange} />
            <button type="button" onClick={() => tunnelFilesInputRef.current?.click()} className={SOURCE_CARD_ALT}>
              Add individual images
            </button>
            <input ref={tunnelFilesInputRef} type="file" multiple accept="image/gif,image/png,image/jpeg,image/webp,.gif,.png,.jpg,.jpeg,.webp" className="hidden" onChange={handleTunnelFilesChange} />
          </ControlSection>

          <div className="relative min-h-0 flex-1 overflow-y-auto">
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-ui-border bg-ui-panel/95 px-4 py-2 backdrop-blur-sm">
              <label className="text-xs font-semibold uppercase tracking-wider text-ui-text-muted">Ring Sequence ({tunnelAssets.length})</label>
              {tunnelAssets.length > 0 && <button type="button" onClick={onClearTunnelAssets} className="text-[10px] rounded text-ui-text-subtle transition-colors hover:text-red-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent">Clear</button>}
            </div>
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEndTunnel}>
              <SortableContext items={tunnelAssets.map(asset => asset.id)} strategy={verticalListSortingStrategy}>
                <div className="space-y-1 p-2">
                  {tunnelAssets.map((asset, index) => (
                    <TunnelAssetRow key={asset.id} asset={asset} index={index} onRemove={onRemoveTunnelAsset} />
                  ))}
                  {tunnelAssets.length === 0 && (
                    <div className="px-4 py-8 text-center">
                      <Circle className="mx-auto mb-2 size-7 text-ui-border-strong" />
                      <p className="text-xs text-ui-text-subtle">{appMode === 'rings' ? 'Choose a folder to fly through rings of GIFs. Each ring repeats one source.' : 'The palette is live. Add images to wallpaper selected panes.'}</p>
                    </div>
                  )}
                </div>
              </SortableContext>
            </DndContext>
          </div>
        </>
      )}

      {/* MODE 6: GIF VORONOI */}
      {appMode === 'gif-paint' && <PaintLibrary />}
      {appMode === 'gif-grid' && <GridLibrary />}
      {appMode === 'gif-glitch' && <GlitchLibrary />}
      {appMode === 'gif-kaleido' && <KaleidoLibrary />}
      {appMode === 'gif-voronoi' && (
        <>
          <ControlSection sectionKey="stack-Sources" title="Sources" className="shrink-0 max-h-[55vh] overflow-y-auto">
            <LibraryFolderButton
              destination="gifVoronoi"
              label="Load GIF folder from library"
              onAdd={files => keptAfterAppend(() => onAddGifVoronoiAssets(files), () => useStore.getState().gifVoronoiAssets.length)}
              onReplace={files => keptAfterReplace(() => onReplaceGifVoronoiAssets(files), () => useStore.getState().gifVoronoiAssets.length)}
            >
              <button
                type="button"
                onClick={() => void handleChooseGifVoronoiFolder()}
                className={SOURCE_CARD}
              >
                <div className={SOURCE_CARD_RAIL} />
                <div className="flex items-center gap-2.5">
                  <div className={SOURCE_CARD_ICON}>
                    <FolderInput className="size-4" />
                  </div>
                  <div className="min-w-0">
                    <div className={SOURCE_CARD_TITLE}>Choose GIF folder</div>
                    <div className={SOURCE_CARD_HINT}>Build a new deterministic cell library</div>
                  </div>
                </div>
              </button>
            </LibraryFolderButton>
            <input ref={gifVoronoiFolderInputRef} type="file" multiple accept="image/gif,.gif" className="hidden" onChange={handleGifVoronoiFolderChange} />
            <button type="button" onClick={() => void handleChooseGifVoronoiFiles()} className={SOURCE_CARD_ALT}>
              Add individual GIFs
            </button>
            <input ref={gifVoronoiFilesInputRef} type="file" multiple accept="image/gif,.gif" className="hidden" onChange={handleGifVoronoiFilesChange} />
          </ControlSection>

          <div className="relative min-h-0 flex-1 overflow-y-auto">
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-ui-border bg-ui-panel/95 px-4 py-2 backdrop-blur-sm">
              <label className="text-xs font-semibold uppercase tracking-wider text-ui-text-muted">Cell Sources ({gifVoronoiAssets.length})</label>
              {gifVoronoiAssets.length > 0 && <button type="button" onClick={onClearGifVoronoiAssets} className="text-[10px] rounded text-ui-text-subtle transition-colors hover:text-red-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent">Clear</button>}
            </div>
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEndGifVoronoi}>
              <SortableContext items={gifVoronoiAssets.map(asset => asset.id)} strategy={verticalListSortingStrategy}>
                <div className="space-y-1 p-2">
                  {gifVoronoiAssets.map((asset, index) => (
                    <GifVoronoiAssetRow key={asset.id} asset={asset} index={index} onRemove={onRemoveGifVoronoiAsset} />
                  ))}
                  {gifVoronoiAssets.length === 0 && (
                    <div className="px-4 py-8 text-center">
                      <Grid2X2 className="mx-auto mb-2 size-7 text-ui-border-strong" />
                      <p className="text-xs text-ui-text-subtle">The mesh is ready. Add GIFs to populate its cells.</p>
                    </div>
                  )}
                </div>
              </SortableContext>
            </DndContext>
          </div>
        </>
      )}

      {/* MODE 7: GIF LANDSCAPE */}
      {appMode === 'landscape' && (
        <>
          <ControlSection sectionKey="stack-Sources" title="Sources" className="shrink-0 max-h-[55vh] overflow-y-auto">
            <LibraryFolderButton
              destination="landscapeTerrain"
              label="Load terrain folder from library"
              onReplace={files => keptAfterReplace(() => onReplaceLandscapeTerrainAssets(files), () => useStore.getState().landscapeTerrainAssets.length)}
            >
              <button type="button" onClick={() => void handleChooseLandscapeTerrainFolder()} className={SOURCE_CARD}>
                <div className={SOURCE_CARD_RAIL} />
                <div className="flex items-center gap-2.5">
                  <div className={SOURCE_CARD_ICON}><Mountain className="size-4" /></div>
                  <div className="min-w-0 flex-1">
                    <div className={SOURCE_CARD_TITLE}>Choose terrain GIF folder</div>
                    <div className={SOURCE_CARD_HINT}>{landscapeTerrainAssets.length > 0 ? `${landscapeTerrainAssets.length} sources loaded · replace atlas` : 'Tile the displaced ground mesh'}</div>
                  </div>
                </div>
              </button>
            </LibraryFolderButton>
            <input ref={landscapeTerrainFolderInputRef} type="file" multiple accept="image/gif,.gif" className="hidden" onChange={handleLandscapeTerrainFolderChange} />
            {/* Adds a new sky folder here; replacing an existing one lives
                with the selected sky folder in the Inspector. */}
            <LibraryFolderButton
              destination="landscapeSky"
              label="Add sky folder from library"
              onAdd={async (files, name) => {
                const before = useStore.getState().landscapeSkySources.length;
                await onAddLandscapeSkySource(files, name);
                // The action adds no source when no GIF decodes.
                const sources = useStore.getState().landscapeSkySources;
                return sources.length > before ? sources[sources.length - 1].assets.length : 0;
              }}
            >
              <button type="button" onClick={() => void handleChooseLandscapeSkyFolder()} className={cn(SOURCE_CARD, "py-2.5")}>
                <div className={SOURCE_CARD_RAIL} />
                <div className="flex items-center gap-2.5">
                  <div className={SOURCE_CARD_ICON}><Sun className="size-4" /></div>
                  <div>
                    <div className={SOURCE_CARD_TITLE}>Add sky GIF folder</div>
                    <div className={SOURCE_CARD_HINT}>One GIF per ring, tiled to fill</div>
                  </div>
                </div>
              </button>
            </LibraryFolderButton>
            <input ref={landscapeSkyFolderInputRef} type="file" multiple accept="image/gif,.gif" className="hidden" onChange={handleLandscapeSkyFolderChange} />
          </ControlSection>

          <div className="relative min-h-0 flex-1 overflow-y-auto">
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-ui-border bg-ui-panel/95 px-4 py-2 backdrop-blur-sm">
              <label className="text-xs font-semibold uppercase tracking-wider text-ui-text-muted">Sky Ring Folders ({landscapeSkySources.length})</label>
              {landscapeTerrainAssets.length > 0 && <button type="button" onClick={onClearLandscapeTerrainAssets} className="text-[10px] rounded text-ui-text-subtle transition-colors hover:text-red-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent">Clear terrain</button>}
            </div>
            <div className="space-y-1 p-2">
              {landscapeSkySources.map((source, index) => (
                <button
                  key={source.id}
                  type="button"
                  onClick={() => onSelectLandscapeSkySource(source.id)}
                  className={cn(
                    'group flex w-full items-center gap-2 rounded border p-2 text-left transition-colors',
                    'focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent focus-visible:ring-offset-1 focus-visible:ring-offset-ui-panel',
                    selectedLandscapeSkySourceId === source.id
                      ? 'border-ui-accent bg-ui-accent/10'
                      : 'border-transparent hover:border-ui-border hover:bg-ui-surface'
                  )}
                >
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-full border border-ui-border bg-ui-surface-raised font-mono text-[10px] text-ui-text-muted">{String(index + 1).padStart(2, '0')}</div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[11px] font-semibold text-ui-text">{source.name}</div>
                    <div className="text-[9px] uppercase tracking-wider text-ui-text-subtle">{source.assets.length} GIFs · one per assigned ring</div>
                  </div>
                  <span role="button" tabIndex={0} onClick={event => { event.stopPropagation(); void handleChooseLandscapeSkyFolder(source.id); }} onKeyDown={event => { if (event.key === 'Enter') { event.stopPropagation(); void handleChooseLandscapeSkyFolder(source.id); } }} className="rounded px-1 py-0.5 text-[9px] text-ui-text-subtle opacity-0 transition-colors hover:text-ui-text group-hover:opacity-100 focus:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent">Replace</span>
                  <span role="button" tabIndex={0} onClick={event => { event.stopPropagation(); onRemoveLandscapeSkySource(source.id); }} onKeyDown={event => { if (event.key === 'Enter') { event.stopPropagation(); onRemoveLandscapeSkySource(source.id); } }} className="p-1 rounded text-ui-text-subtle opacity-0 transition-colors hover:text-red-400 group-hover:opacity-100 focus:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent" aria-label={`Remove ${source.name}`}><Trash2 className="size-3.5" /></span>
                </button>
              ))}
              {landscapeSkySources.length === 0 && (
                <div className="px-4 py-8 text-center">
                  <Sun className="mx-auto mb-2 size-8 text-ui-border-strong" />
                  <p className="text-xs text-ui-text-subtle">Add a folder for each sky family. Every ring picks one GIF and tiles it across its surface.</p>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Docked Scene row: Scene is a selection, not a section — clicking it
          deselects the current layer/polygon and points the Inspector at
          its Scene tab, which now holds the document-wide controls
          (background, Master FX) this row used to render inline above the
          list, permanently shrinking it. */}
      <div className="shrink-0 border-t border-ui-border">
        <button
          onClick={selectScene}
          className={cn(
            "w-full flex items-center gap-2 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider transition-colors",
            "focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent focus-visible:ring-inset",
            isSceneActive ? "text-ui-accent bg-ui-accent/10" : "text-ui-text-muted hover:bg-ui-surface hover:text-ui-text"
          )}
        >
          <Layers className="w-3.5 h-3.5" />
          Scene
        </button>
      </div>

      <ResizeHandle side="left" panelLabel="Stack panel" onResizeStart={startResize} onCollapse={toggleCollapsed} />
    </div>
  );
}
