import type { ParamDef, ParamValue } from '../model/types.js';
import {
  type DomLikeElement,
  MotionImportError,
  RESERVED_PARAM_KEYS,
  stripCssComments,
} from './import-hyperframes-helpers.js';

export type HyperframesControlBindingKind = 'markup' | 'script' | 'css';
export interface UnboundHyperframesVariable { key: string; label: string; type: ParamDef['type']; reason: 'unbound'; }
export interface BoundHyperframesControl { def: ParamDef; bindings: HyperframesControlBindingKind[]; }
export interface ControlValidationResult {
  boundDefs: ParamDef[];
  boundControls: BoundHyperframesControl[];
  unboundVariables: UnboundHyperframesVariable[];
  binder: string;
}

const JS_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function stripJsComments(src: string): string {
  let out = '', quote = '';
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!, next = src[i + 1];
    if (quote) {
      if (ch === '\\' && i + 1 < src.length) { out += src.slice(i, i + 2); i += 1; continue; }
      if (ch === quote) quote = '';
      out += ch;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; out += ch; continue; }
    if (ch === '/' && next === '/') { while (i + 1 < src.length && src[i + 1] !== '\n') i += 1; continue; }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 1;
      out += ' ';
      continue;
    }
    out += ch;
  }
  return out;
}

