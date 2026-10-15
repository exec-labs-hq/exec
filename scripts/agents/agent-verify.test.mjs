import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const runner = readFileSync(new URL('./agent-verify', import.meta.url), 'utf8');
const command = runner.match(/^gate tauri-rust\s+(?:with_native_inputs )?in_dir apps\/desktop\/src-tauri '([^']+)'$/mu)?.[1];
assert.ok(command, 'tauri-rust must have an inspectable Cargo gate');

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
name = "nondefault-fixture"
version = "0.0.0"
edition = "2021"
`);
  writeFileSync(join(root, 'member/src/lib.rs'), memberSource);
  return root;
}

function runGate(root, cargoCommand = command) {
  let result;
  // Run the real gate's discrete Cargo arguments without executing a shell.
  for (const part of cargoCommand.split(' && ')) {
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

test('tauri-rust fails when a nondefault workspace member test fails', () => {
  const root = fixture(`#[test]
fn workspace_regression() {
    panic!("nondefault test must run");
}
`);
  try {
    const result = runGate(root);
    assert.notEqual(result.status, 0, 'the gate silently omitted the nondefault test');
    assert.match(result.stdout + result.stderr, /nondefault test must run/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('tauri-rust denies a Clippy warning in a nondefault workspace member', () => {
  const root = fixture(testOnlyWarning);
  try {
    const result = runGate(root);
    assert.notEqual(result.status, 0, 'the gate silently omitted the nondefault Clippy warning');
    assert.match(result.stdout + result.stderr, /clippy::needless_bool/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('focused tauri-clippy still denies nondefault workspace warnings', () => {
  const focused = runner.match(/^\s*gate tauri-clippy\s+(?:with_native_inputs )?in_dir apps\/desktop\/src-tauri '([^']+)'$/mu)?.[1];
  assert.ok(focused, 'focused Clippy verification must use the unified runner');
  const root = fixture(testOnlyWarning);
  try {
    const result = runGate(root, focused);
    assert.notEqual(result.status, 0, 'focused verification omitted the nondefault warning');
    assert.match(result.stdout + result.stderr, /clippy::needless_bool/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function nativePrerequisiteFixture(failStage) {
  const root = mkdtempSync(join(tmpdir(), 'exec-verify-native-'));
  mkdirSync(join(root, 'apps/desktop/src-tauri'), { recursive: true });
  try {
    const functions = ['selected', 'gate', 'with_native_inputs', 'in_dir'].map((name) => {
      const definition = runner.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'mu'))?.[0]
        ?? runner.match(new RegExp(`^${name}\\(\\) \\{[^\\n]+\\}$`, 'mu'))?.[0];
      assert.ok(definition, `missing prerequisite helper: ${name}`);
      return definition;
    }).join('\n');
    const gates = ['native-inputs', 'tauri-rust', 'reliability-faults'].map((name) => {
      const declaration = runner.match(new RegExp(`^gate ${name}\\s+[^\\n]+$`, 'mu'))?.[0];
      assert.ok(declaration, `missing dependent gate: ${name}`);
      return declaration;
    }).join('\n');
    const result = spawnSync('bash', [], {
      cwd: root, encoding: 'utf8', timeout: 10_000,
      env: { ...process.env, VERIFY_FIXTURE_ROOT: root },
      input: `set -uo pipefail
set -m
LOG_DIR="$VERIFY_FIXTURE_ROOT"
ONLY=",tauri-rust,reliability-faults,"; SKIP=""
GATES=(); PIDS=()
node() {
  if [[ "$1" == scripts/build/build-execd-sidecars.mjs ]]; then
    printf 'stage-start\\n' >>"$LOG_DIR/events"
    sleep 0.1
    ${failStage ? 'return 23' : 'touch "$LOG_DIR/ready"'}
    printf 'stage-ready\\n' >>"$LOG_DIR/events"
  else
    printf 'faults\\n' >>"$LOG_DIR/events"
    [ -e "$LOG_DIR/ready" ]
  fi
}
cargo() {
  printf 'cargo\\n' >>"$LOG_DIR/events"
  [ -e "$LOG_DIR/ready" ]
}
${functions}
${gates}
wait
`,
    });
    assert.equal(result.status, 0, result.stderr);
    return {
      events: readFileSync(join(root, 'events'), 'utf8').trim().split('\n'),
      results: Object.fromEntries(['native-inputs', 'tauri-rust', 'reliability-faults']
        .map((name) => [name, readFileSync(join(root, `${name}.rc`), 'utf8').trim().split(' ')[0]])),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('parallel native gates stage sidecars once before invoking Cargo or fault suites', () => {
  const { events, results } = nativePrerequisiteFixture(false);
  assert.deepEqual(events.slice(0, 2), ['stage-start', 'stage-ready']);
  assert.equal(events.filter((event) => event === 'stage-start').length, 1);
  assert.equal(events.filter((event) => event === 'cargo').length, 3);
  assert.equal(events.filter((event) => event === 'faults').length, 1);
  assert.deepEqual(results, { 'native-inputs': '0', 'tauri-rust': '0', 'reliability-faults': '0' });
});

test('failed native staging blocks both dependent gates without launching their commands', () => {
  const { events, results } = nativePrerequisiteFixture(true);
  assert.deepEqual(events, ['stage-start']);
  assert.deepEqual(results, { 'native-inputs': '1', 'tauri-rust': '1', 'reliability-faults': '1' });
});

test('native prerequisite selection follows dependents and permits explicit staging', () => {
  const selected = runner.match(/^selected\(\) \{[\s\S]*?^\}/mu)?.[0];
  assert.ok(selected);
  const result = spawnSync('bash', [], {
    encoding: 'utf8', timeout: 10_000,
    input: `set -uo pipefail
${selected}
SKIP=""
ONLY=",desktop-ui,"; selected native-inputs && exit 1
ONLY=",native-inputs,"; selected native-inputs || exit 2
ONLY=",tauri-clippy,"; selected native-inputs || exit 3
SKIP=",native-inputs,"; selected native-inputs || exit 4
ONLY=""; SKIP=",tauri-rust,reliability-faults,"; selected native-inputs && exit 5
exit 0
`,
  });
  assert.equal(result.status, 0, result.stderr);
});
