import type { ComposerContextItem } from '../../../conversations/composer/context/public.js';
import { oneLine } from '../../agent/model/prompt.js';
import { CANVAS_CONTEXT_ID, type CanvasComposerSnapshot } from './composer-chip.js';
import { timelineContextLine, type TimelineContextSummary } from './timeline-context.js';

export interface KindContextSummary {
  ref: string | null;
  label?: string;
  setChips?: Readonly<Record<string, string | number | boolean>>;
  autoKeys?: readonly string[];
}

/** What the person has asked the chat to work on, captured with the chips they can see. */
export interface CanvasChatContextInput {
  title: string;
  projectId: string;
  draft: boolean;
  snapshot: CanvasComposerSnapshot | null;
  /** The selected model ref, or null when generation is unavailable in this composer. */
  generateModel?: string | null;
  generateModelLabel?: string;
  imageChips?: Pick<KindContextSummary, 'setChips' | 'autoKeys'>;
  audioModels?: Partial<Record<'music' | 'voice' | 'sfx', KindContextSummary>>;
  /** Timeline settings, counts and pending clips; null or absent when the canvas has no timeline. */
  timeline?: TimelineContextSummary | null;
}

function formatChipSummary(
  setChips?: Readonly<Record<string, string | number | boolean>>,
  autoKeys?: readonly string[],
): string {
  const parts: string[] = [];
  if (setChips) {
    const entries = Object.entries(setChips).map(
      ([k, v]) => `${oneLine(k, 32)}=${oneLine(String(v), 64)}`,
    );
    if (entries.length) parts.push(`pinned: ${entries.join(', ')}`);
  }
  if (autoKeys?.length) {
    parts.push(`auto: ${autoKeys.map((k) => oneLine(k, 32)).join(', ')}`);
  }
  return parts.length ? ` [${parts.join('; ')}]` : '';
}

export function canvasChatContext(input: CanvasChatContextInput): ComposerContextItem {
  const { snapshot } = input;
  const selected = snapshot?.chips.length
    ? `Selected: ${snapshot.chips.map((chip) => `${oneLine(chip.label, 80)} (${chip.kind}, id ${oneLine(chip.nodeId, 80)})`).join(', ')}`
    : 'Selected: nothing';
  const title = oneLine(input.title, 120);
  const imgChips = formatChipSummary(input.imageChips?.setChips, input.imageChips?.autoKeys);
  const generate = input.generateModel === undefined ? [] : [input.generateModel === null
    ? 'Generation is not available right now. Do not call canvas_generate_image.'
    : `Generate model: ${input.generateModelLabel ? `${oneLine(input.generateModelLabel, 80)} (${oneLine(input.generateModel, 120)})` : oneLine(input.generateModel, 120)}${imgChips}. Use it for canvas_generate_image unless the person names another.`];

  const audioLines: string[] = [];
  if (input.audioModels) {
    for (const kind of ['music', 'voice', 'sfx'] as const) {
      const entry = input.audioModels[kind];
      if (!entry?.ref) continue;
      const name = entry.label
        ? `${oneLine(entry.label, 80)} (${oneLine(entry.ref, 120)})`
        : oneLine(entry.ref, 120);
      const chips = formatChipSummary(entry.setChips, entry.autoKeys);
      audioLines.push(`Audio (${kind}) model: ${name}${chips}.`);
    }
  }

  const kinds = new Map<string, number>();
  for (const chip of snapshot?.chips ?? []) kinds.set(chip.kind, (kinds.get(chip.kind) ?? 0) + 1);
  const kindLine = kinds.size ? [`Selection kinds: ${[...kinds].map(([kind, count]) => `${count} ${kind}`).join(', ')}`] : [];
  const timeline = input.timeline ? [timelineContextLine(input.timeline)] : [];
  const place = snapshot?.placement
    ? [`Place new content near x ${snapshot.placement.at.x}, y ${snapshot.placement.at.y} on the current page.`] : [];
  return {
    id: CANVAS_CONTEXT_ID,
    label: oneLine(input.title, 40),
    detail: input.draft ? `Canvas: ${title} (private draft)` : `Canvas: ${title}`,
    glyph: 'frame',
    text: [
      `The person is looking at the Exec Canvas "${title}" (canvas id ${oneLine(input.projectId, 80)}). Edit it with the canvas_* tools, and read the exec-canvas-guide skill first; if you have no canvas tools, say so.`,
      ...(input.draft ? ['This is a private draft in the current workspace. Use this ID to work on the draft and leave it unpublished.'] : []),
      'For drawing, read it with canvas_call name "read_drawing" and send drawing operations with canvas_apply name "edit_drawing" using the current revision. Use canvas_screenshot to check the result.',
      selected, ...kindLine, ...timeline, ...generate, ...audioLines, ...place,
    ].join('\n'),
  };
}