function collectDestructuredNames(body: string, out: Set<string>): void {
  for (const part of body.split(',')) {
    const t = part.trim();
    if (!t || t.startsWith('...')) continue;
    const m = /^(["'])([^"']+)\1\s*:/.exec(t) ?? /^([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*[:=]|$)/.exec(t);
    const name = m?.[2] ?? m?.[1];
    if (name) out.add(name);
  }
}

/** Marks characters inside string/template literal text (not `${}` code), so matches there are ignored. */
function literalMask(src: string): Uint8Array {
  const mask = new Uint8Array(src.length);
  const stack: Array<{ kind: 'tpl' | 'brace' }> = [];
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!;
    const top = stack[stack.length - 1];
    if (top?.kind === 'tpl') {
      mask[i] = 1;
      if (ch === '\\') { mask[i + 1] = 1; i += 1; } else if (ch === '`') stack.pop();
      else if (ch === '$' && src[i + 1] === '{') { mask[i + 1] = 1; mask[i] = 1; i += 1; stack.push({ kind: 'brace' }); mask[i] = 0; }
      continue;
    }
    if (ch === '"' || ch === "'") {
      for (i += 1; i < src.length && src[i] !== ch && src[i] !== '\n'; i += 1) { mask[i] = 1; if (src[i] === '\\') { i += 1; mask[i] = 1; } }
      if (i < src.length) mask[i] = 1;
    } else if (ch === '`') stack.push({ kind: 'tpl' });
    else if (ch === '{' && top) stack.push({ kind: 'brace' });
    else if (ch === '}' && top?.kind === 'brace') stack.pop();
  }
  return mask;
}

interface ScriptInfo { cleanScript: string; mask: Uint8Array; holders: Set<string>; destructured: Set<string> }

const GV = String.raw`(?:[A-Za-z_$][\w$]*\s*(?:\?\.|\.)\s*)*getVariables\s*(?:\?\.\s*)?\(\s*\)(?:\s*(?:\|\||\?\?)\s*\{\s*\})?\s*(?=[;,\n)]|$)`;

function codeExec(re: RegExp, text: string, mask: Uint8Array): RegExpExecArray[] {
  const out: RegExpExecArray[] = [];
  const g = re.global ? re : new RegExp(re.source, `${re.flags}g`);
  g.lastIndex = 0;
  for (let m = g.exec(text); m !== null; m = g.exec(text)) {
    if (m[0] === '') g.lastIndex += 1;
    if (!mask[m.index]) out.push(m);
  }
  return out;
}

function analyzeScriptVariableReads(script: string): ScriptInfo {
  const cleanScript = stripJsComments(script);
  const mask = literalMask(cleanScript);
  const holders = new Set<string>();
  const destructured = new Set<string>();
  for (const m of codeExec(new RegExp(String.raw`(?:(?:const|let|var)\s+|(?<![.\w$]))([A-Za-z_$][\w$]*)\s*=(?!=)\s*${GV}`), cleanScript, mask)) if (m[1]) holders.add(m[1]);
  for (const m of codeExec(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*(?:\|\||\?\?)/, cleanScript, mask)) if (m[1] && m[2] && holders.has(m[2])) holders.add(m[1]);
  for (const m of codeExec(new RegExp(String.raw`(?:const|let|var)\s*\{([^}]+)\}\s*=\s*${GV}`), cleanScript, mask)) if (m[1]) collectDestructuredNames(m[1], destructured);
  for (const m of codeExec(/(?:const|let|var)\s*\{([^}]+)\}\s*=\s*\(?\s*([A-Za-z_$][\w$]*)\b/, cleanScript, mask)) if (m[1] && m[2] && holders.has(m[2])) collectDestructuredNames(m[1], destructured);
  return { cleanScript, mask, holders, destructured };
}

function isKeyReadInScript(key: string, info: ScriptInfo): boolean {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const { cleanScript, mask, holders, destructured } = info;
  const hit = (src: string) => codeExec(new RegExp(src), cleanScript, mask).length > 0;
  if (destructured.has(key)) return true;
  if (hit(`\\bExecKit\\s*\\.\\s*param\\s*\\(\\s*(['"\`])${esc}\\1`)) return true;
  if (hit(`\\bgetVariables\\s*(?:\\?\\.\\s*)?\\(\\s*\\)\\s*(?:\\?\\.\\s*)?\\[\\s*(['"\`])${esc}\\1\\s*\\]`)) return true;
  const isIdent = JS_IDENT_RE.test(key);
  if (isIdent && hit(`\\bgetVariables\\s*(?:\\?\\.\\s*)?\\(\\s*\\)\\s*(?:\\?\\.|\\.)\\s*${esc}(?![A-Za-z0-9_$])`)) return true;
  for (const holder of holders) {
    const eh = holder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (isIdent && hit(`(?<![.\\w$])${eh}\\s*(?:\\?\\.|\\.)\\s*${esc}(?![A-Za-z0-9_$])`)) return true;
    if (hit(`(?<![.\\w$])${eh}\\s*(?:\\?\\.\\s*)?\\[\\s*(['"\`])${esc}\\1\\s*\\]`)) return true;
    if (hit(`(['"\`])${esc}\\1\\s+in\\s+${eh}(?![A-Za-z0-9_$])`)) return true;
    if (hit(`\\b(?:hasOwn|hasOwnProperty\\s*\\.\\s*call)\\s*\\(\\s*${eh}\\s*,\\s*(['"\`])${esc}\\1\\s*\\)`)) return true;
  }
  return false;
}

export function validateHyperframesControls(params: {
  root: DomLikeElement; defs: ParamDef[]; styles: readonly string[];
  inlineStyles: readonly string[]; script: string; slotKeys: readonly string[];
}): ControlValidationResult {
  const { root, defs, styles, inlineStyles, script, slotKeys } = params;
  const textBound = new Set<string>();
  const colorBound = new Set<string>();
  for (const [attr, type, set] of [['data-var-text', 'text', textBound], ['data-var-color', 'color', colorBound]] as const) {
    for (const el of Array.from(root.querySelectorAll(`[${attr}]`))) {
      const key = el.getAttribute(attr) ?? '';
      const def = defs.find((d) => d.key === key);
      if (!def || def.type !== type) {
        throw new MotionImportError('invalid', `HyperFrames import: ${attr}="${key}" needs a declared ${type === 'text' ? 'string' : 'color'} variable.`);
      }
      if (type === 'text' && el.children.length > 0) {
        throw new MotionImportError('invalid', `HyperFrames import: ${attr}="${key}" is on an element with child elements.`);
      }
      set.add(key);
    }
  }

  const allCss = stripCssComments([...styles, ...inlineStyles].join('\n'));
  const scriptInfo = analyzeScriptVariableReads(script);
  const boundDefs: ParamDef[] = [];
  const boundControls: BoundHyperframesControl[] = [];
  const unboundVariables: UnboundHyperframesVariable[] = [];
  for (const def of defs) {
    if (def.type === 'image') { boundDefs.push(def); boundControls.push({ def, bindings: ['markup'] }); continue; }
    const bindings: HyperframesControlBindingKind[] = [];
    if (textBound.has(def.key) || colorBound.has(def.key)) bindings.push('markup');
    if (isKeyReadInScript(def.key, scriptInfo)) bindings.push('script');
    const esc = def.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`var\\(\\s*--p-${esc}(?![A-Za-z0-9_-])`).test(allCss)) bindings.push('css');
    if (bindings.length === 0) {
      unboundVariables.push({ key: def.key, label: def.label, type: def.type, reason: 'unbound' });
      continue;
    }
    boundDefs.push(def);
    boundControls.push({ def, bindings });
  }

  const selectors: string[] = [], body: string[] = [];
  if (slotKeys.length > 0) {
    selectors.push('[data-exec-slot]');
    body.push("if((k=el.getAttribute('data-exec-slot'))&&(v=ExecKit.param(k,''))){el.loading='eager';el.setAttribute('src',String(v));}");
  }
  if (textBound.size > 0) {
    selectors.push('[data-var-text]');
    body.push("if((k=el.getAttribute('data-var-text'))&&(v=ExecKit.param(k,null))!=null)el.textContent=String(v);");
  }
  if (colorBound.size > 0) {
    selectors.push('[data-var-color]');
    body.push("if((k=el.getAttribute('data-var-color'))&&(v=ExecKit.param(k,null))!=null)el.style.color=String(v);");
  }
  const binder = selectors.length > 0 ? `document.querySelectorAll('${selectors.join(',')}').forEach(function(el){var k,v;${body.join('')}});` : '';
  return { boundDefs, boundControls, unboundVariables, binder };
}

