//! Terminal agents: vendor-native coding CLIs that Exec can launch in a PTY.
//!
//! Feature: `planning/features/2026-09-07-chat-and-terminal-agents.md`.
//!
//! ## What this module owns
//!
//! - The compiled catalog of curated agents, with their exact launch argv.
//! - Per-user custom definitions, their validation, and their verification.
//! - Two-tier readiness detection.
//! - Resolution of an opaque agent id into a concrete program plus argv.
//!
//! ## The trust boundary
//!
//! The renderer names an agent by opaque id and nothing else. It cannot supply
//! a program, an argument, an environment assignment, a working directory, or a
//! command string on the launch path. Everything a process needs is resolved
//! here, from data this process owns, at the moment of launch.
//!
//! A shell interpreter never sees a user-supplied or renderer-supplied string.
//! Launch and probe are always a program plus a vector of literal argv tokens,
//! so shell metacharacters inside an argument are inert: they are delivered to
//! the agent verbatim because nothing is positioned to interpret them.
//!
//! ## Two-tier detection, and why the menu is not allowed to spawn anything
//!
//! Deciding whether ~15 agents are installed by running `--version` on each one
//! would make opening the workspace `+` menu spawn fifteen processes. Detection
//! is therefore split:
//!
//! - **Tier 1** is a filesystem scan of the login `PATH`. It spawns nothing,
//!   costs microseconds per candidate, and is the *only* input to launchability.
//! - **Tier 2** runs the version probe, caches the answer against the binary's
//!   identity, and exists to enrich the UI and to verify custom definitions. It
//!   never blocks a catalog read.
//!
//! ## Platform scope
//!
//! macOS and Linux. On Windows the curated CLIs are `.cmd` and `.ps1` shims that
//! `CreateProcess` cannot execute without a command interpreter, and routing a
//! launch through one needs an argument-quoting review this release is not
//! doing. Windows reports `unsupported_platform` honestly rather than offering a
//! launch that cannot work.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::bounded_command::run_bounded;
use crate::login_env::{
    login_environment, login_environment_if_captured, resolve_program_in, static_path_set,
};
use crate::reliability::ServiceError;
use crate::store::{Store, StoredTerminalAgent};

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const PROBE_MAX_OUTPUT_BYTES: usize = 64 * 1024;
/// How long a cached probe result is trusted before a background refresh.
const PROBE_CACHE_TTL_SECONDS: i64 = 24 * 60 * 60;

const MAX_LABEL_CHARS: usize = 64;
const MAX_DESCRIPTION_CHARS: usize = 200;
const MAX_ARG_CHARS: usize = 512;
const MAX_ARGS: usize = 32;
const MAX_PROGRAM_CHARS: usize = 1024;

/// Bumped only when a stored record's meaning changes. A record from the future
/// is refused rather than partially understood.
const DEFINITION_SCHEMA_VERSION: i64 = 1;

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

/// The id grammar. One flat routing key, three unambiguous shapes.
///
/// ```text
/// chat:<harness_id>                 chat:claude_code
/// terminal:curated:<curated_id>     terminal:curated:copilot
/// terminal:custom:<uuid>            terminal:custom:8f2c...
/// ```
///
/// Parsing happens before any lookup, so a malformed or prefix-swapped id is
/// rejected before it can reach the store, the filesystem, or a spawn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentId {
    Chat(String),
    CuratedTerminal(String),
    CustomTerminal(String),
}

pub const CHAT_PREFIX: &str = "chat:";
pub const CURATED_TERMINAL_PREFIX: &str = "terminal:curated:";
pub const CUSTOM_TERMINAL_PREFIX: &str = "terminal:custom:";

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
/// `ui/console/agent-readiness.ts`.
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
/// `ui/console/agent-readiness.ts`, because only the renderer knows the agent's
/// display name.
fn agent_error(reason: &'static str) -> ServiceError {
    ServiceError::new(
        format!("{TERMINAL_AGENT_ERROR_PREFIX}{reason}"),
        "This agent could not be started.",
        false,
    )
}

/// Namespace for every reason code this module returns as an error `code`.
pub const TERMINAL_AGENT_ERROR_PREFIX: &str = "terminal_agent.";

// ---------------------------------------------------------------------------
// Curated catalog
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    MacOs,
    Linux,
    // Constructed only on a Windows build, where it is the value every
    // descriptor comparison fails against. Kept in the enum unconditionally so
    // the catalog's platform lists stay one shape on every target.
    #[allow(dead_code)]
    Windows,
}

fn current_platform() -> Platform {
    #[cfg(target_os = "macos")]
    {
        Platform::MacOs
    }
    #[cfg(target_os = "linux")]
    {
        Platform::Linux
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        Platform::Windows
    }
}

/// One token of a reviewed resume command line.
///
/// There are exactly three kinds, and none can come from the renderer. A
/// `Literal` is compiled in. `SessionId` is filled from a provider value after
/// it is checked not to be a flag. `SessionPath` is available only to an
/// internal managed-resume profile and is the revalidated, private source path
/// from the native session catalog. There is no free-form token.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResumeArg {
    Literal(&'static str),
    SessionId,
    SessionPath,
}

/// How one curated agent reopens a previous session of its own.
///
/// Verified against the vendor's own `--help` on 2026-09-07 and must be
/// re-verified before any release that changes this table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalResumeProfile {
    pub args: &'static [ResumeArg],
}

/// One token of a reviewed initial-prompt command line.
///
/// Two kinds, and only one of them carries anything from outside: `Prompt` is
/// the person's own message, checked by `launch_prompt_is_deliverable` before
/// it is placed. Everything else is compiled in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PromptArg {
    Literal(&'static str),
    Prompt,
}

/// How one curated agent is started with an initial prompt, keeping its
/// interactive session.
///
/// **Interactive is the whole requirement.** Most of these CLIs also have a
/// print or one-shot mode that answers and exits; using one of those here would
/// replace a Terminal agent with a command that prints and dies, which is not
/// the experience a person asked for. A profile belongs here only when the
/// vendor documents that the prompt *continues* into the session.
///
/// Verified against the vendor's own `--help` and must be re-verified before
/// any release that changes this table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalPromptProfile {
    pub args: &'static [PromptArg],
}

/// The longest initial prompt that may be placed on a command line.
///
/// Well inside every platform's argument limit, and large enough for a plan
/// section plus a comment thread. A longer message is delivered by typing
/// instead, which has no such limit.
pub const MAX_LAUNCH_PROMPT_BYTES: usize = 16 * 1024;

/// Whether a message can be delivered as a command-line argument.
///
/// Two rules, and the second is the one that matters. A message beginning with
/// `-` is an option to every argument parser ever written, so placing one as a
/// positional prompt would either fail the launch or, worse, set a flag the
/// person never asked for. Such a message is typed instead.
///
/// This rule is mirrored in `ui/console/terminal-prompt.ts`, so the renderer
/// chooses the same delivery this boundary would accept. Native enforces it
/// regardless: a renderer bug must not reach an argument vector.
pub fn launch_prompt_is_deliverable(prompt: &str) -> bool {
    let trimmed = prompt.trim();
    !trimmed.is_empty() && trimmed.len() <= MAX_LAUNCH_PROMPT_BYTES && !trimmed.starts_with('-')
}

/// A provider whose sessions normally open as Managed conversations, but whose
/// prior sessions reopen in their own terminal UI. These profiles are separate
/// from the Terminal-agent catalog so the workspace creation menu does not
/// offer duplicate agent choices.
struct ManagedSessionResumeProfile {
    provider_id: &'static str,
    display_name: &'static str,
    executable_key: &'static str,
    program_candidates: &'static [&'static str],
    args: &'static [ResumeArg],
}

const MANAGED_SESSION_RESUME_PROFILES: &[ManagedSessionResumeProfile] = &[
    ManagedSessionResumeProfile {
        provider_id: "claude_code",
        display_name: "Claude Code",
        executable_key: "claude_code",
        program_candidates: &["claude"],
        args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
    },
    ManagedSessionResumeProfile {
        provider_id: "codex",
        display_name: "Codex",
        executable_key: "codex",
        program_candidates: &["codex"],
        args: &[ResumeArg::Literal("resume"), ResumeArg::SessionId],
    },
    ManagedSessionResumeProfile {
        provider_id: "pi",
        display_name: "Pi",
        executable_key: "pi",
        program_candidates: &["pi"],
        args: &[ResumeArg::Literal("--session"), ResumeArg::SessionPath],
    },
    ManagedSessionResumeProfile {
        provider_id: "opencode",
        display_name: "OpenCode",
        executable_key: "opencode",
        program_candidates: &["opencode"],
        args: &[ResumeArg::Literal("--session"), ResumeArg::SessionId],
    },
];

fn managed_session_resume_profile(
    provider_id: &str,
) -> Option<&'static ManagedSessionResumeProfile> {
    MANAGED_SESSION_RESUME_PROFILES
        .iter()
        .find(|profile| profile.provider_id == provider_id)
}

