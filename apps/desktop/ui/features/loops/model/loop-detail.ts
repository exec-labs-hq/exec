import type { LoopRun, LoopView } from './contracts.js';

/** Stable detail destinations, preserved in the Loop route. */
export type LoopDetailTab = 'overview' | 'runs';

/** Callback-only page contract. Route ownership remains with LoopsRoot. */
export interface LoopDetailPageProps {
  loop: LoopView;
  tab: LoopDetailTab;
  busy: boolean;
  onSelectTab: (tab: LoopDetailTab) => void;
  onRunNow: () => void;
  onEdit: () => void;
  onTogglePause: () => void;
  onDelete: () => void;
  onOpenRun: (run: LoopRun) => void;
  onOpenReport: (run: LoopRun) => void;
  onStopRun: (run: LoopRun) => void;
  onRetryRun: (run: LoopRun) => void;
  onRetrySync: () => void;
  onAcknowledgeRun: (run: LoopRun) => void;
  onBack: () => void;
}
