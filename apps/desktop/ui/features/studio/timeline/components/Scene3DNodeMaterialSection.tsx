import { useMemo } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { SourceRef } from 'exec-video/model';
import type { Scene3D, Scene3DMaterial, Scene3DNode, Scene3DPatchOp } from 'exec-video/scene3d';
import { ChevronDownGlyph, EyeClosedGlyph, EyeOpenGlyph, ReplaceSourceGlyph } from '../../../../components/icons/index.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import { MATERIAL_PRESETS } from '../model/scene3d-ui.js';
import { INSPECTOR_FIELD } from './inspector-classes.js';
import { Scene3DColorInput, Scene3DNumberInput, Scene3DVec3Fields } from './Scene3DCameraLightSection.js';

const IMAGE_EXT_RE = /^(?:png|jpg|jpeg|webp)$/i;

export interface Scene3DNodeMaterialSectionProps {
  readonly scene: Scene3D;
  readonly clipAssets: Readonly<Record<string, SourceRef>>;
  readonly assets: readonly TimelineAssetItem[];
  readonly selectedNodeId: string | null;
  readonly disabled?: boolean;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onPatch: (
    ops: readonly Scene3DPatchOp[],
    nextAssets?: Record<string, { hash: string; ext: string; bytes?: number }>,
  ) => void;
  readonly onImportGlb: (nodeId: string) => void;
}

