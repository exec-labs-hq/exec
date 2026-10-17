import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { parse } = require('yaml');
const names = ['api', 'core', 'desktop-rust', 'desktop-ui', 'studio'];
const workflows = Object.fromEntries(names.map((name) => [name,
  parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8')),
]));

function steps(name) {
  return Object.values(workflows[name].jobs).flatMap((job) => job.steps ?? []);
}

function commands(name, subcommand) {
  return steps(name).flatMap((step) => String(step.run ?? '').replace(/\\\r?\n/g, ' ')
    .split(/\r?\n/).filter((line) => new RegExp(`^\\s*cargo\\s+${subcommand}\\b`).test(line)));
}

function words(command) {
  return (command.match(/'[^']*'|"[^"]*"|\S+/g) ?? [])
    .map((word) => word.replace(/^(['"])(.*)\1$/, '$2'));
}

function cargoArgs(command) {
  const args = words(command).slice(2);
  const separator = args.indexOf('--');
  return separator < 0 ? args : args.slice(0, separator);
}

for (const name of names) {
  test(`${name} runs on pull requests and manual dispatch without duplicate push runs`, () => {
    assert.equal(Object.hasOwn(workflows[name].on, 'push'), false, 'push duplicates the PR checks');
    for (const event of ['pull_request', 'workflow_dispatch']) {
      assert.ok(Object.hasOwn(workflows[name].on, event), `${name} must handle ${event}`);
      const filters = workflows[name].on[event] ?? {};
      for (const filter of ['paths', 'paths-ignore', 'branches', 'branches-ignore', 'tags', 'tags-ignore']) {
        assert.equal(Object.hasOwn(filters, filter), false, `${name}.${event} must not filter ${filter}`);
      }
    }
  });
}

for (const name of ['desktop-rust']) {
  test(`${name} Clippy checks the committed dependency graph`, () => {
    const checks = commands(name, 'clippy');
    assert.ok(checks.length > 0, `${name} must run Clippy`);
    for (const command of checks) {
      assert.ok(cargoArgs(command).includes('--locked'), `--locked must precede rustc flags: ${command}`);
    }
  });
}

for (const subcommand of ['clippy', 'test']) {
  test(`desktop workspace ${subcommand} covers the remote harness`, () => {
    const workspaceChecks = commands('desktop-rust', subcommand)
      .filter((command) => cargoArgs(command).includes('--workspace'));
    assert.ok(workspaceChecks.length > 0, `desktop must ${subcommand} every workspace member`);
    for (const command of workspaceChecks) {
      const args = cargoArgs(command);
      const features = args.flatMap((arg, index) => arg === '--features' ? [args[index + 1] ?? '']
        : arg.startsWith('--features=') ? [arg.slice('--features='.length)] : []);
      assert.ok(features.some((value) => value.split(/[,\s]+/).includes('exec-daemon/remote-test-harness')),
        `${subcommand} must enable exec-daemon/remote-test-harness`);
    }
  });
}

test('desktop-rust disables Homebrew auto-update', () => {
  const workflowSteps = steps('desktop-rust');
  const brew = workflowSteps.find((step) => /\bbrew\s+install\b/.test(String(step.run ?? '')));
  assert.equal(String(brew?.env?.HOMEBREW_NO_AUTO_UPDATE ?? ''), '1',
    'disable Homebrew auto-update in CI');
});

for (const name of ['core', 'desktop-ui', 'studio']) {
  test(`${name} does not claim to validate a clean checkout with bare git diff`, () => {
    const lines = steps(name).flatMap((step) => String(step.run ?? '').split(/\r?\n|&&|\|\||;/));
    assert.ok(!lines.some((line) => /^\s*git\s+diff\s+--check\s*(?:#.*)?$/.test(line)),
      'git diff --check needs revision arguments to inspect a checked-out change');
  });
}

test('protected branches ruleset matches every core CI job context', () => {
  const ruleset = JSON.parse(
    readFileSync(new URL('../../.github/rulesets/protected-branches.json', import.meta.url), 'utf8'),
  );
  assert.equal(ruleset.enforcement, 'active');
  assert.deepEqual(ruleset.conditions.ref_name.include, [
    '~DEFAULT_BRANCH',
    'refs/heads/main',
    'refs/heads/dev',
  ]);
  const ruleTypes = new Set(ruleset.rules.map((rule) => rule.type));
  for (const required of ['deletion', 'non_fast_forward', 'required_linear_history', 'pull_request', 'required_status_checks']) {
    assert.ok(ruleTypes.has(required), `ruleset must include ${required}`);
  }
  const statusRule = ruleset.rules.find((rule) => rule.type === 'required_status_checks');
  const contexts = new Set(statusRule.parameters.required_status_checks.map((check) => check.context));
  const jobNames = names.flatMap((name) => Object.values(workflows[name].jobs).map((job) => job.name));
  assert.deepEqual(contexts, new Set(jobNames));
});
