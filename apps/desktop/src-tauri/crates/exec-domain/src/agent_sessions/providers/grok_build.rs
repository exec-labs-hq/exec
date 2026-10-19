//! Grok Build sessions.
//!
//! Layout observed on 2026-10-19, from real sessions:
//!
//! ```text
//! ~/.grok/sessions/<url-encoded folder>/<uuid>/chat_history.jsonl   the transcript
//! ~/.grok/sessions/<url-encoded folder>/<uuid>/summary.json         identity and folder
//! {"info":{"id":"01a152f9-...","cwd":"/private/tmp/exec-probe-repo"},
//!  "generated_title":"Read README.md first line","created_at":"2026-10-19T07:03:42.850493Z"}
//! ```
//!
//! The transcript names neither the session nor its folder, and `summary.json` is a
//! pretty-printed document, not JSON lines, so it is read whole as a companion file. The
//! folder is the exact `info.cwd`; the url-encoded directory name is never used. A person's
//! prompt is a `user` row with a `prompt_index`, wrapped in `<user_query>`. Resume was
//! verified on 2026-10-19: `grok --resume <id>` continued a real session and remembered its
//! first message.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    path_field, read_companion_json, string_field, text_parts, timestamp_field, unwrap_user_query,
    AgentExperience, ResumeContract, SessionHeader, SessionSourceAdapter,
};

pub struct GrokBuildSource;

impl SessionSourceAdapter for GrokBuildSource {
    fn provider_id(&self) -> &'static str {
        "grok_build"
    }

    fn display_name(&self) -> &'static str {
        "Grok Build"
    }

    fn experience(&self) -> AgentExperience {
        AgentExperience::Terminal
    }

    fn roots(&self, home: &Path) -> Vec<PathBuf> {
        vec![home.join(".grok/sessions")]
    }

    fn is_candidate(&self, file_name: &str) -> bool {
        file_name == "chat_history.jsonl"
    }

    fn absorb_companion(&self, transcript: &Path, header: &mut SessionHeader) {
        let Some(companion) = transcript
            .parent()
            .map(|session| session.join("summary.json"))
        else {
            return;
        };
        let Some(summary) = read_companion_json(&companion) else {
            header.missing_companion = std::fs::symlink_metadata(&companion).is_err();
            return;
        };
        let info = summary.get("info");
        header.provider_session_id = info.and_then(|info| string_field(info, "id"));
        header.recorded_cwd = info.and_then(|info| path_field(info, "cwd"));
        header.title = string_field(&summary, "generated_title");
        header.created_at = timestamp_field(&summary, "created_at");
    }

    /// The transcript carries nothing the header needs; everything came from the summary.
    fn absorb(&self, _record: &Value, _header: &mut SessionHeader) {}

    fn first_prompt(&self, record: &Value) -> Option<String> {
        if string_field(record, "type").as_deref() != Some("user")
            || record.get("prompt_index").is_none()
        {
            return None;
        }
        text_parts(record.get("content")?)
            .into_iter()
            .find_map(unwrap_user_query)
    }

    fn resume(&self) -> ResumeContract {
        ResumeContract::TerminalAgent {
            curated_agent_id: "grok_build",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A real `summary.json`, shortened. Grok pretty-prints it over many lines.
    const SUMMARY: &str = r#"{
  "info": {
    "id": "01a152f9-27f6",
    "cwd": "/private/tmp/exec-probe-repo"
  },
  "session_summary": "Read README.md first line",
  "created_at": "2026-10-19T07:03:42.850493Z",
  "generated_title": "Read README.md first line"
}"#;

    fn session_dir(summary: Option<&str>) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let session = dir
            .path()
            .join("%2Fprivate%2Ftmp%2Fexec-probe-repo/01a152f9-27f6");
        std::fs::create_dir_all(&session).unwrap();
        let transcript = session.join("chat_history.jsonl");
        std::fs::write(&transcript, "{}\n").unwrap();
        if let Some(summary) = summary {
            std::fs::write(session.join("summary.json"), summary).unwrap();
        }
        (dir, transcript)
    }

    #[test]
    fn the_summary_beside_the_transcript_gives_identity_folder_and_title() {
        let (_dir, transcript) = session_dir(Some(SUMMARY));
        let mut header = SessionHeader::default();
        GrokBuildSource.absorb_companion(&transcript, &mut header);
        assert!(header.is_complete());
        assert_eq!(header.provider_session_id.as_deref(), Some("01a152f9-27f6"));
        assert_eq!(
            header.recorded_cwd.as_deref(),
            Some(Path::new("/private/tmp/exec-probe-repo"))
        );
        assert_eq!(header.title.as_deref(), Some("Read README.md first line"));
    }

    #[test]
    fn a_session_with_no_summary_is_not_guessed_from_its_directory_name() {
        let (_dir, transcript) = session_dir(None);
        let mut header = SessionHeader::default();
        GrokBuildSource.absorb_companion(&transcript, &mut header);
        assert!(!header.is_complete());
        assert!(header.missing_companion);
    }

    #[test]
    fn only_a_typed_prompt_row_is_a_prompt() {
        let parse = |row: &str| serde_json::from_str::<Value>(row).expect("fixture parses");
        let typed = parse(
            r#"{"type":"user","content":[{"type":"text","text":"<user_query>\nWhy is the build red?\n</user_query>"}],"prompt_index":0}"#,
        );
        assert_eq!(
            GrokBuildSource.first_prompt(&typed).as_deref(),
            Some("Why is the build red?")
        );
        let injected = parse(
            r#"{"type":"user","content":[{"type":"text","text":"<user_info>\nOS Version: macos\n</user_info>"}]}"#,
        );
        assert_eq!(GrokBuildSource.first_prompt(&injected), None);
        let reminder = parse(
            r#"{"type":"user","content":[{"type":"text","text":"<system-reminder>skills</system-reminder>"}],"synthetic_reason":"system_reminder"}"#,
        );
        assert_eq!(GrokBuildSource.first_prompt(&reminder), None);
    }

    #[test]
    fn only_the_transcript_is_a_candidate() {
        assert!(GrokBuildSource.is_candidate("chat_history.jsonl"));
        assert!(!GrokBuildSource.is_candidate("updates.jsonl"));
        assert!(!GrokBuildSource.is_candidate("summary.json"));
    }
}
