import type { CanvasAgentStart } from './contracts.js';

export const MAX_SELECTION = 100;
const KINDS: ReadonlySet<string> = new Set(['frame', 'image', 'shape', 'group', 'text']);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

/**
 * Validate once and return a deeply frozen copy, or null when the request is not admissible.
 * A null image model is a design-only turn; the optional placement must be finite.
 */
export function freezeStart(input: CanvasAgentStart): CanvasAgentStart | null {
  if (!text(input.projectId) || !text(input.tabId) || !text(input.threadId)
    || !text(input.instruction) || !text(input.harnessId)
    || typeof input.modelId !== 'string' || typeof input.agentLabel !== 'string') return null;
  if (input.imageModel !== null && !text(input.imageModel)) return null;
  if (!Array.isArray(input.selection) || input.selection.length > MAX_SELECTION) return null;
  const chips: Array<CanvasAgentStart['selection'][number]> = [];
  for (const chip of input.selection) {
    if (!text(chip.nodeId) || typeof chip.label !== 'string' || !KINDS.has(chip.kind)) return null;
    chips.push(Object.freeze({ nodeId: chip.nodeId, label: chip.label, kind: chip.kind }));
  }
  const at = input.placement?.at;
  if (input.placement && (!at || !Number.isFinite(at.x) || !Number.isFinite(at.y))) return null;
  return Object.freeze({
    ...input,
    selection: Object.freeze(chips),
    ...(at ? { placement: Object.freeze({ at: Object.freeze({ x: at.x, y: at.y }) }) } : {}),
  });
}
