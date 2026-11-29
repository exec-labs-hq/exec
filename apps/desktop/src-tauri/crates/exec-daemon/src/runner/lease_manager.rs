//! Live runner enrollment ownership and cancellable, generation-checked renewal.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use exec_domain::cloud_api::CloudApiClient;
use exec_domain::VerifiedPrincipal;
use tokio::sync::Notify;

use super::runtime_fence::RuntimeLoss;
use super::RunnerWorkloads;
use crate::accounts::AccountAuthority;
use crate::capabilities::SessionAuthority;
use crate::runner::enrollment::{renew_enrollment, PersistedEnrollment, RenewError};
use crate::runner::identity::RunnerIdentity;
mod background;
mod credentials;

const RUNNER_CONNECTION_ID: &str = "runner-lease";
const RENEW_AHEAD_MS: i64 = 90_000;

#[derive(Default)]
struct LeaseState {
    record: Option<PersistedEnrollment>,
    issuer: Option<Arc<CloudApiClient>>,
    epoch: u64,
    active: bool,
}

pub struct RunnerLeaseManager {
    data_root: PathBuf,
    identity: RunnerIdentity,
    state: Mutex<LeaseState>,
    wake: Arc<Notify>,
    session: Arc<SessionAuthority>,
    accounts: Arc<AccountAuthority>,
    workloads: RunnerWorkloads,
}

impl RunnerLeaseManager {
    pub(crate) fn attach(
        data_root: &Path,
        session: Arc<SessionAuthority>,
        accounts: Arc<AccountAuthority>,
        workloads: RunnerWorkloads,
    ) -> Option<Arc<Self>> {
        let identity = RunnerIdentity::load_or_create(data_root).ok()?;
        workloads.ptys.bind_runner_accounts(accounts.clone());
        workloads.sandbox.bind_runner_accounts(accounts.clone());
        let manager = Arc::new(Self {
            data_root: data_root.to_owned(),
            identity,
            state: Mutex::new(LeaseState::default()),
            wake: Arc::new(Notify::new()),
            session,
            accounts,
            workloads,
        });
        if let Err(code) = manager.adopt_from_disk() {
            tracing::warn!(target: "runner", code = %code, "runner enrollment is unavailable");
        }
        Some(manager)
    }

    pub(crate) fn adopt_from_disk(self: &Arc<Self>) -> Result<(), String> {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        PersistedEnrollment::with_lock(&self.data_root, || {
            let Some(record) = PersistedEnrollment::load(&self.data_root)? else {
                if state.record.is_some() {
                    self.fence_local(&mut state, RuntimeLoss::Unavailable);
                    return Err("enrollment_missing".into());
                }
                return Ok(());
            };
            if let Some(current) = &state.record {
                if record.enrollment_generation <= current.enrollment_generation {
                    return Ok(());
                }
                if !current.revoked && current.user_id != record.user_id {
                    exec_runtime_metrics::inc(
                        exec_runtime_metrics::SSH_RUNNER_ENROLLMENTS_TOTAL,
                        &[("outcome", "owner_conflict")],
                    );
                    return Err("enrollment_owner_conflict".into());
                }
            }
            if state.active && !record.revoked {
                self.fence_local(&mut state, RuntimeLoss::Replaced);
            }
            state.epoch = state.epoch.saturating_add(1);
            self.install(&mut state, record);
            self.wake.notify_one();
            exec_runtime_metrics::inc(
                exec_runtime_metrics::SSH_RUNNER_ENROLLMENTS_TOTAL,
                &[("outcome", "adopted")],
            );
            tracing::info!(target: "runner", "runner enrollment adopted");
            Ok(())
        })
    }

    fn install(self: &Arc<Self>, state: &mut LeaseState, record: PersistedEnrollment) {
        let issuer = state
            .record
            .as_ref()
            .filter(|current| current.api_base_url == record.api_base_url)
            .and_then(|_| state.issuer.clone())
            .or_else(|| CloudApiClient::new(&record.api_base_url).ok().map(Arc::new));
        let loss = if record.revoked {
            Some(RuntimeLoss::Revoked)
        } else if record.lease_expires_at_ms <= chrono::Utc::now().timestamp_millis() {
            Some(RuntimeLoss::Expired)
        } else if issuer.is_none() || self.accounts.attest_runner(Some(&record.user_id)).is_err() {
            Some(RuntimeLoss::Unavailable)
        } else {
            None
        };
        if let Some(loss) = loss {
            self.fence_local(state, loss);
        } else {
            let principal = VerifiedPrincipal {
                user_id: record.user_id.clone(),
                organization_id: record.organization_id.clone(),
                organization_role: None,
            };
            self.session.bind(
                RUNNER_CONNECTION_ID.into(),
                Some(principal),
                state.epoch,
                self.clone(),
            );
            self.session.mark_responder(RUNNER_CONNECTION_ID);
            state.issuer = issuer;
            state.active = true;
        }
        state.record = Some(record);
    }

