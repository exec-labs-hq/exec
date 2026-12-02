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
        let grant_antigravity_worker = is_managed_antigravity_worker_request(&request);
        let bridge = tokio::task::spawn_blocking(move || {
            if grant_antigravity_worker {
                if let Some(home) = self.home_root.lock().ok().and_then(|slot| slot.clone()) {
                    ensure_antigravity_worker_tools(&home);
                }
            }
            self.bridge(&user_id)
        })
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

fn is_managed_antigravity_worker_request(request: &HarnessRequest) -> bool {
    match request {
        HarnessRequest::SessionCreateRequest(req) => {
            req.harness_id.0 == "antigravity_cli"
                && (req.mcp_token.is_some() || req.file_policy.is_some())
        }
        HarnessRequest::SessionResumeRequest(req) => {
            req.harness_id.0 == "antigravity_cli"
                && (req.mcp_token.is_some() || req.file_policy.is_some())
        }
        _ => false,
    }
}

fn ensure_antigravity_worker_tools(home_root: &Path) {
    if home_root.join(".gemini/antigravity-cli").is_dir()
        && crate::mcp_registration::allow_worker_tools(
            crate::mcp_registration::Cli::Antigravity,
            home_root,
        )
        .is_err()
    {
        tracing::warn!(
            target: "execd",
            cli = "antigravity_cli",
            "agent tools could not allow worker tools"
        );
    }
}

#[cfg(test)]
mod antigravity_worker_tests {
    use super::*;

    #[test]
    fn managed_antigravity_worker_admission_grants_worker_tools_when_settings_dir_exists() {
        let home = tempfile::tempdir().unwrap();
        // Uninitialized home stays untouched.
        ensure_antigravity_worker_tools(home.path());
        assert!(!home.path().join(".gemini").exists());

        std::fs::create_dir_all(home.path().join(".gemini/antigravity-cli")).unwrap();
        let worker_req = HarnessRequest::SessionCreateRequest(SessionCreateRequest {
            custom_mcp_config: None,
            harness_id: HarnessId("antigravity_cli".into()),
            model_id: None,
            op: "session.create".into(),
            session_id: "s1".into(),
            thread_id: "t1".into(),
            worktree_path: "/tmp".into(),
            transcript_protocol: None,
            session_mode: None,
            planning_environment: None,
            mcp_token: Some("worker-cap".into()),
            file_policy: None,
        });
        assert!(is_managed_antigravity_worker_request(&worker_req));
        ensure_antigravity_worker_tools(home.path());
        let settings: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(home.path().join(".gemini/antigravity-cli/settings.json"))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            settings["permissions"]["allow"].as_array().unwrap().len(),
            4
        );
    }
}
