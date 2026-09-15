//! Event and content response helpers.

use super::*;

pub(crate) fn validate_content_identity(
    session_id: &str,
    exec_turn_id: &str,
    stream_key: &str,
) -> Result<(), super::protocol::HarnessFailure> {
    if session_id.is_empty()
        || exec_turn_id.is_empty()
        || stream_key.is_empty()
        || session_id.len() > 256
        || exec_turn_id.len() > 256
        || stream_key.len() > 256
    {
        return Err(content_failure(
            "The local output identity is invalid.",
            false,
        ));
    }
    Ok(())
}

pub(crate) fn content_finalized(
    session_id: String,
    artifact_stream_key: String,
    artifact_id: Option<String>,
    byte_count: i64,
    complete: bool,
) -> super::protocol::HarnessContentResponse {
    super::protocol::HarnessContentResponse::FinalizedResult(
        super::protocol::ContentFinalizedResult {
            op: "content.finalized".into(),
            session_id,
            artifact_stream_key,
            artifact_id,
            byte_count,
            complete,
        },
    )
}

pub(crate) fn content_failure(message: &str, retryable: bool) -> super::protocol::HarnessFailure {
    super::protocol::HarnessFailure {
        code: if retryable {
            super::protocol::HarnessFailureCode::InternalError
        } else {
            super::protocol::HarnessFailureCode::InvalidRequest
        },
        message: message.into(),
        retryable,
    }
}

pub(crate) fn emit_storage_health(events: &dyn EventSink, health: StorageHealth) {
    let state = match health {
        StorageHealth::Healthy => "healthy",
        StorageHealth::Degraded => "degraded",
        StorageHealth::Stalled => "stalled",
    };
    crate::event_sink::emit(
        events,
        EventScope::Everyone,
        HARNESS_STORAGE_HEALTH,
        HarnessStorageHealth { state },
    );
}

pub(crate) fn emit_persistence_failure(
    events: &dyn EventSink,
    conversation_id: &str,
    exec_turn_id: Option<String>,
    category: &'static str,
    scope: &'static str,
) {
    let notice = HarnessPersistenceFailure {
        conversation_id: conversation_id.to_owned(),
        exec_turn_id,
        category,
        scope,
    };
    crate::event_sink::emit(
        events,
        EventScope::Everyone,
        HARNESS_PERSISTENCE_FAILURE,
        notice,
    );
}

pub(crate) fn is_session_persistence_fault(error: &LedgerError) -> bool {
    matches!(
        error,
        LedgerError::UnknownConversation
            | LedgerError::NotOwned
            | LedgerError::TooLarge { .. }
            | LedgerError::InvalidEvent(_)
    )
}
