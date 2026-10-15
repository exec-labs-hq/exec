import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Editor } from '@exec-studio/core/editor';
import { createCanvasPerformanceProbe, type CanvasPerformanceProbe } from './canvas-performance-probe.js';
import { canvasPerformanceTarget } from './canvas-performance-target.js';
import type { PerformanceMode, PerformanceSnapshot, PerformanceReport } from '../model/canvas-performance.js';
import type { loadStudioCanvasKit } from './canvaskit-loader.js';
import type { SessionOpeningStages } from '../model/session-opening.js';

// Cached readiness observed in this actual window; never inferred from disk cache.
let cachePrimedInWindow = false;

/** Called before useStudioSession: the stamp includes initial pane render/session admission. */
export function useCanvasPerformanceProbeForQa(paneKey: string) {
  const owner = useMemo(() => {
    const startedMs = performance.now();
    const cached = cachePrimedInWindow;
    const create = (seed?: PerformanceReport) => createCanvasPerformanceProbe(startedMs, cached, {
      now: () => performance.now(), frame: cb => requestAnimationFrame(cb), cancelFrame: id => cancelAnimationFrame(id),
      timer: (cb, ms) => window.setTimeout(cb, ms), cancelTimer: id => window.clearTimeout(id),
    }, import.meta.env.DEV ? 'debug' : 'instrumented-release', seed);
    let current = create();
    let snapshot = current.getSnapshot();
    let off: (() => void) | null = null;
    const listeners = new Set<() => void>();
    const publish = () => { snapshot = current.getSnapshot(); for (const notify of listeners) notify(); };
    off = current.subscribe(publish);
    return {
      subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); },
      getSnapshot: (): PerformanceSnapshot => snapshot,
      start: (mode: PerformanceMode) => current.start(mode),
      cancel: () => current.cancel(),
      serialize: () => current.serialize(),
      prepared: (kind: 'canvasKit' | 'session') => current.prepared(kind),
      sessionStages: (stages: SessionOpeningStages | null) => current.sessionStages(stages),
      retire() { try { current.retire(); } finally { off?.(); off = null; } },
      surface(editor: Editor) {
        // Every mount captures its probe. A late old owner cannot address a replacement.
        let captured: CanvasPerformanceProbe | null = null;
        return {
          onSurfaceReady(canvas: HTMLCanvasElement) {
            off?.();
            current.retire();
            current = create(current.getSnapshot().report);
            off = current.subscribe(publish);
            captured = current;
            cachePrimedInWindow = true;
            captured.attach(canvasPerformanceTarget(editor, canvas));
            publish();
          },
          onPresented: (versions: { renderVersion: number; sceneVersion: number }) => captured?.presented(versions),
          onSurfaceRetired: () => captured?.retire(),
        };
      },
    };
  }, [paneKey]);
  const snapshot = useSyncExternalStore(owner.subscribe, owner.getSnapshot);
  useEffect(() => () => owner.retire(), [owner]);
  return { probe: owner, snapshot };
}

/** Observe the two existing opening boundaries without starting or owning either. */
export function useCanvasOpeningPhasesForQa(
  probe: ReturnType<typeof useCanvasPerformanceProbeForQa>['probe'] | null,
  canvasKitPromise: ReturnType<typeof loadStudioCanvasKit> | null,
  editor: Editor | null,
  getOpeningStages?: () => SessionOpeningStages | null,
) {
  useEffect(() => {
    if (!probe || !canvasKitPromise) return;
    let retired = false;
    void canvasKitPromise.then(() => {
      if (!retired) probe.prepared('canvasKit');
    }, () => {});
    return () => { retired = true; };
  }, [probe, canvasKitPromise]);
  useEffect(() => {
    if (!editor || !probe) return;
    probe.prepared('session');
    probe.sessionStages(getOpeningStages?.() ?? null);
  }, [probe, editor, getOpeningStages]);
}
