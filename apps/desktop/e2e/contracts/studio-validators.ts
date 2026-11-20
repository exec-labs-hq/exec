import {
  array, boolean, count, invalid, nullable, object, record, text, type Validator,
} from './schema.js';

const nativeId: Validator = (v, p) => {
  text(v, p);
  if (!v || Buffer.byteLength(v as string, 'utf8') > 128) invalid(p, 'native identifier (1-128 bytes)');
};
/** Mirrors watcher::persisted_file, including canonical page journal names. */
const persistedFile: Validator = (v, p) => {
  text(v, p);
  if (v !== 'canvas.json' && !/^pages\/[0-9]{3,6}-[a-z0-9]+(?:-[a-z0-9]+)*\.jsonl$/.test(v as string)) {
    invalid(p, 'persisted canvas file');
  }
};
const history = object({
  revision: count, canUndo: boolean, canRedo: boolean, undoLabel: nullable(text), redoLabel: nullable(text),
});
const conflict = object({
  externalChangedFiles: array(persistedFile),
  mergeConflicts: array(object({ pageId: nativeId, file: (v, p) => {
    persistedFile(v, p);
    if (!(v as string).startsWith('pages/')) invalid(p, 'page journal');
  } })),
});
const origin = object({ actor: (v, p) => {
  text(v, p);
  if (!/^(person|agent|system):\S+$/.test(v as string)) invalid(p, 'actor identity');
}, label: (v, p) => {
  text(v, p);
  if (!v) invalid(p, 'nonempty label');
} }, { clientId: nativeId, runId: nativeId, drawingPageId: nativeId, drawingTitle: boolean });

export function validateStudioHistory(value: unknown): void { history(value, 'StudioHistoryState'); }
export function validateStudioConflict(value: unknown): void { conflict(value, 'StudioConflictState'); }
export function validateStudioOpenResult(value: unknown): void {
  object({ projectId: nativeId, title: (v, p) => {
    text(v, p);
    if (!v || [...v as string].length > 256) invalid(p, 'title (1-256 characters)');
  }, update: text, history, conflict })(value, 'StudioProjectOpenResult');
}
export function validateStudioHistoryResult(value: unknown, requireUpdate: boolean): void {
  const required: Record<string, Validator> = { history };
  if (requireUpdate) required.update = text;
  object(required, requireUpdate ? { label: text } : {})(value, 'StudioHistoryResult');
}
export function validateStudioProjectEditResult(value: unknown): void {
  object({ update: text, history }, { id: nativeId })(value, 'StudioProjectEditResult');
}
export function validateStudioSyncEvent(value: unknown): void {
  object({ projectId: nativeId, update: text, origin }, { clientId: nativeId })(value, 'studio://sync');
  const event = record(value, 'studio://sync');
  const owner = record(event.origin, 'studio://sync.origin');
  if (event.clientId !== undefined && owner.clientId !== undefined && event.clientId !== owner.clientId) {
    invalid('studio://sync.clientId', 'the same clientId as origin.clientId');
  }
}
export function validateStudioHistoryEvent(value: unknown): void {
  object({ projectId: nativeId, clientId: nativeId, history })(value, 'studio://history');
}
export function validateStudioConflictEvent(value: unknown): void {
  object({ projectId: nativeId, conflict })(value, 'studio://conflict');
}
