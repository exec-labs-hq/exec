#!/usr/bin/env node
// Decides whether a macOS CI suite needs to run for this change, so a docs-only or Go-only change never
// waits in the hosted Mac queue. The decision is an exclusion list (scripts/ci/ci-paths.json): a file the
// list does not name keeps the suite running, so a new directory is covered by default. Anything this
// script cannot work out (an odd event, a missing commit, a git error) runs the suite.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FULL_SHA = /^[0-9a-f]{40}$/;
const NULL_SHA = /^0{40}$/;

/** `**` crosses directories, `*` and `?` stay inside one path segment. */
export function globToRegExp(glob) {
  let source = '';
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i];
    if (char === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/';
      source += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

/** True when the suite must run: at least one changed file is not ignored, or the suite's own workflow changed. */
export function suiteNeedsRun(files, config, suiteName) {
  const suite = config.suites[suiteName];
  if (!suite) throw new Error(`unknown suite: ${suiteName}`);
  const ignored = [...config.common, ...suite.ignore].map(globToRegExp);
  return files.some((file) => file === suite.workflow || !ignored.some((pattern) => pattern.test(file)));
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

const split = (output) => output.split('\0').filter(Boolean);
// `--no-renames` lists both sides of a move, so moving a file out of a watched directory still counts.
const diffFiles = (from, to, cwd) => split(git(['diff', '--name-only', '--no-renames', '-z', from, to], cwd));

/** Changed files for this event, or null when the change cannot be determined. */
export function changedFiles(env, cwd) {
  if (env.GITHUB_EVENT_NAME === 'pull_request') {
    // actions/checkout checks out the merge of the PR into its base: the first parent is the base.
    const parents = git(['rev-list', '--parents', '-n', '1', 'HEAD'], cwd).trim().split(' ');
    return parents.length === 3 ? diffFiles('HEAD^1', 'HEAD', cwd) : null;
  }
  if (env.GITHUB_EVENT_NAME === 'push') {
    const before = env.BEFORE_SHA ?? '';
    if (!FULL_SHA.test(before) || NULL_SHA.test(before)) return null;
    try {
      git(['cat-file', '-e', `${before}^{commit}`], cwd);
    } catch {
      git(['fetch', '--no-tags', '--depth=1', 'origin', before], cwd);
    }
    return diffFiles(before, 'HEAD', cwd);
  }
  return null;
}

export function decide(suiteName, env = process.env, cwd = process.cwd()) {
  const config = JSON.parse(readFileSync(path.join(root, 'scripts/ci/ci-paths.json'), 'utf8'));
  // A misspelt suite is a workflow bug and must fail loudly, not quietly run or skip.
  if (!config.suites[suiteName]) throw new Error(`unknown suite: ${suiteName}`);
  try {
    const files = changedFiles(env, cwd);
    if (files === null) return { run: true, reason: 'change not determinable, running the suite' };
    const run = suiteNeedsRun(files, config, suiteName);
    return { run, reason: `${files.length} changed file(s), ${run ? 'some affect' : 'none affect'} ${suiteName}` };
  } catch (error) {
    return { run: true, reason: `${error.message.split('\n')[0]}, running the suite` };
  }
}

function main() {
  const suiteName = process.argv[2];
  const { run, reason } = decide(suiteName);
  process.stdout.write(`${suiteName}: run=${run} (${reason})\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
