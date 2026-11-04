//! Stable caller identity protects a Home send without creating another receipt log.
use super::super::*;
use super::session_send::{SessionSendContext, SessionSendInput};
use crate::store::ledger::RequestedSendState;
use sha2::{Digest, Sha256};

pub(super) struct SendIdentity {
    pub(super) id: String,
    pub(super) body_sha256: String,
}

impl SendIdentity {
    pub(super) fn parse(input: &SessionSendInput) -> Result<Option<Self>, ServiceError> {
        let Some(id) = &input.request_id else {
            return Ok(None);
        };
        if Uuid::parse_str(id).ok().map(|id| id.to_string()).as_deref() != Some(id)
            || input.continuation_ticket.is_some()
        {
            return Err(invalid_request());
        }
        let limit = crate::store::ledger::MAX_TEXT_BYTES;
        let attachments = input.pasted_text_attachments.as_ref();
        if input.text.len() > limit
            || input
                .display_text
                .as_ref()
                .is_some_and(|text| text.len() > limit)
            || attachments.is_some_and(|items| {
                items.len() > MAX_PASTED_TEXT_ATTACHMENTS
                    || items.iter().any(|item| item.text.len() > limit)
            })
        {
            return Err(invalid_request());
        }
        validate_effort(input.effort.as_deref())?;
        let attachments = attachments.map(|items| {
            items
                .iter()
                .map(|item| item.text.as_str())
                .collect::<Vec<_>>()
        });
        let body = serde_json::to_vec(&(
            1,
            &input.conversation_id,
            &input.text,
            &input.display_text,
            attachments,
            &input.effort,
        ))
        .map_err(|_| ServiceError::internal())?;
        Ok(Some(Self {
            id: id.clone(),
            body_sha256: format!("{:x}", Sha256::digest(body)),
        }))
    }

    pub(super) async fn replay(
        &self,
        context: &SessionSendContext,
        conversation_id: &str,
    ) -> Result<Option<AcknowledgedResult>, ServiceError> {
        super::super::user_mcp_admission::require_caller(
            &context.runtime.store,
            &context.user_id,
            conversation_id,
            context.native_caller.as_ref(),
        )?;
        let store = context.runtime.store.clone();
        let (user, conversation, id, hash) = (
            context.user_id.clone(),
            conversation_id.to_owned(),
            self.id.clone(),
            self.body_sha256.clone(),
        );
        match run_ledger(move || store.requested_send_state(&user, &conversation, &id, &hash))
            .await?
        {
            None => Ok(None),
            Some(state) => replay_result(state, conversation_id).map(Some),
        }
    }
}

pub(super) fn replay_result(
    state: RequestedSendState,
    conversation: &str,
) -> Result<AcknowledgedResult, ServiceError> {
    match state {
        RequestedSendState::Completed => Ok(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some(conversation.into()),
        }),
        RequestedSendState::Conflict => Err(ServiceError::new(
            "send_request_conflict",
            "This message request changed. Start a new request.",
            false,
        )),
        RequestedSendState::Unconfirmed => Err(ServiceError::new(
            "send_delivery_unconfirmed",
            "Your message is saved. Check this chat before sending again.",
            true,
        )),
        RequestedSendState::New => Err(ServiceError::internal()),
    }
}

fn invalid_request() -> ServiceError {
    ServiceError::new(
        "invalid_request",
        "This message request is invalid. Start a new request.",
        false,
    )
}
