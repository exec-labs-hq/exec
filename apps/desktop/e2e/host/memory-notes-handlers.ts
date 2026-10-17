import {
  applyNoteEdit,
  assertFreshReadRef,
  commitNoteChange,
  type MemoryNote,
  type MemoryNoteEdit,
  STALE_NOTE_ERROR,
} from './memory-notes.js';
import type { PlaywrightTauriHost } from './tauri-host.js';
import { assertNoMemoryRecovery, listMemoryRecovery, memoryRecoveryEvents, resolveMemoryRecovery } from './memory-recovery.js';

type Args = Record<string, unknown>;

const strings = (value: unknown): string[] | undefined => (Array.isArray(value) ? value.map(String) : undefined);

const invalid = (message: string) => ({ code: 'invalid_argument', message, retryable: false });

/**
 * Native memory_update/memory_create take a whole draft (PatchArgs -> RawDraft::tidy):
 * title, body and scope_kind are required, omitted labels/refs/applies_when reset to empty,
 * a project scope needs a scope_id, and a user-global scope drops it.
 */
function draftFromArgs(args: Args): Required<MemoryNoteEdit> {
  if (typeof args.title !== 'string' || typeof args.body !== 'string') throw invalid('title and body are required');
  if (args.scope_kind !== 'project' && args.scope_kind !== 'user_global') throw invalid('scope_kind is required');
  const scopeId = typeof args.scope_id === 'string' ? args.scope_id.trim() : '';
  if (args.scope_kind === 'project' && scopeId === '') throw invalid('choose a project for this memory');
  return {
    title: args.title, body: args.body, labels: strings(args.labels) ?? [], refs: strings(args.refs) ?? [],
    applies_when: typeof args.applies_when === 'string' ? args.applies_when : null,
    scope_kind: args.scope_kind, scope_id: args.scope_kind === 'project' ? scopeId : null,
  };
}

export function registerMemoryNoteHandlers(host: PlaywrightTauriHost): void {
  const { memory } = host.state;
  const notes = memory.notes;
  const nowSec = host.state.nowSec;

  const find = (id: unknown): MemoryNote => {
    const note = notes.find((candidate) => candidate.id === id);
    if (!note) throw { code: 'not_found', message: 'That note no longer exists.', retryable: false };
    return note;
  };

  /** Consumes the one-shot conflict flag, then enforces read-reference freshness. */
  const checkWrite = (note: MemoryNote, args: Args): void => {
    if (memory.conflictOnNextWrite) {
      memory.conflictOnNextWrite = false;
      throw { ...STALE_NOTE_ERROR };
    }
    assertFreshReadRef(note, args.read_ref);
    assertNoMemoryRecovery(memory, note);
  };

  host.registerHandler('memory_search', async (args) => {
    const q = String(args.query ?? '').toLowerCase();
    const filtered = notes.filter((m) => !q || m.title.toLowerCase().includes(q) || m.body.toLowerCase().includes(q));
    return {
      results: filtered.map((m) => ({
        path: m.path, read_ref: m.read_ref, memory_id: m.id, title: m.title, body: m.body,
        labels: m.labels, applies_when: m.applies_when, scope: m.scope_kind, scope_id: m.scope_id,
        project_name: 'exec-monorepo', why_matched: ['Matched keyword'], updated_at: m.updated_at, score: 0.95,
      })),
      next_cursor: null, truncated: false, total_matches: filtered.length,
      refine_hint: null, known_labels: ['ipc', 'reliability'], reranked: true, project: null,
    };
  });
  host.registerHandler('memory_list', async (args) => {
    const status = args?.status as string | undefined;
    const query = typeof args?.query === 'string' ? args.query.trim().toLowerCase() : '';
    const matches = (m: MemoryNote): boolean =>
      !query || m.title.toLowerCase().includes(query) || m.body.toLowerCase().includes(query);
    return {
      memories: notes.filter((m) => (!status || status === 'all' || m.status === status) && matches(m)),
      counts: {
        active: notes.filter((m) => m.status === 'active').length,
        archived: notes.filter((m) => m.status === 'archived').length,
        all: notes.length,
      },
      next_cursor: null,
    };
  });
  host.registerHandler('memory_get', async (args) => {
    const found = find(args.memory_id);
    return {
      memory: found, evidence: memory.candidateDetail.evidence,
      events: [
        { id: 'mev-1', action: 'created', actor: { kind: 'user', harness_id: null }, via: 'ui', detail: null, created_at: found.created_at },
        ...memoryRecoveryEvents(memory, found),
      ],
      person_feedback: null, recovery_conflicts: listMemoryRecovery(memory, found),
    };
  });
  host.registerHandler('memory_create', async (args) => {
    const id = `mem-${notes.length + 1}`;
    const created: MemoryNote = {
      path: `/workspace/.exec/memory/${id}.md`,
      read_ref: { read_token: '', revision: 1, content_hash: '' },
      id, scope_kind: 'project', scope_id: 'repo-1',
      title: 'New Memory', body: '', labels: [], applies_when: null, refs: [],
      status: 'active', revision: 0, confirmed_count: 1, archived_at: null, superseded_by: null,
      created_by: { kind: 'user', harness_id: null },
      helpful_count: 0, harmful_count: 0, created_at: nowSec, updated_at: nowSec, last_used_at: null,
    };
    applyNoteEdit(created, draftFromArgs(args));
    notes.unshift(commitNoteChange(created, nowSec));
    return created;
  });
  host.registerHandler('memory_update', async (args) => {
    const note = find(args.memory_id);
    const draft = draftFromArgs(args);
    checkWrite(note, args);
    return commitNoteChange(applyNoteEdit(note, draft), nowSec + 10);
  });
  host.registerHandler('memory_archive', async (args) => {
    const note = find(args.memory_id);
    checkWrite(note, args);
    note.status = 'archived';
    note.archived_at = nowSec;
    return commitNoteChange(note, nowSec + 10);
  });
  host.registerHandler('memory_restore', async (args) => {
    const note = find(args.memory_id);
    checkWrite(note, args);
    note.status = 'active';
    note.archived_at = null;
    return commitNoteChange(note, nowSec + 10);
  });
  host.registerHandler('memory_conflict_resolve', async (args) => resolveMemoryRecovery(memory, args, nowSec));
  host.registerHandler('memory_feedback', async () => ({ recorded: true }));
}
