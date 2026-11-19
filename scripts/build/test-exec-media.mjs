import { execFile as callback } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { FRAMEWORKS, root } from './build-exec-media.mjs';

const run = promisify(callback);
const architecture = process.arch === 'arm64' ? 'arm64' : 'x86_64';
const target = `${architecture}-apple-macosx12.0`;
const frameworkArgs = FRAMEWORKS.flatMap((name) => ['-framework', name]);
const temporary = await mkdtemp(path.join(os.tmpdir(), 'exec-media-swift-test-'));

try {
  const source = path.join(root, 'apps/desktop/native/exec-media');
  const allSources = (await readdir(path.join(source, 'Sources')))
    .filter((file) => file.endsWith('.swift'))
    .sort()
    .map((file) => path.join(source, 'Sources', file));
  const libSources = allSources.filter((file) => path.basename(file) !== 'main.swift');
  const testFiles = (await readdir(path.join(source, 'Tests')))
    .filter((file) => file.endsWith('.swift'))
    .sort()
    .map((file) => path.join(source, 'Tests', file));

  const helperBin = path.join(temporary, 'exec-media');
  const testBin = path.join(temporary, 'tests');

  await run('/usr/bin/xcrun', [
    'swiftc', '-swift-version', '5', '-warnings-as-errors', '-O',
    '-module-cache-path', '/tmp/exec-media-swift-cache',
    '-target', target, ...allSources, ...frameworkArgs, '-o', helperBin,
  ], { cwd: root, timeout: 120_000, maxBuffer: 2 * 1024 * 1024 });

  await run('/usr/bin/xcrun', [
    'swiftc', '-swift-version', '5', '-warnings-as-errors',
    '-module-cache-path', '/tmp/exec-media-swift-cache',
    '-target', target, ...libSources, ...testFiles, ...frameworkArgs, '-o', testBin,
  ], { cwd: root, timeout: 120_000, maxBuffer: 2 * 1024 * 1024 });

  try {
    const { stdout } = await run(testBin, [], {
      timeout: 60_000,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, EXEC_MEDIA_BIN: helperBin },
    });
    process.stdout.write(stdout);
  } catch (error) {
    process.stdout.write(error.stdout ?? '');
    process.stderr.write(error.stderr ?? '');
    throw error;
  }
} finally {
  await rm(temporary, { recursive: true, force: true });
}
