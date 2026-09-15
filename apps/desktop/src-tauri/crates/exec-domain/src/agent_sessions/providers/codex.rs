//! Codex rollout files.
//!
//! Layout observed on 2026-09-07:
//!
//! ```text
//! ~/.codex/sessions/2026/09/06/rollout-...-<uuid>.jsonl
//! {"type":"session_meta","payload":{"session_id":"...","cwd":"/Users/.../vox",...}}
//! ```
//!
//! Codex is the one supported provider that does not partition by working
//! directory, so its scan is the broad one and its cost is what the index
//! exists to amortise.
//!
//! A discovered rollout reopens through Codex's own terminal UI. New Codex
//! work remains a Managed conversation in Exec; this distinction applies only
//! to Agent sessions history.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    authored_user_text, has_type, is_jsonl_transcript, path_field, string_field, timestamp_field,
    AgentExperience, ResumeContract, SessionHeader, SessionSourceAdapter,
};

pub struct CodexSource;

impl SessionSourceAdapter for CodexSource {
    fn provider_id(&self) -> &'static str {
        // Matches `CODEX_HARNESS_ID`, which is what lets a discovered rollout
        // and an Exec conversation that already owns it collapse into one row.
        "codex"
    }

    fn display_name(&self) -> &'static str {
        "Codex"
    }

    fn experience(&self) -> AgentExperience {
        AgentExperience::Managed
    }

    fn roots(&self, home: &Path) -> Vec<PathBuf> {
        vec![home.join(".codex/sessions")]
    }

    fn is_candidate(&self, file_name: &str) -> bool {
        is_jsonl_transcript(file_name)
    }

    fn absorb(&self, record: &Value, header: &mut SessionHeader) {
        if !has_type(record, "session_meta") {
            return;
        }
        let Some(payload) = record.get("payload") else {
            return;
        };
        header.provider_session_id = string_field(payload, "session_id")
            .or_else(|| string_field(payload, "id"))
            .or(header.provider_session_id.take());
        header.recorded_cwd = path_field(payload, "cwd").or(header.recorded_cwd.take());
        header.created_at = timestamp_field(payload, "timestamp")
            .or_else(|| timestamp_field(record, "timestamp"))
            .or(header.created_at);
        // Codex writes no title. The catalog names the row after its agent.
    }

    /// New Codex rollouts mark what the person typed with a `user_message`
    /// event. Older rollouts only contain role-shaped `response_item` records,
    /// so they need the same authored-text fallback used by other adapters.
    /// The shared filter rejects replayed `AGENTS.md` and pseudo-tag context
    /// before accepting the first real user message.
    fn first_prompt(&self, record: &Value) -> Option<String> {
        let payload = record.get("payload")?;
        if has_type(payload, "user_message") {
            let text = string_field(payload, "message")?;
            return super::is_authored_prompt(&text).then_some(text);
        }
        (has_type(record, "response_item") && has_type(payload, "message"))
            .then(|| authored_user_text(payload))
            .flatten()
    }

    fn resume(&self) -> ResumeContract {
        ResumeContract::ManagedAdapter
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_identity_from_session_meta() {
        let record: Value = serde_json::from_str(
            r#"{"timestamp":"2026-09-06T10:38:25.608Z","type":"session_meta","payload":
                {"session_id":"01a07630","cwd":"/Users/x/vox","timestamp":"2026-09-06T10:07:49.295Z"}}"#,
        )
        .expect("fixture parses");
        let mut header = SessionHeader::default();
        CodexSource.absorb(&record, &mut header);
        assert_eq!(header.provider_session_id.as_deref(), Some("01a07630"));
        assert_eq!(header.recorded_cwd, Some(PathBuf::from("/Users/x/vox")));
        assert!(header.is_complete());
    }

    #[test]
    fn ignores_records_that_are_not_the_header() {
        let record: Value = serde_json::from_str(r#"{"type":"message","payload":{"cwd":"/tmp"}}"#)
            .expect("fixture parses");
        let mut header = SessionHeader::default();
        CodexSource.absorb(&record, &mut header);
        assert!(!header.is_complete());
    }

    #[test]
    fn refuses_a_relative_working_directory() {
        let record: Value = serde_json::from_str(
            r#"{"type":"session_meta","payload":{"session_id":"a","cwd":"vox"}}"#,
        )
        .expect("fixture parses");
        let mut header = SessionHeader::default();
        CodexSource.absorb(&record, &mut header);
        assert!(header.recorded_cwd.is_none());
    }

    #[test]
    fn names_a_session_after_the_first_thing_the_person_typed() {
        let replayed_instructions: Value = serde_json::from_str(
            r##"{"type":"response_item","payload":{"type":"message","role":"user",
                "content":[{"type":"input_text","text":"# AGENTS.md instructions"}]}}"##,
        )
        .expect("fixture parses");
        assert_eq!(
            CodexSource.first_prompt(&replayed_instructions),
            None,
            "a replayed instruction file is not a prompt"
        );

        let typed: Value = serde_json::from_str(
            r#"{"type":"event_msg","payload":{"type":"user_message",
                "message":"Fix the terminal layout"}}"#,
        )
        .expect("fixture parses");
        assert_eq!(
            CodexSource.first_prompt(&typed).as_deref(),
            Some("Fix the terminal layout")
        );

        let legacy_typed: Value = serde_json::from_str(
            r#"{"type":"response_item","payload":{"type":"message","role":"user",
                "content":[{"type":"input_text","text":"Review this repository"}]}}"#,
        )
        .expect("fixture parses");
        assert_eq!(
            CodexSource.first_prompt(&legacy_typed).as_deref(),
            Some("Review this repository")
        );
    }

    #[test]
    fn skips_vendor_sidecar_files() {
        assert!(CodexSource.is_candidate("rollout-2026-09-06-abc.jsonl"));
        assert!(!CodexSource.is_candidate("rollout.settings.jsonl"));
        assert!(!CodexSource.is_candidate("notes.txt"));
    }
}
