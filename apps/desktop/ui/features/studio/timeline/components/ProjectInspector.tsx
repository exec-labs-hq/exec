import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import type { Fps, TimelineSettings } from 'exec-video/model';
import { CheckGlyph, ComputerGlyph } from '../../../../components/icons/index.js';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { FPS_OPTIONS, PROJECT_SIZE_PRESETS } from '../model/inspector-options.js';
import { recallTimelineState, rememberTimelineState } from '../model/timeline-state.js';
import { InspectorHeading } from './InspectorHeading.js';
import { INSPECTOR_FIELD } from './inspector-classes.js';

export interface ProjectInspectorProps {
  readonly projectId: string;
  readonly settings: TimelineSettings;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
}

function clampEvenDimension(raw: number, fallback: number): number {
  if (!Number.isFinite(raw)) return fallback;
  const clamped = Math.max(240, Math.min(3840, Math.round(raw)));
  return clamped % 2 === 0 ? clamped : clamped - 1;
}

export function ProjectInspector({ projectId, settings, onDispatchOps }: ProjectInspectorProps) {
  const [pendingFps, setPendingFps] = useState<Fps | null>(null);
  const widthRef = useRef<HTMLInputElement | null>(null);
  const heightRef = useRef<HTMLInputElement | null>(null);
  const sizeRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const fpsRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const latestRef = useRef({ settings, onDispatchOps });
  latestRef.current = { settings, onDispatchOps };

  useEffect(() => {
    if (widthRef.current) widthRef.current.value = String(settings.width);
    if (heightRef.current) heightRef.current.value = String(settings.height);
  }, [settings.width, settings.height]);

  useEffect(() => {
    const wEl = widthRef.current;
    const hEl = heightRef.current;
    const commitSize = () => {
      const cur = latestRef.current;
      const w = clampEvenDimension(Number(wEl?.value), cur.settings.width);
      const h = clampEvenDimension(Number(hEl?.value), cur.settings.height);
      if (wEl) wEl.value = String(w);
      if (hEl) hEl.value = String(h);
      if (w !== cur.settings.width || h !== cur.settings.height) {
        cur.onDispatchOps([{ op: 'settings', width: w, height: h }]);
      }
    };
    wEl?.addEventListener('change', commitSize);
    hEl?.addEventListener('change', commitSize);
    return () => {
      wEl?.removeEventListener('change', commitSize);
      hEl?.removeEventListener('change', commitSize);
    };
  }, []);

  const handleSelectFps = (nextFps: Fps) => {
    if (nextFps === settings.fps) {
      setPendingFps(null);
      return;
    }
    const confirmed = recallTimelineState(projectId)?.fpsRoundingConfirmed ?? false;
    if (confirmed) {
      onDispatchOps([{ op: 'settings', fps: nextFps }]);
    } else {
      setPendingFps(nextFps);
    }
  };

  const confirmFpsChange = () => {
    if (pendingFps === null) return;
    const target = pendingFps;
    rememberTimelineState(projectId, { fpsRoundingConfirmed: true });
    setPendingFps(null);
    onDispatchOps([{ op: 'settings', fps: target }]);
  };
  const cancelFpsChange = () => {
    setPendingFps(null);
    fpsRefs.current[FPS_OPTIONS.indexOf(settings.fps)]?.focus();
  };

  const activePresetId = `${settings.width}x${settings.height}`;
  const activePresetIdx = PROJECT_SIZE_PRESETS.findIndex((p) => p.id === activePresetId);

  return (
    <div data-testid="timeline-project-inspector" className="flex flex-col gap-3 p-3 type-caption text-foreground">
      <InspectorHeading icon={ComputerGlyph} title="Project settings" detail={`${settings.width} × ${settings.height} - ${settings.fps} fps`} />
      <div className="flex flex-col gap-2 border-t border-border pt-2.5">
        <h3 className="font-semibold">Frame size</h3>
        <div role="radiogroup" aria-label="Frame size" className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-rows">
          {PROJECT_SIZE_PRESETS.map((preset, idx) => {
            const active = activePresetId === preset.id;
            return (
              <button key={preset.id} ref={(el) => { sizeRefs.current[idx] = el; }} type="button" role="radio"
                data-size-preset={preset.id} aria-checked={active} tabIndex={active || (activePresetIdx < 0 && idx === 0) ? 0 : -1}
                onClick={() => onDispatchOps([{ op: 'settings', width: preset.width, height: preset.height }])}
                onKeyDown={(ev) => {
                  if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) return;
                  ev.preventDefault();
                  const len = PROJECT_SIZE_PRESETS.length;
                  const nextIdx = ev.key === 'Home' ? 0 : ev.key === 'End' ? len - 1 : (idx + (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft' ? -1 : 1) + len) % len;
                  const next = PROJECT_SIZE_PRESETS[nextIdx];
                  if (!next) return;
                  onDispatchOps([{ op: 'settings', width: next.width, height: next.height }]);
                  sizeRefs.current[nextIdx]?.focus();
                }}
                className={`flex min-h-7 w-full cursor-pointer items-center justify-between gap-1.5 px-2.5 py-1.5 text-left transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                  active ? 'bg-primary/10 font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'
                }`}>
                <span>{preset.label}</span>
                {active && <span aria-hidden="true" className="inline-flex shrink-0 text-primary"><Icon icon={CheckGlyph} size="xsm" color="inherit" /></span>}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <label className="flex min-w-0 flex-col gap-1 text-muted-foreground">
          <span>Width</span>
          <input ref={widthRef} type="number" aria-label="Project width" min={240} max={3840} step={2}
            defaultValue={settings.width} className={`${INSPECTOR_FIELD} h-7 tabular-nums`} />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-muted-foreground">
          <span>Height</span>
          <input ref={heightRef} type="number" aria-label="Project height" min={240} max={3840} step={2}
            defaultValue={settings.height} className={`${INSPECTOR_FIELD} h-7 tabular-nums`} />
        </label>
      </div>

      <div className="flex flex-col gap-2 border-t border-border pt-2.5">
        <h3 className="font-semibold">Frame rate</h3>
        <div role="radiogroup" aria-label="Frame rate" className="grid grid-cols-4 gap-1">
          {FPS_OPTIONS.map((rate, idx) => {
            const active = settings.fps === rate;
            return (
              <button key={rate} ref={(el) => { fpsRefs.current[idx] = el; }} type="button" role="radio"
                data-fps-option={String(rate)} aria-checked={active} tabIndex={active ? 0 : -1}
                onClick={() => handleSelectFps(rate)}
                onKeyDown={(ev) => {
                  if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) return;
                  ev.preventDefault();
                  const len = FPS_OPTIONS.length;
                  const nextIdx = ev.key === 'Home' ? 0 : ev.key === 'End' ? len - 1 : (idx + (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft' ? -1 : 1) + len) % len;
                  const next = FPS_OPTIONS[nextIdx];
                  if (!next) return;
                  handleSelectFps(next);
                  fpsRefs.current[nextIdx]?.focus();
                }}
                className={`h-7 cursor-pointer rounded-compact-control border text-center type-button tabular-nums transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  active ? 'border-primary/40 bg-primary/10 font-medium text-primary' : 'border-border bg-control text-muted-foreground hover:text-foreground'
                }`}>
                {rate}
              </button>
            );
          })}
        </div>
        {pendingFps !== null && (
          <div role="region" aria-label="Confirm frame rate change" className="flex flex-col gap-1.5 rounded-sm border border-border bg-card/60 p-2"
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.stopPropagation();
              cancelFpsChange();
            }}>
            <p className="type-hint normal-case tracking-normal text-muted-foreground">Clip timing may be rounded.</p>
            <div className="flex flex-wrap items-center justify-end gap-1">
              <Button label="Cancel frame rate change" aria-label="Cancel frame rate change" variant="ghost" size="sm" onClick={cancelFpsChange}>
                <span className="type-button">Cancel</span>
              </Button>
              <Button label="Confirm frame rate change" aria-label="Confirm frame rate change" variant="primary" size="sm" onClick={confirmFpsChange}>
                <span className="type-button">Use {pendingFps} fps</span>
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
