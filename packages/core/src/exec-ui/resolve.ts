import {
  CATALOG,
  MAX_LESSON_SCENES,
  MAX_SCENE_SAY_CHARS,
  isUiTag,
  type PropKind,
  type TagSpec,
  type UiTag,
} from './catalog.js';
import { buildChart } from './chart.js';
import { evaluate, extendScope, type EvalBudget, type Scope } from './expression-eval.js';
import { diagnoseGraph } from './graph-read.js';
import type { Attr, Diagnostic, UiDocument, UiNode, UiValue } from './types.js';
import { MAX_TEXT_PROP, UiStepLimitError, checkedDisplay, isList, plainObject, prepareSpeechText, truthy } from './values.js';

const MAX_ELEMENTS = 1_500;
/** Shared AST-node and loop step budget: 16 steps per allowed element (60 KiB benchmark uses ~3,100; caps empty nested loops in <2 ms). */
const MAX_STEPS = MAX_ELEMENTS * 16;
const MAX_EACH_ITEMS = 200;
const MAX_ARRAY_PROP = 500;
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

interface Context extends EvalBudget {
  state: Scope;
  diagnostics: Diagnostic[];
  budget: number;
}

type Values = Record<string, UiValue>;

/** Runs one piece of model-written logic. Whatever it throws costs that one element, never the view. */
function attempt<T>(ctx: Context, action: () => T): T | undefined {
  try { return action(); } catch (error) {
    if (!(error instanceof UiStepLimitError)) {
      ctx.diagnostics.push({ message: error instanceof Error ? error.message : 'Invalid expression' });
    }
    return undefined;
  }
}

/** Evaluates the `@state` declarations in order. A declaration that fails is left out, and reported. */
export function initialState(doc: UiDocument): { values: Values; diagnostics: Diagnostic[] } {
  const values: Values = plainObject();
  const diagnostics: Diagnostic[] = [];
  const budget: EvalBudget = { steps: MAX_STEPS };
  for (const { name, init } of doc.states) {
    if (budget.steps <= 0) break;
    budget.steps -= 1;
    try { values[name] = evaluate(init, values, budget); } catch (error) {
      if (!(error instanceof UiStepLimitError)) {
        diagnostics.push({ message: `Could not start ${name}: ${error instanceof Error ? error.message : 'invalid value'}` });
      }
    }
  }
  if (budget.steps <= 0) diagnostics.push({ message: 'View is too large' });
  return { values, diagnostics };
}

const sameKind = (a: UiValue, b: UiValue): boolean => {
  if (a === null) return typeof b === 'string' || typeof b === 'number' || typeof b === 'boolean' || Array.isArray(b);
  if (b === null) return false;
  return Array.isArray(a) ? Array.isArray(b) : typeof a === typeof b && !Array.isArray(b);
};

/** What the person changed wins over the declared start value, as long as it still fits the declaration. */
export function mergeState(initial: Values, overrides: Values): Values {
  const merged: Values = Object.assign(plainObject(), initial);
  for (const name of Object.keys(initial)) {
    if (!Object.hasOwn(overrides, name)) continue;
    const override = overrides[name];
    if (override !== undefined && sameKind(initial[name]!, override)) merged[name] = override;
  }
  return merged;
}

