import { useCallback, useId, useMemo, useState, type KeyboardEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { Editor } from '@exec-studio/core/editor';
import type { ProjectDoc } from '@exec-studio/sync';
import type { Fps, MotionClip } from 'exec-video/model';
import { FeedbackGlyph, OpenSceneGlyph } from '../../../../components/icons/index.js';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { canOpenComposition } from '../model/imported-composition.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import { buildAskAgentMotionPrompt, extractProjectBrand, extractProjectFontFamilies } from '../model/motion-prompt.js';
import { useDebouncedMotionParams } from '../runtime/useDebouncedMotionParams.js';
import { MotionBeatNavigator } from './MotionBeatNavigator.js';
import { MotionParamField } from './MotionParamField.js';
type ApplyScope = 'single' | 'all';

export interface MotionInspectorProps {
  readonly clip: MotionClip;
  readonly sharedPeers?: readonly MotionClip[] | undefined;
  /** Placements in the same source group on locked tracks, left out of shared edits. */
  readonly lockedPeerCount?: number | undefined;
  readonly fps?: Fps | undefined;
  readonly currentFrame?: number | undefined;
  readonly project?: ProjectDoc | null | undefined;
  readonly editor?: Editor | null | undefined;
  readonly assets?: readonly TimelineAssetItem[] | undefined;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
  readonly onOpenScene?: ((clip: MotionClip) => void) | undefined;
  readonly onCompose?: ((prompt: string) => void) | undefined;
  readonly showBeats?: boolean | undefined;
  readonly onSeek?: ((frame: number) => void) | undefined;
}

export function MotionInspector({
  clip, sharedPeers, lockedPeerCount = 0, fps = 30, currentFrame, project = null, editor = null, assets = [],
  onDispatchOps, onCompose, onOpenScene, onSeek, showBeats = true,
}: MotionInspectorProps) {
  const peers = useMemo(() => (sharedPeers && sharedPeers.length > 0 ? sharedPeers : [clip]), [sharedPeers, clip]);
  const hasSharedPeers = peers.length > 1;
  const [scopeState, setScopeState] = useState<{ clipId: string; scope: ApplyScope }>({ clipId: clip.id, scope: 'single' });
  const applyScope: ApplyScope = scopeState.clipId === clip.id && hasSharedPeers ? scopeState.scope : 'single';

  const dispatchScopedOps = useCallback((ops: readonly TimelineEditOp[]) => {
    if (applyScope !== 'all' || !hasSharedPeers) {
      onDispatchOps(ops);
      return;
    }
    const fanned: TimelineEditOp[] = [];
    for (const op of ops) {
      if (op.op === 'set' && op.id === clip.id && op.patch.params) {
        for (const peer of peers) fanned.push({ op: 'set', id: peer.id, patch: { params: { ...op.patch.params } } });
      } else {
        fanned.push(op);
      }
    }
    onDispatchOps(fanned);
  }, [applyScope, clip.id, hasSharedPeers, onDispatchOps, peers]);

  const { values, setParamValue, flushNow, cancelNow } = useDebouncedMotionParams(clip, dispatchScopedOps);
  const brand = useMemo(() => extractProjectBrand(project, editor), [project, editor]);
  const fontFamilies = useMemo(() => extractProjectFontFamilies(project, editor), [project, editor]);
  const imageAssets = useMemo(() => assets.filter((a) => a.mediaKind === 'image'), [assets]);
  const fieldId = useId();
  const definitions = clip.scene && clip.blockId === 'agent-relay' ? clip.paramDefs.filter(({ key }) => key !== 'phase') : clip.paramDefs;
  const sourceInMs = clip.inMs ?? 0;

  const selectScope = (next: ApplyScope) => {
    if (next === applyScope) return;
    flushNow();
    setScopeState({ clipId: clip.id, scope: next });
  };

  const handleScopeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next: ApplyScope = applyScope === 'single' ? 'all' : 'single';
    selectScope(next);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-scope="${next}"]`)?.focus();
  };
  return (
    <div
      data-testid="timeline-motion-inspector"
      onBlurCapture={() => flushNow()}
      onKeyDownCapture={(ev) => { if (ev.key === 'Escape') cancelNow(); }}
      className="flex flex-col gap-3 p-3 type-caption"
    >
      {canOpenComposition(clip) && onOpenScene && (
        <button
          type="button"
          onClick={() => onOpenScene(clip)}
          className="inline-flex h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-sm border border-border bg-card px-2.5 type-button text-foreground transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span>{clip.scene ? 'Open scene' : 'Open composition'}</span>
          <span aria-hidden="true" className="inline-flex text-muted-foreground">
            <Icon icon={OpenSceneGlyph} size="xsm" color="inherit" />
          </span>
        </button>
      )}
      {(sourceInMs > 0 || hasSharedPeers) && (
        <dl data-testid="motion-source-facts" className="flex flex-wrap items-center gap-1.5 type-micro text-muted-foreground">
          {sourceInMs > 0 && (
            <div className="flex items-center gap-1 rounded-sm border border-border/60 bg-muted/40 px-2 py-1">
              <dt>Source in:</dt>
              <dd className="font-medium text-foreground tabular-nums">{(sourceInMs / 1000).toFixed(2)}s</dd>
            </div>
          )}
          {hasSharedPeers && (
            <div className="flex items-center gap-1 rounded-sm border border-border/60 bg-muted/40 px-2 py-1">
              <dt>Shared source:</dt>
              <dd className="font-medium text-foreground tabular-nums">{peers.length} placements{lockedPeerCount > 0 ? ` (${lockedPeerCount} locked, not edited)` : ''}</dd>
            </div>
          )}
        </dl>
      )}
      {definitions.length === 0 ? (!clip.scene && <p className="text-muted-foreground">This clip has no editable properties.</p>) : (
        <section aria-labelledby={`${fieldId}-title`} className="flex flex-col gap-2.5">
          <h3 id={`${fieldId}-title`} className="font-semibold text-foreground">Properties</h3>
          {hasSharedPeers && (
            <div
              role="radiogroup"
              aria-label="Apply property edits to"
              data-testid="motion-apply-scope"
              onKeyDown={handleScopeKeyDown}
              className="grid h-7 grid-cols-2 gap-0.5 rounded-sm border border-border bg-muted/60 p-0.5"
            >
              {([{ id: 'single', label: 'This placement' }, { id: 'all', label: `All ${peers.length} placements` }] as const).map(({ id, label }) => {
                const checked = applyScope === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    tabIndex={checked ? 0 : -1}
                    data-scope={id}
                    onClick={() => selectScope(id)}
                    className={`h-6 cursor-pointer truncate rounded-compact-control px-2 type-micro transition-colors duration-(--duration-fast) outline-none focus-visible:ring-1 focus-visible:ring-ring ${
                      checked
                        ? 'border border-border-strong bg-card font-medium text-foreground'
                        : 'border border-transparent text-muted-foreground interactive-surface hover:text-foreground'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
          {definitions.map((def) => {
            const id = `${fieldId}-${def.key}`;
            const row = def.type === 'bool' || def.type === 'enum' || def.type === 'number';
            return (
              <div
                key={def.key}
                data-motion-param-row={def.key}
                className={`grid gap-1 ${row ? 'grid-cols-2 items-center gap-x-2' : ''}`}
              >
                <label htmlFor={id} className="min-w-0 break-words text-muted-foreground">{def.label}</label>
                <MotionParamField
                  id={id} def={def} value={values[def.key]} imageAssets={imageAssets}
                  brandColors={brand.colors ?? {}} fontFamilies={fontFamilies} onChange={setParamValue}
                />
              </div>
            );
          })}
        </section>
      )}
      {showBeats && clip.beats && clip.beats.length > 0 && (
        <MotionBeatNavigator clip={clip} fps={fps} currentFrame={currentFrame} onSeek={onSeek} />
      )}

      {onCompose && (
        <div className="border-t border-border pt-3">
          <button
            type="button"
            aria-label="Ask agent to change this"
            onClick={() => onCompose(buildAskAgentMotionPrompt(clip, peers))}
            className="inline-flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-sm border border-border bg-card px-2.5 type-button text-foreground transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span aria-hidden="true" className="inline-flex text-muted-foreground">
              <Icon icon={FeedbackGlyph} size="xsm" color="inherit" />
            </span>
            <span>Ask agent to change this</span>
          </button>
        </div>
      )}
    </div>
  );
}
