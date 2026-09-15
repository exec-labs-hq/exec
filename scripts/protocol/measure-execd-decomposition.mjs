/**
 * Generate the pre-M3 decomposition measurement from the current Rust source.
 *
 * This deliberately uses balanced Rust blocks rather than text matching. It
 * separates inline cfg(test) modules and Tauri command-adapter spans so M3
 * decisions are based on the source tree that will actually be decomposed.
 */

import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const nativeRoot = join(repoRoot, 'apps/desktop/src-tauri/src');
const outputPath = join(repoRoot, 'planning/technical-prds/execd/M3-measurements.json');
const lineLimit = 250;
// M2 inventories 246 real command attributes in the native source.
// M3 owns 196: 190 core commands in the domain areas plus the six shell dialog
// adapters that share its harness and filesystem modules. The remaining 50
// commands are in shell-only main, auth, startup, documentation, or notification
// modules and are outside this milestone's defined source scope.
const expectedScopedCommandCount = 196;

const areaRules = [
  ['store.rs', 'A-store'],
  ['store/', 'A-store'],
  ['harness_host/', 'B-harness_host'],
  ['review/', 'C-review'],
  ['exec/', 'D-exec_loops'],
  ['loops/', 'D-exec_loops'],
  ['orchestration/', 'E-orchestration_terminal_pty'],
  ['terminal_agents.rs', 'E-orchestration_terminal_pty'],
  ['terminal_agents/', 'E-orchestration_terminal_pty'],
  ['pty.rs', 'E-orchestration_terminal_pty'],
  ['pty/', 'E-orchestration_terminal_pty'],
  ['git.rs', 'E-orchestration_terminal_pty'],
  ['git/', 'E-orchestration_terminal_pty'],
  ['repository_operations.rs', 'E-orchestration_terminal_pty'],
  ['repository_operations/', 'E-orchestration_terminal_pty'],
  ['operation/', 'E-orchestration_terminal_pty'],
  ['agent_sessions/', 'F-agent_sessions'],
  ['cloud_api/', 'G-cloud_fs_tasks_storage'],
  ['fs.rs', 'G-cloud_fs_tasks_storage'],
  ['fs/', 'G-cloud_fs_tasks_storage'],
  ['tasks.rs', 'G-cloud_fs_tasks_storage'],
  ['tasks/', 'G-cloud_fs_tasks_storage'],
  ['storage/', 'G-cloud_fs_tasks_storage'],
  ['workspace_paths.rs', 'G-cloud_fs_tasks_storage'],
];

const documentedExceptions = new Map([
  ['store/migrations.rs', 'append-only migration history'],
]);

async function rustFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return rustFiles(path);
    return entry.isFile() && entry.name.endsWith('.rs') ? [path] : [];
  }));
  return nested.flat().sort();
}

function lineAt(source, offset) {
  return source.slice(0, offset).split('\n').length;
}

function advanceQuoted(source, offset, quote) {
  for (let index = offset + 1; index < source.length; index += 1) {
    if (source[index] === '\\') {
      index += 1;
      continue;
    }
    if (source[index] === quote) return index + 1;
  }
  return source.length;
}

function advanceRawString(source, offset) {
  if (source[offset] !== 'r') return null;
  let index = offset + 1;
  while (source[index] === '#') index += 1;
  if (source[index] !== '"') return null;
  const hashes = source.slice(offset + 1, index);
  const end = `"${hashes}`;
  const close = source.indexOf(end, index + 1);
  return close === -1 ? source.length : close + end.length;
}

