import { parseMarkup } from './markup-parse.js';
import { initialState, resolveView, type ViewElement } from './resolve.js';

/** The info string that marks a fenced block as an interactive view. */
export const INTELLIGENT_UI_FENCE = 'exec-ui';
/** A view larger than this is shown as source instead of being interpreted. */
export const MAX_VIEW_SOURCE = 65_536;

export type MessageSegment =
  | { kind: 'markdown'; text: string }
  | { kind: 'view'; source: string; complete: boolean };

const OPEN = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;

const closes = (line: string, marker: string): boolean => {
  const trimmed = line.trim();
  return trimmed.length >= marker.length && /^(`+|~+)$/.test(trimmed) && trimmed.startsWith(marker.charAt(0).repeat(marker.length));
};

export const hasIntelligentUi = (content: string): boolean => content.includes(INTELLIGENT_UI_FENCE);

const LESSON_TAG = /<lesson[\s/>]/i;

function containsLesson(elements: readonly ViewElement[]): boolean {
  for (const element of elements) {
    if (element.tag === 'lesson' || containsLesson(element.children)) return true;
  }
  return false;
}

/** Whether a reply, even one still being written, has begun a lesson view. */
export function hasLesson(content: string): boolean {
  if (!hasIntelligentUi(content) || !LESSON_TAG.test(content)) return false;
  return splitMessage(content).some((segment) => {
    if (segment.kind !== 'view' || segment.source.length > MAX_VIEW_SOURCE) return false;
    const doc = parseMarkup(segment.source);
    return containsLesson(resolveView(doc, initialState(doc).values).elements);
  });
}

/** A reply with its views taken out, for a place that can only say it aloud. */
export const withoutViews = (content: string): string => (
  splitMessage(content).flatMap((segment) => (segment.kind === 'markdown' ? [segment.text.trim()] : [])).filter(Boolean).join('\n\n')
);

/**
 * Splits an assistant message into prose and `exec-ui` views. Other code fences pass through untouched,
 * so a message that shows the format inside a ```markdown block stays text. A view still being written
 * has no closing fence yet and comes back `complete: false`.
 */
export function splitMessage(content: string): MessageSegment[] {
  const segments: MessageSegment[] = [];
  let prose: string[] = [];
  let view: string[] | null = null;
  let foreign: string | null = null;
  let viewMarker = '';
  const flushProse = (): void => {
    if (prose.length > 0 && prose.join('\n').trim() !== '') segments.push({ kind: 'markdown', text: prose.join('\n') });
    prose = [];
  };

  for (const line of content.split('\n')) {
    if (view) {
      if (closes(line, viewMarker)) {
        segments.push({ kind: 'view', source: view.join('\n'), complete: true });
        view = null;
      } else view.push(line);
      continue;
    }
    if (foreign) {
      if (closes(line, foreign)) foreign = null;
      prose.push(line);
      continue;
    }
    const open = OPEN.exec(line);
    if (open?.[2] === INTELLIGENT_UI_FENCE) {
      flushProse();
      view = [];
      viewMarker = open[1]!;
    } else {
      if (open) foreign = open[1]!;
      prose.push(line);
    }
  }
  if (view) segments.push({ kind: 'view', source: view.join('\n'), complete: false });
  else flushProse();
  return segments;
}
