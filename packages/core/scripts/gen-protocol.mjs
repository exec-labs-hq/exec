/**
 * Generate every schema-first wire contract from its TypeScript source.
 *
 * One TS file per contract is the single source of truth. This script derives the
 * JSON Schema, the generated TS types, and the version constant Rust includes;
 * `apps/desktop/src-tauri/build.rs` then derives the Rust structs from the same
 * schema through typify. Neither side hand-writes a message type, so the seam
 * cannot drift, and `--check` fails the build when a generated artifact is stale.
 *
 * Contracts:
 *   voice-input   microphone and transcription seam
 *   harness-host  Harness Host seam (planning/features/2026-07-30-harness-host.md)
 *   exec-protocol daemon transport envelope and operation vocabulary
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGenerator } from 'ts-json-schema-generator';
import { compile } from 'json-schema-to-typescript';

const core = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * TypeScript has one `number` type, but the wire distinguishes counters and
 * timestamps from measured ratios. Marking integers keeps serde from re-encoding
 * `4` as `4.0` and keeps Rust fields integral.
 */
const contracts = [
  {
    name: 'voice-input',
    rootType: 'VoiceInputProtocolSchema',
    source: 'src/voice-input/protocol.ts',
    schemaPath: 'src/voice-input/protocol.schema.json',
    generatedTsPath: 'src/voice-input/protocol.generated.ts',
    rustVersionPath: '../../apps/desktop/src-tauri/src/voice_input/protocol_version.generated.rs',
    versionConstant: 'VOICE_INPUT_PROTOCOL_VERSION',
    isFractional: (definitionName, propertyName) =>
      propertyName === 'confidence' ||
      propertyName === 'divergence' ||
      (definitionName === 'LevelMessage' && propertyName === 'v'),
  },
  {
    name: 'harness-host',
    rootType: 'HarnessProtocolSchema',
    source: 'src/harness-host/protocol.ts',
    schemaPath: 'src/harness-host/protocol.schema.json',
    generatedTsPath: 'src/harness-host/protocol.generated.ts',
    rustVersionPath:
      '../../apps/desktop/src-tauri/crates/exec-domain/src/harness_host/protocol_version.generated.rs',
    versionConstant: 'HARNESS_PROTOCOL_VERSION',
    // Every number on this seam is a counter, a token count, or a timestamp.
    isFractional: () => false,
  },
  {
    name: 'diagnostics',
    rootType: 'DiagnosticEventSchema',
    source: 'src/diagnostics/contract.ts',
    schemaPath: 'src/diagnostics/contract.schema.json',
    generatedTsPath: 'src/diagnostics/contract.generated.ts',
    rustVersionPath: '../../apps/desktop/src-tauri/src/diagnostics/contract_version.generated.rs',
    versionConstant: 'DIAGNOSTIC_CONTRACT_VERSION',
    isFractional: () => false,
  },
  {
    name: 'exec-protocol',
    rootType: 'ExecProtocolSchema',
    source: 'src/exec-protocol/protocol.ts',
    schemaPath: 'src/exec-protocol/protocol.schema.json',
    generatedTsPath: 'src/exec-protocol/protocol.generated.ts',
    rustVersionPath:
      '../../apps/desktop/src-tauri/crates/exec-protocol/src/protocol_version.generated.rs',
    versionConstant: 'EXEC_PROTOCOL_VERSION',
    isFractional: (definitionName) => definitionName === 'ProtocolValue',
  },
];

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === 'string') {
    return value.replace(
      '#/definitions/Record%3Cstring%2Cunknown%3E',
      '#/definitions/StringUnknownRecord',
    );
  }
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}

function refineNumbers(definitions, isFractional, value, definitionName = '', propertyName = '') {
  if (!value || typeof value !== 'object') return;
  if (value.type === 'number' && !isFractional(definitionName, propertyName)) {
    value.type = 'integer';
  }
  for (const [key, child] of Object.entries(value)) {
    const nextDefinition = value === definitions ? key : definitionName;
    const nextProperty =
      key === 'properties'
        ? propertyName
        : value === definitions[definitionName]?.properties
          ? key
          : propertyName;
    refineNumbers(definitions, isFractional, child, nextDefinition, nextProperty);
  }
}

/**
 * A contract source re-exports its version constant from the generated file, so
 * on a clean checkout the generator would fail type-checking a module that does
 * not exist yet. Writing a placeholder first makes the pipeline reproducible from
 * an empty tree; the real value overwrites it moments later.
 */
async function ensureGeneratedPlaceholder(contract) {
  const path = join(core, contract.generatedTsPath);
  const existing = await readFile(path, 'utf8').catch(() => null);
  if (existing !== null) return;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    `/** PLACEHOLDER written by scripts/gen-protocol.mjs. Regenerating overwrites it. */\n` +
      `export const ${contract.versionConstant} = 0 as const;\n`,
  );
}

