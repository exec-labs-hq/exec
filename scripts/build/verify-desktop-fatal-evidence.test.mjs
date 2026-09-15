import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { verifyDesktopFatalEvidenceSuite } from './verify-desktop-fatal-evidence.mjs';

test('packaged fatal proof validates primary evidence and both signal classifications', async () => {
  const root = await mkdtemp(join(tmpdir(), 'exec-fatal-proof-test-'));
  const app = join(root, 'Exec.app');
  const executable = join(app, 'Contents', 'MacOS', 'Exec');
  await mkdir(join(app, 'Contents', 'MacOS'), { recursive: true });
  await writeFile(executable, fakePackagedApp());
  await chmod(executable, 0o755);

  try {
    await verifyDesktopFatalEvidenceSuite(app);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function fakePackagedApp() {
  return `#!/bin/sh
set -eu
root="$HOME/Library/Application Support/com.exec.app/diagnostics/packaged"
mkdir -p "$root/crashes" "$root/runtime"
chmod 700 "$root" "$root/crashes" "$root/runtime"
case "\${EXEC_FATAL_TEST_TRIGGER:?}" in
  nounwind)
    printf '{"schema_version":0,"kind":"panic","sequence":1,"primary_written":true,"build":{"app_version":"0.1.0","commit_sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","channel":"packaged","os":"macos","os_version":"24.0","arch":"aarch64"},"process":{"epoch":"test-epoch","pid":%s,"parent_pid":1,"started_at":"2026-08-17T12:00:00.000Z"}}' "$$" > "$root/crashes/panic-test.json"
    chmod 600 "$root/crashes/panic-test.json"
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
