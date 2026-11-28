import { useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import type { Fps, MotionClip } from 'exec-video/model';
import {
  MAX_SCENE3D_CUES, MAX_SCENE3D_KEYFRAMES, SCENE3D_TICKS, evaluateScene3DAtTime,
  type Scene3D, type Scene3DChannel, type Scene3DPatchOp,
} from 'exec-video/scene3d';
import { IconAction } from '../../../../components/IconAction.js';
import { AddKeyframeGlyph, ForgetGlyph, PinGlyph } from '../../../../components/icons/index.js';
import { sourceFrameForPlacement } from '../model/imported-composition.js';
import { frameToTick, tickToFrame } from '../model/scene3d-ui.js';
import { formatTimecode } from '../model/time-format.js';

export interface Scene3DTimelineLanesProps {
  readonly clip: MotionClip; readonly peers: readonly MotionClip[]; readonly scene: Scene3D | null;
  readonly fps: Fps; readonly durationF: number; readonly frame: number; readonly editable: boolean;
  readonly busy?: boolean | undefined; readonly selectedNodeId?: string | null | undefined;
  readonly onSeek: (frame: number) => void; readonly onPatch: (ops: readonly Scene3DPatchOp[]) => void;
}

const GRID_COLS: CSSProperties = { gridTemplateColumns: '11rem minmax(0, 1fr)' };
const BTN = 'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-sm px-2 type-caption font-medium text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40';
const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-ring';

function channelLabel(scene: Scene3D, ch: Scene3DChannel): string {
  const owner = ch.targetKind === 'camera' ? 'Camera'
    : ch.targetKind === 'node' ? (scene.nodes.find((n) => n.id === ch.targetId)?.name ?? ch.targetId)
      : ch.targetKind === 'light' ? (scene.lights.find((l) => l.id === ch.targetId)?.name ?? ch.targetId)
        : (scene.materials.find((m) => m.id === ch.targetId)?.name ?? ch.targetId);
  return `${owner} - ${ch.property}`;
}

function nextCueMeta(scene: Scene3D): { id: string; name: string } {
  const taken = new Set([...scene.nodes, ...scene.lights, ...scene.materials, ...scene.channels, ...(scene.cues ?? [])].map((x) => x.id));
  let n = (scene.cues?.length ?? 0) + 1;
  while (taken.has(`cue_${n}`)) n += 1;
  return { id: `cue_${n}`, name: `Cue ${n}` };
}

export function Scene3DTimelineLanes({
  clip, peers, scene, fps, durationF, frame, editable, busy = false, selectedNodeId, onSeek, onPatch,
}: Scene3DTimelineLanesProps) {
  const [selectedKf, setSelectedKf] = useState<{ channelId: string; at: number } | null>(null);
  const maxFrame = Math.max(0, durationF - 1);
  const playheadF = Math.min(maxFrame, Math.max(0, frame));
  const durationMs = scene?.durationMs ?? Math.max(100, (durationF * 1000) / fps);
  const currentTick = frameToTick(playheadF, durationMs, fps);
  const canEdit = editable && !busy && scene !== null;
  const targetNode = scene?.nodes.find((n) => n.id === selectedNodeId) ?? scene?.nodes[0];
  const tickPct = (tick: number) => `${(Math.min(SCENE3D_TICKS, Math.max(0, tick)) / SCENE3D_TICKS) * 100}%`;
  const framePct = (f: number) => `${(Math.min(durationF, Math.max(0, f)) / Math.max(1, durationF)) * 100}%`;

  const upsertPosKf = (targetKind: 'camera' | 'node', targetId: string) => {
    if (!canEdit || !scene) return;
    const ch = scene.channels.find((c) => c.targetKind === targetKind && c.targetId === targetId && c.property === 'position');
    if (ch && ch.keyframes.length >= MAX_SCENE3D_KEYFRAMES && !ch.keyframes.some((k) => k.at === currentTick)) return;
    const state = evaluateScene3DAtTime(scene, { sourceTimeMs: (currentTick / SCENE3D_TICKS) * scene.durationMs, params: clip.params });
    const value = targetKind === 'camera' ? state.camera.position : (state.nodes.find((n) => n.id === targetId)?.position ?? targetNode!.position);
    onPatch([{ op: 'upsert_keyframe', targetKind, targetId, property: 'position', at: currentTick, ease: 'ease-in-out', value }]);
  };
  const addCue = () => {
    if (!canEdit || !scene || (scene.cues?.length ?? 0) >= MAX_SCENE3D_CUES) return;
    const { id, name } = nextCueMeta(scene);
    onPatch([{ op: 'upsert_cue', id, name, atTick: currentTick }]);
  };
  const deleteKf = (channelId: string, at: number) => {
    if (!canEdit) return;
    if (selectedKf?.channelId === channelId && selectedKf.at === at) setSelectedKf(null);
    onPatch([{ op: 'delete_keyframe', channelId, at }]);
  };
  const handlePinKey = (event: KeyboardEvent<HTMLButtonElement>, ch: Scene3DChannel, index: number, at: number) => {
    if (!canEdit) return;
    if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault(); event.stopPropagation(); deleteKf(ch.id, at); return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault(); event.stopPropagation();
    const minAt = index > 0 ? ch.keyframes[index - 1]!.at + 1 : 0;
    const maxAt = index < ch.keyframes.length - 1 ? ch.keyframes[index + 1]!.at - 1 : SCENE3D_TICKS;
    const toAt = Math.min(maxAt, Math.max(minAt, at + (event.key === 'ArrowRight' ? 100 : -100)));
    if (toAt === at) return;
    setSelectedKf({ channelId: ch.id, at: toAt });
    onSeek(tickToFrame(toAt, durationMs, fps));
    onPatch([{ op: 'move_keyframe', channelId: ch.id, fromAt: at, toAt }]);
  };

  return (
    <section aria-label="3D scene timeline" className="flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas-floor">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1 border-b border-border bg-canvas-panel px-3 py-1">
        <button type="button" data-testid="scene3d-add-camera-keyframe" disabled={!canEdit} onClick={() => upsertPosKf('camera', 'camera')} className={BTN}>
          <Icon icon={AddKeyframeGlyph} size="xsm" color="inherit" /> Add camera keyframe
        </button>
        <button type="button" data-testid="scene3d-add-object-keyframe" disabled={!canEdit || !targetNode} onClick={() => targetNode && upsertPosKf('node', targetNode.id)} className={BTN}>
          <Icon icon={AddKeyframeGlyph} size="xsm" color="inherit" /> Add object keyframe
        </button>
        <button type="button" data-testid="scene3d-add-cue" disabled={!canEdit || (scene?.cues?.length ?? 0) >= MAX_SCENE3D_CUES} onClick={addCue} className={BTN}>
          <Icon icon={PinGlyph} size="xsm" color="inherit" /> Add cue
        </button>
        {selectedKf && (
          <button type="button" data-testid="scene3d-delete-keyframe" disabled={!canEdit}
            onClick={() => deleteKf(selectedKf.channelId, selectedKf.at)} className={`${BTN} ml-auto hover:text-danger`}>
            <Icon icon={ForgetGlyph} size="xsm" color="inherit" /> Delete keyframe
          </button>
        )}
      </div>
      <div className="quiet-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div style={GRID_COLS} className="relative grid">
          <div className="flex h-7 items-center border-r border-b border-border bg-canvas-panel px-3 type-micro font-semibold text-muted-foreground">Channels</div>
          <div className="relative h-7 border-b border-border bg-canvas-panel select-none">
            <span aria-hidden className="pointer-events-none absolute top-1.5 left-1.5 type-micro tabular-nums text-muted-foreground">{formatTimecode(0, fps)}</span>
            <span aria-hidden className="pointer-events-none absolute top-1.5 right-1.5 type-micro tabular-nums text-muted-foreground">{formatTimecode(durationF, fps)}</span>
            <input type="range" min={0} max={maxFrame} value={playheadF} aria-label="3D scene playhead" aria-valuetext={formatTimecode(playheadF, fps)}
              onChange={(e) => onSeek(e.currentTarget.valueAsNumber)} className="peer absolute inset-0 z-10 m-0 size-full cursor-ew-resize opacity-0" />
            <div aria-hidden style={{ left: tickPct(currentTick) }} className="pointer-events-none absolute inset-y-0 z-20 w-px bg-primary">
              <span className="absolute bottom-0.5 size-2 -translate-x-1/2 rotate-45 bg-primary" />
            </div>
          </div>
          {!scene ? (
            <p className="col-span-2 px-3 py-2 type-micro text-muted-foreground">Loading 3D scene channels…</p>
          ) : (
            <>
              {scene.channels.length === 0 && <p className="col-span-2 border-b border-border/60 px-3 py-2 type-micro text-muted-foreground">No keyframes yet. Add a camera or object keyframe at the playhead.</p>}
              {scene.channels.map((ch) => {
                const label = channelLabel(scene, ch);
                const targetAt = (selectedKf?.channelId === ch.id ? ch.keyframes.find((k) => k.at === selectedKf.at) : undefined)?.at
                  ?? ch.keyframes.find((k) => k.at === currentTick)?.at ?? ch.keyframes.at(-1)?.at;
                return (
                  <div key={ch.id} className="contents">
                    <div className="flex h-7 min-w-0 items-center justify-between gap-1 border-r border-b border-border/60 bg-canvas-panel px-2.5">
                      <span title={label} className="truncate type-micro text-foreground">{label}</span>
                      {targetAt !== undefined && <IconAction size="compact" tone="danger" icon={ForgetGlyph} label={`Delete ${label} keyframe`} disabled={!canEdit} onClick={() => deleteKf(ch.id, targetAt)} />}
                    </div>
                    <div className="relative h-7 border-b border-border/60">
                      {ch.keyframes.map((kf, idx) => {
                        const kfFrame = tickToFrame(kf.at, durationMs, fps);
                        const active = selectedKf?.channelId === ch.id && selectedKf.at === kf.at;
                        const pinLabel = `${label} keyframe at ${formatTimecode(kfFrame, fps)}`;
                        return (
                          <Tooltip key={kf.at} content={pinLabel} hasHoverIndication={false}>
                            <button type="button" aria-label={pinLabel} aria-pressed={active} data-testid={`scene3d-kf-${ch.id}-${kf.at}`}
                              style={{ left: `clamp(10px, ${tickPct(kf.at)}, calc(100% - 10px))` }}
                              onClick={() => { setSelectedKf({ channelId: ch.id, at: kf.at }); onSeek(kfFrame); }}
                              onKeyDown={(e) => handlePinKey(e, ch, idx, kf.at)}
                              className={`group absolute top-0.5 grid size-6 -translate-x-1/2 cursor-pointer place-items-center rounded-compact-control ${active ? 'z-20' : 'z-10'} ${FOCUS}`}>
                              <span aria-hidden className={`size-2 rotate-45 border ${active ? 'border-primary bg-primary' : 'border-muted-foreground bg-canvas-floor group-hover:border-primary'}`} />
                            </button>
                          </Tooltip>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
              <div className="flex h-7 items-center border-r border-b border-border/60 bg-canvas-panel px-3 type-micro text-muted-foreground">Cues</div>
              <div className="relative h-7 border-b border-border/60">
                {(scene.cues ?? []).map((cue) => (
                  <button key={cue.id} type="button" aria-label={`Cue ${cue.name}`} data-testid={`scene3d-cue-${cue.id}`}
                    style={{ left: `clamp(16px, ${tickPct(cue.atTick)}, calc(100% - 16px))` }} onClick={() => onSeek(tickToFrame(cue.atTick, durationMs, fps))}
                    onKeyDown={(e) => { if (canEdit && (e.key === 'Backspace' || e.key === 'Delete')) { e.preventDefault(); onPatch([{ op: 'delete_cue', id: cue.id }]); } }}
                    className={`absolute top-1 -translate-x-1/2 cursor-pointer rounded-pill border border-border-strong bg-muted px-1.5 py-0.5 type-micro text-foreground interactive-surface ${FOCUS}`}>{cue.name}</button>
                ))}
              </div>
              {peers.length > 1 && (
                <>
                  <h3 className="col-span-2 border-b border-border bg-canvas-panel px-3 py-1 type-micro font-medium text-muted-foreground">Placements</h3>
                  {peers.map((peer) => {
                    const startF = Math.min(maxFrame, sourceFrameForPlacement(peer, fps)), endF = Math.min(durationF, startF + peer.dur), name = peer.name || 'Placement';
                    return (
                      <div key={peer.id} className="contents">
                        <div title={name} className="flex h-6 min-w-0 items-center truncate border-r border-b border-border/60 bg-canvas-panel px-3 type-micro text-muted-foreground">{name}</div>
                        <div className="relative h-6 border-b border-border/60">
                          <button type="button" data-source-placement={peer.id} aria-label={`Seek to ${name}`} aria-current={peer.id === clip.id || undefined}
                            style={{ left: framePct(startF), width: framePct(endF - startF) }} onClick={() => onSeek(startF)}
                            className={`absolute inset-y-1 min-w-1 cursor-pointer rounded-sm border ${peer.id === clip.id ? 'border-primary/60 bg-primary/20' : 'border-border-strong bg-muted'} ${FOCUS}`} />
                        </div>
                      </div>
                    );
                  })}
                </>
              )}
            </>
          )}
          <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 left-44">
            <span style={{ left: tickPct(currentTick) }} className="absolute inset-y-0 w-px bg-primary/80" />
          </div>
        </div>
      </div>
    </section>
  );
}
