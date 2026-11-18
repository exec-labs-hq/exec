import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  verifyDesktopFatalEvidence,
  verifyDesktopFatalEvidenceSuite,
  verifyDesktopFatalSymbolication,
} from './verify-desktop-fatal-evidence.mjs';

test('packaged fatal proof resolves CFBundleExecutable across multi-binary Contents/MacOS and validates signals', async () => {
  const root = await mkdtemp(join(tmpdir(), 'exec-fatal-proof-test-'));
  const app = join(root, 'Exec.app');
  const macos = join(app, 'Contents', 'MacOS');
  const executable = join(macos, 'app-native');
  await mkdir(macos, { recursive: true });
  await writeFile(join(app, 'Contents', 'Info.plist'), fakeInfoPlist('app-native'));
  await writeFile(executable, fakePackagedApp());
  await chmod(executable, 0o755);

  for (const sidecar of ['execd', 'exec-mcp', 'exec-memoryd', 'exec-memory-ingest']) {
    const sidecarPath = join(macos, sidecar);
    await writeFile(sidecarPath, '#!/bin/sh\nexit 99\n');
    await chmod(sidecarPath, 0o755);
  }

  try {
    await verifyDesktopFatalEvidenceSuite(app);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('verifyDesktopFatalEvidence rejects missing Info.plist, path traversal, and symlinked executables', async () => {
  const root = await mkdtemp(join(tmpdir(), 'exec-fatal-plist-test-'));
  try {
    const missingPlistApp = join(root, 'MissingPlist.app');
    await mkdir(join(missingPlistApp, 'Contents', 'MacOS'), { recursive: true });
    await assert.rejects(() => verifyDesktopFatalEvidence(missingPlistApp), /ENOENT|Info\.plist/);

    const traversalApp = join(root, 'Traversal.app');
    await mkdir(join(traversalApp, 'Contents', 'MacOS'), { recursive: true });
    await writeFile(join(traversalApp, 'Contents', 'Info.plist'), fakeInfoPlist('../execd'));
    await assert.rejects(() => verifyDesktopFatalEvidence(traversalApp), /Invalid CFBundleExecutable/);

    const symlinkApp = join(root, 'Symlink.app');
    const targetBinary = join(root, 'outside-binary');
    await mkdir(join(symlinkApp, 'Contents', 'MacOS'), { recursive: true });
    await writeFile(targetBinary, '#!/bin/sh\nexit 0\n');
    await chmod(targetBinary, 0o755);
    await writeFile(join(symlinkApp, 'Contents', 'Info.plist'), fakeInfoPlist('app-native'));
    await symlink(targetBinary, join(symlinkApp, 'Contents', 'MacOS', 'app-native'));
    await assert.rejects(() => verifyDesktopFatalEvidence(symlinkApp), /regular executable/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('verifyDesktopFatalSymbolication validates stripped nm, hex load address, and atos resolution', async () => {
  const root = await mkdtemp(join(tmpdir(), 'exec-fatal-sym-test-'));
  try {
    const app = join(root, 'Exec.app');
    const macos = join(app, 'Contents', 'MacOS');
    const executable = join(macos, 'app-native');
    const dsym = join(root, 'app-native.dSYM');
    const symlinkDsym = join(root, 'linked.dSYM');
    await mkdir(macos, { recursive: true });
    await mkdir(dsym, { recursive: true });
    await symlink(dsym, symlinkDsym);
    await writeFile(join(app, 'Contents', 'Info.plist'), fakeInfoPlist('app-native'));
    await writeFile(executable, fakePackagedApp());
    await chmod(executable, 0o755);

    const calls = [];
    const okRun = async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === '/usr/bin/nm') return { stdout: '0000000100000000 T __mh_execute_header\n' };
      if (cmd === '/usr/bin/atos') {
        return { stdout: 'panic_across_nounwind_boundary (in app-native) (main.rs:403)\nmain (in app-native) + 40\n' };
      }
      throw new Error(`unexpected command ${cmd}`);
    };

    const out = await verifyDesktopFatalSymbolication(app, dsym, 'arm64', { run: okRun });
    assert.match(out, /panic_across_nounwind_boundary/);
    assert.deepEqual(calls, [
      ['/usr/bin/nm', executable],
      ['/usr/bin/atos', '-o', dsym, '-arch', 'arm64', '-l', '0x104000000', '0x104001234', '0x104001100'],
    ]);

    await assert.rejects(
      () => verifyDesktopFatalSymbolication(app, symlinkDsym, 'arm64', { run: okRun }),
      /regular dSYM directory/,
    );
    await assert.rejects(
      () => verifyDesktopFatalSymbolication(app, dsym, 'arm64', {
        run: async (cmd) => (cmd === '/usr/bin/nm'
          ? { stdout: '0000000100001234 t _panic_across_nounwind_boundary\n' }
          : { stdout: '' }),
      }),
      /exposes local symbol/,
    );
    await assert.rejects(
      () => verifyDesktopFatalSymbolication(app, dsym, 'arm64', {
        run: async (cmd) => (cmd === '/usr/bin/nm'
          ? { stdout: '' }
          : { stdout: 'panic_across_nounwind_boundary (in app-native)\n' }),
      }),
      /main\.rs line table/,
    );

    await writeFile(executable, fakePackagedApp({ loadAddress: 'invalid', backtrace: '0: 0x104001234' }));
    await chmod(executable, 0o755);
    await assert.rejects(
      () => verifyDesktopFatalSymbolication(app, dsym, 'arm64', { run: okRun }),
      /executable_load_address/,
    );

    await writeFile(executable, fakePackagedApp({ loadAddress: '0x104000000', backtrace: 'panic_across_nounwind_boundary' }));
    await chmod(executable, 0o755);
    await assert.rejects(
      () => verifyDesktopFatalSymbolication(app, dsym, 'arm64', { run: okRun }),
      /must not contain local symbol/,
    );

    let atosCalled = false;
    await writeFile(executable, fakePackagedApp({ loadAddress: '0x104000000', backtrace: 'frames unavailable' }));
    await chmod(executable, 0o755);
    await assert.rejects(
      () => verifyDesktopFatalSymbolication(app, dsym, 'arm64', {
        run: async (cmd) => {
          if (cmd === '/usr/bin/atos') atosCalled = true;
          return { stdout: '' };
        },
      }),
      /hex frame addresses/,
    );
    assert.equal(atosCalled, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function fakeInfoPlist(executableName) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>com.exec.app</string>
  <key>CFBundleExecutable</key>
  <string>${executableName}</string>
</dict>
</plist>
`;
}

function fakePackagedApp({
  loadAddress = '0x104000000',
  backtrace = '0: 0x104001234\\n1: 0x104001100',
} = {}) {
  return `#!/bin/sh
set -eu
root="$HOME/Library/Application Support/com.exec.app/diagnostics/packaged"
mkdir -p "$root/crashes" "$root/runtime"
chmod 700 "$root" "$root/crashes" "$root/runtime"
case "\${EXEC_FATAL_TEST_TRIGGER:?}" in
  nounwind)
    extra=""
    if [ "\${EXEC_FATAL_BACKTRACE:-0}" = "1" ]; then
      extra=',"executable_load_address":"${loadAddress}","backtrace":"${backtrace}"'
    fi
    printf '{"schema_version":0,"kind":"panic","sequence":2,"primary_written":true,"panic_payload":"EXEC_FATAL_TEST_TRIGGER=nounwind","build":{"app_version":"0.1.0","commit_sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","channel":"packaged","os":"macos","os_version":"24.0","arch":"aarch64"},"process":{"epoch":"test-epoch","pid":%s,"parent_pid":1,"started_at":"2026-08-17T12:00:00.000Z"}%s}' "$$" "$extra" > "$root/crashes/panic-test-2.json"
    printf '{"schema_version":0,"kind":"panic","sequence":3,"primary_written":true,"panic_payload":"panic in a function that cannot unwind","build":{"app_version":"0.1.0","commit_sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","channel":"packaged","os":"macos","os_version":"24.0","arch":"aarch64"},"process":{"epoch":"test-epoch","pid":%s,"parent_pid":1,"started_at":"2026-08-17T12:00:00.000Z"}}' "$$" > "$root/crashes/panic-test-3.json"
    chmod 600 "$root/crashes/panic-test-2.json" "$root/crashes/panic-test-3.json"
    exit 134
    ;;
  sigterm)
    printf '{"schema_version":0,"status":"running"}' > "$root/runtime/running.json"
    printf 'SIGTERM\\n' > "$root/runtime/signal-marker"
    exit 143
    ;;
  sigint)
    printf '{"schema_version":0,"status":"running"}' > "$root/runtime/running.json"
    printf 'SIGINT\\n' > "$root/runtime/signal-marker"
    exit 130
    ;;
  verify-prior-run)
    signal="$(tr -d '\\n' < "$root/runtime/signal-marker")"
    printf '{"schema_version":0,"kind":"previous_run.unclean","classification":"signal_terminated","signal":"%s"}' "$signal" > "$root/runtime/previous-run-test.json"
    exit 0
    ;;
esac
`;
}
