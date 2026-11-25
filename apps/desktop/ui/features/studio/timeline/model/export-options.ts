import type { Clip, TimelineSettings } from 'exec-video/model';
import type {
  StudioExportError,
  StudioExportEstimate,
  StudioExportState,
} from '../../../../platform/tauri/studio/export.js';

export type ExportSizePreset = 'project' | '1080p' | '4k';

export interface ExportSizeChoice {
  readonly value: ExportSizePreset;
  readonly label: string;
}

export function isAtLeast4KProject(settings: TimelineSettings): boolean {
  return (
    Math.max(settings.width, settings.height) >= 3840
    || Math.min(settings.width, settings.height) >= 2160
  );
}

export function availableExportSizes(settings: TimelineSettings): readonly ExportSizeChoice[] {
  const base: ExportSizeChoice[] = [
    { value: 'project', label: 'Project size' },
    { value: '1080p', label: '1080p' },
  ];
  if (isAtLeast4KProject(settings)) base.push({ value: '4k', label: '4K' });
  return base;
}

export function formatExportEstimateLine(estimate: StudioExportEstimate): string {
  if (!Number.isFinite(estimate.estSeconds)) return 'Ready to export.';
  const sec = Math.max(1, Math.round(estimate.estSeconds));
  const dur = sec >= 60 ? `About ${Math.max(1, Math.round(sec / 60))} min.` : `About ${sec} s.`;
  if (Number.isFinite(estimate.motionSeconds) && estimate.motionSeconds > 0) {
    return `${dur} Includes ${Math.max(1, Math.round(estimate.motionSeconds))} s of motion graphics.`;
  }
  return dur;
}

export function isActiveExportState(state: StudioExportState): boolean {
  return (
    state === 'preparing' || state === 'capturing' || state === 'encoding'
    || state === 'verifying' || state === 'saving' || state === 'cancelling'
  );
}

export function exportPhaseLabel(state: StudioExportState): string {
  if (state === 'capturing') return 'Rendering graphics';
  if (state === 'encoding' || state === 'verifying') return 'Encoding';
  if (state === 'saving') return 'Saving';
  if (state === 'cancelling') return 'Cancelling';
  return 'Preparing';
}

export function formatExportErrorMessage(error?: StudioExportError | null): string {
  if (!error) return 'The video could not be saved. Try again.';
  if (error.code === 'busy') return 'An export is already running.';
  if (error.code === 'agent_busy') return 'The agent is still editing the timeline.';
  if (error.code === 'not_enough_memory') return 'Not enough free memory to export. Close other apps and try again.';
  if (error.code === 'disk_full') return 'Not enough free space to save the video.';
  if (error.code === 'corrupt_media') {
    return error.message.startsWith('A clip could not be read:')
      ? error.message
      : 'A clip could not be read. Replace it and try again.';
  }
  return 'The video could not be saved. Try again.';
}

export function hasPendingTimelineClips(clips: readonly Clip[]): boolean {
  return clips.some((clip) => typeof clip.pending === 'string' && clip.pending.length > 0);
}

export function isEarlierVersionExport(
  startedPlanHash: string | null,
  currentPlanHash: string,
): boolean {
  if (!startedPlanHash || !currentPlanHash || startedPlanHash === 'empty' || currentPlanHash === 'empty') return false;
  return startedPlanHash !== currentPlanHash;
}
