//! GitHub Copilot CLI sessions.
//!
//! Layout observed on 2026-10-19, from real sessions:
//!
//! ```text
//! ~/.copilot/session-state/<uuid>/events.jsonl
//! {"type":"session.start","data":{"sessionId":"7babb1d1-...","startTime":"2026-10-18T18:49:33.347Z",
//!  "context":{"cwd":"/private/tmp/exec-probe-repo","gitRoot":"/private/tmp/exec-probe-repo"}}}
//! {"type":"user.message","data":{"content":"Hi, how are you?","transformedContent":"..."}}
//! ```
//!
//! `session.start` names the session and the folder. `content` is what the person typed;
//! `transformedContent` adds Copilot's own context and is never read. Resume was verified on
//! 2026-10-19: `copilot --resume <id>` continued a real session and remembered its first
//! message.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    has_type, is_authored_prompt, path_field, string_field, timestamp_field, AgentExperience,
    ResumeContract, SessionHeader, SessionSourceAdapter,
};

pub struct CopilotSource;

impl SessionSourceAdapter for CopilotSource {
    fn provider_id(&self) -> &'static str {
        "copilot"
    }

    fn display_name(&self) -> &'static str {
        "Copilot"
    }

    fn experience(&self) -> AgentExperience {
        AgentExperience::Terminal
    }

    fn roots(&self, home: &Path) -> Vec<PathBuf> {
        vec![home.join(".copilot/session-state")]
    }

    fn is_candidate(&self, file_name: &str) -> bool {
        file_name == "events.jsonl"
    }

    fn absorb(&self, record: &Value, header: &mut SessionHeader) {
        if !has_type(record, "session.start") {
            return;
        }
        let Some(data) = record.get("data") else {
            return;
        };
        header.provider_session_id =
            string_field(data, "sessionId").or(header.provider_session_id.take());
        header.created_at = timestamp_field(data, "startTime").or(header.created_at);
        let context = data.get("context");
        header.recorded_cwd = context
            .and_then(|context| path_field(context, "cwd"))
            .or_else(|| context.and_then(|context| path_field(context, "gitRoot")))
            .or(header.recorded_cwd.take());
    }

    fn first_prompt(&self, record: &Value) -> Option<String> {
        if !has_type(record, "user.message") {
            return None;
        }
        let text = string_field(record.get("data")?, "content")?;
        is_authored_prompt(&text).then_some(text)
    }

    fn resume(&self) -> ResumeContract {
        ResumeContract::TerminalAgent {
            curated_agent_id: "copilot",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(row: &str) -> Value {
        serde_json::from_str(row).expect("fixture parses")
    }

    #[test]
    fn session_start_gives_identity_folder_and_start_time() {
        let mut header = SessionHeader::default();
        CopilotSource.absorb(
            &parse(
                r#"{"type":"session.start","data":{"sessionId":"7babb1d1","version":1,"startTime":"2026-10-18T18:49:33.347Z","context":{"cwd":"/private/tmp/exec-probe-repo","gitRoot":"/private/tmp/exec-probe-repo","repository":"exec-probe/session-probe"}}}"#,
            ),
            &mut header,
        );
        assert!(header.is_complete());
        assert_eq!(header.provider_session_id.as_deref(), Some("7babb1d1"));
        assert!(header.created_at.is_some());
    }

    #[test]
    fn the_git_root_stands_in_when_no_working_folder_was_recorded() {
        let mut header = SessionHeader::default();
        CopilotSource.absorb(
            &parse(
                r#"{"type":"session.start","data":{"sessionId":"a","context":{"gitRoot":"/Users/me/vox"}}}"#,
            ),
            &mut header,
        );
        assert_eq!(
            header.recorded_cwd.as_deref(),
            Some(Path::new("/Users/me/vox"))
        );
    }

    #[test]
    fn the_prompt_is_what_was_typed_not_what_copilot_added() {
        let prompt = CopilotSource.first_prompt(&parse(
            r#"{"type":"user.message","data":{"content":"Fix the build","transformedContent":"<current_datetime>2026-10-02</current_datetime>\n\nFix the build","messageId":"m1"}}"#,
        ));
        assert_eq!(prompt.as_deref(), Some("Fix the build"));
        assert_eq!(
            CopilotSource.first_prompt(&parse(r#"{"type":"hook.start","data":{}}"#)),
            None
        );
    }

    #[test]
    fn only_the_event_log_is_a_candidate() {
        assert!(CopilotSource.is_candidate("events.jsonl"));
        assert!(!CopilotSource.is_candidate("workspace.yaml"));
    }
}
