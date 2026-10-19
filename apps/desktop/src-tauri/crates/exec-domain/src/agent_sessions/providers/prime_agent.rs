//! Prime Agent sessions.
//!
//! Layout observed on 2026-10-19:
//!
//! ```text
//! ~/.prime/agent/sessions/<uuid>.jsonl          one file per session, named by its id
//! ~/.prime/agent/sessions/<uuid>.window-cache.json   sidecars, never transcripts
//! {"type":"session","version":3,"id":"01a152f9-...","cwd":"/private/tmp/exec-probe-repo"}
//! ```
//!
//! Prime Agent writes Pi's session format, so the records are read by Pi's own functions.
//! Its resume contract was verified on the same date by resuming a real session by id:
//! `prime-agent --resume <id>` continued it and remembered the first message.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::pi::{absorb_pi_format, pi_format_first_prompt};
use super::{
    is_jsonl_transcript, AgentExperience, ResumeContract, SessionHeader, SessionSourceAdapter,
};

pub struct PrimeAgentSource;

impl SessionSourceAdapter for PrimeAgentSource {
    fn provider_id(&self) -> &'static str {
        "prime_agent"
    }

    fn display_name(&self) -> &'static str {
        "Prime Agent"
    }

    fn experience(&self) -> AgentExperience {
        AgentExperience::Terminal
    }

    fn roots(&self, home: &Path) -> Vec<PathBuf> {
        vec![home.join(".prime/agent/sessions")]
    }

    fn is_candidate(&self, file_name: &str) -> bool {
        is_jsonl_transcript(file_name)
    }

    fn absorb(&self, record: &Value, header: &mut SessionHeader) {
        absorb_pi_format(record, header);
    }

    fn first_prompt(&self, record: &Value) -> Option<String> {
        pi_format_first_prompt(record)
    }

    fn resume(&self) -> ResumeContract {
        ResumeContract::TerminalAgent {
            curated_agent_id: "prime_agent",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The first rows of a real Prime Agent session, shortened.
    fn header_of(rows: &[&str]) -> SessionHeader {
        let mut header = SessionHeader::default();
        for row in rows {
            let record: Value = serde_json::from_str(row).expect("fixture parses");
            PrimeAgentSource.absorb(&record, &mut header);
            if header.first_prompt.is_none() {
                header.first_prompt = PrimeAgentSource.first_prompt(&record);
            }
        }
        header
    }

    #[test]
    fn a_real_session_gives_its_id_folder_and_first_prompt() {
        let header = header_of(&[
            r#"{"type":"session","version":3,"id":"01a152f9-2756","timestamp":"2026-10-19T07:03:42.678Z","cwd":"/private/tmp/exec-probe-repo","rlmDepth":0}"#,
            r#"{"type":"custom_message","customType":"harness_digest","content":"[harness-digest]\n\nThe persistent memories","display":false,"id":"a","parentId":"b","timestamp":"2026-10-19T07:03:42.800Z"}"#,
            r#"{"type":"message","id":"c","parentId":"a","timestamp":"2026-10-19T07:03:43.000Z","message":{"role":"user","content":[{"text":"Read README.md","type":"text"}],"timestamp":1792393423000}}"#,
        ]);
        assert!(header.is_complete());
        assert_eq!(header.provider_session_id.as_deref(), Some("01a152f9-2756"));
        assert_eq!(header.first_prompt.as_deref(), Some("Read README.md"));
    }

    #[test]
    fn sidecars_are_not_candidates() {
        assert!(PrimeAgentSource.is_candidate("01a152f9-2756.jsonl"));
        assert!(!PrimeAgentSource.is_candidate("01a152f9-2756.window-cache.json"));
        assert!(!PrimeAgentSource.is_candidate("01a152f9-2756.info-cache.json"));
    }
}
