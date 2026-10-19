//! Qwen Code sessions.
//!
//! Layout observed on 2026-10-19, from real sessions:
//!
//! ```text
//! ~/.qwen/projects/<encoded folder>/chats/<uuid>.jsonl
//! ~/.qwen/projects/<encoded folder>/chats/<uuid>.ledger.jsonl    not a transcript
//! ~/.qwen/projects/<encoded folder>/chats/<uuid>.runtime.json    not a transcript
//! {"sessionId":"5dbbc794-...","timestamp":"2026-10-18T18:57:12.880Z","type":"user",
//!  "provenance":"real_user","cwd":"/private/tmp/exec-probe-repo",
//!  "message":{"role":"user","parts":[{"text":"Hi, how are you?"}]}}
//! ```
//!
//! Every record names its session and folder, so the first one settles identity. Only a
//! `user` record with `provenance: real_user` is something a person typed; the rest are
//! system and tool records. Resume is `qwen --resume <id>`, from `qwen --help`.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    is_authored_prompt, is_jsonl_transcript, path_field, string_field, text_parts, timestamp_field,
    AgentExperience, ResumeContract, SessionHeader, SessionSourceAdapter,
};

pub struct QwenCodeSource;

impl SessionSourceAdapter for QwenCodeSource {
    fn provider_id(&self) -> &'static str {
        "qwen_code"
    }

    fn display_name(&self) -> &'static str {
        "Qwen Code"
    }

    fn experience(&self) -> AgentExperience {
        AgentExperience::Terminal
    }

    fn roots(&self, home: &Path) -> Vec<PathBuf> {
        vec![home.join(".qwen/projects")]
    }

    fn is_candidate(&self, file_name: &str) -> bool {
        is_jsonl_transcript(file_name) && !file_name.ends_with(".ledger.jsonl")
    }

    fn absorb(&self, record: &Value, header: &mut SessionHeader) {
        // The first value wins and never changes: two ids in one file means the file is
        // not what this provider understands.
        if header.provider_session_id.is_none() {
            header.provider_session_id = string_field(record, "sessionId");
        }
        if header.recorded_cwd.is_none() {
            header.recorded_cwd = path_field(record, "cwd");
        }
        if header.created_at.is_none() {
            header.created_at = timestamp_field(record, "timestamp");
        }
    }

    fn first_prompt(&self, record: &Value) -> Option<String> {
        if string_field(record, "type").as_deref() != Some("user")
            || string_field(record, "provenance").as_deref() != Some("real_user")
        {
            return None;
        }
        let text = text_parts(record.get("message")?.get("parts")?).join(" ");
        let text = text.trim();
        is_authored_prompt(text).then(|| text.to_string())
    }

    fn resume(&self) -> ResumeContract {
        ResumeContract::TerminalAgent {
            curated_agent_id: "qwen_code",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const USER: &str = r#"{"uuid":"u1","sessionId":"5dbbc794","timestamp":"2026-10-18T18:57:12.880Z","type":"user","provenance":"real_user","cwd":"/private/tmp/exec-probe-repo","version":"0.24.5","message":{"role":"user","parts":[{"text":"Hi, how are you?"}]}}"#;
    const SYSTEM: &str = r#"{"uuid":"s1","sessionId":"5dbbc794","timestamp":"2026-10-18T18:57:12.888Z","type":"system","provenance":"system","cwd":"/private/tmp/exec-probe-repo","subtype":"ui_telemetry"}"#;

    fn parse(row: &str) -> Value {
        serde_json::from_str(row).expect("fixture parses")
    }

    #[test]
    fn the_first_record_gives_identity_and_a_typed_message_gives_the_prompt() {
        let mut header = SessionHeader::default();
        QwenCodeSource.absorb(&parse(USER), &mut header);
        assert!(header.is_complete());
        assert_eq!(header.provider_session_id.as_deref(), Some("5dbbc794"));
        assert_eq!(
            QwenCodeSource.first_prompt(&parse(USER)).as_deref(),
            Some("Hi, how are you?")
        );
    }

    #[test]
    fn system_records_are_not_prompts() {
        assert_eq!(QwenCodeSource.first_prompt(&parse(SYSTEM)), None);
    }

    #[test]
    fn ledgers_and_runtime_files_are_not_transcripts() {
        assert!(QwenCodeSource.is_candidate("5dbbc794.jsonl"));
        assert!(!QwenCodeSource.is_candidate("5dbbc794.ledger.jsonl"));
        assert!(!QwenCodeSource.is_candidate("5dbbc794.runtime.json"));
    }
}
