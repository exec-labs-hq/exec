/**
 * One message of a Run, as the Console reads it from the ledger.
 *
 * The tree is hub-and-spoke, so a message is only ever between a parent and a
 * child, from a person, or from Exec. There is no sibling relation: a row that
 * claims one is not shown.
 */
export type MessageRelation = 'parent' | 'child' | 'user' | 'system';
export type MessageKind = 'directive' | 'question' | 'answer' | 'status' | 'hint' | 'result';
export type MessageAuthority = 'directive' | 'advisory';
export type PromptKind = 'composer' | 'permission' | 'unknown';

export interface OrchestrationMessage {
  messageId: string;
  runId: string;
  runSeq: number;
  fromKind: 'agent' | 'user' | 'system';
  fromWorkerId: string | null;
  fromPath: string;
  toWorkerId: string;
  toPath: string;
  relation: MessageRelation;
  kind: MessageKind;
  authority: MessageAuthority;
  reMessageId: string | null;
  interrupt: boolean;
  text: string;
  resolvedAtMs: number | null;
  createdAtMs: number;
  deliveredAtMs: number | null;
  /** What a question waits at. Present only on a question. */
  promptKind: PromptKind | null;
}

export interface MessagesPage {
  messages: OrchestrationMessage[];
  hasMore: boolean;
}

const RELATIONS = new Set<string>(['parent', 'child', 'user', 'system']);
const KINDS = new Set<string>(['directive', 'question', 'answer', 'status', 'hint', 'result']);
const PROMPTS = new Set<string>(['composer', 'permission', 'unknown']);

/** A question still waiting for an answer. */
export const isOpenQuestion = (message: OrchestrationMessage): boolean =>
  message.kind === 'question' && message.resolvedAtMs === null;

function decodeMessage(value: unknown): OrchestrationMessage | null {
  if (typeof value !== 'object' || value === null) return null;
  const row = value as Record<string, unknown>;
  if (!RELATIONS.has(String(row.relation)) || !KINDS.has(String(row.kind))) return null;
  if (typeof row.messageId !== 'string' || typeof row.runSeq !== 'number') return null;
  const prompt = typeof row.promptKind === 'string' && PROMPTS.has(row.promptKind) ? row.promptKind : null;
  return { ...(row as unknown as OrchestrationMessage), promptKind: prompt as PromptKind | null };
}

/** Rows this renderer cannot read, such as an unknown relation, are dropped. */
export function decodeMessagesPage(value: unknown): MessagesPage {
  const page = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const rows = Array.isArray(page.messages) ? page.messages : [];
  return {
    messages: rows.map(decodeMessage).filter((m): m is OrchestrationMessage => m !== null),
    hasMore: page.hasMore === true,
  };
}
