import { defaultLogDirectory } from './directory.js';
import { createLogger, parseLogLevel, type LogFields, type Logger } from './logger.js';
import { fileSink, multiSink, stderrSink, type ClosableSink } from './sinks.js';

export { createLogger, parseLogLevel } from './logger.js';
export type { LogFields, Logger, LogLevel, LogSink } from './logger.js';
export { defaultLogDirectory } from './directory.js';
export { fileSink, multiSink, stderrSink } from './sinks.js';

let file: ClosableSink | undefined;
let current: Logger | undefined;

/**
 * Builds the process logger. Call once at the top of a process entrypoint.
 *
 * `EXEC_LOG` accepts a plain level (`debug`, `info`, `warn`, `error`); the Rust
 * per-target syntax is read as its first bare level. stderr is added only for a
 * terminal: a supervising parent otherwise forwards it and the file is the record.
 */
export function createProcessLogger(service: string, env: NodeJS.ProcessEnv = process.env): Logger {
  const directory = defaultLogDirectory(env);
  file = directory ? fileSink(directory, service) : undefined;
  const sinks = [...(file ? [file] : []), ...(process.stderr.isTTY ? [stderrSink] : [])];
  const level = parseLogLevel(env.EXEC_LOG?.split(',').find((entry) => !entry.includes('='))?.trim());
  current = createLogger({ service, level, sink: multiSink(...sinks) });
  return processLogger();
}

function lazyLogger(bindings?: LogFields): Logger {
  const resolve = (): Logger => {
    current ??= createLogger({ service: 'exec', sink: stderrSink });
    return bindings ? current.child(bindings) : current;
  };
  return {
    debug: (msg, fields) => resolve().debug(msg, fields),
    info: (msg, fields) => resolve().info(msg, fields),
    warn: (msg, fields) => resolve().warn(msg, fields),
    error: (msg, fields) => resolve().error(msg, fields),
    child: (extra) => lazyLogger(bindings ? { ...bindings, ...extra } : { ...extra }),
  };
}

/**
 * The logger for code that does not own the process entrypoint. Before
 * `createProcessLogger` runs (tests, tools) it falls back to stderr only,
 * and switches to the configured process logger once `createProcessLogger` runs.
 */
export function processLogger(): Logger {
  return lazyLogger();
}

/** Flushes the file sink. Await it before an explicit `process.exit`. */
export async function closeProcessLogger(): Promise<void> {
  await file?.close();
}
