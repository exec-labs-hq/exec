export interface TranscriptTask {
  execTaskId: string;
  title: string;
}

export interface TaskMarker extends TranscriptTask {
  afterEntryKey: string | null;
}

export const EMPTY_TASK_MARKERS: TaskMarker[] = [];
