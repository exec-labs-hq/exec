import { MemoryWriteConflict } from '../api/checkedWrite.js';
import type { MemoryRecord, MemoryScopeKind } from './types.js';

export const CREATE_MEMORY_SUBMIT_LABEL = 'Save memory';
export const EDIT_MEMORY_SUBMIT_LABEL = 'Save changes';

export interface MemoryFormDraft {
  title: string;
  body: string;
  labels: string;
  appliesWhen: string;
  refs: string;
  scopeKind: MemoryScopeKind;
  scopeId: string | null;
}

export function createInitialMemoryDraft(activeProjectId?: string | null): MemoryFormDraft {
  const hasActiveProject = activeProjectId !== null && activeProjectId !== undefined;
  return {
    title: '',
    body: '',
    labels: '',
    appliesWhen: '',
    refs: '',
    scopeKind: hasActiveProject ? 'project' : 'user_global',
    scopeId: hasActiveProject ? activeProjectId : null,
  };
}

export function formatDraftRefs(refs: readonly string[]): string {
  return refs.join(', ');
}

export function draftFromMemoryRecord(
  memory: MemoryRecord,
  fallbackProjectId?: string | null,
): MemoryFormDraft {
  return {
    title: memory.title,
    body: memory.body,
    labels: memory.labels.join(', '),
    appliesWhen: memory.applies_when ?? '',
    refs: formatDraftRefs(memory.refs),
    scopeKind: memory.scope_kind,
    scopeId: memory.scope_kind === 'project' ? memory.scope_id ?? null : fallbackProjectId ?? null,
  };
}

export function parseDraftLabels(value: string): string[] {
  return value.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
}

export function parseDraftRefs(value: string): string[] {
  return value.split(/[,\n]+/).map((item) => item.trim()).filter(Boolean);
}

export function validateMemoryDraft(draft: MemoryFormDraft): string | null {
  if (!draft.title.trim()) {
    return 'Enter a title for this memory.';
  }
  if (!draft.body.trim()) {
    return 'Enter a lesson for this memory.';
  }
  if (draft.scopeKind === 'project' && !draft.scopeId) {
    return 'Choose a project for this memory.';
  }
  return null;
}

export function buildMemoryDraftPayload(draft: MemoryFormDraft): {
  title: string;
  body: string;
  labels: string[];
  applies_when: string | null;
  refs: string[];
  scope_kind: MemoryScopeKind;
  scope_id: string | null;
} {
  return {
    title: draft.title.trim(),
    body: draft.body.trim(),
    labels: parseDraftLabels(draft.labels),
    applies_when: draft.appliesWhen.trim() || null,
    refs: parseDraftRefs(draft.refs),
    scope_kind: draft.scopeKind,
    scope_id: draft.scopeKind === 'project' ? draft.scopeId : null,
  };
}

export function memoryErrorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof MemoryWriteConflict) {
    return cause.message;
  }
  return fallback;
}

export function formatMemoryWriteError(cause: unknown, fallback = 'Unable to save memory.'): string {
  if (cause instanceof MemoryWriteConflict) {
    return cause.message;
  }
  if (cause instanceof Error) {
    if (/same content/i.test(cause.message)) {
      return 'A memory with this title and lesson already exists.';
    }
    if (/catalog is incomplete/i.test(cause.message)) {
      return 'Some memory files in this project could not be read. Check the files and try again.';
    }
    if (/no usable project checkout/i.test(cause.message)) {
      return 'This project folder is not available on this Mac.';
    }
  }
  return fallback;
}
