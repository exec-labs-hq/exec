import { useEffect, useRef, useState } from 'react';
import type { Fps, TimelineSettings } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { FPS_OPTIONS, PROJECT_SIZE_PRESETS } from '../model/inspector-options.js';
import { recallTimelineState, rememberTimelineState } from '../model/timeline-state.js';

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

  const activePresetId = `${settings.width}x${settings.height}`;

  return (
    <div data-testid="timeline-project-inspector" className="flex flex-col gap-2.5 p-2.5 type-micro text-foreground">
      <div className="flex flex-col gap-1">
        <span className="text-muted-foreground">Frame size</span>
        <div className="flex flex-col gap-0.5">
          {PROJECT_SIZE_PRESETS.map((preset) => {
            const active = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                data-size-preset={preset.id}
                aria-pressed={active}
                onClick={() => onDispatchOps([{ op: 'settings', width: preset.width, height: preset.height }])}
                className={`flex items-center justify-between rounded-sm px-2 py-1 text-left transition-colors duration-(--duration-fast) ${
                  active ? 'bg-accent font-medium text-foreground ring-1 ring-primary/50' : 'bg-control text-muted-foreground hover:bg-accent hover:text-foreground'
                }`}
              >
                <span>{preset.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <label className="flex flex-col gap-0.5 text-muted-foreground">
          <span>Width</span>
          <input
            ref={widthRef}
            type="number"
            aria-label="Project width"
            min={240}
            max={3840}
            step={2}
            defaultValue={settings.width}
            className="h-6 rounded-sm border border-border bg-control px-1.5 text-right text-foreground tabular-nums outline-none focus-visible:ring-1 focus-visible:ring-primary"
          />
        </label>
        <label className="flex flex-col gap-0.5 text-muted-foreground">
          <span>Height</span>
          <input
            ref={heightRef}
            type="number"
            aria-label="Project height"
            min={240}
            max={3840}
            step={2}
            defaultValue={settings.height}
            className="h-6 rounded-sm border border-border bg-control px-1.5 text-right text-foreground tabular-nums outline-none focus-visible:ring-1 focus-visible:ring-primary"
          />
        </label>
      </div>

      <div className="flex flex-col gap-1 border-t border-border pt-2">
        <span className="text-muted-foreground">Frame rate</span>
        <div className="grid grid-cols-4 gap-1">
          {FPS_OPTIONS.map((rate) => {
            const active = settings.fps === rate;
            return (
              <button
                key={rate}
                type="button"
                data-fps-option={String(rate)}
                aria-pressed={active}
                onClick={() => handleSelectFps(rate)}
                className={`rounded-sm border border-border py-1 text-center tabular-nums transition-colors duration-(--duration-fast) ${
                  active ? 'bg-primary text-primary-foreground font-medium' : 'bg-control text-muted-foreground hover:bg-accent hover:text-foreground'
                }`}
              >
                {rate}
              </button>
            );
          })}
        </div>
        {pendingFps !== null && (
          <div role="alert" className="mt-1 flex flex-col gap-1.5 rounded-sm border border-border-strong bg-muted p-2">
            <p className="text-foreground">Frames will be rounded to the new rate.</p>
            <div className="flex items-center justify-end gap-1">
              <button
                type="button"
                aria-label="Cancel frame rate change"
                onClick={() => setPendingFps(null)}
                className="rounded-compact-control border border-border bg-control px-2 py-0.5 text-muted-foreground hover:text-foreground"
              >
                Cancel
              </button>
              <button
                type="button"
                aria-label="Confirm frame rate change"
                onClick={confirmFpsChange}
                className="rounded-compact-control bg-primary px-2 py-0.5 font-medium text-primary-foreground"
              >
                Confirm {pendingFps} fps
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
