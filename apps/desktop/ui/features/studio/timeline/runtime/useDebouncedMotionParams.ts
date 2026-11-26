import { useCallback, useEffect, useRef, useState } from 'react';
import type { MotionClip, ParamValue } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { registerPendingInspectorEdit } from './pending-inspector-edits.js';
export const MOTION_PARAM_DEBOUNCE_MS = 200;

interface OptimisticParamEntry {
  readonly value: ParamValue;
  readonly pending: boolean;
  readonly baseParams: Readonly<Record<string, ParamValue>>;
  readonly baseRevision: number;
}

interface OptimisticState {
  readonly clipId: string;
  readonly entries: Readonly<Record<string, OptimisticParamEntry>>;
}

export function useDebouncedMotionParams(
  clip: MotionClip,
  onDispatchOps: (ops: readonly TimelineEditOp[]) => void,
  debounceMs = MOTION_PARAM_DEBOUNCE_MS,
): {
  readonly values: Readonly<Record<string, ParamValue>>;
  readonly setParamValue: (key: string, value: ParamValue) => void;
  readonly flushNow: () => void;
  readonly cancelNow: () => void;
} {
  const [optimistic, setOptimistic] = useState<OptimisticState>({ clipId: clip.id, entries: {} });
  const dispatchRef = useRef(onDispatchOps);
  dispatchRef.current = onDispatchOps;
  const clipSnapRef = useRef({ id: clip.id, params: clip.params, revision: clip.revision });
  clipSnapRef.current = { id: clip.id, params: clip.params, revision: clip.revision };

  const activeClipIdRef = useRef(clip.id);
  const pendingPatchRef = useRef<Record<string, ParamValue>>({});
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushForClip = useCallback((targetClipId: string, markFlushed: boolean) => {
    clearTimeout(timerRef.current ?? undefined);
    timerRef.current = null;
    const patch = pendingPatchRef.current;
    const keys = Object.keys(patch);
    if (keys.length === 0) return;
    pendingPatchRef.current = {};
    const snap = clipSnapRef.current;
    if (markFlushed && snap.id === targetClipId) {
      setOptimistic((prev) => {
        if (prev.clipId !== targetClipId) return prev;
        const nextEntries: Record<string, OptimisticParamEntry> = { ...prev.entries };
        for (const key of keys) {
          nextEntries[key] = {
            value: patch[key]!,
            pending: false,
            baseParams: snap.params,
            baseRevision: snap.revision,
          };
        }
        return { clipId: targetClipId, entries: nextEntries };
      });
    }
    dispatchRef.current([{ op: 'set', id: targetClipId, patch: { params: { ...patch } } }]);
  }, []);

  useEffect(() => {
    if (activeClipIdRef.current !== clip.id) {
      flushForClip(activeClipIdRef.current, false);
      activeClipIdRef.current = clip.id;
      setOptimistic({ clipId: clip.id, entries: {} });
    }
  }, [clip.id, flushForClip]);

  useEffect(() => {
    setOptimistic((prev) => {
      if (prev.clipId !== clip.id) return { clipId: clip.id, entries: {} };
      let changed = false;
      const nextEntries: Record<string, OptimisticParamEntry> = {};
      for (const [k, entry] of Object.entries(prev.entries)) {
        const keep = entry.pending || (entry.baseParams === clip.params && entry.baseRevision === clip.revision);
        if (keep) nextEntries[k] = entry;
        else changed = true;
      }
      return changed ? { clipId: clip.id, entries: nextEntries } : prev;
    });
  }, [clip.id, clip.params, clip.revision]);

  const flushNow = useCallback(() => {
    flushForClip(activeClipIdRef.current, true);
  }, [flushForClip]);

  const cancelNow = useCallback(() => {
    clearTimeout(timerRef.current ?? undefined);
    timerRef.current = null;
    pendingPatchRef.current = {};
    setOptimistic({ clipId: activeClipIdRef.current, entries: {} });
  }, []);

  useEffect(() => registerPendingInspectorEdit({ flush: flushNow, cancel: cancelNow }), [flushNow, cancelNow]);

  const hasPending = Object.keys(optimistic.entries).some((k) => optimistic.entries[k]?.pending);
  useEffect(() => {
    if (!hasPending || typeof window === 'undefined') return;
    const onBeforeUnload = () => flushForClip(activeClipIdRef.current, false);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasPending, flushForClip]);

  useEffect(() => () => { flushForClip(activeClipIdRef.current, false); }, [flushForClip]);

  const setParamValue = useCallback(
    (key: string, value: ParamValue) => {
      const targetId = activeClipIdRef.current;
      const snap = clipSnapRef.current;
      pendingPatchRef.current = { ...pendingPatchRef.current, [key]: value };
      setOptimistic((prev) => ({
        clipId: targetId,
        entries: {
          ...(prev.clipId === targetId ? prev.entries : {}),
          [key]: { value, pending: true, baseParams: snap.params, baseRevision: snap.revision },
        },
      }));
      clearTimeout(timerRef.current ?? undefined);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        flushForClip(targetId, true);
      }, debounceMs);
    },
    [debounceMs, flushForClip],
  );
  const merged: Record<string, ParamValue> = {};
  for (const def of clip.paramDefs) merged[def.key] = def.default;
  for (const [k, v] of Object.entries(clip.params)) merged[k] = v;
  if (optimistic.clipId === clip.id) {
    for (const [k, entry] of Object.entries(optimistic.entries)) {
      if (entry.pending || (entry.baseParams === clip.params && entry.baseRevision === clip.revision)) {
        merged[k] = entry.value;
      }
    }
  }

  return { values: merged, setParamValue, flushNow, cancelNow };
}
