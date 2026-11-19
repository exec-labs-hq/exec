//! Bounded native presentation after the store's at-most-once banner claim.
//! This adapter receives a saved safe snapshot, never authority or Run paths.

#[path = "native_notifications_io.rs"]
mod io;
#[path = "native_notifications_peer.rs"]
mod peer;
#[path = "native_notifications_process.rs"]
mod process;

use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NativeNotificationError {
    InvalidNotice,
    Unavailable,
    Busy,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotificationReadiness {
    Ready,
    Pending,
    Denied,
}

/// Safe copy saved by the domain boundary. Debug intentionally omits its text.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeNotice {
    version: u8,
    notice_id: String,
    title: String,
    body: String,
}

impl NativeNotice {
    pub fn new(id: &str, title: &str, body: &str) -> Result<Self, NativeNotificationError> {
        if !valid_id(id) || !safe_text(title) || !safe_text(body) {
            return Err(NativeNotificationError::InvalidNotice);
        }
        Ok(Self {
            version: 1,
            notice_id: id.to_owned(),
            title: title.to_owned(),
            body: body.to_owned(),
        })
    }
}

#[cfg(test)]
type TestConnector =
    Box<dyn Fn() -> Result<std::os::unix::net::UnixStream, NativeNotificationError> + Send + Sync>;

pub struct NativeNotificationClient {
    helper_app: PathBuf,
    runtime: PathBuf,
    admission: Mutex<()>,
    #[cfg(test)]
    test_connector: Option<TestConnector>,
}

impl NativeNotificationClient {
    /// `helper_app` is the signed app in Console's Contents/Resources. The
    /// home root is the login user's actual home; isolated QA never calls this.
    pub fn new(helper_app: PathBuf, home_root: &Path) -> Self {
        Self {
            helper_app,
            runtime: home_root.join("Library/Application Support/com.exec.app/notify"),
            admission: Mutex::new(()),
            #[cfg(test)]
            test_connector: None,
        }
    }

    #[cfg(test)]
    pub(crate) fn with_test_connector(
        connect: impl Fn() -> Result<std::os::unix::net::UnixStream, NativeNotificationError>
            + Send
            + Sync
            + 'static,
    ) -> Self {
        Self {
            helper_app: "/missing.app".into(),
            runtime: "/missing".into(),
            admission: Mutex::new(()),
            test_connector: Some(Box::new(connect)),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_test_connections(connections: Vec<std::os::unix::net::UnixStream>) -> Self {
        let queue = Mutex::new(std::collections::VecDeque::from(connections));
        Self::with_test_connector(move || {
            queue
                .lock()
                .map_err(|_| NativeNotificationError::Unavailable)?
                .pop_front()
                .ok_or(NativeNotificationError::Unavailable)
        })
    }

    /// Call on a blocking worker, never an OS callback. One connection carries
    /// one notice. A failed write/ack is never retried or reported as success.
    pub fn deliver_notice(&self, notice: &NativeNotice) -> Result<(), NativeNotificationError> {
        let _admission = self
            .admission
            .try_lock()
            .map_err(|_| NativeNotificationError::Busy)?;
        let bytes =
            serde_json::to_vec(notice).map_err(|_| NativeNotificationError::InvalidNotice)?;
        if bytes.len() > 4096 {
            return Err(NativeNotificationError::InvalidNotice);
        }
        let mut stream = self.connection()?;
        io::submit(&mut stream, &bytes)
    }

    /// Establish only the authenticated helper connection. Authorization
    /// readiness must still be checked before every durable banner claim.
    /// The helper is independent of Console's lifetime.
    pub fn ensure_running(&self) -> Result<(), NativeNotificationError> {
        let _admission = self
            .admission
            .try_lock()
            .map_err(|_| NativeNotificationError::Busy)?;
        self.connection().map(|_| ())
    }

    /// A connected socket is not proof of permission. Recheck on every claim
    /// pass; this query never prompts or submits a notification.
    pub fn authorization_readiness(
        &self,
    ) -> Result<NotificationReadiness, NativeNotificationError> {
        let _admission = self
            .admission
            .try_lock()
            .map_err(|_| NativeNotificationError::Busy)?;
        #[cfg(test)]
        if self.test_connector.is_some() {
            return io::readiness(&mut self.connection()?);
        }
        io::private_runtime(&self.runtime)?;
        let mut stream = io::connect(&self.runtime.join("notice.sock"))?;
        peer::verify_stream(&stream)?;
        io::readiness(&mut stream)
    }

    fn connection(&self) -> Result<std::os::unix::net::UnixStream, NativeNotificationError> {
        #[cfg(test)]
        if let Some(connect) = &self.test_connector {
            return connect();
        }
        io::private_runtime(&self.runtime)?;
        let path = self.runtime.join("notice.sock");
        if let Ok(stream) = io::connect(&path) {
            peer::verify_stream(&stream)?;
            return Ok(stream);
        }
        peer::verify_bundle(&self.helper_app)?;
        process::launch(&self.helper_app)?;
        // One launch and twenty bounded readiness checks; no presentation
        // retries. A connected but untrusted endpoint fails immediately.
        for _ in 0..20 {
            if let Ok(stream) = io::connect(&path) {
                peer::verify_stream(&stream)?;
                return Ok(stream);
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        Err(NativeNotificationError::Unavailable)
    }
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn safe_text(value: &str) -> bool {
    if value.trim().is_empty() || value.chars().count() > 120 || value.chars().any(char::is_control)
    {
        return false;
    }
    let lower = value.to_lowercase();
    ![
        "/users/",
        "/home/",
        "bearer ",
        "authorization",
        "://",
        "ghp_",
        "sk-",
        "api_key",
        "access_token",
        "password=",
    ]
    .iter()
    .any(|word| lower.contains(word))
}

#[cfg(test)]
#[path = "native_notifications_tests.rs"]
mod tests;
