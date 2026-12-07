#!/usr/bin/env node
// Refuses a release unless the CI that ran for this exact commit finished and passed.
// Input: the JSON from `gh run list --commit <sha> --json workflowName,status,conclusion`.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const OK = new Set(['success', 'skipped', 'neutral']);

export function assessCi(runs, { ignore = ['desktop-release'] } = {}) {
  const relevant = runs.filter((run) => !ignore.includes(run.workflowName));
  if (relevant.length === 0) return { ok: false, reason: 'no CI has run for this commit' };
  const pending = relevant.filter((run) => run.status !== 'completed');
  if (pending.length) return { ok: false, reason: `still running: ${[...new Set(pending.map((run) => run.workflowName))].join(', ')}` };
  const bad = relevant.filter((run) => !OK.has(run.conclusion));
  if (bad.length) return { ok: false, reason: `not green: ${[...new Set(bad.map((run) => `${run.workflowName} (${run.conclusion})`))].join(', ')}` };
  return { ok: true, reason: `${relevant.length} CI runs passed` };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const result = assessCi(JSON.parse(readFileSync(process.argv[2], 'utf8')));
  process.stdout.write(`${result.reason}\n`);
  if (!result.ok) {
    process.stderr.write(`::error::Refusing to publish: ${result.reason}.\n`);
    process.exitCode = 1;
  }
}
