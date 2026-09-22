/**
 * Codex pack public surface.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T4).
 *
 * A pack is the unit of review: identity, capabilities, adapter, settings, and
 * fixtures ship together, and nothing outside this directory knows a Codex method
 * name. Adding a harness therefore never edits the host or the renderer.
 */

export {
  CODEX_ADAPTER_VERSION,
  CODEX_HARNESS_ID,
  CODEX_INTERRUPT_DEADLINE_MS,
  CodexAdapter,
} from './adapter.js';
export type { CodexAdapterOptions } from './adapter.js';
export { CODEX_CAPABILITIES } from './capabilities.js';
export { codexConfigurationTargets, detectCodex, isAtLeast, parseVersion } from './settings.js';
export type { CodexDetection } from './settings.js';
export { CODEX_MINIMUM_VERSION } from './protocol.js';
