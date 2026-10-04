import type { FileNode } from '../../../../entities/workspace/model/files.js';

export type ThreadActivityStatus = 'working' | 'completed' | 'waiting' | 'failed' | 'needs_attention';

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

export const THREAD_ACTIVITY_STATUS: Record<ThreadActivityStatus, { label: string; tone: string }> = {
  working: { label: 'Working', tone: 'bg-act' },
  completed: { label: 'Completed', tone: 'bg-primary' },
  waiting: { label: 'Waiting', tone: 'bg-muted-foreground' },
  failed: { label: 'Could not finish', tone: 'bg-destructive' },
  needs_attention: { label: 'Needs you', tone: 'bg-destructive' },
};