async function buildContract(contract) {
  await ensureGeneratedPlaceholder(contract);
  const generator = createGenerator({
    path: join(core, contract.source),
    tsconfig: join(core, 'tsconfig.json'),
    type: contract.rootType,
    expose: 'all',
    jsDoc: 'extended',
    additionalProperties: false,
    discriminatorType: 'open-api',
    skipTypeCheck: false,
  });
  const emitted = generator.createSchema(contract.rootType);
  // json-schema-to-typescript cannot resolve a root `$ref` whose union members
  // point through nested property paths. Flatten only the root wrapper; named
  // definitions remain untouched and continue to drive both generators.
  const definitions = { ...emitted.definitions };
  refineNumbers(definitions, contract.isFractional, definitions);
  // Typify follows ordinary definition names but not the URL-encoded generic name
  // emitted for Record<string, unknown>.
  if (definitions['Record<string,unknown>']) {
    definitions.StringUnknownRecord = definitions['Record<string,unknown>'];
    delete definitions['Record<string,unknown>'];
  }
  const schemaWithoutVersion = canonical({
    ...definitions[contract.rootType],
    $schema: emitted.$schema,
    definitions,
  });
  const hash = createHash('sha256').update(JSON.stringify(schemaWithoutVersion)).digest('hex');
  const version = Number.parseInt(hash.slice(0, 8), 16);
  const schema = canonical({
    ...schemaWithoutVersion,
    'x-protocol-hash': hash,
    'x-protocol-version': version,
  });

  const generatedTypes = await compile(schema, contract.rootType, {
    bannerComment: `/** GENERATED by scripts/gen-protocol.mjs. Do not edit. Schema SHA-256: ${hash} */`,
    format: false,
    style: { singleQuote: true },
  });
  const normalizedGeneratedTypes = generatedTypes.replace(/[ \t]+$/gmu, '');

  return {
    hash,
    version,
    artifacts: [
      [join(core, contract.schemaPath), `${JSON.stringify(schema, null, 2)}\n`],
      [
        join(core, contract.generatedTsPath),
        `${normalizedGeneratedTypes.trim()}\n\nexport const ${contract.versionConstant} = ${version} as const;\n`,
      ],
      [
        resolve(core, contract.rustVersionPath),
        `// GENERATED by packages/core/scripts/gen-protocol.mjs. Do not edit.\n` +
          `// Schema SHA-256: ${hash}\n` +
          `pub const ${contract.versionConstant}: u32 = ${version};\n`,
      ],
    ],
  };
}

/**
 * Deadline policy is a plain constant contract rather than a wire schema, so it
 * needs no JSON Schema step. It still belongs here: the renderer imports the
 * TypeScript source directly, the desktop needs the same numbers in Rust, and
 * `--check` is what keeps a hand-edited Rust constant from silently disagreeing
 * with the policy the client enforces.
 */
async function buildDeadlinePolicy() {
  const source = 'src/harness-host/deadlines.ts';
  const module = await import(new URL(`../${source}`, import.meta.url).href);
  const phases = Object.entries(module.HARNESS_PHASE_BOUNDS_MS);
  const lines = [
    '// GENERATED by packages/core/scripts/gen-protocol.mjs. Do not edit.',
    `// Canonical source: packages/core/${source}`,
    '//',
    '// The native deadline is the sum of enforced phase bounds plus scheduling',
    '// margin. Each phase is enforced where it runs, because a wrapper timeout',
    '// cannot cancel blocking work.',
    'use std::time::Duration;',
    '',
    ...phases.flatMap(([name, value]) => [
      `pub const ${rustConstantName(name)}: Duration = Duration::from_millis(${value});`,
    ]),
    `pub const HARNESS_TURN_IDLE_TIMEOUT: Duration = Duration::from_millis(${module.HARNESS_TURN_IDLE_TIMEOUT_MS});`,
    `pub const HARNESS_TURN_CEILING: Duration = Duration::from_millis(${module.HARNESS_TURN_CEILING_MS});`,
    `pub const HARNESS_TURN_WATCHDOG_TICK: Duration = Duration::from_millis(${module.HARNESS_TURN_WATCHDOG_TICK_MS});`,
    `pub const HARNESS_SESSION_IDLE_REAPER_WINDOW: Duration = Duration::from_millis(${module.HARNESS_SESSION_IDLE_REAPER_WINDOW_MS});`,
    `pub const HARNESS_SESSION_IDLE_REAPER_TICK: Duration = Duration::from_millis(${module.HARNESS_SESSION_IDLE_REAPER_TICK_MS});`,
    `pub const HARNESS_SCHEDULING_MARGIN: Duration = Duration::from_millis(${module.HARNESS_SCHEDULING_MARGIN_MS});`,
    `pub const HARNESS_NATIVE_DEADLINE: Duration = Duration::from_millis(${module.HARNESS_NATIVE_DEADLINE_MS});`,
    '',
  ];
  return [
    [
      resolve(
        core,
        '../../apps/desktop/src-tauri/crates/exec-domain/src/harness_host/deadlines.generated.rs',
      ),
      `${lines.join('\n')}`,
    ],
  ];
}

function rustConstantName(name) {
  return `HARNESS_${name.replace(/([a-z])([A-Z])/gu, '$1_$2').toUpperCase()}_BOUND`;
}

const checking = process.argv.includes('--check');
const stale = [];
const summaries = [];

for (const [path, expected] of await buildDeadlinePolicy()) {
  if (checking) {
    const actual = await readFile(path, 'utf8').catch(() => '');
    if (actual !== expected) stale.push(path);
  } else {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, expected);
  }
}
summaries.push('deadlines');

for (const contract of contracts) {
  const { hash, version, artifacts } = await buildContract(contract);
  summaries.push(`${contract.name} v${version} (${hash.slice(0, 12)})`);
  for (const [path, expected] of artifacts) {
    if (checking) {
      const actual = await readFile(path, 'utf8').catch(() => '');
      if (actual !== expected) stale.push(path);
    } else {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, expected);
    }
  }
}

if (stale.length > 0) {
  throw new Error(`stale protocol artifacts:\n${stale.join('\n')}`);
}
console.log(`protocol ${summaries.join(', ')}${checking ? ' current' : ''}`);
