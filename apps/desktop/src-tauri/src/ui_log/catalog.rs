//! Native-owned vocabularies for renderer log events. Anything outside these
//! closed sets is dropped before it can be persisted.

use std::collections::HashSet;
use std::sync::OnceLock;

/// Windows allowed to report. A label outside this list is refused.
pub(super) const COMPONENTS: &[&str] = &[
    "auth",
    "auth-window",
    "browser",
    "canvas-close",
    "canvas-mermaid",
    "companion-window",
    "console-window",
    "ipc",
    "lazy-surface",
    "onboarding",
    "pane-fault",
    "tasks",
    "voice",
];

/// The renderer sends an event id, never text. The persisted message is owned here.
pub(super) const EVENTS: &[(&str, &str)] = &[
    (
        "auth_fapi_host_failed",
        "auth frontend host could not be derived",
    ),
    (
        "auth_oauth_callback_unexpected",
        "unexpected oauth callback ignored",
    ),
    (
        "auth_oauth_restore_failed",
        "pending oauth callback could not be restored",
    ),
    (
        "auth_publishable_key_missing",
        "auth publishable key is not configured",
    ),
    (
        "auth_session_sync_failed",
        "auth session synchronization failed",
    ),
    (
        "auth_signin_start_failed",
        "provider sign-in could not start",
    ),
    (
        "auth_signout_incomplete",
        "remote sign-out could not be completed",
    ),
    (
        "browser_close_retries_exhausted",
        "native browser close retries exhausted",
    ),
    (
        "browser_reload_cleanup_exhausted",
        "native browser reload cleanup retries exhausted",
    ),
    ("canvas_close_step_failed", "canvas close step failed"),
    ("ipc_command_failed", "command failed"),
    (
        "ipc_deadline_exceeded",
        "finite command exceeded its deadline",
    ),
    (
        "ipc_health_publish_failed",
        "host-unresponsive health could not be published",
    ),
    ("lazy_surface_crashed", "lazy surface crashed"),
    ("mermaid_render_failed", "diagram failed to render"),
    (
        "onboarding_agent_check_failed",
        "onboarding agent check failed",
    ),
    ("onboarding_crashed", "onboarding crashed"),
    (
        "onboarding_keys_not_released",
        "onboarding could not release the voice keys",
    ),
    (
        "onboarding_not_saved",
        "onboarding completion could not be saved",
    ),
    (
        "onboarding_state_not_loaded",
        "onboarding state could not be read from native store",
    ),
    ("pane_fault", "pane fault"),
    (
        "personal_bot_create_failed",
        "personal bot could not be created",
    ),
    ("uncaught_error", "uncaught error"),
    ("unhandled_rejection", "unhandled rejection"),
    ("unspecified", "unspecified renderer event"),
    (
        "voice_lock_update_failed",
        "voice lock could not be updated",
    ),
];

pub(super) const SCOPES: &[&str] = &["center", "right", "console"];

pub(super) const STEPS: &[&str] = &[
    "close-tab",
    "session-discard",
    "session-close",
    "draft-save",
    "draft-keep",
    "draft-discard",
    "discard-refused",
    "close-refused",
    "discard-session",
    "close-session",
    "discard-native",
    "close-native",
];

/// Error categories a command or runtime failure may report.
pub(super) const CODES: &[&str] = &[
    "auth_stale",
    "cancelled",
    "conflict",
    "forbidden",
    "internal",
    "invalid_input",
    "not_found",
    "rate_limited",
    "timeout",
    "unauthorized",
    "unavailable",
    "unsupported",
    "enoent",
    "eacces",
];

pub(super) const ERROR_NAMES: &[&str] = &[
    "Error",
    "TypeError",
    "RangeError",
    "ReferenceError",
    "SyntaxError",
    "URIError",
    "AbortError",
    "NetworkError",
];

pub(super) fn is_in(list: &[&str], value: &str) -> bool {
    list.contains(&value)
}

/// Operation names from the generated command inventory, parsed once.
pub(super) fn is_command(name: &str) -> bool {
    #[derive(serde::Deserialize)]
    struct Inventory {
        commands: Vec<Command>,
    }
    #[derive(serde::Deserialize)]
    struct Command {
        name: String,
    }
    static NAMES: OnceLock<HashSet<String>> = OnceLock::new();
    NAMES
        .get_or_init(|| {
            serde_json::from_str::<Inventory>(include_str!(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../packages/core/src/exec-protocol/command-inventory.generated.json"
            )))
            .map(|inventory| inventory.commands.into_iter().map(|c| c.name).collect())
            .unwrap_or_default()
        })
        .contains(name)
}