/// One reviewed vendor CLI.
///
/// Every field is compiled in. There is no downloaded manifest and no renderer
/// object behind any of this, so a curated agent's launch argv cannot be edited
/// by anything short of a code review and a release.
pub struct CuratedTerminalAgent {
    /// Local id. The routed id is `terminal:curated:<id>`.
    pub id: &'static str,
    pub display_name: &'static str,
    pub description: &'static str,
    /// Key into the shared executable-override table.
    ///
    /// For an agent that used to ship as a chat harness this is that harness's
    /// id, so a path the person chose before this release still applies. One
    /// binary, one recorded location, regardless of which experience uses it.
    pub executable_key: &'static str,
    /// Program names to look for, in vendor-preference order.
    pub program_candidates: &'static [&'static str],
    /// Literal argv for an interactive session. Empty means "bare command".
    pub launch_args: &'static [&'static str],
    /// Literal argv for the non-interactive version probe.
    pub probe_args: &'static [&'static str],
    pub installation_url: &'static str,
    pub platforms: &'static [Platform],
    /// Display order within the Terminal agents group.
    pub order: u16,
    /// Literal argv for reopening a previous session, when this vendor
    /// documents one. `None` means sessions of this agent are listed but not
    /// resumed, which is an honest state rather than a broken button.
    pub resume: Option<TerminalResumeProfile>,
    /// How this vendor takes an initial prompt while staying interactive, when
    /// it takes one at all. `None` means a first message to this agent is typed
    /// into its interface instead.
    pub prompt: Option<TerminalPromptProfile>,
}

