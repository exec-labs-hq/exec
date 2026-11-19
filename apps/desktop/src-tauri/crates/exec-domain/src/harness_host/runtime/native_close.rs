//! Cleanup never treats a terminal Host epoch as proof that a session stopped.
use super::*;

impl HarnessHostRuntime {
    pub(crate) async fn request_session_close(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Option<Result<HarnessResponse, ServiceError>>, ServiceError> {
        enum CloseTarget {
            Absent,
            Live(Arc<HarnessHostBridge>),
            Retiring(Arc<HarnessHostBridge>),
        }
        let target = {
            let state = self.state.lock().map_err(|_| ServiceError::internal())?;
            match &*state {
                RuntimeState::Vacant => CloseTarget::Absent,
                RuntimeState::Running {
                    user_id: owner,
                    bridge,
                } if owner == user_id && !bridge.is_terminal() => CloseTarget::Live(bridge.clone()),
                RuntimeState::Retiring(bridge) => CloseTarget::Retiring(bridge.clone()),
                RuntimeState::Starting | RuntimeState::Running { .. } => {
                    return Err(ServiceError::new(
                        "harness_stopping",
                        "The coding agent stop is not confirmed. Try again shortly.",
                        true,
                    ));
                }
            }
        };
        let bridge = match target {
            CloseTarget::Absent => None,
            CloseTarget::Live(bridge) => Some(bridge),
            CloseTarget::Retiring(retiring) => {
                let disconnected = tokio::task::spawn_blocking(move || {
                    retiring.wait_for_disconnect(deadlines::HARNESS_START_WAIT_BOUND)
                })
                .await
                .map_err(|_| ServiceError::internal())?;
                if disconnected.is_err() {
                    return Err(ServiceError::new(
                        "harness_stopping",
                        "The coding agent stop is not confirmed. Try again shortly.",
                        true,
                    ));
                }
                None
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
