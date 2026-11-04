import type { Repository, Thread } from '../../../entities/workspace/model/workspace.js';

export interface RepositoryWorktreeChoice {
  repository: Repository;
  threads: Thread[];
  busy: boolean;
  error: string | null;
  onSelect: (threadId: string) => void;
  onCreate: () => void;
  onCancel: () => void;
}
