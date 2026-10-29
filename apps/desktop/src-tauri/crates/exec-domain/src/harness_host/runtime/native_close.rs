//! Cleanup never treats a terminal Host epoch as proof that a session stopped.
use super::*;

impl HarnessHostRuntime {
    pub(crate) async fn request_session_close(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Option<Result<HarnessResponse, ServiceError>>, ServiceError> {
        let bridge = {
            let state = self.state.lock().map_err(|_| ServiceError::internal())?;
            match &*state {
                RuntimeState::Vacant => None,
                RuntimeState::Running {
                    user_id: owner,
                    bridge,
                } if owner == user_id && !bridge.is_terminal() => Some(bridge.clone()),
                RuntimeState::Starting | RuntimeState::Running { .. } => {
                    return Err(ServiceError::new(
                        "harness_stopping",
                        "The coding agent stop is not confirmed. Try again shortly.",
                        true,
                    ));
                }
            }
        };
        match bridge {
            Some(bridge) => Ok(Some(
                bridge
                    .request(HarnessRequest::SessionCloseRequest(SessionCloseRequest {
                        op: "session.close".into(),
                        session_id: conversation_id.to_owned(),
                    }))
                    .await
                    .map_err(service_error),
            )),
            None => Ok(None),
        }
    }
}
