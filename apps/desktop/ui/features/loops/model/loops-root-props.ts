import type { PlanFileTarget } from '../../plans/public.js';
import type { Repository, Thread } from '../../../entities/workspace/model/workspace.js';
import type { LoopsRoute } from './route.js';

/** Inputs supplied by the Console route shell to the feature-owned Loops root. */
export interface LoopsRootProps {
  route: LoopsRoute;
  projects: Repository[];
  userId?: string | null;
  workspaceThreads?: Thread[];
  onOpenPlan?: (target: PlanFileTarget) => Promise<void>;
  /** Carried from Home, so its goal is not typed twice. */
  draftRequest?: string;
  draftProjectId?: string;
  /** Something Home could not carry across, said once when the form opens. */
  draftNotice?: string;
  onNavigate: (route: string) => void;
  onConfirmLeave: () => Promise<boolean>;
  onNavigateAfterLeaveConfirmed: (route: string) => void;
  onOpenThread: (threadId: string) => void;
  onOpenWorkspace?: (threadId: string, conversationId: string) => void;
}
