//! Daemon implementations of the portable execution capabilities.
//!
//! Secrets live in the OS keychain, never in SQLite. The account format
//! mirrors the desktop shell exactly so a daemon-owned brain reads the same
//! credentials the GUI wrote. Diagnostics are a fixed, non-sensitive signal.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use exec_domain::cloud_api::{send_authorized, CloudApiClient, CloudGateway, Request};
use exec_domain::goal::schedule::notifications::GoalNotificationDelivery;
use exec_domain::goal::schedule::runner::{
    CurrentGoalProjectionScope, CurrentUser, GoalProjectionScope,
};
use exec_domain::harness_host::runtime::{HarnessRequestDiagnostics, HarnessSecrets};
use exec_domain::reliability::ServiceError;
use exec_domain::store::Store;
use exec_domain::VerifiedPrincipal;

use crate::wire::{WireCredential, WireShellEffect, WireShellEffectResult};

const KEYCHAIN_SERVICE: &str = "com.exec.app";

pub struct DaemonHarnessSecrets;

/// QA must never query the person's Keychain, even when an agent asks for a key.
pub struct QaHarnessSecrets;

impl HarnessSecrets for QaHarnessSecrets {
    fn harness_api_key(&self, _user_id: &str, _harness_id: &str) -> Result<Option<String>, String> {
        Ok(None)
    }

    fn set_harness_api_key(
        &self,
        _user_id: &str,
        _harness_id: &str,
        _api_key: Option<&str>,
    ) -> Result<(), ServiceError> {
        Err(ServiceError::new(
            "qa_credentials_unavailable",
            "Credentials are unavailable in isolated QA.",
            false,
        ))
    }
}

impl DaemonHarnessSecrets {
    fn account(user_id: &str, harness_id: &str) -> String {
        format!("harness-api-key:{user_id}:{harness_id}")
    }

    fn unavailable() -> ServiceError {
        ServiceError::new(
            "keychain_unavailable",
            "The system keychain is unavailable. Try again after unlocking it.",
            true,
        )
    }
}

impl HarnessSecrets for DaemonHarnessSecrets {
    fn harness_api_key(&self, user_id: &str, harness_id: &str) -> Result<Option<String>, String> {
        let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &Self::account(user_id, harness_id))
            .map_err(|_| "credential store unavailable".to_string())?;
        match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err("credential store unavailable".into()),
        }
    }

    fn set_harness_api_key(
        &self,
        user_id: &str,
        harness_id: &str,
        api_key: Option<&str>,
    ) -> Result<(), ServiceError> {
        let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &Self::account(user_id, harness_id))
            .map_err(|_| Self::unavailable())?;
        match api_key {
            Some(api_key) => entry.set_password(api_key).map_err(|_| Self::unavailable()),
            None => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(_) => Err(Self::unavailable()),
            },
        }
    }
}

/// The daemon has no crash-sentinel writer yet, so request admission produces
/// no extra diagnostic signal. It stays a distinct type so wiring a real
/// recorder later is a one-line capability swap.
pub struct DaemonRequestDiagnostics;

impl HarnessRequestDiagnostics for DaemonRequestDiagnostics {
    fn request_admitted(&self) {}
}

const CREDENTIAL_WAIT: Duration = Duration::from_secs(25);
const MIN_CREDENTIAL_VALIDITY_MS: i64 = 30_000;
const SHELL_EFFECT_WAIT: Duration = Duration::from_secs(120);

/// The transport-owned, bounded route back to the trusted native shell.
///
/// Keeping this as a narrow trait prevents domain capabilities from depending
/// on a socket writer or on the wire's other message types.
pub trait SessionControl: Send + Sync {
    fn request_credential(
        &self,
        request_id: String,
        session_epoch: u64,
        min_validity_ms: i64,
    ) -> bool;

    fn request_shell_effect(
        &self,
        request_id: String,
        session_epoch: u64,
        effect: WireShellEffect,
    ) -> bool;
}

/// Shared native-session state for the one desktop shell that owns this local
/// daemon. Its fields are intentionally ephemeral: an execd restart cannot
/// impersonate a prior account and no bearer credential reaches SQLite.
pub struct SessionAuthority {
    state: Mutex<SessionState>,
    next_request: AtomicU64,
}

