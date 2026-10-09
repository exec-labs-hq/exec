/** Processing state returned by the finite Memory operations. */

export type ProcessingKind = 'chat' | 'source' | 'index';
export type ProcessingState = 'running' | 'queued' | 'blocked' | 'failed';
export type ProcessingStage = 'checking' | 'writing' | 'comparing';

export interface ProcessingProgress {
  done: number;
  total: number;
}

export interface ProcessingItem {
  id: string;
  trajectory_id?: string | null;
  kind: ProcessingKind;
  title: string;
  harness_id?: string | null;
  project_id?: string | null;
  state: ProcessingState;
  stage?: ProcessingStage | null;
  progress?: ProcessingProgress | null;
  blocked_reason?: string | null;
  next_try_at?: number | null;
  last_error_at?: number | null;
}

export interface ProcessingResult {
  id: string;
  title: string;
  finished_at: number;
  suggested: number;
  already_known: boolean;
  blocked_by_archive: boolean;
  nothing_reusable: boolean;
  gate_reason?: string | null;
  harness_id?: string | null;
}

export interface ProcessingCounts {
  running: number;
  queued: number;
  blocked: number;
  failed: number;
}

export interface ProcessingWriter {
  harness_id: string;
  model?: string | null;
}

export interface ProcessingLessonsToday {
  used: number;
  limit: number;
}

export interface ProcessingStatus {
  items: ProcessingItem[];
  recent: ProcessingResult[];
  counts: ProcessingCounts;
  backlog_remaining?: number | null;
  writer?: ProcessingWriter | null;
  lessons_today?: ProcessingLessonsToday | null;
}

export function processingTotal(status: ProcessingStatus | null | undefined): number {
  if (!status) return 0;
  const { running, queued, blocked, failed } = status.counts;
  return running + queued + blocked + failed;
}

export function hasProcessingWork(status: ProcessingStatus | null | undefined): boolean {
  return processingTotal(status) > 0 || Boolean(status?.backlog_remaining);
}

export function hasProcessingAttention(status: ProcessingStatus | null | undefined): boolean {
  if (!status) return false;
  return status.counts.blocked + status.counts.failed > 0;
}
