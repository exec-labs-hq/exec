//! One item of an `orchestration_delegate` call: what the caller asked for,
//! what makes a repeat of it the same request, and the name it gets.
//!
//! The identity is built from what the caller asked for, never from a generated
//! name, a counter, or a role that was edited later. So a call whose reply was
//! lost can be sent again and creates nothing new.

use serde_json::{json, Value};

use super::address::is_valid_name;
use super::delegation_policy::TASK_MAX_CHARS;
use super::outgoing::KEY_MAX_CHARS;
use super::refusal::ServiceRefusal;
use super::role_snapshot::sha256_hex;
use super::types::SwarmIsolation;
use super::worktree_swarm::is_commit_id;

pub const TITLE_MAX_CHARS: usize = 120;
/// The most items one call may carry.
pub const ITEMS_PER_CALL_MAX: usize = 64;
/// A name leaves room for `_` and six hex characters of the key.
const NAME_STEM_MAX: usize = 25;
const FALLBACK_STEM: &str = "agent";

#[derive(Debug, Clone, PartialEq)]
pub struct DelegateItem {
    pub name: Option<String>,
    /// A built-in or Settings role, by slug or id. Exactly one of `role` and `spec`.
    pub role: Option<String>,
    pub spec: Option<Value>,
    pub task: String,
    pub title: Option<String>,
    pub agent: Option<String>,
    pub isolation: SwarmIsolation,
    pub base_commit_sha: Option<String>,
    pub depends_on: Vec<String>,
    /// The caller's own idempotency key. Without one the key is derived.
    pub key: Option<String>,
}

/// What makes two calls the same request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
    /// 64 hex characters, unique per `(parent, item_key)`.
    pub item_key: String,
    /// The item plus the policy that decides its outcome. The same key with a
    /// different hash is a `conflict`.
    pub request_sha256: String,
}

impl DelegateItem {
    /// Check each value, naming the argument that is wrong. Role versus spec and
    /// the spec's own fields are checked later by the role resolver.
    pub fn validate(&self) -> Result<(), ServiceRefusal> {
        let bad = ServiceRefusal::invalid_argument;
        let task_chars = self.task.chars().count();
        if task_chars == 0 || task_chars > TASK_MAX_CHARS || self.task.trim().is_empty() {
            return Err(bad("task"));
        }
        if self
            .title
            .as_ref()
            .is_some_and(|t| t.trim().is_empty() || t.chars().count() > TITLE_MAX_CHARS)
        {
            return Err(bad("title"));
        }
        if self.name.as_deref().is_some_and(|n| !is_valid_name(n)) {
            return Err(bad("name"));
        }
        if self.depends_on.iter().any(|name| !is_valid_name(name)) {
            return Err(bad("dependsOn"));
        }
        if self
            .key
            .as_ref()
            .is_some_and(|k| k.is_empty() || k.len() > KEY_MAX_CHARS)
        {
            return Err(bad("key"));
        }
        if self
            .base_commit_sha
            .as_deref()
            .is_some_and(|sha| sha.len() != 40 || !is_commit_id(sha))
        {
            return Err(bad("baseCommitSha"));
        }
        Ok(())
    }

    /// The item as the caller asked for it, in a stable form.
    fn canonical(&self) -> Value {
        let mut depends_on = self.depends_on.clone();
        depends_on.sort();
        // `Value` keeps its keys sorted, so the text is stable.
        json!({
            "name": self.name,
            "role": self.role,
            "spec": self.spec,
            "task": self.task,
            "agent": self.agent,
            "isolation": self.isolation.as_str(),
            "baseCommitSha": self.base_commit_sha,
            "dependsOn": depends_on,
        })
    }

    /// `window` is the one policy input of the call that can change what an item does.
    pub fn identity(&self, parent_worker_id: &str, window: Option<u32>) -> Identity {
        let canonical = self.canonical().to_string();
        let basis = self.key.as_deref().unwrap_or(&canonical);
        let marker = if self.key.is_some() { "key" } else { "item" };
        Identity {
            item_key: sha256_hex(&format!("{parent_worker_id}\0{marker}\0{basis}")),
            request_sha256: sha256_hex(&format!("{canonical}\0{}", window.unwrap_or(0))),
        }
    }

    /// The caller's name, or `<role or label>_<first six hex of the key>`.
    pub fn resolved_name(&self, identity: &Identity) -> String {
        if let Some(name) = &self.name {
            return name.clone();
        }
        let stem = slug(&self.stem_source());
        format!("{stem}_{}", &identity.item_key[..6])
    }

    fn stem_source(&self) -> String {
        match (&self.role, &self.spec) {
            (Some(role), _) => role.clone(),
            (None, Some(spec)) => spec
                .get("label")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            (None, None) => String::new(),
        }
    }
}

/// `text` as the start of a path segment: lowercase letters, digits, and `_`,
/// starting with a letter.
fn slug(text: &str) -> String {
    let mut stem = String::new();
    for c in text.chars().map(|c| c.to_ascii_lowercase()) {
        let c = if c.is_ascii_alphanumeric() { c } else { '_' };
        if stem.is_empty() && !c.is_ascii_lowercase() {
            continue;
        }
        if c == '_' && stem.ends_with('_') {
            continue;
        }
        stem.push(c);
    }
    let stem = stem.trim_end_matches('_');
    let stem: String = stem.chars().take(NAME_STEM_MAX).collect();
    let stem = stem.trim_end_matches('_');
    if stem.is_empty() {
        FALLBACK_STEM.to_string()
    } else {
        stem.to_string()
    }
}

#[cfg(test)]
#[path = "delegate_item_tests.rs"]
mod tests;
