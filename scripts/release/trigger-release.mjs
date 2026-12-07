#!/usr/bin/env node
import { execFile as execFileCallback } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';

import { computeNextReleaseVersion, parseStrictReleaseSemver } from './versioning.mjs';

const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SAFE_REF_RE = /^(?!-)[A-Za-z0-9._/-]+$/;
const COMMIT_SHA_RE = /^[0-9a-fA-F]{7,64}$/;

export function defaultRunCommand(cmd, args, { cwd, timeout = 30_000 } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFileCallback(
      cmd,
      args,
      { cwd, timeout, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error) {
          const stderrText = String(stderr ?? '').trim();
          const detail = stderrText || error.message || `exit code ${error.code ?? 'unknown'}`;
          const wrapped = new Error(`${cmd} ${args.join(' ')} failed: ${detail}`, { cause: error });
          wrapped.code = error.code;
          wrapped.stdout = String(stdout ?? '');
          wrapped.stderr = String(stderr ?? '');
          rejectPromise(wrapped);
          return;
        }
        resolvePromise({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
  });
}

function normalizeOverrideVersion(rawVersion) {
  const trimmed = String(rawVersion ?? '').trim();
  if (!trimmed) return '';
  const parsed = parseStrictReleaseSemver(trimmed);
  if (!parsed) {
    throw new Error(`Invalid release version "${trimmed}". Expected strict SemVer X.Y.Z (for example, 0.1.2).`);
  }
  return parsed.normalized;
}

export function parseTriggerArgs(argv, env = process.env) {
  const options = {
    workflow: 'desktop-release.yml',
    ref: 'main',
    version: normalizeOverrideVersion(env?.EXEC_RELEASE_VERSION),
    dryRun: false,
    allowDirty: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--allow-dirty') {
      options.allowDirty = true;
    } else if (arg === '--workflow' || arg.startsWith('--workflow=')) {
      const value = arg === '--workflow' ? argv[++i] : arg.slice('--workflow='.length);
      const trimmed = String(value ?? '').trim();
      if (!trimmed || trimmed.startsWith('-')) throw new Error('Expected workflow filename after --workflow.');
      options.workflow = trimmed;
    } else if (arg === '--ref' || arg.startsWith('--ref=')) {
      const value = arg === '--ref' ? argv[++i] : arg.slice('--ref='.length);
      const trimmed = String(value ?? '').trim();
      if (!SAFE_REF_RE.test(trimmed)) throw new Error('Expected valid branch or git ref after --ref.');
      options.ref = trimmed;
    } else if (arg === '--version' || arg.startsWith('--version=')) {
      const value = arg === '--version' ? argv[++i] : arg.slice('--version='.length);
      const trimmed = String(value ?? '').trim();
      if (!trimmed) throw new Error('Expected X.Y.Z version after --version.');
      options.version = normalizeOverrideVersion(trimmed);
    } else {
      throw new Error(`Unknown trigger-release argument: ${arg}`);
    }
  }

  return options;
}

async function execStdout(runCommand, cmd, args, cwd) {
  const result = await runCommand(cmd, args, { cwd });
  return typeof result === 'string' ? result : String(result?.stdout ?? '');
}

async function verifyLocalBranchCleanAndSynced(runCommand, ref, cwd) {
  const currentBranch = (await execStdout(runCommand, 'git', ['rev-parse', '--abbrev-ref', 'HEAD'], cwd)).trim();
  if (currentBranch !== ref) return;

  const statusOutput = (await execStdout(runCommand, 'git', ['status', '--porcelain'], cwd)).trim();
  if (statusOutput.length > 0) {
    throw new Error(
      `Working tree on ${ref} has uncommitted changes. Commit and push them first, or pass --allow-dirty to release from remote origin/${ref}.`,
    );
  }

  await runCommand('git', ['fetch', 'origin', ref, '--quiet'], { cwd });
  const localHead = (await execStdout(runCommand, 'git', ['rev-parse', 'HEAD'], cwd)).trim();
  const remoteHead = (await execStdout(runCommand, 'git', ['rev-parse', `origin/${ref}`], cwd)).trim();
  if (!localHead || localHead !== remoteHead) {
    throw new Error(`Local ${ref} differs from origin/${ref}. Push your commits before running make release.`);
  }
}

