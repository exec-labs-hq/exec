import { parseMarkup } from './markup-parse.js';
import { initialState, resolveView, type ViewElement } from './resolve.js';
import { MAX_VIEW_SOURCE, hasIntelligentUi, splitMessage } from './segments.js';

export interface ExecUiCheckResult {
  ok: boolean;
  views: number;
  elements: number;
  lessons: number;
  scenes: number;
  states: string[];
  diagnostics: string[];
}

interface Counts {
  elements: number;
  lessons: number;
  scenes: number;
}

function inspectTree(elements: readonly ViewElement[], counts: Counts, diagnostics: string[]): void {
  for (const element of elements) {
    counts.elements += 1;
    if (element.tag === 'lesson') counts.lessons += 1;
    if (element.tag === 'scene') {
      counts.scenes += 1;
      const say = typeof element.props.say === 'string' ? element.props.say.trim() : '';
      if (say === '') diagnostics.push('scene say must not be empty');
      if (element.children.length === 0) diagnostics.push('scene has no visual content');
    }
    inspectTree(element.children, counts, diagnostics);
  }
}

/**
 * Checks raw `exec-ui` markup or a Markdown draft containing one or more fenced `exec-ui` blocks.
 * Pure, stateless, and bounded: returns structural counts and every diagnostic the view would produce.
 */
export function checkExecUi(source: string): ExecUiCheckResult {
  const diagnostics: string[] = [];
  const states: string[] = [];
  const counts: Counts = { elements: 0, lessons: 0, scenes: 0 };

  if (source.trim() === '') {
    return { ok: false, views: 0, elements: 0, lessons: 0, scenes: 0, states: [], diagnostics: ['Source is empty'] };
  }

  const fenced = hasIntelligentUi(source)
    ? splitMessage(source).flatMap((segment) => (segment.kind === 'view' ? [segment] : []))
    : [];
  const blocks = fenced.length > 0
    ? fenced
    : [{ kind: 'view' as const, source, complete: true }];

  for (const block of blocks) {
    if (!block.complete) diagnostics.push('Unclosed exec-ui code fence');
    if (block.source.length > MAX_VIEW_SOURCE) {
      diagnostics.push(`View exceeds ${MAX_VIEW_SOURCE} characters`);
      continue;
    }
    const doc = parseMarkup(block.source, { complete: true });
    for (const decl of doc.states) {
      if (!states.includes(decl.name)) states.push(decl.name);
    }
    const start = initialState(doc);
    const resolved = resolveView(doc, start.values);
    const before = diagnostics.length;
    for (const diag of [...start.diagnostics, ...resolved.diagnostics]) {
      diagnostics.push(diag.message);
    }
    const prevElements = counts.elements;
    inspectTree(resolved.elements, counts, diagnostics);
    if (counts.elements === prevElements && diagnostics.length === before) {
      diagnostics.push('View produced no elements');
    }
  }

  return {
    ok: diagnostics.length === 0,
    views: blocks.length,
    elements: counts.elements,
    lessons: counts.lessons,
    scenes: counts.scenes,
    states,
    diagnostics,
  };
}
