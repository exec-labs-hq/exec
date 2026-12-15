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
const coreNames = ['api', 'core', 'desktop-rust', 'desktop-ui', 'studio'];
const names = ['api', 'core', 'desktop-e2e', 'desktop-rust', 'desktop-ui', 'studio', 'voice-audio'];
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

const cacheWarmers = new Set(['desktop-rust', 'voice-audio']);

for (const name of names) {
  test(`${name} runs on pull requests and manual dispatch without duplicate push runs`, () => {
    // Only the Rust workflows run on `main`, to save the caches that pull requests restore.
    if (cacheWarmers.has(name)) {
      assert.deepEqual(workflows[name].on.push, { branches: ['main'] });
    } else {
      assert.equal(Object.hasOwn(workflows[name].on, 'push'), false, 'push duplicates the PR checks');
    }
    for (const event of ['pull_request', 'workflow_dispatch']) {
      assert.ok(Object.hasOwn(workflows[name].on, event), `${name} must handle ${event}`);
      const filters = workflows[name].on[event] ?? {};
      for (const filter of ['paths', 'paths-ignore', 'branches', 'branches-ignore', 'tags', 'tags-ignore']) {
        assert.equal(Object.hasOwn(filters, filter), false, `${name}.${event} must not filter ${filter}`);
      }
    }
  });
}

for (const name of ['desktop-rust', 'voice-audio']) {
  test(`${name} Clippy checks the committed dependency graph`, () => {
    const checks = commands(name, 'clippy');
    assert.ok(checks.length > 0, `${name} must run Clippy`);
    for (const command of checks) {
      assert.ok(cargoArgs(command).includes('--locked'), `--locked must precede rustc flags: ${command}`);
    }
  });
}

function cargoSection(toml, header) {
  return toml.split(/^(?=\[)/mu).find((section) =>
    section.startsWith(`${header}\n`) || section.startsWith(`${header}\r\n`)) ?? '';
}

function desktopWorkspacePackages() {
  const tauriDir = new URL('../../apps/desktop/src-tauri/', import.meta.url);
  const rootToml = readFileSync(new URL('Cargo.toml', tauriDir), 'utf8');
  const rootName = cargoSection(rootToml, '[package]').match(/^name\s*=\s*"([^"]+)"/mu)?.[1];
  assert.ok(rootName, 'missing [package].name in apps/desktop/src-tauri/Cargo.toml');
  const membersBlock = cargoSection(rootToml, '[workspace]').match(/^members\s*=\s*\[([\s\S]*?)\]/mu)?.[1];
  assert.ok(membersBlock, 'missing [workspace].members in apps/desktop/src-tauri/Cargo.toml');
  const memberDirs = [...membersBlock.matchAll(/"([^"]+)"/gu)].map((match) => match[1]);
  const memberNames = memberDirs.map((memberDir) => {
    const memberToml = readFileSync(new URL(`${memberDir}/Cargo.toml`, tauriDir), 'utf8');
    const name = cargoSection(memberToml, '[package]').match(/^name\s*=\s*"([^"]+)"/mu)?.[1];
    assert.ok(name, `missing [package].name in ${memberDir}/Cargo.toml`);
    return name;
  });
  return [rootName, ...memberNames];
}

function optionValues(args, longFlag, shortFlag = null) {
  return args.flatMap((arg, index) => {
    if (arg === longFlag || (shortFlag && arg === shortFlag)) return [args[index + 1] ?? ''];
    if (arg.startsWith(`${longFlag}=`)) return [arg.slice(longFlag.length + 1)];
    if (shortFlag && arg.startsWith(`${shortFlag}=`)) return [arg.slice(shortFlag.length + 1)];
    return [];
  });
}

function cargoFeatures(args) {
  return optionValues(args, '--features').flatMap((value) => value.split(/[,\s]+/).filter(Boolean));
}

