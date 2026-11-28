import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { Editor } from '@exec-studio/core/editor';
import type { ProjectDoc } from '@exec-studio/sync';
import type { MotionClip, Timeline } from 'exec-video/model';
import type { Scene3D, Scene3DPatchOp } from 'exec-video/scene3d';
import { FeedbackGlyph, OpenSceneGlyph } from '../../../../components/icons/index.js';
import { showErrorToast } from '../../../../components/toast.js';
import { createLogger } from '../../../../platform/logging/index.js';
import { studioMotion3dImportGlb, studioMotion3dPatch } from '../../../../platform/tauri/studio/motion3d.js';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import { buildAskAgentMotionPrompt, extractProjectBrand, extractProjectFontFamilies } from '../model/motion-prompt.js';
import { computeUiMotionVersion } from '../model/scene3d-ui.js';
import { useDebouncedMotionParams } from '../runtime/useDebouncedMotionParams.js';
import { MotionParamField } from './MotionParamField.js';
import { Scene3DCameraLightSection } from './Scene3DCameraLightSection.js';
import { Scene3DNodeMaterialSection } from './Scene3DNodeMaterialSection.js';

const log = createLogger('studio:scene3d-inspector');
type ApplyScope = 'single' | 'all';
type AssetPatchMap = Record<string, { hash: string; ext: string; bytes?: number }>;

export interface Scene3DInspectorProps {
  readonly projectId: string;
  readonly clientId?: string | undefined;
  readonly clip: MotionClip;
  readonly scene?: Scene3D | null | undefined;
  readonly sharedPeers?: readonly MotionClip[] | undefined;
  readonly lockedPeerCount?: number | undefined;
  readonly timeline: Timeline;
  readonly assets?: readonly TimelineAssetItem[] | undefined;
  readonly project?: ProjectDoc | null | undefined;
  readonly editor?: Editor | null | undefined;
  readonly onDispatchOps?: ((ops: readonly TimelineEditOp[]) => void) | undefined;
  readonly onOpenScene?: ((clip: MotionClip) => void) | undefined;
  readonly onCompose?: ((prompt: string) => void) | undefined;
  readonly onPatch?: ((ops: readonly Scene3DPatchOp[], scope?: ApplyScope, assets?: AssetPatchMap) => Promise<void> | void) | undefined;
}

/** Window that merges consecutive scene patches into one blob write. */
export const PATCH_COALESCE_MS = 250;

