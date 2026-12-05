//! Explicit external-client mode: strict arguments and the private credential read.
//!
//! ```text
//!   exec-mcp --connection <public id> --workspace <abs path> --toolsets a,b [--read-only]
//! ```
//!
//! The secret never appears in arguments, environment, config or logs. It is read from the
//! OS credential store (service `com.exec.mcp.clients`, account = the public connection id)
//! and sent once, in the Hello, over the private socket.
use std::ffi::OsString;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use exec_mcp_protocol::external::{valid_id, valid_toolsets, CREDENTIAL_SERVICE};
use exec_mcp_protocol::tool::{ErrorCode, ToolError};

const CREDENTIAL_TIMEOUT: Duration = Duration::from_secs(3);
const FLAGS: [&str; 4] = ["--connection", "--workspace", "--toolsets", "--read-only"];

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ExternalArgs {
    pub(crate) connection_id: String,
    pub(crate) workspace_path: String,
    pub(crate) toolsets: Vec<String>,
    pub(crate) read_only: bool,
}

pub(crate) trait CredentialStore: Send + Sync {
    fn read(&self, connection_id: &str) -> Result<String, CredentialFailure>;
}

/// Only fixed categories cross the protocol boundary, never platform error text.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CredentialFailure {
    Missing,
    Denied,
    Unavailable,
    Timeout,
    Invalid,
}
impl CredentialFailure {
    pub(crate) fn tool_error(self) -> ToolError {
        let reason = match self {
            Self::Missing => "credential_missing",
            Self::Denied => "credential_store_denied",
            Self::Unavailable => "credential_store_unavailable",
            Self::Timeout => "credential_read_timeout",
            Self::Invalid => "credential_invalid",
        };
        ToolError::new(ErrorCode::NotAllowed, UNAVAILABLE)
            .with_details(serde_json::json!({"reason":reason}))
    }
}

pub(crate) struct OsStore;

impl CredentialStore for OsStore {
    fn read(&self, connection_id: &str) -> Result<String, CredentialFailure> {
        // IDE readers cannot own device approval UI. Settings performs interactive
        // creation; this standalone process must fail instead of queuing prompts.
        #[cfg(target_os = "macos")]
        let _interaction =
            security_framework::os::macos::keychain::SecKeychain::disable_user_interaction()
                .map_err(|_| CredentialFailure::Unavailable)?;
        keyring::Entry::new(CREDENTIAL_SERVICE, connection_id)
            .map_err(|_| CredentialFailure::Unavailable)?
            .get_password()
            .map_err(store_failure)
    }
}

fn store_failure(error: keyring::Error) -> CredentialFailure {
    if matches!(error, keyring::Error::NoEntry) {
        return CredentialFailure::Missing;
    }
    if matches!(error, keyring::Error::NoStorageAccess(_)) {
        return CredentialFailure::Denied;
    }
    #[cfg(target_os = "macos")]
    if let keyring::Error::PlatformFailure(error) = &error {
        if error
            .downcast_ref::<security_framework::base::Error>()
            .is_some_and(|error| matches!(error.code(), -25308 | -25293 | -128))
        {
            return CredentialFailure::Denied;
        }
    }
    CredentialFailure::Unavailable
}

#[derive(Clone)]
pub(crate) struct ExternalMode {
    pub(crate) args: ExternalArgs,
    store: Arc<dyn CredentialStore>,
    /// Only a successful read is remembered. A locked or slow credential store is a
    /// transient condition, so the next request must be able to try again.
    credential: Arc<Mutex<Option<String>>>,
    /// Set while a reader thread is alive. A timed-out OS read may still own its thread,
    /// so at most one exists and a retry never starts a second.
    reading: Arc<AtomicBool>,
}

impl ExternalMode {
    pub(crate) fn new(args: ExternalArgs, store: Arc<dyn CredentialStore>) -> Self {
        Self {
            args,
            store,
            credential: Arc::new(Mutex::new(None)),
            reading: Arc::new(AtomicBool::new(false)),
        }
    }

