import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const runner = readFileSync(new URL('./agent-verify', import.meta.url), 'utf8');
const command = runner.match(/^gate tauri-rust\s+in_dir apps\/desktop\/src-tauri '([^']+)'$/mu)?.[1];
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
  const focused = runner.match(/^\s*gate tauri-clippy\s+in_dir apps\/desktop\/src-tauri '([^']+)'$/mu)?.[1];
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
