import assert from 'node:assert/strict';
import test from 'node:test';

import { parseTriggerArgs, triggerRelease } from './trigger-release.mjs';

const SAMPLE_SHA = '4f8b92a10c3e77d561829304ab12cd34ef567890';

function createMemoryStdout() {
  let text = '';
  return {
    stream: { write: (chunk) => { text += String(chunk); } },
    read: () => text,
  };
}

function createFakeRunner(overrides = {}) {
  const calls = [];
  const state = {
    authError: null,
    repo: 'exec-org/vox',
    branch: 'main',
    porcelain: '',
    localHead: SAMPLE_SHA,
    remoteHead: SAMPLE_SHA,
    remoteSha: SAMPLE_SHA,
    releases: [
      { tag_name: 'v0.1.0', draft: false, prerelease: false },
      { tag_name: 'v0.1.1', draft: false, prerelease: false },
      { tag_name: 'v0.9.0', draft: true, prerelease: false },
      { tag_name: 'v0.2.0-rc.1', draft: false, prerelease: true },
      { tag_name: 'motion3d-v1', draft: false, prerelease: false },
    ],
    runListJson: JSON.stringify([
      { url: 'https://github.com/exec-org/vox/actions/runs/778899', status: 'queued' },
    ]),
    ...overrides,
  };

  async function runCommand(cmd, args) {
    calls.push([cmd, ...args]);
    const key = `${cmd} ${args.join(' ')}`;
    if (key === 'gh auth status') {
      if (state.authError) throw state.authError;
      return { stdout: 'Logged in to github.com\n', stderr: '' };
    }
    if (key === 'gh repo view --json nameWithOwner --jq .nameWithOwner') {
      return { stdout: `${state.repo}\n`, stderr: '' };
    }
    if (key === 'git rev-parse --abbrev-ref HEAD') {
      return { stdout: `${state.branch}\n`, stderr: '' };
    }
    if (key === 'git status --porcelain') {
      return { stdout: state.porcelain, stderr: '' };
    }
    if (args[0] === 'fetch' && cmd === 'git') {
      return { stdout: '', stderr: '' };
    }
    if (key === 'git rev-parse HEAD') {
      return { stdout: `${state.localHead}\n`, stderr: '' };
    }
    if (cmd === 'git' && args[0] === 'rev-parse' && args[1]?.startsWith('origin/')) {
      return { stdout: `${state.remoteHead}\n`, stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && args[1]?.includes('/commits/')) {
      return { stdout: `${state.remoteSha}\n`, stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && args[1]?.includes('/releases?per_page=100')) {
      return { stdout: JSON.stringify(state.releases), stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'workflow' && args[1] === 'run') {
      return { stdout: '', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'run' && args[1] === 'list') {
      return { stdout: state.runListJson, stderr: '' };
    }
    throw new Error(`Unexpected command in test fixture: ${key}`);
  }

  return { calls, runCommand };
}

test('parseTriggerArgs handles defaults, EXEC_RELEASE_VERSION env, CLI flags, and validation', () => {
  assert.deepEqual(parseTriggerArgs([], {}), {
    workflow: 'desktop-release.yml',
    ref: 'main',
    version: '',
    dryRun: false,
    allowDirty: false,
  });

  assert.deepEqual(parseTriggerArgs([], { EXEC_RELEASE_VERSION: ' v0.3.0 ' }), {
    workflow: 'desktop-release.yml',
    ref: 'main',
    version: '0.3.0',
    dryRun: false,
    allowDirty: false,
  });

  assert.deepEqual(
    parseTriggerArgs(
      ['--workflow', 'custom.yml', '--ref', 'release/0.2', '--version', '0.2.5', '--dry-run', '--allow-dirty'],
      { EXEC_RELEASE_VERSION: '0.1.9' },
    ),
    {
      workflow: 'custom.yml',
      ref: 'release/0.2',
      version: '0.2.5',
      dryRun: true,
      allowDirty: true,
    },
  );

  assert.throws(() => parseTriggerArgs(['--version', '0.2.0-beta.1'], {}), /Invalid release version/);
  assert.throws(() => parseTriggerArgs(['--unknown'], {}), /Unknown trigger-release argument/);
});

test('triggerRelease previews +1 patch bump and dispatches workflow_dispatch without manual version input', async () => {
  const { calls, runCommand } = createFakeRunner();
  const out = createMemoryStdout();
  const options = parseTriggerArgs([], {});

  const result = await triggerRelease(options, { runCommand, stdout: out.stream, cwd: '/repo' });

  assert.deepEqual(result, {
    repo: 'exec-org/vox',
    ref: 'main',
    commitSha: SAMPLE_SHA,
    nextVersion: '0.1.2',
    dispatched: true,
    runUrl: 'https://github.com/exec-org/vox/actions/runs/778899',
  });
  assert.match(out.read(), /Repository: exec-org\/vox/);
  assert.match(out.read(), /Target ref: main \(4f8b92a\)/);
  assert.match(out.read(), /Next release: v0\.1\.2/);
  assert.match(out.read(), /https:\/\/github\.com\/exec-org\/vox\/actions\/runs\/778899/);
  assert.match(out.read(), /Review deployments -> Approve/);
  assert.deepEqual(
    calls.find((c) => c[0] === 'gh' && c[1] === 'workflow'),
    ['gh', 'workflow', 'run', 'desktop-release.yml', '--repo', 'exec-org/vox', '--ref', 'main', '-f', 'publish=true'],
  );
});

test('triggerRelease --dry-run prints plan and never dispatches workflow', async () => {
  const { calls, runCommand } = createFakeRunner({ releases: [] });
  const out = createMemoryStdout();

  const result = await triggerRelease(parseTriggerArgs(['--dry-run'], {}), {
    runCommand,
    stdout: out.stream,
  });

  assert.deepEqual(result, {
    repo: 'exec-org/vox',
    ref: 'main',
    commitSha: SAMPLE_SHA,
    nextVersion: '0.1.0',
    dispatched: false,
    runUrl: null,
  });
  assert.match(out.read(), /Next release: v0\.1\.0/);
  assert.match(out.read(), /Dry run complete; workflow was not dispatched\./);
  assert.equal(calls.some((c) => c[0] === 'gh' && c[1] === 'workflow'), false);
  assert.equal(calls.some((c) => c[0] === 'gh' && c[1] === 'run'), false);
});

test('triggerRelease refuses dirty working tree on target branch unless --allow-dirty is passed', async () => {
  const dirty = createFakeRunner({ porcelain: ' M apps/desktop/package.json\n' });
  const out = createMemoryStdout();

  await assert.rejects(
    triggerRelease(parseTriggerArgs([], {}), { runCommand: dirty.runCommand, stdout: out.stream }),
    /uncommitted changes.*--allow-dirty/,
  );
  assert.equal(dirty.calls.some((c) => c[0] === 'gh' && c[1] === 'workflow'), false);

  const allowed = createFakeRunner({ porcelain: ' M apps/desktop/package.json\n' });
  const bypassed = await triggerRelease(parseTriggerArgs(['--allow-dirty'], {}), {
    runCommand: allowed.runCommand,
    stdout: out.stream,
  });
  assert.equal(bypassed.dispatched, true);
  assert.equal(allowed.calls.some((c) => c[0] === 'git'), false);
});

test('triggerRelease refuses unpushed commits when local main differs from origin/main', async () => {
  const { calls, runCommand } = createFakeRunner({
    localHead: '1111111111111111111111111111111111111111',
    remoteHead: '2222222222222222222222222222222222222222',
  });
  const out = createMemoryStdout();

  await assert.rejects(
    triggerRelease(parseTriggerArgs([], {}), { runCommand, stdout: out.stream }),
    /Local main differs from origin\/main\. Push your commits before running make release\./,
  );
  assert.equal(calls.some((c) => c[0] === 'gh' && c[1] === 'workflow'), false);
});

test('triggerRelease forwards explicit --version input and rejects non-monotonic overrides', async () => {
  const { calls, runCommand } = createFakeRunner();
  const out = createMemoryStdout();

  const result = await triggerRelease(parseTriggerArgs(['--version', '0.2.0'], {}), {
    runCommand,
    stdout: out.stream,
  });
  assert.equal(result.nextVersion, '0.2.0');
  assert.deepEqual(
    calls.find((c) => c[0] === 'gh' && c[1] === 'workflow'),
    ['gh', 'workflow', 'run', 'desktop-release.yml', '--repo', 'exec-org/vox', '--ref', 'main', '-f', 'publish=true', '-f', 'version=0.2.0'],
  );

  const stale = createFakeRunner();
  await assert.rejects(
    triggerRelease(parseTriggerArgs(['--version', '0.1.1'], {}), {
      runCommand: stale.runCommand,
      stdout: out.stream,
    }),
    /0\.1\.1/,
  );
  assert.equal(stale.calls.some((c) => c[0] === 'gh' && c[1] === 'workflow'), false);
});

test('triggerRelease throws actionable error when gh CLI is unauthenticated', async () => {
  const { calls, runCommand } = createFakeRunner({
    authError: new Error('not logged into any GitHub hosts'),
  });
  const out = createMemoryStdout();

  await assert.rejects(
    triggerRelease(parseTriggerArgs([], {}), { runCommand, stdout: out.stream }),
    /GitHub CLI is not authenticated\. Run 'gh auth login' first\./,
  );
  assert.deepEqual(calls, [['gh', 'auth', 'status']]);
});
