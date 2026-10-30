import type { HarnessContentBlock } from './content.js';

/** Who wrote a ledger item's content, mirroring the ledger's `content_origin` values. */
export type HarnessContentOrigin =
  | 'human_provided'
  | 'harness_generated'
  | 'repository_derived'
  | 'external_attachment'
  | 'system_generated';

export interface HarnessLedgerItem {
  id: string;
  sequence: number;
  source: 'user' | 'harness' | 'host';
  kind: string;
  turnId: string | null;
  parentItemId: string | null;
  textContent: string | null;
  payloadJson: string | null;
  contentSha256: string | null;
  /** Unix seconds from the persisted ledger, independent of runtime event clocks. */
  createdAt: number;
  recovered?: boolean;
  postSettlement?: boolean;
  /** Absent means a person's own words, which is how every item rendered before origins existed. */
  contentOrigin?: HarnessContentOrigin;
  contentBlocks: HarnessContentBlock[];
  contentBlocksTruncated: boolean;
}

export interface HarnessLedgerTurn {
  id: string;
  userItemId: string;
  ordinal: number;
  lifecycleState: string | null;
  terminalState: 'completed' | 'interrupted' | 'failed' | 'cancelled' | null;
  terminalAssistantContract: 'required' | 'optional' | 'not_applicable' | null;
  outputDisposition:
    | 'present'
    | 'recovered'
    | 'partial'
    | 'missing'
    | 'unverified_empty'
    | 'intentionally_empty'
    | null;
  integrityState: string | null;
  integrityCode: string | null;
  /** The specific fault that quarantined this turn, refining `integrityCode`. */
  integrityCategory: string | null;
  /** The offending event's id, when the fault was attributable to one event. */
  integrityEventId: string | null;
  /** Bounded, content-free structural detail, interpreted by category. */
  integrityDetail: string | null;
  /** Unix seconds from the persisted turn projection. */
  settledAt: number | null;
  completedAt: number | null;
}

/** Current child-agent task state, separate from the parent's transcript ledger. */
export interface HarnessSubagentTask {
  id: string;
  spawnTurnId: string;
  label: string;
  role: string | null;
  status: 'working' | 'waiting' | 'idle' | 'completed' | 'failed' | 'interrupted';
  startedAt: number;
  updatedAt: number;
  completedAt: number | null;
}
