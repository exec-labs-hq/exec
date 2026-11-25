#!/usr/bin/env node
/**
 * Deterministic shard runner for native `exec-audiod --loopback` integration suites.
 *
 * Usage:
 *   node scripts/run-voice-integration-shard.mjs --shard=1/2
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const CORE_ROOT = join(SCRIPT_DIR, '..');
export const INTEGRATION_DIR = join(CORE_ROOT, 'test', 'integration');

export function discoverNativeVoiceIntegrationFiles(integrationDir = INTEGRATION_DIR, coreRoot = CORE_ROOT) {
  return readdirSync(integrationDir)
    .filter((entry) => entry.endsWith('.native.ts'))
    .sort()
    .map((entry) => relative(coreRoot, join(integrationDir, entry)).replaceAll('\\', '/'));
}

export function parseShardSpec(rawSpec) {
  const match = /^(\d+)\/(\d+)$/u.exec(String(rawSpec ?? '').trim());
  if (!match) {
    throw new Error(`Invalid --shard specification "${rawSpec ?? ''}". Expected <index>/<total>, e.g. 1/2.`);
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 || index < 1 || index > total) {
    throw new Error(`Out-of-range --shard specification "${rawSpec}". Expected 1 <= index <= total.`);
  }
  return { index, total };
}

export function resolveVoiceIntegrationShard(files, rawSpec) {
  const { index, total } = parseShardSpec(rawSpec);
  const sorted = [...files].sort();
  if (sorted.length === 0) {
    throw new Error('No *.native.ts voice integration test files were found.');
  }
  return sorted.filter((_, fileIndex) => (fileIndex % total) + 1 === index);
}

function readShardArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--shard' && argv[i + 1]) return argv[i + 1];
    if (arg?.startsWith('--shard=')) return arg.slice('--shard='.length);
  }
  return process.env.VOICE_CI_SHARD ?? '';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const spec = readShardArg(process.argv.slice(2));
  const allFiles = discoverNativeVoiceIntegrationFiles();
  const assigned = resolveVoiceIntegrationShard(allFiles, spec);
  if (assigned.length === 0) {
    console.log(`[voice-shard ${spec}] No files assigned (total files: ${allFiles.length}).`);
    process.exit(0);
  }
  console.log(`[voice-shard ${spec}] Running: ${assigned.join(', ')}`);
  const tsxBin = join(CORE_ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
  const result = spawnSync(tsxBin, ['--test', ...assigned], {
    cwd: CORE_ROOT,
    stdio: 'inherit',
    env: process.env,
  });
  process.exit(result.status ?? 1);
}
