import type { OrchestrationMessage, PersonalResource } from '../../orchestration/public.js';

/** The only shapes that may reach personal DOM, copy, export, notices or speech. */
export interface PersonalAttachment { name: string; path?: string; isPastedText?: boolean }

export interface PersonalMessage {
  readonly kind: 'message';
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  /** Identifies an assistant reply across its live and saved forms, so its interactive views keep their state. */
  readonly viewKey?: string;
  /** Unix seconds the message was saved, for the footer timestamp. */
  readonly createdAt?: number;
  readonly attachments?: readonly PersonalAttachment[];
}

export interface PersonalQuestion {
  readonly kind: 'question';
  readonly id: string;
  readonly workerId: string;
  readonly text: string;
  readonly message: OrchestrationMessage;
}

/** A resolved result descriptor. `workerId` is null for the Task inventory. */
export interface PersonalResult {
  readonly kind: 'result';
  readonly id: string;
  readonly workerId: string | null;
  readonly generation: number | null;
  readonly reportRevision: number | null;
  readonly resource: PersonalResource;
}

export interface PersonalDecision {
  readonly kind: 'decision';
  readonly id: string;
  readonly decision: 'approval' | 'question';
  readonly state: 'pending' | 'answered';
  readonly prompt: string;
  readonly answer: string;
}

export type PersonalTone = 'neutral' | 'active' | 'success' | 'warning' | 'danger';

export interface PersonalWorkRow {
  /** Canonical worker id, without any `queued_` presentation prefix. */
  readonly workerId: string;
  /** Id native operations such as stop and questions know this row by. */
  readonly presentationId: string;
  readonly depth: number;
  readonly title: string;
  /** The coding agent running this worker, for its icon. Null when native did not say. */
  readonly harnessId?: string | null;
  readonly label: string;
  readonly tone: PersonalTone;
  readonly cause: string | null;
  readonly canStop: boolean;
  readonly canRetry: boolean;
  readonly canSteer: boolean;
  readonly needsAnswer: boolean;
  readonly generation: number;
  readonly questions: readonly PersonalQuestion[];
  readonly results: readonly PersonalResult[];
  readonly missing: readonly string[];
}

export interface PersonalWork {
  readonly kind: 'work';
  /** The anchoring ledger item id, or `pending` before a receipt is loaded. */
  readonly id: string;
  readonly pending: boolean;
  readonly rows: readonly PersonalWorkRow[];
}

export interface PersonalError {
  readonly kind: 'error';
  readonly id: string;
  readonly message: string;
}

export type PersonalContent = PersonalMessage | PersonalWork | PersonalDecision | PersonalResult | PersonalError;

/** Typed host port: the owner (worker receipt) is passed, never a path or URL. */
export interface PersonalResourceOpenRequest {
  readonly conversationId: string;
  readonly workerId: string | null;
  readonly generation: number | null;
  readonly reportRevision: number | null;
  readonly resource: PersonalResource;
}
export type PersonalResourceOpenPort = (request: PersonalResourceOpenRequest) => void;