async function queryDispatchedRunUrl(runCommand, { repo, workflow, ref, cwd, stdout }) {
  const listArgs = [
    'run', 'list', '--repo', repo, '--workflow', workflow,
    '--branch', ref, '--event', 'workflow_dispatch', '--limit', '1', '--json', 'url,status',
  ];
  try {
    const raw = (await execStdout(runCommand, 'gh', listArgs, cwd)).trim();
    if (!raw) return null;
    const runs = JSON.parse(raw);
    if (Array.isArray(runs) && typeof runs[0]?.url === 'string' && runs[0].url.trim()) {
      return runs[0].url.trim();
    }
    return null;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    stdout.write(`Note: unable to resolve dispatched workflow run URL immediately (${detail}).\n`);
    return null;
  }
}

export async function triggerRelease(
  options = {},
  { runCommand = defaultRunCommand, stdout = process.stdout, cwd = process.cwd() } = {},
) {
  const workflow = String(options.workflow ?? 'desktop-release.yml').trim();
  const ref = String(options.ref ?? 'main').trim();
  const version = normalizeOverrideVersion(options.version);
  const dryRun = Boolean(options.dryRun);
  const allowDirty = Boolean(options.allowDirty);

  if (!workflow || workflow.startsWith('-')) throw new Error('Invalid workflow filename.');
  if (!SAFE_REF_RE.test(ref)) throw new Error(`Invalid target git ref "${ref}".`);

  try {
    await runCommand('gh', ['auth', 'status'], { cwd });
  } catch (error) {
    throw new Error("GitHub CLI is not authenticated. Run 'gh auth login' first.", { cause: error });
  }

  const repo = (
    await execStdout(runCommand, 'gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], cwd)
  ).trim();
  if (!REPO_SLUG_RE.test(repo)) {
    throw new Error(`Invalid GitHub repository slug "${repo}". Expected <owner>/<repo>.`);
  }

  if (!allowDirty) {
    await verifyLocalBranchCleanAndSynced(runCommand, ref, cwd);
  }

  const commitSha = (
    await execStdout(runCommand, 'gh', ['api', `repos/${repo}/commits/${ref}`, '--jq', '.sha'], cwd)
  ).trim();
  if (!COMMIT_SHA_RE.test(commitSha)) {
    throw new Error(`Failed to resolve remote commit SHA for ${repo}@${ref} (got "${commitSha}").`);
  }

  const releasesRaw = await execStdout(runCommand, 'gh', ['api', `repos/${repo}/releases?per_page=100`], cwd);
  let releases;
  try {
    releases = JSON.parse(releasesRaw);
  } catch (error) {
    throw new Error(`Failed to parse GitHub releases JSON for ${repo}: ${error.message}`, { cause: error });
  }
  if (!Array.isArray(releases)) {
    throw new Error(`Expected GitHub releases API for ${repo} to return a JSON array.`);
  }

  const nextVersion = computeNextReleaseVersion(releases, {
    overrideVersion: version || undefined,
  });

  stdout.write(`Repository: ${repo}\n`);
  stdout.write(`Target ref: ${ref} (${commitSha.slice(0, 7)})\n`);
  stdout.write(`Next release: v${nextVersion}\n`);

  if (dryRun) {
    stdout.write('Dry run complete; workflow was not dispatched.\n');
    return { repo, ref, commitSha, nextVersion, dispatched: false, runUrl: null };
  }

  const dispatchArgs = [
    'workflow', 'run', workflow, '--repo', repo, '--ref', ref, '-f', 'publish=true',
    ...(version ? ['-f', `version=${version}`] : []),
  ];
  await runCommand('gh', dispatchArgs, { cwd });

  const runUrl = await queryDispatchedRunUrl(runCommand, { repo, workflow, ref, cwd, stdout });
  const actionsUrl = runUrl ?? `https://github.com/${repo}/actions/workflows/${workflow}`;
  stdout.write(`Actions URL: ${actionsUrl}\n`);
  stdout.write(
    'If the "Release" environment requires approval, click "Review deployments -> Approve" at that link.\n',
  );

  return { repo, ref, commitSha, nextVersion, dispatched: true, runUrl };
}

export async function runTriggerReleaseCli(argv = process.argv.slice(2), env = process.env, io = {}) {
  if (argv.includes('--help') || argv.includes('-h')) {
    const out = io.stdout ?? process.stdout;
    out.write(
      'Usage: trigger-release.mjs [--workflow <file>] [--ref <branch>] [--version <X.Y.Z>] [--dry-run] [--allow-dirty]\n',
    );
    return null;
  }
  const options = parseTriggerArgs(argv, env);
  return triggerRelease(options, io);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  runTriggerReleaseCli().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
