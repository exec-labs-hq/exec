//! Droid (Factory) sessions.
//!
//! Layout observed on 2026-09-07:
//!
//! ```text
//! ~/.factory/sessions/-Users-abdulmaajith-Desktop-vox/<uuid>.jsonl
//! {"type":"session_start","id":"94954606-...","title":"hi","version":2,
//!  "cwd":"/Users/.../vox", ...}
//! ```
//!
//! Droid is the Terminal-experience provider in the first release. Its resume
//! contract was verified against `droid --help` on the same date:
//! `-r, --resume [sessionId]`. The argv template lives with the curated agent
//! descriptor in `terminal_agents.rs`, beside the launch argv it belongs with,
//! so a resume can never be assembled from anything a renderer or a transcript
//! supplied.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    has_type, is_jsonl_transcript, path_field, string_field, AgentExperience, ResumeContract,
    SessionHeader, SessionSourceAdapter,
};

/// The highest `version` on a `session_start` record this adapter understands.
const MAX_SESSION_RECORD_VERSION: u64 = 2;

pub struct DroidSource;

impl SessionSourceAdapter for DroidSource {
    fn provider_id(&self) -> &'static str {
        "droid"
    }

    fn display_name(&self) -> &'static str {
        "Droid"
    }

    fn experience(&self) -> AgentExperience {
        AgentExperience::Terminal
    }

    fn roots(&self, home: &Path) -> Vec<PathBuf> {
        vec![home.join(".factory/sessions")]
    }

    fn is_candidate(&self, file_name: &str) -> bool {
        // `<uuid>.settings.json` and `.bak` sit beside the transcript.
        is_jsonl_transcript(file_name)
    }

    fn absorb(&self, record: &Value, header: &mut SessionHeader) {
        if !has_type(record, "session_start") {
            return;
        }
        let version = record.get("version").and_then(Value::as_u64).unwrap_or(0);
        if version > MAX_SESSION_RECORD_VERSION {
            return;
        }
        header.provider_session_id =
            string_field(record, "id").or(header.provider_session_id.take());
        header.recorded_cwd = path_field(record, "cwd").or(header.recorded_cwd.take());
        // Droid asks for a title up front, so it is usually the most useful
        // label in the whole catalog. It is still provider-authored text and is
        // sanitized before it reaches a row.
        header.title = string_field(record, "title").or(header.title.take());
    }

    /// Droid usually writes a real `title` in `session_start`, so this is the
    /// fallback for the sessions where it did not. Its opening records include
    /// empty hook messages and a `<system-reminder>` context block, all of
    /// which the authored-prompt filter drops.
    fn first_prompt(&self, record: &Value) -> Option<String> {
        if !has_type(record, "message") {
            return None;
        }
        super::authored_user_text(record.get("message")?)
    }

    fn resume(&self) -> ResumeContract {
        ResumeContract::TerminalAgent {
            curated_agent_id: "droid",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_identity_and_title_from_session_start() {
        let record: Value = serde_json::from_str(
            r#"{"type":"session_start","id":"94954606","title":"hi","owner":"x","version":2,
                "cwd":"/Users/x/vox"}"#,
        )
        .expect("fixture parses");
        let mut header = SessionHeader::default();
        DroidSource.absorb(&record, &mut header);
        assert!(header.is_complete());
        assert_eq!(header.title.as_deref(), Some("hi"));
    }

    #[test]
    fn a_newer_record_version_is_refused() {
        let record: Value = serde_json::from_str(
            r#"{"type":"session_start","id":"a","version":9,"cwd":"/Users/x/vox"}"#,
        )
        .expect("fixture parses");
        let mut header = SessionHeader::default();
        DroidSource.absorb(&record, &mut header);
        assert!(!header.is_complete());
    }

    #[test]
    fn settings_sidecars_are_not_candidates() {
        assert!(DroidSource.is_candidate("94954606.jsonl"));
        assert!(!DroidSource.is_candidate("94954606.settings.json"));
        assert!(!DroidSource.is_candidate("94954606.settings.json.bak"));
    }
}