function skipNonCode(source, offset) {
  if (source.startsWith('//', offset)) {
    const newline = source.indexOf('\n', offset + 2);
    return newline === -1 ? source.length : newline + 1;
  }
  if (source.startsWith('/*', offset)) {
    let depth = 1;
    for (let index = offset + 2; index < source.length; index += 1) {
      if (source.startsWith('/*', index)) {
        depth += 1;
        index += 1;
      } else if (source.startsWith('*/', index)) {
        depth -= 1;
        index += 1;
        if (depth === 0) return index + 1;
      }
    }
    return source.length;
  }
  if (source[offset] === '"') {
    return advanceQuoted(source, offset, '"');
  }
  if (source[offset] === '\'') {
    const character = /^'(?:[^'\\\n]|\\(?:[nrt0\\'"]|x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]+\}))'/u.exec(
      source.slice(offset),
    );
    return character ? offset + character[0].length : null;
  }
  return advanceRawString(source, offset);
}

function matchingBrace(source, openBrace, file) {
  let depth = 0;
  for (let index = openBrace; index < source.length; index += 1) {
    const nonCodeEnd = skipNonCode(source, index);
    if (nonCodeEnd !== null) {
      index = nonCodeEnd - 1;
      continue;
    }
    if (source[index] === '{') depth += 1;
    if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  throw new Error(`unclosed Rust block in ${file}:${lineAt(source, openBrace)}`);
}

function nextItemBoundary(source, from) {
  for (let index = from; index < source.length; index += 1) {
    const nonCodeEnd = skipNonCode(source, index);
    if (nonCodeEnd !== null) {
      index = nonCodeEnd - 1;
      continue;
    }
    if (source[index] === '{' || source[index] === ';') return index;
  }
  return -1;
}

function mergeSpans(spans) {
  const merged = [];
  for (const span of [...spans].sort((left, right) => left.start - right.start)) {
    const previous = merged.at(-1);
    if (previous && span.start <= previous.end + 1) {
      previous.end = Math.max(previous.end, span.end);
    } else {
      merged.push({ ...span });
    }
  }
  return merged;
}

function lineCountForSpans(source, spans) {
  return mergeSpans(spans).reduce(
    (count, span) => count + lineAt(source, span.end) - lineAt(source, span.start) + 1,
    0,
  );
}

function inlineTestSpans(source, file) {
  const spans = [];
  const pattern = /#\[\s*cfg\s*\(\s*test\s*\)\s*\]/gu;
  for (let match = pattern.exec(source); match !== null; match = pattern.exec(source)) {
    const boundary = nextItemBoundary(source, pattern.lastIndex);
    if (boundary === -1) {
      throw new Error(`could not find cfg(test) item in ${file}:${lineAt(source, match.index)}`);
    }
    if (source[boundary] === '{') {
      spans.push({ start: match.index, end: matchingBrace(source, boundary, file) });
    }
  }
  return spans;
}

function commandAdapterSpans(source, file) {
  const spans = [];
  const attribute = /#\[tauri::command(?:\([^]*?\))?\]/gu;
  for (let match = attribute.exec(source); match !== null; match = attribute.exec(source)) {
    const searchStart = attribute.lastIndex;
    const functionMatch = /(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+[A-Za-z_][A-Za-z0-9_]*\s*\(/u.exec(
      source.slice(searchStart),
    );
    if (!functionMatch || functionMatch.index === undefined || functionMatch.index > 600) {
      throw new Error(`could not find command function in ${file}:${lineAt(source, match.index)}`);
    }
    const functionStart = searchStart + functionMatch.index;
    const openBrace = nextItemBoundary(source, functionStart);
    if (openBrace === -1 || source[openBrace] !== '{') {
      throw new Error(`could not find command body in ${file}:${lineAt(source, match.index)}`);
    }
    spans.push({ start: match.index, end: matchingBrace(source, openBrace, file) });
  }
  return spans;
}

function areaFor(path) {
  const match = areaRules.find(([prefix]) => path === prefix || path.startsWith(prefix));
  return match?.[1] ?? null;
}

function isSeparateTestFile(path, sources) {
  if (path.includes('/tests/') || path.includes('/integration_tests/') || path.endsWith('_tests.rs')) {
    return true;
  }
  if (!path.endsWith('/tests.rs')) return false;

  const parentStem = path.slice(0, -'/tests.rs'.length);
  const parent = sources.get(`${parentStem}.rs`) ?? sources.get(`${parentStem}/mod.rs`);
  return parent !== undefined
    && /#\[\s*cfg\s*\(\s*test\s*\)\s*\]\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+tests\s*;/gu.test(parent);
}

function measureFile(source, path, area, sources) {
  const totalLines = source.split('\n').length - Number(source.endsWith('\n'));
  const separateTestFile = isSeparateTestFile(path, sources);
  const tests = separateTestFile ? [{ start: 0, end: source.length - 1 }] : inlineTestSpans(source, path);
  const adapters = separateTestFile ? [] : commandAdapterSpans(source, path);
  const testLines = lineCountForSpans(source, tests);
  const adapterLines = lineCountForSpans(source, adapters);
  const productionLines = separateTestFile ? 0 : totalLines - testLines;
  const exception = documentedExceptions.get(path) ?? (path.endsWith('.generated.rs') ? 'generated source' : null);
  return {
    path,
    area,
    kind: separateTestFile ? 'test' : 'production',
    total_lines: totalLines,
    inline_test_lines: testLines,
    adapter_lines: adapterLines,
    command_count: adapters.length,
    non_adapter_production_lines: Math.max(0, productionLines - adapterLines),
    production_lines: productionLines,
    line_limit: lineLimit,
    exception,
    requires_decomposition: productionLines > lineLimit && exception === null,
  };
}

const files = await rustFiles(nativeRoot);
const sources = new Map(await Promise.all(files.map(async (path) => [
  relative(nativeRoot, path),
  await readFile(path, 'utf8'),
])));
const measurements = [];
for (const path of files) {
  const relativePath = relative(nativeRoot, path);
  const area = areaFor(relativePath);
  if (area === null || relativePath.endsWith('.generated.rs')) continue;
  measurements.push(measureFile(sources.get(relativePath), relativePath, area, sources));
}
measurements.sort((left, right) => right.production_lines - left.production_lines || left.path.localeCompare(right.path));

const byArea = Object.fromEntries(
  [...new Set(measurements.map((measurement) => measurement.area))].sort().map((area) => {
    const areaMeasurements = measurements.filter((measurement) => measurement.area === area);
    return [area, {
      file_count: areaMeasurements.length,
      production_lines: areaMeasurements.reduce((sum, measurement) => sum + measurement.production_lines, 0),
      adapter_lines: areaMeasurements.reduce((sum, measurement) => sum + measurement.adapter_lines, 0),
      command_count: areaMeasurements.reduce((sum, measurement) => sum + measurement.command_count, 0),
      files_over_limit: areaMeasurements.filter((measurement) => measurement.requires_decomposition).map(
        (measurement) => measurement.path,
      ),
    }];
  }),
);

const scopedCommandCount = measurements.reduce((sum, measurement) => sum + measurement.command_count, 0);
if (scopedCommandCount !== expectedScopedCommandCount) {
  console.warn(
    `[historical] M3 command-adapter measurement drifted from baseline (expected ${expectedScopedCommandCount}, found ${scopedCommandCount} in apps/desktop/src-tauri/src; domain commands migrated to crates/exec-domain).`,
  );
}

const report = {
  schema_version: 1,
  generator: 'scripts/protocol/measure-execd-decomposition.mjs',
  source_root: 'apps/desktop/src-tauri/src',
  method: 'brace-aware cfg(test) and tauri::command span measurement',
  line_limit: lineLimit,
  summary: {
    scoped_file_count: measurements.length,
    scoped_production_lines: measurements.reduce((sum, measurement) => sum + measurement.production_lines, 0),
    scoped_adapter_lines: measurements.reduce((sum, measurement) => sum + measurement.adapter_lines, 0),
    scoped_command_count: scopedCommandCount,
    files_requiring_decomposition: measurements.filter((measurement) => measurement.requires_decomposition).length,
  },
  areas: byArea,
  files: measurements,
};

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(
  `M3 measurement: ${report.summary.scoped_file_count} files, ` +
  `${report.summary.scoped_production_lines} production lines, ` +
  `${report.summary.files_requiring_decomposition} files over ${lineLimit} lines`,
);
