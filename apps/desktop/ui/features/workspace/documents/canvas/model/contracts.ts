/**
 * Public contracts for the shared Markdown canvas.
 *
 * Both Plan and workspace Markdown documents use this surface. The document
 * remains the source of truth; these types describe only its editor binding.
 */
import type {
  CanvasBlock,
  CanvasHeading,
  CanvasStructure,
} from '../structure/model.js';
import type {
  PlanEdit,
  PlanEditResult,
} from '../protocol/edits.js';

/** Source mode shows the exact bytes; document mode renders them. */
export type CanvasDisplay = 'document' | 'source';

export interface EditorRange {
  text: string;
  from: number;
  to: number;
}

export interface CanvasApi {
  insertText: (at: number, text: string) => boolean;
  length: () => number;
  revealText: (text: string) => boolean;
  range: () => EditorRange | null;
  applyRange: (next: EditorRange) => boolean;
  undo: () => boolean;
  redo: () => boolean;
  focus: () => void;
  focusEnd: () => void;
  headings: () => CanvasHeading[];
  structure: () => CanvasStructure;
  blockAtPos: (pos: number) => CanvasBlock | null;
  blockAtLine: (line: number) => CanvasBlock | null;
  applyEdits: (edits: readonly PlanEdit[]) => PlanEditResult;
  scrollToHeading: (address: string, topOffset?: number) => boolean;
  setDisplay: (display: CanvasDisplay) => void;
}

export interface UseCanvasOptions {
  value: string;
  onChange?: (value: string) => void;
  onSelectionChange?: (selection: { section: string; text: string } | null) => void;
  readOnly?: boolean;
  placeholder?: string;
  dark: boolean;
  onStructureChange?: (structure: CanvasStructure) => void;
  onActiveHeadingChange?: (address: string | null) => void;
  protectChecklist?: boolean;
  onChecklistEditBlocked?: () => void;
  onSaveRequest?: () => void;
}

export interface CanvasBinding {
  containerRef: (element: HTMLDivElement | null) => void;
  api: CanvasApi;
}
