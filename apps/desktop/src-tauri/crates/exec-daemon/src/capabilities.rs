//! Daemon implementations of the portable execution capabilities.
//!
//! Secrets live in the OS keychain, never in SQLite. The account format
//! mirrors the desktop shell exactly so a daemon-owned brain reads the same
//! credentials the GUI wrote. Diagnostics are a fixed, non-sensitive signal.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use exec_domain::cloud_api::{send_authorized, CloudApiClient, CloudGateway, Request};
use exec_domain::harness_host::runtime::{HarnessRequestDiagnostics, HarnessSecrets};
use exec_domain::loops::schedule::notifications::LoopNotificationDelivery;
use exec_domain::loops::schedule::runner::CurrentUser;
use exec_domain::reliability::ServiceError;
use exec_domain::store::Store;

mod session;
pub use session::{SessionAuthority, SessionControl};
#[cfg(test)]
mod tests;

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

impl LoopNotificationDelivery for DaemonNotificationDelivery {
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