struct SessionState {
    connection_id: Option<String>,
    session_epoch: u64,
    principal: Option<VerifiedPrincipal>,
    controls: Option<Arc<dyn SessionControl>>,
    pending: HashMap<String, tokio::sync::oneshot::Sender<CredentialReply>>,
    pending_effects: HashMap<String, tokio::sync::oneshot::Sender<WireShellEffectResult>>,
}

enum CredentialReply {
    Available(WireCredential),
    Unavailable,
}

impl Default for SessionAuthority {
    fn default() -> Self {
        Self {
            state: Mutex::new(SessionState {
                connection_id: None,
                session_epoch: 0,
                principal: None,
                controls: None,
                pending: HashMap::new(),
                pending_effects: HashMap::new(),
            }),
            next_request: AtomicU64::new(1),
        }
    }
}

impl SessionAuthority {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// Binds a newly authenticated channel and cancels credential waits owned
    /// by a prior channel. The connection id makes a late disconnect harmless.
    pub fn bind(
        &self,
        connection_id: String,
        principal: Option<VerifiedPrincipal>,
        session_epoch: u64,
        controls: Arc<dyn SessionControl>,
    ) {
        let mut state = lock(&self.state);
        cancel_pending(&mut state);
        state.connection_id = Some(connection_id);
        state.session_epoch = session_epoch;
        state.principal = principal;
        state.controls = Some(controls);
    }

    /// Publishes a sign-in, account switch, workspace switch, or sign-out from
    /// the native shell. An old epoch may never overwrite a newer session.
    pub fn update(
        &self,
        connection_id: &str,
        session_epoch: u64,
        principal: Option<VerifiedPrincipal>,
    ) {
        let mut state = lock(&self.state);
        if state.connection_id.as_deref() != Some(connection_id)
            || session_epoch < state.session_epoch
        {
            return;
        }
        cancel_pending(&mut state);
        state.session_epoch = session_epoch;
        state.principal = principal;
    }

    pub fn unbind(&self, connection_id: &str) {
        let mut state = lock(&self.state);
        if state.connection_id.as_deref() == Some(connection_id) {
            cancel_pending(&mut state);
            state.connection_id = None;
            state.principal = None;
            state.controls = None;
        }
    }

    pub fn principal(&self) -> Option<VerifiedPrincipal> {
        lock(&self.state).principal.clone()
    }

    /// Returns the principal only while this exact channel is still the active
    /// native shell. Queued work from a disconnected or superseded channel
    /// therefore cannot run under a later account's authority.
    pub fn principal_for(&self, connection_id: &str) -> Option<VerifiedPrincipal> {
        let state = lock(&self.state);
        (state.connection_id.as_deref() == Some(connection_id))
            .then(|| state.principal.clone())
            .flatten()
    }

    /// Requests a credential at the last responsible moment. The wait is
    /// bounded, response-correlated, and tied to both connection and account
    /// epoch. A token is returned only to the caller that immediately uses it.
    async fn credential(&self) -> Result<WireCredential, ServiceError> {
        let request_id = format!(
            "credential-{}",
            self.next_request.fetch_add(1, Ordering::Relaxed)
        );
        let (sender, receiver) = tokio::sync::oneshot::channel();
        let epoch = {
            let mut state = lock(&self.state);
            let Some(_) = state.principal else {
                return Err(signed_out());
            };
            let Some(controls) = state.controls.clone() else {
                return Err(cloud_unavailable());
            };
            let epoch = state.session_epoch;
            state.pending.insert(request_id.clone(), sender);
            if !controls.request_credential(request_id.clone(), epoch, MIN_CREDENTIAL_VALIDITY_MS) {
                state.pending.remove(&request_id);
                return Err(cloud_unavailable());
            }
            epoch
        };

        let reply = tokio::time::timeout(CREDENTIAL_WAIT, receiver)
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or_else(cloud_unavailable)?;
        match reply {
            CredentialReply::Available(credential)
                if credential.expires_at_ms.saturating_sub(now_ms())
                    >= MIN_CREDENTIAL_VALIDITY_MS =>
            {
                // `epoch` is deliberately captured before the await. A session
                // switch invalidates pending waiters, but verify again to close
                // the tiny race between response delivery and API admission.
                if lock(&self.state).session_epoch != epoch {
                    return Err(signed_out());
                }
                Ok(credential)
            }
            CredentialReply::Available(_) | CredentialReply::Unavailable => {
                Err(cloud_unavailable())
            }
        }
    }

