import { useEffect, useRef, useState } from 'react';
import type { MotionClip, MotionScene, ParamValue, SceneLayer } from 'exec-video/model';
import type { StudioTimelineEditResult, TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';

type ScenePatch = Extract<TimelineEditOp, { op: 'set' }>['patch'];
type PendingEdit = { patch: ScenePatch; acknowledged: boolean };

export function useSceneEdits(
  clip: MotionClip & { scene: MotionScene },
  editable: boolean,
  dispatchOps: (ops: readonly TimelineEditOp[]) => Promise<StudioTimelineEditResult>,
) {
  const [pending, setPending] = useState<PendingEdit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<PendingEdit | null>(null);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useEffect(() => {
    if (!pending?.acknowledged) return;
    const sceneApplied = !pending.patch.scene || clip.scene.revision !== pending.patch.scene.expectedRevision;
    const paramsApplied = Object.entries(pending.patch.params ?? {}).every(([key, value]) => clip.params[key] === value);
    if (sceneApplied && paramsApplied) {
      inFlight.current = null;
      setPending(null);
      return;
    }
    const timer = setTimeout(() => {
      inFlight.current = null;
      setPending(null);
      setError('The edit was saved but the preview has not caught up. Check the current values before editing again.');
    }, 3_000);
    return () => clearTimeout(timer);
  }, [clip, pending]);

  const commit = async (patch: ScenePatch) => {
    if (!editable || inFlight.current) return;
    const request = { patch, acknowledged: false };
    inFlight.current = request;
    setError(null);
    setPending(request);
    try {
      const result = await dispatchOps([{ op: 'set', id: clip.id, patch }]);
      if (!mounted.current || inFlight.current !== request) return;
      if ('error' in result) {
        setError(result.error.message);
        inFlight.current = null;
        setPending(null);
      } else {
        const confirmed = { patch, acknowledged: true };
        inFlight.current = confirmed;
        setPending(confirmed);
      }
    } catch {
      if (!mounted.current || inFlight.current !== request) return;
      setError('Could not save the scene edit. Try again.');
      inFlight.current = null;
      setPending(null);
    }
  };

  return {
    pending: pending !== null, error,
    commitLayers: (layers: SceneLayer[]) => void commit({ scene: { expectedRevision: clip.scene.revision, layers } }),
    commitParam: (key: string, value: ParamValue) => {
      if (clip.params[key] !== value) void commit({ params: { [key]: value } });
    },
  };
}
