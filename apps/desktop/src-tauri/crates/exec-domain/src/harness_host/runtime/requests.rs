//! Bounded requests to the supervised Harness Host.

use super::*;

impl HarnessHostRuntime {
    /// Run one bridge-path command under the composed native deadline.
    ///
    /// The deadline is a backstop, not the mechanism: each phase below enforces
    /// its own bound, because dropping this future cannot cancel `spawn_blocking`
    /// work already running. What this guarantees is that the caller is always
    /// told something, which is the property whose absence produced a false
    /// "Exec needs to restart".
    pub async fn request(
        self: Arc<Self>,
        user_id: String,
        request: HarnessRequest,
    ) -> Result<HarnessResponse, ServiceError> {
        self.request_in_epoch(user_id, request)
            .await
            .map(|(response, _)| response)
    }

    pub(super) async fn request_in_epoch(
        self: Arc<Self>,
        user_id: String,
        request: HarnessRequest,
    ) -> Result<(HarnessResponse, Arc<HarnessHostBridge>), ServiceError> {
        self.request_diagnostics.request_admitted();
        match tokio::time::timeout(
            deadlines::HARNESS_NATIVE_DEADLINE,
            self.request_within_phase_bounds(user_id, request),
        )
        .await
        {
            Ok(result) => result,
            // Phase work may still be completing; say only what is true. The
            // durable ledger, not this outcome, records what actually happened.
            Err(_) => Err(ServiceError::new(
                HARNESS_TIMEOUT_CODE,
                "Exec stopped waiting for the coding agent. Try again.",
                true,
            )),
        }
    }

    pub(crate) async fn request_within_phase_bounds(
        self: Arc<Self>,
        user_id: String,
        request: HarnessRequest,
    ) -> Result<(HarnessResponse, Arc<HarnessHostBridge>), ServiceError> {
        let request = if matches!(
            &request,
            HarnessRequest::SessionSendRequest(_) | HarnessRequest::SessionInjectRequest(_)
        ) {
            let store = self.store.clone();
            let user = user_id.clone();
            tokio::task::spawn_blocking(move || {
                super::personal_prompt::apply(&store, &user, request)
            })
            .await
            .map_err(|_| ServiceError::internal())??
        } else {
            request
        };
        let bridge = tokio::task::spawn_blocking(move || self.bridge(&user_id))
            .await
            .map_err(|_| {
                ServiceError::new(
                    "harness_unavailable",
                    "Coding agents are unavailable right now.",
                    true,
                )
            })?
            .map_err(|_| {
                ServiceError::new(
                    "harness_unavailable",
                    "Coding agents are unavailable right now.",
                    true,
                )
            })?;
        let response = bridge.request(request).await.map_err(service_error)?;
        Ok((response, bridge))
    }

    /// Close must never boot a host merely to tell it about a session from a
    /// previous process lifetime. A missing running bridge means the remote
    /// process is already gone, so only local terminal cleanup remains.
    pub async fn request_if_running(
        &self,
        user_id: &str,
        request: HarnessRequest,
    ) -> Result<Option<Result<HarnessResponse, ServiceError>>, ServiceError> {
        let bridge = match self.state.lock() {
            Ok(state) => match &*state {
                RuntimeState::Running {
                    user_id: running_user_id,
                    bridge,
                } if running_user_id == user_id && !bridge.is_terminal() => Some(bridge.clone()),
                RuntimeState::Vacant | RuntimeState::Retiring(_) | RuntimeState::Running { .. } => {
                    None
                }
                // `Starting` is not known-absent. Archive must leave the
                // workspace intact until that bounded lifecycle settles.
                RuntimeState::Starting => {
                    return Err(ServiceError::new(
                        "harness_starting",
                        "Coding agents are still starting. Try again shortly.",
                        true,
                    ));
                }
            },
            Err(_) => {
                return Err(ServiceError::new(
                    "harness_unavailable",
                    "Coding agents are unavailable right now.",
                    true,
                ));
            }
        };
        let response = match bridge {
            Some(bridge) => Some(bridge.request(request).await.map_err(service_error)),
            None => None,
        };
        Ok(response)
    }

    /// Known ready attachments for this user, including quarantined bindings.
    /// `Vacant` and `Retiring` (proven zero-session) are authoritative absence;
    /// `Starting` is unknown and reads as an error.
    pub fn physical_session_ids(&self, user_id: &str) -> Result<Vec<String>, ServiceError> {
        match self.state.lock() {
            Ok(state) => match &*state {
                RuntimeState::Running {
                    user_id: running_user_id,
                    bridge,
                } if running_user_id == user_id => Ok(bridge.physical_session_ids()),
                RuntimeState::Vacant | RuntimeState::Retiring(_) | RuntimeState::Running { .. } => {
                    Ok(Vec::new())
                }
                RuntimeState::Starting => Err(ServiceError::new(
                    "harness_starting",
                    "Coding agents are still starting. Try again shortly.",
                    true,
                )),
            },
            Err(_) => Err(ServiceError::new(
                "harness_unavailable",
                "Coding agents are unavailable right now.",
                true,
            )),
        }
    }

    /// Session identities admitted by the current Host process for this user.
    ///
    /// `Vacant` and `Retiring` (proven zero-session) are authoritative absence.
    /// `Starting` is not: publishing an empty result while the next epoch is still
    /// attaching would make a live agent flicker to stopped, so readers retry instead
    /// and keep their last value.
    pub fn current_session_ids(&self, user_id: &str) -> Result<Vec<String>, ServiceError> {
        match self.state.lock() {
            Ok(state) => match &*state {
                RuntimeState::Running {
                    user_id: running_user_id,
                    bridge,
                } if running_user_id == user_id => Ok(bridge.current_session_ids()),
                RuntimeState::Vacant | RuntimeState::Retiring(_) | RuntimeState::Running { .. } => {
                    Ok(Vec::new())
                }
                RuntimeState::Starting => Err(ServiceError::new(
                    "harness_starting",
                    "Coding agents are still starting. Try again shortly.",
                    true,
                )),
            },
            Err(_) => Err(ServiceError::new(
                "harness_unavailable",
                "Coding agents are unavailable right now.",
                true,
            )),
        }
    }
}