test('desktop workspace clippy covers the remote harness', () => {
  const workspaceChecks = commands('desktop-rust', 'clippy')
    .filter((command) => cargoArgs(command).includes('--workspace'));
  assert.ok(workspaceChecks.length > 0, 'desktop must clippy every workspace member');
  for (const command of workspaceChecks) {
    const args = cargoArgs(command);
    assert.ok(args.includes('--locked'), `--locked must precede rustc flags: ${command}`);
    assert.ok(cargoFeatures(args).includes('exec-daemon/remote-test-harness'),
      'clippy must enable exec-daemon/remote-test-harness');
  }
});

test('desktop-rust tests every workspace package once with locked dependencies and remote harness', () => {
  const workspacePackages = desktopWorkspacePackages();
  assert.equal(workspacePackages.length, 11);
  // A `--no-run` step only compiles, so the test run that follows is what counts.
  const testCommands = commands('desktop-rust', 'test').filter((command) => !/\s--no-run(?:\s|$)/u.test(command));
  assert.ok(testCommands.length > 0, 'desktop-rust must run cargo test');
  const counts = new Map(workspacePackages.map((pkg) => [pkg, 0]));
  let daemonHarnessTested = false;
  const forbiddenTargetFilters = ['--lib', '--bins', '--bin', '--tests', '--test', '--examples', '--example', '--benches', '--bench', '--doc'];
  for (const command of testCommands) {
    // Standalone runtime crates live outside the desktop workspace.
    if (/packages\/runtime-(?:logging|metrics)\/Cargo\.toml/u.test(command)) {
      assert.ok(command.includes('--locked'), `--locked is required: ${command}`);
      continue;
    }
    const args = cargoArgs(command);
    assert.ok(args.includes('--locked'), `--locked must precede test binary flags: ${command}`);
    for (const flag of forbiddenTargetFilters) {
      assert.equal(args.includes(flag), false,
        `do not narrow targets with ${flag} in CI cargo test (keeps doc-tests active): ${command}`);
    }
    const selected = args.includes('--workspace')
      ? workspacePackages
      : optionValues(args, '--package', '-p');
    assert.ok(selected.length > 0, `cargo test must select --workspace or explicit -p packages: ${command}`);
    for (const pkg of selected) {
      assert.ok(counts.has(pkg), `unknown workspace package "${pkg}" in: ${command}`);
      counts.set(pkg, (counts.get(pkg) ?? 0) + 1);
    }
    if (selected.includes('exec-daemon')) {
      assert.ok(cargoFeatures(args).includes('exec-daemon/remote-test-harness'),
        `cargo test covering exec-daemon must enable exec-daemon/remote-test-harness: ${command}`);
      daemonHarnessTested = true;
    }
  }
  assert.equal(daemonHarnessTested, true, 'exec-daemon must be tested with remote-test-harness');
  for (const [pkg, count] of counts) {
    assert.equal(count, 1, `workspace package "${pkg}" must be tested once across desktop-rust jobs (saw ${count})`);
  }
});

test('desktop-rust and voice-audio disable Homebrew auto-update on every brew install step', () => {
  for (const workflowName of ['desktop-rust', 'voice-audio']) {
    const brewSteps = steps(workflowName).filter((step) => /\bbrew\s+install\b/.test(String(step.run ?? '')));
    assert.ok(brewSteps.length > 0, `expected at least one brew install step in ${workflowName}`);
    for (const step of brewSteps) {
      assert.equal(String(step.env?.HOMEBREW_NO_AUTO_UPDATE ?? ''), '1',
        `disable Homebrew auto-update in ${workflowName} CI step "${step.name ?? step.run}"`);
    }
  }
});

