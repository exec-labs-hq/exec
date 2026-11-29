//! Daemon implementations of the portable execution capabilities.
//!
//! Secrets live in the OS keychain, never in SQLite. The account format
//! mirrors the desktop shell exactly so a daemon-owned brain reads the same
//! credentials the GUI wrote. Diagnostics are a fixed, non-sensitive signal.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, PoisonError, RwLock, TryLockError};
use std::time::Duration;

use exec_domain::harness_host::runtime::{user_mcp, HarnessRequestDiagnostics, HarnessSecrets};
use exec_domain::loops::schedule::runner::CurrentUser;
use exec_domain::reliability::ServiceError;

mod gateway;
mod session;
pub use gateway::DaemonCloudGateway;
pub use session::{SessionAuthority, SessionControl};
#[cfg(test)]
mod tests;

const KEYCHAIN_SERVICE: &str = "com.exec.app";

#[derive(Default)]
pub struct DaemonHarnessSecrets {
    vault: Option<Arc<crate::secrets_file::EncryptedSecretVault>>,
}

const USER_MCP_SERVICE: &str = "com.exec.user-mcp";
const USER_MCP_DEADLINE: Duration = Duration::from_secs(5);
static USER_MCP_BUSY: AtomicBool = AtomicBool::new(false);
static USER_MCP_UNPROMPTED_BUSY: AtomicBool = AtomicBool::new(false);
static KEYCHAIN: RwLock<()> = RwLock::new(());

fn prompting<T>(call: impl FnOnce() -> T) -> T {
    let _shared = KEYCHAIN.read().unwrap_or_else(PoisonError::into_inner);
    call()
}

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

pub struct QaHarnessSecrets;

impl HarnessSecrets for QaHarnessSecrets {
    fn harness_api_key(&self, _user_id: &str, _harness_id: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn set_harness_api_key(
        &self,
        _u: &str,
        _h: &str,
        _k: Option<&str>,
    ) -> Result<(), ServiceError> {
        Err(ServiceError::new(
            "qa_credentials_unavailable",
            "Credentials are unavailable in isolated QA.",
            false,
        ))
    }
}

impl DaemonHarnessSecrets {
    pub fn new(data_root: &std::path::Path) -> Self {
        Self {
            vault: Some(Arc::new(crate::secrets_file::EncryptedSecretVault::open(
                data_root,
            ))),
        }
    }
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
        if let Some(res) = self
            .vault
            .as_ref()
            .and_then(|v| v.capability_user_mcp(USER_MCP_SERVICE, user_id))
        {
            return res;
        }
        let uid = user_id.to_owned();
        bounded(&USER_MCP_BUSY, USER_MCP_DEADLINE, move || {
            prompting(|| read_with_keyring(USER_MCP_SERVICE, &uid))
        })
    }
    fn user_mcp_config_unprompted(&self, user_id: &str) -> Result<Option<String>, ServiceError> {
        if let Some(res) = self
            .vault
            .as_ref()
            .and_then(|v| v.capability_user_mcp(USER_MCP_SERVICE, user_id))
        {
            return res;
        }
        let uid = user_id.to_owned();
        bounded(&USER_MCP_UNPROMPTED_BUSY, USER_MCP_DEADLINE, move || {
            read_without_prompt(USER_MCP_SERVICE, &uid)
        })
    }
    fn set_user_mcp_config(&self, user_id: &str, config: &str) -> Result<(), ServiceError> {
        if let Some(res) = self
            .vault
            .as_ref()
            .and_then(|v| v.capability_set_user_mcp(USER_MCP_SERVICE, user_id, config))
        {
            return res;
        }
        let (uid, cfg) = (user_id.to_owned(), config.to_owned());
        bounded(&USER_MCP_BUSY, USER_MCP_DEADLINE, move || {
            prompting(|| {
                keyring::Entry::new(USER_MCP_SERVICE, &uid)
                    .and_then(|e| e.set_password(&cfg))
                    .map_err(|_| user_mcp::unavailable())
            })
        })
    }
    fn harness_api_key(&self, user_id: &str, harness_id: &str) -> Result<Option<String>, String> {
        if let Some(res) = self
            .vault
            .as_ref()
            .and_then(|v| v.capability_api_key(user_id, harness_id))
        {
            return res;
        }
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
        let acct = Self::account(user_id, harness_id);
        if let Some(res) = self.vault.as_ref().and_then(|v| {
            v.capability_set_api_key(KEYCHAIN_SERVICE, &acct, api_key, Self::unavailable)
        }) {
            return res;
        }
        prompting(|| {
            let entry =
                keyring::Entry::new(KEYCHAIN_SERVICE, &acct).map_err(|_| Self::unavailable())?;
            match api_key {
                Some(k) => entry.set_password(k).map_err(|_| Self::unavailable()),
                None => match entry.delete_credential() {
                    Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                    Err(_) => Err(Self::unavailable()),
                },
            }
        })
    }
}

pub struct DaemonRequestDiagnostics;
impl HarnessRequestDiagnostics for DaemonRequestDiagnostics {
    fn request_admitted(&self) {}
}

pub use crate::notification_delivery::DaemonNotificationDelivery;

impl CurrentUser for SessionAuthority {
    fn current_user_id(&self) -> Option<String> {
        self.principal().map(|p| p.user_id)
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
