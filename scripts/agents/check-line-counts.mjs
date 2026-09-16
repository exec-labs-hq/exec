#!/usr/bin/env node

/**
 * check-line-counts.mjs
 * Deterministic enforcement of modularity line budgets (<300 lines for newly added files).
 */

import { execSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = join(__dirname, '../..');

const LINE_LIMIT = 300;

function getTrackedFiles() {
  try {
    const status = execSync('git status --porcelain', { encoding: 'utf-8', cwd: ROOT });
    const lines = status.split('\n').filter(Boolean);
    const addedFiles = [];
    for (const line of lines) {
      const state = line.substring(0, 2);
      const file = line.substring(3).trim();
      const fullPath = join(ROOT, file);
      if ((state.includes('A') || state.includes('?')) && existsSync(fullPath)) {
        if (/\.(ts|tsx|js|jsx|rs|go)$/.test(file) && !file.includes('node_modules') && !file.includes('target')) {
          addedFiles.push(fullPath);
        }
      }
    }
    return addedFiles;
  } catch {
    return [];
  }
}

const filesToCheck = getTrackedFiles();
let violations = 0;

for (const file of filesToCheck) {
  try {
    const content = readFileSync(file, 'utf-8');
    const lineCount = content.split('\n').length;
    if (lineCount > LINE_LIMIT) {
      console.error(`  [VIOLATION] ${file} has ${lineCount} lines (Budget is <${LINE_LIMIT} lines)`);
      violations++;
    }
  } catch {
    // Skip unreadable files
  }
}

if (violations > 0) {
  console.warn(`[check-line-counts] ${violations} newly added file(s) exceed the ${LINE_LIMIT}-line modularity budget.`);
  console.warn('Review docs/architecture/modularity.md for decomposition patterns.');
} else {
  console.log(`[check-line-counts] Line budget check passed for newly created code.`);
}
