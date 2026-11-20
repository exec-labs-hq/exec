import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const runner = readFileSync(new URL('./agent-verify', import.meta.url), 'utf8');
function cargoGate(name, directory = 'apps/desktop/src-tauri') {
  const command = runner.match(new RegExp(`^gate ${name}\\s+(?:heavy )?(?:without_packaging_inputs )?in_dir ${directory} '([^']+)'$`, 'mu'))?.[1];
  assert.ok(command, `${name} must have an inspectable Cargo gate`);
  return command;
}
const fmtCommand = cargoGate('tauri-fmt');
const testCommand = cargoGate('tauri-test');
const clippyCommand = cargoGate('tauri-clippy');

test('audio engine verification covers formatting, workspace tests and test-only Clippy warnings', () => {
  assert.match(cargoGate('engine-fmt', 'packages/engine'), /^cargo fmt --all --check$/u);
  const tests = cargoGate('engine-test', 'packages/engine');
  assert.match(tests, /cargo test --workspace --locked/u);
  const clippy = cargoGate('engine-clippy', 'packages/engine');
  assert.match(clippy, /cargo clippy --workspace --all-targets --locked/u);
  assert.match(clippy, /-D warnings -D clippy::all/u);
});

// Test-only code proves --all-targets is covered as well as --workspace.
const testOnlyWarning = `#[cfg(test)]
mod tests {
    fn member_lint(value: bool) -> bool {
        if value {
            true
        } else {
            false
        }
    }

    #[test]
    fn member_smoke() {
        assert!(member_lint(true));
    }
}
`;

function fixture(memberSource) {
  const root = mkdtempSync(join(tmpdir(), 'exec-verify-workspace-'));
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'member/src'), { recursive: true });
  writeFileSync(join(root, 'Cargo.toml'), `[package]
name = "default-fixture"
version = "0.0.0"
edition = "2021"
[workspace]
members = ["member"]
resolver = "2"
`);
  writeFileSync(join(root, 'src/lib.rs'), 'pub fn default_member() {}\n');
  writeFileSync(join(root, 'member/Cargo.toml'), `[package]
name = "exec-daemon"
version = "0.0.0"
edition = "2021"
[features]
remote-test-harness = []
`);
  writeFileSync(join(root, 'member/src/lib.rs'), memberSource);
  return root;
}

function runGate(root, cargoCommand) {
  let result;
  // Run the real gate's discrete Cargo arguments without executing a shell.
  // The fixture has no lockfile to enforce, so --locked is the one flag it cannot honor.
  for (const part of cargoCommand.replace(' --locked', '').split(' && ')) {
    const [program, ...args] = part.split(' ');
    assert.equal(program, 'cargo');
    result = spawnSync(join(homedir(), '.cargo/bin/cargo'), args, {
      cwd: root,
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, CARGO_NET_OFFLINE: 'true', CARGO_TARGET_DIR: join(root, 'target') },
    });
    if (result.status !== 0) break;
  }
  return result;
}

