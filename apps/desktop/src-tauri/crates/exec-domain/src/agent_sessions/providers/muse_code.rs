//! Muse Code sessions.
//!
//! Muse Code stores session transcripts under `~/.local/share/muse/sessions/YYYY/MM/<id>/session.jsonl`
//! (or `$XDG_DATA_HOME/muse/sessions`). Each record is a JSON envelope with `record_type: "event"`,
//! `payload_type`, `payload`, `recorded_at`, and `stream: { kind: "session", id }`.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    is_authored_prompt, is_jsonl_transcript, path_field, string_field, AgentExperience,
    ResumeContract, SessionHeader, SessionSourceAdapter,
};

pub struct MuseCodeSource;

impl SessionSourceAdapter for MuseCodeSource {
    fn provider_id(&self) -> &'static str {
        "muse_code"
    }

    fn display_name(&self) -> &'static str {
        "Muse Code"
    }

    fn experience(&self) -> AgentExperience {
        AgentExperience::Managed
    }

    fn roots(&self, home: &Path) -> Vec<PathBuf> {
        vec![home.join(".local/share/muse/sessions")]
    }

    fn is_candidate(&self, file_name: &str) -> bool {
        is_jsonl_transcript(file_name)
    }

    fn absorb(&self, record: &Value, header: &mut SessionHeader) {
        if header.provider_session_id.is_none() {
            header.provider_session_id = record
                .get("stream")
                .and_then(|stream| string_field(stream, "id"));
        }
        if header.recorded_cwd.is_none()
            && string_field(record, "payload_type").as_deref() == Some("runtime.session.metadata")
        {
            header.recorded_cwd = record
                .get("payload")
                .and_then(|p| p.get("record"))
                .and_then(|r| path_field(r, "workspace_root"));
        }
        if header.created_at.is_none() {
            if let Some(micros) = record.get("recorded_at").and_then(Value::as_i64) {
                header.created_at = Some(if micros > 1_000_000_000_000_000 {
                    micros / 1_000_000
                } else if micros > 1_000_000_000_000 {
                    micros / 1_000
                } else {
                    micros
                });
            }
        }
    }

    fn first_prompt(&self, record: &Value) -> Option<String> {
        if string_field(record, "payload_type").as_deref() != Some("conversation.user_message") {
            return None;
        }
        let text = record
            .get("payload")
            .and_then(|p| string_field(p, "text"))?;
        let trimmed = text.trim();
        is_authored_prompt(trimmed).then(|| trimmed.to_string())
    }

    fn resume(&self) -> ResumeContract {
        ResumeContract::ManagedAdapter
    }
}
