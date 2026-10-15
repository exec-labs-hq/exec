import type { ComposerContextItem } from '../../../conversations/composer/context/public.js';
import { oneLine } from '../../agent/model/prompt.js';
import { CANVAS_CONTEXT_ID, type CanvasComposerSnapshot } from './composer-chip.js';

/** What the person has asked the chat to work on, captured with the chips they can see. */
export interface CanvasChatContextInput {
  title: string;
  projectId: string;
  /** An unsaved draft: it is saved into the project when the message is sent, so agents can open it. */
  draft: boolean;
  snapshot: CanvasComposerSnapshot | null;
  /** The resolved generate model ref, or null when generation is unavailable. */
  generateModel: string | null;
  generateModelLabel?: string;
}

/**
 * The canvas context of one chat message. The chat is an ordinary conversation: this text only tells it which
 * canvas the person is looking at, what is selected and which generate model they picked, so the agent can use
 * the canvas_* tools it already has. It routes nothing.
 */
export function canvasChatContext(input: CanvasChatContextInput): ComposerContextItem {
  const { snapshot } = input;
  const selected = snapshot?.chips.length
    ? `Selected: ${snapshot.chips.map((chip) => `${oneLine(chip.label, 80)} (${chip.kind}, id ${oneLine(chip.nodeId, 80)})`).join(', ')}`
    : 'Selected: nothing';
  const generate = input.generateModel === null
    ? 'Generation is not available right now. Do not call canvas_generate_image.'
    : `Generate model: ${input.generateModelLabel ? `${oneLine(input.generateModelLabel, 80)} (${oneLine(input.generateModel, 120)})` : oneLine(input.generateModel, 120)}. Use it for canvas_generate_image unless the person names another.`;
  const place = snapshot?.placement
    ? [`Place new content near x ${snapshot.placement.at.x}, y ${snapshot.placement.at.y} on the current page.`] : [];
  const title = oneLine(input.title, 120);
  return {
    id: CANVAS_CONTEXT_ID,
    label: oneLine(input.title, 40),
    detail: input.draft ? `Canvas: ${title} (draft - saved when you send)` : `Canvas: ${title}`,
    glyph: 'frame',
    text: [
      `The person is looking at the Exec Canvas "${title}" (canvas id ${oneLine(input.projectId, 80)}). Edit it with the canvas_* tools, and read the exec-canvas-guide skill first; if you have no canvas tools, say so.`,
      selected, generate, ...place,
    ].join('\n'),
  };
}
