import type { CanvasAgentStart } from './contracts.js';

export const oneLine = (value: string, limit: number): string =>
  value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').replace(/"/g, "'").trim().slice(0, limit);

const RULES = [
  'Rules:',
  '- Design requests ("screen", "section", "page", "component"): create frames with canvas_render_jsx, then canvas_screenshot to check, then fix.',
  '- Finish with one short sentence of what changed.',
  '- Ask the person only when the request is ambiguous in a way that changes the result.',
] as const;
const IMAGE_RULES = [
  '- Image requests: call canvas_generate_image. With nothing selected, omit target; with a frame or shape selected, pass it as target.',
  '- Wait for images with canvas_generation_status.',
] as const;

/**
 * The turn prompt, built once after the native run id exists from the frozen request.
 * A null image model is a design-only turn and offers no image generation.
 */
export function canvasTurnPrompt(input: { request: CanvasAgentStart; title: string; runId: string }): string {
  const { request, title, runId } = input;
  const selected = request.selection.length
    ? `Selected: ${request.selection.map((chip) =>
      `${oneLine(chip.label, 80)} (${chip.kind}, id ${oneLine(chip.nodeId, 80)})`).join(', ')}`
    : 'Selected: nothing';
  const image = request.imageModel === null
    ? 'Image generation is not available for this request. Do not call canvas_generate_image.'
    : `Image model: ${request.imageModelLabel ? `${oneLine(request.imageModelLabel, 80)} (${oneLine(request.imageModel, 120)})` : oneLine(request.imageModel, 120)}. Use it for canvas_generate_image unless the person names another.`;
  const place = request.placement
    ? [`Place new content near x ${request.placement.at.x}, y ${request.placement.at.y} on the current page.`] : [];
  return [
    'You are working on one Exec Canvas for a person who is watching it live.',
    `Canvas: "${oneLine(title, 120)}" (canvas id ${oneLine(request.projectId, 80)}, run id ${oneLine(runId, 80)}). Pass run_id only on canvas_* calls that change the canvas. Read-only calls (canvas_list, canvas_open, screenshots, reads) take no run_id.`,
    'Use only the canvas_* tools. Do not create, edit, or delete repository files.',
    selected, image, ...place,
    ...RULES.slice(0, 1), ...(request.imageModel === null ? [] : IMAGE_RULES), ...RULES.slice(1),
    `The request: ${request.instruction}`,
  ].join('\n');
}