    /// Read the secret with a deadline so a locked keychain cannot hang startup. Fails closed,
    /// and a failure is never cached: unlocking the keychain recovers without a restart.
    pub(crate) fn credential(&self) -> Result<String, CredentialFailure> {
        self.credential_until(Instant::now() + CREDENTIAL_TIMEOUT)
    }

    pub(crate) fn credential_until(&self, deadline: Instant) -> Result<String, CredentialFailure> {
        let mut cached = self.credential.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(secret) = cached.as_ref() {
            return Ok(secret.clone());
        }
        let remaining =
            crate::socket_deadline::remaining(deadline).map_err(|_| CredentialFailure::Timeout)?;
        let secret = self.read_credential(CREDENTIAL_TIMEOUT.min(remaining))?;
        *cached = Some(secret.clone());
        Ok(secret)
    }

    fn read_credential(&self, timeout: Duration) -> Result<String, CredentialFailure> {
        // An earlier read that timed out is still blocked in the OS. Waiting on it again
        // would only stall this request, so report the same timeout immediately.
        if self.reading.swap(true, Ordering::SeqCst) {
            return Err(CredentialFailure::Timeout);
        }
        let (tx, rx) = mpsc::channel();
        let store = self.store.clone();
        let reading = self.reading.clone();
        let id = self.args.connection_id.clone();
        let spawned = std::thread::Builder::new()
            .name("exec-mcp-credential".into())
            .spawn(move || {
                let result = store.read(&id);
                reading.store(false, Ordering::SeqCst);
                let _ = tx.send(result);
            });
        if spawned.is_err() {
            self.reading.store(false, Ordering::SeqCst);
            return Err(CredentialFailure::Unavailable);
        }
        let secret = rx.recv_timeout(timeout).map_err(|error| match error {
            mpsc::RecvTimeoutError::Timeout => CredentialFailure::Timeout,
            mpsc::RecvTimeoutError::Disconnected => CredentialFailure::Unavailable,
        })??;
        if !valid_secret(&secret) {
            return Err(CredentialFailure::Invalid);
        }
        Ok(secret)
    }
}

pub(crate) const UNAVAILABLE: &str =
    "This connection's credential is unavailable. Reconnect it in Exec settings.";

pub(crate) fn valid_secret(secret: &str) -> bool {
    !secret.is_empty() && secret.len() <= 256 && secret.bytes().all(|b| b.is_ascii_graphic())
}

/// `Ok(None)` when no external flag is present (ordinary startup); otherwise every flag is
/// validated strictly, before any socket or credential access.
pub(crate) fn parse(args: &[OsString]) -> Result<Option<ExternalArgs>, String> {
    let any = args.iter().any(|a| FLAGS.iter().any(|f| a == f));
    if !any {
        return Ok(None);
    }
    let bad = || "Invalid exec-mcp external arguments.".to_string();
    let (mut connection, mut workspace, mut toolsets, mut read_only) = (None, None, None, false);
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        let slot = if arg == "--connection" {
            &mut connection
        } else if arg == "--workspace" {
            &mut workspace
        } else if arg == "--toolsets" {
            &mut toolsets
        } else if arg == "--read-only" && !read_only {
            read_only = true;
            continue;
        } else {
            return Err(bad());
        };
        let value = it.next().and_then(|v| v.to_str()).ok_or_else(bad)?;
        if slot.replace(value.to_owned()).is_some() {
            return Err(bad());
        }
    }
    let connection_id = connection.filter(|c| valid_id(c)).ok_or_else(bad)?;
    let workspace_path = workspace
        .filter(|w| w.starts_with('/') && w.len() <= 4096 && !w.chars().any(char::is_control))
        .ok_or_else(bad)?;
    let toolsets = parse_toolsets(&toolsets.ok_or_else(bad)?).ok_or_else(bad)?;
    Ok(Some(ExternalArgs {
        connection_id,
        workspace_path,
        toolsets,
        read_only,
    }))
}

fn parse_toolsets(list: &str) -> Option<Vec<String>> {
    let sets: Vec<String> = list.split(',').map(str::to_owned).collect();
    valid_toolsets(&sets).then_some(sets)
}

#[cfg(test)]
#[path = "external_tests.rs"]
mod tests;
