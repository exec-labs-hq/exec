/**
 * The one structured logger for Exec Node processes.
 *
 * Lines are JSON with the same core keys as the API and the Rust processes
 * (`time`, `level`, `msg`, `service`, `component`), so one query works across
 * every runtime. Callers pass a short constant message plus typed fields;
 * secrets are redacted by key name and every value is bounded.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogFields = Readonly<Record<string, unknown>>;

export interface LogSink {
  write(line: string): void;
}

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  /** A logger that adds `bindings` (typically `{ component }`) to every line. */
  child(bindings: LogFields): Logger;
}

export interface LoggerOptions {
  readonly service: string;
  readonly sink: LogSink;
  readonly level?: LogLevel;
  readonly now?: () => Date;
}

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SENSITIVE_KEY = /(authorization|cookie|token|secret|password|api[_-]?key|signature)/i;
const ERROR_LIKE_KEY = /^(error|reason|cause)$/i;
const REDACTED = '[REDACTED]';
const MAX_STRING = 4096;
const MAX_DEPTH = 4;
const MAX_ENTRIES = 50;

export function parseLogLevel(value: string | undefined): LogLevel {
  const normalized = value?.trim().toLowerCase();
  return normalized === 'debug' || normalized === 'info' || normalized === 'warn' || normalized === 'error'
    ? normalized
    : 'info';
}

export function createLogger(options: LoggerOptions): Logger {
  return build(options, {});
}

function build(options: LoggerOptions, bindings: LogFields): Logger {
  const threshold = RANK[options.level ?? 'info'];
  const now = options.now ?? (() => new Date());
  const emit = (level: LogLevel, msg: string, fields?: LogFields): void => {
    if (RANK[level] < threshold) return;
    try {
      const cleanBindings = sanitize(bindings, 0, new WeakSet()) as Record<string, unknown>;
      const cleanFields = fields ? (sanitize(fields, 0, new WeakSet()) as Record<string, unknown>) : undefined;
      const component =
        typeof bindings.component === 'string' && bindings.component.length > 0
          ? bindings.component
          : options.service;
      // Core keys are written last so a field can never spoof them.
      const line = {
        ...cleanBindings,
        ...cleanFields,
        time: now().toISOString(),
        level: level.toUpperCase(),
        service: options.service,
        component,
        msg: truncate(msg),
      };
      options.sink.write(`${JSON.stringify(line)}\n`);
    } catch {
      // Logging must never throw into the caller.
    }
  };
  return {
    debug: (msg, fields) => emit('debug', msg, fields),
    info: (msg, fields) => emit('info', msg, fields),
    warn: (msg, fields) => emit('warn', msg, fields),
    error: (msg, fields) => emit('error', msg, fields),
    child: (extra) => build(options, { ...bindings, ...extra }),
  };
}

function truncate(value: string): string {
  return value.length <= MAX_STRING ? value : `${value.slice(0, MAX_STRING)}...[truncated]`;
}

function sanitize(value: unknown, depth: number, seen: WeakSet<object>, parentKey?: string): unknown {
  if (typeof value === 'string') return truncate(value);
  if (value === null || typeof value !== 'object') {
    return typeof value === 'bigint' ? value.toString() : typeof value === 'function' ? undefined : value;
  }
  if (value instanceof Error) {
    const code = readCode(value);
    return { name: value.name, ...(code !== undefined ? { code } : {}) };
  }
  if (seen.has(value)) return '[circular]';
  if (!Array.isArray(value) && parentKey && ERROR_LIKE_KEY.test(parentKey) && hasOwnMessage(value)) {
    return reduceErrorLike(value);
  }
  if (depth >= MAX_DEPTH) return '[depth limit]';
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.slice(0, MAX_ENTRIES).map((item) => sanitize(item, depth + 1, seen));
    }
    let keys: string[];
    try {
      keys = Object.keys(value).slice(0, MAX_ENTRIES);
    } catch {
      return '[unreadable]';
    }
    const result: Record<string, unknown> = {};
    const record = value as Record<string, unknown>;
    for (const key of keys) {
      if (key === 'stack') continue;
      if (SENSITIVE_KEY.test(key)) {
        result[key] = REDACTED;
        continue;
      }
      try {
        result[key] = sanitize(record[key], depth + 1, seen, key);
      } catch {
        result[key] = '[unreadable]';
      }
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

function readCode(value: object): string | undefined {
  try {
    if (!('code' in value)) return undefined;
    const code = value.code;
    return typeof code === 'string' || typeof code === 'number' ? truncate(String(code)) : undefined;
  } catch {
    return undefined;
  }
}

function hasOwnMessage(value: object): boolean {
  try {
    return 'message' in value;
  } catch {
    return false;
  }
}

function reduceErrorLike(value: object): Record<string, string> {
  const code = readCode(value);
  let name: string | undefined;
  let type: string | undefined;
  try {
    if ('name' in value && typeof value.name === 'string' && value.name.length > 0) name = truncate(value.name);
  } catch {
    // ignore throwing getter
  }
  try {
    if ('type' in value && typeof value.type === 'string' && value.type.length > 0) type = truncate(value.type);
  } catch {
    // ignore throwing getter
  }
  return {
    ...(name ? { name } : !type ? { name: 'Error' } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(type ? { type } : {}),
  };
}
