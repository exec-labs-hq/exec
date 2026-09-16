/** Canonical notification protocol DTOs, independent of inbox presentation. */
export type NotificationShape = 'alert' | 'event';

export type NotificationSeverity = 'action' | 'info';

export interface Notification {
  id: string;
  shape: NotificationShape;
  source: string;
  kind: string;
  severity: NotificationSeverity;
  subjectKind: string;
  subjectId: string;
  groupKey: string | null;
  projectId: string | null;
  reasonCode: string | null;
  /** Ids, counts, and the subject's own name, as JSON. Never prose. */
  params: string;
  itemCount: number;
  occurredAtMs: number;
  resolvedAtMs: number | null;
  readAtMs: number | null;
}

/** The badge and per-source rail counts returned in one round trip. */
export interface NotificationSummary {
  unread: number;
  openBySource: Record<string, number>;
}

/** Which inbox slice a surface is asking for. */
export type InboxFilter =
  | { kind: 'all' }
  | { kind: 'needs_action' }
  | { kind: 'source'; source: string };

/** One open condition reported by a producer after a successful source read. */
export interface OpenCondition {
  kind: string;
  subjectId: string;
  subjectKind: string;
  groupKey?: string | null;
  projectId?: string | null;
  reasonCode?: string | null;
  /** Ids, counts, and the subject's own name. Never prose. */
  params: Record<string, unknown>;
  itemCount?: number;
  occurredAtMs?: number;
}
