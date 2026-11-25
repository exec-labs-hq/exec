import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const runner = readFileSync(new URL('./agent-verify', import.meta.url), 'utf8');
function cargoGate(name, directory = 'apps/desktop/src-tauri') {
  const command = runner.match(new RegExp(`^gate ${name}\\s+(?:heavy )?(?:(?:without_packaging_inputs|isolated_cargo engine) )?in_dir ${directory} '([^']+)'$`, 'mu'))?.[1];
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
  const target = join(root, 'target');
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
      env: { ...process.env, CARGO_NET_OFFLINE: 'true', CARGO_TARGET_DIR: target, CARGO_BUILD_BUILD_DIR: target },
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
isolated_cargo() { shift; "$@"; }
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
      resources: { 'resources/exec-harness': null, 'resources/exec-notify.app': null },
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

function runScratchCargo(root, { args = [], fail = false } = {}) {
  const runBase = join(root, 'runs');
  const existing = join(root, 'existing');
  mkdirSync(runBase);
  mkdirSync(existing);
  writeFileSync(join(existing, 'marker'), 'existing cache');
  writeFileSync(join(root, 'src/lib.rs'), `
#[test]
fn verify_scratch_target() {
    for name in ["CARGO_TARGET_DIR", "CARGO_BUILD_BUILD_DIR", "CARGO_INCREMENTAL", "CARGO_PROFILE_TEST_DEBUG", "EXEC_ENGINE_CARGO_TARGET_DIR"] {
        println!("{name}={}", std::env::var(name).unwrap_or_default());
    }
    assert!(${!fail}, "fixture test failure");
}
`);
  const result = spawnSync('bash', [
    new URL('./agent-verify', import.meta.url).pathname, '--keep-logs', ...args,
    '--cargo', 'test', '--manifest-path', join(root, 'Cargo.toml'), '--', '--nocapture',
  ], {
    encoding: 'utf8', timeout: 30_000,
    env: {
      ...process.env, TMPDIR: runBase, CARGO_NET_OFFLINE: 'true', CARGO_TARGET_DIR: existing,
      CARGO_BUILD_BUILD_DIR: existing, CARGO_INCREMENTAL: '1', CARGO_PROFILE_TEST_DEBUG: '1',
    },
  });
  assert.equal(readFileSync(join(existing, 'marker'), 'utf8'), 'existing cache');
  assert.equal(result.status, fail ? 1 : 0, result.stdout + result.stderr);
  const [logName, ...extra] = readdirSync(runBase).filter((name) => name.startsWith('agent-verify.'));
  assert.match(logName, /^agent-verify\./u);
  assert.deepEqual(extra, []);
  assert.equal(existsSync(join(runBase, 'exec-agent-verify.lock')), false);
  const logs = join(runBase, logName);
  return { logs, existing, output: readFileSync(join(logs, 'scratch-cargo.log'), 'utf8') };
}

test('targeted Cargo checks default to a compact disposable target even when retaining logs', () => {
  for (const fail of [false, true]) {
    const root = fixture('');
    try {
      const { logs, existing, output } = runScratchCargo(root, { fail });
      const target = join(logs, 'cargo-target', 'desktop');
      assert.ok(output.includes(`CARGO_TARGET_DIR=${target}\n`), output);
      assert.ok(output.includes(`CARGO_BUILD_BUILD_DIR=${target}\n`), output);
      assert.ok(output.includes(`EXEC_ENGINE_CARGO_TARGET_DIR=${join(logs, 'cargo-target', 'engine')}\n`), output);
      assert.match(output, /^CARGO_INCREMENTAL=0$/mu);
      assert.match(output, /^CARGO_PROFILE_TEST_DEBUG=0$/mu);
      assert.equal(existsSync(join(logs, 'cargo-target')), false);
      assert.deepEqual(readdirSync(existing), ['marker']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('--keep-rust-cache preserves explicitly configured build locations and profiles', () => {
  const root = fixture('');
  try {
    const { existing, output } = runScratchCargo(root, { args: ['--keep-rust-cache'] });
    assert.ok(output.includes(`CARGO_TARGET_DIR=${existing}\n`), output);
    assert.match(output, /^CARGO_INCREMENTAL=1$/mu);
    assert.match(output, /^CARGO_PROFILE_TEST_DEBUG=1$/mu);
    assert.ok(existsSync(join(existing, 'debug')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('native-inputs keeps both intermediate and staged artifacts within the run', () => {
  const root = mkdtempSync(join(tmpdir(), 'exec-verify-native-inputs-'));
  try {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'node'), [
      '#!/bin/bash',
      'printf "%s\\n" "$CARGO_TARGET_DIR" "$CARGO_BUILD_BUILD_DIR" "$EXEC_SIDECAR_CARGO_TARGET_DIR" "$4"',
    ].join('\n'), { mode: 0o755 });
    const result = spawnSync('bash', [
      new URL('./agent-verify', import.meta.url).pathname, '--only', 'native-inputs', '--keep-logs',
    ], {
      encoding: 'utf8', timeout: 15_000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: root,
        CARGO_TARGET_DIR: join(root, 'foreign'), CARGO_BUILD_BUILD_DIR: join(root, 'foreign-build'),
        EXEC_SIDECAR_CARGO_TARGET_DIR: join(root, 'foreign-sidecars') },
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const name = readdirSync(root).find((entry) => entry.startsWith('agent-verify.'));
    assert.ok(name);
    const logs = join(root, name);
    const target = join(logs, 'cargo-target', 'desktop');
    assert.deepEqual(readFileSync(join(logs, 'native-inputs.log'), 'utf8').trim().split('\n'),
      [target, target, target, join(logs, 'native-inputs')]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
