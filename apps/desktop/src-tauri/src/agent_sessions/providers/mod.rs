//! Session source adapters.
//!
//! Provider differences are code, fixtures, and tests. They are never
//! configuration guessed at runtime, and there is no parser language a person
//! can author: a parser is an execution and maintenance surface of its own.
//!
//! ## What an adapter may do
//!
//! An adapter declares its roots, recognises its own files by name, and folds
//! one already-parsed JSON record into a `SessionHeader`. It cannot open a
//! file, choose a path, seek, allocate outside the budget, or start a process.
//! The scanner owns all of that, so a provider's parser cannot become a way to
//! read something the scanner would not have read.
//!
//! ## Why the shared reader walks forward
//!
//! Codex, Pi and Droid put their identity in the first record. Claude Code does
//! not: its first records are `mode` and `permission-mode`, and the working
//! directory appears later. The reader therefore folds records until the header
//! is complete or a bounded record count is reached, and a file that never
//! yields a working directory is excluded rather than guessed at from the
//! directory name that encodes one.
//!
//! ## Why the encoded directory name is not identity
//!
//! Claude Code, Pi and Droid all name their per-project directories after the
//! working directory with separators replaced. That encoding is lossy - a path
//! containing the replacement character is indistinguishable from a separator -
//! and it is private to each vendor. It is not used for matching, and it is not
//! used for narrowing either: the stat-keyed index makes a warm refresh cheap
//! without depending on a vendor's private spelling rules.

pub mod antigravity;
mod claude_code;
mod codex;
mod droid;
pub mod opencode;
mod pi;

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::types::AgentExperience;

/// What a bounded read of one session file yielded.
#[derive(Debug, Clone, Default)]
pub struct SessionHeader {
    /// The provider's own session id.
    ///
    /// This identifies the vendor session in its transcript. It is not
    /// necessarily the value the vendor requires to reopen that session. Pi,
    /// for example, identifies a session by UUID in JSON but resumes it by
    /// its session-file path.
    pub provider_session_id: Option<String>,
    /// The working directory the session ran in. Required for matching.
    pub recorded_cwd: Option<PathBuf>,
    /// Provider-authored title, still unsanitized at this point.
    pub title: Option<String>,
    /// The first thing the person actually typed, still unsanitized.
    ///
    /// Separate from `title` because most providers write no title at all, and
    /// a row named "Codex session" tells nobody which session it is. See
    /// `SessionSourceAdapter::first_prompt`.
    pub first_prompt: Option<String>,
    /// Session start, in seconds since the Unix epoch.
    pub created_at: Option<i64>,
}

impl SessionHeader {
    /// A header is complete once it can be matched and resumed. Titles are
    /// decoration and never hold the reader open.
    pub fn is_complete(&self) -> bool {
        self.provider_session_id.is_some() && self.recorded_cwd.is_some()
    }

    /// Whether anything further in this file could improve the header.
    ///
    /// The reader stops here rather than at `is_complete`, because for most
    /// providers the name of the session arrives well after its identity does.
    pub fn is_settled(&self) -> bool {
        self.is_complete() && (self.title.is_some() || self.first_prompt.is_some())
    }

    /// What this session should be called, best source first.
    pub fn best_title(&self) -> Option<&str> {
        self.title
            .as_deref()
            .or(self.first_prompt.as_deref())
            .map(str::trim)
            .filter(|text| !text.is_empty())
    }
}

/// How a provider's sessions are reopened.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResumeContract {
    /// A Managed provider that reopens its prior sessions in the provider's
    /// terminal UI through its compiled native resume profile.
    ManagedAdapter,
    /// By launching the vendor CLI with a reviewed argv template. The local id
    /// names a curated Terminal agent descriptor.
    TerminalAgent { curated_agent_id: &'static str },
}

/// One reviewed session source.
pub trait SessionSourceAdapter: Send + Sync {
    /// Stable key. For a Managed provider this is its harness id, which is what
    /// makes the join with Exec's own conversations possible.
    fn provider_id(&self) -> &'static str;

    fn display_name(&self) -> &'static str;

    fn experience(&self) -> AgentExperience;

    /// Absolute session roots below the given home directory.
    ///
    /// Roots are compiled in. Nothing from the renderer, from a setting, or
    /// from a transcript can add one.
    fn roots(&self, home: &Path) -> Vec<PathBuf>;

    /// Whether a directory entry is one of this provider's session files.
    fn is_candidate(&self, file_name: &str) -> bool;

    /// Fold one record into the header being built.
    fn absorb(&self, record: &Value, header: &mut SessionHeader);

    /// The first message the person typed, if this record is that message.
    ///
    /// This exists because a list of rows all reading "Codex session" is a list
    /// nobody can use. Providers mostly do not write titles, so the opening
    /// prompt is the only honest name a session has.
    ///
    /// Per provider and an allowlist for the same reason `narrative_text` is:
    /// the opening records of a transcript are full of material that only looks
    /// like a prompt. Codex replays the whole of `AGENTS.md` as a `user`
    /// message before the person says anything; Claude Code and Droid inject
    /// `<system-reminder>` blocks the same way. Each adapter names the one
    /// place its own format records a real prompt, and the shared
    /// `is_authored_prompt` filter rejects the injected shapes that survive.
    fn first_prompt(&self, record: &Value) -> Option<String>;

