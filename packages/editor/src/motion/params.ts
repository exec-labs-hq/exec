import type { ParamDef, ParamType, ParamValue } from '../model/types.js';
import { scanMotionHtml } from './html-scan.js';
import type { MotionFinding, MotionParamsValidation } from './types.js';

const PARAM_KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const RESERVED_PARAM_KEYS: Readonly<Record<string, boolean>> = {
  ['__proto__']: true,
  constructor: true,
  prototype: true,
};
const COLOR_VALUE_RE = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgb|hsl)a?\([^)]+\)|var\(--[^)]+\))$/i;
const COLOR_KEY_RE = /(?:^|(?:[_-]))(?:color|bg|background|accent|fill|stroke|tint)$/i;
const VALID_PARAM_TYPES: Readonly<Record<ParamType, true>> = {
  text: true, color: true, number: true, enum: true, image: true, font: true, bool: true,
};
export interface ExtractedParamCall {
  readonly key: string;
  readonly fallback: ParamValue | undefined;
  readonly line: number;
}

export function humanizeParamLabel(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!spaced) return key;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function parseFallbackLiteral(raw: string | undefined): ParamValue | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  const strMatch = /^(['"`])((?:\\.|(?!\1)[^\\\r\n])*)\1$/.exec(trimmed);
  if (strMatch) {
    return (strMatch[2] ?? '').replace(/\\(['"`\\nrt])/g, (_m, ch: string) => {
      if (ch === 'n') return '\n';
      if (ch === 'r') return '\r';
      if (ch === 't') return '\t';
      return ch;
    });
  }
  return undefined;
}

export function extractExecKitParamCalls(html: string): ExtractedParamCall[] {
  const scanned = scanMotionHtml(html);
  const out: ExtractedParamCall[] = [];
  const callRe = /\bExecKit\s*\.\s*param\s*\(\s*(['"`])([A-Za-z_][A-Za-z0-9_-]{0,63})\1(?:\s*,\s*([^)]*?))?\s*\)/g;
  for (const script of scanned.scripts) {
    let m: RegExpExecArray | null;
    callRe.lastIndex = 0;
    while ((m = callRe.exec(script.content)) !== null) {
      const key = m[2] ?? '';
      let line = script.line;
      for (let i = 0; i < m.index; i += 1) {
        if (script.content.charCodeAt(i) === 10) line += 1;
      }
      out.push({ key, fallback: parseFallbackLiteral(m[3]), line });
    }
  }
  return out;
}

function inferSingleType(key: string, fallback: ParamValue | undefined): { type: ParamType; defaultVal: ParamValue } {
  if (typeof fallback === 'number') return { type: 'number', defaultVal: fallback };
  if (typeof fallback === 'boolean') return { type: 'bool', defaultVal: fallback };
  const str = typeof fallback === 'string' ? fallback : '';
  if (COLOR_VALUE_RE.test(str.trim()) || (!str && COLOR_KEY_RE.test(key)) || (COLOR_KEY_RE.test(key) && str.startsWith('#'))) {
    return { type: 'color', defaultVal: str || '#ffffff' };
  }
  return { type: 'text', defaultVal: str };
}

export function inferParamDefs(html: string, explicitDefs?: readonly ParamDef[]): ParamDef[] {
  if (explicitDefs !== undefined) {
    return explicitDefs.map((def) => ({
      ...def,
      ...(def.options ? { options: [...def.options] } : {}),
    }));
  }
  const seen = new Set<string>();
  const defs: ParamDef[] = [];
  for (const call of extractExecKitParamCalls(html)) {
    if (!PARAM_KEY_RE.test(call.key) || Object.hasOwn(RESERVED_PARAM_KEYS, call.key) || seen.has(call.key)) continue;
    seen.add(call.key);
    const { type, defaultVal } = inferSingleType(call.key, call.fallback);
    defs.push({
      key: call.key,
      type,
      label: humanizeParamLabel(call.key),
      default: defaultVal,
    });
  }
  return defs;
}

function validateSingleValue(def: ParamDef, value: unknown, findings: MotionFinding[], labelPrefix: string): value is ParamValue {
  if (def.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      findings.push({
        level: 'error',
        code: 'exec_param_invalid',
        message: `${labelPrefix} "${def.key}" must be a finite number.`,
        fix: `Pass a numeric value for "${def.key}".`,
      });
      return false;
    }
    if (def.min !== undefined && value < def.min) {
      findings.push({
        level: 'error',
        code: 'exec_param_invalid',
        message: `${labelPrefix} "${def.key}" (${value}) is below minimum ${def.min}.`,
        fix: `Set "${def.key}" to at least ${def.min}.`,
      });
      return false;
    }
    if (def.max !== undefined && value > def.max) {
      findings.push({
        level: 'error',
        code: 'exec_param_invalid',
        message: `${labelPrefix} "${def.key}" (${value}) exceeds maximum ${def.max}.`,
        fix: `Set "${def.key}" to at most ${def.max}.`,
      });
      return false;
    }
    return true;
  }
  if (def.type === 'bool') {
    if (typeof value !== 'boolean') {
      findings.push({
        level: 'error',
        code: 'exec_param_invalid',
        message: `${labelPrefix} "${def.key}" must be a boolean.`,
        fix: `Pass true or false for "${def.key}".`,
      });
      return false;
    }
    return true;
  }
  if (typeof value !== 'string') {
    findings.push({
      level: 'error',
      code: 'exec_param_invalid',
      message: `${labelPrefix} "${def.key}" must be a string.`,
      fix: `Pass a string value for "${def.key}".`,
    });
    return false;
  }
  if (def.type === 'enum') {
    if (!Array.isArray(def.options) || def.options.length === 0 || !def.options.includes(value)) {
      const opts = Array.isArray(def.options) && def.options.length > 0 ? def.options.join(', ') : '(none)';
      findings.push({
        level: 'error',
        code: 'exec_param_invalid',
        message: `${labelPrefix} "${def.key}" value "${value}" is not in options: ${opts}.`,
        fix: `Choose one of the declared options for "${def.key}": ${opts}.`,
      });
      return false;
    }
  }
  return true;
}

export function validateMotionParams(
  defs: readonly ParamDef[],
  values?: Readonly<Record<string, unknown>>,
): MotionParamsValidation {
  const findings: MotionFinding[] = [];
  const byKey = new Map<string, ParamDef>();
  const resolved: Record<string, ParamValue> = Object.create(null) as Record<string, ParamValue>;

  for (const def of defs) {
    if (!PARAM_KEY_RE.test(def.key) || Object.hasOwn(RESERVED_PARAM_KEYS, def.key)) {
      findings.push({
        level: 'error',
        code: 'exec_param_invalid',
        message: `Invalid parameter key "${def.key}".`,
        fix: 'Use alphanumeric, underscore, or hyphen keys starting with a letter or underscore (max 64 chars, excluding reserved prototype keys).',
      });
      continue;
    }
    if (byKey.has(def.key)) {
      findings.push({
        level: 'error',
        code: 'exec_param_invalid',
        message: `Duplicate parameter definition for "${def.key}".`,
        fix: `Declare "${def.key}" only once in paramDefs.`,
      });
      continue;
    }
    if (!Object.hasOwn(VALID_PARAM_TYPES, def.type)) {
      findings.push({
        level: 'error',
        code: 'exec_param_invalid',
        message: `Unsupported parameter type "${String(def.type)}" on "${def.key}".`,
        fix: 'Use one of: text, color, number, enum, image, font, bool.',
      });
      continue;
    }
    if (def.min !== undefined && def.max !== undefined && def.min > def.max) {
      findings.push({
        level: 'error',
        code: 'exec_param_invalid',
        message: `Parameter "${def.key}" has min (${def.min}) greater than max (${def.max}).`,
        fix: 'Ensure min <= max in paramDefs.',
      });
      continue;
    }
    byKey.set(def.key, def);
    if (validateSingleValue(def, def.default, findings, 'Default for parameter')) {
      resolved[def.key] = def.default;
    }
  }

  if (values) {
    for (const key of Object.keys(values).sort()) {
      const val = values[key];
      if (val === undefined) continue;
      const def = byKey.get(key);
      if (!def) {
        findings.push({
          level: 'error',
          code: 'exec_param_undeclared',
          message: `Parameter "${key}" is not declared in paramDefs.`,
          fix: `Declare "${key}" in params_def / paramDefs or remove it from params.`,
        });
        continue;
      }
      if (validateSingleValue(def, val, findings, 'Parameter')) {
        resolved[key] = val;
      }
    }
  }

  const ok = !findings.some((f) => f.level === 'error');
  return { ok, params: { ...resolved }, problems: findings, findings };
}
