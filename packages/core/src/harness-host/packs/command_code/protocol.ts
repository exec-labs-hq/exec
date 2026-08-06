/** Command Code pack identity and audited safe headless invocation. */

export const COMMAND_CODE_HARNESS_ID = 'command_code';
export const COMMAND_CODE_ADAPTER_VERSION = 'command-code-print-v1';

/**
 * `cmd --print` is Command Code's documented headless mode.
 *
 * `--permission-mode plan` is intentionally explicit even though headless
 * writes are already blocked by default. Never add `--yolo`, auto-accept, or
 * trust-bypass flags here: those would turn a compatibility adapter into an
 * unreviewable unrestricted executor.
 */
export const COMMAND_CODE_SAFE_ARGS = [
  '--print',
  '--permission-mode', 'plan',
  '--max-turns', '10',
  '--skip-onboarding',
] as const;
