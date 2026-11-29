//! The frozen specification of one session start.
//!
//! Everything that decides what a session is lives here, in canonical JSON, so
//! the same key and the same bytes are a replay and the same key with different
//! bytes is a conflict. A Loop freezes this on its Run, so editing the Loop
//! never changes a Run already admitted.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::loops::settings::{is_valid_sandbox_profile, IsolationMode};
pub const MAX_SPEC_BYTES: usize = 40_960;
pub const MAX_MANAGED_PROMPT_BYTES: usize = 32 * 1024;
pub const MAX_TERMINAL_PROMPT_BYTES: usize = 16 * 1024;
const MAX_PROMPT_BYTES: usize = MAX_MANAGED_PROMPT_BYTES;
const MAX_TAGS: usize = 8;
const MAX_TAG_BYTES: usize = 64;
const MAX_REQUIRES: usize = 8;

/// Validate the UTF-8 byte length of a worker's final opening prompt (`OR.6`).
pub fn validate_opening_prompt_bytes(prompt: &str, terminal: bool) -> Result<(), SpecError> {
    if prompt.trim().is_empty() {
        return Err(SpecError::Invalid);
    }
    let limit = if terminal {
        MAX_TERMINAL_PROMPT_BYTES
    } else {
        MAX_MANAGED_PROMPT_BYTES
    };
    if prompt.len() > limit {
        return Err(SpecError::TooLarge);
    }
    Ok(())
}

/// Where the session works.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub enum Workspace {
    /// A new work tree and branch from the default branch.
    New {
        /// The thread title, for example `Dependency drift - Oct 5, 07:00`.
        title: String,
    },
    /// A work tree the same person already has, owned by the same Loop.
    #[serde(rename_all = "camelCase")]
    Existing { thread_id: String },
    /// A Swarm worker running in its parent thread's work tree or an isolated `.rsi` child work tree.
    #[serde(rename_all = "camelCase")]
    Worker {
        thread_id: String,
        title: String,
        file_policy: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        worktree_override: Option<String>,
    },
}

/// Container or sandbox isolation frozen onto one Run launch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunIsolationSpec {
    pub mode: IsolationMode,
    pub profile: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
}

/// What the agent starts with, and what the start needs to be true.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentStartSpec {
    pub repository_id: String,
    pub workspace: Workspace,
    pub harness_id: String,
    pub model_id: Option<String>,
    pub effort: Option<String>,
    pub prompt: String,
    /// When set, a plan folder is written for this request before the prompt.
    pub planning_request: Option<String>,
    /// Facts that must hold: `exec_mcp`, `sandbox`, `sandbox:<profile>`, or `skill:<name>`.
    pub requires: Vec<String>,
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub isolation: Option<RunIsolationSpec>,
}

/// Why a specification is refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpecError {
    Invalid,
    TooLarge,
}

impl AgentStartSpec {
    pub fn validate(&self) -> Result<(), SpecError> {
        let text_ok = |text: &str, max: usize| !text.trim().is_empty() && text.len() <= max;
        let workspace_ok = match &self.workspace {
            Workspace::New { title } => text_ok(title, 200),
            Workspace::Existing { thread_id } => text_ok(thread_id, 128),
            Workspace::Worker {
                thread_id,
                title,
                file_policy,
                worktree_override,
            } => {
                text_ok(thread_id, 128)
                    && text_ok(title, 200)
                    && matches!(file_policy.as_str(), "read_only" | "mutating")
                    && worktree_override
                        .as_deref()
                        .is_none_or(|path| text_ok(path, 1024))
            }
        };
        let requires_ok = self.requires.len() <= MAX_REQUIRES
            && self.requires.iter().all(|entry| {
                entry == "exec_mcp"
                    || entry == "sandbox"
                    || entry
                        .strip_prefix("sandbox:")
                        .is_some_and(is_valid_sandbox_profile)
                    || entry
                        .strip_prefix("skill:")
                        .is_some_and(|name| text_ok(name, 64))
            });
        let isolation_ok = self.isolation.as_ref().is_none_or(|iso| {
            is_valid_sandbox_profile(&iso.profile)
                && iso.run_id.as_deref().is_none_or(|id| text_ok(id, 128))
        });
        let tags_ok = self.tags.len() <= MAX_TAGS
            && self
                .tags
                .iter()
                .all(|tag| text_ok(tag, MAX_TAG_BYTES) && !tag.contains(','));
        if !text_ok(&self.repository_id, 128)
            || !text_ok(&self.harness_id, 128)
            || !text_ok(&self.prompt, MAX_PROMPT_BYTES)
            || self
                .model_id
                .as_deref()
                .is_some_and(|model| !text_ok(model, 128))
            || self
                .planning_request
                .as_deref()
                .is_some_and(|request| !text_ok(request, MAX_PROMPT_BYTES))
            || !workspace_ok
            || !requires_ok
            || !isolation_ok
            || !tags_ok
        {
            return Err(SpecError::Invalid);
        }
        if self.canonical_json()?.len() > MAX_SPEC_BYTES {
            return Err(SpecError::TooLarge);
        }
        Ok(())
    }

    /// Sorted keys, no whitespace: one spelling per meaning.
    pub fn canonical_json(&self) -> Result<String, SpecError> {
        let value = serde_json::to_value(self).map_err(|_| SpecError::Invalid)?;
        serde_json::to_string(&value).map_err(|_| SpecError::Invalid)
    }

    /// The canonical JSON and its SHA-256, after validation.
    pub fn freeze(&self) -> Result<FrozenSpec, SpecError> {
        self.validate()?;
        let json = self.canonical_json()?;
        let sha256 = format!("{:x}", Sha256::digest(json.as_bytes()));
        Ok(FrozenSpec { json, sha256 })
    }

    /// Decode a stored specification. Validation is `freeze`'s job, at the door.
    pub fn from_json(json: &str) -> Result<Self, SpecError> {
        serde_json::from_str(json).map_err(|_| SpecError::Invalid)
    }

    /// The tags as stored: a JSON array, which cannot be confused by a comma.
    pub fn tags_json(&self) -> String {
        serde_json::to_string(&self.tags).unwrap_or_else(|_| "[]".to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrozenSpec {
    pub json: String,
    pub sha256: String,
}

impl FrozenSpec {
    pub fn parse(json: &str) -> Result<AgentStartSpec, SpecError> {
        serde_json::from_str(json).map_err(|_| SpecError::Invalid)
    }
}

/// The thread id a start derives from its key: `l` and eleven hex characters.
///
/// It is a valid branch name and path component, and the same key always names
/// the same thread, so a replay finds the work tree it already made.
pub fn thread_id_for_key(idempotency_key: &str) -> String {
    let digest = format!("{:x}", Sha256::digest(idempotency_key.as_bytes()));
    format!("l{}", &digest[..11])
}

/// The conversation id a start derives from its key.
pub fn conversation_id_for_key(idempotency_key: &str) -> String {
    let digest = format!("{:x}", Sha256::digest(idempotency_key.as_bytes()));
    format!("c{}", &digest[..24])
}

#[cfg(test)]
#[path = "spec_tests.rs"]
mod tests;
