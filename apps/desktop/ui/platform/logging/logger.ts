/**
 * The one logger for renderer code.
 *
 * Use `createLogger('feature-name')` instead of `console.*`. Warnings and
 * errors are also forwarded to the native log file (see transport.ts), because a
 * webview console is invisible to a beta tester and lost on restart.
 *
 * Privacy rules, enforced here rather than at each call site:
 * - an Error is reduced to its `name` and string `code`; message and stack text
 *   can quote a path, a title, or the person's own words,
 * - fields named like a secret are redacted,
 * - every string and the whole field set are bounded.
 */

import { forwardToNative, type ForwardLevel } from './transport.js';

export type LogFields = Readonly<Record<string, unknown>>;

export interface UiLogger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

const SENSITIVE_KEY = /(authorization|cookie|token|secret|password|api[_-]?key|signature)/i;
const ERROR_KEY = /^(error|reason|cause|failure)$/i;
const FORBIDDEN_KEY = /^(message|stack)$/i;
const JS_TYPE = /^(string|number|bigint|boolean|symbol|undefined|object|function)$/;
const MAX_MESSAGE = 200;
const MAX_VALUE = 200;
const MAX_ENTRIES = 20;
const MAX_DEPTH = 3;
const MAX_COMPONENT = 48;
const MAX_FIELDS_BYTES = 2048;
const TRUNCATED_FIELDS_JSON = '{"truncated":true}';
const encoder = new TextEncoder();

export function createLogger(component: string): UiLogger {
  const name = sanitizeComponent(component);
  return {
    debug: (message, fields) => writeConsole('debug', name, message, fields),
    info: (message, fields) => writeConsole('info', name, message, fields),
    warn: (message, fields) => emit('warn', name, message, fields),
    error: (message, fields) => emit('error', name, message, fields),
  };
}

function sanitizeComponent(component: string): string {
  const cleaned = component.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, MAX_COMPONENT);
  return cleaned || 'ui';
}

function truncateUtf8(input: string, maxBytes: number): string {
  if (encoder.encode(input).length <= maxBytes) return input;
  let bytes = 0;
  let end = 0;
  for (const ch of input) {
    const chBytes = encoder.encode(ch).length;
    if (bytes + chBytes > maxBytes) break;
    bytes += chBytes;
    end += ch.length;
  }
  return input.slice(0, end);
}

function serializeFields(clean: Record<string, unknown> | undefined): string | undefined {
  if (!clean) return undefined;
  const json = JSON.stringify(clean);
  if (!json) return undefined;
  return encoder.encode(json).length > MAX_FIELDS_BYTES ? TRUNCATED_FIELDS_JSON : json;
}

function emit(level: ForwardLevel, component: string, message: string, fields?: LogFields): void {
  try {
    const safeComponent = sanitizeComponent(component);
    const clean = fields ? (sanitize(fields, 0, new WeakSet()) as Record<string, unknown>) : undefined;
    const serialized = serializeFields(clean);
    writeConsole(level, safeComponent, message, clean);
    forwardToNative({
      level,
      component: safeComponent,
      message: truncateUtf8(message, MAX_MESSAGE) || 'unspecified',
      ...(serialized ? { fields: serialized } : {}),
    });
  } catch {
    // Logging must never throw into a caller.
  }
}

/** The console is development only; production diagnostics go through the native sink. */
function writeConsole(level: 'debug' | 'info' | 'warn' | 'error', component: string, message: string, fields?: LogFields): void {
  if (!import.meta.env.DEV) return;
  try {
    // eslint-disable-next-line no-console -- this adapter is the one allowed console writer
    console[level](`[${component}] ${message}`, fields ?? '');
  } catch {
    // Logging must never affect rendering or recovery.
  }
}

function clipString(value: string): string {
  return value.length > MAX_VALUE ? `${value.slice(0, MAX_VALUE)}...` : value;
}

function isErrorLikeObject(value: object): boolean {
  try {
    return (
      Object.prototype.hasOwnProperty.call(value, 'message')
      || Object.prototype.hasOwnProperty.call(value, 'stack')
      || 'message' in value
      || 'stack' in value
    );
  } catch {
    return false;
  }
}

export function reduceErrorValue(value: unknown): Record<string, unknown> {
  if (value instanceof Error) {
    let name = 'Error';
    try {
      if (typeof value.name === 'string' && value.name) name = clipString(value.name);
    } catch {
      name = '[unreadable]';
    }
    const out: Record<string, unknown> = { name };
    try {
      const code = Reflect.get(value, 'code');
      if (typeof code === 'string') out.code = clipString(code);
    } catch {
      out.code = '[unreadable]';
    }
    return out;
  }
  if (value === null || typeof value !== 'object') {
    return { type: typeof value };
  }
  if (Array.isArray(value)) {
    return { type: 'object' };
  }
  const reduced: Record<string, unknown> = {};
  try {
    const name = Reflect.get(value, 'name');
    if (typeof name === 'string') reduced.name = clipString(name);
  } catch {
    reduced.name = '[unreadable]';
  }
  try {
    const code = Reflect.get(value, 'code');
    if (typeof code === 'string' || typeof code === 'number') {
      reduced.code = clipString(String(code));
    }
  } catch {
    reduced.code = '[unreadable]';
  }
  try {
    const retryable = Reflect.get(value, 'retryable');
    if (typeof retryable === 'boolean') reduced.retryable = retryable;
  } catch {
    // ignore
  }
  if (Object.keys(reduced).length > 0) return reduced;
  try {
    const kind = Reflect.get(value, 'type');
    if (Object.keys(value).length === 1 && typeof kind === 'string' && JS_TYPE.test(kind)) {
      return { type: kind };
    }
  } catch {
    // ignore
  }
  return { type: 'object' };
}

export function sanitize(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === 'string') return clipString(value);
  if (typeof value === 'bigint') return value.toString();
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' || typeof value === 'symbol' ? undefined : value;
  }
  if (seen.has(value)) return '[circular]';
  if (value instanceof Error) return reduceErrorValue(value);
  if (depth >= MAX_DEPTH) return '[depth limit]';
  seen.add(value);
  if (Array.isArray(value)) return value.slice(0, MAX_ENTRIES).map((item) => sanitize(item, depth + 1, seen));
  if (isErrorLikeObject(value)) return reduceErrorValue(value);
  const result: Record<string, unknown> = {};
  let keys: string[];
  try {
    keys = Object.keys(value).slice(0, MAX_ENTRIES);
  } catch {
    return '[unreadable]';
  }
  for (const key of keys) {
    if (FORBIDDEN_KEY.test(key)) continue;
    if (SENSITIVE_KEY.test(key)) {
      result[key] = '[REDACTED]';
      continue;
    }
    try {
      const entry = Reflect.get(value, key);
      result[key] = ERROR_KEY.test(key)
        ? reduceErrorValue(entry)
        : sanitize(entry, depth + 1, seen);
    } catch {
      result[key] = '[unreadable]';
    }
  }
  return result;
}
