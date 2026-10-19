//! Command Code sessions.
//!
//! Layout observed on 2026-10-19:
//!
//! ```text
//! ~/.commandcode/projects/<encoded folder>/<uuid>.jsonl
//! ~/.commandcode/projects/<encoded folder>/<uuid>.checkpoints.jsonl   not a transcript
//! {"type":"session","version":3,"id":"568a24cc-...","cwd":"/Users/me/Desktop/vox"}
//! ```
//!
//! Command Code writes Pi's session format, so the records are read by Pi's own functions.
//! The encoded folder name is lossy and is never used; the session record names the folder.
//! Resume is `command-code --resume <id>`, from `command-code --help`.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::pi::{absorb_pi_format, pi_format_first_prompt};
use super::{
    is_jsonl_transcript, AgentExperience, ResumeContract, SessionHeader, SessionSourceAdapter,
};

pub struct CommandCodeSource;

impl SessionSourceAdapter for CommandCodeSource {
    fn provider_id(&self) -> &'static str {
        "command_code"
    }

    fn display_name(&self) -> &'static str {
        "Command Code"
    }

    fn experience(&self) -> AgentExperience {
        AgentExperience::Terminal
    }

    fn roots(&self, home: &Path) -> Vec<PathBuf> {
        vec![home.join(".commandcode/projects")]
    }

    fn is_candidate(&self, file_name: &str) -> bool {
        is_jsonl_transcript(file_name) && !file_name.ends_with(".checkpoints.jsonl")
    }

    fn absorb(&self, record: &Value, header: &mut SessionHeader) {
        absorb_pi_format(record, header);
    }

    fn first_prompt(&self, record: &Value) -> Option<String> {
        pi_format_first_prompt(record)
    }

    fn resume(&self) -> ResumeContract {
        ResumeContract::TerminalAgent {
            curated_agent_id: "command_code",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_session_record_names_the_folder_and_checkpoints_are_not_transcripts() {
        let record: Value = serde_json::from_str(
            r#"{"type":"session","version":3,"id":"568a24cc","timestamp":"2026-09-07T09:57:06.556Z","cwd":"/Users/me/Desktop/vox"}"#,
        )
        .expect("fixture parses");
        let mut header = SessionHeader::default();
        CommandCodeSource.absorb(&record, &mut header);
        assert!(header.is_complete());
        assert!(CommandCodeSource.is_candidate("568a24cc.jsonl"));
        assert!(!CommandCodeSource.is_candidate("568a24cc.checkpoints.jsonl"));
    }
}
