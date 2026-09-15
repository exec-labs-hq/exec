#!/usr/bin/env node

/**
 * Protects the portable daemon boundary before domain code starts moving.
 * Cargo metadata catches direct, renamed, and transitive Tauri dependencies;
 * the source scan is intentionally only a fast, secondary diagnostic.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
const desktopManifest = join(repoRoot, 'apps/desktop/src-tauri/Cargo.toml');
const fixtureManifest = join(
  repoRoot,
  'apps/desktop/src-tauri/crates/exec-domain/fixtures/non-tauri-adapter/Cargo.toml',
);
// The daemon and its CLI must run headless (cloud sandbox), so they are held
// to the same dependency-graph law as the domain and protocol crates, not just
// a source scan. Tauri must never enter any of these graphs.
const protectedCrates = ['exec-domain', 'exec-protocol', 'exec-daemon', 'exec-cli'];
const sourceCheckedCrates = ['exec-domain', 'exec-protocol', 'exec-daemon', 'exec-cli'];
const CARGO_TIMEOUT_MS = 60_000;

function isForbiddenPackage(name) {
  return name === 'tauri' || name.startsWith('tauri-plugin-') || name.startsWith('tauri_plugin_');
}

function runCargo(args) {
  const result = spawnSync('cargo', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 10 * 1024 * 1024,
    timeout: CARGO_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`cargo ${args.join(' ')} failed:\n${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

function cargoMetadata() {
  return JSON.parse(
    runCargo(['metadata', '--manifest-path', desktopManifest, '--format-version', '1', '--locked']),
  );
}

function protectedDependencyViolations(metadata) {
  const packageById = new Map(metadata.packages.map((pkg) => [pkg.id, pkg]));
  const packageIdsByName = new Map();
  for (const pkg of metadata.packages) {
    const ids = packageIdsByName.get(pkg.name) ?? [];
    ids.push(pkg.id);
    packageIdsByName.set(pkg.name, ids);
  }
  const nodeById = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const violations = [];

  for (const crateName of protectedCrates) {
    const rootIds = packageIdsByName.get(crateName) ?? [];
    if (rootIds.length !== 1) {
      throw new Error(`expected exactly one ${crateName} package, found ${rootIds.length}`);
    }
    const queue = [{ id: rootIds[0], path: [crateName] }];
    const visited = new Set();
    while (queue.length > 0) {
      const current = queue.shift();
      if (!current || visited.has(current.id)) continue;
      visited.add(current.id);
      const node = nodeById.get(current.id);
      if (!node) throw new Error(`cargo metadata omitted resolved package ${current.id}`);
      for (const dependency of node.deps) {
        const pkg = packageById.get(dependency.pkg);
        if (!pkg) throw new Error(`cargo metadata omitted dependency ${dependency.pkg}`);
        const path = [...current.path, pkg.name];
        if (isForbiddenPackage(pkg.name)) {
          violations.push(path.join(' -> '));
        } else {
          queue.push({ id: dependency.pkg, path });
        }
      }
    }
  }
  return violations;
}

function sourceFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(path));
    if (entry.isFile() && (entry.name === 'Cargo.toml' || entry.name.endsWith('.rs'))) files.push(path);
  }
  return files;
}

function sourceViolations() {
  const violations = [];
  for (const crateName of sourceCheckedCrates) {
    const crateRoot = join(repoRoot, 'apps/desktop/src-tauri/crates', crateName);
    for (const path of sourceFiles(crateRoot)) {
      const source = readFileSync(path, 'utf8');
      const hasTauriToken = /\btauri\s*::/.test(source);
      const hasTauriDependency =
        path.endsWith('Cargo.toml') && /^\s*(?:tauri|tauri[-_]plugin[\w-]*)\s*=/m.test(source);
      if (hasTauriToken || hasTauriDependency) violations.push(relative(repoRoot, path));
    }
  }
  return violations;
}

function main() {
  const graphViolations = protectedDependencyViolations(cargoMetadata());
  if (graphViolations.length > 0) {
    throw new Error(
      `Tauri entered a protected dependency graph:\n${graphViolations.map((path) => `  ${path}`).join('\n')}`,
    );
  }

  const files = sourceViolations();
  if (files.length > 0) {
    throw new Error(`Tauri token or dependency found in boundary crate source:\n${files.map((path) => `  ${path}`).join('\n')}`);
  }

  runCargo(['check', '--manifest-path', fixtureManifest, '--locked']);
  console.log('execd boundary check passed: portable crates have no Tauri dependency');
}

try {
  main();
} catch (error) {
  console.error(`execd boundary check failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
