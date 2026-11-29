//! Retire only exact sandbox sessions owned at the runner-account fence.

use std::sync::Arc;

use exec_domain::auth_session::{AccountLease, AuthSessionPort};

use super::export::ActiveSandboxSession;
use super::preflight::SandboxError;
use super::SandboxManager;

impl SandboxManager {
    pub(crate) fn bind_runner_accounts(&self, authority: Arc<dyn AuthSessionPort>) {
        let _ = self.runner_accounts.set(authority);
    }

    pub(super) fn runner_launch_lease(
        &self,
        user_id: &str,
    ) -> Result<Option<AccountLease>, SandboxError> {
        self.runner_accounts
            .get()
            .map(|authority| {
                authority
                    .require(user_id)
                    .map_err(|_| runner_launch_changed())
            })
            .transpose()
    }

    pub(super) fn validate_runner_launch(
        &self,
        lease: Option<&AccountLease>,
    ) -> Result<(), SandboxError> {
        match (self.runner_accounts.get(), lease) {
            (None, None) => Ok(()),
            (Some(authority), Some(lease)) => authority
                .validate(lease)
                .map_err(|_| runner_launch_changed()),
            _ => Err(runner_launch_changed()),
        }
    }

    pub(super) fn install_launched_session(
        &self,
        conversation_id: &str,
        session: ActiveSandboxSession,
        lease: Option<&AccountLease>,
    ) -> Result<(), SandboxError> {
        let (error, retired, revoke) = {
            let mut active = self
                .active
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if let Some(current) = active.get(conversation_id) {
                match self.validate_runner_launch(lease) {
                    Ok(()) => (
                        SandboxError::Execution(
                            "This conversation already has a running sandbox.".into(),
                        ),
                        Some(session),
                        false,
                    ),
                    Err(error) => {
                        let revoke = current.mcp_token != session.mcp_token;
                        (error, Some(session), revoke)
                    }
                }
            } else {
                active.insert(conversation_id.to_owned(), session);
                match self.validate_runner_launch(lease) {
                    Ok(()) => return Ok(()),
                    Err(error) => (error, active.remove(conversation_id), true),
                }
            }
        };
        let Some(mut session) = retired else {
            return Err(error);
        };
        if revoke
            && self
                .store
                .revoke_conversation_capability_if_token(
                    conversation_id,
                    &session.mcp_token,
                    chrono::Utc::now().timestamp_millis(),
                )
                .is_err()
        {
            tracing::warn!(target: "sandbox", code = "stale_launch_revoke_failed", "Could not revoke the retired sandbox launch grant");
        }
        if !self.stop_captured_session(&mut session) {
            tracing::warn!(target: "sandbox", code = "stale_launch_stop_unconfirmed", "Could not confirm the retired sandbox launch stopped");
        }
        Err(error)
    }

    fn stop_captured_session(&self, session: &mut ActiveSandboxSession) -> bool {
        self.runtime.block_on(session._proxy.shutdown());
        session._mcp_bridge.shutdown();
        let stopped = session.container.teardown();
        let settled = session
            .turn
            .take()
            .is_none_or(|turn| self.runtime.block_on(turn.join()));
        stopped && settled
    }

    pub(crate) fn prepare_account_retirement(
        self: &Arc<Self>,
        user_id: &str,
    ) -> impl FnOnce() -> bool + Send + 'static {
        let retired = {
            let mut active = self
                .active
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            let ids: Vec<_> = active
                .iter()
                .filter(|(_, session)| session.user_id == user_id)
                .map(|(id, _)| id.clone())
                .collect();
            ids.into_iter()
                .filter_map(|id| active.remove(&id))
                .collect::<Vec<_>>()
        };
        for session in &retired {
            if let Some(turn) = &session.turn {
                turn.request_stop();
            }
        }
        let manager = self.clone();
        move || {
            let mut stopped = true;
            for mut session in retired {
                stopped &= manager.stop_captured_session(&mut session);
                if !session.is_worker {
                    let root = session
                        .scratch_dir
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy();
                    let checkpoint = format!("sandbox-scratch/{root}/workspace");
                    if manager
                        .store
                        .record_failed_run_sandbox_export(
                            &session.user_id,
                            &session.run_id,
                            &checkpoint,
                            chrono::Utc::now().timestamp_millis(),
                        )
                        .is_err()
                    {
                        tracing::warn!(target: "sandbox", code = "account_fence_recovery_record", "Sandbox recovery location could not be recorded");
                    }
                }
            }
            stopped
        }
    }
}

fn runner_launch_changed() -> SandboxError {
    SandboxError::Execution("The SSH runner account changed. Reconnect to continue.".into())
}
