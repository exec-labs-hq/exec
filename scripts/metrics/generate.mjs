#!/usr/bin/env node
/**
 * Generates typed metric bindings from packages/core/src/metrics/catalog.json.
 *
 *   node scripts/metrics/generate.mjs          write the bindings
 *   node scripts/metrics/generate.mjs --check  fail if a binding is stale (CI and agent-verify)
 *
 * Adding a metric is: edit the catalog, run this, then use the generated name.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadCatalog } from './catalog.mjs';
import { renderGo, renderRust, renderTs } from './render.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const CATALOG = join(ROOT, 'packages/core/src/metrics/catalog.json');

const TARGETS = [
  ['services/api/internal/metrics/catalog_gen.go', renderGo],
  ['packages/runtime-metrics/src/catalog_gen.rs', renderRust],
  ['packages/core/src/metrics/catalog.generated.ts', renderTs],
  ['apps/desktop/ui/platform/metrics/catalog.generated.ts', renderTs],
];

const read = (path) => { try { return readFileSync(path, 'utf8'); } catch { return null; } };

function main() {
  const check = process.argv.includes('--check');
  const catalog = loadCatalog(CATALOG);
  const stale = [];
  for (const [file, render] of TARGETS) {
    const path = join(ROOT, file);
    const next = render(catalog);
    if (read(path) === next) continue;
    if (check) stale.push(relative(ROOT, path));
    else writeFileSync(path, next);
  }
  if (stale.length > 0) {
    console.error(`Stale metric bindings (run node scripts/metrics/generate.mjs):\n- ${stale.join('\n- ')}`);
    process.exit(1);
  }
}

main();
