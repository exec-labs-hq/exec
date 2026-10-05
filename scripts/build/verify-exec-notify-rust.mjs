import { execFile as callback } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { root } from './build-exec-notify.mjs';

const run = promisify(callback);
// The package intentionally does not register in lib.rs owned by the lead.
// Compile its exact modules in a temporary harness without changing shared files.
const temporary = await mkdtemp(path.join(os.tmpdir(), 'exec-notify-rust-test-'));
try {
  const modulePath = path.join(root, 'apps/desktop/src-tauri/crates/exec-daemon/src/native_notifications.rs');
  await writeFile(path.join(temporary, 'lib.rs'), `#[path = ${JSON.stringify(modulePath)}]\npub mod native_notifications;\n`);
  await writeFile(path.join(temporary, 'Cargo.toml'), `[package]\nname="exec-notify-proof"\nversion="0.1.0"\nedition="2021"\n[lib]\npath="lib.rs"\n[dependencies]\nserde={version="1",features=["derive"]}\nserde_json="1"\nlibc="0.2"\n[dev-dependencies]\ntempfile="3"\n`);
  const env = { ...process.env, CARGO_TARGET_DIR: '/tmp/exec-notify-rust-target',
    LIBRARY_PATH: `/Library/Developer/CommandLineTools/usr/lib/clang/21/lib/darwin:${process.env.LIBRARY_PATH ?? ''}` };
  for (const args of [['test', '--offline'], ['clippy', '--offline', '--all-targets', '--', '-D', 'warnings']]) {
    try {
      const { stdout, stderr } = await run(path.join(os.homedir(), '.cargo/bin/cargo'), args,
        { cwd: temporary, env, timeout: 180_000, maxBuffer: 2 * 1024 * 1024 });
      process.stdout.write(stdout + stderr);
    } catch (error) { process.stderr.write((error.stdout ?? '') + (error.stderr ?? '')); throw error; }
  }
} finally { await rm(temporary, { recursive: true, force: true }); }
