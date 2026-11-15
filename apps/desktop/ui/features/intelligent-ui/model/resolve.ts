import { CATALOG, isUiTag, type PropKind, type TagSpec, type UiTag } from './catalog.js';
import { evaluate, extendScope, type Scope } from './expression-eval.js';
import type { Attr, Diagnostic, UiDocument, UiNode, UiValue } from './types.js';
import { display, isList, truthy } from './values.js';

const MAX_ELEMENTS = 1_500;
const MAX_EACH_ITEMS = 200;
const MAX_ARRAY_PROP = 500;
const MAX_TEXT_PROP = 2_000;

/** One element the renderer draws: a catalog tag, props that passed the catalog, and resolved children. */
export interface ViewElement {
  key: string;
  tag: UiTag;
  props: Readonly<Record<string, UiValue>>;
  children: readonly ViewElement[];
  /** The element's end was written. False for one still streaming in, which a lesson must not act on yet. */
  closed: boolean;
}

export interface ResolvedView {
  elements: ViewElement[];
  diagnostics: Diagnostic[];
}

interface Context {
  state: Scope;
  diagnostics: Diagnostic[];
  budget: number;
}

type Values = Record<string, UiValue>;

/** Runs one piece of model-written logic. Whatever it throws costs that one element, never the view. */
function attempt<T>(ctx: Context, action: () => T): T | undefined {
  try { return action(); } catch (error) {
    ctx.diagnostics.push({ message: error instanceof Error ? error.message : 'Invalid expression' });
    return undefined;
  }
}

/** Evaluates the `@state` declarations in order. A declaration that fails is left out, and reported. */
export function initialState(doc: UiDocument): { values: Values; diagnostics: Diagnostic[] } {
  const values: Values = {};
  const diagnostics: Diagnostic[] = [];
  for (const { name, init } of doc.states) {
    try { values[name] = evaluate(init, values); } catch (error) {
      diagnostics.push({ message: `Could not start ${name}: ${error instanceof Error ? error.message : 'invalid value'}` });
    }
  }
  return { values, diagnostics };
}

const sameKind = (a: UiValue, b: UiValue): boolean => (Array.isArray(a) ? Array.isArray(b) : typeof a === typeof b && !Array.isArray(b));

/** What the person changed wins over the declared start value, as long as it still fits the declaration. */
export function mergeState(initial: Values, overrides: Values): Values {
  const merged: Values = { ...initial };
  for (const name of Object.keys(initial)) {
    const override = overrides[name];
    if (override !== undefined && sameKind(initial[name]!, override)) merged[name] = override;
  }
  return merged;
}

function coerce(kind: PropKind, value: UiValue): UiValue | undefined {
  if (typeof kind === 'object') return typeof value === 'string' && kind.oneOf.includes(value) ? value : undefined;
  switch (kind) {
    case 'string': return value === null || typeof value === 'object' ? undefined : display(value).slice(0, MAX_TEXT_PROP);
    case 'number': {
      const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
    }
    case 'boolean': return truthy(value);
    case 'array': return isList(value) ? value.slice(0, MAX_ARRAY_PROP) : undefined;
    default: return value;
  }
}

function bindName(attr: Attr): string | null {
  if (attr.value.kind === 'str') return attr.value.value;
  return attr.value.kind === 'expr' && attr.value.expr.k === 'id' ? attr.value.expr.name : null;
}

