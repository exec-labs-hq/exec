#!/usr/bin/env node

/**
 * M4's seam continuity fence, carried past the M7 command cutover.
 *
 * The M1 dependency guard owns the no-Tauri law for `exec-domain`. This
 * preserves M4's more specific regressions. After the daemon cutover the
 * desktop process no longer owns a PTY adapter at all (PTYs are served by
 * `execd`), so this fence now checks the portable shell seams that remain
 * (`event_sink.rs`, `execution_context.rs`) plus the domain PTY invariants:
 * output must be owner-scoped through the EventSink, and the session adapter
 * must retain its bounded blocking executor handoff.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
const nativeRoot = join(repoRoot, 'apps/desktop/src-tauri/src');
const domainRoot = join(repoRoot, 'apps/desktop/src-tauri/crates/exec-domain/src');
const portableFiles = ['event_sink.rs', 'execution_context.rs'];
const forbidden = [
  /\btauri\b/u,
  /\bAppHandle\b/u,
  /\bWebviewWindow\b/u,
  /\bState\s*(?:<|::)/u,
  /tauri::async_runtime/u,
];

function main() {
  const violations = [];
  for (const sourcePath of portableFiles) {
    const source = readFileSync(join(nativeRoot, sourcePath), 'utf8');
    if (forbidden.some((pattern) => pattern.test(source))) violations.push(sourcePath);
  }
  if (violations.length > 0) {
    throw new Error(`M4 portable seam names desktop runtime types:\n${violations.map((path) => `  ${path}`).join('\n')}`);
  }

  const spawn = readFileSync(join(domainRoot, 'pty/spawn.rs'), 'utf8');
  if (/\.emit(?:_to)?\s*\(/u.test(spawn)) {
    throw new Error('M4 PTY output bypasses EventSink');
  }
  if (!spawn.includes('EventScope::Owner')) {
    throw new Error('M4 PTY output is not owner scoped');
  }

  // M5 moves the portable session workflow into exec-domain. The desktop
  // adapter no longer owns a file for this behavior, so inspect the domain
  // source that schedules the blocking work instead of preserving a dead path.
  const sessions = readFileSync(join(domainRoot, 'pty/operations/sessions.rs'), 'utf8');
  if (!sessions.includes('tokio::task::spawn_blocking')) {
    throw new Error('portable PTY session work does not use the bounded Tokio blocking executor');
  }

  console.log(`execd M4 seam check passed: ${portableFiles.length} desktop adapter source file(s)`);
}

try {
  main();
} catch (error) {
  console.error(`execd M4 seam check failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