    fn fence_local(&self, state: &mut LeaseState, loss: RuntimeLoss) {
        let owner = state
            .active
            .then_some(state.record.as_ref())
            .flatten()
            .map(|record| record.user_id.clone());
        state.epoch = state.epoch.saturating_add(1);
        state.active = false;
        state.issuer = None;
        self.session.unbind(RUNNER_CONNECTION_ID);
        if self.accounts.attest_runner(None).is_err() {
            tracing::warn!(target: "runner", code = "account_fence_unavailable", "could not persist the runner account fence");
        }
        if let Some(owner) = owner {
            self.workloads.retire_account(&owner, loss);
            // The singleton harness is retired before any replacement lease can re-admit it.
            self.workloads.harness.shutdown();
            tracing::warn!(target: "runner", reason = loss.reason(), "Runner lease unready; active execution fenced");
        }
    }

    fn expire_if_current(&self, expected: &PersistedEnrollment) {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        if state.active
            && state
                .record
                .as_ref()
                .is_some_and(|r| r.current_matches(expected))
        {
            self.fence_local(&mut state, RuntimeLoss::Expired);
        }
    }

    fn commit_renewal(
        self: &Arc<Self>,
        expected: &PersistedEnrollment,
        updated: PersistedEnrollment,
    ) -> Result<bool, String> {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        if !state
            .record
            .as_ref()
            .is_some_and(|r| r.current_matches(expected))
        {
            return Ok(false);
        }
        let saved = updated.replace_if_current(&self.data_root, expected);
        if updated.revoked && saved.is_err() {
            // A confirmed revoke still fences the live process if storage fails.
            self.install(&mut state, updated);
            return saved;
        }
        if saved? {
            if !updated.revoked && expected.organization_id != updated.organization_id {
                self.fence_local(&mut state, RuntimeLoss::Replaced);
            }
            self.install(&mut state, updated);
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub async fn tick_once(self: &Arc<Self>, now_ms: i64) -> Result<(), RenewError> {
        self.adopt_from_disk().map_err(|_| RenewError::Transient)?;
        let current = self
            .state
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .record
            .clone();
        let Some(current) = current else {
            return Ok(());
        };
        if current.revoked {
            return Err(RenewError::Revoked);
        }
        let now = now_ms.max(chrono::Utc::now().timestamp_millis());
        let remaining = current.lease_expires_at_ms.saturating_sub(now);
        if remaining > RENEW_AHEAD_MS {
            return Ok(());
        }
        let renewal = renew_enrollment(&self.identity, &current);
        tokio::pin!(renewal);
        let outcome = if remaining <= 0 {
            self.expire_if_current(&current);
            renewal.await
        } else {
            tokio::select! {
                result = &mut renewal => result,
                () = tokio::time::sleep(Duration::from_millis(remaining as u64)) => {
                    self.expire_if_current(&current);
                    renewal.await
                }
            }
        };
        let updated = match outcome {
            Ok(updated) => updated,
            Err(RenewError::Revoked) => {
                let mut revoked = current.clone();
                revoked.revoked = true;
                revoked.lease_expires_at_ms = 0;
                revoked.lease_token.clear();
                revoked
            }
            Err(RenewError::Transient) => {
                if chrono::Utc::now().timestamp_millis() >= current.lease_expires_at_ms {
                    self.expire_if_current(&current);
                }
                tracing::debug!(target: "runner", "runner lease renewal will retry");
                return Err(RenewError::Transient);
            }
        };
        let revoked = updated.revoked;
        match self.commit_renewal(&current, updated) {
            Ok(true) if revoked => Err(RenewError::Revoked),
            Ok(true) => Ok(()),
            Ok(false) => {
                exec_runtime_metrics::inc(
                    exec_runtime_metrics::SSH_RUNNER_ENROLLMENTS_TOTAL,
                    &[("outcome", "stale_write")],
                );
                self.adopt_from_disk().map_err(|_| RenewError::Transient)
            }
            Err(code) => {
                tracing::warn!(target: "runner", code = %code, "runner lease could not be stored");
                Err(RenewError::Transient)
            }
        }
    }
}
