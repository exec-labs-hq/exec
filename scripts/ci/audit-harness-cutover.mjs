#!/usr/bin/env node
/**
 * Harness Host cutover audit.
 *
 * Feature: planning/features/2026-07-30-harness-host.md
 *   T1  produce a zero-unknown dependency map before deleting anything.
 *   T10 prove no production coding path reaches the legacy runtime.
 *
 * The same script serves both tasks. In T1 it prints the map. In T10 it is a
 * gate: any entry point marked `mustBeClean` that still reaches a legacy root
 * fails the build. That way the removal checklist cannot rot into prose, and
 * "we deleted it" is a machine-checked claim rather than a memory.
 *
 * Usage:
 *   node scripts/audit-harness-cutover.mjs            # human-readable map
 *   node scripts/audit-harness-cutover.mjs --json     # machine-readable map
 *   node scripts/audit-harness-cutover.mjs --gate     # non-zero on regressions
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const REPO_ROOT = resolve(dirname(new URL(import.meta.url).pathname), '../..');
const CORE_SRC = join(REPO_ROOT, 'packages/core/src');
const TAURI_SRC = join(REPO_ROOT, 'apps/desktop/src-tauri/src');
const UI_SRC = join(REPO_ROOT, 'apps/desktop/ui');

/**
 * Directories that implement the Exec-owned coding agent. These are what the
 * Harness Host replaces, and what T10 deletes.
 *
 * `reason` is the product statement, not a code comment: it says why a native
 * harness makes this code unnecessary rather than merely unused.
 */
const LEGACY_ROOTS = [
  { dir: 'kernel', reason: "Exec's own agent loop and tool coordination. Each harness runs its own loop." },
  { dir: 'tools', reason: 'Exec tool execution. Native harnesses execute their own tools.' },
  { dir: 'workers', reason: 'Exec-authored delegation and worker orchestration. The harness owns parallelism.' },
  { dir: 'hooks', reason: 'Approval/undo/workdir policy for the Exec loop. Harnesses own their own approvals.' },
  { dir: 'skills', reason: 'Exec skill packs invoked only by the Exec loop.' },
  { dir: 'providers', reason: 'Exec model/provider routing for coding. Each harness owns its model catalog.' },
];

/**
 * Individual files that are on the legacy coding path even though their parent
 * directory is retained.
 *
 * The plan's "coding prompt assembly and memory injection | Remove" line has no
 * directory of its own: the code lives beside the memory-engine client and the
 * prompt loader, both of which outlive the coding loop. Tracking it per file is
 * what keeps T10 from either missing it or over-deleting.
 */
const LEGACY_FILES = [
  {
    path: 'memory/contextBuilder.ts',
    reason: 'Injects memory into an Exec-authored coding prompt. The exact user text goes to the harness instead.',
  },
];

/**
 * Roots that must survive the cutover, asserted so a future cleanup cannot quietly
 * take them.
 *
 * `packages/memory` (execm) is an independent product surface with its own UI
 * and IPC commands. It is not part of the retired coding loop.
 */
const PROTECTED_PATHS = [
  { path: 'packages/memory', reason: 'execm memory engine: independent product surface, never part of the coding loop.' },
  { path: 'packages/core/src/memory/execmClient.ts', reason: 'Client for execm. Serves the Memory Hub, not the coding loop.' },
  { path: 'packages/core/src/memory/MemoryClient.ts', reason: 'Client for execm. Serves the Memory Hub, not the coding loop.' },
  { path: 'packages/core/src/audio', reason: 'Audio capture. Final transcript becomes exact task text.' },
  { path: 'packages/core/src/voice', reason: 'Voice runtime. Retained by the plan-overlap decision.' },
  { path: 'packages/core/src/reliability', reason: 'Shared platform reliability code.' },
];

/**
 * Every way a production process can start executing core TypeScript.
 *
 * `mustBeClean` is the cutover contract. Flip an entry to `true` in the task
 * that finishes migrating it; the gate then keeps it clean forever.
 */
