#!/usr/bin/env node
/**
 * Fails when the retired provider-split voice stack reappears.
 *
 * Historical usage ledger values are intentionally still legal, so the allowlist
 * is line-aware and limited to schema compatibility rows.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const retiredVoicePattern = /(?:\b(?:stt|tts|deepgram|cartesia|speech-to-text|text-to-speech|smart[ _-]?turn|whisper|elevenlabs|sentencebuffer|speechscheduler|dualchannelparser|speechformatter|hostframe|delegationclassifier|livehostcontroller|captionband)\b|<\/?(?:spoken|screen)\b)/i;
const textExtensions = new Set([
  '.go',
  '.js',
  '.json',
  '.md',
  '.mjs',
  '.rs',
  '.sh',
  '.sql',
  '.toml',
  '.ts',
  '.tsx',
  '.txt',
  '.yaml',
  '.yml',
]);

const allowlist = new Map([
  [
    'services/api/migrations/000002_inference.sql',
    [/capability .*'stt'.*'tts'/i],
  ],
  [
    'services/api/migrations/000003_realtime.sql',
    [/capability .*'stt'.*'tts'/i],
  ],
  [
    // The historical usage ledger keeps 'stt'/'tts' rows for billing history.
    // The schema moved to store/migrations.rs with the Harness Host L0 audit;
    // the test rows that assert it stayed in store.rs.
    'apps/desktop/src-tauri/src/store/migrations.rs',
    [/capability TEXT NOT NULL CHECK\(capability IN \('completion', 'stt', 'tts', 'realtime'\)\)/],
  ],
  [
    'apps/desktop/src-tauri/src/store.rs',
    [
      /\("usage-1", "request-1", "stt"\)/,
      /\("usage-2", "request-2", "tts"\)/,
    ],
  ],
  [
    'scripts/check-no-cascaded-voice.mjs',
    [/.*/],
  ],
]);

function trackedFiles() {
  const output = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    timeout: 10_000,
  });
  const files = new Set(output.split('\n').filter(Boolean));
  for (const file of localGuidanceFiles('.agent')) files.add(file);
  return [...files].filter((file) => textExtensions.has(extname(file))).sort();
}

function localGuidanceFiles(relativeDir) {
  const start = resolve(root, relativeDir);
  if (!existsSync(start)) return [];
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const abs = resolve(dir, entry);
      const rel = relative(root, abs);
      const stat = statSync(abs);
      if (stat.isDirectory()) {
        walk(abs);
      } else if (/\.(?:md|txt|json|ya?ml|toml|ts|tsx|js|mjs|rs|go|sql|sh)$/.test(entry)) {
        out.push(rel);
      }
    }
  };
  walk(start);
  return out;
}

function isAllowed(file, line) {
  return (allowlist.get(file) ?? []).some((pattern) => pattern.test(line));
}

const failures = [];
for (const file of trackedFiles()) {
  const abs = resolve(root, file);
  if (relative(root, abs).startsWith('..')) continue;
  if (!existsSync(abs)) continue;
  const source = readFileSync(abs, 'utf8');
  source.split(/\r?\n/).forEach((line, index) => {
    if (!retiredVoicePattern.test(line)) return;
    if (isAllowed(file, line)) return;
    failures.push(`${file}:${index + 1}: ${line.trim()}`);
  });
}

if (failures.length > 0) {
  console.error('Retired voice-stack references found:\n');
  for (const failure of failures) console.error(`  ${failure}`);
  process.exitCode = 1;
} else {
  console.log('No retired voice-stack references found.');
}
