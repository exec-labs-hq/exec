import { execFile as callback } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { root } from './build-exec-notify.mjs';

const run = promisify(callback);
const temporary = await mkdtemp(path.join(os.tmpdir(), 'exec-notify-swift-test-'));
try {
  const source = path.join(root, 'apps/desktop/native/exec-notify');
  const files = (await readdir(path.join(source, 'Sources')))
    .filter((file) => file.endsWith('.swift') && file !== 'main.swift').sort()
    .map((file) => path.join(source, 'Sources', file));
  const executable = path.join(temporary, 'tests');
  await run('/usr/bin/xcrun', ['swiftc', '-swift-version', '5', '-warnings-as-errors',
    '-module-cache-path', '/tmp/exec-notify-swift-cache', ...files, path.join(source, 'Tests/main.swift'),
    '-framework', 'AppKit', '-framework', 'UserNotifications', '-framework', 'Security', '-o', executable],
  { timeout: 120_000, maxBuffer: 1024 * 1024 });
  try {
    const { stdout } = await run(executable, [], { timeout: 20_000, maxBuffer: 1024 * 1024 });
    process.stdout.write(stdout);
  } catch (error) { process.stdout.write(error.stdout ?? ''); throw error; }
} finally { await rm(temporary, { recursive: true, force: true }); }
