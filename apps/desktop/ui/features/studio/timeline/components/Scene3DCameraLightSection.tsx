import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { isCssColor, type Timeline } from 'exec-video/model';
import type { Scene3D, Scene3DPatchOp, Vec3 } from 'exec-video/scene3d';
import { SemanticToken } from '../../../../components/SemanticToken.js';
import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import { showErrorToast } from '../../../../components/toast.js';
import { sceneClamp } from '../model/scene-edit.js';
import { buildScene3DAudioBinding, isScene3DAudioMissing, listTimelineAudioPlacements } from '../model/scene3d-ui.js';
import { INSPECTOR_FIELD } from './inspector-classes.js';

const AXES = ['X', 'Y', 'Z'] as const;

function useCommittedInput(rendered: string, onRawCommit: (raw: string, el: HTMLInputElement) => void) {
  const inputRef = useRef<HTMLInputElement>(null);
  const committedRef = useRef(rendered);
  const cbRef = useRef(onRawCommit);
  cbRef.current = onRawCommit;
  useEffect(() => {
    committedRef.current = rendered;
    if (inputRef.current && document.activeElement !== inputRef.current) inputRef.current.value = rendered;
  }, [rendered]);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const handle = () => {
      if (el.value === committedRef.current || el.value.trim() === '') return;
      cbRef.current(el.value, el);
    };
    el.addEventListener('change', handle);
    return () => el.removeEventListener('change', handle);
  }, []);
  const onKeyDown = (ev: KeyboardEvent<HTMLInputElement>) => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.currentTarget.value = rendered; committedRef.current = rendered; ev.currentTarget.blur(); }
    else if (ev.key === 'Enter') { ev.preventDefault(); ev.currentTarget.blur(); }
  };
  return { inputRef, committedRef, onKeyDown };
}

export function Scene3DNumberInput({
  label, ariaLabel, value, min, max, step = 1, disabled = false, onCommit,
}: {
  readonly label: string; readonly ariaLabel: string; readonly value: number;
  readonly min: number; readonly max: number; readonly step?: number; readonly disabled?: boolean;
  readonly onCommit: (next: number) => void;
}) {
  const rendered = String(Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0);
  const { inputRef, committedRef, onKeyDown } = useCommittedInput(rendered, (raw, el) => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    const clamped = sceneClamp(parsed, min, max);
    committedRef.current = String(clamped);
    el.value = committedRef.current;
    if (clamped !== value) onCommit(clamped);
  });
  return (
    <label className="grid min-w-0 gap-1">
      <span className="truncate type-micro text-muted-foreground">{label}</span>
      <input ref={inputRef} type="number" aria-label={ariaLabel} defaultValue={rendered} min={min} max={max} step={step} disabled={disabled}
        onBlur={(ev) => { ev.currentTarget.dispatchEvent(new Event('change')); }} onKeyDown={onKeyDown}
        className={`${INSPECTOR_FIELD} h-7 w-full type-caption tabular-nums`} />
    </label>
  );
}

export function Scene3DColorInput({
  ariaLabel, value, disabled = false, onCommit,
}: { readonly ariaLabel: string; readonly value: string; readonly disabled?: boolean; readonly onCommit: (next: string) => void }) {
  const { inputRef, committedRef, onKeyDown } = useCommittedInput(value, (raw, el) => {
    const next = raw.trim();
    if (!isCssColor(next)) { el.value = value; showErrorToast('Enter a valid CSS color.', 'motion3d:color'); return; }
    committedRef.current = next;
    onCommit(next);
  });
  return (
    <div className="relative flex min-w-0 items-center">
      <span aria-hidden="true" style={{ backgroundColor: value }} className="pointer-events-none absolute left-2 size-3.5 rounded-compact-control border border-border-strong" />
      <input ref={inputRef} type="text" spellCheck={false} aria-label={ariaLabel} defaultValue={value} disabled={disabled}
        onBlur={(ev) => { ev.currentTarget.dispatchEvent(new Event('change')); }} onKeyDown={onKeyDown}
        className={`${INSPECTOR_FIELD} h-7 w-full pl-7 font-mono type-caption tabular-nums`} />
    </div>
  );
}

export function Scene3DVec3Fields({
  title, ariaPrefix, value, min = -10_000, max = 10_000, step = 0.1, disabled = false, onCommit,
}: {
  readonly title: string; readonly ariaPrefix: string; readonly value: Vec3;
  readonly min?: number; readonly max?: number; readonly step?: number; readonly disabled?: boolean;
  readonly onCommit: (next: Vec3) => void;
}) {
  return (
    <div className="grid gap-1">
      <span className="type-micro text-muted-foreground">{title}</span>
      <div className="grid grid-cols-3 gap-1.5">
        {AXES.map((axis, idx) => (
          <Scene3DNumberInput key={axis} label={axis} ariaLabel={`${ariaPrefix} ${axis}`} value={value[idx]!} min={min} max={max} step={step} disabled={disabled}
            onCommit={(n) => { const next: Vec3 = [value[0], value[1], value[2]]; next[idx] = n; onCommit(next); }} />
        ))}
      </div>
    </div>
  );
}

