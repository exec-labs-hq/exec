import { formatHostDisplayPath } from '../../../platform/tauri/hosts.js';

export interface NoteLocation {
  /** Path a person recognises in the Changes tab, or the full path for a personal note. */
  file: string;
  /** Folder name of the checkout that holds a project note. Personal notes have none. */
  checkout: string | null;
}

const PROJECT_NOTE = /^(.*)\/(\.exec\/memory\/[^/]+)$/;

export function noteLocation(path: string | null | undefined): NoteLocation | null {
  if (!path) return null;
  const clean = formatHostDisplayPath(path);
  const project = PROJECT_NOTE.exec(clean);
  if (!project) return { file: clean, checkout: null };
  const checkout = project[1]!.split('/').filter(Boolean).pop() ?? null;
  return { file: project[2]!, checkout };
}
