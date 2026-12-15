import { execFile as execFileCallback } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, link, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  ALL_RUST_DSYM_BINARIES,
  archiveBundleDsyms,
  DESKTOP_DSYM_BINARIES,
  extractMachOUuids,
  pairBinaryAndDsymUuids,
  signPackagedAppBundle,
} from './sign-app-bundle.mjs';
import { parseRuntimeCliArguments, stageHarnessRuntime } from './stage-execd-harness-runtime.mjs';
import { verifyDesktopFatalSymbolication } from './verify-desktop-fatal-evidence.mjs';

const execFile = promisify(execFileCallback);
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const rustcBin = existsSync(path.join(os.homedir(), '.cargo/bin/rustc'))
  ? path.join(os.homedir(), '.cargo/bin/rustc')
  : 'rustc';

function releaseProfileSection(toml) {
  return toml.split(/^(?=\[)/mu).find((section) => section.startsWith('[profile.release]\n')) ?? '';
}

test('desktop and audio engine Cargo release profiles retain packed line-table dSYMs before packaging strip -x', async () => {
  for (const rel of ['apps/desktop/src-tauri/Cargo.toml', 'packages/engine/Cargo.toml']) {
    const profile = releaseProfileSection(await readFile(path.join(repoRoot, rel), 'utf8'));
    assert.match(profile, /^debug\s*=\s*"line-tables-only"$/mu, `${rel} missing line-tables-only`);
    assert.match(profile, /^split-debuginfo\s*=\s*"packed"$/mu, `${rel} missing packed split-debuginfo`);
    assert.match(profile, /^strip\s*=\s*"none"$/mu, `${rel} must leave strip = "none" until dSYMs are archived`);
    assert.match(profile, /^lto\s*=\s*"thin"$/mu, `${rel} missing thin LTO`);
    assert.match(profile, /^codegen-units\s*=\s*1$/mu, `${rel} missing codegen-units = 1`);
  }
});

test('signPackagedAppBundle retains dynamic symbols and strips separate sidecars before signing (REV-003)', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-slice2-sign-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  const app = path.join(root, 'Exec.app');
  const macos = path.join(app, 'Contents/MacOS');
  const harness = path.join(app, 'Contents/Resources/exec-harness');
  const notify = path.join(app, 'Contents/Resources/exec-notify.app/Contents/MacOS');
  const media = path.join(app, 'Contents/Resources/exec-media.app/Contents/MacOS');
  await mkdir(macos, { recursive: true });
  await mkdir(path.join(harness, 'engine/target/release'), { recursive: true });
  await mkdir(notify, { recursive: true });
  await mkdir(media, { recursive: true });

  await writeFile(path.join(macos, 'app-native'), 'MAIN');
  for (const sidecar of ['execd', 'exec-mcp', 'exec-memoryd', 'exec-memory-ingest']) {
    await writeFile(path.join(macos, sidecar), `SIDECAR:${sidecar}`);
  }
  await writeFile(path.join(harness, 'node'), 'NODE');
  await writeFile(path.join(harness, 'engine/target/release/exec-audiod'), 'ENGINE');
  await writeFile(path.join(notify, 'exec-notify'), 'NOTIFY');
  await writeFile(path.join(media, 'exec-media'), 'MEDIA');

  const events = [];
  const entitlementsPath = path.join(repoRoot, 'apps/desktop/src-tauri/entitlements/node.plist');
  await signPackagedAppBundle(app, {
    mode: 'local',
    identity: '-',
    entitlementsPath,
    run: async (cmd, args) => { events.push([cmd, ...args]); },
  });

  assert.equal(await readFile(path.join(macos, 'Exec'), 'utf8'), 'SIDECAR:execd');
  assert.equal(existsSync(path.join(macos, 'execd')), false);
  const helpersDir = path.join(app, 'Contents/Helpers');
  assert.equal(await readFile(path.join(helpersDir, 'exec-notify.app/Contents/MacOS/exec-notify'), 'utf8'), 'NOTIFY');
  assert.equal(await readFile(path.join(helpersDir, 'exec-media.app/Contents/MacOS/exec-media'), 'utf8'), 'MEDIA');
  assert.equal(existsSync(path.join(app, 'Contents/Resources/exec-notify.app')), false);
  assert.equal(existsSync(path.join(app, 'Contents/Resources/exec-media.app')), false);
  assert.ok(events.some(([cmd, ...args]) => cmd === '/usr/bin/codesign'
    && args.includes('com.exec.app.execd') && args.at(-1) === path.join(macos, 'Exec')));
  const notifySignIdx = events.findIndex(([c, ...a]) => c === '/usr/bin/codesign'
    && a.includes('com.exec.app.exec-notify') && a.at(-1) === path.join(helpersDir, 'exec-notify.app'));
  const mediaSignIdx = events.findIndex(([c, ...a]) => c === '/usr/bin/codesign'
    && a.includes('com.exec.app.exec-media') && a.at(-1) === path.join(helpersDir, 'exec-media.app'));
  const appSignIdx = events.findIndex(([c, ...a]) => c === '/usr/bin/codesign'
    && a.includes('com.exec.app') && a.at(-1) === app);
  assert.ok(notifySignIdx >= 0 && mediaSignIdx > notifySignIdx && appSignIdx > mediaSignIdx);

  const stripCalls = events.filter(([cmd]) => cmd === '/usr/bin/strip');
  assert.equal(stripCalls.length, 7);
  for (const [, ...args] of stripCalls) {
    const target = args.at(-1);
    const flags = target === path.join(macos, 'Exec') ? ['-u', '-r'] : ['-x'];
    assert.deepEqual(args.slice(0, -1), flags);
    assert.equal(target.includes('exec-notify'), false, 'must not strip exec-notify');
    assert.equal(target.includes('exec-media'), false, 'must not strip exec-media');
  }
  assert.ok(events.some(([c, ...a]) => c === '/usr/bin/codesign' && a.includes('com.exec.app.exec-media')));
  for (const identifier of ['com.exec.app', 'com.exec.app.exec-audiod']) {
    const signingCall = events.find(([command, ...args]) => command === '/usr/bin/codesign' && args.includes(identifier));
    const entitlementFlag = signingCall.indexOf('--entitlements');
    assert.ok(entitlementFlag > 0, `${identifier} needs the Hardened Runtime audio input entitlement`);
    assert.match(await readFile(signingCall[entitlementFlag + 1], 'utf8'),
      /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/u);
  }
  for (const target of [
    path.join(harness, 'engine/target/release/exec-audiod'),
    path.join(harness, 'node'),
    path.join(macos, 'Exec'),
    path.join(macos, 'exec-mcp'),
    path.join(macos, 'exec-memoryd'),
    path.join(macos, 'exec-memory-ingest'),
    path.join(macos, 'app-native'),
  ]) {
    const stripIdx = events.findIndex(([cmd, ...args]) => cmd === '/usr/bin/strip' && args.at(-1) === target);
    const signTarget = target.endsWith('/app-native') ? app : target;
    const signIdx = events.findIndex(([c, ...a]) => c === '/usr/bin/codesign' && a.at(-1) === signTarget);
    assert.ok(stripIdx >= 0 && signIdx > stripIdx, `strip must precede codesign for ${target}`);
  }

  const inodes = new Set();
  for (const sidecar of ['Exec', 'exec-mcp', 'exec-memoryd', 'exec-memory-ingest']) {
    const meta = await lstat(path.join(macos, sidecar));
    assert.equal(meta.isFile() && !meta.isSymbolicLink(), true);
    inodes.add(meta.ino);
  }
  assert.equal(inodes.size, 4);

  // Idempotent re-sign when already relocated and overwrites stale Helpers on fresh Resources drop.
  await signPackagedAppBundle(app, { mode: 'local', identity: '-', entitlementsPath, run: async () => ({ stdout: '' }) });
  assert.equal(await readFile(path.join(helpersDir, 'exec-notify.app/Contents/MacOS/exec-notify'), 'utf8'), 'NOTIFY');
  await mkdir(notify, { recursive: true });
  await writeFile(path.join(notify, 'exec-notify'), 'NOTIFY_V2');
  await signPackagedAppBundle(app, { mode: 'local', identity: '-', entitlementsPath, run: async () => ({ stdout: '' }) });
  assert.equal(await readFile(path.join(helpersDir, 'exec-notify.app/Contents/MacOS/exec-notify'), 'utf8'), 'NOTIFY_V2');
  assert.equal(existsSync(path.join(app, 'Contents/Resources/exec-notify.app')), false);

  // Symlinked or hardlinked sidecars must fail closed (REV-003).
  await rm(path.join(macos, 'exec-mcp'));
  await link(path.join(macos, 'Exec'), path.join(macos, 'exec-mcp'));
  await assert.rejects(
    signPackagedAppBundle(app, { mode: 'local', identity: '-', entitlementsPath, run: async () => ({ stdout: '' }) }),
    /hardlinked/,
  );
  await rm(path.join(macos, 'exec-mcp'));
  await symlink('Exec', path.join(macos, 'exec-mcp'));
  await assert.rejects(
    signPackagedAppBundle(app, { mode: 'local', identity: '-', entitlementsPath, run: async () => ({ stdout: '' }) }),
    /regular Mach-O binary/,
  );
});

