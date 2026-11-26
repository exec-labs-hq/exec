import type { ParamDef, ParamValue } from '../model/types.js';
import {
  type DomLikeElement,
  isSafeParamKey,
  MotionImportError,
  type MotionImportReason,
} from './import-hyperframes-helpers.js';
import { humanizeParamLabel } from './params.js';

const MAX_PARAM_DEFS = 64;
const MAX_LABEL_CHARS = 128;
const MAX_ENUM_OPTIONS = 64;
const MAX_ENUM_OPTION_CHARS = 128;

const SIMPLE_TYPES: Readonly<Record<string, ParamDef['type']>> = {
  string: 'text',
  color: 'color',
  number: 'number',
  boolean: 'bool',
  enum: 'enum',
};

function fail(message: string, reason: MotionImportReason = 'invalid'): never {
  throw new MotionImportError(reason, `HyperFrames import: ${message}`);
}

export function jsLiteral(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function enumOptions(key: string, options: unknown): string[] {
  if (
    !Array.isArray(options) ||
    options.length === 0 ||
    options.length > MAX_ENUM_OPTIONS ||
    !options.every((o) => typeof o === 'string' && o.length >= 1 && o.length <= MAX_ENUM_OPTION_CHARS)
  ) {
    fail(`enum variable "${key}" needs 1 to ${MAX_ENUM_OPTIONS} non-empty string options (max ${MAX_ENUM_OPTION_CHARS} chars each).`);
  }
  return [...(options as string[])];
}

function checkDefault(key: string, type: ParamDef['type'], v: Record<string, unknown>): ParamValue {
  const value = v.default;
  const ok =
    type === 'number'
      ? typeof value === 'number' && Number.isFinite(value)
      : type === 'bool'
        ? typeof value === 'boolean'
        : typeof value === 'string';
  if (!ok) fail(`variable "${key}" needs a default matching type ${type}.`);
  return value as ParamValue;
}

export function parseVariables(raw: string | null): ParamDef[] {
  if (raw === null || raw.trim() === '') return [];
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return fail('data-composition-variables is not valid JSON.');
  }
  if (!Array.isArray(list)) fail('data-composition-variables must be a JSON array.');
  if (list.length > MAX_PARAM_DEFS) fail(`at most ${MAX_PARAM_DEFS} variables are supported.`);
  const seen = new Set<string>();
  return list.map((entry: unknown): ParamDef => {
    const v = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const key = typeof v.id === 'string' ? v.id : '';
    if (!isSafeParamKey(key) || seen.has(key)) {
      fail(`variable id "${key}" is missing, invalid or duplicated.`);
    }
    seen.add(key);
    const sourceType = String(v.type);
    const type = Object.hasOwn(SIMPLE_TYPES, sourceType) ? SIMPLE_TYPES[sourceType] : undefined;
    if (!type) {
      fail(
        `variable "${key}" has unsupported type "${String(v.type)}" (use string, color, number, boolean or enum).`,
        'unsupported',
      );
    }
    const rawLabel = typeof v.label === 'string' ? v.label.trim() : '';
    if (rawLabel.length > MAX_LABEL_CHARS) {
      fail(`variable "${key}" label exceeds ${MAX_LABEL_CHARS} characters.`);
    }
    const label = rawLabel || humanizeParamLabel(key);
    const def: ParamDef = { key, type, label, default: checkDefault(key, type, v) };
    if (type === 'number') {
      if (typeof v.min === 'number' && Number.isFinite(v.min)) def.min = v.min;
      if (typeof v.max === 'number' && Number.isFinite(v.max)) def.max = v.max;
      if (def.min !== undefined && def.max !== undefined && def.min > def.max) {
        fail(`variable "${key}" min (${def.min}) cannot exceed max (${def.max}).`);
      }
    }
    if (type === 'enum') def.options = enumOptions(key, v.options);
    if (type === 'enum' && !def.options!.includes(String(def.default))) {
      fail(`variable "${key}" default is not one of its options.`);
    }
    return def;
  });
}

function coerceOverrideValue(def: ParamDef, raw: unknown): ParamValue {
  if (def.type === 'number') {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
    if (!Number.isFinite(n)) fail(`override for "${def.key}" must be a finite number.`);
    if (def.min !== undefined && n < def.min) fail(`override for "${def.key}" is below min ${def.min}.`);
    if (def.max !== undefined && n > def.max) fail(`override for "${def.key}" exceeds max ${def.max}.`);
    return n;
  }
  if (def.type === 'bool') {
    if (typeof raw === 'boolean') return raw;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    fail(`override for "${def.key}" must be a boolean.`);
  }
  if (typeof raw !== 'string') fail(`override for "${def.key}" must be a string.`);
  if (def.type === 'enum' && (!def.options || !def.options.includes(raw))) {
    fail(`override for "${def.key}" is not one of its enum options.`);
  }
  return raw;
}

export interface HyperframesVariableOptions {
  readonly inheritedVariables?: string | null;
  readonly childVariables?: string | null;
  readonly mountVariables?: string | null;
  readonly mountOverrides?: Readonly<Record<string, string>>;
}

