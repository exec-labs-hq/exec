import type { Editor } from '@exec-studio/core/editor';
import type { SceneNode } from '@exec-studio/scene-graph';
import type { ComposerContextItem } from '../../../conversations/composer/context/public.js';
import type { CanvasSelectionChip } from '../../agent/model/contracts.js';
import { MAX_SELECTION } from '../../agent/model/start-request.js';

export const CHIP_VISIBLE = 8;
/** The structured selection limit of `CanvasAgentStart` (contracts section 4). */
export const SELECTION_STRUCTURE_BOUND = MAX_SELECTION;
export const OVERFLOW_ID = 'canvas:more';
export const HERE_ID = 'canvas:here';
/** The chip that attaches the focused canvas to a chat message; removing it releases the focus. */
export const CANVAS_CONTEXT_ID = 'canvas:context';
/** The generate-here placement chip; its coordinates travel only in the snapshot's `placement`. */
export const HERE_ITEM: ComposerContextItem = { id: HERE_ID, label: 'Here', detail: 'Placement: here', text: '', glyph: 'here' };
const CHIP_LABEL = 40;
const STRUCTURE_LABEL = 120;

/** What one submit carries: the live identity it was captured under, and the chips shown. */
export interface CanvasComposerSnapshot {
  identity: CanvasComposerIdentity;
  revision: number;
  chips: readonly CanvasSelectionChip[];
  /** Where generate-here asked new content to start; consumed and verified with the chips. */
  placement: { at: { x: number; y: number } } | null;
  /** More layers are chosen than a request can carry; submit refuses instead of truncating. */
  overLimit: boolean;
}
export interface CanvasComposerIdentity {
  lifetimeKey: string;
  tabId: string;
  projectId: string;
  pageId: string;
  session: object;
  editor: Editor;
}

export function chipKind(node: { type: string; fills?: SceneNode['fills'] }): CanvasSelectionChip['kind'] {
  if (node.type === 'GROUP') return 'group';
  if (node.type === 'TEXT') return 'text';
  if (node.fills?.some((fill) => fill.type === 'IMAGE')) return 'image';
  if (node.type === 'FRAME' || node.type === 'COMPONENT' || node.type === 'INSTANCE' || node.type === 'SECTION') return 'frame';
  return 'shape';
}

/** Layer names are hostile text: control characters never reach a chip or a prompt. */
export function chipLabel(name: string, limit: number): string {
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

/**
 * Existing nodes among the selection and the explicit mentions, selection first, deduplicated. Stops
 * building structure at the bound; `overLimit` reports that more exist, and nothing is silently cut.
 */
export function selectionChips(editor: Editor, mentionIds: readonly string[]): { chips: CanvasSelectionChip[]; overLimit: boolean } {
  const chips: CanvasSelectionChip[] = [];
  const seen = new Set<string>();
  for (const id of [...editor.state.selectedIds, ...mentionIds]) {
    if (seen.has(id)) continue;
    seen.add(id);
    const node = editor.graph.getNode(id);
    if (!node) continue;
    if (chips.length >= SELECTION_STRUCTURE_BOUND) return { chips, overLimit: true };
    chips.push({ nodeId: id, label: chipLabel(node.name, STRUCTURE_LABEL), kind: chipKind(node) });
  }
  return { chips, overLimit: false };
}

/** The chips as composer items: the first eight, then one `+N` chip for the rest. */
export function chipItems(chips: readonly CanvasSelectionChip[], overLimit: boolean): ComposerContextItem[] {
  const items: ComposerContextItem[] = chips.slice(0, CHIP_VISIBLE).map((chip) => ({
    id: `canvas:${chip.nodeId}`,
    label: chipLabel(chip.label, CHIP_LABEL),
    detail: `${chip.label} (${chip.kind})`,
    text: '',
    glyph: chip.kind,
  }));
  const extra = chips.length - CHIP_VISIBLE;
  if (extra > 0) {
    items.push({
      id: OVERFLOW_ID, label: `+${extra}${overLimit ? '+' : ''}`,
      detail: `${extra} more selected layers`, text: '', glyph: 'more',
    });
  }
  return items;
}
