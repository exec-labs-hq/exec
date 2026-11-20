import { studioTimelineEdit } from '../../../platform/tauri/studio/timeline.js';

export type TimelineEditArgs = Parameters<typeof studioTimelineEdit>[0];
/** A wrapper only; the platform driver owns the native invocation. */
export const editTimeline = studioTimelineEdit;
