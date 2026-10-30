/** The unmodified documented entrypoint for the Codex app server. */
export const CODEX_APP_SERVER_ARGS = ['app-server'] as const;

/** How the user prompt reaches the vendor: inside the spawn command, never stdin. */
export const CODEX_PROMPT_DELIVERY = 'in_command' as const;

/** How long Exec waits for `codex app-server` to become ready before failing. */
export const CODEX_READY_TIMEOUT_MS = 30_000;
