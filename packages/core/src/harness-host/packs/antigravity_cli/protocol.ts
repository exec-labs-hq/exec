/** Antigravity CLI identity and its documented one-shot invocation. */

export const ANTIGRAVITY_CLI_HARNESS_ID = 'antigravity_cli';
export const ANTIGRAVITY_CLI_ADAPTER_VERSION = 'antigravity-cli-prompt-v1';

/**
 * `agy -p` is Antigravity's documented non-interactive automation mode.
 *
 * Do not add `--sandbox`, `--dangerously-skip-permissions`, or any automatic
 * approval flag. The CLI keeps its own permission policy in its native
 * settings file, and this compatibility adapter must never weaken it.
 */
export const ANTIGRAVITY_CLI_PROMPT_FLAG = '-p';
