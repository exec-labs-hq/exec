#!/usr/bin/env node
// Blocks direct pushes and deletions targeting protected branches (main, dev).
// All changes to main or dev must land through a Pull Request.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROTECTED_REFS = new Set([
  'refs/heads/main',
  'refs/heads/dev',
]);

export function evaluatePrePush(stdinText) {
  const blocked = [];
  const lines = stdinText
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    const [localRef, , remoteRef] = line.split(/\s+/u);
    if (remoteRef && PROTECTED_REFS.has(remoteRef)) {
      const branch = remoteRef.replace(/^refs\/heads\//u, '');
      blocked.push({ localRef, remoteRef, branch });
    }
  }

  if (blocked.length === 0) {
    return { ok: true, blocked: [], message: '' };
  }

  const branches = [...new Set(blocked.map((entry) => entry.branch))].join(', ');
  const message = [
    `pre-push blocked: direct push to protected branch (${branches}) is not allowed.`,
    'Push your commits to a feature branch and open a Pull Request instead:',
    '  git checkout -b <feature-branch>',
    '  git push -u origin <feature-branch>',
  ].join('\n');

  return { ok: false, blocked, message };
}

function main() {
  const stdinText = readFileSync(0, 'utf8');
  const result = evaluatePrePush(stdinText);
  if (!result.ok) {
    console.error(result.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
