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
const names = ['api', 'core', 'desktop-e2e', 'desktop-rust', 'desktop-ui', 'engine', 'runtime-diagnostics', 'studio'];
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
  test(`${name} runs on pull requests without duplicate push triggers`, () => {
    assert.ok(Object.hasOwn(workflows[name].on, 'pull_request'), `${name} must handle pull_request`);
    assert.equal(Object.hasOwn(workflows[name].on, 'push'), false, `${name} must not duplicate runs on push`);
    const filters = workflows[name].on.pull_request ?? {};
    for (const filter of ['paths', 'paths-ignore', 'branches', 'branches-ignore', 'tags', 'tags-ignore']) {
      assert.equal(Object.hasOwn(filters, filter), false, `${name}.pull_request must not filter ${filter}`);
    }
  });
}

for (const name of ['desktop-rust', 'engine', 'runtime-diagnostics']) {
  test(`${name} Clippy checks the committed dependency graph`, () => {
    const checks = commands(name, 'clippy');
    assert.ok(checks.length > 0, `${name} must run Clippy`);
    for (const command of checks) {
      assert.ok(cargoArgs(command).includes('--locked'), `--locked must precede rustc flags: ${command}`);
    }
  });

  test(`${name} Cargo cache key is scoped to repository, arch, toolchain, and lockfile`, () => {
    const workflowSteps = steps(name);
    const toolchain = workflowSteps.find((step) => /^dtolnay\/rust-toolchain@/.test(step.uses ?? ''));
    assert.ok(toolchain?.id, `${name} rust-toolchain step must declare an id for cachekey output`);
    const cache = workflowSteps.find((step) => /^actions\/cache@/.test(step.uses ?? '')
      && String(step.with?.path ?? '').includes('target'));
    assert.ok(cache, `${name} must cache its Cargo target directory`);
    const key = String(cache.with?.key ?? '');
    for (const token of [
      'github.repository',
      'runner.os',
      'runner.arch',
      `steps.${toolchain.id}.outputs.cachekey`,
      'Cargo.lock',
    ]) {
      assert.ok(key.includes(token), `${name} Cargo cache key must include ${token}: ${key}`);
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

test('desktop-rust caches both native targets and invalidates on workspace manifests', () => {
  const workflowSteps = steps('desktop-rust');
  const cache = workflowSteps.find((step) => /^actions\/cache@/.test(step.uses ?? ''));
  assert.ok(cache, 'desktop-rust must configure actions/cache');
  const paths = String(cache.with?.path ?? '');
  assert.ok(paths.includes('apps/desktop/src-tauri/target'), 'cache desktop target');
  assert.ok(paths.includes('packages/engine/target'), 'cache staged audio engine target');
  const key = String(cache.with?.key ?? '');
  for (const input of [
    'apps/desktop/src-tauri/build.rs',
    'apps/desktop/src-tauri/crates/**/Cargo.toml',
    'packages/engine/Cargo.lock',
  ]) {
    assert.ok(key.includes(input), `desktop-rust cache key must hash ${input}`);
  }
  const brew = workflowSteps.find((step) => /\bbrew\s+install\b/.test(String(step.run ?? '')));
  assert.equal(String(brew?.env?.HOMEBREW_NO_AUTO_UPDATE ?? ''), '1',
    'disable Homebrew auto-update in CI');
});

for (const name of ['core', 'desktop-e2e', 'desktop-ui', 'studio']) {
  test(`${name} does not claim to validate a clean checkout with bare git diff`, () => {
    const lines = steps(name).flatMap((step) => String(step.run ?? '').split(/\r?\n|&&|\|\||;/));
    assert.ok(!lines.some((line) => /^\s*git\s+diff\s+--check\s*(?:#.*)?$/.test(line)),
      'git diff --check needs revision arguments to inspect a checked-out change');
  });
}

test('desktop-e2e preserves every shard report and failure trace', () => {
  const job = workflows['desktop-e2e'].jobs['desktop-e2e'];
  assert.deepEqual(job.strategy.matrix.shard, [1, 2, 3, 4]);
  assert.equal(job.strategy['fail-fast'], false);
  const run = job.steps.find((step) => String(step.run ?? '').includes('npm run test:e2e --'));
  assert.match(run.run, /--shard=\$\{\{ matrix\.shard \}\}\/4/);
  const upload = job.steps.find((step) => String(step.uses ?? '').startsWith('actions/upload-artifact@'));
  assert.match(upload.with.name, /\$\{\{ matrix\.shard \}\}/);
  assert.equal(upload.if, '${{ !cancelled() }}');
  const paths = upload.with.path.trim().split(/\s+/);
  assert.ok(paths.includes('apps/desktop/playwright-report/'));
  assert.ok(paths.includes('apps/desktop/test-results/'));
  const config = readFileSync(new URL('../../apps/desktop/playwright.config.ts', import.meta.url), 'utf8');
  assert.match(config, /reporter: process\.env\.CI\s*\? \[\['html', \{ outputFolder: 'playwright-report'/);
});

function modelProvision() {
  const engineSteps = steps('engine');
  const index = engineSteps.findIndex((step) => /\bcurl\b/.test(String(step.run ?? ''))
    && /silero_vad\.onnx/.test(String(step.run ?? '')));
  assert.ok(index >= 0, 'engine must download its Silero model');
  const step = engineSteps[index];
  const job = Object.values(workflows.engine.jobs).find((candidate) => candidate.steps?.includes(step));
  const env = { ...workflows.engine.env, ...job?.env, ...step.env };
  const script = step.run.replace(/\$\{?([A-Z_][A-Z0-9_]*)\}?/g, (original, key) => env[key] ?? original);
  return { engineSteps, index, step, script, env };
}

test('engine caches the exact model that its detector tests resolve', () => {
  const { engineSteps, index, script, env } = modelProvision();
  const cache = steps('engine').find((step) => /^actions\/cache@/.test(step.uses ?? '')
    && String(step.with?.path ?? '').trim() === '~/.exec/models/silero_vad.onnx');
  assert.ok(cache, 'cache only the Silero model file');
  assert.ok(engineSteps.indexOf(cache) < index, 'restore the cache before provisioning');
  const digest = script.match(/\b[a-f\d]{64}\b/i)?.[0];
  assert.ok(digest, 'the model needs a pinned digest');
  const key = String(cache.with.key ?? '').replace(/\$\{\{\s*env\.([A-Z_][A-Z0-9_]*)\s*\}\}/g,
    (_expression, name) => env[name] ?? '');
  assert.ok(key.includes(digest), 'changing the model must invalidate its cache');
});

test('engine downloads a checksum-pinned immutable model with bounded curl', () => {
  const { script } = modelProvision();
  const urls = script.match(/https:\/\/[^\s'"\\]+/g) ?? [];
  assert.ok(urls.some((url) => /\/[a-f\d]{40}\//i.test(url) && /silero_vad\.onnx$/.test(url)),
    'pin the model URL to an immutable Git commit');
  assert.match(script, /\b[a-f\d]{64}\b/i, 'pin the model SHA-256 digest');
  assert.match(script, /\b(?:sha256sum\s+(?:--check|-c)|shasum\s+-a\s+256\s+(?:--check|-c))\b/,
    'verify the model contents, including restored cache entries');
  const curl = script.replace(/\\\r?\n/g, ' ').split(/\r?\n/).find((line) => /\bcurl\b/.test(line));
  assert.match(curl, /(?:--fail(?:-with-body)?\b|\s-[A-Za-z]*f[A-Za-z]*\b)/, 'HTTP failures must fail the download');
  assert.match(curl, /--connect-timeout\s+[1-9]\d*\b/, 'bound connection establishment');
  assert.match(curl, /--max-time\s+[1-9]\d*\b/, 'bound total download time');
  assert.match(curl, /--retry\s+\d+\b/, 'make the retry budget explicit');
});

test('engine provisions its model before tests and fails closed', () => {
  const { engineSteps, index, step, script } = modelProvision();
  assert.match(script, /(?:^|\n)\s*set\s+-euo\s+pipefail\b/, 'provisioning must stop on failure');
  assert.ok(!step['continue-on-error'], 'model download failures must fail CI');
  assert.doesNotMatch(script, /\|\|\s*(?:true|:)(?:\s|$)/, 'do not suppress download or checksum failures');
  const testIndex = engineSteps.findIndex((candidate) => /\bcargo\s+test\b/.test(String(candidate.run ?? '')));
  assert.ok(testIndex > index, 'provision the model before running detector tests');
});

// Execute the workflow's real Bash against isolated files and network-free tools.
const modelContents = 'verified model fixture';
const fixtureSHA = createHash('sha256').update(modelContents).digest('hex');
const curlFixture = `
const fs = require('node:fs');
fs.appendFileSync(process.env.FIXTURE_LOG, 'download\\n');
if (process.env.FIXTURE_HTTP_FAILURE) process.exit(22);
const args = process.argv.slice(2);
const outputIndex = args.findIndex((arg) => arg === '--output' || arg === '-o');
if (outputIndex < 0 || !args[outputIndex + 1]) process.exit(2);
fs.writeFileSync(args[outputIndex + 1], process.env.FIXTURE_BAD_DOWNLOAD ? 'corrupt model' : process.env.FIXTURE_CONTENTS);
`;
const checksumFixture = `
const fs = require('node:fs');
const { createHash } = require('node:crypto');
fs.appendFileSync(process.env.FIXTURE_LOG, 'verify\\n');
if (!process.argv.some((arg) => arg === '-c' || arg === '--check')) process.exit(2);
for (const line of fs.readFileSync(0, 'utf8').trim().split('\\n')) {
  const entry = /^([a-f0-9]{64})[ \\t]+\\*?(.+)$/.exec(line);
  if (!entry || !fs.existsSync(entry[2])) process.exit(1);
  if (createHash('sha256').update(fs.readFileSync(entry[2])).digest('hex') !== entry[1]) process.exit(1);
}
`;

function runModelProvision(t, { cached, httpFailure = false, badDownload = false } = {}) {
  const { step, env } = modelProvision();
  const root = mkdtempSync(join(tmpdir(), 'exec-ci-model-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  const model = join(root, '.exec/models/silero_vad.onnx');
  const script = join(root, 'provision.sh');
  const log = join(root, 'calls.log');
  mkdirSync(bin);
  mkdirSync(join(root, '.exec/models'), { recursive: true });
  if (cached !== undefined) writeFileSync(model, cached);
  writeFileSync(log, '');
  writeFileSync(script, step.run);
  for (const [name, body] of [['curl', curlFixture], ['sha256sum', checksumFixture]]) {
    writeFileSync(join(bin, name), `#!/usr/bin/env node\n${body}`, { mode: 0o755 });
  }
  const fixtureEnv = Object.fromEntries(Object.entries(env).map(([key, value]) =>
    [key, /^[a-f\d]{64}$/i.test(String(value)) ? fixtureSHA : String(value)]));
  const result = spawnSync('bash', [script], {
    cwd: root,
    env: { ...process.env, ...fixtureEnv, HOME: root, PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`,
      FIXTURE_LOG: log, FIXTURE_CONTENTS: modelContents,
      FIXTURE_HTTP_FAILURE: httpFailure ? '1' : '', FIXTURE_BAD_DOWNLOAD: badDownload ? '1' : '' },
    encoding: 'utf8',
    // Match verifier fixture budgets while parallel gates compete for startup.
    timeout: 30_000,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null, 'provisioning must terminate without a timeout or signal');
  return { result, model, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) };
}

test('engine verifies a restored model without downloading it again', (t) => {
  const { result, model, calls } = runModelProvision(t, { cached: modelContents });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, ['verify']);
  assert.equal(readFileSync(model, 'utf8'), modelContents);
});

test('engine rejects a corrupt restored model', (t) => {
  const { result, calls } = runModelProvision(t, { cached: 'corrupt cached model' });
  assert.notEqual(result.status, 0, 'a corrupt cached model must fail CI');
  assert.deepEqual(calls, ['verify']);
});

test('engine installs a downloaded model only after checksum verification', (t) => {
  const { result, model, calls } = runModelProvision(t);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(calls[0], 'download');
  assert.ok(calls.slice(1).includes('verify'));
  assert.equal(readFileSync(model, 'utf8'), modelContents);
});

for (const failure of ['httpFailure', 'badDownload']) {
  test(`engine fails closed on ${failure} without installing the model`, (t) => {
    const { result, model, calls } = runModelProvision(t, { [failure]: true });
    assert.notEqual(result.status, 0, 'a failed download must fail CI');
    assert.equal(calls[0], 'download');
    if (failure === 'badDownload') assert.ok(calls.includes('verify'));
    assert.equal(existsSync(model), false, 'an unverified model must never become the installed model');
  });
}
