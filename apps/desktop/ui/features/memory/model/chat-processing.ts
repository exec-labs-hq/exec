/** Where one chat stands in memory processing. The daemon computes it; screens only render it. */

export type ChatProcessingState =
  | 'waiting'
  | 'processing'
  | 'needs_you'
  | 'couldnt_finish'
  | 'skipped'
  | 'done';

export type ProcessingStage = 'checking' | 'writing' | 'comparing';

export interface ProcessingProgress {
  done: number;
  total: number;
}

export interface ChatProcessingResult {
  finished_at: number;
  suggested: number;
  already_known: boolean;
  blocked_by_archive: boolean;
}

export interface ChatProcessing {
  trajectory_id: string;
  state: ChatProcessingState;
  stage?: ProcessingStage | null;
  progress?: ProcessingProgress | null;
  /** A stable code, never raw text. Unknown codes read as a generic failure. */
  reason?: string | null;
  /** When automatic work resumes, in Unix seconds. */
  next_try_at?: number | null;
  can_process: boolean;
  can_skip: boolean;
  result?: ChatProcessingResult | null;
  /** The chat gained messages after its last finished run. */
  new_activity: boolean;
}

/** Work that has not settled yet, so a screen should keep asking until it does. */
export function isActiveProcessing(chat: ChatProcessing | undefined): boolean {
  return chat?.state === 'waiting' || chat?.state === 'processing';
}

/** Work that is queued or running right now, so a screen asks every two seconds. */
export function isFastProcessing(chat: ChatProcessing | undefined): boolean {
  return chat?.state === 'processing' || (chat?.state === 'waiting' && !chat.can_process);
}

/** The processing state each loaded record carries, keyed by its id. */
export function processingById(
  records: readonly { id: string; processing?: ChatProcessing | null }[],
): Map<string, ChatProcessing> {
  const byId = new Map<string, ChatProcessing>();
  for (const record of records) if (record.processing) byId.set(record.id, record.processing);
  return byId;
}
