#!/usr/bin/env node

/**
 * discover-blast-radius.mjs
 * Identifies affected packages and contracts based on changed files or path pattern.
 */

import { execSync } from 'node:child_process';

const query = process.argv[2] || '';

console.log(`[discover-blast-radius] Analyzing blast radius for: "${query}"`);

const maps = [
  { pattern: /packages\/core/, name: 'packages/core', contracts: ['packages/core/src/harness-host/protocol.schema.json', 'packages/core/src/exec-protocol/protocol.schema.json'] },
  { pattern: /apps\/desktop\/src-tauri/, name: 'apps/desktop (Rust Host)', contracts: ['docs/contracts/ipc.md'] },
  { pattern: /apps\/desktop\/ui/, name: 'apps/desktop (React UI)', contracts: ['docs/contracts/ipc.md', 'docs/contracts/events.md'] },
  { pattern: /services\/api/, name: 'services/api (Go Gateway)', contracts: ['docs/contracts/api.md'] },
  { pattern: /packages\/engine/, name: 'packages/engine (exec-audiod)', contracts: ['docs/contracts/ipc.md'] },
  { pattern: /packages\/memory/, name: 'packages/memory (execm)', contracts: ['docs/contracts/ipc.md'] },
];

let changedFiles = [];
try {
  const diffOutput = execSync('git diff --name-only HEAD', { encoding: 'utf-8' });
  changedFiles = diffOutput.split('\n').filter(Boolean);
} catch {
  // If git fails, just evaluate query
}

const targets = query ? [query] : changedFiles;
const affected = new Set();
const relevantContracts = new Set();

for (const target of targets) {
  for (const map of maps) {
    if (map.pattern.test(target)) {
      affected.add(map.name);
      map.contracts.forEach(c => relevantContracts.add(c));
    }
  }
}

console.log('\nAffected Subsystems:');
if (affected.size === 0) {
  console.log('  None detected from git diff. Provide a path argument to test.');
} else {
  affected.forEach(a => console.log(`  - ${a}`));
}

console.log('\nRelevant Contracts to Verify:');
if (relevantContracts.size === 0) {
  console.log('  None.');
} else {
  relevantContracts.forEach(c => console.log(`  - ${c}`));
}