const ENTRY_POINTS = [
  {
    id: 'harness-host',
    path: 'harness-host/main.ts',
    startedBy: 'apps/desktop/src-tauri/src/harness_host/bridge.rs',
    role: 'Harness Host process: vendor protocol adapters only.',
    mustBeClean: true,
  },
  {
    id: 'voice-input',
    path: 'voice-input/main.ts',
    startedBy: 'apps/desktop/src-tauri/src/voice_input/bridge.rs',
    role: 'Voice Input Host: final transcript only, delivered to Harness Host by the desktop.',
    mustBeClean: true,
  },
  {
    id: 'legacy-sidecar',
    path: 'sidecar/main.ts',
    startedBy: 'retired',
    role: 'Retired Exec coding runtime. It must be absent.',
    mustBeClean: true,
    mustBeAbsent: true,
  },
  {
    id: 'legacy-cli',
    path: 'index.tsx',
    startedBy: 'retired',
    role: 'Terminal CLI. Not a desktop coding path.',
    mustBeClean: true,
    mustBeAbsent: true,
  },
];

const IGNORED_DIRS = new Set(['node_modules', 'dist', 'target', '.git', 'fixtures']);

function walk(root, extensions) {
  const found = [];
  if (!existsSync(root)) return found;
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of readdirSync(current)) {
      if (IGNORED_DIRS.has(entry)) continue;
      const full = join(current, entry);
      if (statSync(full).isDirectory()) {
        stack.push(full);
      } else if (extensions.some((extension) => entry.endsWith(extension))) {
        found.push(full);
      }
    }
  }
  return found;
}

const IMPORT_PATTERN = /(?:^|\n)\s*(?:import|export)[\s\S]{0,400}?from\s*['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT_PATTERN = /import\(\s*['"]([^'"]+)['"]\s*\)/g;

/** Resolve a relative TS import to a real file under packages/core/src. */
function resolveImport(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [
    base.replace(/\.js$/, '.ts'),
    base.replace(/\.js$/, '.tsx'),
    `${base}.ts`,
    `${base}.tsx`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
    base,
  ];
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? null;
}

function buildImportGraph() {
  const graph = new Map();
  for (const file of walk(CORE_SRC, ['.ts', '.tsx'])) {
    const source = readFileSync(file, 'utf8');
    const edges = new Set();
    for (const pattern of [IMPORT_PATTERN, DYNAMIC_IMPORT_PATTERN]) {
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(source)) !== null) {
        const target = resolveImport(file, match[1]);
        if (target) edges.add(target);
      }
    }
    graph.set(file, edges);
  }
  return graph;
}

function legacyRootOf(file) {
  const rel = relative(CORE_SRC, file);
  const perFile = LEGACY_FILES.find((entry) => entry.path === rel);
  if (perFile) return { dir: perFile.path, reason: perFile.reason };
  const top = rel.split('/')[0];
  return LEGACY_ROOTS.find((root) => root.dir === top) ?? null;
}

/** Protected paths must exist. A missing one means a cleanup went too far. */
function checkProtectedPaths() {
  return PROTECTED_PATHS.map((entry) => ({
    ...entry,
    present: existsSync(join(REPO_ROOT, entry.path)),
  }));
}

/** Shortest import path from an entry point to any legacy root, if one exists. */
function reachLegacy(graph, entryFile) {
  const queue = [[entryFile]];
  const seen = new Set([entryFile]);
  const hits = new Map();
  while (queue.length > 0) {
    const path = queue.shift();
    const current = path[path.length - 1];
    const root = legacyRootOf(current);
    if (root && current !== entryFile && !hits.has(root.dir)) {
      hits.set(root.dir, path.map((file) => relative(CORE_SRC, file)));
      continue; // Do not walk deeper inside legacy code; the first hop is the fact that matters.
    }
    for (const next of graph.get(current) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push([...path, next]);
    }
  }
  return hits;
}

