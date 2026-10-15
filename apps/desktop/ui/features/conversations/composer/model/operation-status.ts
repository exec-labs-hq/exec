import type { TurnDecision } from '../../transcript/model/agent-turn.js';
import type { TurnActivityLog } from '../../transcript/model/turn-activity.js';

/** What an action does, so the surface can pick its icon without parsing a label. */
export type OperationActionKind = 'open' | 'close' | 'retry' | 'settings' | 'keep' | 'undo';

export interface OperationAction {
  kind: OperationActionKind;
  /** The accessible name and tooltip. Actions are icon-only. */
  label: string;
  onClick: () => void;
}

export interface ComposerOperationStatus {
  summaryMode?: 'activity' | 'phase';
  progressLabel?: string;
  thumbnails?: readonly { src: string; alt: string }[];
  documentTitle: string;
  label: string;
  detail: string | null;
  state: 'working' | 'completed' | 'failed' | 'stopped';
  activities: TurnActivityLog;
  actions: readonly OperationAction[];
  decision: TurnDecision | null;
  onRespond: (requestId: string, response: Record<string, unknown>) => Promise<void>;
}