test('archiveBundleDsyms fails closed on aliased output dir or missing dSYM, and stageHarnessRuntime checks cross-target lipo', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-slice2-dsym-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  const desktopDsymDir = path.join(root, 'desktop');
  const engineDsymDir = path.join(root, 'engine');
  await mkdir(desktopDsymDir, { recursive: true });
  await mkdir(engineDsymDir, { recursive: true });
  for (const name of DESKTOP_DSYM_BINARIES) await mkdir(path.join(desktopDsymDir, `${name}.dSYM`));

  await assert.rejects(
    archiveBundleDsyms({ desktopDsymDir, engineDsymDir, outputDsymDir: desktopDsymDir }),
    /alias/,
  );
  await assert.rejects(
    archiveBundleDsyms({ desktopDsymDir, engineDsymDir, outputDsymDir: path.join(root, 'out') }),
    /exec-audiod\.dSYM/,
  );
  assert.equal(ALL_RUST_DSYM_BINARIES.length, 6);

  assert.deepEqual(
    parseRuntimeCliArguments(['--target', 'x86_64-apple-darwin', '--runtime', '/opt/node-x64/bin/node']),
    { target: 'x86_64-apple-darwin', runtimePath: '/opt/node-x64/bin/node' },
  );
  const fakeRuntime = path.join(root, 'fake-node');
  await writeFile(fakeRuntime, '#!/bin/sh\nexit 0\n');
  await chmod(fakeRuntime, 0o755);
  await assert.rejects(
    stageHarnessRuntime('x86_64-apple-darwin', {
      root,
      runtimePath: fakeRuntime,
      runCommand: async (cmd) => (cmd === '/usr/bin/lipo' ? { stdout: 'arm64\n' } : { stdout: '' }),
    }),
    /x86_64 Mach-O Node runtime/,
  );
});