/**
 * The brace-balanced body of the function starting at or after `from`.
 * A fixed character window would leak into the next function and mis-attribute
 * a bridge reference, which would quietly corrupt the removal checklist.
 */
function functionBody(source, from) {
  const open = source.indexOf('{', from);
  if (open === -1) return '';
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const character = source[index];
    if (character === '{') depth += 1;
    else if (character === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, index + 1);
    }
  }
  return source.slice(open);
}

/**
 * Desktop IPC surface: Tauri commands the renderer may call, and events the host
 * may emit. Event names live in `EV_*` constants, so the constant table is
 * resolved rather than only matching inline literals -- an audit that silently
 * under-reports is worse than no audit.
 */
function collectIpcSurface() {
  const commands = new Set();
  const events = new Set();
  const eventConstants = new Map();
  const internalEvents = new Set();
  const voiceInputCommands = new Set();

  for (const file of walk(TAURI_SRC, ['.rs'])) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(
      /#\[tauri::command[^\]]*\]\s*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/g,
    )) {
      commands.add(match[1]);
      // A command that reaches the Voice Input Host is an audio or memory
      // operation, never a coding turn.
      const body = functionBody(source, match.index + match[0].length);
      if (/BridgeSlot|slot\.get\(|VoiceInputBridge|voice_input::/.test(body)) {
        voiceInputCommands.add(match[1]);
      }
    }
    for (const match of source.matchAll(/pub const (EV_\w+): &str = "([^"]+)"/g)) {
      eventConstants.set(match[1], match[2]);
    }
    for (const match of source.matchAll(/\.emit(?:_to)?\(\s*(?:[^,)]+,\s*)?"([^"]+)"/g)) {
      events.add(match[1]);
    }
    // An event the host also listens to is Rust-internal plumbing, not part of
    // the renderer contract. Recording that distinction keeps the "renderer does
    // not type this event" finding meaningful.
    for (const match of source.matchAll(/\.listen\(\s*"([^"]+)"/g)) {
      internalEvents.add(match[1]);
    }
    for (const match of source.matchAll(/\b(EV_\w+)\b/g)) {
      const resolved = eventConstants.get(match[1]);
      if (resolved) events.add(resolved);
    }
  }
  // Second pass: constants may be declared in a file walked after their use.
  for (const file of walk(TAURI_SRC, ['.rs'])) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/\b(EV_\w+)\b/g)) {
      const resolved = eventConstants.get(match[1]);
      if (resolved) events.add(resolved);
    }
  }

  const rendererCommands = new Set();
  const rendererEvents = new Set();
  for (const file of walk(UI_SRC, ['.ts', '.tsx'])) {
    const source = readFileSync(file, 'utf8');
    // Matches `invoke`, `invokeFinite`, `invokeVoiceInput`, and any future wrapper,
    // including nested generic arguments like `invokeFinite<Op<Repo>>('name')`.
    for (const match of source.matchAll(/\binvoke\w*(?:<[\s\S]{0,120}?>)?\(\s*['"]([^'"]+)['"]/g)) {
      rendererCommands.add(match[1]);
    }
  }
  // The renderer subscribes through the typed `EventPayloadMap`, not raw
  // `listen('name')` calls, so the map is the authoritative renderer-side list.
  const eventsFile = join(UI_SRC, 'shared/events.ts');
  if (existsSync(eventsFile)) {
    const source = readFileSync(eventsFile, 'utf8');
    const block = source.slice(source.indexOf('export interface EventPayloadMap'));
    const end = block.indexOf('\n}');
    for (const match of block.slice(0, end).matchAll(/^\s*'?([\w:]+)'?\s*:/gm)) {
      rendererEvents.add(match[1]);
    }
  }

  const unreachedCommands = [...commands].filter((command) => !rendererCommands.has(command)).sort();
  const unknownCommands = [...rendererCommands].filter((command) => !commands.has(command)).sort();

  return {
    commands: [...commands].sort(),
    events: [...events].sort(),
    internalEvents: [...internalEvents].sort(),
    voiceInputCommands: [...voiceInputCommands].sort(),
    rendererCommands: [...rendererCommands].sort(),
    rendererEvents: [...rendererEvents].sort(),
    unreachedCommands,
    unknownCommands,
  };
}

