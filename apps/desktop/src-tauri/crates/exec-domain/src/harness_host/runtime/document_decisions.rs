//! Bounded, session-owned decisions. Never trust a renderer's permission options.

use super::*;

const MAX_PENDING_DECISIONS: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DocumentDecision {
    Approval(HashMap<String, bool>),
    Question,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingDocumentDecision {
    pub decision: DocumentDecision,
    pub responding: bool,
}

/// Document and Canvas slots record decisions; `MemoryLesson` returns `Ok(())` exactly as before.
pub(super) fn record_decision_event(
    owner: &mut ScopedSessionOwnership,
    event: &protocol::HarnessEvent,
) -> Result<(), ()> {
    if !matches!(
        owner.kind,
        ScopedSessionKind::Document | ScopedSessionKind::Canvas
    ) {
        return Ok(());
    }
    let (id, decision) = match event {
        protocol::HarnessEvent::ApprovalRequestEvent(request) => (
            &request.native_request_id,
            DocumentDecision::Approval(
                request
                    .options
                    .iter()
                    .map(|option| (option.id.clone(), option.allows))
                    .collect(),
            ),
        ),
        protocol::HarnessEvent::QuestionEvent(request) => {
            (&request.native_request_id, DocumentDecision::Question)
        }
        protocol::HarnessEvent::TurnEvent(turn)
            if turn.status != protocol::TurnEventStatus::Started =>
        {
            owner.pending_decisions.clear();
            return Ok(());
        }
        protocol::HarnessEvent::SessionErrorEvent(_) => {
            owner.pending_decisions.clear();
            return Ok(());
        }
        _ => return Ok(()),
    };
    if owner.pending_decisions.contains_key(id) {
        return Ok(());
    }
    if id.trim().is_empty()
        || id.len() > 256
        || owner.pending_decisions.len() >= MAX_PENDING_DECISIONS
    {
        owner.pending_decisions.clear();
        return Err(());
    }
    owner.pending_decisions.insert(
        id.clone(),
        PendingDocumentDecision {
            decision,
            responding: false,
        },
    );
    Ok(())
}

/// Signature and gate unchanged. Its only non-test caller was the observer, which now calls
/// `record_decision_event`, so it is test-only to satisfy `dead_code` under clippy `-D warnings`.
#[cfg(test)]
pub(super) fn record_document_event(
    owner: &mut ScopedSessionOwnership,
    event: &protocol::HarnessEvent,
) -> Result<(), ()> {
    if owner.kind != ScopedSessionKind::Document {
        return Ok(());
    }
    record_decision_event(owner, event)
}

fn invalid_decision() -> ServiceError {
    ServiceError::new(
        "invalid_decision",
        "This request is no longer available.",
        false,
    )
}

pub(super) fn begin_response(
    owner: &mut ScopedSessionOwnership,
    request_id: &str,
    response: &Value,
) -> Result<serde_json::Map<String, Value>, ServiceError> {
    if owner.kind != ScopedSessionKind::Document
        || request_id.trim().is_empty()
        || request_id.len() > 256
    {
        return Err(invalid_decision());
    }
    begin_response_inner(owner, request_id, response)
}

/// Canvas-only twin: a renderer-supplied Document thread id equal to `canvas:<project>` can never
/// reach a Canvas slot through `begin_response`.
pub(super) fn begin_canvas_response(
    owner: &mut ScopedSessionOwnership,
    request_id: &str,
    response: &Value,
) -> Result<serde_json::Map<String, Value>, ServiceError> {
    if owner.kind != ScopedSessionKind::Canvas
        || request_id.trim().is_empty()
        || request_id.len() > 256
    {
        return Err(invalid_decision());
    }
    begin_response_inner(owner, request_id, response)
}

fn begin_response_inner(
    owner: &mut ScopedSessionOwnership,
    request_id: &str,
    response: &Value,
) -> Result<serde_json::Map<String, Value>, ServiceError> {
    let pending = owner
        .pending_decisions
        .get_mut(request_id)
        .ok_or_else(invalid_decision)?;
    if pending.responding {
        return Err(invalid_decision());
    }
    let object = response.as_object().ok_or_else(invalid_decision)?;
    let serialized = serde_json::to_vec(response).map_err(|_| invalid_decision())?;
    if serialized.len() > 16 * 1024 {
        return Err(invalid_decision());
    }
    let forwarded = match &pending.decision {
        DocumentDecision::Approval(options) => {
            let decision = object
                .get("decision")
                .and_then(Value::as_str)
                .ok_or_else(invalid_decision)?;
            let allows = options.get(decision).ok_or_else(invalid_decision)?;
            serde_json::json!({ "decision": decision, "allow": allows })
        }
        DocumentDecision::Question => {
            let answer = object
                .get("answer")
                .and_then(Value::as_str)
                .filter(|answer| !answer.trim().is_empty())
                .ok_or_else(invalid_decision)?;
            serde_json::json!({ "answer": answer })
        }
    };
    pending.responding = true;
    forwarded.as_object().cloned().ok_or_else(invalid_decision)
}

pub async fn respond_document_session(
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    thread_id: &str,
    session_id: &str,
    request_id: String,
    response: Value,
) -> Result<AcknowledgedResult, ServiceError> {
    runtime.require_scoped_session(&user_id, thread_id, session_id)?;
    let forwarded = {
        let mut sessions = runtime
            .scoped_sessions
            .lock()
            .map_err(|_| ServiceError::internal())?;
        let owner = sessions
            .get_mut(session_id)
            .filter(|owner| owner.user_id == user_id && owner.owner_id == thread_id)
            .ok_or_else(invalid_decision)?;
        begin_response(owner, &request_id, &response)?
    };
    let result = runtime
        .clone()
        .request(
            user_id,
            HarnessRequest::SessionRespondRequest(SessionRespondRequest {
                native_request_id: request_id.clone(),
                op: "session.respond".into(),
                response: StringUnknownRecord(forwarded),
                session_id: session_id.into(),
            }),
        )
        .await;
    let acknowledged = match result {
        Ok(HarnessResponse::AcknowledgedResult(result))
            if result.session_id.as_deref() == Some(session_id) =>
        {
            Ok(result)
        }
        Ok(_) => Err(unexpected_response()),
        Err(error) => Err(error),
    };
    let mut sessions = runtime
        .scoped_sessions
        .lock()
        .map_err(|_| ServiceError::internal())?;
    if let Some(owner) = sessions.get_mut(session_id) {
        if acknowledged.is_ok() {
            owner.pending_decisions.remove(&request_id);
        } else if let Some(pending) = owner.pending_decisions.get_mut(&request_id) {
            pending.responding = false;
        }
    }
    acknowledged
}

#[cfg(test)]
mod canvas_tests;
#[cfg(test)]
mod tests;
