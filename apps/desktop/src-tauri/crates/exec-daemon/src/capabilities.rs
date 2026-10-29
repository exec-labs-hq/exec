//! Daemon implementations of the portable execution capabilities.
//!
//! Secrets live in the OS keychain, never in SQLite. The account format
//! mirrors the desktop shell exactly so a daemon-owned brain reads the same
//! credentials the GUI wrote. Diagnostics are a fixed, non-sensitive signal.

use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, PoisonError, RwLock, TryLockError};
use std::time::Duration;

use exec_domain::cloud_api::{send_authorized, CloudApiClient, CloudGateway, Request};
use exec_domain::harness_host::runtime::{user_mcp, HarnessRequestDiagnostics, HarnessSecrets};
use exec_domain::loops::schedule::runner::CurrentUser;
use exec_domain::reliability::ServiceError;

mod session;
pub use session::{SessionAuthority, SessionControl};
#[cfg(test)]
mod tests;

const KEYCHAIN_SERVICE: &str = "com.exec.app";

pub struct DaemonHarnessSecrets;

const USER_MCP_SERVICE: &str = "com.exec.user-mcp";
const USER_MCP_DEADLINE: Duration = Duration::from_secs(5);
/// Set while a Settings Keychain call is outstanding. It may be waiting on a prompt.
static USER_MCP_BUSY: AtomicBool = AtomicBool::new(false);
/// Separate, so an unanswered Settings prompt never blocks the reads chats and terminals make.
static USER_MCP_UNPROMPTED_BUSY: AtomicBool = AtomicBool::new(false);

/// Every Keychain call in this process holds this lock. Calls that may prompt share it, and the
/// one read that must never prompt takes it alone, because the switch that silences prompts
/// is process-wide and must not apply to another call.
static KEYCHAIN: RwLock<()> = RwLock::new(());

/// A call that may show an access prompt, so a person can answer it.
fn prompting<T>(call: impl FnOnce() -> T) -> T {
    let _shared = KEYCHAIN.read().unwrap_or_else(PoisonError::into_inner);
    call()
}

/// Reads while the Keychain is forbidden to prompt: an item that needs one fails, and the
/// caller treats it as unavailable. It never waits for a call that may be sitting on a prompt;
/// it declines instead.
fn read_without_prompt(service: &str, account: &str) -> Result<Option<String>, ServiceError> {
    let _exclusive = match KEYCHAIN.try_write() {
        Ok(guard) => guard,
        Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(TryLockError::WouldBlock) => return Err(user_mcp::unavailable()),
    };
    #[cfg(target_os = "macos")]
    let _silent = security_framework::os::macos::keychain::SecKeychain::disable_user_interaction()
        .map_err(|_| user_mcp::unavailable())?;
    read_with_keyring(service, account)
}

/// The ordinary read, which may prompt where the platform does.
fn read_with_keyring(service: &str, account: &str) -> Result<Option<String>, ServiceError> {
    let entry = keyring::Entry::new(service, account).map_err(|_| user_mcp::unavailable())?;
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(user_mcp::unavailable()),
    }
}

/// Saved-tools settings are read when a chat starts, so a locked Keychain or an unanswered
/// access prompt must not hold it up. A call that outlives its deadline still owns its
/// thread, so while one is outstanding every later call fails at once instead of adding
/// another blocked thread.
fn bounded<T: Send + 'static>(
    busy: &'static AtomicBool,
    deadline: Duration,
    operation: impl FnOnce() -> Result<T, ServiceError> + Send + 'static,
) -> Result<T, ServiceError> {
    if busy.swap(true, Ordering::SeqCst) {
        return Err(user_mcp::unavailable());
    }
    let (sender, receiver) = mpsc::channel();
    let spawned = std::thread::Builder::new()
        .name("exec-user-mcp-keychain".into())
        .spawn(move || {
            let result = operation();
            busy.store(false, Ordering::SeqCst);
            let _ = sender.send(result);
        });
    if spawned.is_err() {
        busy.store(false, Ordering::SeqCst);
        return Err(user_mcp::unavailable());
    }
    receiver
        .recv_timeout(deadline)
        .map_err(|_| user_mcp::unavailable())?
}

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
    fn user_mcp_config(&self, user_id: &str) -> Result<Option<String>, ServiceError> {
        let user_id = user_id.to_owned();
        bounded(&USER_MCP_BUSY, USER_MCP_DEADLINE, move || {
            prompting(|| read_with_keyring(USER_MCP_SERVICE, &user_id))
        })
    }
    fn user_mcp_config_unprompted(&self, user_id: &str) -> Result<Option<String>, ServiceError> {
        let user_id = user_id.to_owned();
        bounded(&USER_MCP_UNPROMPTED_BUSY, USER_MCP_DEADLINE, move || {
            read_without_prompt(USER_MCP_SERVICE, &user_id)
        })
    }
    fn set_user_mcp_config(&self, user_id: &str, config: &str) -> Result<(), ServiceError> {
        let (user_id, config) = (user_id.to_owned(), config.to_owned());
        bounded(&USER_MCP_BUSY, USER_MCP_DEADLINE, move || {
            prompting(|| {
                keyring::Entry::new(USER_MCP_SERVICE, &user_id)
                    .and_then(|entry| entry.set_password(&config))
                    .map_err(|_| user_mcp::unavailable())
            })
        })
    }

    fn harness_api_key(&self, user_id: &str, harness_id: &str) -> Result<Option<String>, String> {
        prompting(|| {
            let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &Self::account(user_id, harness_id))
                .map_err(|_| "credential store unavailable".to_string())?;
            match entry.get_password() {
                Ok(value) => Ok(Some(value)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(_) => Err("credential store unavailable".into()),
            }
        })
    }

    fn set_harness_api_key(
        &self,
        user_id: &str,
        harness_id: &str,
        api_key: Option<&str>,
    ) -> Result<(), ServiceError> {
        prompting(|| {
            let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &Self::account(user_id, harness_id))
                .map_err(|_| Self::unavailable())?;
            match api_key {
                Some(api_key) => entry.set_password(api_key).map_err(|_| Self::unavailable()),
                None => match entry.delete_credential() {
                    Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                    Err(_) => Err(Self::unavailable()),
                },
            }
        })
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

pub use crate::notification_delivery::DaemonNotificationDelivery;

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
