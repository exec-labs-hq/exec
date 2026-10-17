import { noteReadRef, type MemoryNote } from '../host/memory-notes.js';

/** One active project note whose read reference is derived, never hand-written. */
export function createSeedMemoryNotes(nowSec: number): MemoryNote[] {
  const note: MemoryNote = {
    path: '/workspace/.exec/memory/bounded-ipc.md',
    read_ref: { read_token: '', revision: 1, content_hash: '' },
    id: 'mem-1',
    scope_kind: 'project',
    scope_id: 'repo-1',
    title: 'Bounded IPC Watchdog Rule',
    body: 'Always invoke finite host commands through invokeFinite with the 45s watchdog.',
    labels: ['ipc', 'reliability'],
    applies_when: 'Writing renderer-to-host IPC calls',
    refs: ['apps/desktop/ui/platform/tauri/client.ts'],
    status: 'active',
    revision: 1,
    confirmed_count: 3,
    archived_at: null,
    superseded_by: null,
    created_by: { kind: 'user', harness_id: null },
    helpful_count: 2,
    harmful_count: 0,
    created_at: nowSec - 7200,
    updated_at: nowSec - 1800,
    last_used_at: nowSec - 300,
  };
  note.read_ref = noteReadRef(note);
  return [note];
}