export function parseVariableOverridesJson(raw: string | null | undefined, label = 'data-variable-values'): Record<string, ParamValue> {
  const out: Record<string, ParamValue> = {};
  if (raw === undefined || raw === null || raw.trim() === '') return out;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch {
    throw new MotionImportError('invalid', `HyperFrames import: ${label} is not valid JSON.`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new MotionImportError('invalid', `HyperFrames import: ${label} must be a JSON object.`);
  }
  for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
    if (Object.hasOwn(RESERVED_PARAM_KEYS, key)) continue;
    if (typeof val === 'string' || (typeof val === 'number' && Number.isFinite(val)) || typeof val === 'boolean') out[key] = val;
    else throw new MotionImportError('invalid', `HyperFrames import: ${label}["${key}"] must be a string, number, or boolean.`);
  }
  return out;
}

export function filterVariableOverridesForBoundDefs(
  overrides: Readonly<Record<string, unknown>>,
  boundDefs: readonly ParamDef[],
): { params: Record<string, ParamValue>; ignoredKeys: string[]; invalidKeys: Array<{ key: string; message: string }> } {
  const byKey = new Map(boundDefs.map((d) => [d.key, d]));
  const params: Record<string, ParamValue> = {};
  const ignoredKeys: string[] = [];
  const invalidKeys: Array<{ key: string; message: string }> = [];
  for (const [key, raw] of Object.entries(overrides)) {
    if (Object.hasOwn(RESERVED_PARAM_KEYS, key)) continue;
    const def = byKey.get(key);
    if (!def || def.type === 'image') { ignoredKeys.push(key); continue; }
    if (def.type === 'number') {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
      if (!Number.isFinite(n)) invalidKeys.push({ key, message: `Override "${key}" must be a finite number.` });
      else if (def.min !== undefined && n < def.min) invalidKeys.push({ key, message: `Override "${key}" is below min ${def.min}.` });
      else if (def.max !== undefined && n > def.max) invalidKeys.push({ key, message: `Override "${key}" exceeds max ${def.max}.` });
      else params[key] = n;
    } else if (def.type === 'bool') {
      if (typeof raw === 'boolean') params[key] = raw;
      else if (raw === 'true' || raw === 'false') params[key] = raw === 'true';
      else invalidKeys.push({ key, message: `Override "${key}" must be a boolean.` });
    } else if (typeof raw !== 'string') {
      invalidKeys.push({ key, message: `Override "${key}" must be a string.` });
    } else if (def.type === 'enum' && (!def.options || !def.options.includes(raw))) {
      invalidKeys.push({ key, message: `Override "${key}" is not one of its enum options.` });
    } else {
      params[key] = raw;
    }
  }
  return { params, ignoredKeys, invalidKeys };
}

/** Decodes a legacy mount `data-composition-variables` array or object into per-placement defaults. */
export function parseLegacyMountDefaults(raw: string | null): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  if (raw === null || raw.trim() === '') return out;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new MotionImportError('invalid', 'HyperFrames import: mount data-composition-variables is not valid JSON.'); }
  const put = (key: unknown, val: unknown) => { if (typeof key === 'string' && key !== '' && !Object.hasOwn(RESERVED_PARAM_KEYS, key)) out[key] = val; };
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (!item || typeof item !== 'object') throw new MotionImportError('invalid', 'HyperFrames import: mount variable override must be an object.');
      const rec = item as Record<string, unknown>;
      put(rec.id, 'default' in rec ? rec.default : rec.value);
    }
  } else if (parsed && typeof parsed === 'object') {
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) put(k, v);
  } else throw new MotionImportError('invalid', 'HyperFrames import: mount data-composition-variables must be a JSON array or object.');
  return out;
}