    /// The opaque value Exec must retain to reopen this session.
    ///
    /// Most providers resume with their session id. Providers whose documented
    /// resume API requires another stable value override this method. The
    /// scanner, rather than the renderer, supplies the source path, so a
    /// transcript can never choose an arbitrary reopen target.
    fn resume_locator(&self, _source_path: &Path, provider_session_id: &str) -> Option<String> {
        Some(provider_session_id.to_string())
    }

    fn resume(&self) -> ResumeContract;
}

/// Every adapter compiled into this build.
///
/// OpenCode is listed here for its Managed identity (provider id, display
/// name, resume contract) and for joining Exec conversations. Its sessions are
/// not discovered by the file walk - `OpenCodeSource::is_candidate` is always
/// false - because it keeps them in a live SQLite database, not transcript
/// files. The index reads that database through `opencode::list_sessions`
/// instead, which needs read-only database opening, a busy timeout, and its
/// own failure vocabulary rather than a directory walk.
pub fn adapters() -> &'static [&'static dyn SessionSourceAdapter] {
    &[
        &codex::CodexSource,
        &claude_code::ClaudeCodeSource,
        &pi::PiSource,
        &droid::DroidSource,
        &opencode::OpenCodeSource,
        &antigravity::AntigravitySource,
    ]
}

pub fn adapter(provider_id: &str) -> Option<&'static dyn SessionSourceAdapter> {
    adapters()
        .iter()
        .copied()
        .find(|adapter| adapter.provider_id() == provider_id)
}

// ---------------------------------------------------------------------------
// Shared record helpers
// ---------------------------------------------------------------------------

/// A non-empty string field, bounded so a hostile file cannot hand back a
/// megabyte through a field the adapter expected to be short.
pub(crate) fn string_field(record: &Value, key: &str) -> Option<String> {
    let value = record.get(key)?.as_str()?;
    (!value.is_empty() && value.len() <= 4096).then(|| value.to_string())
}

/// An absolute path field. Relative paths are refused rather than resolved
/// against something this process happens to be sitting in.
pub(crate) fn path_field(record: &Value, key: &str) -> Option<PathBuf> {
    let value = string_field(record, key)?;
    let path = PathBuf::from(value);
    path.is_absolute().then_some(path)
}

/// An RFC 3339 timestamp field, as seconds since the Unix epoch.
pub(crate) fn timestamp_field(record: &Value, key: &str) -> Option<i64> {
    let value = record.get(key)?.as_str()?;
    chrono::DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|parsed| parsed.timestamp())
}

pub(crate) fn role_message_text(message: &Value, roles: &[&str]) -> Option<String> {
    let role = message.get("role").and_then(Value::as_str)?;
    if !roles.contains(&role) {
        return None;
    }
    let content = message.get("content")?;
    let mut collected = String::new();
    let mut push = |text: &str| {
        if collected.len() + text.len() > MAX_NARRATIVE_CHARS {
            return;
        }
        if !collected.is_empty() {
            collected.push(' ');
        }
        collected.push_str(text);
    };

    match content {
        Value::String(text) => push(text),
        Value::Array(parts) => {
            for part in parts.iter().take(MAX_CONTENT_PARTS) {
                let kind = part.get("type").and_then(Value::as_str).unwrap_or("");
                if !matches!(kind, "text" | "input_text" | "output_text" | "") {
                    continue;
                }
                if let Some(text) = part.get("text").and_then(Value::as_str) {
                    push(text);
                }
            }
        }
        _ => return None,
    }
    let trimmed = collected.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// Whether some text is plausibly something a person typed.
///
/// Not a security control - `first_prompt` is already an allowlist, and the
/// result is sanitized before display. This only keeps machine-generated
/// context out of the place a person reads a session's name.
///
/// Rejected shapes, all observed in real transcripts on 2026-09-07: vendor
/// pseudo-tags such as `<system-reminder>` and `<command-name>`, replayed
/// instruction files that open with a Markdown heading, and empty text.
pub(crate) fn is_authored_prompt(text: &str) -> bool {
    let trimmed = text.trim_start();
    if trimmed.is_empty() || trimmed.starts_with('<') {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("# exec - agent guide")
        || lower.starts_with("# agents")
        || lower.starts_with("# system")
        || lower.starts_with("# instructions")
    {
        return false;
    }
    true
}

/// The first text part of a role-shaped message, when that message is the
/// person's and its text reads as authored.
pub(crate) fn authored_user_text(message: &Value) -> Option<String> {
    let text = role_message_text(message, &["user"])?;
    is_authored_prompt(&text).then_some(text)
}

/// Characters kept from one record's narrative.
pub(crate) const MAX_NARRATIVE_CHARS: usize = 2_000;

/// Content parts inspected inside one message.
pub(crate) const MAX_CONTENT_PARTS: usize = 32;

pub(crate) fn has_type(record: &Value, expected: &str) -> bool {
    record.get("type").and_then(Value::as_str) == Some(expected)
}

/// A `.jsonl` file that is not one of the sidecars vendors keep beside them.
pub(crate) fn is_jsonl_transcript(file_name: &str) -> bool {
    file_name.ends_with(".jsonl") && !file_name.contains(".settings.")
}
