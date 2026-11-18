#!/usr/bin/env node

/**
 * validate-agent-context.mjs
 * Validates that all skills, contracts, and architecture docs exist and are valid.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = join(__dirname, '../..');

console.log('[validate-agent-context] Validating agent repository structure...');

const catalogPath = join(ROOT, '.agents/skills/catalog.json');
if (!existsSync(catalogPath)) {
  console.error('[FAIL] Missing .agents/skills/catalog.json');
  process.exit(1);
}

const catalog = JSON.parse(readFileSync(catalogPath, 'utf-8'));
let errors = 0;

for (const skill of catalog.skills) {
  const skillFile = join(ROOT, skill.path);
  if (!existsSync(skillFile)) {
    console.error(`  [FAIL] Skill file not found: ${skill.path}`);
    errors++;
  }
}

const requiredDocs = [
  'docs/architecture/desktop.md',
  'docs/architecture/system.md',
  'docs/architecture/ipc.md',
  'docs/architecture/modularity.md',
  'docs/architecture/footprint.md',
  'docs/architecture/security.md',
  'docs/contracts/ipc.md',
  'docs/contracts/api.md',
  'docs/contracts/events.md',
  'docs/agent-context/service-map.md',
  'docs/agent-context/dependency-map.md',
];

for (const doc of requiredDocs) {
  if (!existsSync(join(ROOT, doc))) {
    console.error(`  [FAIL] Required doc not found: ${doc}`);
    errors++;
  }
}

if (errors > 0) {
  console.error(`\n[validate-agent-context] Found ${errors} missing context files.`);
  process.exit(1);
}

console.log('[validate-agent-context] All skills, contracts, and architecture docs validated successfully.');
