#!/usr/bin/env node
// Throwaway signing material for release dry-runs, so a build can be rehearsed from any branch without secrets.
// The values derive from the run id, so every job of one run agrees on them. Nothing built with them ships:
// the keys are not the release keys, and a dry-run never publishes.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function dryRunKeys(runId) {
  if (!/^\d+$/.test(String(runId))) throw new Error('dry-run keys need a numeric run id');
  const digest = (label) => createHash('sha256').update(`exec-release-dry-run:${label}:${runId}`).digest();
  return {
    EXEC_UPDATE_SIGNING_KEY: digest('update').toString('base64'),
    MOTION3D_SIGNING_SEED_HEX: digest('motion3d').toString('hex'),
  };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  for (const [name, value] of Object.entries(dryRunKeys(process.argv[2]))) process.stdout.write(`${name}=${value}\n`);
}
