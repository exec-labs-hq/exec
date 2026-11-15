import { CATALOG } from './catalog.js';
import { parseExpression } from './expression-parse.js';
import { scanBraced, scanTag, startsCloseTag, startsTag } from './markup-scan.js';
import type { Diagnostic, Expr, IfBranch, StateDecl, UiDocument, UiNode } from './types.js';

const MAX_DEPTH = 24;
const MAX_NODES = 2_000;
/** Tags that never hold children, so a missing `/>` cannot swallow the siblings after them. */
const VOID_TAGS = new Set(Object.entries(CATALOG).filter(([, spec]) => spec.content === 'none').map(([tag]) => tag));

type ElementNode = Extract<UiNode, { type: 'element' }>;
type IfNode = Extract<UiNode, { type: 'if' }>;
type EachNode = Extract<UiNode, { type: 'each' }>;
type Frame = { kind: 'el'; node: ElementNode } | { kind: 'if'; node: IfNode } | { kind: 'each'; node: EachNode };

const DIRECTIVE = /^@(state|let)\s+([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/;
const EACH = /^#each\s+([\s\S]+?)\s+as\s+([A-Za-z_]\w*)(?:\s*,\s*([A-Za-z_]\w*))?$/;
const FALSE: Expr = { k: 'lit', v: false };
const TRUE: Expr = { k: 'lit', v: true };

/**
 * Reads the view markup the model writes. It is built to be fed a half-written response over and over:
 * a tag or `{...}` cut off by the end of the source is dropped, open elements stay open, and anything it
 * does not understand is skipped and reported instead of thrown.
 */
export function parseMarkup(src: string, options?: { complete?: boolean }): UiDocument {
  const root: UiNode[] = [];
  const states: StateDecl[] = [];
  const diagnostics: Diagnostic[] = [];
  const stack: Frame[] = [];
  const report = (d: Diagnostic): void => { diagnostics.push(d); };
  let count = 0;

  const children = (): UiNode[] => {
    const top = stack.at(-1);
    if (!top) return root;
    if (top.kind === 'if') return top.node.branches.at(-1)!.children;
    return top.node.children;
  };
  const add = (node: UiNode): void => { count += 1; children().push(node); };
  const expression = (source: string): Expr | null => {
    try { return parseExpression(source); } catch (error) {
      report({ message: error instanceof Error ? error.message : 'Invalid expression' });
      return null;
    }
  };
  const close = (frame: Frame | undefined): void => {
    if (frame?.kind === 'el') frame.node.closed = true;
  };
  /** Closes everything above the nearest open frame the test accepts. False when none is open. */
  const closeTo = (accept: (frame: Frame) => boolean): boolean => {
    const at = stack.findLastIndex(accept);
    if (at < 0) return false;
    stack.splice(at + 1).forEach(close);
    return true;
  };

  const brace = (inner: string): void => {
    const text = inner.trim();
    const directive = DIRECTIVE.exec(text);
    if (directive) {
      const [, kind = '', name = '', source = ''] = directive;
      const expr = expression(source);
      if (!expr) return;
      if (kind === 'let') { add({ type: 'let', name, expr }); return; }
      if (stack.length > 0) { report({ message: `@state ${name} must be at the top level` }); return; }
      if (states.some((state) => state.name === name)) { report({ message: `${name} is declared twice` }); return; }
      states.push({ name, init: expr });
    } else if (text.startsWith('#if ')) {
      const branch: IfBranch = { test: expression(text.slice(4)) ?? FALSE, children: [] };
      const node: IfNode = { type: 'if', branches: [branch] };
      add(node);
      stack.push({ kind: 'if', node });
    } else if (text === ':else' || text.startsWith(':else if ')) {
      if (!closeTo((frame) => frame.kind === 'if')) return;
      const top = stack.at(-1) as Extract<Frame, { kind: 'if' }>;
      top.node.branches.push({ test: text === ':else' ? TRUE : expression(text.slice(9)) ?? FALSE, children: [] });
    } else if (text.startsWith('#each ')) {
      const parts = EACH.exec(text);
      const list = parts ? expression(parts[1]!) : null;
      if (!parts || !list) { report({ message: 'Invalid {#each}' }); return; }
      const node: EachNode = { type: 'each', list, item: parts[2]!, index: parts[3] ?? null, children: [] };
      add(node);
      stack.push({ kind: 'each', node });
    } else if (text === '/if' || text === '/each') {
      const kind = text.slice(1);
      if (closeTo((frame) => frame.kind === kind)) close(stack.pop());
    } else if (text && !'#:/@'.includes(text.charAt(0))) {
      const expr = expression(text);
      if (expr) add({ type: 'expr', expr });
    } else if (text) report({ message: `Unknown directive ${text.split(/\s/)[0]}` });
  };

  const textEnd = (from: number): number => {
    for (let i = from + 1; i < src.length; i += 1) {
      if (src.charAt(i) === '{' || startsTag(src, i) || startsCloseTag(src, i)) return i;
    }
    return src.length;
  };

  let i = 0;
  while (i < src.length && count < MAX_NODES) {
    if (src.charAt(i) === '{') {
      const end = scanBraced(src, i);
      if (end < 0) { if (options?.complete) report({ message: 'Unclosed { expression or directive' }); break; }
      brace(src.slice(i + 1, end));
      i = end + 1;
    } else if (startsCloseTag(src, i)) {
      const end = /^<\/([A-Za-z][\w-]*)\s*>/.exec(src.slice(i, i + 64));
      if (!end) {
        if (src.indexOf('>', i) < 0) { if (options?.complete) report({ message: 'Unclosed closing tag' }); break; }
        i = src.indexOf('>', i) + 1;
        continue;
      }
      const name = end[1]!.toLowerCase();
      if (closeTo((frame) => frame.kind === 'el' && frame.node.tag === name)) close(stack.pop());
      i += end[0].length;
    } else if (startsTag(src, i)) {
      const scan = scanTag(src, i, report);
      if (scan.kind === 'incomplete') { if (options?.complete) report({ message: 'Unclosed opening tag' }); break; }
      if (scan.kind === 'text') { add({ type: 'text', value: '<' }); i += 1; continue; }
      if (stack.length >= MAX_DEPTH) { report({ message: 'View is nested too deeply' }); break; }
      const holdsChildren = !scan.selfClosing && !VOID_TAGS.has(scan.name);
      const node: ElementNode = { type: 'element', tag: scan.name, attrs: scan.attrs, children: [], closed: !holdsChildren };
      add(node);
      if (holdsChildren) stack.push({ kind: 'el', node });
      i = scan.end;
    } else {
      const end = textEnd(i);
      add({ type: 'text', value: src.slice(i, end) });
      i = end;
    }
  }
  if (count >= MAX_NODES) report({ message: 'View is too large' });
  if (options?.complete) {
    for (const frame of stack) {
      if (frame.kind === 'el') report({ message: `Unclosed <${frame.node.tag}> element` });
      else report({ message: `Unclosed {#${frame.kind}} block` });
    }
  }
  return { states, nodes: root, diagnostics };
}
