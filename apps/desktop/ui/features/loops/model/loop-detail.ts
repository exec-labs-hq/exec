import type { LoopView } from './contracts.js';

/** Callback-only schedule definition page contract. Route ownership remains with LoopsRoot. */
export interface LoopDetailPageProps {
  loop: LoopView;
  busy: boolean;
  onEdit: () => void;
  onTogglePause: () => void;
  onDelete: () => void;
  onOpenBoard: () => void;
  onBack: () => void;
}
