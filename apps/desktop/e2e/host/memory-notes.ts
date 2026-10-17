import { createHash } from 'node:crypto';

export interface NoteReadRef {
  read_token: string;
  revision: number;
  content_hash: string;
}

export interface MemoryNote {
  path: string;
  read_ref: NoteReadRef;
  id: string;
  scope_kind: 'project' | 'user_global';
  scope_id: string | null;
  title: string;
  body: string;
  labels: string[];
  applies_when: string | null;
  refs: string[];
  status: 'active' | 'archived';
  revision: number;
  confirmed_count: number;
  archived_at: number | null;
  superseded_by: string | null;
  created_by: { kind: 'user'; harness_id: null };
  helpful_count: number;
  harmful_count: number;
  created_at: number;
  updated_at: number;
  last_used_at: number | null;
}

export type MemoryNoteEdit = Partial<Pick<
  MemoryNote,
  'title' | 'body' | 'labels' | 'scope_kind' | 'scope_id' | 'applies_when' | 'refs'
>>;

export const STALE_NOTE_ERROR = { code: 'conflict', message: 'This note changed since you opened it.', retryable: false } as const;

const HASHED_FIELDS = ['title', 'body', 'labels', 'scope_kind', 'scope_id', 'applies_when', 'refs', 'status'] as const;

/** Content hash over every user-visible field, so any edit yields a new hash. */
export function noteContentHash(note: MemoryNote): string {
  const material = JSON.stringify(HASHED_FIELDS.map((field) => note[field]));
  return `h-${createHash('sha256').update(material).digest('hex').slice(0, 16)}`;
}

export function noteReadRef(note: MemoryNote): NoteReadRef {
  return { read_token: `${noteReadIdentity(note)}-r${note.revision}`, revision: note.revision, content_hash: noteContentHash(note) };
}

/** Native read tokens pin one note/file; identical content must never identify another note. */
export function noteReadIdentity(note: MemoryNote): string {
  return `tok-${createHash('sha256').update(JSON.stringify([note.id, note.path])).digest('hex').slice(0, 16)}`;
}

/** Records one write: bumps the revision and issues the matching fresh read reference. */
export function commitNoteChange(note: MemoryNote, updatedAt: number): MemoryNote {
  note.revision += 1;
  note.updated_at = updatedAt;
  note.read_ref = noteReadRef(note);
  return note;
}

/** Applies a write made by someone else, so renderer-held references go stale. */
export function touchNoteExternally(note: MemoryNote, updatedAt: number, edit: MemoryNoteEdit): MemoryNote {
  return commitNoteChange(applyNoteEdit(note, edit), updatedAt);
}

export function applyNoteEdit(note: MemoryNote, edit: MemoryNoteEdit): MemoryNote {
  if (edit.title !== undefined) note.title = edit.title;
  if (edit.body !== undefined) note.body = edit.body;
  if (edit.labels !== undefined) note.labels = [...edit.labels];
  if (edit.refs !== undefined) note.refs = [...edit.refs];
  if (edit.applies_when !== undefined) note.applies_when = edit.applies_when;
  if (edit.scope_kind !== undefined) {
    note.scope_kind = edit.scope_kind;
    note.scope_id = edit.scope_kind === 'project' ? edit.scope_id ?? null : null;
  }
  return note;
}

/** Throws the native conflict error unless `ref` is exactly the note's current read reference. */
export function assertFreshReadRef(note: MemoryNote, ref: unknown): void {
  const current = noteReadRef(note);
  const given = ref as Partial<NoteReadRef> | null | undefined;
  const fresh = typeof given === 'object' && given !== null
    && given.read_token === current.read_token
    && given.revision === current.revision
    && given.content_hash === current.content_hash;
  if (!fresh) throw { ...STALE_NOTE_ERROR };
}