export function Scene3DInspector({
  projectId, clientId, clip, scene = null, sharedPeers, lockedPeerCount = 0, timeline,
  assets = [], project = null, editor = null, onDispatchOps, onOpenScene, onCompose, onPatch,
}: Scene3DInspectorProps) {
  const mountedRef = useRef(true);
  const clipRef = useRef(clip);
  clipRef.current = clip;
  useEffect(() => () => { mountedRef.current = false; }, []);

  const peers = useMemo(() => (sharedPeers && sharedPeers.length > 0 ? sharedPeers : [clip]), [sharedPeers, clip]);
  const hasSharedPeers = peers.length > 1;
  const [scopeState, setScopeState] = useState<{ clipId: string; scope: ApplyScope }>({ clipId: clip.id, scope: 'single' });
  const applyScope: ApplyScope = scopeState.clipId === clip.id && hasSharedPeers ? scopeState.scope : 'single';
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(scene?.nodes[0]?.id ?? null);
  const activeNodeId = scene?.nodes.some((n) => n.id === selectedNodeId) ? selectedNodeId : (scene?.nodes[0]?.id ?? null);
  const trackLocked = timeline.tracks.some((t) => t.id === clip.track && t.locked);

  const dispatchScopedOps = useCallback((ops: readonly TimelineEditOp[]) => {
    if (!onDispatchOps) return;
    if (applyScope !== 'all' || !hasSharedPeers) { onDispatchOps(ops); return; }
    const fanned: TimelineEditOp[] = [];
    for (const op of ops) {
      if (op.op === 'set' && op.id === clip.id && op.patch.params) {
        for (const peer of peers) fanned.push({ op: 'set', id: peer.id, patch: { params: { ...op.patch.params } } });
      } else fanned.push(op);
    }
    onDispatchOps(fanned);
  }, [applyScope, clip.id, hasSharedPeers, onDispatchOps, peers]);

  const { values, setParamValue, flushNow, cancelNow } = useDebouncedMotionParams(clip, dispatchScopedOps);
  const brand = useMemo(() => extractProjectBrand(project, editor), [project, editor]);
  const fontFamilies = useMemo(() => extractProjectFontFamilies(project, editor), [project, editor]);
  const imageAssets = useMemo(() => assets.filter((a) => a.mediaKind === 'image'), [assets]);
  const fieldId = useId();
  const sourceInMs = clip.inMs ?? 0;

  const sendPatch = useCallback(async (ops: readonly Scene3DPatchOp[], scope: ApplyScope, nextAssets?: AssetPatchMap) => {
    try {
      if (onPatch) {
        await onPatch(ops, scope, nextAssets);
      } else {
        const latest = clipRef.current;
        await studioMotion3dPatch({
          project_id: projectId, client_id: clientId ?? 'inspector-client', clip_id: latest.id,
          expected_version: computeUiMotionVersion(latest), shared_scope: scope,
          ...(nextAssets ? { assets: nextAssets } : {}), ops,
        });
      }
    } catch (err) {
      log.warn('3D scene patch failed', { clipId: clipRef.current.id, error: err });
      if (mountedRef.current) showErrorToast("Couldn't update the 3D scene. Try again.", 'motion3d:patch');
    }
  }, [clientId, onPatch, projectId]);

  // Each patch writes a new content-addressed scene blob, so rapid edits (held arrow keys, nudges) coalesce into one write.
  const queueRef = useRef<{ ops: Scene3DPatchOp[]; scope: ApplyScope; timer: ReturnType<typeof setTimeout> | null }>({ ops: [], scope: 'single', timer: null });
  const flushPatches = useCallback(() => {
    const q = queueRef.current;
    if (q.timer !== null) { clearTimeout(q.timer); q.timer = null; }
    if (q.ops.length === 0) return Promise.resolve();
    const ops = q.ops, scope = q.scope;
    q.ops = [];
    return sendPatch(ops, scope);
  }, [sendPatch]);
  useEffect(() => () => { void flushPatches(); }, [flushPatches]);

  const commitPatch = useCallback(async (ops: readonly Scene3DPatchOp[], nextAssets?: AssetPatchMap) => {
    if (trackLocked || ops.length === 0) return;
    if (nextAssets) { await flushPatches(); await sendPatch(ops, applyScope, nextAssets); return; }
    const q = queueRef.current;
    if (q.ops.length > 0 && q.scope !== applyScope) await flushPatches();
    q.scope = applyScope; q.ops.push(...ops);
    if (q.timer !== null) clearTimeout(q.timer);
    q.timer = setTimeout(() => { void flushPatches(); }, PATCH_COALESCE_MS);
  }, [applyScope, flushPatches, sendPatch, trackLocked]);

  const handleImportGlb = useCallback(async (nodeId: string) => {
    if (trackLocked) return;
    try {
      const picked = await studioMotion3dImportGlb({ project_id: projectId });
      if (!mountedRef.current || picked.canceled) return;
      const assetKey = `model_${picked.hash.slice(0, 8)}`;
      await commitPatch([{ op: 'set_node', nodeId, patch: { modelAssetKey: assetKey } }], { [assetKey]: { hash: picked.hash, ext: 'glb', bytes: picked.bytes } });
    } catch (err) {
      log.warn('3D model import failed', { clipId: clipRef.current.id, error: err });
      if (mountedRef.current) showErrorToast("Couldn't import that 3D model. Try again.", 'motion3d:glb');
    }
  }, [commitPatch, projectId, trackLocked]);

  const selectScope = (next: ApplyScope) => { if (next !== applyScope) { flushNow(); void flushPatches(); setScopeState({ clipId: clip.id, scope: next }); } };
  const onScopeKey = (ev: KeyboardEvent<HTMLDivElement>) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    ev.preventDefault();
    const next: ApplyScope = applyScope === 'single' ? 'all' : 'single';
    selectScope(next);
    ev.currentTarget.querySelector<HTMLButtonElement>(`[data-scope="${next}"]`)?.focus();
  };

  return (
    <div data-testid="timeline-scene3d-inspector" onBlurCapture={() => { flushNow(); void flushPatches(); }}
      onKeyDownCapture={(ev) => { if (ev.key === 'Escape') cancelNow(); }} className="flex flex-col gap-3 p-3 type-caption">
      {onOpenScene && (
        <button type="button" onClick={() => onOpenScene(clip)}
          className="inline-flex h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-sm border border-border bg-card px-2.5 type-button text-foreground transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span>Open 3D scene</span>
          <span aria-hidden="true" className="inline-flex text-muted-foreground"><Icon icon={OpenSceneGlyph} size="xsm" color="inherit" /></span>
        </button>
      )}
      {(sourceInMs > 0 || hasSharedPeers) && (
        <dl data-testid="motion-source-facts" className="flex flex-wrap items-center gap-1.5 type-micro text-muted-foreground">
          {sourceInMs > 0 && <div className="flex items-center gap-1 rounded-sm border border-border/60 bg-muted/40 px-2 py-1"><dt>Source in:</dt><dd className="font-medium text-foreground tabular-nums">{(sourceInMs / 1000).toFixed(2)}s</dd></div>}
          {hasSharedPeers && <div className="flex items-center gap-1 rounded-sm border border-border/60 bg-muted/40 px-2 py-1"><dt>Shared source:</dt><dd className="font-medium text-foreground tabular-nums">{peers.length} placements{lockedPeerCount > 0 ? ` (${lockedPeerCount} locked)` : ''}</dd></div>}
        </dl>
      )}
      {hasSharedPeers && (
        <div role="radiogroup" aria-label="Apply scene edits to" data-testid="motion-apply-scope" onKeyDown={onScopeKey}
          className="grid h-7 grid-cols-2 gap-0.5 rounded-sm border border-border bg-muted/60 p-0.5">
          {([['single', 'This placement'], ['all', `All ${peers.length} placements`]] as const).map(([id, label]) => {
            const checked = applyScope === id;
            return (
              <button key={id} type="button" role="radio" aria-checked={checked} tabIndex={checked ? 0 : -1} data-scope={id} onClick={() => selectScope(id)}
                className={`h-6 cursor-pointer truncate rounded-compact-control border px-2 type-micro transition-colors duration-(--duration-fast) outline-none focus-visible:ring-1 focus-visible:ring-ring ${
                  checked ? 'border-border-strong bg-card font-medium text-foreground' : 'border-transparent text-muted-foreground interactive-surface hover:text-foreground'
                }`}>{label}</button>
            );
          })}
        </div>
      )}
      {clip.paramDefs.length > 0 && (
        <section aria-labelledby={`${fieldId}-params`} className="flex flex-col gap-2">
          <h3 id={`${fieldId}-params`} className="font-semibold text-foreground">Properties</h3>
          {clip.paramDefs.map((def) => {
            const id = `${fieldId}-${def.key}`;
            const row = def.type === 'bool' || def.type === 'enum' || def.type === 'number';
            return (
              <div key={def.key} data-motion-param-row={def.key} className={`grid gap-1 ${row ? 'grid-cols-2 items-center gap-x-2' : ''}`}>
                <label htmlFor={id} className="min-w-0 break-words text-muted-foreground">{def.label}</label>
                <MotionParamField id={id} def={def} value={values[def.key]} imageAssets={imageAssets} brandColors={brand.colors ?? {}} fontFamilies={fontFamilies} onChange={setParamValue} />
              </div>
            );
          })}
        </section>
      )}
      {scene ? (
        <>
          <Scene3DCameraLightSection scene={scene} timeline={timeline} disabled={trackLocked} onPatch={(ops) => { void commitPatch(ops); }} />
          <Scene3DNodeMaterialSection scene={scene} clipAssets={clip.assets} assets={assets} selectedNodeId={activeNodeId} disabled={trackLocked}
            onSelectNode={setSelectedNodeId} onPatch={(ops, nextAssets) => { void commitPatch(ops, nextAssets); }} onImportGlb={(nodeId) => { void handleImportGlb(nodeId); }} />
        </>
      ) : <p className="text-muted-foreground">Loading 3D scene properties.</p>}
      {onCompose && (
        <div className="border-t border-border pt-3">
          <button type="button" aria-label="Ask agent to change this" onClick={() => onCompose(buildAskAgentMotionPrompt(clip, peers))}
            className="inline-flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-sm border border-border bg-card px-2.5 type-button text-foreground transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span aria-hidden="true" className="inline-flex text-muted-foreground"><Icon icon={FeedbackGlyph} size="xsm" color="inherit" /></span>
            <span>Ask agent to change this</span>
          </button>
        </div>
      )}
    </div>
  );
}
