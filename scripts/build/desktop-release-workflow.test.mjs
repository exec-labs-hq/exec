import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { parse } = require('yaml');
const root = fileURLToPath(new URL('../../', import.meta.url));
const workflow = parse(await readFile(path.join(root, '.github/workflows/desktop-release.yml'), 'utf8'));
const job = workflow.jobs['signed-macos-package'];
const buildIndex = job.steps.findIndex((step) => step.name === 'Build, sign, notarize, and verify this macOS architecture');
const buildStep = job.steps[buildIndex];
assert.ok(buildStep?.run, 'The signed package build must be a runnable workflow step.');

test('release staging requires signing throughout the macOS job', () => {
  assert.equal(String(job.env.EXEC_REQUIRE_SIGNING), '1');
  for (const step of job.steps) {
    if (step.env?.EXEC_REQUIRE_SIGNING !== undefined) {
      assert.equal(String(step.env.EXEC_REQUIRE_SIGNING), '1');
    }
  }
});

for (const { architecture } of job.strategy.matrix.include) {
test(`${architecture} verifies both packages before artifacts are copied or uploaded`, async () => {
  const outcome = await executeBuild('', architecture);
  assert.equal(outcome.status, 0, outcome.stderr);
  const daemon = outcome.calls.findIndex((call) => call.name === 'node'
    && call.args[0] === 'scripts/build/verify-execd-package.mjs');
  const notices = outcome.calls.findIndex((call) => call.name === 'node'
    && call.args[0] === 'scripts/build/verify-exec-notify-package.mjs');
  const copy = outcome.calls.findIndex((call) => call.name === 'ditto');
  assert.ok(daemon >= 0 && notices >= 0 && copy > daemon && copy > notices,
    'Both executable package verifiers must run before artifact staging.');
  assert.ok(outcome.calls[daemon].args.includes('--require-signature'));
  for (const index of [daemon, notices]) {
    assert.deepEqual(outcome.calls[index].args.slice(1, 5),
      ['--app', '/fixture/Exec.app', '--architecture', architecture]);
  }
  assert.ok(outcome.calls.every((call) => call.signing === '1'));
  const artifact = job.steps.findIndex((step) => step.uses?.startsWith('actions/upload-artifact@'));
  const release = job.steps.findIndex((step) => step.run?.includes('gh release upload'));
  assert.ok(artifact > buildIndex && release > buildIndex);
  assert.ok(!buildStep['continue-on-error']);
});
}

for (const verifier of ['verify-execd-package.mjs', 'verify-exec-notify-package.mjs']) {
  test(`a failing ${verifier} stops release artifact staging`, async () => {
    const outcome = await executeBuild(verifier);
    assert.equal(outcome.status, 42, outcome.stderr);
    assert.ok(!outcome.calls.some((call) => call.name === 'ditto'),
      'Failed package verification must never stage an uploadable artifact.');
    assert.ok(!outcome.calls.some((call) => call.name === 'node'
      && call.args[0] === 'scripts/build/verify-desktop-fatal-evidence.mjs'));
  });
}

async function executeBuild(failingVerifier = '', architecture = 'arm64') {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'exec-release-workflow-'));
  const target = path.basename(temporary);
  const log = path.join(temporary, 'calls.jsonl');
  const stub = path.join(temporary, 'command');
  // Execute the actual parsed workflow script. Command stubs replace builds,
  // signing, application execution, and publication with a bounded event log.
  const source = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const name = path.basename(process.argv[1]);
const args = process.argv.slice(2);
fs.appendFileSync(process.env.COMMAND_LOG, JSON.stringify({name, args,
  signing: process.env.EXEC_REQUIRE_SIGNING}) + '\\n');
if (name === 'find') {
  console.log(args[0].endsWith('/macos') ? '/fixture/Exec.app'
    : args[0].endsWith('/dmg') ? '/fixture/Exec.dmg' : '/fixture/Exec.dSYM');
} else if (name === 'plutil') console.log('Exec');
else if (name === 'dwarfdump' || name === 'comm') console.log('UUID: fixture (arm64) Exec');
else if (name === 'node' && args[0].endsWith('/' + process.env.FAIL_VERIFIER)) {
  process.exit(42);
}
`;
  try {
    await writeFile(stub, source, { mode: 0o755 });
    for (const command of ['npm', 'find', 'node', 'codesign', 'xcrun', 'plutil',
      'dwarfdump', 'comm', 'mkdir', 'ditto']) {
      await symlink(stub, path.join(temporary, command));
    }
    const script = path.join(temporary, 'build.bash');
    await writeFile(script, buildStep.run);
    const outcome = spawnSync('/bin/bash', [script], {
      cwd: temporary,
      timeout: 15000,
      encoding: 'utf8',
      env: { PATH: `${temporary}:/usr/bin:/bin`, TARGET: target, ARCHITECTURE: architecture,
        RELEASE_TAG: 'fixture', COMMAND_LOG: log, FAIL_VERIFIER: failingVerifier,
        EXEC_REQUIRE_SIGNING: String(job.env.EXEC_REQUIRE_SIGNING ?? '') },
    });
    assert.ifError(outcome.error);
    const calls = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    return { status: outcome.status, stderr: outcome.stderr, calls };
  } finally {
    await rm(temporary, { recursive: true, force: true });
    for (const kind of ['app', 'dsym']) {
      await rm(`/tmp/exec-${kind}-${target}-uuids`, { force: true });
    }
  }
}
