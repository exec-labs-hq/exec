/** What the Processing screen shows: chats, plus Exec's own background work. */
import { isFastProcessing, type ChatProcessing, type ProcessingProgress } from './chat-processing.js';

export type BackgroundKind = 'source' | 'index';
export type BackgroundState = 'running' | 'queued' | 'blocked' | 'failed';

/** One import or search-index job. */
export interface BackgroundItem {
  id: string;
  kind: BackgroundKind;
  title: string;
  harness_id?: string | null;
  state: BackgroundState;
  progress?: ProcessingProgress | null;
  blocked_reason?: string | null;
  next_try_at?: number | null;
  last_error_at?: number | null;
}

export interface ProcessingChat {
  native_session_id: string;
  harness_id: string;
  project_id?: string | null;
  processing: ChatProcessing;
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
  /** Needing attention, in progress or waiting to start, attention first. */
  chats: ProcessingChat[];
  /** Chats beyond the list's cap. */
  more_chats: number;
  recent: ProcessingChat[];
  background: BackgroundItem[];
  writer?: ProcessingWriter | null;
  lessons_today?: ProcessingLessonsToday | null;
}

/** Whether anything is moving, which decides how often the screen asks again. */
export function isProcessingBusy(status: ProcessingStatus | null | undefined): boolean {
  if (!status) return false;
  return status.chats.some((chat) => isFastProcessing(chat.processing))
    || status.background.some((item) => item.state === 'running' || item.state === 'queued');
}