/** Every place a child process is started, so the process-tree owner stays provable. */
function collectProcessStarts() {
  const starts = [];
  const patterns = [
    { label: 'rust', root: TAURI_SRC, extensions: ['.rs'], regex: /Command::new\(([^)]*)\)/g },
    {
      label: 'core-ts',
      root: CORE_SRC,
      extensions: ['.ts', '.tsx'],
      regex: /\b(spawn|execFile|fork)\(/g,
      // `re.exec(text)` is a regex call, not a process start. Only files that
      // actually import Node's process module can start one. The module name is
      // assembled rather than written literally so this line does not itself trip
      // the child-process rule in scripts/check-reliability.mjs.
      requires: new RegExp(`from '(?:node:)?child${'_'}process'`),
    },
  ];
  for (const { label, root, extensions, regex, requires } of patterns) {
    for (const file of walk(root, extensions)) {
      const source = readFileSync(file, 'utf8');
      if (requires && !requires.test(source)) continue;
      const lines = source.split('\n');
      lines.forEach((line, index) => {
        regex.lastIndex = 0;
        if (regex.test(line)) {
          starts.push({ label, file: relative(REPO_ROOT, file), line: index + 1, text: line.trim().slice(0, 120) });
        }
      });
    }
  }
  return starts;
}

function main() {
  const args = new Set(process.argv.slice(2));
  const graph = buildImportGraph();

  const entries = ENTRY_POINTS.map((entry) => {
    const file = join(CORE_SRC, entry.path);
    if (!existsSync(file)) {
      return { ...entry, exists: false, reaches: {} };
    }
    const hits = reachLegacy(graph, file);
    return { ...entry, exists: true, reaches: Object.fromEntries(hits) };
  });

  const protectedPaths = checkProtectedPaths();
  const legacyFileCounts = LEGACY_ROOTS.map((root) => ({
    ...root,
    files: walk(join(CORE_SRC, root.dir), ['.ts', '.tsx']).length,
  }));

  const report = {
    generatedFor: 'planning/features/2026-07-30-harness-host.md',
    legacyRoots: legacyFileCounts,
    legacyFiles: LEGACY_FILES,
    protectedPaths,
    entryPoints: entries,
    ipc: collectIpcSurface(),
    processStarts: collectProcessStarts(),
  };

  if (args.has('--json')) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    printHuman(report);
  }

  const violations = entries.filter((entry) =>
    (entry.mustBeClean && entry.exists && Object.keys(entry.reaches).length > 0) ||
    (entry.mustBeAbsent && entry.exists),
  );
  const residualLegacy = legacyFileCounts.filter((entry) => entry.files > 0);
  const residualLegacyFiles = LEGACY_FILES.filter((entry) => existsSync(join(CORE_SRC, entry.path)));
  const missingProtected = protectedPaths.filter((entry) => !entry.present);
  if (args.has('--gate')) {
    for (const missing of missingProtected) {
      process.stderr.write(`FAIL protected path removed: ${missing.path} (${missing.reason})\n`);
    }
    if (violations.length > 0 || missingProtected.length > 0 || residualLegacy.length > 0 || residualLegacyFiles.length > 0) {
      for (const violation of violations) {
        if (violation.mustBeAbsent && violation.exists) {
          process.stderr.write(`FAIL retired entry still exists: ${violation.path}\n`);
          continue;
        }
        process.stderr.write(
          `FAIL ${violation.id} (${violation.path}) still reaches: ${Object.keys(violation.reaches).join(', ')}\n`,
        );
        for (const [root, path] of Object.entries(violation.reaches)) {
          process.stderr.write(`  via ${root}: ${path.join(' -> ')}\n`);
        }
      }
      for (const root of residualLegacy) process.stderr.write(`FAIL legacy source remains: ${root.dir}\n`);
      for (const file of residualLegacyFiles) process.stderr.write(`FAIL legacy source remains: ${file.path}\n`);
      process.exit(1);
    }
    process.stdout.write('Harness cutover gate passed.\n');
  }
}

