use super::*;

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

pub const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
pub const PROBE_MAX_OUTPUT_BYTES: usize = 64 * 1024;
/// How long a cached probe result is trusted before a background refresh.
pub const PROBE_CACHE_TTL_SECONDS: i64 = 24 * 60 * 60;

pub const MAX_LABEL_CHARS: usize = 64;
pub const MAX_DESCRIPTION_CHARS: usize = 200;
pub const MAX_ARG_CHARS: usize = 512;
pub const MAX_ARGS: usize = 32;
pub const MAX_PROGRAM_CHARS: usize = 1024;

/// Bumped only when a stored record's meaning changes. A record from the future
/// is refused rather than partially understood.
pub const DEFINITION_SCHEMA_VERSION: i64 = 1;

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

/// The id grammar. One flat routing key, three unambiguous shapes.
///
/// ```text
/// chat:<harness_id>                 chat:claude_code
/// terminal:curated:<curated_id>     terminal:curated:copilot
/// terminal:custom:<uuid>            terminal:custom:8f2c...
/// terminal:managed:<provider_id>    terminal:managed:codex
/// ```
///
/// `terminal:managed:` is the plain terminal view of an agent that is otherwise
/// a Managed chat agent. It is launch-only: it never enters the curated catalog,
/// settings, roles or orchestration, which key their agents by the other shapes.
///
/// Parsing happens before any lookup, so a malformed or prefix-swapped id is
/// rejected before it can reach the store, the filesystem, or a spawn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentId {
    Chat(String),
    CuratedTerminal(String),
    CustomTerminal(String),
    ManagedTerminal(String),
}

pub const CHAT_PREFIX: &str = "chat:";
pub const CURATED_TERMINAL_PREFIX: &str = "terminal:curated:";
pub const CUSTOM_TERMINAL_PREFIX: &str = "terminal:custom:";
pub const MANAGED_TERMINAL_PREFIX: &str = "terminal:managed:";

impl AgentId {
    pub fn parse(raw: &str) -> Result<Self, ServiceError> {
        let local = |rest: &str| -> Result<String, ServiceError> {
            // Deliberately strict. This rejects path traversal, whitespace,
            // separators, and anything that could be read as a second segment,
            // before the value is ever used as a lookup key.
            let valid = !rest.is_empty()
                && rest.len() <= 128
                && rest
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
            if valid {
                Ok(rest.to_string())
            } else {
                Err(agent_error(REASON_INTERNAL))
            }
        };

        if let Some(rest) = raw.strip_prefix(CURATED_TERMINAL_PREFIX) {
            return Ok(Self::CuratedTerminal(local(rest)?));
        }
        if let Some(rest) = raw.strip_prefix(CUSTOM_TERMINAL_PREFIX) {
            return Ok(Self::CustomTerminal(local(rest)?));
        }
        if let Some(rest) = raw.strip_prefix(MANAGED_TERMINAL_PREFIX) {
            return Ok(Self::ManagedTerminal(local(rest)?));
        }
        if let Some(rest) = raw.strip_prefix(CHAT_PREFIX) {
            return Ok(Self::Chat(local(rest)?));
        }
        Err(agent_error(REASON_INTERNAL))
    }
}

// ---------------------------------------------------------------------------
// Readiness contract
// ---------------------------------------------------------------------------

/// Whether an agent can be launched right now, and if not, what kind of problem
/// it is. The renderer maps these to copy exhaustively; see
/// `ui/features/agents/model/readiness.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentReadiness {
    Ready,
    NotInstalled,
    NeedsSetup,
    NeedsSignIn,
    UnsupportedPlatform,
    Error,
}

/// Stable, non-sensitive reason codes. These are the *only* failure detail that
/// crosses to the renderer: never a path, never captured output, never an error
/// string from the operating system.
pub const REASON_NOT_FOUND: &str = "not_found";
pub const REASON_NOT_EXECUTABLE: &str = "not_executable";
pub const REASON_TIMED_OUT: &str = "timed_out";
pub const REASON_NON_ZERO_EXIT: &str = "non_zero_exit";
pub const REASON_UNSUPPORTED_PLATFORM: &str = "unsupported_platform";
pub const REASON_DEFINITION_UNAVAILABLE: &str = "definition_unavailable";
pub const REASON_DISABLED: &str = "disabled";
pub const REASON_NOT_VERIFIED: &str = "not_verified";
pub const REASON_INVALID: &str = "invalid";
pub const REASON_INTERNAL: &str = "internal";
/// The agent has no reviewed way to answer one prompt and exit.
pub const REASON_NO_HEADLESS: &str = "no_headless_mode";

/// Build a user-safe error whose `code` *is* the reason.
///
/// An earlier version carried a separate reason token in `request_id`. That
/// field is a correlation id: overloading it with user-facing state would have
/// made every log line and trace that joins on it quietly wrong.
///
/// The fix is not a third field, though. `code` is already the stable,
/// closed-set, machine-readable name for *what kind of failure this is*, which
/// is exactly what the renderer needs. Carrying a second token beside it was
/// duplication, and duplication is how the two drift apart.
///
/// The namespace prefix keeps this closed set from colliding with the codes
/// other subsystems return on the same channel.
///
/// `message` stays a safe fallback sentence. Real copy is composed in
/// `ui/features/agents/model/readiness.ts`, because only the renderer knows the agent's
/// display name.
pub fn agent_error(reason: &'static str) -> ServiceError {
    ServiceError::new(
        format!("{TERMINAL_AGENT_ERROR_PREFIX}{reason}"),
        "This agent could not be started.",
        false,
    )
}

/// Namespace for every reason code this module returns as an error `code`.
pub const TERMINAL_AGENT_ERROR_PREFIX: &str = "terminal_agent.";
