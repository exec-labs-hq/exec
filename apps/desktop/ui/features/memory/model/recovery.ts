import type { MemoryScopeKind } from './types.js';

export interface MemoryRecoveryTarget {
  scope_kind: MemoryScopeKind;
  scope_id: string | null;
  title: string;
  current_body: string | null;
  intended_body: string | null;
  remove: boolean;
  preview_truncated: boolean;
}

export interface MemoryRecoveryConflict {
  operation_id: string;
  resolution_token: string | null;
  targets: MemoryRecoveryTarget[];
}
