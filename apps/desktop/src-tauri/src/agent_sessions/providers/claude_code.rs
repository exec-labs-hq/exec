//! Claude Code project transcripts.
//!
//! Layout observed on 2026-09-07:
//!
//! ```text
//! ~/.claude/projects/-Users-abdulmaajith-Desktop-vox/<uuid>.jsonl
//! {"type":"mode","mode":"normal","sessionId":"9ebff8c8-..."}
//! {"type":"permission-mode",...}
//! ... later records carry "cwd"
//! ```
//!
//! This is the provider that proves the reader has to walk forward. The session
//! id is available immediately, but the working directory is not in the first
//! record, and the directory name that encodes it is a lossy vendor-private
//! spelling rather than an identity. A file whose bounded window never yields a
//! `cwd` is excluded, which is the honest outcome: Exec would otherwise be
//! guessing which repository someone's history belongs to.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    has_type, is_jsonl_transcript, path_field, string_field, timestamp_field, AgentExperience,
    ResumeContract, SessionHeader, SessionSourceAdapter,
};

pub struct ClaudeCodeSource;

impl SessionSourceAdapter for ClaudeCodeSource {
    fn provider_id(&self) -> &'static str {
        // Matches `CLAUDE_CODE_HARNESS_ID`.
        "claude_code"
    }

    fn display_name(&self) -> &'static str {
        "Claude Code"
    }

    fn experience(&self) -> AgentExperience {
        AgentExperience::Managed
    }

    fn roots(&self, home: &Path) -> Vec<PathBuf> {
        vec![home.join(".claude/projects")]
    }

    fn is_candidate(&self, file_name: &str) -> bool {
        is_jsonl_transcript(file_name)
    }

    fn absorb(&self, record: &Value, header: &mut SessionHeader) {
        // Every record type carries the session id, so take the first one seen
        // and never let a later record change it: two ids in one file means the
        // file is not what this adapter understands.
        if header.provider_session_id.is_none() {
            header.provider_session_id = string_field(record, "sessionId");
        }
        if header.recorded_cwd.is_none() {
            header.recorded_cwd = path_field(record, "cwd");
        }
        if header.created_at.is_none() {
            header.created_at = timestamp_field(record, "timestamp");
        }
        if header.title.is_none() {
            // Present on summary records in recent builds. Absent is normal.
            header.title = string_field(record, "summary");
        }
    }

    /// Claude Code types the record itself and nests the message inside it.
    /// Its `<command-name>` and `<system-reminder>` injections arrive as user
    /// messages too, which is what the authored-prompt filter removes.
    fn first_prompt(&self, record: &Value) -> Option<String> {
        if !has_type(record, "user") {
            return None;
        }
        super::authored_user_text(record.get("message")?)
    }

    fn resume(&self) -> ResumeContract {
        ResumeContract::ManagedAdapter
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fold(lines: &[&str]) -> SessionHeader {
        let mut header = SessionHeader::default();
        for line in lines {
            let record: Value = serde_json::from_str(line).expect("fixture parses");
            ClaudeCodeSource.absorb(&record, &mut header);
        }
        header
    }

    #[test]
    fn identity_completes_across_several_records() {
        let header = fold(&[
            r#"{"type":"mode","mode":"normal","sessionId":"9ebff8c8"}"#,
            r#"{"type":"permission-mode","permissionMode":"default","sessionId":"9ebff8c8"}"#,
            r#"{"type":"user","sessionId":"9ebff8c8","cwd":"/Users/x/vox","timestamp":"2026-08-10T14:00:20.587Z"}"#,
        ]);
        assert!(header.is_complete());
        assert_eq!(header.recorded_cwd, Some(PathBuf::from("/Users/x/vox")));
        assert_eq!(header.created_at, Some(1_786_370_420));
    }

    #[test]
    fn a_file_without_a_working_directory_is_never_complete() {
        let header = fold(&[
            r#"{"type":"mode","sessionId":"9ebff8c8"}"#,
            r#"{"type":"permission-mode","sessionId":"9ebff8c8"}"#,
        ]);
        assert!(!header.is_complete());
    }

    #[test]
    fn the_first_session_id_wins() {
        let header = fold(&[
            r#"{"sessionId":"first","cwd":"/Users/x/vox"}"#,
            r#"{"sessionId":"second"}"#,
        ]);
        assert_eq!(header.provider_session_id.as_deref(), Some("first"));
    }
}
