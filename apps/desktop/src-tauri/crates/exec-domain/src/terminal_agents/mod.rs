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

use crate::common::bounded_command::run_bounded;
use crate::common::login_env::{
    login_environment, login_environment_if_captured, resolve_program_in, static_path_set,
};
use crate::reliability::ServiceError;
use crate::store::{Store, StoredTerminalAgent};

mod contract;
mod curated_catalog;
mod curated_types;
mod definitions;
mod executable;
mod projection;
mod service;
mod verification;

pub use contract::{
    AgentId, AgentReadiness, CHAT_PREFIX, CURATED_TERMINAL_PREFIX, CUSTOM_TERMINAL_PREFIX,
    MANAGED_TERMINAL_PREFIX, REASON_DEFINITION_UNAVAILABLE, REASON_DISABLED, REASON_INTERNAL,
    REASON_INVALID, REASON_NON_ZERO_EXIT, REASON_NOT_EXECUTABLE, REASON_NOT_FOUND,
    REASON_NOT_VERIFIED, REASON_NO_HEADLESS, REASON_TIMED_OUT, REASON_UNSUPPORTED_PLATFORM,
    TERMINAL_AGENT_ERROR_PREFIX,
};
#[allow(unused_imports)]
pub use curated_catalog::{curated_agent, CURATED_TERMINAL_AGENTS};
#[allow(unused_imports)]
pub use curated_types::{
    headless_prompt_is_deliverable, launch_prompt_is_deliverable, managed_session_resume_profile,
    managed_session_resume_profiles, CuratedTerminalAgent, ManagedSessionResumeProfile, Platform,
    PromptArg, ResumeArg, TerminalHeadlessProfile, TerminalPromptProfile, TerminalResumeProfile,
    MAX_HEADLESS_PROMPT_BYTES, MAX_LAUNCH_PROMPT_BYTES,
};
#[allow(unused_imports)]
pub use definitions::{CustomTerminalAgent, ResolvedLaunch, TerminalAgentDraft};
#[allow(unused_imports)]
pub use projection::{AgentCatalogItem, TerminalAgentCatalog, TerminalAgentDetail};
pub use service::availability::{curated_is_enabled, curated_qualified_id};
#[allow(unused_imports)]
pub use service::TerminalAgentService;
#[allow(unused_imports)]
pub use verification::ProbeResult;

pub use contract::agent_error;
use contract::{
    DEFINITION_SCHEMA_VERSION, MAX_ARGS, MAX_ARG_CHARS, MAX_DESCRIPTION_CHARS, MAX_LABEL_CHARS,
    MAX_PROGRAM_CHARS, PROBE_CACHE_TTL_SECONDS, PROBE_MAX_OUTPUT_BYTES, PROBE_TIMEOUT,
};
use curated_catalog::{headless_args, prompt_args};
use curated_types::current_platform;
use definitions::ValidatedDraft;
use executable::{binary_identity, canonical_executable};
use service::availability::{curated_disabled_key, file_name_of, unreadable_custom_row};
use service::now_seconds;
#[cfg(test)]
use verification::extract_version;
use verification::run_probe;

#[cfg(test)]
mod managed_terminal_tests;
#[cfg(test)]
mod tests;
