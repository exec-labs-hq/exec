import type { ConversationListActivity } from './conversation.js';

export type TaskState = ConversationListActivity;

export interface TaskSummary {
  conversationId: string;
  scopeId: string;
  title: string;
  purpose?: 'personal' | null;
  appearance?: { preset: string; isDefault: boolean };
  harnessDisplayName: string | null;
  modelDisplayName: string | null;
  state: TaskState;
  updatedAt: number;
  archivedAt?: number | null;
}

export interface TaskPage {
  scopeId: string;
  tasks: TaskSummary[];
  nextCursor: string | null;
}

export const TASK_PAGE_SIZE = 50;
