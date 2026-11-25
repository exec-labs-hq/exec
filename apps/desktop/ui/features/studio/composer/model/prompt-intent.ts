import type { CanvasPromptIntent } from '../../model/chrome.js';

export interface PromptIntentGraph {
  getNode: (id: string) => { type: string; fills?: ReadonlyArray<{ type: string }> } | undefined;
}
export interface PromptIntentContext {
  selectedIds?: ReadonlySet<string>;
  generating?: ReadonlySet<string>;
}
export type PromptIntentRefusal = 'no_selection' | 'bad_point' | 'node_missing' | 'not_fill_target' | 'not_image' | 'generating';
export type PromptIntentResolution =
  | { ok: true; nodeIds: readonly string[]; placement: { at: { x: number; y: number } } | null; draft: string }
  | { ok: false; reason: PromptIntentRefusal };

/** The node types a generation can fill (host `ops/placement.ts` FILLABLE). */
export const FILL_TARGET_TYPES: readonly string[] = ['FRAME', 'RECTANGLE', 'ELLIPSE', 'POLYGON', 'STAR', 'VECTOR'];
export const PROMPT_DRAFTS = {
  generateHere: 'Generate an image here: ',
  generateInto: 'Generate an image for this: ',
  newVersion: 'A new version of this: ',
} as const;

const refuse = (reason: PromptIntentRefusal): PromptIntentResolution => ({ ok: false, reason });
const hasImage = (node: { fills?: ReadonlyArray<{ type: string }> }): boolean => node.fills?.some((fill) => fill.type === 'IMAGE') ?? false;

/** Whether an intent may prefill the prompt, and with what. Pure: reads the graph and the given sets only. */
export function resolveCanvasPromptIntent(
  intent: CanvasPromptIntent,
  graph: PromptIntentGraph,
  context: PromptIntentContext = {},
): PromptIntentResolution {
  switch (intent.kind) {
    case 'selection':
      return context.selectedIds && context.selectedIds.size > 0
        ? { ok: true, nodeIds: [], placement: null, draft: '' }
        : refuse('no_selection');
    case 'timeline_audio':
      return { ok: true, nodeIds: [], placement: null, draft: '' };
    case 'generate_here': {
      const { x, y } = intent.at;
      return Number.isFinite(x) && Number.isFinite(y)
        ? { ok: true, nodeIds: [], placement: { at: { x, y } }, draft: PROMPT_DRAFTS.generateHere }
        : refuse('bad_point');
    }
    case 'generate_into': {
      const node = graph.getNode(intent.nodeId);
      if (!node) return refuse('node_missing');
      if (!FILL_TARGET_TYPES.includes(node.type) || hasImage(node)) return refuse('not_fill_target');
      if (context.generating?.has(intent.nodeId)) return refuse('generating');
      return { ok: true, nodeIds: [intent.nodeId], placement: null, draft: PROMPT_DRAFTS.generateInto };
    }
    case 'new_version': {
      const node = graph.getNode(intent.nodeId);
      if (!node) return refuse('node_missing');
      return hasImage(node)
        ? { ok: true, nodeIds: [intent.nodeId], placement: null, draft: PROMPT_DRAFTS.newVersion }
        : refuse('not_image');
    }
  }
}

/** Placeholder node ids of generations still in flight, read from the replica's generation records. */
export function generatingNodeIds(
  generations: { values(): Iterable<{ get(key: string): unknown }> } | undefined,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const record of generations?.values() ?? []) {
    const state = record.get('state');
    if (state !== 'pending' && state !== 'running') continue;
    const placeholders = (record.get('placement') as { placeholders?: unknown } | undefined)?.placeholders;
    if (Array.isArray(placeholders)) for (const id of placeholders) if (typeof id === 'string') ids.add(id);
  }
  return ids;
}
