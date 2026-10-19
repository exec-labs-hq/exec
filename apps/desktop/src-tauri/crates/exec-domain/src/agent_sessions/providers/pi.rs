//! Pi agent sessions.
//!
//! Layout observed on 2026-09-07:
//!
//! ```text
//! ~/.pi/agent/sessions/-Users-abdulmaajith-Desktop-vox/<file>
//! {"type":"session","version":3,"id":"01a07b5c-...","cwd":"/Users/.../vox"}
//! ```
//!
//! `version` is the vendor's own record version. It is read and refused when it
//! is newer than what this adapter was written against, because a record from
//! the future may mean something this build does not understand and a partial
//! interpretation of somebody's history is worse than an honest omission.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    has_type, path_field, string_field, timestamp_field, AgentExperience, ResumeContract,
    SessionHeader, SessionSourceAdapter,
};

/// The highest `version` this adapter claims to understand.
const MAX_SESSION_RECORD_VERSION: u64 = 3;

pub struct PiSource;

/// Fold one record of Pi's session format into a header. Prime Agent and Command Code write
/// the same format, so their providers call this too instead of copying it.
pub(super) fn absorb_pi_format(record: &Value, header: &mut SessionHeader) {
    if !has_type(record, "session") {
        return;
    }
    let version = record.get("version").and_then(Value::as_u64).unwrap_or(0);
    if version > MAX_SESSION_RECORD_VERSION {
        return;
    }
    header.provider_session_id = string_field(record, "id").or(header.provider_session_id.take());
    header.recorded_cwd = path_field(record, "cwd").or(header.recorded_cwd.take());
    header.created_at = timestamp_field(record, "timestamp").or(header.created_at);
}

/// Pi nests an ordinary role message under `message`, and it injects no instruction replay
/// ahead of it, so the first user message is the prompt.
pub(super) fn pi_format_first_prompt(record: &Value) -> Option<String> {
    if !has_type(record, "message") {
        return None;
    }
    super::authored_user_text(record.get("message")?)
}

impl SessionSourceAdapter for PiSource {
    fn provider_id(&self) -> &'static str {
        // Matches `PI_HARNESS_ID`.
        "pi"
    }

    fn display_name(&self) -> &'static str {
        "Pi"
    }

    fn experience(&self) -> AgentExperience {
        AgentExperience::Managed
    }

    fn roots(&self, home: &Path) -> Vec<PathBuf> {
        vec![home.join(".pi/agent/sessions")]
    }

    fn is_candidate(&self, file_name: &str) -> bool {
        // Pi does not suffix its session files, so anything that is not an
        // obvious sidecar is a candidate and the header decides.
        !file_name.starts_with('.') && !file_name.ends_with(".tmp") && !file_name.ends_with(".bak")
    }

    fn absorb(&self, record: &Value, header: &mut SessionHeader) {
        absorb_pi_format(record, header);
    }

    fn first_prompt(&self, record: &Value) -> Option<String> {
        pi_format_first_prompt(record)
    }

    fn resume_locator(&self, source_path: &Path, _provider_session_id: &str) -> Option<String> {
        // Pi's switchSession RPC takes `sessionPath`, not the UUID written in
        // its `session` record. The source path is scanner-owned, has already
        // passed the fixed-root walk, and is revalidated before a resume.
        source_path
            .to_str()
            .filter(|path| !path.is_empty() && path.len() <= 4096)
            .map(str::to_string)
    }

    fn resume(&self) -> ResumeContract {
        ResumeContract::ManagedAdapter
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_identity_from_the_session_record() {
        let record: Value = serde_json::from_str(
            r#"{"type":"session","version":3,"id":"01a07b5c","timestamp":"2026-09-07T10:14:28.573Z","cwd":"/Users/x/vox"}"#,
        )
        .expect("fixture parses");
        let mut header = SessionHeader::default();
        PiSource.absorb(&record, &mut header);
        assert!(header.is_complete());
        assert_eq!(header.provider_session_id.as_deref(), Some("01a07b5c"));
    }

    #[test]
    fn a_record_from_a_future_version_is_refused_rather_than_guessed() {
        let record: Value = serde_json::from_str(
            r#"{"type":"session","version":99,"id":"01a07b5c","cwd":"/Users/x/vox"}"#,
        )
        .expect("fixture parses");
        let mut header = SessionHeader::default();
        PiSource.absorb(&record, &mut header);
        assert!(!header.is_complete());
    }

    #[test]
    fn sidecars_are_not_candidates() {
        assert!(PiSource.is_candidate("01a07b5c"));
        assert!(!PiSource.is_candidate(".DS_Store"));
        assert!(!PiSource.is_candidate("01a07b5c.bak"));
    }

    #[test]
    fn resumes_with_the_session_file_not_the_provider_uuid() {
        let source = Path::new("/Users/x/.pi/agent/sessions/project/session.jsonl");
        assert_eq!(
            PiSource.resume_locator(source, "01a07b5c"),
            Some(source.display().to_string())
        );
    }
}
