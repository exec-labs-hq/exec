#!/usr/bin/env node
// Throwaway update-signing key for release dry-runs, so a build can be rehearsed from any branch without secrets.
// It derives from the run id, so both architecture jobs of one run agree on it. Nothing built with it ships:
// it is not the release key, and a dry-run never publishes. (The Motion3D key is pinned in the repo, so a dry-run
// signs that component with the public dev key instead.)
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function dryRunKeys(runId) {
  if (!/^\d+$/.test(String(runId))) throw new Error('dry-run keys need a numeric run id');
  const digest = (label) => createHash('sha256').update(`exec-release-dry-run:${label}:${runId}`).digest();
  return {
    EXEC_UPDATE_SIGNING_KEY: digest('update').toString('base64'),
  };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  for (const [name, value] of Object.entries(dryRunKeys(process.argv[2]))) process.stdout.write(`${name}=${value}\n`);
}