test('tauri-fmt fails when a nondefault workspace member is unformatted', () => {
  const root = fixture('pub fn   unformatted( ) {  }\n');
  try {
    const result = runGate(root, fmtCommand);
    assert.notEqual(result.status, 0, 'the gate silently omitted the nondefault formatting diff');
    assert.match(result.stdout + result.stderr, /unformatted/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('tauri-test fails when a nondefault workspace member test fails', () => {
  const root = fixture(`#[test]
fn workspace_regression() {
    panic!("nondefault test must run");
}
`);
  try {
    const result = runGate(root, testCommand);
    assert.notEqual(result.status, 0, 'the gate silently omitted the nondefault test');
    assert.match(result.stdout + result.stderr, /nondefault test must run/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('tauri-clippy denies a Clippy warning in a nondefault workspace member', () => {
  const root = fixture(testOnlyWarning);
  try {
    const result = runGate(root, clippyCommand);
    assert.notEqual(result.status, 0, 'the gate silently omitted the nondefault Clippy warning');
    assert.match(result.stdout + result.stderr, /clippy::needless_bool/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const packagingGates = ['tauri-test', 'tauri-clippy', 'reliability-faults'];

test('every gate that builds app-native runs without packaging inputs', () => {
  for (const name of packagingGates) {
    assert.match(runner, new RegExp(`^gate ${name}\\s+(?:heavy )?without_packaging_inputs `, 'mu'),
      `${name} must use without_packaging_inputs so all Rust gates share one build configuration`);
  }
});

test('without_packaging_inputs drops sidecars and staged resources for its command only', () => {
  const wrapper = runner.match(/^without_packaging_inputs\(\) \{[\s\S]*?^\}/mu)?.[0];
  assert.ok(wrapper, 'missing without_packaging_inputs helper');
  const result = spawnSync('bash', [], {
    encoding: 'utf8', timeout: 10_000,
    env: { ...process.env, TAURI_CONFIG: undefined },
    input: `set -uo pipefail
${wrapper}
without_packaging_inputs printenv TAURI_CONFIG
printf '%s\\n' "\${TAURI_CONFIG:-unset}"
`,
  });
  assert.equal(result.status, 0, result.stderr);
  const [inside, outside] = result.stdout.trim().split('\n');
  assert.deepEqual(JSON.parse(inside), {
    bundle: {
      externalBin: [],
      resources: {
        'resources/exec-harness': null,
        'resources/exec-notify.app': null,
        'resources/exec-media.app': null,
      },
    },
  });
  assert.equal(outside, 'unset', 'the override must not leak into later commands');
});

test('packaging gates are opt-in with package-smoke as the single --with-build producer', () => {
  assert.match(runner, /if \[ "\$WITH_BUILD" = 1 \] \|\| \[\[ "\$ONLY" == \*",package-smoke,"\* \]\]; then\n  gate package-smoke\s+heavy node scripts\/ci\/verify-fresh-package\.mjs --work-dir "\$LOG_DIR\/package-smoke"/u);
  assert.doesNotMatch(runner, /WITH_BUILD.*native-inputs/u);
  assert.doesNotMatch(runner, /WITH_BUILD.*desktop-build/u);
  assert.doesNotMatch(runner, /with_native_inputs/u);
});

test('video-perf is opt-in only, heavy, and never part of --with-build or the default gate list', () => {
  assert.match(runner, /if \[\[ "\$ONLY" == \*",video-perf,"\* \]\]; then\n  gate video-perf\s+heavy node scripts\/agents\/video-perf\.mjs/u);
  assert.doesNotMatch(runner, /WITH_BUILD.*video-perf/u);
});

test('heavy gates share a bounded number of slots and always release them', () => {
  const heavy = runner.match(/^heavy\(\) \{[\s\S]*?^\}/mu)?.[0];
  assert.ok(heavy, 'missing heavy helper');
  const dir = mkdtempSync(join(tmpdir(), 'exec-verify-heavy-'));
  try {
    const result = spawnSync('bash', [], {
      encoding: 'utf8', timeout: 20_000,
      input: `set -uo pipefail
LOG_DIR='${dir}'; HEAVY_SLOTS=2
${heavy}
job() { echo "start $1" >>"$LOG_DIR/events"; sleep 0.4; echo "end $1" >>"$LOG_DIR/events"; return "$2"; }
for i in 1 2 3 4; do ( heavy job $i $(( i == 1 ? 7 : 0 )); echo "rc$i=$?" >>"$LOG_DIR/events" ) & done
wait
ls "$LOG_DIR" | grep -c '^slot\\.' || true
`,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), '0', 'every slot must be released');
    let running = 0;
    let peak = 0;
    for (const event of readFileSync(join(dir, 'events'), 'utf8').trim().split('\n')) {
      if (event.startsWith('start')) peak = Math.max(peak, ++running);
      if (event.startsWith('end')) running -= 1;
    }
    assert.equal(peak, 2, 'exactly the slot budget may run at once');
    assert.match(readFileSync(join(dir, 'events'), 'utf8'), /rc1=7/u, 'the gate command status must pass through');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test('native verification prepares runtime inputs once before scheduling test gates', () => {
  const prepare = runner.indexOf('node scripts/dev/run-bounded.mjs --timeout-ms 60000 -- node packages/studio/packages/host/scripts/bundle.mjs');
  assert.ok(prepare > runner.indexOf('\nacquire_lock\n'), 'preparation must share the machine-wide lock');
  assert.ok(prepare < runner.indexOf('gate tauri-test'), 'native tests only start after preparation');
  assert.match(runner, /if selected tauri-test \|\| selected reliability-faults; then/u);
});

test('video package verification gates cover typecheck, lint, vendor checksums, tests, and Swift media helper', () => {
  assert.match(runner, /^gate video-typecheck\s+npm --prefix packages\/video run typecheck$/mu);
  assert.match(runner, /^gate video-lint\s+npm --prefix packages\/video run lint$/mu);
  assert.match(runner, /^gate video-vendor\s+npm --prefix packages\/video run vendor:check$/mu);
  assert.match(runner, /^gate video-test\s+npm --prefix packages\/video test$/mu);
  assert.match(runner, /^gate media-swift-test\s+node scripts\/build\/test-exec-media\.mjs$/mu);
});
