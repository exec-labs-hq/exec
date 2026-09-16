#!/usr/bin/env node

/**
 * generate-agent-context.mjs
 * Generates machine-readable repository tree and service graph metadata for AI agents.
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = join(__dirname, '../..');
const OUTPUT_DIR = join(ROOT, 'docs/agent-context/generated');

mkdirSync(OUTPUT_DIR, { recursive: true });

const services = [
  { id: 'desktop-ui', path: 'apps/desktop/ui', layer: 'presentation', runtime: 'react-19' },
  { id: 'desktop-host', path: 'apps/desktop/src-tauri', layer: 'host', runtime: 'tauri-rust' },
  { id: 'core', path: 'packages/core', layer: 'shared-logic', runtime: 'node-ts' },
  { id: 'engine', path: 'packages/engine', layer: 'audio-daemon', runtime: 'rust' },
  { id: 'memory', path: 'packages/memory', layer: 'vector-storage', runtime: 'rust' },
  { id: 'api', path: 'services/api', layer: 'gateway', runtime: 'go' },
];

const serviceGraph = {
  version: '1.0.0',
  updatedAt: new Date().toISOString(),
  services,
  flows: [
    { from: 'desktop-ui', to: 'desktop-host', type: 'ipc-watchdog-45s' },
    { from: 'desktop-host', to: 'core', type: 'harness-protocol' },
    { from: 'desktop-host', to: 'engine', type: 'named-pipe-ndjson' },
    { from: 'desktop-host', to: 'memory', type: 'local-socket' },
    { from: 'desktop-ui', to: 'api', type: 'http-websocket-json' }
  ]
};

writeFileSync(join(OUTPUT_DIR, 'service-graph.json'), JSON.stringify(serviceGraph, null, 2));

console.log('[generate-agent-context] Successfully generated docs/agent-context/generated/service-graph.json');