function coerce(kind: PropKind, value: UiValue): UiValue | undefined {
  if (typeof kind === 'object') return typeof value === 'string' && kind.oneOf.includes(value) ? value : undefined;
  switch (kind) {
    case 'string': return value === null || typeof value === 'object' ? undefined : checkedDisplay(value);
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
    const raw = attempt(ctx, () => (attr.value.kind === 'str' ? attr.value.value : attr.value.kind === 'flag' ? true : evaluate(attr.value.expr, scope, ctx)));
    if (raw === undefined) continue;
    let invalid = false;
    const value = attempt(ctx, () => {
      const coerced = coerce(kind, raw);
      if (coerced === undefined) invalid = true;
      return coerced;
    });
    if (invalid) ctx.diagnostics.push({ message: `${tag} ${attr.name} is not valid` });
    else if (value !== undefined) props[attr.name] = value;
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
  let overflowed = false;
  const pushText = (piece: string): void => {
    if (!piece || overflowed) return;
    out = `${out}${piece}`.replace(/\s+/g, ' ');
    if (out.trim().length > MAX_TEXT_PROP) {
      out = out.trim().slice(0, MAX_TEXT_PROP);
      overflowed = true;
    }
  };
  for (const node of nodes) {
    if (ctx.steps <= 0 || overflowed) break;
    ctx.steps -= 1;
    if (node.type === 'text') pushText(node.value);
    else if (node.type === 'expr') pushText(attempt(ctx, () => checkedDisplay(evaluate(node.expr, local, ctx))) ?? '');
    else if (node.type === 'let') {
      const value = attempt(ctx, () => evaluate(node.expr, local, ctx));
      if (value !== undefined) local = extendScope(local, node.name, value);
    } else if (node.type === 'if') {
      const branch = node.branches.find((candidate) => attempt(ctx, () => truthy(evaluate(candidate.test, local, ctx))));
      if (branch) pushText(inlineText(branch.children, local, ctx));
    } else ctx.diagnostics.push({ message: 'Only text can go inside a text element' });
  }
  if (overflowed) ctx.diagnostics.push({ message: 'Text is too long' });
  return collapse(out);
}

function resolveElement(
  node: Extract<UiNode, { type: 'element' }>,
  scope: Scope,
  path: string,
  parentTag: UiTag | null,
  ctx: Context,
): ViewElement | null {
  if (!isUiTag(node.tag)) { ctx.diagnostics.push({ message: `Unknown element ${node.tag}` }); return null; }
  if (node.tag === 'scene' && parentTag !== 'lesson') {
    ctx.diagnostics.push({ message: 'scene must be inside lesson' });
    return null;
  }
  const props = resolveProps(node.tag, node.attrs, scope, ctx);
  if (!props) return null;
  if (node.tag === 'chart' && buildChart(props.data as readonly UiValue[], String(props.x), props.y!) === null) {
    ctx.diagnostics.push({ message: 'chart needs non-empty object data and y series' });
    return null;
  }
  if (node.tag === 'graph') {
    const check = diagnoseGraph(props.nodes, props.edges);
    for (const message of check.messages) ctx.diagnostics.push({ message });
    if (check.empty) return null;
  }
  if (node.tag === 'scene' && typeof props.say === 'string') {
    const speech = prepareSpeechText(props.say);
    props.say = speech.text;
    if (speech.shortened) ctx.diagnostics.push({ message: `Scene speech shortened to ${MAX_SCENE_SAY_CHARS} characters` });
  }
  const { content } = CATALOG[node.tag];
  if (content === 'inline') props.content = inlineText(node.children, scope, ctx);
  let children = content === 'blocks' ? resolveNodes(node.children, scope, path, node.tag, ctx) : [];
  if (node.tag === 'lesson') {
    const scenes = children.filter((child) => child.tag === 'scene');
    if (scenes.length < children.length) ctx.diagnostics.push({ message: 'lesson holds only scene elements' });
    if (node.closed && scenes.length === 0) {
      ctx.diagnostics.push({ message: 'lesson needs at least one scene' });
      return null;
    }
    if (scenes.length > MAX_LESSON_SCENES) {
      ctx.diagnostics.push({ message: `Lesson shortened to ${MAX_LESSON_SCENES} scenes` });
    }
    children = scenes.slice(0, MAX_LESSON_SCENES);
  }
  return { key: path, tag: node.tag, props, children, closed: node.closed };
}

function resolveNodes(nodes: readonly UiNode[], scope: Scope, path: string, parentTag: UiTag | null, ctx: Context): ViewElement[] {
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
  for (let index = 0; index < nodes.length; index += 1) {
    if (ctx.budget <= 0 || ctx.steps <= 0) break;
    ctx.steps -= 1;
    const node = nodes[index]!;
    const at = `${path}/${index}`;
    if (node.type === 'text' || node.type === 'expr') {
      if (run.length === 0) runAt = index;
      run.push(node);
      continue;
    }
    flush();
    if (node.type === 'let') {
      const value = attempt(ctx, () => evaluate(node.expr, local, ctx));
      if (value !== undefined) local = extendScope(local, node.name, value);
    } else if (node.type === 'element') emit(resolveElement(node, local, at, parentTag, ctx));
    else if (node.type === 'if') {
      const branchAt = node.branches.findIndex((branch) => attempt(ctx, () => truthy(evaluate(branch.test, local, ctx))));
      const branch = node.branches[branchAt];
      if (branch) out.push(...resolveNodes(branch.children, local, `${at}i${branchAt}`, parentTag, ctx));
    } else {
      const list = attempt(ctx, () => evaluate(node.list, local, ctx));
      if (list === undefined) continue;
      if (!isList(list)) { ctx.diagnostics.push({ message: '{#each} needs a list' }); continue; }
      const items = list.slice(0, MAX_EACH_ITEMS);
      for (let position = 0; position < items.length; position += 1) {
        if (ctx.budget <= 0 || ctx.steps <= 0) break;
        ctx.steps -= 1;
        let inner = extendScope(local, node.item, items[position]!);
        if (node.index) inner = extendScope(inner, node.index, position);
        out.push(...resolveNodes(node.children, inner, `${at}e${position}`, parentTag, ctx));
      }
    }
  }
  flush();
  return out;
}

/**
 * Turns a document and its current state into the elements to draw. Control flow, `@let`, and every
 * expression are settled here, so rendering stays a plain map from a checked element to a component.
 */
export function resolveView(doc: UiDocument, state: Values): ResolvedView {
  const ctx: Context = { state, diagnostics: [...doc.diagnostics], budget: MAX_ELEMENTS, steps: MAX_STEPS };
  const elements = resolveNodes(doc.nodes, state, '', null, ctx);
  if (ctx.budget <= 0 || ctx.steps <= 0) ctx.diagnostics.push({ message: 'View is too large' });
  return { elements, diagnostics: ctx.diagnostics };
}
