export {
  buildAudioItems,
  countAudibleTimelineClips,
  ExportPlanError,
  MAX_EXPORT_AUDIO_CLIPS,
  type AudioItem,
  type BuildAudioItemsOptions,
  type ExportPlanErrorCode,
} from './audio.js';
export {
  computeVideoKbps,
  DRAFT_VIDEO_KBPS,
  EXPORT_AUDIO_KBPS,
  EXPORT_KEYFRAME_SEC,
  MAX_VIDEO_KBPS,
  resolveExportDimensions,
  STANDARD_BASE_KBPS,
  toEvenDimension,
  type ExportQuality,
  type ExportSizeOption,
  type ExportSizePreset,
} from './bitrate.js';
export {
  BASE_HELPER_PEAK_MB,
  estimateExport,
  MOTION_CAPTURE_PEAK_MB,
  type EstimateExportInput,
  type ExportEstimate,
} from './estimate.js';
export {
  computeExportPlanHash,
  specWithoutPaths,
  type CanonicalBrandHashEntry,
  type CanonicalCaptionClipHashEntry,
  type CanonicalMotionClipHashEntry,
  type ExportHashContext,
  type ExportSpecWithoutPaths,
} from './hash.js';
export {
  buildMotionSpans,
  MOTION_SPAN_MERGE_GAP_FRAMES,
  type MotionSpanJob,
} from './motion-spans.js';
export {
  planExport,
  type ExportPlanResult,
  type ExportSettings,
  type ExportSpec,
  type OverlayRef,
  type PlanExportOptions,
} from './plan.js';
export {
  buildVisualItems,
  defaultResolveSourcePath,
  type ActiveStillMotion,
  type ResolveSourcePath,
  type VisualItem,
  type VisualTransitionIn,
} from './visual.js';