    pub fn accept_credential(
        &self,
        connection_id: &str,
        request_id: String,
        session_epoch: u64,
        credential: Option<WireCredential>,
    ) {
        let mut state = lock(&self.state);
        if state.connection_id.as_deref() != Some(connection_id)
            || state.session_epoch != session_epoch
        {
            return;
        }
        if let Some(sender) = state.pending.remove(&request_id) {
            let _ = sender.send(match credential {
                Some(credential) => CredentialReply::Available(credential),
                None => CredentialReply::Unavailable,
            });
        }
    }

    /// Delegates a narrowly defined OS capability to the native shell. The
    /// initiating command has already resolved and authorized every daemon
    /// owned resource; the shell receives only the concrete effect to show or
    /// perform. A disconnect, account transition, or stalled dialog is finite.
    pub async fn shell_effect(
        &self,
        effect: WireShellEffect,
    ) -> Result<WireShellEffectResult, ServiceError> {
        let request_id = format!(
            "shell-effect-{}",
            self.next_request.fetch_add(1, Ordering::Relaxed)
        );
        let (sender, receiver) = tokio::sync::oneshot::channel();
        let epoch = {
            let mut state = lock(&self.state);
            if state.principal.is_none() {
                return Err(signed_out());
            }
            let Some(controls) = state.controls.clone() else {
                return Err(shell_effect_unavailable());
            };
            let epoch = state.session_epoch;
            state.pending_effects.insert(request_id.clone(), sender);
            if !controls.request_shell_effect(request_id.clone(), epoch, effect) {
                state.pending_effects.remove(&request_id);
                return Err(shell_effect_unavailable());
            }
            epoch
        };

        let result = tokio::time::timeout(SHELL_EFFECT_WAIT, receiver)
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or_else(shell_effect_unavailable)?;
        if lock(&self.state).session_epoch != epoch {
            return Err(signed_out());
        }
        Ok(result)
    }

