#!/usr/bin/env node

/**
 * generate-agent-context.mjs
 * Generates machine-readable repository tree and service graph metadata for AI agents.
 */

import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = join(__dirname, '../..');
const OUTPUT_DIR = join(ROOT, 'docs/agent-context/generated');

export const SERVICE_GRAPH_VERSION = '1.0.0';

export const SERVICES = [
  { id: 'desktop-ui', path: 'apps/desktop/ui', layer: 'presentation', runtime: 'react-19' },
  { id: 'desktop-host', path: 'apps/desktop/src-tauri', layer: 'host', runtime: 'tauri-rust' },
  { id: 'core', path: 'packages/core', layer: 'shared-logic', runtime: 'node-ts' },
  { id: 'studio', path: 'packages/studio', layer: 'canvas-host', runtime: 'node-ts' },
  { id: 'editor', path: 'packages/editor', alias: 'exec-video', layer: 'shared-logic', runtime: 'pure-ts' },
  { id: 'exec-media', path: 'apps/desktop/native/exec-media', layer: 'media-helper', runtime: 'swift' },
  { id: 'engine', path: 'packages/engine', layer: 'audio-daemon', runtime: 'rust' },
  { id: 'api', path: 'services/api', layer: 'gateway', runtime: 'go' },
];

export const FLOWS = [
  { from: 'desktop-ui', to: 'desktop-host', type: 'ipc-watchdog-45s' },
  { from: 'desktop-host', to: 'core', type: 'harness-protocol' },
  { from: 'desktop-host', to: 'studio', type: 'stdio-ndjson-host' },
  { from: 'desktop-host', to: 'exec-media', type: 'short-lived-helper' },
  { from: 'desktop-host', to: 'engine', type: 'named-pipe-ndjson' },
  { from: 'desktop-ui', to: 'api', type: 'http-websocket-json' },
  { from: 'desktop-ui', to: 'studio', type: 'lazy-ts-import' },
  { from: 'desktop-ui', to: 'editor', type: 'lazy-ts-import' },
  { from: 'studio', to: 'editor', type: 'ts-import' },
];

export function generateServiceGraph(updatedAt = new Date().toISOString()) {
  return {
    version: SERVICE_GRAPH_VERSION,
    updatedAt,
    services: SERVICES,
    flows: FLOWS,
  };
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(__filename) === realpathSync(process.argv[1])) {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  writeFileSync(
    join(OUTPUT_DIR, 'service-graph.json'),
    `${JSON.stringify(generateServiceGraph(), null, 2)}\n`,
  );
  console.log('[generate-agent-context] Successfully generated docs/agent-context/generated/service-graph.json');
}
