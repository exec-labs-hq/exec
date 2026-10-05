import type { Repository } from '../../../entities/workspace/model/workspace.js';

export type DeletionProject = Pick<Repository, 'id' | 'name'>;
export interface ProjectDeletionLoop {
  id: string;
  projectId: string;
  name: string;
  latestRunPhase?: 'queued' | 'preparing' | 'running' | 'needs_human' | 'settled' | null;
}

export interface ProjectDeletionDialogProps {
  repository: DeletionProject | null;
  loops: readonly ProjectDeletionLoop[];
  loopsStatus: 'loading' | 'ready' | 'error';
  onRetry: () => void;
  onClose: () => void;
  onDeleteRepository: (repositoryId: string) => void;
}
