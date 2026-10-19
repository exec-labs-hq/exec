//! Cursor Agent sessions.
//!
//! Layout observed on 2026-10-19, from real sessions:
//!
//! ```text
//! ~/.cursor/projects/<encoded folder>/agent-transcripts/<chat id>/<chat id>.jsonl
//! ~/.cursor/projects/<encoded folder>/.workspace-trusted
//! {"trustedAt":"2026-10-19T07:02:15.617Z","workspacePath":"/private/tmp/exec-probe-repo"}
//! {"role":"user","message":{"content":[{"type":"text","text":"<user_query>\nHi\n</user_query>"}]}}
//! ```
//!
//! The transcript records neither an id nor a folder. The chat id is the name of its
//! directory, and the exact folder is `workspacePath` in the trust marker Cursor writes
//! once per project; the encoded folder name is lossy and is never read. A project the
//! person never trusted has no marker and so no sessions here. Resume is
//! `cursor-agent --resume <chat id>`, from `cursor-agent --help`.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    is_jsonl_transcript, path_field, read_companion_json, string_field, text_parts,
    unwrap_user_query, AgentExperience, ResumeContract, SessionHeader, SessionSourceAdapter,
};

pub struct CursorSource;

impl SessionSourceAdapter for CursorSource {
    fn provider_id(&self) -> &'static str {
        "cursor"
    }

    fn display_name(&self) -> &'static str {
        "Cursor"
    }

    fn experience(&self) -> AgentExperience {
        AgentExperience::Terminal
    }

    fn roots(&self, home: &Path) -> Vec<PathBuf> {
        vec![home.join(".cursor/projects")]
    }

    fn is_candidate(&self, file_name: &str) -> bool {
        is_jsonl_transcript(file_name)
    }

    /// `<project>/agent-transcripts/<id>/<id>.jsonl`. Any other `.jsonl` in the tree, such
    /// as one belonging to a subagent, does not match this shape and gives no identity.
    fn absorb_companion(&self, transcript: &Path, header: &mut SessionHeader) {
        let Some(chat) = transcript.parent() else {
            return;
        };
        let id = chat.file_name().and_then(|name| name.to_str());
        if id != transcript.file_stem().and_then(|stem| stem.to_str()) {
            return;
        }
        let Some(transcripts) = chat.parent().filter(|dir| {
            dir.file_name()
                .is_some_and(|name| name == "agent-transcripts")
        }) else {
            return;
        };
        let Some(project) = transcripts.parent() else {
            return;
        };
        header.provider_session_id = id.map(str::to_string);
        let marker = project.join(".workspace-trusted");
        header.recorded_cwd =
            read_companion_json(&marker).and_then(|json| path_field(&json, "workspacePath"));
        header.missing_companion =
            header.recorded_cwd.is_none() && std::fs::symlink_metadata(&marker).is_err();
    }

    fn absorb(&self, _record: &Value, _header: &mut SessionHeader) {}

    fn first_prompt(&self, record: &Value) -> Option<String> {
        if string_field(record, "role").as_deref() != Some("user") {
            return None;
        }
        text_parts(record.get("message")?.get("content")?)
            .into_iter()
            .find_map(unwrap_user_query)
    }

    fn resume(&self) -> ResumeContract {
        ResumeContract::TerminalAgent {
            curated_agent_id: "cursor",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "9c7aed8f-01e9-4ff9-9c5c-641baabec873";

    /// `<root>/<encoded folder>/agent-transcripts/<id>/<id>.jsonl`, with or without the
    /// trust marker beside `agent-transcripts`.
    fn chat(marker: Option<&str>) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("private-tmp-exec-probe-repo");
        let folder = project.join("agent-transcripts").join(ID);
        std::fs::create_dir_all(&folder).unwrap();
        let transcript = folder.join(format!("{ID}.jsonl"));
        std::fs::write(&transcript, "{}\n").unwrap();
        if let Some(marker) = marker {
            std::fs::write(project.join(".workspace-trusted"), marker).unwrap();
        }
        (dir, transcript)
    }

    const MARKER: &str = r#"{
  "trustedAt": "2026-10-19T07:02:15.617Z",
  "workspacePath": "/private/tmp/exec-probe-repo",
  "trustMethod": "cli-flag"
}"#;

    #[test]
    fn the_chat_id_is_its_directory_and_the_folder_is_the_trust_marker() {
        let (_dir, transcript) = chat(Some(MARKER));
        let mut header = SessionHeader::default();
        CursorSource.absorb_companion(&transcript, &mut header);
        assert!(header.is_complete());
        assert_eq!(header.provider_session_id.as_deref(), Some(ID));
        assert_eq!(
            header.recorded_cwd.as_deref(),
            Some(Path::new("/private/tmp/exec-probe-repo"))
        );
    }

    #[test]
    fn an_untrusted_project_has_no_folder_and_the_encoded_name_is_not_used() {
        let (_dir, transcript) = chat(None);
        let mut header = SessionHeader::default();
        CursorSource.absorb_companion(&transcript, &mut header);
        assert!(!header.is_complete());
        assert!(header.missing_companion);
    }

    #[test]
    fn a_jsonl_that_is_not_a_chat_transcript_gives_no_identity() {
        let (dir, transcript) = chat(Some(MARKER));
        let subagent = transcript
            .parent()
            .unwrap()
            .join("subagents")
            .join("other.jsonl");
        std::fs::create_dir_all(subagent.parent().unwrap()).unwrap();
        std::fs::write(&subagent, "{}\n").unwrap();
        let mut header = SessionHeader::default();
        CursorSource.absorb_companion(&subagent, &mut header);
        assert!(header.provider_session_id.is_none());
        drop(dir);
    }

    #[test]
    fn the_prompt_is_inside_the_user_query_wrapper() {
        let record: Value = serde_json::from_str(
            r#"{"role":"user","message":{"content":[{"type":"text","text":"<timestamp>Monday, Oct 19, 2026</timestamp>\n<user_query>\nRead README.md\n</user_query>"}]}}"#,
        )
        .expect("fixture parses");
        assert_eq!(
            CursorSource.first_prompt(&record).as_deref(),
            Some("Read README.md")
        );
        let reply: Value = serde_json::from_str(
            r#"{"role":"assistant","message":{"content":[{"type":"text","text":"Done."}]}}"#,
        )
        .expect("fixture parses");
        assert_eq!(CursorSource.first_prompt(&reply), None);
    }
}
