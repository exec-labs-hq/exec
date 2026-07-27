export interface WorkRepository {
  id: string;
  name: string;
  category: string;
  updatedAt: number;
}

export interface WorkTask {
  id: string;
  title: string;
  updatedAt: number;
  repositoryId?: string | null;
}

export interface WorkMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
}

export interface WorkState {
  repositories: WorkRepository[];
  tasks: WorkTask[];
  messagesByTarget: Record<string, WorkMessage[]>;
}

const now = Date.now();
const DAY = 24 * 60 * 60 * 1000;

export const WORK_REPOSITORY_SUGGESTIONS = [
  { label: 'Learning' },
  { label: 'Research' },
  { label: 'Planning' },
  { label: 'Work' },
  { label: 'Personal' },
  { label: 'Writing' },
] as const;

export function emptyWorkState(): WorkState {
  return {
    repositories: [
      { id: 'work-repository-test', name: 'test', category: 'Work', updatedAt: now - 2 * DAY },
    ],
    tasks: [
      { id: 'work-task-navigating-ai', title: 'Navigating AI Assistance', repositoryId: 'work-repository-test', updatedAt: now - 2 * DAY },
      { id: 'work-task-ai-market', title: 'AI Voice Agents Market', repositoryId: 'work-repository-test', updatedAt: now - 8 * DAY },
      { id: 'work-task-token-extraction', title: 'Token Extraction from URL', repositoryId: null, updatedAt: now - DAY },
    ],
    messagesByTarget: {
      'repository:work-repository-test': [
        {
          id: 'work-msg-p1',
          role: 'assistant',
          content: 'This repository is ready. Ask anything and I will help organize the next step.',
          createdAt: now - 2 * DAY,
        },
      ],
      'task:work-task-token-extraction': [
        {
          id: 'work-msg-c1',
          role: 'assistant',
          content: 'Paste the URL and I can sketch the token extraction approach.',
          createdAt: now - DAY,
        },
      ],
    },
  };
}

let fallbackId = 0;
export function createWorkId(prefix: string): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return `${prefix}-${crypto.randomUUID()}`;
  fallbackId += 1;
  return `${prefix}-local-${fallbackId}`;
}

export function workTargetKey(kind: 'repository' | 'task', id: string): string {
  return `${kind}:${id}`;
}
