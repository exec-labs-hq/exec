import type { FileNode } from '../../../../entities/workspace/model/files.js';

export type ThreadActivityStatus = 'working' | 'completed' | 'waiting' | 'failed' | 'cancelled' | 'needs_attention';

export interface ThreadActivityEntry {
  id: string;
  label: string;
  detail?: string;
  result?: string;
  status: ThreadActivityStatus;
  metadata?: string;
}

export interface ThreadActivityTraceProps {
  label?: string;
  entries: ThreadActivityEntry[];
  defaultExpanded?: boolean;
}

export interface ThreadAssistantMessageProps {
  content: string;
  streaming?: boolean;
  /** Identifies this reply across its live and settled forms, so interactive views keep what the person changed. */
  messageKey?: string;
  workspaceFileLinks?: WorkspaceFileLinkPort;
}

/** Resolves and opens transcript file and web links through the active workspace only. */
export interface WorkspaceFileLinkPort {
  resolveWorkspaceFileLink: (relativePath: string) => Promise<FileNode | null>;
  openWorkspaceFile: (file: FileNode) => void;
  openBrowserUrl?: (url: string) => void;
}

export interface ThreadApprovalChoice {
  id: string;
  label: string;
  description?: string;
}

export interface ThreadApprovalRequestProps {
  title: string;
  description?: string;
  choices: ThreadApprovalChoice[];
  choiceMode?: 'single' | 'multiple';
  submitLabel?: string;
  onSubmit: (choiceIds: string[]) => void | Promise<void>;
}

export interface ThreadCodeArtifactProps {
  filename: string;
  language?: string;
  code: string;
}

export interface ThreadQuestionRequestProps {
  prompt: string;
  choices?: string[];
  onSubmit: (answer: string) => void | Promise<void>;
}

/** Activity color signals failure only; text carries progress and stopped states. */
export const THREAD_ACTIVITY_STATUS: Readonly<Record<ThreadActivityStatus, { label: string; tone: string }>> = {
  working: { label: 'Working', tone: 'bg-primary' },
  completed: { label: 'Completed', tone: 'bg-primary' },
  waiting: { label: 'Waiting', tone: 'bg-primary' },
  failed: { label: 'Failed', tone: 'bg-destructive' },
  cancelled: { label: 'Stopped', tone: 'bg-primary' },
  needs_attention: { label: 'Needs you', tone: 'bg-primary' },
};