test('real rustc + dsymutil + strip -x + codesign + atos -l round-trip resolves stripped nounwind frame', async (t) => {
  if (process.platform !== 'darwin') return;
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-slice2-atos-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  const srcPath = path.join(root, 'main.rs');
  const app = path.join(root, 'Exec.app');
  const macos = path.join(app, 'Contents/MacOS');
  const exe = path.join(macos, 'app-native');
  const archivedDsym = path.join(root, 'dsyms/app-native.dSYM');
  await mkdir(macos, { recursive: true });
  await mkdir(path.dirname(archivedDsym), { recursive: true });
  await writeFile(path.join(app, 'Contents/Info.plist'), [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '<key>CFBundleIdentifier</key><string>com.exec.app</string>',
    '<key>CFBundleExecutable</key><string>app-native</string>',
    '</dict></plist>',
  ].join('\n'));

  await writeFile(srcPath, `use std::fs::{self, Permissions};
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
extern "C" { fn _dyld_get_image_header(image_index: u32) -> *const core::ffi::c_void; }
#[inline(never)]
extern "C" fn panic_across_nounwind_boundary() -> ! {
    let home = std::env::var("HOME").expect("HOME");
    let root = PathBuf::from(home).join("Library/Application Support/com.exec.app/diagnostics/packaged");
    for dir in [&root, &root.join("crashes"), &root.join("runtime")] {
        fs::create_dir_all(dir).unwrap();
        fs::set_permissions(dir, Permissions::from_mode(0o700)).unwrap();
    }
    let load = unsafe { _dyld_get_image_header(0) as usize };
    let bt = format!("{:#}", std::backtrace::Backtrace::force_capture())
        .replace('\\\\', "\\\\\\\\").replace('"', "\\\\\\"").replace('\\n', "\\\\n");
    let pid = std::process::id();
    let crash = root.join("crashes/panic-roundtrip-1.json");
    let json = format!(
        "{{\\"schema_version\\":0,\\"kind\\":\\"panic\\",\\"sequence\\":1,\\"primary_written\\":true,\\"panic_payload\\":\\"EXEC_FATAL_TEST_TRIGGER=nounwind\\",\\"executable_load_address\\":\\"0x{load:x}\\",\\"backtrace\\":\\"{bt}\\",\\"build\\":{{\\"app_version\\":\\"0.1.0\\",\\"commit_sha\\":\\"{}\\",\\"channel\\":\\"packaged\\",\\"os\\":\\"macos\\",\\"os_version\\":\\"24.0\\",\\"arch\\":\\"${arch}\\"}},\\"process\\":{{\\"epoch\\":\\"ep1\\",\\"pid\\":{pid},\\"parent_pid\\":1,\\"started_at\\":\\"2026-11-17T00:00:00Z\\"}}}}",
        "b".repeat(40),
    );
    fs::write(&crash, json).unwrap();
    fs::set_permissions(&crash, Permissions::from_mode(0o600)).unwrap();
    std::process::exit(134);
}
fn main() { panic_across_nounwind_boundary(); }
`);

  const clangLib = '/Library/Developer/CommandLineTools/usr/lib/clang/21/lib/darwin';
  const env = existsSync(clangLib)
    ? { ...process.env, LIBRARY_PATH: `${clangLib}:${process.env.LIBRARY_PATH ?? ''}` }
    : process.env;
  await execFile(rustcBin, [
    '--edition=2021', '-C', 'opt-level=2', '-C', 'debuginfo=line-tables-only',
    '-C', 'split-debuginfo=packed', '-C', 'strip=none', srcPath, '-o', exe,
  ], { timeout: 30_000, maxBuffer: 4 * 1024 * 1024, env });
  await execFile('/usr/bin/ditto', [`${exe}.dSYM`, archivedDsym], { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 });
  await rm(`${exe}.dSYM`, { recursive: true, force: true });
  await execFile('/usr/bin/strip', ['-x', exe], { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
  await execFile('/usr/bin/codesign', ['--force', '--sign', '-', app], { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });

  const binUuids = await extractMachOUuids(exe);
  const dsymUuids = await extractMachOUuids(archivedDsym);
  assert.ok(binUuids[arch]);
  pairBinaryAndDsymUuids(binUuids, dsymUuids, 'Contents/MacOS/app-native');

  const symbolicated = await verifyDesktopFatalSymbolication(app, archivedDsym, arch);
  assert.match(symbolicated, /panic_across_nounwind_boundary/);
  assert.match(symbolicated, /main\.rs:/);
});