test('TAURI_CONFIG matches across desktop-rust CI jobs, agent-verify, and pre-commit hooks', async () => {
  const { CHECKS } = await import('../hooks/checks.mjs');
  const hookClippy = CHECKS.find((entry) => entry.id === 'desktop-rust-clippy');
  assert.ok(hookClippy?.env?.TAURI_CONFIG, 'desktop-rust-clippy hook must define TAURI_CONFIG');
  const expected = JSON.parse(hookClippy.env.TAURI_CONFIG);

  const runner = readFileSync(new URL('./agent-verify', import.meta.url), 'utf8');
  const verifyConfig = runner.match(/TAURI_CONFIG='([^']+)'/u)?.[1];
  assert.ok(verifyConfig, 'agent-verify without_packaging_inputs must define TAURI_CONFIG');
  assert.deepEqual(JSON.parse(verifyConfig), expected);

  for (const jobId of ['rust-lint-and-domain-tests', 'rust-host-daemon-tests']) {
    const jobConfig = workflows['desktop-rust'].jobs[jobId]?.env?.TAURI_CONFIG;
    assert.ok(jobConfig, `desktop-rust.${jobId} must define TAURI_CONFIG`);
    assert.deepEqual(JSON.parse(jobConfig), expected, `desktop-rust.${jobId} TAURI_CONFIG drifted`);
  }
  const voiceHostConfig = workflows['voice-audio'].jobs['voice-host-tests']?.env?.TAURI_CONFIG;
  assert.ok(voiceHostConfig, 'voice-audio.voice-host-tests must define TAURI_CONFIG');
  assert.deepEqual(JSON.parse(voiceHostConfig), expected, 'voice-audio.voice-host-tests TAURI_CONFIG drifted');
});