export function Scene3DNodeMaterialSection({
  scene, clipAssets, assets, selectedNodeId, disabled = false, onSelectNode, onPatch, onImportGlb,
}: Scene3DNodeMaterialSectionProps) {
  const selectedNode: Scene3DNode | undefined = useMemo(
    () => scene.nodes.find((n) => n.id === selectedNodeId) ?? scene.nodes[0],
    [scene.nodes, selectedNodeId],
  );
  const material: Scene3DMaterial | undefined = useMemo(
    () => (selectedNode?.materialId ? scene.materials.find((m) => m.id === selectedNode.materialId) : undefined) ?? scene.materials[0],
    [scene.materials, selectedNode],
  );
  const imageAssets = useMemo(
    () => assets.filter((a) => a.mediaKind === 'image' && IMAGE_EXT_RE.test(a.ext)),
    [assets],
  );
  const activeTextureKey = selectedNode?.kind === 'image-plane' ? selectedNode.textureAssetKey : material?.textureAssetKey;
  const activeTextureHash = (activeTextureKey ? clipAssets[activeTextureKey]?.hash : undefined) ?? '';

  const handleReplaceTexture = (hash: string) => {
    const item = imageAssets.find((a) => a.hash === hash);
    if (!item) return;
    const existingKey = Object.entries(clipAssets).find(([, ref]) => ref.hash === item.hash)?.[0];
    const key = existingKey ?? `tex_${item.hash.slice(0, 8)}`;
    const nextAssets = { [key]: { hash: item.hash, ext: item.ext.toLowerCase() } };
    if (selectedNode?.kind === 'image-plane') {
      onPatch([{ op: 'set_node', nodeId: selectedNode.id, patch: { textureAssetKey: key } }], nextAssets);
    } else if (material) {
      onPatch([{ op: 'set_material', materialId: material.id, patch: { textureAssetKey: key } }], nextAssets);
    }
  };

  return (
    <div className="flex flex-col gap-3 border-t border-border pt-3">
      <section aria-label="Objects" className="flex flex-col gap-2">
        <h3 className="font-semibold text-foreground">Objects</h3>
        {scene.nodes.length === 0 ? (
          <p className="type-micro text-muted-foreground">No objects in scene.</p>
        ) : (
          <ul aria-label="3D objects" className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-rows">
            {scene.nodes.map((node) => {
              const selected = node.id === selectedNode?.id;
              const visible = node.visible !== false;
              return (
                <li key={node.id} className={`flex items-center gap-1 pr-1.5 ${selected ? 'bg-primary/10' : ''}`}>
                  <button
                    type="button" aria-pressed={selected} onClick={() => onSelectNode(node.id)}
                    className={`flex min-h-7 min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 px-2.5 py-1 text-left type-caption outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                      selected ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <span className="truncate">{node.name}</span>
                    <span className="shrink-0 type-micro text-muted-foreground">{node.kind}</span>
                  </button>
                  <button
                    type="button" disabled={disabled} aria-label={`${visible ? 'Hide' : 'Show'} ${node.name}`} aria-pressed={!visible}
                    onClick={() => onPatch([{ op: 'set_node', nodeId: node.id, patch: { visible: !visible } }])}
                    className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-compact-control text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  >
                    <Icon icon={visible ? EyeOpenGlyph : EyeClosedGlyph} size="xsm" color="inherit" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {selectedNode && (
          <div className="flex flex-col gap-2 pt-1">
            <Scene3DVec3Fields title="Position" ariaPrefix="Node position" value={selectedNode.position} disabled={disabled}
              onCommit={(position) => onPatch([{ op: 'set_node', nodeId: selectedNode.id, patch: { position } }])} />
            <Scene3DVec3Fields title="Rotation (deg)" ariaPrefix="Node rotation" value={selectedNode.rotation} min={-3600} max={3600} step={1} disabled={disabled}
              onCommit={(rotation) => onPatch([{ op: 'set_node', nodeId: selectedNode.id, patch: { rotation, ...(selectedNode.quat ? { quat: undefined } : {}) } }])} />
            <Scene3DVec3Fields title="Scale" ariaPrefix="Node scale" value={selectedNode.scale} min={0.01} max={1000} step={0.05} disabled={disabled}
              onCommit={(scale) => onPatch([{ op: 'set_node', nodeId: selectedNode.id, patch: { scale } }])} />
            {selectedNode.kind === 'glb' && (
              <button
                type="button" disabled={disabled} onClick={() => onImportGlb(selectedNode.id)}
                className="inline-flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-sm border border-border bg-card px-2.5 type-button text-foreground transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                <Icon icon={ReplaceSourceGlyph} size="xsm" color="inherit" />
                <span>Replace model</span>
              </button>
            )}
          </div>
        )}
      </section>

      {(material || selectedNode?.kind === 'image-plane') && (
        <section aria-label="Material" className="flex flex-col gap-2 border-t border-border pt-3">
          <h3 className="font-semibold text-foreground">Material</h3>
          {material && (
            <>
              <div className="grid grid-cols-2 items-end gap-1.5">
                <label className="grid min-w-0 gap-1">
                  <span className="truncate type-micro text-muted-foreground">Preset</span>
                  <div className="relative min-w-0">
                    <select aria-label="Material preset" value={material.preset} disabled={disabled}
                      onChange={(ev) => onPatch([{ op: 'set_material', materialId: material.id, patch: { preset: ev.currentTarget.value as Scene3DMaterial['preset'] } }])}
                      className={`${INSPECTOR_FIELD} h-7 w-full appearance-none pr-6 capitalize type-caption`}>
                      {MATERIAL_PRESETS.map((preset) => <option key={preset} value={preset}>{preset}</option>)}
                    </select>
                    <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-1.5 inline-flex -translate-y-1/2 text-muted-foreground">
                      <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
                    </span>
                  </div>
                </label>
                <div className="grid min-w-0 gap-1">
                  <span className="truncate type-micro text-muted-foreground">Color</span>
                  <Scene3DColorInput ariaLabel="Material color" value={material.color} disabled={disabled}
                    onCommit={(color) => onPatch([{ op: 'set_material', materialId: material.id, patch: { color } }])} />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <Scene3DNumberInput label="Roughness" ariaLabel="Material roughness" value={material.roughness} min={0} max={1} step={0.05} disabled={disabled}
                  onCommit={(roughness) => onPatch([{ op: 'set_material', materialId: material.id, patch: { roughness } }])} />
                <Scene3DNumberInput label="Metalness" ariaLabel="Material metalness" value={material.metalness} min={0} max={1} step={0.05} disabled={disabled}
                  onCommit={(metalness) => onPatch([{ op: 'set_material', materialId: material.id, patch: { metalness } }])} />
                <Scene3DNumberInput label="Opacity" ariaLabel="Material opacity" value={material.opacity} min={0} max={1} step={0.05} disabled={disabled}
                  onCommit={(opacity) => onPatch([{ op: 'set_material', materialId: material.id, patch: { opacity } }])} />
              </div>
            </>
          )}
          <label className="grid gap-1">
            <span className="type-micro text-muted-foreground">Replace texture</span>
            <div className="relative min-w-0">
              <select aria-label="Replace texture" value={activeTextureHash} disabled={disabled || imageAssets.length === 0}
                onChange={(ev) => handleReplaceTexture(ev.currentTarget.value)}
                className={`${INSPECTOR_FIELD} h-7 w-full appearance-none pr-6 type-caption`}>
                <option value="">{imageAssets.length === 0 ? 'No project images' : 'Select image'}</option>
                {imageAssets.map((img) => <option key={img.hash} value={img.hash}>{img.name}</option>)}
              </select>
              <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-1.5 inline-flex -translate-y-1/2 text-muted-foreground">
                <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
              </span>
            </div>
          </label>
        </section>
      )}
    </div>
  );
}
