import type { Thread } from '../../../entities/workspace/model/workspace.js';
import type { PlanFileTarget } from '../../plans/public.js';
import type { LoopView } from './contracts.js';

/** Callback-only schedule definition page contract. Route ownership remains with LoopsRoot. */
export interface LoopDetailPageProps {
  loop: LoopView;
  workspaceThreads?: Thread[];
  onOpenPlan?: (target: PlanFileTarget) => Promise<void>;
  busy: boolean;
  onEdit: () => void;
  onRun?: () => void;
  onOpenRun?: (runId: string) => void;
  onOpenWorkspace?: () => void;
  startStatus?: string | null;
  startError?: string | null;
  onTogglePause: () => void;
  onDelete: () => void;
  onBack: () => void;
}
