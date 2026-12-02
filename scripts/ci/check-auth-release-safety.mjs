#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const gateFile = resolve(import.meta.filename);
const extensions = new Set(['.go', '.js', '.mjs', '.rs', '.sh', '.ts', '.tsx']);
const forbidden = [
  { pattern: /auth_diag_log/, reason: 'credential diagnostic command' },
  { pattern: /exec-auth-diag/, reason: 'credential diagnostic file' },
  { pattern: /TEMP DIAGNOSTIC/, reason: 'temporary release diagnostic' },
  {
    pattern: /EXEC_ALLOW_LOOPBACK_UPDATE_FEED/,
    reason: 'loopback update feed test bypass',
    prefixes: ['apps/desktop/ui/', 'services/api/'],
  },
];

function sourceFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = resolve(directory, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(absolute));
    else if (entry.isFile() && extensions.has(extname(entry.name))) files.push(absolute);
  }
  return files;
}

export function findAuthReleaseSafetyFindings(scanRoot = root) {
  const directories = [
    'apps/desktop/src-tauri/src',
    'apps/desktop/ui',
    'services/api',
    'scripts',
  ].map((directory) => resolve(scanRoot, directory));
  const findings = [];
  for (const absolute of directories.flatMap((directory) =>
    existsSync(directory) ? sourceFiles(directory) : []
  )) {
    if (absolute === gateFile) continue;
    const file = relative(scanRoot, absolute).replaceAll('\\', '/');
    const lines = readFileSync(absolute, 'utf8').split('\n');
    for (const [index, line] of lines.entries()) {
      for (const rule of forbidden) {
        if (rule.prefixes && !rule.prefixes.some((prefix) => file.startsWith(prefix))) continue;
        if (rule.pattern.test(line)) {
          findings.push(`${file}:${index + 1}: ${rule.reason}`);
        }
      }
    }
  }
  return findings;
}

if (process.argv[1] && resolve(process.argv[1]) === gateFile) {
  const findings = findAuthReleaseSafetyFindings();
  if (findings.length > 0) {
    console.error(`Auth release-safety gate failed:\n${findings.join('\n')}`);
    process.exit(1);
  }

  console.log('Auth release-safety gate passed.');
}
