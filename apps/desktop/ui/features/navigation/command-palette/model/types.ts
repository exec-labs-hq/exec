import type { IconType } from '@astryxdesign/core/Icon';
import type { SearchableItem } from '@astryxdesign/core/Typeahead';

export type PaletteKind = 'task' | 'worktree' | 'project' | 'page';

/** What happens when a result is chosen. Kept as data so selection stays a pure lookup. */
export type PaletteAction =
  | { type: 'navigate'; target: string }
  | { type: 'open-task'; conversationId: string }
  | { type: 'start-work'; repositoryId: string };

export interface PaletteAux {
  /** Section heading. Sections appear in the order their first result appears. */
  group: string;
  kind: PaletteKind;
  icon: IconType;
  /** Secondary line, for example the project and branch of a worktree. */
  detail?: string;
  /** Milliseconds since epoch. Drives Recent ordering and the trailing timestamp. */
  updatedAt?: number;
  /** Extra match terms that are not displayed. */
  keywords: readonly string[];
  action: PaletteAction;
}

export type PaletteItem = SearchableItem<PaletteAux> & { auxiliaryData: PaletteAux };