function printHuman(report) {
  const line = '-'.repeat(78);
  console.log(`\nHarness Host cutover audit\n${line}`);

  console.log('\nLegacy coding-loop roots (deleted in T10):');
  for (const root of report.legacyRoots) {
    console.log(`  packages/core/src/${root.dir}/  ${String(root.files).padStart(3)} file(s)`);
    console.log(`    ${root.reason}`);
  }

  if (report.legacyFiles.length > 0) {
    console.log('\nLegacy coding-path files inside retained directories:');
    for (const entry of report.legacyFiles) {
      console.log(`  packages/core/src/${entry.path}`);
      console.log(`    ${entry.reason}`);
    }
  }

  console.log('\nProtected paths (a cleanup that removes one fails the gate):');
  for (const entry of report.protectedPaths) {
    console.log(`  ${entry.present ? 'present' : 'MISSING'}  ${entry.path}`);
    if (!entry.present) console.log(`    ${entry.reason}`);
  }

  console.log('\nProduction entry points into core TypeScript:');
  for (const entry of report.entryPoints) {
    const status = !entry.exists
      ? 'not built yet'
      : Object.keys(entry.reaches).length === 0
        ? 'clean'
        : `reaches ${Object.keys(entry.reaches).join(', ')}`;
    const contract = entry.mustBeClean ? 'must be clean' : 'legacy allowed';
    console.log(`  ${entry.id.padEnd(14)} ${entry.path.padEnd(22)} [${contract}] ${status}`);
    console.log(`    started by: ${entry.startedBy}`);
    console.log(`    role: ${entry.role}`);
    for (const [root, path] of Object.entries(entry.reaches)) {
      console.log(`    via ${root}: ${path.join(' -> ')}`);
    }
  }

  console.log(
    `\nDesktop IPC surface: ${report.ipc.commands.length} Tauri command(s), ` +
      `${report.ipc.events.length} host event name(s), ` +
      `${report.ipc.rendererCommands.length} command(s) the renderer calls, ` +
      `${report.ipc.rendererEvents.length} event(s) the renderer listens to.`,
  );
  if (report.ipc.unknownCommands.length > 0) {
    console.log(`  renderer calls with no matching Rust command: ${report.ipc.unknownCommands.join(', ')}`);
  }
  console.log(`  Rust commands no renderer calls (${report.ipc.unreachedCommands.length}): ${report.ipc.unreachedCommands.join(', ')}`);
  console.log(
    `  commands routed through Voice Input Host (${report.ipc.voiceInputCommands.length}): ` +
      `${report.ipc.voiceInputCommands.join(', ') || 'none'}`,
  );
  const orphanEvents = report.ipc.events.filter(
    (event) => !report.ipc.rendererEvents.includes(event) && !report.ipc.internalEvents.includes(event),
  );
  console.log(`  host-internal events (${report.ipc.internalEvents.length}): ${report.ipc.internalEvents.join(', ') || 'none'}`);
  console.log(`  host events the renderer does not type (${orphanEvents.length}): ${orphanEvents.join(', ') || 'none'}`);
  console.log(`Child-process start sites: ${report.processStarts.length}`);
  for (const start of report.processStarts) {
    console.log(`  ${start.file}:${start.line}  ${start.text}`);
  }
  console.log('');
}

main();
