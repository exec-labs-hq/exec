import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Timeline } from 'exec-video/model';
import { showErrorToast } from '../../../../components/toast.js';
import { pickFolder } from '../../../../platform/tauri/projects/picker.js';
import {
  studioExportEstimate,
  studioExportStart,
  type StudioExportError,
  type StudioExportEstimate,
  type StudioExportQuality,
} from '../../../../platform/tauri/studio/export.js';
import {
  clearProjectExportActivity,
  trackProjectExportStart,
  useExportActivity,
} from '../../runtime/useExportActivity.js';
import {
  availableExportSizes,
  hasPendingTimelineClips,
  isAtLeast4KProject,
  type ExportSizePreset,
} from '../model/export-options.js';

export interface UseExportPanelArgs {
  readonly projectId: string;
  readonly clientId: string;
  readonly projectTitle: string;
  readonly timeline: Timeline;
  readonly planHash: string;
  readonly agentBusy?: boolean | undefined;
  readonly onOpenViewer?: ((handle: string, fileName: string, jobId: string) => void) | undefined;
}

export function useExportPanel({
  projectId,
  clientId,
  projectTitle,
  timeline,
  planHash,
  agentBusy: controlledAgentBusy,
  onOpenViewer,
}: UseExportPanelArgs) {
  const [size, setSize] = useState<ExportSizePreset>('project');
  const [quality, setQuality] = useState<StudioExportQuality>('standard');
  const [customName, setCustomName] = useState('');
  const [folder, setFolder] = useState<string | null>(null);
  const [estimate, setEstimate] = useState<StudioExportEstimate | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [submitError, setSubmitError] = useState<StudioExportError | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [exportWithoutPending, setExportWithoutPending] = useState(false);
  const [copiedDetails, setCopiedDetails] = useState(false);
  const reqSeqRef = useRef(0);

  const { activity, agentBusy: trackedAgentBusy, cancel, reveal, reset } = useExportActivity(projectId);
  const fps = timeline.settings.fps;
  const sizes = useMemo(() => availableExportSizes(timeline.settings), [timeline.settings]);
  const pendingClips = useMemo(() => hasPendingTimelineClips(timeline.clips), [timeline.clips]);

  useEffect(() => {
    if (size === '4k' && !isAtLeast4KProject(timeline.settings)) setSize('project');
  }, [size, timeline.settings]);

  useEffect(() => {
    if (!pendingClips) setExportWithoutPending(false);
  }, [pendingClips]);

  useEffect(() => {
    if (timeline.clips.length === 0) {
      setEstimate(null);
      setEstimating(false);
      return;
    }
    const seq = ++reqSeqRef.current;
    setEstimating(true);
    void studioExportEstimate({ project_id: projectId, size, fps, quality })
      .then((res) => {
        if (reqSeqRef.current === seq) {
          setEstimate(res);
          setEstimating(false);
        }
      })
      .catch(() => {
        if (reqSeqRef.current === seq) setEstimating(false);
      });
  }, [projectId, size, fps, quality, planHash, timeline.clips.length]);

  const chooseFolder = useCallback(async () => {
    const picked = await pickFolder('Choose export folder').catch(() => null);
    if (picked) setFolder(picked);
  }, []);

  const agentBusy = controlledAgentBusy ?? trackedAgentBusy;
  const canSubmit =
    !submitting
    && timeline.clips.length > 0
    && !agentBusy
    && (!pendingClips || exportWithoutPending);

  const startExport = useCallback(async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setSubmitError(null);
    setCopiedDetails(false);
    const trimmedName = customName.trim();
    try {
      const { jobId } = await studioExportStart({
        project_id: projectId,
        client_id: clientId,
        size,
        fps,
        quality,
        ...(trimmedName ? { name: trimmedName } : {}),
        ...(folder ? { folder } : {}),
      });
      trackProjectExportStart(projectId, jobId, planHash);
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : 'internal';
      const message = err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : '';
      setSubmitError({ code, message });
    } finally {
      setSubmitting(false);
    }
  }, [canSubmit, clientId, customName, folder, fps, planHash, projectId, quality, size]);

  const tryAgain = useCallback(() => {
    setSubmitError(null);
    setCopiedDetails(false);
    clearProjectExportActivity(projectId);
  }, [projectId]);

  const copyDetails = useCallback(async (tail: string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(tail);
      setCopiedDetails(true);
    } catch {
      showErrorToast("Couldn't copy export details. Try again.", 'export:copy-details');
    }
  }, []);

  const openViewer = useCallback(() => {
    if (activity?.output) {
      onOpenViewer?.(activity.output.handle, activity.output.fileName, activity.jobId);
    }
  }, [activity, onOpenViewer]);

  return {
    size, setSize, sizes, fps, quality, setQuality, customName, setCustomName,
    folder, setFolder, chooseFolder, projectTitle,
    estimate, estimating, agentBusy, pendingClips,
    exportWithoutPending, setExportWithoutPending,
    canSubmit, submitting, submitError, activity,
    startExport, cancelExport: cancel, revealExport: reveal,
    resetToForm: reset, tryAgain, copyDetails, copiedDetails, openViewer,
  };
}
