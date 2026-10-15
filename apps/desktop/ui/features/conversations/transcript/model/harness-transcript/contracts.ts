import type { HarnessLedgerItem, HarnessLedgerTurn } from '../../../../../entities/harness/model/ledger.js';
import type { ThreadActivityEntry } from '../thread-primitives.js';

export type HarnessTurnStatus = 'working' | 'completed' | 'interrupted' | 'failed' | 'cancelled';

export interface FormattedTurnOutcome {
  primary: string;
  secondary?: string;
  tone: 'muted' | 'danger';
}

export type HarnessTranscriptRow =
  | { kind: 'item'; item: HarnessLedgerItem }
  | { kind: 'activity_run'; items: HarnessLedgerItem[]; activities: ThreadActivityEntry[] }
  /** The agent's saved reasoning ("thinking"), shown apart from its answer and its tools. */
  | { kind: 'reasoning'; item: HarnessLedgerItem };

export interface HarnessTranscriptTurn {
  kind: 'turn';
  id: string;
  userItem?: HarnessLedgerItem;
  rows: HarnessTranscriptRow[];
  projection?: HarnessLedgerTurn;
  status?: HarnessTurnStatus;
}

export interface HarnessTranscriptStandalone {
  kind: 'standalone';
  item: HarnessLedgerItem;
}

export type HarnessTranscriptEntry = HarnessTranscriptTurn | HarnessTranscriptStandalone;

export interface GenericContentFallback {
  label: string;
  semanticType: string;
  relation?: string;
  metadataKeys: string[];
  localOutput: boolean;
  complete: boolean;
}
