//! The inbox row of a paused pursuit, built in one place.
//!
//! The pause transaction and the boot repair both call this, so the row they
//! write is the same row, never two spellings of one fact.

use crate::loops::failure::{PauseCode, PauseFacts, NOTICE_BODY_CHARS};
use crate::store::notifications::NotificationWrite;

/// What the inbox needs about one paused Run.
pub(in crate::store) struct PausedRun<'a> {
    pub loop_id: &'a str,
    pub loop_name: &'a str,
    pub repository_id: &'a str,
    pub pursuit_id: &'a str,
    pub run_id: &'a str,
    pub code: PauseCode,
    /// The saved issue line, already sanitized.
    pub issue: &'a str,
    pub occurred_at_ms: i64,
}

/// One notification per `(pursuit, cause)`.
pub(in crate::store) fn pause_notification(paused: &PausedRun<'_>) -> NotificationWrite {
    let copy = paused.code.copy(&PauseFacts::default(), None);
    let kind = paused.code.notification_kind();
    let cleanup = paused.code == PauseCode::CloseFailed;
    let title = if cleanup {
        format!("{}: agent cleanup needs a look", paused.loop_name)
    } else {
        format!("{} paused: {}", paused.loop_name, copy.cause)
    };
    let params = serde_json::json!({
        "loopId": paused.loop_id,
        "loopName": paused.loop_name,
        "pursuitId": paused.pursuit_id,
        "runId": paused.run_id,
        "reason": paused.code.as_str(),
        "title": title,
        "happened": if cleanup { "Exec could not confirm that this Run's agent stopped." } else { copy.happened },
        "issue": paused.issue,
        "next": if cleanup { "Your saved result is kept. Open this Run to review the cleanup issue." } else { copy.next },
        "awaitingInput": copy.awaiting_input,
    });
    NotificationWrite {
        kind: kind.into(),
        dedupe_key: format!("{kind}:{}:{}", paused.pursuit_id, paused.code.as_str()),
        subject_kind: "run".into(),
        subject_id: paused.run_id.into(),
        group_key: Some(format!("loop:{}", paused.loop_id)),
        project_id: Some(paused.repository_id.into()),
        reason_code: Some(paused.code.as_str().into()),
        params: params.to_string(),
        item_count: 1,
        occurred_at_ms: paused.occurred_at_ms,
    }
}

/// The row a still-open paused Run must keep, rebuilt from what the pause saved.
pub fn paused_condition_notification(
    condition: &super::OpenRunCondition,
) -> Option<NotificationWrite> {
    let pause = condition.pause.as_ref()?;
    Some(pause_notification(&PausedRun {
        loop_id: &condition.loop_id,
        loop_name: &condition.loop_title,
        repository_id: &condition.repository_id,
        pursuit_id: &pause.pursuit_id,
        run_id: &condition.run_id,
        code: pause.code,
        issue: &pause.issue,
        occurred_at_ms: condition.occurred_at_ms,
    }))
}

/// The plain sentence of the inbox body: what is wrong, then what to do.
pub fn notice_body(issue: &str, next: &str) -> String {
    let body = format!("{issue} {next}");
    if body.chars().count() <= NOTICE_BODY_CHARS {
        return body;
    }
    let mut cut: String = body.chars().take(NOTICE_BODY_CHARS - 1).collect();
    cut.push('…');
    cut
}