function resolveProps(tag: UiTag, attrs: readonly Attr[], scope: Scope, ctx: Context): Values | null {
  const spec: TagSpec = CATALOG[tag];
  const props: Values = {};
  for (const attr of attrs) {
    if (!Object.hasOwn(spec.props, attr.name)) { ctx.diagnostics.push({ message: `${tag} has no ${attr.name}` }); continue; }
    const kind = spec.props[attr.name]!;
    if (kind === 'bind') {
      const name = bindName(attr);
      if (name === null || !Object.hasOwn(ctx.state, name)) { ctx.diagnostics.push({ message: `${tag} is bound to unknown state` }); return null; }
      props.bind = name;
      props.value = ctx.state[name]!;
      continue;
    }
    const raw = attempt(ctx, () => (attr.value.kind === 'str' ? attr.value.value : attr.value.kind === 'flag' ? true : evaluate(attr.value.expr, scope)));
    if (raw === undefined) continue;
    const value = coerce(kind, raw);
    if (value === undefined) ctx.diagnostics.push({ message: `${tag} ${attr.name} is not valid` });
    else props[attr.name] = value;
  }
  const missing = (spec.required ?? []).find((name) => !Object.hasOwn(props, name));
  if (missing) { ctx.diagnostics.push({ message: `${tag} needs ${missing}` }); return null; }
  return props;
}

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Joins text and `{expressions}` into one string, following `{#if}` and `{@let}` but ignoring anything else. */
function inlineText(nodes: readonly UiNode[], scope: Scope, ctx: Context): string {
  let out = '';
  let local = scope;
  for (const node of nodes) {
    if (node.type === 'text') out += node.value;
    else if (node.type === 'expr') out += display(attempt(ctx, () => evaluate(node.expr, local)));
    else if (node.type === 'let') {
      const value = attempt(ctx, () => evaluate(node.expr, local));
      if (value !== undefined) local = extendScope(local, node.name, value);
    } else if (node.type === 'if') {
      const branch = node.branches.find((candidate) => attempt(ctx, () => truthy(evaluate(candidate.test, local))));
      if (branch) out += inlineText(branch.children, local, ctx);
    } else ctx.diagnostics.push({ message: 'Only text can go inside a text element' });
  }
  return collapse(out);
}

function resolveElement(node: Extract<UiNode, { type: 'element' }>, scope: Scope, path: string, ctx: Context): ViewElement | null {
  if (!isUiTag(node.tag)) { ctx.diagnostics.push({ message: `Unknown element ${node.tag}` }); return null; }
  const props = resolveProps(node.tag, node.attrs, scope, ctx);
  if (!props) return null;
  const { content } = CATALOG[node.tag];
  if (content === 'inline') props.content = inlineText(node.children, scope, ctx);
  const children = content === 'blocks' ? resolveNodes(node.children, scope, path, ctx) : [];
  return { key: path, tag: node.tag, props, children, closed: node.closed };
}

function resolveNodes(nodes: readonly UiNode[], scope: Scope, path: string, ctx: Context): ViewElement[] {
  const out: ViewElement[] = [];
  let local = scope;
  let run: UiNode[] = [];
  let runAt = 0;
  const emit = (element: ViewElement | null): void => {
    if (!element) return;
    if (ctx.budget <= 0) return;
    ctx.budget -= 1;
    out.push(element);
  };
  const flush = (): void => {
    if (run.length === 0) return;
    const content = inlineText(run, local, ctx);
    if (content) emit({ key: `${path}/${runAt}`, tag: 'text', props: { content }, children: [], closed: true });
    run = [];
  };
  nodes.forEach((node, index) => {
    if (ctx.budget <= 0) return;
    const at = `${path}/${index}`;
    if (node.type === 'text' || node.type === 'expr') {
      if (run.length === 0) runAt = index;
      run.push(node);
      return;
    }
    flush();
    if (node.type === 'let') {
      const value = attempt(ctx, () => evaluate(node.expr, local));
      if (value !== undefined) local = extendScope(local, node.name, value);
    } else if (node.type === 'element') emit(resolveElement(node, local, at, ctx));
    else if (node.type === 'if') {
      const branchAt = node.branches.findIndex((branch) => attempt(ctx, () => truthy(evaluate(branch.test, local))));
      const branch = node.branches[branchAt];
      if (branch) out.push(...resolveNodes(branch.children, local, `${at}i${branchAt}`, ctx));
    } else {
      const list = attempt(ctx, () => evaluate(node.list, local));
      if (list === undefined) return;
      if (!isList(list)) { ctx.diagnostics.push({ message: '{#each} needs a list' }); return; }
      list.slice(0, MAX_EACH_ITEMS).forEach((item, position) => {
        let inner = extendScope(local, node.item, item);
        if (node.index) inner = extendScope(inner, node.index, position);
        out.push(...resolveNodes(node.children, inner, `${at}e${position}`, ctx));
      });
    }
  });
  flush();
  return out;
}

/**
 * Turns a document and its current state into the elements to draw. Control flow, `@let`, and every
 * expression are settled here, so rendering stays a plain map from a checked element to a component.
 */
export function resolveView(doc: UiDocument, state: Values): ResolvedView {
  const ctx: Context = { state, diagnostics: [...doc.diagnostics], budget: MAX_ELEMENTS };
  const elements = resolveNodes(doc.nodes, state, '', ctx);
  if (ctx.budget <= 0) ctx.diagnostics.push({ message: 'View is too large' });
  return { elements, diagnostics: ctx.diagnostics };
}
