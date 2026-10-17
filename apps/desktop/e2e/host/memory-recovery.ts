import { createHash } from 'node:crypto';
import type { MemoryRecoveryConflict } from '../../ui/features/memory/model/recovery.js';
import { assertFreshReadRef, noteContentHash, noteReadIdentity, type MemoryNote, type NoteReadRef, STALE_NOTE_ERROR } from './memory-notes.js';

export interface SeededMemoryConflict {
  operation_id: string;
  state: 'conflict' | 'resolved';
  resolved_token?: string;
  resolved_at?: number;
  result_id?: string;
  targets: { note_id: string; intended_body: string | null; remove?: boolean; unavailable?: boolean }[];
}
interface MemoryState { notes: MemoryNote[]; recoveryConflicts: SeededMemoryConflict[] }
const failure = (code: string, message: string) => ({ code, message, retryable: false });

function snapshot(memory: MemoryState, conflict: SeededMemoryConflict): MemoryRecoveryConflict {
  const targets = conflict.targets.map((target) => {
    const note = memory.notes.find((candidate) => candidate.id === target.note_id);
    if (!note || target.unavailable) return null;
    return {
      scope_kind: note.scope_kind, scope_id: note.scope_id, title: note.title,
      current_body: note.body, intended_body: target.intended_body,
      remove: target.remove ?? false, preview_truncated: false,
    };
  });
  if (targets.some((target) => target === null)) return { operation_id: conflict.operation_id, resolution_token: null, targets: [] };
  // Bind every affected current file and the interrupted intent, as native snapshot/token do.
  const material = conflict.targets.map((target) => {
    const note = memory.notes.find((candidate) => candidate.id === target.note_id)!;
    return [target, note.revision, noteContentHash(note)];
  });
  return {
    operation_id: conflict.operation_id,
    resolution_token: createHash('sha256').update(JSON.stringify([conflict.operation_id, material])).digest('hex'),
    targets: targets.filter((target) => target !== null),
  };
}

export function listMemoryRecovery(memory: MemoryState, note: MemoryNote): MemoryRecoveryConflict[] {
  return memory.recoveryConflicts.filter((conflict) => conflict.state === 'conflict'
    && conflict.targets.some((target) => target.note_id === note.id)).slice(0, 8).map((conflict) => snapshot(memory, conflict));
}

export function assertNoMemoryRecovery(memory: MemoryState, note: MemoryNote): void {
  if (listMemoryRecovery(memory, note).length) throw failure('conflict', 'This memory has an unresolved recovery conflict');
}

export function resolveMemoryRecovery(memory: MemoryState, args: Record<string, unknown>, now: number): { resolved: true } {
  const ref = args.read_ref as NoteReadRef | undefined;
  const anchor = memory.notes.find((note) => typeof ref?.read_token === 'string'
    && ref.read_token.startsWith(`${noteReadIdentity(note)}-r`));
  if (!anchor) throw { ...STALE_NOTE_ERROR };
  assertFreshReadRef(anchor, ref);
  const conflict = memory.recoveryConflicts.find((candidate) => candidate.operation_id === args.operation_id);
  if (!conflict) throw failure('not_found', 'Interrupted change not found');
  if (!conflict.targets.some((target) => target.note_id === anchor.id)) {
    throw failure('unauthorized', 'The interrupted change affects another memory');
  }
  if (conflict.state === 'resolved' && conflict.resolved_token === args.resolution_token) return { resolved: true };
  if (conflict.state !== 'conflict') throw failure('conflict', 'This change is no longer awaiting resolution');
  const current = snapshot(memory, conflict);
  if (!current.resolution_token || current.resolution_token !== args.resolution_token) {
    throw failure('conflict', 'An affected memory changed. Read the current files again before resolving');
  }
  // Deliberately preserve current notes and the interrupted payload; only settle the operation.
  conflict.state = 'resolved';
  conflict.resolved_token = current.resolution_token;
  conflict.resolved_at = now;
  return { resolved: true };
}

export function memoryRecoveryEvents(memory: MemoryState, note: MemoryNote) {
  return memory.recoveryConflicts.filter((conflict) => conflict.state === 'resolved'
    && (conflict.result_id ?? conflict.targets[0]?.note_id) === note.id).map((conflict) => ({
    id: `resolve:${conflict.operation_id}`, action: 'recovery_resolved', actor: { kind: 'user', harness_id: null },
    via: 'ui', detail: { interrupted_operation_id: conflict.operation_id, resolution: 'kept_current' },
    created_at: conflict.resolved_at,
  }));
}