/// The product allowlist.
///
/// Commands were verified against vendor-owned documentation on 2026-09-07 and
/// must be re-verified before any release that changes this table. No descriptor
/// carries a flag that disables the vendor's own approvals, sandboxing, or hook
/// trust: Exec launches these tools exactly as their vendor documents them.
pub static CURATED_TERMINAL_AGENTS: &[CuratedTerminalAgent] = &[
    CuratedTerminalAgent {
        id: "copilot",
        display_name: "Copilot",
        description: "GitHub Copilot CLI in its own terminal.",
        executable_key: "copilot",
        program_candidates: &["copilot"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url:
            "https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 30,
        resume: None,
        // Not installed on any machine this table has been checked from, so no
        // interactive prompt form is claimed for it.
        prompt: None,
    },
    CuratedTerminalAgent {
        id: "kimi_code",
        display_name: "Kimi Code",
        description: "Moonshot's coding CLI in its own terminal.",
        executable_key: "kimi_code",
        program_candidates: &["kimi"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://www.kimi.com/help/kimi-code/cli-getting-started",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 50,
        resume: None,
        // `kimi --help`: `-p, --prompt <prompt>  Run one prompt
        // non-interactively and print the response`. That answers and exits,
        // so using it here would replace this agent's session with a command
        // that prints once. Kimi documents no interactive prompt form, so a
        // first message is typed into its interface.
        prompt: None,
    },
    CuratedTerminalAgent {
        id: "hermes",
        display_name: "Hermes",
        description: "Nous Research's coding CLI in its own terminal.",
        executable_key: "hermes",
        program_candidates: &["hermes"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://hermes-agent.nousresearch.com/docs/user-guide/cli",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 55,
        resume: None,
        // `hermes --help` and `hermes chat --help`: `-z/--oneshot PROMPT` and
        // `-q/--query QUERY`, both documented as non-interactive single
        // queries. Same reason as Kimi: neither continues the session.
        prompt: None,
    },
    CuratedTerminalAgent {
        id: "qwen_code",
        display_name: "Qwen Code",
        description: "Alibaba's coding CLI in its own terminal.",
        executable_key: "qwen_code",
        program_candidates: &["qwen"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://github.com/QwenLM/qwen-code",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 60,
        resume: None,
        prompt: None,
    },
    CuratedTerminalAgent {
        id: "grok_build",
        display_name: "Grok Build",
        description: "xAI's coding CLI in its own terminal.",
        executable_key: "grok_build",
        program_candidates: &["grok"],
        launch_args: &[],
        // Documented as a bare subcommand, not a flag. This is exactly why the
        // probe predicate requires a version-shaped match and not just exit 0:
        // an unrelated binary would print help and succeed.
        probe_args: &["version"],
        installation_url: "https://docs.x.ai/build/cli/reference",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 70,
        resume: None,
        prompt: None,
    },
    CuratedTerminalAgent {
        id: "command_code",
        display_name: "Command Code",
        description: "Cohere's coding CLI in its own terminal.",
        executable_key: "command_code",
        // The vendor documents the full spelling as the cross-platform command.
        // `cmd` is deliberately not a candidate: it collides with the Windows
        // command interpreter.
        program_candidates: &["command-code"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://commandcode.ai/docs/quickstart",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 80,
        resume: None,
        // `command-code --help`: `command-code "message"  Start with initial
        // message`. Positional, and it starts the interactive session.
        prompt: Some(TerminalPromptProfile {
            args: &[PromptArg::Prompt],
        }),
    },
    CuratedTerminalAgent {
        id: "antigravity",
        display_name: "Antigravity",
        description: "Google Antigravity CLI in its own terminal.",
        executable_key: "antigravity",
        program_candidates: &["agy", "antigravity"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://antigravity.google/docs/cli-getting-started",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 25,
        resume: Some(TerminalResumeProfile {
            args: &[ResumeArg::Literal("--conversation"), ResumeArg::SessionId],
        }),
        // `agy --help`: `--prompt-interactive  Run an initial prompt
        // interactively and continue the session`. The long spelling is used
        // rather than `-i` so a future short-flag change cannot silently
        // retarget it - and deliberately not `--print`/`--prompt`, which are
        // the same vendor's non-interactive mode.
        prompt: Some(TerminalPromptProfile {
            args: &[
                PromptArg::Literal("--prompt-interactive"),
                PromptArg::Prompt,
            ],
        }),
    },
    CuratedTerminalAgent {
        id: "cursor",
        display_name: "Cursor",
        description: "Cursor CLI in its own terminal.",
        executable_key: "cursor",
        // `cursor` is the editor launcher - `cursor --help` answers with
        // `Usage: cursor [options][paths...]` and `--diff`, `--merge`,
        // `--goto`. Spawning it in a PTY opens an IDE window rather than an
        // agent, so the agent CLI is the only candidate. With it absent the
        // row reads "not installed" and offers the vendor's install page,
        // which is honest; launching the wrong program was not.
        program_candidates: &["cursor-agent"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://docs.cursor.com/en/cli/overview",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 35,
        resume: None,
        prompt: None,
    },
    CuratedTerminalAgent {
        id: "droid",
        display_name: "Droid",
        description: "Factory's coding CLI in its own terminal.",
        executable_key: "droid",
        program_candidates: &["droid"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://docs.factory.ai/droid-cli/cli-reference",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 100,
        // `droid --help` on 2026-09-07: `-r, --resume [sessionId]`. The long
        // spelling is used rather than `-r` so a future short-flag change
        // cannot silently retarget it.
        resume: Some(TerminalResumeProfile {
            args: &[ResumeArg::Literal("--resume"), ResumeArg::SessionId],
        }),
        // `droid --help`: `Usage: droid [options] [command] [prompt...]`, and
        // the interactive session is the default with no subcommand. `droid
        // exec` is the non-interactive form and is deliberately not used.
        prompt: Some(TerminalPromptProfile {
            args: &[PromptArg::Prompt],
        }),
    },
    CuratedTerminalAgent {
        id: "prime_agent",
        display_name: "Prime Agent",
        description: "Prime Intellect's coding CLI in its own terminal.",
        executable_key: "prime_agent",
        program_candidates: &["prime-agent"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://github.com/PrimeIntellect-ai/prime-agent",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 105,
        resume: None,
        prompt: None,
    },
    CuratedTerminalAgent {
        id: "mistral_vibe",
        display_name: "Mistral Vibe",
        description: "Mistral's coding CLI in its own terminal.",
        executable_key: "mistral_vibe",
        program_candidates: &["vibe"],
        launch_args: &[],
        probe_args: &["--version"],
        installation_url: "https://docs.mistral.ai/vibe/code/cli/work-with-cli",
        platforms: &[Platform::MacOs, Platform::Linux],
        order: 110,
        resume: None,
        prompt: None,
    },
];

/// The argv tokens that carry one initial prompt for this agent.
///
/// Refuses when the agent has no reviewed prompt form, and when the message
/// itself cannot be an argument. Both are refusals rather than silent drops:
/// the person pressed Send, and a prompt must either be delivered or reported.
fn prompt_args(
    descriptor: &'static CuratedTerminalAgent,
    prompt: &str,
) -> Result<Vec<String>, ServiceError> {
    let profile = descriptor
        .prompt
        .ok_or_else(|| agent_error(REASON_INVALID))?;
    if !launch_prompt_is_deliverable(prompt) {
        return Err(agent_error(REASON_INVALID));
    }
    Ok(profile
        .args
        .iter()
        .map(|arg| match arg {
            PromptArg::Literal(value) => (*value).to_string(),
            PromptArg::Prompt => prompt.trim().to_string(),
        })
        .collect())
}

pub fn curated_agent(id: &str) -> Option<&'static CuratedTerminalAgent> {
    CURATED_TERMINAL_AGENTS
        .iter()
        .find(|descriptor| descriptor.id == id)
}

// ---------------------------------------------------------------------------
// Resolved launch
// ---------------------------------------------------------------------------

/// A concrete program plus literal argv, resolved and ready to spawn.
///
/// This is produced once per start generation and then held immutable by that
/// generation. A settings edit after the process starts affects the next launch
/// only, so a running terminal can always be explained by what was true when it
/// started.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedLaunch {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub display_name: String,
}

// ---------------------------------------------------------------------------
// Validated custom definition
// ---------------------------------------------------------------------------

/// A custom definition after decoding and validation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CustomTerminalAgent {
    pub id: String,
    pub label: String,
    pub description: Option<String>,
    pub program: PathBuf,
    pub launch_args: Vec<String>,
    pub probe_args: Vec<String>,
    pub enabled: bool,
    pub verified_at: Option<i64>,
    pub verified_version: Option<String>,
}

impl CustomTerminalAgent {
    fn from_stored(stored: &StoredTerminalAgent) -> Result<Self, ServiceError> {
        // A record written by a newer build may mean something this build does
        // not understand. Refuse it rather than launch a partial interpretation.
        if stored.schema_version > DEFINITION_SCHEMA_VERSION {
            return Err(agent_error(REASON_DEFINITION_UNAVAILABLE));
        }
        let decode = |json: &str| -> Result<Vec<String>, ServiceError> {
            serde_json::from_str::<Vec<String>>(json).map_err(|_| agent_error(REASON_INVALID))
        };
        Ok(Self {
            id: stored.id.clone(),
            label: stored.label.clone(),
            description: stored.description.clone(),
            program: PathBuf::from(&stored.program),
            launch_args: decode(&stored.launch_args_json)?,
            probe_args: decode(&stored.probe_args_json)?,
            enabled: stored.enabled,
            verified_at: stored.verified_at,
            verified_version: stored.verified_version.clone(),
        })
    }
}

/// What the renderer sends when creating or updating a custom agent.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAgentDraft {
    pub label: String,
    pub description: Option<String>,
    pub program: String,
    pub launch_args: Vec<String>,
    pub probe_args: Vec<String>,
    pub enabled: bool,
}

/// A draft after native validation. Construction is the validation.
struct ValidatedDraft {
    label: String,
    description: Option<String>,
    program: PathBuf,
    launch_args: Vec<String>,
    probe_args: Vec<String>,
    enabled: bool,
}

impl ValidatedDraft {
    /// Validate a draft natively, regardless of what the renderer already
    /// checked. Renderer validation is a convenience for the person; this is the
    /// contract.
    fn new(draft: &TerminalAgentDraft) -> Result<Self, ServiceError> {
        let invalid = || agent_error(REASON_INVALID);

        let label = draft.label.trim().to_string();
        if label.is_empty() || label.chars().count() > MAX_LABEL_CHARS {
            return Err(invalid());
        }
        let description = draft
            .description
            .as_ref()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        if description
            .as_ref()
            .is_some_and(|value| value.chars().count() > MAX_DESCRIPTION_CHARS)
        {
            return Err(invalid());
        }

        let program = draft.program.trim();
        // Absolute only. A bare name would be resolved against a PATH that can
        // differ between validation and launch, which is a different program
        // than the one the person tested.
        if program.is_empty()
            || program.len() > MAX_PROGRAM_CHARS
            || !Path::new(program).is_absolute()
            || program.contains('\0')
        {
            return Err(invalid());
        }
        let program = canonical_executable(Path::new(program))
            .ok_or_else(|| agent_error(REASON_NOT_EXECUTABLE))?;

        let tokens = |raw: &[String]| -> Result<Vec<String>, ServiceError> {
            if raw.len() > MAX_ARGS {
                return Err(invalid());
            }
            raw.iter()
                .map(|token| {
                    // Whitespace-only and NUL-bearing tokens are rejected rather
                    // than trimmed away: silently changing what will be executed
                    // is worse than refusing an obvious mistake.
                    if token.is_empty()
                        || token.trim().is_empty()
                        || token.contains('\0')
                        || token.chars().count() > MAX_ARG_CHARS
                    {
                        Err(invalid())
                    } else {
                        Ok(token.clone())
                    }
                })
                .collect()
        };

        let probe_args = tokens(&draft.probe_args)?;
        if probe_args.is_empty() {
            // Without a probe there is no way to prove the program works, and an
            // unverifiable custom agent must not become launchable.
            return Err(invalid());
        }

        Ok(Self {
            label,
            description,
            program,
            launch_args: tokens(&draft.launch_args)?,
            probe_args,
            enabled: draft.enabled,
        })
    }
}

// ---------------------------------------------------------------------------
// Executable resolution
// ---------------------------------------------------------------------------

/// Canonicalize and confirm the target is a runnable regular file.
///
/// Canonicalization matters twice: it resolves the symlink that nearly every
/// version manager uses, and it gives the probe and the launch the same identity
/// for the same binary so the probe cache cannot be fooled by two spellings of
/// one path.
fn canonical_executable(path: &Path) -> Option<PathBuf> {
    let canonical = std::fs::canonicalize(path).ok()?;
    is_executable_file(&canonical).then_some(canonical)
}

#[cfg(unix)]
fn is_executable_file(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable_file(path: &Path) -> bool {
    path.is_file()
}

/// Identity of a binary for probe-cache purposes.
///
/// Path alone is not enough: upgrading a CLI in place must invalidate its cached
/// version. Size and modification time are cheap, and being wrong only costs one
/// extra probe.
fn binary_identity(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    Some(format!(
        "{}|{}|{}",
        path.display(),
        metadata.len(),
        modified
    ))
}

// ---------------------------------------------------------------------------
// Verification (tier 2)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbeResult {
    pub version: Option<String>,
    pub reason: Option<&'static str>,
}

impl ProbeResult {
    pub fn succeeded(&self) -> bool {
        self.reason.is_none()
    }
}

/// Run the non-interactive probe for one program.
///
/// **Blocking.** Callers run this on a blocking worker.
///
/// The probe deliberately gets nothing: no repository directory, no prompt, no
/// PTY, and no Exec-injected credentials.
///
/// ## What a probe does and does not prove
///
/// It proves the program starts and exits cleanly. That is all.
///
/// An earlier version also required the output to contain a version-shaped
/// token, and treated a miss as "Exec found it but could not confirm it works".
/// That claim was not supported: matching `\d+\.\d+` proves neither that this is
/// the right tool nor that its version is compatible, and a vendor who prints
/// `Tool CLI (build a1b2c3)` would have been declared broken while installed
/// and working. Replacing one guess with another - a per-vendor output marker -
/// would have been the same mistake with more places to be wrong, since none of
/// those markers can be verified without running every curated CLI.
///
/// So the version is now **decoration**: extracted when it happens to be there,
/// absent otherwise, and never a reason to call a curated agent unhealthy. What
/// gates a curated agent is tier 1 discovery, which is a fact rather than an
/// inference. What gates a custom agent is that its program started, which is
/// what its owner explicitly asked Exec to check.
fn run_probe(program: &Path, args: &[String]) -> ProbeResult {
    let mut command = Command::new(program);
    command.args(args);

    // An empty, private, always-present directory. A repository working
    // directory would let a probe pick up project configuration and behave
    // differently from the same probe run somewhere else.
    command.current_dir(scratch_directory());

    // The agent's own login environment, so a probe resolves the same
    // interpreter and helpers the real launch will.
    let environment = login_environment();
    command.env_clear();
    for (name, value) in environment.child_variables() {
        command.env(name, value);
    }
    command.env("PATH", environment.child_path());

    let output = match run_bounded(command, PROBE_TIMEOUT, PROBE_MAX_OUTPUT_BYTES) {
        Ok(output) => output,
        Err(_) => {
            return ProbeResult {
                version: None,
                reason: Some(REASON_NOT_EXECUTABLE),
            }
        }
    };

    if output.timed_out {
        return ProbeResult {
            version: None,
            reason: Some(REASON_TIMED_OUT),
        };
    }
    if !output.is_success() {
        return ProbeResult {
            version: None,
            reason: Some(REASON_NON_ZERO_EXIT),
        };
    }
    ProbeResult {
        version: extract_version(&output.combined_text()),
        reason: None,
    }
}

fn scratch_directory() -> PathBuf {
    std::env::temp_dir()
}

/// Pull the first version-shaped token out of probe output.
///
/// Only the matched token is kept. The surrounding text can contain a home
/// directory, an account name, or a deprecation notice, and none of that is
/// something Exec should retain or display.
fn extract_version(text: &str) -> Option<String> {
    for token in text.split(|c: char| c.is_whitespace() || c == '(' || c == ')' || c == ',') {
        let candidate = token.trim_start_matches('v').trim_matches(|c: char| {
            !c.is_ascii_digit() && c != '.' && !c.is_ascii_alphanumeric() && c != '-'
        });
        let mut parts = candidate.split('.');
        let (Some(major), Some(minor)) = (parts.next(), parts.next()) else {
            continue;
        };
        if !major.is_empty()
            && major.chars().all(|c| c.is_ascii_digit())
            && minor.chars().next().is_some_and(|c| c.is_ascii_digit())
        {
            return Some(candidate.chars().take(64).collect());
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct CachedProbe {
    identity: String,
    version: Option<String>,
    reason: Option<&'static str>,
    checked_at: i64,
}

/// Detection state and catalog resolution for Terminal agents.
///
/// Held as Tauri managed state. All of its methods are blocking and are called
/// from `spawn_blocking`; none of them may run on the UI main thread.
pub struct TerminalAgentService {
    probe_cache: Mutex<HashMap<String, CachedProbe>>,
    /// Advances on every mutation so the renderer can invalidate its own cache
    /// without polling for content changes.
    revision: Mutex<u64>,
}

impl TerminalAgentService {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            probe_cache: Mutex::new(HashMap::new()),
            revision: Mutex::new(1),
        })
    }

    pub fn revision(&self) -> u64 {
        self.revision.lock().map(|value| *value).unwrap_or(0)
    }

    fn bump_revision(&self) {
        if let Ok(mut revision) = self.revision.lock() {
            *revision = revision.wrapping_add(1);
        }
    }

    /// Tier 1: where is this curated agent's program, if anywhere.
    ///
    /// **Never spawns and never blocks.** This is what makes AC13 true: opening
    /// the workspace menu is a filesystem scan, not a process launch, and not a
    /// wait on one either.
    ///
    /// That is why it reads the login snapshot only if it already exists.
    /// Calling `login_environment()` here would have made listing agents start a
    /// shell, which is the precise thing AC13 forbids and a menu has no business
    /// doing.
    ///
    /// Search order, most specific first:
    ///
    /// 1. An explicit override, because a person who chose a path already
    ///    answered this question and should not be second-guessed.
    /// 2. The captured login `PATH`, when a previous action captured it.
    /// 3. The static path set, which is always available.
    ///
    /// Before the first capture, an agent installed only under a version manager
    /// may be missed. That resolves itself: the background refresh captures the
    /// environment, bumps the catalog revision, and the surface repaints.
    fn discover_curated(
        &self,
        descriptor: &CuratedTerminalAgent,
        overrides: &HashMap<String, String>,
    ) -> Option<PathBuf> {
        self.discover_program(
            descriptor.executable_key,
            descriptor.program_candidates,
            overrides,
        )
    }

    fn discover_program(
        &self,
        executable_key: &str,
        program_candidates: &[&str],
        overrides: &HashMap<String, String>,
    ) -> Option<PathBuf> {
        if let Some(chosen) = overrides.get(executable_key).or_else(|| {
            (executable_key == "antigravity")
                .then(|| overrides.get("antigravity_cli"))
                .flatten()
        }) {
            return canonical_executable(Path::new(chosen));
        }
        let found = match login_environment_if_captured() {
            Some(environment) => environment.resolve_program(program_candidates),
            None => resolve_program_in(&static_path_set(), program_candidates),
        };
        found.and_then(|path| canonical_executable(&path))
    }

    /// Tier 2, cache-first. Returns `None` when no answer is known yet, which is
    /// not a failure: it means the version is not displayed until a background
    /// refresh fills it in.
    fn cached_probe(&self, program: &Path) -> Option<CachedProbe> {
        let identity = binary_identity(program)?;
        let cache = self.probe_cache.lock().ok()?;
        cache
            .get(identity.as_str())
            .filter(|entry| entry.identity == identity)
            .filter(|entry| now_seconds() - entry.checked_at < PROBE_CACHE_TTL_SECONDS)
            .cloned()
    }

    /// Tier 2, forced. Runs the probe and records it.
    fn probe_and_cache(&self, program: &Path, args: &[String]) -> ProbeResult {
        let result = run_probe(program, args);
        if let (Some(identity), Ok(mut cache)) = (binary_identity(program), self.probe_cache.lock())
        {
            cache.insert(
                identity.clone(),
                CachedProbe {
                    identity,
                    version: result.version.clone(),
                    reason: result.reason,
                    checked_at: now_seconds(),
                },
            );
        }
        result
    }

    /// Resolve an opaque id into something spawnable, or explain why not.
    ///
    /// This is the security-critical function in the module. Every launch passes
    /// through it, and it trusts nothing from the caller except the id string.
    /// Resolve an opaque agent id into the program and argv that start it.
    ///
    /// `prompt` is a first message to be delivered by the launch itself, for an
    /// agent whose vendor documents an interactive prompt form. It is refused
    /// rather than dropped: a message that cannot be placed on this command
    /// line must be delivered the other way, and only the caller can do that.
    pub fn resolve_launch(
        &self,
        store: &Store,
        user_id: &str,
        agent_id: &str,
        prompt: Option<&str>,
    ) -> Result<ResolvedLaunch, ServiceError> {
        let parsed = AgentId::parse(agent_id)?;
        let enabled_ids = store
            .enabled_harness_ids(user_id)
            .map_err(|_| ServiceError::internal())?;

        match parsed {
            // Chat agents are conversations, not processes. Refusing here means
            // a renderer bug cannot turn a chat harness into an unreviewed
            // terminal launch.
            AgentId::Chat(_) => Err(agent_error(REASON_DEFINITION_UNAVAILABLE)),

            AgentId::CuratedTerminal(id) => {
                let descriptor =
                    curated_agent(&id).ok_or_else(|| agent_error(REASON_DEFINITION_UNAVAILABLE))?;
                if !descriptor.platforms.contains(&current_platform()) {
                    return Err(agent_error(REASON_UNSUPPORTED_PLATFORM));
                }
                if !curated_is_enabled(&enabled_ids, &curated_qualified_id(&id)) {
                    return Err(agent_error(REASON_DISABLED));
                }
                let overrides = store
                    .harness_executable_paths(user_id)
                    .map_err(|_| ServiceError::internal())?;
                // Resolved now, not read from a cache. A curated agent is
                // deliberately not required to hold a stored verification:
                // its argv is compiled and reviewed, and demanding a fresh probe
                // would let a routine `brew upgrade` brick a working agent
                // behind "please test again".
                let program = self
                    .discover_curated(descriptor, &overrides)
                    .ok_or_else(|| agent_error(REASON_NOT_FOUND))?;
                let mut args: Vec<String> = descriptor
                    .launch_args
                    .iter()
                    .map(|a| a.to_string())
                    .collect();
                if let Some(prompt) = prompt {
                    args.extend(prompt_args(descriptor, prompt)?);
                }
                Ok(ResolvedLaunch {
                    program,
                    args,
                    display_name: descriptor.display_name.to_string(),
                })
            }

            AgentId::CustomTerminal(id) => {
                let qualified = format!("{CUSTOM_TERMINAL_PREFIX}{id}");
                let stored = store
                    .terminal_agent_definition(user_id, &qualified)
                    .map_err(|_| ServiceError::internal())?
                    .ok_or_else(|| agent_error(REASON_DEFINITION_UNAVAILABLE))?;
                let definition = CustomTerminalAgent::from_stored(&stored)?;
                if !definition.enabled {
                    return Err(agent_error(REASON_DISABLED));
                }
                // Unlike a curated descriptor, a custom program is an arbitrary
                // local path the person nominated. It only becomes launchable by
                // having passed its probe at save time.
                if definition.verified_at.is_none() {
                    return Err(agent_error(REASON_NOT_VERIFIED));
                }
                // Re-check at launch: the file may have been moved, replaced, or
                // stripped of its executable bit since it was saved.
                let program = canonical_executable(&definition.program)
                    .ok_or_else(|| agent_error(REASON_NOT_FOUND))?;
                // A custom agent is a program the person nominated. Exec knows
                // nothing about how it parses arguments, so it is never handed
                // a prompt on its command line.
                if prompt.is_some() {
                    return Err(agent_error(REASON_INVALID));
                }
                Ok(ResolvedLaunch {
                    program,
                    args: definition.launch_args.clone(),
                    display_name: definition.label.clone(),
                })
            }
        }
    }
}

impl TerminalAgentService {
    /// Resolve a curated agent into the command line that reopens one of its
    /// own previous sessions.
    ///
    /// Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
    ///
    /// This goes through `resolve_launch` first, so a resume inherits every
    /// check a fresh launch makes - platform, enablement, discovery, and
    /// canonicalization - and then appends tokens from the compiled profile.
    /// The only value that is not compiled in is the session id, and it arrives
    /// having already been proven to be an identifier rather than a flag.
    ///
    /// **Blocking.** Callers are on a worker.
    pub fn resolve_resume_launch(
        &self,
        store: &Store,
        user_id: &str,
        curated_agent_id: &str,
        native_session_id: &str,
    ) -> Result<ResolvedLaunch, ServiceError> {
        let descriptor = curated_agent(curated_agent_id)
            .ok_or_else(|| agent_error(REASON_DEFINITION_UNAVAILABLE))?;
        let profile = descriptor
            .resume
            .ok_or_else(|| agent_error(REASON_DEFINITION_UNAVAILABLE))?;

        let qualified = curated_qualified_id(curated_agent_id);
        let mut launch = self.resolve_launch(store, user_id, &qualified, None)?;

        // A resume replaces the interactive launch argv rather than adding to
        // it: the profile is the complete argument list for this invocation.
        launch.args = profile
            .args
            .iter()
            .map(|arg| match arg {
                ResumeArg::Literal(value) => Ok((*value).to_string()),
                ResumeArg::SessionId => Ok(native_session_id.to_string()),
                // Curated Terminal profiles never accept a provider path.
                // Only the internal Managed-resume path below receives one.
                ResumeArg::SessionPath => Err(agent_error(REASON_DEFINITION_UNAVAILABLE)),
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(launch)
    }

    /// Resolve one prior Managed-agent session to its vendor-native terminal
    /// invocation. This is intentionally an internal resume-only catalog: the
    /// regular creation menu still treats these agents as Managed conversations.
    ///
    /// The source path is accepted only for Pi, whose reviewed resume contract
    /// uses its session file. Callers pass the catalog's revalidated private
    /// path, never a renderer value.
    pub fn resolve_managed_session_resume_launch(
        &self,
        store: &Store,
        user_id: &str,
        provider_id: &str,
        native_session_id: &str,
        source_path: Option<&Path>,
    ) -> Result<ResolvedLaunch, ServiceError> {
        let profile = managed_session_resume_profile(provider_id)
            .ok_or_else(|| agent_error(REASON_DEFINITION_UNAVAILABLE))?;
        let overrides = store
            .harness_executable_paths(user_id)
            .map_err(|_| ServiceError::internal())?;
        let program = self
            .discover_program(
                profile.executable_key,
                profile.program_candidates,
                &overrides,
            )
            .ok_or_else(|| agent_error(REASON_NOT_FOUND))?;
        let args = profile
            .args
            .iter()
            .map(|arg| match arg {
                ResumeArg::Literal(value) => Ok((*value).to_string()),
                ResumeArg::SessionId => Ok(native_session_id.to_string()),
                ResumeArg::SessionPath => source_path
                    .and_then(Path::to_str)
                    .filter(|path| !path.is_empty() && path.len() <= MAX_PROGRAM_CHARS * 4)
                    .map(str::to_string)
                    .ok_or_else(|| agent_error(REASON_DEFINITION_UNAVAILABLE)),
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(ResolvedLaunch {
            program,
            args,
            display_name: profile.display_name.to_string(),
        })
    }

    /// A managed provider can be resumed from Agent sessions only if its
    /// vendor executable is currently discoverable. This is filesystem-only
    /// detection and never runs a version probe on the catalog path.
    pub fn managed_session_resume_is_launchable(
        &self,
        store: &Store,
        user_id: &str,
        provider_id: &str,
    ) -> bool {
        let Some(profile) = managed_session_resume_profile(provider_id) else {
            return false;
        };
        let Ok(overrides) = store.harness_executable_paths(user_id) else {
            return false;
        };
        self.discover_program(
            profile.executable_key,
            profile.program_candidates,
            &overrides,
        )
        .is_some()
    }

    /// Curated agent ids whose program is discoverable on this device.
    ///
    /// Tier 1 only, so this never spawns a process. Enablement is intentionally
    /// not considered: the observability registry owns that policy and only
    /// needs to know which curated programs actually exist, so it does not fill
    /// coverage with agents the person never installed.
    pub fn installed_curated_ids(&self, store: &Store, user_id: &str) -> HashSet<String> {
        let Ok(overrides) = store.harness_executable_paths(user_id) else {
            return HashSet::new();
        };
        let platform = current_platform();
        CURATED_TERMINAL_AGENTS
            .iter()
            .filter(|descriptor| descriptor.platforms.contains(&platform))
            .filter(|descriptor| self.discover_curated(descriptor, &overrides).is_some())
            .map(|descriptor| descriptor.id.to_string())
            .collect()
    }

    /// Curated agent ids that could be launched right now, for surfaces that
    /// need to know whether an action is worth offering.
    ///
    /// Tier 1 only, so this never spawns a process.
    pub fn launchable_curated_ids(&self, store: &Store, user_id: &str) -> Vec<String> {
        let Ok(overrides) = store.harness_executable_paths(user_id) else {
            return Vec::new();
        };
        let Ok(enabled_ids) = store.enabled_harness_ids(user_id) else {
            return Vec::new();
        };
        let platform = current_platform();
        CURATED_TERMINAL_AGENTS
            .iter()
            .filter(|descriptor| descriptor.platforms.contains(&platform))
            .filter(|descriptor| {
                curated_is_enabled(&enabled_ids, &curated_qualified_id(descriptor.id))
            })
            .filter(|descriptor| self.discover_curated(descriptor, &overrides).is_some())
            .map(|descriptor| descriptor.id.to_string())
            .collect()
    }
}

pub(crate) fn curated_qualified_id(curated_id: &str) -> String {
    format!("{CURATED_TERMINAL_PREFIX}{curated_id}")
}

/// Storage key recording that a curated agent was turned *off*.
///
/// Curated Terminal agents are on by default: a person who installed a coding
/// CLI has already opted in, and making them enable it again would be ceremony
/// without a decision. So the stored row records the exception rather than the
/// rule, and there is no row for the agents nobody has touched.
///
/// This helper exists because the write, the catalog projection, and the launch
/// check all have to agree about what "enabled" means. When each computed the
/// sentinel itself, one of them got the polarity backwards and every curated
/// agent refused to launch as "disabled".
fn curated_disabled_key(qualified_id: &str) -> String {
    format!("!{qualified_id}")
}

pub(crate) fn curated_is_enabled(enabled_ids: &HashSet<String>, qualified_id: &str) -> bool {
    !enabled_ids.contains(&curated_disabled_key(qualified_id))
}

fn now_seconds() -> i64 {
    chrono::Utc::now().timestamp()
}

fn file_name_of(path: &Path) -> Option<String> {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
}

/// A row for a stored definition this build cannot decode.
///
/// Carries the label, which is plain user text and always readable, and nothing
/// derived from the fields that failed to parse. Its only job is to be visible
/// and removable.
fn unreadable_custom_row(stored: &StoredTerminalAgent, order: u16) -> AgentCatalogItem {
    AgentCatalogItem {
        id: stored.id.clone(),
        experience: "terminal",
        source: "custom",
        display_name: stored.label.clone(),
        description: "This agent's settings could not be read.".to_string(),
        icon: "custom_terminal".to_string(),
        order,
        enabled: false,
        readiness: AgentReadiness::Error,
        reason: Some(REASON_INVALID),
        version: None,
        installation_url: None,
        accepts_launch_prompt: false,
        terminal: TerminalAgentDetail {
            starts_as: String::new(),
            found: false,
            location: None,
            program: None,
            launch_args: Vec::new(),
            probe_args: Vec::new(),
            editable: false,
        },
    }
}

// ---------------------------------------------------------------------------
// Renderer projection
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAgentDetail {
    /// Read-only display of how a curated agent starts. Never a shell string.
    pub starts_as: String,
    /// Whether a program was found. Deliberately a boolean, not a path.
    ///
    /// A resolved executable is frequently `/Users/<name>/.nvm/...`, so shipping
    /// it to the renderer puts a home directory and an account name into a
    /// surface with no need for either. `location` carries the file name so the
    /// detail view can still say something concrete.
    pub found: bool,
    /// File name of the resolved program, never its directory.
    pub location: Option<String>,
    /// The program a person typed, echoed back so they can edit it.
    ///
    /// Custom definitions only. This is their own input, not something Exec
    /// discovered about their machine, and the editor cannot work without it.
    pub program: Option<String>,
    pub launch_args: Vec<String>,
    pub probe_args: Vec<String>,
    pub editable: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCatalogItem {
    pub id: String,
    pub experience: &'static str,
    pub source: &'static str,
    pub display_name: String,
    pub description: String,
    pub icon: String,
    pub order: u16,
    pub enabled: bool,
    pub readiness: AgentReadiness,
    pub reason: Option<&'static str>,
    pub version: Option<String>,
    pub installation_url: Option<String>,
    /// Whether a first message can be delivered by starting this agent with it.
    ///
    /// The renderer reads this to choose delivery: with a reviewed prompt form
    /// the message is an argument, which is a contract; without one it is typed
    /// into the agent's interface, which is a heuristic. Answered by native
    /// code because the reviewed form lives here.
    pub accepts_launch_prompt: bool,
    pub terminal: TerminalAgentDetail,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAgentCatalog {
    pub revision: u64,
    pub items: Vec<AgentCatalogItem>,
}

impl TerminalAgentService {
    /// Build the renderer-safe Terminal agent catalog.
    ///
    /// **Blocking.** Tier 1 only: this stats files, and never spawns a process,
    /// so opening the workspace menu cannot wait on a program.
    pub fn catalog(&self, store: &Store, user_id: &str) -> Result<TerminalAgentCatalog, String> {
        let overrides = store.harness_executable_paths(user_id)?;
        let enabled_ids = store.enabled_harness_ids(user_id)?;
        let platform = current_platform();
        let mut items = Vec::new();

        for descriptor in CURATED_TERMINAL_AGENTS {
            let qualified = curated_qualified_id(descriptor.id);
            let supported = descriptor.platforms.contains(&platform);
            let program = supported
                .then(|| self.discover_curated(descriptor, &overrides))
                .flatten();
            let cached = program.as_deref().and_then(|path| self.cached_probe(path));

            let (readiness, reason) = if !supported {
                (
                    AgentReadiness::UnsupportedPlatform,
                    Some(REASON_UNSUPPORTED_PLATFORM),
                )
            } else if program.is_none() {
                (AgentReadiness::NotInstalled, Some(REASON_NOT_FOUND))
            } else {
                // Readiness for a curated agent is tier 1 and nothing else: the
                // reviewed program exists and can be executed.
                //
                // A cached probe may downgrade it only when the program failed
                // to *run* - it exited non-zero, or it hung. Those are facts.
                // A missing version string is not, and must never make an
                // installed CLI look broken.
                match cached.as_ref().and_then(|entry| entry.reason) {
                    Some(reason) => (AgentReadiness::Error, Some(reason)),
                    None => (AgentReadiness::Ready, None),
                }
            };

            items.push(AgentCatalogItem {
                id: qualified.clone(),
                experience: "terminal",
                source: "curated",
                display_name: descriptor.display_name.to_string(),
                description: descriptor.description.to_string(),
                icon: descriptor.executable_key.to_string(),
                order: descriptor.order,
                enabled: curated_is_enabled(&enabled_ids, &qualified),
                readiness,
                reason,
                version: cached.and_then(|entry| entry.version),
                installation_url: Some(descriptor.installation_url.to_string()),
                accepts_launch_prompt: descriptor.prompt.is_some(),
                terminal: TerminalAgentDetail {
                    starts_as: std::iter::once(descriptor.program_candidates[0])
                        .chain(descriptor.launch_args.iter().copied())
                        .collect::<Vec<_>>()
                        .join(" "),
                    found: program.is_some(),
                    location: program.as_deref().and_then(file_name_of),
                    // Discovered by Exec, not supplied by the person, so its
                    // full path is not theirs to be shown here.
                    program: None,
                    launch_args: descriptor
                        .launch_args
                        .iter()
                        .map(|a| a.to_string())
                        .collect(),
                    probe_args: descriptor
                        .probe_args
                        .iter()
                        .map(|a| a.to_string())
                        .collect(),
                    editable: false,
                },
            });
        }

        let mut order = 1000u16;
        for stored in store.terminal_agent_definitions(user_id)? {
            let definition = match CustomTerminalAgent::from_stored(&stored) {
                Ok(definition) => definition,
                Err(_) => {
                    // A record this build cannot decode must still be visible.
                    // Skipping it - which this code did, directly beneath a
                    // comment claiming otherwise - makes an agent the person
                    // created vanish from Settings with no way to remove it and
                    // no way to find out why. An unavailable row they can delete
                    // is the entire recovery path.
                    items.push(unreadable_custom_row(&stored, order));
                    order = order.saturating_add(1);
                    continue;
                }
            };
            let program = canonical_executable(&definition.program);
            let (readiness, reason) = if !matches!(platform, Platform::MacOs | Platform::Linux) {
                (
                    AgentReadiness::UnsupportedPlatform,
                    Some(REASON_UNSUPPORTED_PLATFORM),
                )
            } else if program.is_none() {
                (AgentReadiness::NotInstalled, Some(REASON_NOT_FOUND))
            } else if definition.verified_at.is_none() {
                (AgentReadiness::NeedsSetup, Some(REASON_NOT_VERIFIED))
            } else {
                (AgentReadiness::Ready, None)
            };

            items.push(AgentCatalogItem {
                id: definition.id.clone(),
                experience: "terminal",
                source: "custom",
                display_name: definition.label.clone(),
                description: definition
                    .description
                    .clone()
                    .unwrap_or_else(|| "Your terminal agent.".to_string()),
                icon: "custom_terminal".to_string(),
                order,
                enabled: definition.enabled,
                readiness,
                reason,
                version: definition.verified_version.clone(),
                installation_url: None,
                // A custom program's argument parsing is unknown to Exec, so a
                // first message to one is typed, never placed on its argv.
                accepts_launch_prompt: false,
                terminal: TerminalAgentDetail {
                    starts_as: file_name_of(&definition.program).unwrap_or_default(),
                    found: program.is_some(),
                    location: file_name_of(&definition.program),
                    // Their own input, echoed back for the editor.
                    program: Some(definition.program.display().to_string()),
                    launch_args: definition.launch_args.clone(),
                    probe_args: definition.probe_args.clone(),
                    editable: true,
                },
            });
            order = order.saturating_add(1);
        }

        Ok(TerminalAgentCatalog {
            revision: self.revision(),
            items,
        })
    }

    /// Probe every discovered curated program whose cache entry is missing or
    /// stale, then bump the revision once if anything changed.
    ///
    /// **Blocking, background.** This is the only place tier 2 runs on its own,
    /// and it is never on the path of a catalog read or a menu open.
    pub fn refresh_versions(&self, store: &Store, user_id: &str) -> Result<(), String> {
        // The one place discovery is allowed to become expensive, because it is
        // already off every interaction path. Capturing here means an agent
        // installed under a version manager becomes discoverable shortly after a
        // Terminal agent surface is first opened, without the menu having waited
        // on a shell to find that out.
        let captured_now = login_environment_if_captured().is_none();
        let _ = login_environment();

        let overrides = store.harness_executable_paths(user_id)?;
        let platform = current_platform();
        // A first capture can change what discovery finds, so the revision has
        // to advance even when no probe result changed.
        let mut changed = captured_now;

        for descriptor in CURATED_TERMINAL_AGENTS {
            if !descriptor.platforms.contains(&platform) {
                continue;
            }
            let Some(program) = self.discover_curated(descriptor, &overrides) else {
                continue;
            };
            if self.cached_probe(&program).is_some() {
                continue;
            }
            let args: Vec<String> = descriptor
                .probe_args
                .iter()
                .map(|a| a.to_string())
                .collect();
            self.probe_and_cache(&program, &args);
            changed = true;
        }

        if changed {
            self.bump_revision();
        }
        Ok(())
    }

    /// Validate a draft and run its probe without persisting anything.
    pub fn test_draft(&self, draft: &TerminalAgentDraft) -> Result<ProbeResult, ServiceError> {
        let validated = ValidatedDraft::new(draft)?;
        Ok(self.probe_and_cache(&validated.program, &validated.probe_args))
    }

    /// Create or replace a custom agent, verifying it inside the same call.
    ///
    /// Verification is not a separate step the caller may skip. The probe runs
    /// here, and a failure writes nothing, so "a saved custom agent was proven
    /// to start" is structurally true rather than protocol-enforced. An earlier
    /// design used single-use signed receipts to enforce the same property; that
    /// defended against nothing, because any caller able to save can call the
    /// preflight immediately beforehand.
    pub fn save_custom(
        &self,
        store: &Store,
        user_id: &str,
        existing_id: Option<&str>,
        draft: &TerminalAgentDraft,
    ) -> Result<String, ServiceError> {
        let validated = ValidatedDraft::new(draft)?;

        let id = match existing_id {
            Some(raw) => match AgentId::parse(raw)? {
                AgentId::CustomTerminal(id) => format!("{CUSTOM_TERMINAL_PREFIX}{id}"),
                // Curated descriptors are compiled. Nothing may overwrite one.
                _ => return Err(agent_error(REASON_INVALID)),
            },
            None => format!("{CUSTOM_TERMINAL_PREFIX}{}", uuid::Uuid::new_v4().simple()),
        };

        let existing = store
            .terminal_agent_definition(user_id, &id)
            .map_err(|_| ServiceError::internal())?;
        if existing_id.is_some() && existing.is_none() {
            return Err(agent_error(REASON_DEFINITION_UNAVAILABLE));
        }

        let probe = self.probe_and_cache(&validated.program, &validated.probe_args);
        if let Some(reason) = probe.reason {
            return Err(agent_error(reason));
        }

        let now = now_seconds();
        let encode =
            |tokens: &[String]| serde_json::to_string(tokens).unwrap_or_else(|_| "[]".to_string());
        store
            .upsert_terminal_agent_definition(
                user_id,
                &StoredTerminalAgent {
                    id: id.clone(),
                    label: validated.label,
                    description: validated.description,
                    program: validated.program.display().to_string(),
                    launch_args_json: encode(&validated.launch_args),
                    probe_args_json: encode(&validated.probe_args),
                    enabled: validated.enabled,
                    verified_at: Some(now),
                    verified_version: probe.version,
                    schema_version: DEFINITION_SCHEMA_VERSION,
                    created_at: existing.map(|row| row.created_at).unwrap_or(now),
                    updated_at: now,
                },
            )
            .map_err(|_| ServiceError::internal())?;

        self.bump_revision();
        Ok(id)
    }

    /// Remove a custom agent. Curated descriptors cannot be removed.
    ///
    /// A live terminal is deliberately left alone: it holds the launch snapshot
    /// it started with, and killing someone's running agent as a side effect of
    /// a settings edit would be a surprise, not a feature.
    pub fn remove_custom(
        &self,
        store: &Store,
        user_id: &str,
        agent_id: &str,
    ) -> Result<(), ServiceError> {
        let AgentId::CustomTerminal(id) = AgentId::parse(agent_id)? else {
            return Err(agent_error(REASON_INVALID));
        };
        let removed = store
            .delete_terminal_agent_definition(user_id, &format!("{CUSTOM_TERMINAL_PREFIX}{id}"))
            .map_err(|_| ServiceError::internal())?;
        if !removed {
            return Err(agent_error(REASON_DEFINITION_UNAVAILABLE));
        }
        self.bump_revision();
        Ok(())
    }

    /// Enable or disable one Terminal agent.
    ///
    /// Curated enablement reuses `harness_enablements`, whose key space is the
    /// namespaced agent id, so there is no second table to drift. See
    /// [`curated_disabled_key`] for why the stored row records the exception.
    pub fn set_enabled(
        &self,
        store: &Store,
        user_id: &str,
        agent_id: &str,
        enabled: bool,
    ) -> Result<(), ServiceError> {
        let now = now_seconds();
        match AgentId::parse(agent_id)? {
            AgentId::CuratedTerminal(id) => {
                let qualified = curated_qualified_id(&id);
                if curated_agent(&id).is_none() {
                    return Err(agent_error(REASON_DEFINITION_UNAVAILABLE));
                }
                store
                    .set_harness_enabled(user_id, &curated_disabled_key(&qualified), !enabled, now)
                    .map_err(|_| ServiceError::internal())?;
            }
            AgentId::CustomTerminal(id) => {
                let updated = store
                    .set_terminal_agent_definition_enabled(
                        user_id,
                        &format!("{CUSTOM_TERMINAL_PREFIX}{id}"),
                        enabled,
                        now,
                    )
                    .map_err(|_| ServiceError::internal())?;
                if !updated {
                    return Err(agent_error(REASON_DEFINITION_UNAVAILABLE));
                }
            }
            AgentId::Chat(_) => return Err(agent_error(REASON_INVALID)),
        }
        self.bump_revision();
        Ok(())
    }

    /// Record an explicit executable choice for a curated agent.
    ///
    /// Written through the shared override table under the descriptor's
    /// `executable_key`, so the choice is one fact about one binary rather than
    /// a per-experience duplicate.
    pub fn set_curated_executable(
        &self,
        store: &Store,
        user_id: &str,
        agent_id: &str,
        path: Option<&str>,
    ) -> Result<(), ServiceError> {
        let AgentId::CuratedTerminal(id) = AgentId::parse(agent_id)? else {
            return Err(agent_error(REASON_INVALID));
        };
        let descriptor =
            curated_agent(&id).ok_or_else(|| agent_error(REASON_DEFINITION_UNAVAILABLE))?;

        let canonical = match path {
            Some(path) => {
                let trimmed = path.trim();
                if trimmed.is_empty()
                    || trimmed.len() > MAX_PROGRAM_CHARS
                    || !Path::new(trimmed).is_absolute()
                    || trimmed.contains('\0')
                {
                    return Err(agent_error(REASON_INVALID));
                }
                Some(
                    canonical_executable(Path::new(trimmed))
                        .ok_or_else(|| agent_error(REASON_NOT_EXECUTABLE))?
                        .display()
                        .to_string(),
                )
            }
            None => None,
        };

        store
            .set_harness_executable_path(
                user_id,
                descriptor.executable_key,
                canonical.as_deref(),
                now_seconds(),
            )
            .map_err(|_| ServiceError::internal())?;
        self.bump_revision();
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// IPC
//
// Every command here can stat the filesystem or spawn a process, so every one
// of them is `async` and immediately hands its work to `spawn_blocking`. None
// of this may run on the UI main thread, and none of it may run inside an
// OS-owned callback.
// ---------------------------------------------------------------------------

use tauri::{AppHandle, Emitter, State, WebviewWindow};

use crate::auth::AuthService;

/// Emitted when the catalog's content changed, so the renderer can re-read
/// instead of polling. Carries only a revision number.
pub const CATALOG_CHANGED_EVENT: &str = "terminal-agents-changed";

/// Shared state for one IPC call: the authenticated user plus the services it
/// needs, captured before moving onto a worker thread.
struct CallContext {
    user_id: String,
    store: Arc<Store>,
    service: Arc<TerminalAgentService>,
}

fn call_context(
    window: &WebviewWindow,
    auth: &AuthService,
    store: &Arc<Store>,
    service: &Arc<TerminalAgentService>,
) -> Result<CallContext, ServiceError> {
    // Agent configuration is Console-window surface area. Refusing other windows
    // keeps an overlay or a future embedded view from reaching it.
    if window.label() != "console" {
        return Err(agent_error(REASON_INTERNAL));
    }
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| agent_error(REASON_INTERNAL))?;
    Ok(CallContext {
        user_id,
        store: store.clone(),
        service: service.clone(),
    })
}

/// Run blocking work on a worker and translate a join failure into a safe error.
async fn on_worker<T, F>(work: F) -> Result<T, ServiceError>
where
    F: FnOnce() -> Result<T, ServiceError> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| ServiceError::internal())?
}

fn announce(app: &AppHandle, revision: u64) {
    let _ = app.emit_to("console", CATALOG_CHANGED_EVENT, revision);
}

/// The Terminal agent catalog for the signed-in user.
///
/// Tier 1 only. This never spawns a process, so the workspace `+` menu can call
/// it on open without waiting on a program.
#[tauri::command(rename_all = "snake_case")]
pub async fn terminal_agent_catalog(
    window: WebviewWindow,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    agents: State<'_, Arc<TerminalAgentService>>,
) -> Result<TerminalAgentCatalog, ServiceError> {
    let context = call_context(&window, &auth, &store, &agents)?;
    on_worker(move || {
        context
            .service
            .catalog(&context.store, &context.user_id)
            .map_err(|_| ServiceError::internal())
    })
    .await
}

/// Refresh version probes in the background, then announce the new revision.
///
/// Fire and forget from the renderer's point of view: it returns as soon as the
/// work is scheduled, and the catalog-changed event is what actually tells the
/// UI that versions arrived.
#[tauri::command(rename_all = "snake_case")]
pub async fn terminal_agent_refresh(
    app: AppHandle,
    window: WebviewWindow,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    agents: State<'_, Arc<TerminalAgentService>>,
) -> Result<(), ServiceError> {
    let context = call_context(&window, &auth, &store, &agents)?;
    tauri::async_runtime::spawn_blocking(move || {
        let before = context.service.revision();
        if context
            .service
            .refresh_versions(&context.store, &context.user_id)
            .is_ok()
            && context.service.revision() != before
        {
            announce(&app, context.service.revision());
        }
    });
    Ok(())
}

/// Probe a draft without saving it. Optional preflight for the Settings form.
#[tauri::command(rename_all = "snake_case")]
pub async fn terminal_agent_test_draft(
    window: WebviewWindow,
    draft: TerminalAgentDraft,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    agents: State<'_, Arc<TerminalAgentService>>,
) -> Result<TerminalAgentVerification, ServiceError> {
    let context = call_context(&window, &auth, &store, &agents)?;
    on_worker(move || {
        let result = context.service.test_draft(&draft)?;
        Ok(TerminalAgentVerification::from(result))
    })
    .await
}

/// Create or update a custom agent, verifying it inside the save.
#[tauri::command(rename_all = "snake_case")]
pub async fn terminal_agent_save(
    app: AppHandle,
    window: WebviewWindow,
    agent_id: Option<String>,
    draft: TerminalAgentDraft,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    agents: State<'_, Arc<TerminalAgentService>>,
) -> Result<String, ServiceError> {
    let context = call_context(&window, &auth, &store, &agents)?;
    let revision_source = context.service.clone();
    let saved = on_worker(move || {
        context.service.save_custom(
            &context.store,
            &context.user_id,
            agent_id.as_deref(),
            &draft,
        )
    })
    .await?;
    announce(&app, revision_source.revision());
    Ok(saved)
}

/// Remove a custom agent. Curated descriptors cannot be removed.
#[tauri::command(rename_all = "snake_case")]
pub async fn terminal_agent_remove(
    app: AppHandle,
    window: WebviewWindow,
    agent_id: String,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    agents: State<'_, Arc<TerminalAgentService>>,
) -> Result<(), ServiceError> {
    let context = call_context(&window, &auth, &store, &agents)?;
    let revision_source = context.service.clone();
    on_worker(move || {
        context
            .service
            .remove_custom(&context.store, &context.user_id, &agent_id)
    })
    .await?;
    announce(&app, revision_source.revision());
    Ok(())
}

/// Enable or disable one Terminal agent.
///
/// Disabling prevents future launches. It deliberately does not kill a running
/// terminal, which keeps a settings edit from reaching into work in progress.
#[tauri::command(rename_all = "snake_case")]
pub async fn terminal_agent_set_enabled(
    app: AppHandle,
    window: WebviewWindow,
    agent_id: String,
    enabled: bool,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    agents: State<'_, Arc<TerminalAgentService>>,
) -> Result<(), ServiceError> {
    let context = call_context(&window, &auth, &store, &agents)?;
    let revision_source = context.service.clone();
    on_worker(move || {
        context
            .service
            .set_enabled(&context.store, &context.user_id, &agent_id, enabled)
    })
    .await?;
    announce(&app, revision_source.revision());
    Ok(())
}

/// Record an explicit executable choice for a curated agent, or clear it.
#[tauri::command(rename_all = "snake_case")]
pub async fn terminal_agent_set_executable(
    app: AppHandle,
    window: WebviewWindow,
    agent_id: String,
    path: Option<String>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    agents: State<'_, Arc<TerminalAgentService>>,
) -> Result<(), ServiceError> {
    let context = call_context(&window, &auth, &store, &agents)?;
    let revision_source = context.service.clone();
    on_worker(move || {
        context.service.set_curated_executable(
            &context.store,
            &context.user_id,
            &agent_id,
            path.as_deref(),
        )
    })
    .await?;
    announce(&app, revision_source.revision());
    Ok(())
}

/// The renderer-safe result of one probe.
///
/// A reason code and a matched version token. Never captured output, never a
/// path, never an operating-system error string.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAgentVerification {
    pub verified: bool,
    pub version: Option<String>,
    pub reason: Option<&'static str>,
}

impl From<ProbeResult> for TerminalAgentVerification {
    fn from(result: ProbeResult) -> Self {
        Self {
            verified: result.succeeded(),
            version: result.version,
            reason: result.reason,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn id_grammar_accepts_only_the_three_shapes() {
        assert_eq!(
            AgentId::parse("terminal:curated:copilot").unwrap(),
            AgentId::CuratedTerminal("copilot".into())
        );
        assert_eq!(
            AgentId::parse("chat:codex").unwrap(),
            AgentId::Chat("codex".into())
        );
        assert!(AgentId::parse("terminal:custom:abc123").is_ok());

        for hostile in [
            "",
            "copilot",
            "terminal:copilot",
            "terminal:curated:",
            "terminal:curated:../../etc/passwd",
            "terminal:curated:a b",
            "terminal:curated:a:b",
            "chat:../codex",
        ] {
            assert!(AgentId::parse(hostile).is_err(), "accepted {hostile:?}");
        }
    }

    #[test]
    fn curated_catalog_is_internally_consistent() {
        let mut seen_ids = std::collections::HashSet::new();
        let mut seen_order = std::collections::HashSet::new();
        for descriptor in CURATED_TERMINAL_AGENTS {
            assert!(
                seen_ids.insert(descriptor.id),
                "duplicate id {}",
                descriptor.id
            );
            assert!(
                seen_order.insert(descriptor.order),
                "duplicate order on {}",
                descriptor.id
            );
            assert!(AgentId::parse(&curated_qualified_id(descriptor.id)).is_ok());
            assert!(!descriptor.program_candidates.is_empty());
            assert!(!descriptor.probe_args.is_empty());
            assert!(descriptor.installation_url.starts_with("https://"));
            assert!(!descriptor.executable_key.is_empty());
            assert!(
                !descriptor.platforms.contains(&Platform::Windows),
                "{} claims Windows support that this release does not ship",
                descriptor.id
            );
        }
    }

    #[test]
    fn curated_enablement_defaults_on_and_records_only_the_exception() {
        let id = curated_qualified_id("copilot");
        let untouched = HashSet::new();
        assert!(
            curated_is_enabled(&untouched, &id),
            "an agent nobody has touched must be launchable without a stored row"
        );

        // `set_enabled(false)` writes the sentinel key as enabled=1.
        let disabled = HashSet::from([curated_disabled_key(&id)]);
        assert!(!curated_is_enabled(&disabled, &id));

        // The bug this guards: reading the positive key instead of the sentinel
        // made every curated agent resolve as disabled, because the positive key
        // is never written.
        let positive_key_only = HashSet::from([id.clone()]);
        assert!(curated_is_enabled(&positive_key_only, &id));

        // The sentinel must not collide with the id space it shadows.
        assert_ne!(curated_disabled_key(&id), id);
        assert!(AgentId::parse(&curated_disabled_key(&id)).is_err());
    }

    #[test]
    fn version_extraction_requires_a_version_shape() {
        assert_eq!(extract_version("tool 0.14.1").as_deref(), Some("0.14.1"));
        assert_eq!(
            extract_version("v1.2.3-beta").as_deref(),
            Some("1.2.3-beta")
        );
        assert_eq!(extract_version("codex-cli 2.0").as_deref(), Some("2.0"));
        // An exit-zero help page must not read as a verified version.
        assert_eq!(
            extract_version("Usage: tool [options]\n  --help  Show help"),
            None
        );
        assert_eq!(extract_version(""), None);
    }

    fn draft(program: &str, launch: &[&str], probe: &[&str]) -> TerminalAgentDraft {
        TerminalAgentDraft {
            label: "Local Build Assistant".into(),
            description: None,
            program: program.into(),
            launch_args: launch.iter().map(|a| a.to_string()).collect(),
            probe_args: probe.iter().map(|a| a.to_string()).collect(),
            enabled: true,
        }
    }

    #[test]
    fn draft_validation_rejects_unsafe_and_incomplete_input() {
        // A relative program would resolve against a PATH that can differ
        // between validation and launch.
        assert!(ValidatedDraft::new(&draft("my-agent", &[], &["--version"])).is_err());
        assert!(ValidatedDraft::new(&draft("/bin/sh", &[], &[])).is_err());
        assert!(ValidatedDraft::new(&draft("/bin/sh", &[""], &["--version"])).is_err());
        assert!(ValidatedDraft::new(&draft("/bin/sh", &["   "], &["--version"])).is_err());
        assert!(ValidatedDraft::new(&draft("/no/such/binary", &[], &["--version"])).is_err());

        let mut empty_label = draft("/bin/sh", &[], &["--version"]);
        empty_label.label = "  ".into();
        assert!(ValidatedDraft::new(&empty_label).is_err());
    }

    #[test]
    fn an_initial_prompt_only_uses_a_reviewed_interactive_form() {
        // Verified from each vendor's own `--help`. A print or one-shot mode is
        // never used here: it would answer and exit, which is not the agent
        // experience the person opened.
        let prompt_form = |id: &str| {
            curated_agent(id)
                .expect(id)
                .prompt
                .map(|profile| profile.args.to_vec())
        };
        assert_eq!(
            prompt_form("antigravity"),
            Some(vec![
                PromptArg::Literal("--prompt-interactive"),
                PromptArg::Prompt
            ])
        );
        assert_eq!(prompt_form("droid"), Some(vec![PromptArg::Prompt]));
        assert_eq!(prompt_form("command_code"), Some(vec![PromptArg::Prompt]));
        // Both document only non-interactive prompt modes, so both are typed.
        assert_eq!(prompt_form("kimi_code"), None);
        assert_eq!(prompt_form("hermes"), None);
    }

    #[test]
    fn a_prompt_is_placed_only_when_it_can_be_an_argument() {
        let antigravity = curated_agent("antigravity").expect("antigravity");
        assert_eq!(
            prompt_args(antigravity, "fix the retry ceiling").unwrap(),
            vec!["--prompt-interactive", "fix the retry ceiling"]
        );

        // A message that begins with a dash is an option to every parser, so it
        // is refused here and typed instead of silently setting a flag.
        assert!(prompt_args(antigravity, "--dangerously-skip-permissions").is_err());
        assert!(prompt_args(antigravity, "   ").is_err());
        assert!(prompt_args(antigravity, &"x".repeat(MAX_LAUNCH_PROMPT_BYTES + 1)).is_err());
        // An agent with no reviewed form never receives one by accident.
        assert!(prompt_args(curated_agent("kimi_code").expect("kimi"), "hello").is_err());

        assert!(launch_prompt_is_deliverable("hello"));
        assert!(!launch_prompt_is_deliverable("-p hello"));
        assert!(!launch_prompt_is_deliverable(""));
    }

    #[test]
    fn a_terminal_agent_is_never_the_editor_launcher() {
        // `cursor` is the IDE launcher; the agent CLI is `cursor-agent`.
        let cursor = curated_agent("cursor").expect("cursor");
        assert_eq!(cursor.program_candidates, &["cursor-agent"]);
    }

    #[test]
    fn draft_validation_keeps_shell_metacharacters_as_literal_tokens() {
        // Nothing interprets these, so they must survive verbatim rather than
        // being stripped or rejected: the agent may legitimately want them.
        let validated =
            ValidatedDraft::new(&draft("/bin/sh", &["--filter", "a && b"], &["--version"]))
                .expect("literal tokens are valid");
        assert_eq!(validated.launch_args, vec!["--filter", "a && b"]);
    }
}