export function Scene3DCameraLightSection({
  scene, timeline, disabled = false, onPatch,
}: { readonly scene: Scene3D; readonly timeline: Timeline; readonly disabled?: boolean; readonly onPatch: (ops: readonly Scene3DPatchOp[]) => void }) {
  const { camera } = scene;
  const audioPlacements = useMemo(() => listTimelineAudioPlacements(timeline), [timeline]);
  const audioMissing = useMemo(() => isScene3DAudioMissing(timeline, scene.audioBinding), [scene.audioBinding, timeline]);
  const commitCamVec = (field: 'position' | 'target', next: Vec3) => {
    const other = field === 'position' ? camera.target : camera.position;
    if ((next[0] - other[0]) ** 2 + (next[1] - other[1]) ** 2 + (next[2] - other[2]) ** 2 <= 1e-9) {
      showErrorToast('Camera position and target must be different points.', 'motion3d:camera-vec');
      return;
    }
    onPatch([{ op: 'set_camera', patch: { [field]: next } }]);
  };
  const onKindKey = (ev: KeyboardEvent<HTMLDivElement>) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    ev.preventDefault();
    const next = camera.kind === 'perspective' ? 'orthographic' : 'perspective';
    onPatch([{ op: 'set_camera', patch: { kind: next, ...(next === 'orthographic' && camera.orthoHeight === undefined ? { orthoHeight: 5 } : {}) } }]);
    ev.currentTarget.querySelector<HTMLButtonElement>(`[data-cam-kind="${next}"]`)?.focus();
  };

  return (
    <div className="flex flex-col gap-3">
      <section aria-label="Camera" className="flex flex-col gap-2">
        <h3 className="font-semibold text-foreground">Camera</h3>
        <div role="radiogroup" aria-label="Camera projection" onKeyDown={onKindKey} className="grid h-7 grid-cols-2 gap-0.5 rounded-sm border border-border bg-muted/60 p-0.5">
          {([['perspective', 'Perspective'], ['orthographic', 'Orthographic']] as const).map(([id, label]) => {
            const active = camera.kind === id;
            return (
              <button key={id} type="button" role="radio" data-cam-kind={id} aria-checked={active} tabIndex={active ? 0 : -1} disabled={disabled}
                onClick={() => { if (!active) onPatch([{ op: 'set_camera', patch: { kind: id, ...(id === 'orthographic' && camera.orthoHeight === undefined ? { orthoHeight: 5 } : {}) } }]); }}
                className={`h-6 cursor-pointer truncate rounded-compact-control border px-2 type-micro transition-colors duration-(--duration-fast) outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 ${
                  active ? 'border-border-strong bg-card font-medium text-foreground' : 'border-transparent text-muted-foreground interactive-surface hover:text-foreground'
                }`}>{label}</button>
            );
          })}
        </div>
        <Scene3DVec3Fields title="Position" ariaPrefix="Camera position" value={camera.position} disabled={disabled} onCommit={(v) => commitCamVec('position', v)} />
        <Scene3DVec3Fields title="Target" ariaPrefix="Camera target" value={camera.target} disabled={disabled} onCommit={(v) => commitCamVec('target', v)} />
        {camera.kind === 'perspective'
          ? <Scene3DNumberInput label="FOV (deg)" ariaLabel="Camera FOV" value={camera.fovDeg} min={5} max={140} step={1} disabled={disabled} onCommit={(fovDeg) => onPatch([{ op: 'set_camera', patch: { fovDeg } }])} />
          : <Scene3DNumberInput label="Ortho height" ariaLabel="Ortho height" value={camera.orthoHeight ?? 5} min={0.1} max={1000} step={0.1} disabled={disabled} onCommit={(orthoHeight) => onPatch([{ op: 'set_camera', patch: { orthoHeight } }])} />}
      </section>

      <section aria-label="Lighting" className="flex flex-col gap-2 border-t border-border pt-3">
        <h3 className="font-semibold text-foreground">Lighting</h3>
        {scene.lights.length === 0 ? <p className="type-micro text-muted-foreground">No lights in scene.</p> : scene.lights.map((light) => (
          <div key={light.id} className="grid gap-1.5 rounded-sm border border-border/70 bg-card/40 p-2">
            <div className="flex items-center justify-between gap-2 type-micro">
              <span className="truncate font-medium text-foreground">{light.name}</span>
              <span className="shrink-0 capitalize text-muted-foreground">{light.kind}</span>
            </div>
            <div className="grid grid-cols-2 items-end gap-1.5">
              <Scene3DNumberInput label="Intensity" ariaLabel={`${light.name} intensity`} value={light.intensity} min={0} max={20} step={0.1} disabled={disabled}
                onCommit={(intensity) => onPatch([{ op: 'set_light', lightId: light.id, patch: { intensity } }])} />
              <div className="grid min-w-0 gap-1">
                <span className="truncate type-micro text-muted-foreground">Color</span>
                <Scene3DColorInput ariaLabel={`${light.name} color`} value={light.color} disabled={disabled} onCommit={(color) => onPatch([{ op: 'set_light', lightId: light.id, patch: { color } }])} />
              </div>
            </div>
          </div>
        ))}
      </section>

      <section aria-label="Audio sync" className="flex flex-col gap-2 border-t border-border pt-3">
        <label className="grid gap-1">
          <span className="font-semibold text-foreground">Audio sync</span>
          <div className="relative min-w-0">
            <select aria-label="Audio sync" value={scene.audioBinding?.clipId ?? ''} disabled={disabled}
              onChange={(ev) => onPatch([{ op: 'set_audio_binding', binding: buildScene3DAudioBinding(scene, ev.currentTarget.value) }])}
              className={`${INSPECTOR_FIELD} h-7 w-full appearance-none pr-6 type-caption`}>
              <option value="">None</option>
              {audioPlacements.map((p) => <option key={p.clipId} value={p.clipId}>{p.label}</option>)}
              {audioMissing && scene.audioBinding && <option value={scene.audioBinding.clipId}>Missing ({scene.audioBinding.clipId})</option>}
            </select>
            <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-1.5 inline-flex -translate-y-1/2 text-muted-foreground"><Icon icon={ChevronDownGlyph} size="xsm" color="inherit" /></span>
          </div>
        </label>
        {audioMissing && <SemanticToken tone="warning" label="Soundtrack clip missing - relink before export" />}
      </section>
    </div>
  );
}
