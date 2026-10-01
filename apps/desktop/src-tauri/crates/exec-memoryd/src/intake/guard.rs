//! Validation and sensitive-data protection for direct writes.

use exec_memory_protocol::{MemoryDraft, RawDraft, RefusedReason};

use crate::ingest::redact::scrub_secrets;

pub fn tidy_agent_draft(raw: RawDraft) -> Result<MemoryDraft, RefusedReason> {
    let draft = MemoryDraft::tidy(raw).map_err(RefusedReason::InvalidForm)?;
    if contains_sensitive_text(&draft) {
        return Err(RefusedReason::Sensitive);
    }
    Ok(draft)
}

fn changed_by_redaction(value: &str) -> bool {
    scrub_secrets(value, None, None).content != value
}

fn contains_sensitive_text(draft: &MemoryDraft) -> bool {
    changed_by_redaction(&draft.title)
        || draft.lines.iter().any(|line| changed_by_redaction(line))
        || draft.labels.iter().any(|label| changed_by_redaction(label))
        || draft
            .applies_when
            .as_deref()
            .is_some_and(changed_by_redaction)
        || draft
            .refs
            .iter()
            .any(|reference| changed_by_redaction(reference))
}
