import type { HarnessLedgerItem, HarnessLedgerTurn, HarnessSubagentTask } from './ledger.js';

export interface HarnessConversationBinding {
  id: string;
  threadId: string;
  title: string;
  harnessId: string;
  nativeSessionId: string | null;
  selectedModelId: string | null;
  adapterVersion: string | null;
  state: string;
  lastSequence: number;
  createdAt: number;
  updatedAt: number;
}

/** How much durable work a saved conversation is doing right now. */
export type ConversationListActivity = 'working' | 'preparing' | 'needs_attention' | 'idle';

/** One compact row in the Conversations list. Metadata only, never a timeline. */
export interface ConversationListItem {
  conversationId: string;
  title: string;
  agentId: string | null;
  /** Last-known human label; null when Exec has never seen this agent's catalog. */
  agentDisplayName: string | null;
  modelId: string | null;
  modelDisplayName: string | null;
  activity: ConversationListActivity;
  updatedAt: number;
  isActive: boolean;
}

export interface ConversationListPage {
  items: ConversationListItem[];
  /** Null at the end of history. Opaque: it carries no authority. */
  nextCursor: string | null;
}

/** The page size the Conversations list requests. Rust owns the hard bound. */
export const CONVERSATION_PAGE_SIZE = 50;

export interface HarnessConversationSnapshot {
  binding: HarnessConversationBinding;
  items: HarnessLedgerItem[];
  turns: HarnessLedgerTurn[];
  /** Optional while restoring a snapshot written before task projection support. */
  tasks?: HarnessSubagentTask[];
  /** Native-owned: archived history that must never accept new work. Absent means writable. */
  readOnly?: boolean;
}