    pub fn accept_shell_effect(
        &self,
        connection_id: &str,
        request_id: String,
        session_epoch: u64,
        result: WireShellEffectResult,
    ) {
        let mut state = lock(&self.state);
        if state.connection_id.as_deref() != Some(connection_id)
            || state.session_epoch != session_epoch
        {
            return;
        }
        if let Some(sender) = state.pending_effects.remove(&request_id) {
            let _ = sender.send(result);
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

fn cancel_pending(state: &mut SessionState) {
    state.pending.clear();
    state.pending_effects.clear();
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// The daemon's authenticated gateway. It requests an ephemeral credential
/// from `SessionAuthority` for every API call and immediately discards it once
/// reqwest has accepted the request.
pub struct DaemonCloudGateway {
    sessions: Arc<SessionAuthority>,
    client: Option<Arc<CloudApiClient>>,
}

impl DaemonCloudGateway {
    pub fn new(sessions: Arc<SessionAuthority>) -> Arc<Self> {
        let client = CloudApiClient::from_environment().ok().map(Arc::new);
        Arc::new(Self { sessions, client })
    }

    /// Builds the same gateway from an already validated client.
    ///
    /// Boot reads the process configuration exactly once through `new`; this
    /// constructor keeps isolated daemon tests and future non-process hosts
    /// from needing to mutate that global configuration.
    pub fn with_client(sessions: Arc<SessionAuthority>, client: CloudApiClient) -> Arc<Self> {
        Arc::new(Self {
            sessions,
            client: Some(Arc::new(client)),
        })
    }
}

impl CloudGateway for DaemonCloudGateway {
    fn send_bytes<'a>(
        &'a self,
        request: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        Box::pin(async {
            let client = self.client.as_ref().ok_or_else(cloud_unavailable)?;
            let credential = self.sessions.credential().await?;
            send_authorized(client, &credential.bearer, request).await
        })
    }
}

/// Deciding notifications is portable and runs in execd; DELIVERING them (window
/// focus, the OS notification center) is a desktop shell concern (F16). The
/// daemon therefore takes no delivery action and reports success. M7 signals the
/// shell to deliver.
pub struct DaemonNotificationDelivery;

impl GoalNotificationDelivery for DaemonNotificationDelivery {
    fn deliver<'a>(
        &'a self,
        _store: &'a Arc<Store>,
        _user_id: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<(), &'static str>> + Send + 'a>> {
        Box::pin(async { Ok(()) })
    }
}

impl CurrentUser for SessionAuthority {
    fn current_user_id(&self) -> Option<String> {
        self.principal().map(|principal| principal.user_id)
    }
}

impl CurrentGoalProjectionScope for SessionAuthority {
    fn current_goal_projection_scope(&self) -> Option<GoalProjectionScope> {
        self.principal().map(|principal| GoalProjectionScope {
            user_id: principal.user_id,
            organization_id: principal.organization_id,
        })
    }
}

fn signed_out() -> ServiceError {
    ServiceError::new("signed_out", "Sign in to continue.", false)
}

fn cloud_unavailable() -> ServiceError {
    ServiceError::new(
        "cloud_unavailable",
        "Couldn't load your workspace. Try again.",
        true,
    )
}

fn shell_effect_unavailable() -> ServiceError {
    ServiceError::new(
        "local_output_unavailable",
        "This local output is not available.",
        false,
    )
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;

    use super::*;

    #[test]
    fn isolated_qa_secrets_never_consult_a_credential_store() {
        let secrets = QaHarnessSecrets;
        assert_eq!(secrets.harness_api_key("user", "harness"), Ok(None));
        let error = secrets
            .set_harness_api_key("user", "harness", Some("test-key"))
            .expect_err("QA must refuse credential persistence");
        assert_eq!(error.code, "qa_credentials_unavailable");
    }

    struct Controls {
        sent: mpsc::SyncSender<(String, u64, i64)>,
    }

    impl SessionControl for Controls {
        fn request_credential(
            &self,
            request_id: String,
            session_epoch: u64,
            min_validity_ms: i64,
        ) -> bool {
            self.sent
                .try_send((request_id, session_epoch, min_validity_ms))
                .is_ok()
        }

        fn request_shell_effect(
            &self,
            _request_id: String,
            _session_epoch: u64,
            _effect: WireShellEffect,
        ) -> bool {
            false
        }
    }

    fn principal() -> VerifiedPrincipal {
        VerifiedPrincipal {
            user_id: "user-1".to_owned(),
            organization_id: None,
            organization_role: None,
        }
    }

    #[test]
    fn credential_reply_is_correlated_to_the_active_connection_and_epoch() {
        let authority = SessionAuthority::new();
        let (sent_tx, sent_rx) = mpsc::sync_channel(1);
        authority.bind(
            "connection-1".to_owned(),
            Some(principal()),
            7,
            Arc::new(Controls { sent: sent_tx }),
        );

        let waiting = {
            let authority = authority.clone();
            std::thread::spawn(move || {
                tokio::runtime::Runtime::new()
                    .expect("runtime")
                    .block_on(authority.credential())
            })
        };
        let (request_id, epoch, minimum) = sent_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("credential request");
        assert_eq!(epoch, 7);
        assert_eq!(minimum, MIN_CREDENTIAL_VALIDITY_MS);

        // A reply from a prior connection cannot satisfy the waiter.
        authority.accept_credential(
            "connection-old",
            request_id.clone(),
            epoch,
            Some(WireCredential {
                bearer: "wrong".to_owned(),
                expires_at_ms: now_ms() + 60_000,
            }),
        );
        authority.accept_credential(
            "connection-1",
            request_id,
            epoch,
            Some(WireCredential {
                bearer: "ephemeral".to_owned(),
                expires_at_ms: now_ms() + 60_000,
            }),
        );
        assert!(waiting.join().expect("join").is_ok());
    }

    #[test]
    fn session_change_cancels_a_pending_credential_wait() {
        let authority = SessionAuthority::new();
        let (sent_tx, sent_rx) = mpsc::sync_channel(1);
        authority.bind(
            "connection-1".to_owned(),
            Some(principal()),
            1,
            Arc::new(Controls { sent: sent_tx }),
        );
        let waiting = {
            let authority = authority.clone();
            std::thread::spawn(move || {
                tokio::runtime::Runtime::new()
                    .expect("runtime")
                    .block_on(authority.credential())
            })
        };
        let _ = sent_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("request");
        authority.update("connection-1", 2, None);
        match waiting.join().expect("join") {
            Ok(_) => panic!("session change must cancel the waiter"),
            Err(error) => assert_eq!(error.code, "cloud_unavailable"),
        }
    }
}