export function mergeHyperframesVariables(options: HyperframesVariableOptions): ParamDef[] {
  const inherited = parseVariables(options.inheritedVariables ?? null);
  const child = parseVariables(options.childVariables ?? null);
  const byKey = new Map<string, ParamDef>();
  for (const def of inherited) byKey.set(def.key, { ...def, ...(def.options ? { options: [...def.options] } : {}) });
  for (const def of child) byKey.set(def.key, { ...def, ...(def.options ? { options: [...def.options] } : {}) });
  if (byKey.size > MAX_PARAM_DEFS) {
    fail(`at most ${MAX_PARAM_DEFS} parameters are supported.`);
  }

  if (options.mountVariables !== undefined && options.mountVariables !== null && options.mountVariables.trim() !== '') {
    let parsedMount: unknown;
    try {
      parsedMount = JSON.parse(options.mountVariables);
    } catch {
      fail('scene mount data-composition-variables is not valid JSON.');
    }
    if (Array.isArray(parsedMount)) {
      for (const item of parsedMount) {
        if (!item || typeof item !== 'object') fail('mount variable override must be an object.');
        const rec = item as Record<string, unknown>;
        const key = typeof rec.id === 'string' ? rec.id : '';
        const target = byKey.get(key);
        if (!target) fail(`mount overrides undeclared variable "${key}".`);
        const rawVal = 'default' in rec ? rec.default : rec.value;
        target.default = coerceOverrideValue(target, rawVal);
      }
    } else if (parsedMount && typeof parsedMount === 'object') {
      for (const [key, rawVal] of Object.entries(parsedMount as Record<string, unknown>)) {
        const target = byKey.get(key);
        if (!target) fail(`mount overrides undeclared variable "${key}".`);
        target.default = coerceOverrideValue(target, rawVal);
      }
    } else {
      fail('scene mount data-composition-variables must be a JSON array or object.');
    }
  }

  if (options.mountOverrides) {
    for (const [key, rawVal] of Object.entries(options.mountOverrides)) {
      const target = byKey.get(key);
      if (!target) fail(`mount data-var-${key} overrides undeclared variable "${key}".`);
      target.default = coerceOverrideValue(target, rawVal);
    }
  }

  return [...byKey.values()];
}

export function bindHyperframesVariables(params: {
  root: DomLikeElement;
  defs: ParamDef[];
  styles: readonly string[];
  inlineStyles: readonly string[];
  script: string;
  slotKeys: readonly string[];
}): { boundDefs: ParamDef[]; unboundVariables: string[]; binder: string } {
  const { root, defs, styles, inlineStyles, script, slotKeys } = params;
  const textBoundKeys = new Set<string>();
  const colorBoundKeys = new Set<string>();

  for (const [attr, type, boundSet] of [
    ['data-var-text', 'text', textBoundKeys],
    ['data-var-color', 'color', colorBoundKeys],
  ] as const) {
    for (const el of Array.from(root.querySelectorAll(`[${attr}]`))) {
      const key = el.getAttribute(attr) ?? '';
      const def = defs.find((d) => d.key === key);
      if (!def || def.type !== type) {
        fail(`${attr}="${key}" needs a declared ${type === 'text' ? 'string' : 'color'} variable.`);
      }
      if (type === 'text' && el.children.length > 0) {
        fail(`${attr}="${key}" is on an element with child elements.`);
      }
      boundSet.add(key);
    }
  }

  const allCss = [...styles, ...inlineStyles].join('\n');
  const scriptReadsVariables = /\bgetVariables\s*(?:\?\.\s*)?\(/.test(script);
  const boundDefs: ParamDef[] = [];
  const unboundVariables: string[] = [];
  const lines: string[] = [];
  let varIndex = 0;

  for (const def of defs) {
    if (def.type === 'image') {
      boundDefs.push(def);
      continue;
    }
    const esc = escapeRegExp(def.key);
    const hasText = textBoundKeys.has(def.key);
    const hasColor = colorBoundKeys.has(def.key);
    const hasCss = new RegExp(`var\\(\\s*--${esc}(?![A-Za-z0-9_-])`).test(allCss);
    const hasExecKit = new RegExp(`\\bExecKit\\s*\\.\\s*param\\s*\\(\\s*(['"\`])${esc}\\1`).test(script);
    const hasScriptVar =
      scriptReadsVariables &&
      (new RegExp(`(?:\\.|\\?\\.|\\b)${esc}\\b`).test(script) ||
        new RegExp(`\\[\\s*(['"\`])${esc}\\1\\s*\\]`).test(script));

    if (!hasText && !hasColor && !hasCss && !hasExecKit && !hasScriptVar) {
      unboundVariables.push(def.key);
      continue;
    }
    boundDefs.push(def);
    const varName = `__v_${varIndex++}`;
    lines.push(
      `var ${varName} = ExecKit.param(${jsLiteral(def.key)}, ${jsLiteral(def.default)});`,
      `if (window.__hfVariablesByComp && window.__hfVariablesByComp["$ID"]) { window.__hfVariablesByComp["$ID"][${jsLiteral(def.key)}] = ${varName}; }`,
    );
    if (hasText) {
      const selector = jsLiteral(`[data-var-text="${def.key}"]`);
      lines.push(`document.querySelectorAll(${selector}).forEach(function (el) { el.textContent = String(${varName}); });`);
    }
    if (hasColor) {
      const selector = jsLiteral(`[data-var-color="${def.key}"]`);
      lines.push(`document.querySelectorAll(${selector}).forEach(function (el) { el.style.color = String(${varName}); });`);
    }
    if (hasCss) {
      lines.push(
        `var __rootEl = document.getElementById("root"); if (__rootEl && __rootEl.style) { __rootEl.style.setProperty(${jsLiteral(`--${def.key}`)}, String(${varName})); }`,
      );
    }
  }

  for (const key of slotKeys) {
    lines.push(
      `document.querySelectorAll('[data-exec-slot="${key}"]').forEach(function (el) { var url = String(ExecKit.param(${jsLiteral(key)}, "")); if (url) el.setAttribute('src', url); });`,
    );
  }

  return {
    boundDefs,
    unboundVariables,
    binder: lines.join('\n    '),
  };
}
