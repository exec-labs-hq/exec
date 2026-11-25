#!/usr/bin/env node

/**
 * validate-agent-context.mjs
 * Validates that all skills, contracts, architecture docs, and generated service-graph metadata exist and stay in sync.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLOWS, SERVICE_GRAPH_VERSION, SERVICES } from './generate-agent-context.mjs';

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
  'docs/agent-context/generated/service-graph.json',
];

for (const doc of requiredDocs) {
  if (!existsSync(join(ROOT, doc))) {
    console.error(`  [FAIL] Required doc not found: ${doc}`);
    errors++;
  }
}

const graphPath = join(ROOT, 'docs/agent-context/generated/service-graph.json');
if (existsSync(graphPath)) {
  const graph = JSON.parse(readFileSync(graphPath, 'utf-8'));
  const expected = JSON.stringify({ version: SERVICE_GRAPH_VERSION, services: SERVICES, flows: FLOWS });
  const actual = JSON.stringify({ version: graph.version, services: graph.services, flows: graph.flows });
  if (actual !== expected) {
    console.error('  [FAIL] docs/agent-context/generated/service-graph.json is out of sync with generate-agent-context.mjs');
    errors++;
  }
  const serviceIds = new Set((graph.services ?? []).map((s) => s.id));
  for (const service of graph.services ?? []) {
    if (!existsSync(join(ROOT, service.path))) {
      console.error(`  [FAIL] Service path missing on disk: ${service.path}`);
      errors++;
    }
  }
  for (const flow of graph.flows ?? []) {
    if (!serviceIds.has(flow.from) || !serviceIds.has(flow.to)) {
      console.error(`  [FAIL] Service graph flow references unknown service: ${flow.from} -> ${flow.to}`);
      errors++;
    }
  }
}

if (errors > 0) {
  console.error(`\n[validate-agent-context] Found ${errors} context validation error(s).`);
  process.exit(1);
}

console.log('[validate-agent-context] All skills, contracts, architecture docs, and service-graph metadata validated successfully.');