for (const name of ['core', 'desktop-e2e', 'desktop-ui', 'studio']) {
  test(`${name} does not claim to validate a clean checkout with bare git diff`, () => {
    const lines = steps(name).flatMap((step) => String(step.run ?? '').split(/\r?\n|&&|\|\||;/));
    assert.ok(!lines.some((line) => /^\s*git\s+diff\s+--check\s*(?:#.*)?$/.test(line)),
      'git diff --check needs revision arguments to inspect a checked-out change');
  });
}

test('desktop-e2e shards run on Linux with isolated ports', () => {
  const job = workflows['desktop-e2e'].jobs['desktop-e2e'];
  assert.equal(job['runs-on'], 'ubuntu-24.04');
  assert.equal(job.if, undefined);
  assert.deepEqual(job.strategy.matrix.shard, [1, 2, 3, 4]);
  assert.equal(job.strategy['fail-fast'], false);
  assert.equal(job.env?.EXEC_E2E_PORT, '427${{ matrix.shard }}');
  for (const script of ['typecheck:e2e', 'lint:e2e', 'test:e2e:contracts']) {
    const check = job.steps.find((step) => step.run === `npm run ${script}`);
    assert.equal(check?.if, 'matrix.shard == 1', `${script} is shard-independent and must run once`);
  }
  const run = job.steps.find((step) => String(step.run ?? '').includes('npm run test:e2e --'));
  assert.match(run.run, /--shard=\$\{\{ matrix\.shard \}\}\/4/);
  const config = readFileSync(new URL('../../apps/desktop/playwright.config.ts', import.meta.url), 'utf8');
  assert.match(config, /reporter: process\.env\.CI\s*\? \[\['html', \{ outputFolder: 'playwright-report'/);
});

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
  // Gated jobs (macOS or change-filtered Linux like Studio) are required through their workflow's Linux `gate`,
  // never directly: a skipped job does not report under the name a ruleset knows. `changes` only feeds the gate.
  const jobNames = coreNames.flatMap((name) => Object.entries(workflows[name].jobs)
    .filter(([id, job]) => job.if !== "${{ needs.changes.outputs.run == 'true' }}" && id !== 'changes').map(([, job]) => job.name));
  assert.deepEqual(contexts, new Set(jobNames));
});


test('desktop Rust sidecar CI stages the native runtime without Linux release inputs', () => {
  const jobSteps = workflows['desktop-rust'].jobs['rust-sidecars'].steps;
  const commands = jobSteps.flatMap((step) => String(step.run ?? '').trim().split(/\r?\n\s*/u));
  const staging = commands.filter((command) => command.startsWith('npm --prefix ../ run prepare-execd-'));
  assert.deepEqual(staging, ['npm --prefix ../ run prepare-execd-runtime']);
});

test('native CI prepares the real Studio host, motion3d-v1 component, and exec-media before host tests', () => {
  const jobSteps = workflows['desktop-rust'].jobs['rust-host-daemon-tests'].steps;
  const prepare = jobSteps.findIndex((step) => step.run === 'npm --prefix ../../../packages/studio run bundle:host');
  const motion3d = jobSteps.findIndex((step) => step.run === 'node packages/editor/scripts/build-motion3d-component.mjs --dev-sign' && step['working-directory'] === '.');
  const stageMedia = jobSteps.findIndex((step) => step.run === 'node scripts/build/stage-exec-media.mjs' && step['working-directory'] === '.');
  const swiftMediaTests = jobSteps.findIndex((step) => step.run === 'node scripts/build/test-exec-media.mjs' && step['working-directory'] === '.');
  const tests = jobSteps.findIndex((step) => String(step.run).startsWith('cargo test '));
  assert.ok(prepare >= 0 && prepare < tests, 'compile Studio assets before the four-second readiness window');
  assert.ok(motion3d >= 0 && motion3d < tests, 'build dev-signed motion3d-v1 component before app-native cargo test');
  assert.ok(stageMedia >= 0 && stageMedia < tests, 'stage exec-media.app before app-native cargo test on clean checkouts');
  assert.ok(swiftMediaTests >= 0, 'run Swift exec-media unit tests in desktop-rust CI');
  const config = JSON.parse(readFileSync(new URL('../../apps/desktop/src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  assert.equal(config.build.beforeDevCommand, 'npm run prepare-execd-dev && npm run dev');
  assert.equal(config.build.beforeBuildCommand, 'npm run prepare-execd-bundle && npm run build');
  const studio = JSON.parse(readFileSync(new URL('../../packages/studio/package.json', import.meta.url), 'utf8'));
  assert.equal(studio.scripts.prehost, 'npm run bundle:host');
});

test('desktop-ui CI installs packages/editor dependencies and runs Editor lint, typecheck, vendor, and unit tests', () => {
  const jobSteps = workflows['desktop-ui'].jobs.editor.steps;
  const install = jobSteps.find((step) => String(step.run ?? '').includes('npm --prefix ../../packages/editor ci'));
  assert.ok(install, 'desktop-ui must install packages/editor dependencies');
  const stageMedia = jobSteps.findIndex((step) => step.run === 'node scripts/build/stage-exec-media.mjs' && step['working-directory'] === '.');
  const editorTests = jobSteps.findIndex((step) => step['working-directory'] === 'packages/editor' && step.run === 'npm test');
  assert.ok(stageMedia >= 0 && stageMedia < editorTests, 'desktop-ui must stage exec-media.app before Editor unit tests');
  for (const expected of ['npm run lint', 'npm run typecheck', 'npm run vendor:check', 'npm test']) {
    assert.ok(
      jobSteps.some((step) => step['working-directory'] === 'packages/editor' && step.run === expected),
      `desktop-ui must run "${expected}" in packages/editor`,
    );
  }
});

test('desktop-rust and core CI enforce runtime-metrics and metrics-contract checks', () => {
  const rustLintRuns = workflows['desktop-rust'].jobs['rust-lint-and-domain-tests'].steps.map((step) => String(step.run ?? '')).join('\n');
  for (const expected of [
    'cargo fmt --manifest-path ../../../packages/runtime-metrics/Cargo.toml --all -- --check',
    'cargo clippy --manifest-path ../../../packages/runtime-metrics/Cargo.toml --all-targets --locked -- -D warnings',
    'cargo test --manifest-path ../../../packages/runtime-metrics/Cargo.toml --locked',
  ]) {
    assert.ok(rustLintRuns.includes(expected), `desktop-rust.rust-lint-and-domain-tests must run "${expected}"`);
  }

  const coreMetricsStep = workflows.core.jobs.core.steps.find((step) =>
    step['working-directory'] === '.' && String(step.run ?? '').includes('scripts/metrics/generate.mjs --check'));
  assert.ok(coreMetricsStep, 'core CI must run metrics-contract checks from the repository root');
  for (const expected of [
    'node scripts/metrics/generate.mjs --check',
    'node scripts/metrics/check-adapters.mjs',
    'node --test scripts/metrics/metrics.test.mjs',
  ]) {
    assert.ok(coreMetricsStep.run.includes(expected), `core CI metrics step must run "${expected}"`);
  }
});
