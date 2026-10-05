//! Lifecycle and invocation boundary for the daemon-owned Exec brain.
//!
//! The desktop owns its development child or attaches to the packaged login service,
//! and native-only effects. SQLite, background work, and all core commands are
//! exclusively owned by `execd`.

mod children;
mod credentials;
mod effects;
pub(crate) mod harness;
mod process;
pub(crate) mod pty;
mod routing;
mod service;

use std::path::PathBuf;
use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use exec_daemon::client::DaemonClientError;
use exec_domain::reliability::ServiceError;
use tauri::{AppHandle, Emitter, Manager};

use crate::auth::AuthService;

use credentials::NativeCredentials;
use routing::{
    current_principal, daemon_binary, engine_unavailable, exec_mcp_path, incompatible_engine,
    request_key, root_error, terminal_error, INCOMPATIBLE_ENGINE_VERSION,
};

pub(crate) use routing::{handles_core_unary, route_core_invoke};

/// Agents reach Exec's tools only through `exec-mcp`, staged beside execd.
pub(crate) fn exec_mcp_available() -> bool {
    daemon_binary()
        .ok()
        .and_then(|daemon| exec_mcp_path(&daemon))
        .is_some()
}

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const CONNECT_RETRY: Duration = Duration::from_millis(100);

/// One publishable core-health snapshot. The message is dynamic so a boot that
/// failed for an actionable reason can carry specific, truthful guidance.
#[derive(Clone)]
struct ServiceHealth {
    state: &'static str,
    message: String,
    retryable: bool,
}

impl ServiceHealth {
    fn ready() -> Self {
        Self {
            state: "healthy",
            message: "Exec is ready.".into(),
            retryable: false,
        }
    }
    fn starting() -> Self {
        Self {
            state: "recovering",
            message: "Getting Exec ready. This takes a moment on first launch.".into(),
            retryable: false,
        }
    }
    fn reconnecting() -> Self {
        Self {
            state: "recovering",
            message: "Reconnecting to Exec. Your work is paused for a moment.".into(),
            retryable: false,
        }
    }
    fn unavailable() -> Self {
        Self {
            state: "unavailable",
            message: "Exec's local engine isn't responding. Your history is saved on this Mac."
                .into(),
            retryable: true,
        }
    }
    fn incompatible() -> Self {
        Self {
            state: "incompatible",
            message: "A newer part of Exec is ready. Restart Exec to finish updating.".into(),
            retryable: false,
        }
    }
    /// The local upgrade needs more free space than the disk has.
    fn needs_space() -> Self {
        Self {
            state: "unavailable",
            message: "Exec needs more space on this Mac to finish updating your saved \
                      conversations. Free up some space, then try again."
                .into(),
            retryable: true,
        }
    }
    /// The database was written by a newer Exec this build cannot open.
    fn needs_update() -> Self {
        Self {
            state: "incompatible",
            message: "This version of Exec can't open your saved conversations. Update Exec to \
                      continue."
                .into(),
            retryable: false,
        }
    }
}

/// The one desktop-owned supervisor for the daemon process and client.
pub(crate) struct DaemonSupervisor {
    app: AppHandle,
    auth: Arc<AuthService>,
    data_root: PathBuf,
    home_root: PathBuf,
    child: Mutex<Option<Child>>,
    client: Mutex<Option<Arc<exec_daemon::client::DaemonClient>>>,
    lifecycle: Mutex<()>,
    health: Mutex<ServiceHealth>,
    reconnecting: AtomicBool,
    session_epoch: AtomicU64,
}

impl DaemonSupervisor {
    pub(crate) fn new(app: AppHandle, auth: Arc<AuthService>) -> Result<Arc<Self>, ServiceError> {
        let data_root = app.path().app_data_dir().map_err(|_| root_error())?;
        let home_root = crate::qa::home_root(&app).map_err(|_| root_error())?;
        Ok(Arc::new(Self {
            app,
            auth,
            data_root,
            home_root,
            child: Mutex::new(None),
            client: Mutex::new(None),
            lifecycle: Mutex::new(()),
            health: Mutex::new(ServiceHealth::starting()),
            reconnecting: AtomicBool::new(false),
            session_epoch: AtomicU64::new(0),
        }))
    }

    /// Starts or attaches to the one engine that owns this data root.
    pub(crate) fn start(self: &Arc<Self>) -> Result<(), ServiceError> {
        let _guard = self.lifecycle.lock().map_err(|_| engine_unavailable())?;
        if self.client().is_some() {
            return Ok(());
        }
        self.publish_health(ServiceHealth::starting());
        self.connect_or_spawn()?;
        self.reconnecting.store(false, Ordering::Release);
        self.publish_health(ServiceHealth::ready());
        Ok(())
    }

    /// Starts without holding the native setup callback. The authentication
    /// window and recovery surface remain responsive while a large local store
    /// opens or upgrades in the daemon process.
    pub(crate) fn start_in_background(self: &Arc<Self>) {
        self.publish_health(ServiceHealth::starting());
        let supervisor = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = supervisor.start() {
                supervisor.publish_failure_health(&error);
            }
        });
    }

    /// Forwards one core invoke. A broken connection starts one bounded
    /// recovery cycle while this caller receives a truthful retryable error.
    pub(crate) fn call(
        self: &Arc<Self>,
        operation: String,
        payload: serde_json::Value,
    ) -> Result<serde_json::Value, ServiceError> {
        let Some(client) = self.client() else {
            self.reconnect_in_background();
            return Err(engine_unavailable());
        };
        let idempotency_key = request_key(&payload);
        match client.call(&operation, payload, &idempotency_key, 45_000) {
            Ok(value) => Ok(value),
            Err(DaemonClientError::Operation(error)) => terminal_error(error),
            Err(DaemonClientError::Transport(_)) => {
                self.clear_client();
                self.reconnect_in_background();
                Err(engine_unavailable())
            }
        }
    }

    /// Publishes an account or workspace transition before webviews hear the
    /// auth event. An old connection cannot observe the new principal later.
    pub(crate) fn publish_session(&self) -> Result<(), ServiceError> {
        let epoch = self.session_epoch.fetch_add(1, Ordering::AcqRel) + 1;
        let principal = current_principal(&self.auth);
        if exec_daemon::accounts::publish_native_account(
            &self.data_root,
            principal.as_ref().map(|p| p.user_id.as_str()),
        )
        .is_err()
        {
            self.clear_client();
            return Err(engine_unavailable());
        }
        let Some(client) = self.client() else {
            return Err(engine_unavailable());
        };
        client
            .update_session(epoch, principal)
            .map_err(|_| engine_unavailable())
    }

    pub(crate) fn restart(self: &Arc<Self>) -> Result<(), ServiceError> {
        let _guard = self.lifecycle.lock().map_err(|_| engine_unavailable())?;
        self.clear_client();
        self.stop_owned_child_and_wait()?;
        self.publish_health(ServiceHealth::reconnecting());
        self.connect_or_spawn()?;
        self.reconnecting.store(false, Ordering::Release);
        self.publish_health(ServiceHealth::ready());
        Ok(())
    }

    /// Signals the owned process without blocking Tauri's exit callback.
    pub(crate) fn shutdown(&self) {
        self.clear_client();
        self.stop_owned_child();
    }

    pub(crate) fn health(&self) -> (&'static str, String, bool) {
        let health = self
            .health
            .lock()
            .map(|health| health.clone())
            .unwrap_or_else(|_| ServiceHealth::unavailable());
        (health.state, health.message, health.retryable)
    }

    fn reconnect_in_background(self: &Arc<Self>) {
        if self
            .reconnecting
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return;
        }
        self.publish_health(ServiceHealth::reconnecting());
        let supervisor = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(error) = supervisor.start() {
                supervisor.reconnecting.store(false, Ordering::Release);
                supervisor.publish_failure_health(&error);
            }
        });
    }

    /// Chooses the most specific truthful message for a start or reconnect
    /// failure. A recorded actionable boot reason wins over the generic
    /// "isn't responding", so a user out of space or on an old build is told
    /// what to do rather than to keep retrying.
    fn publish_failure_health(&self, error: &ServiceError) {
        let health = if error.code == INCOMPATIBLE_ENGINE_VERSION {
            ServiceHealth::incompatible()
        } else {
            match exec_daemon::boot_status::read(&self.data_root) {
                Some(exec_daemon::boot_status::BootStatus::NeedsSpace { .. }) => {
                    ServiceHealth::needs_space()
                }
                Some(exec_daemon::boot_status::BootStatus::NeedsUpdate) => {
                    ServiceHealth::needs_update()
                }
                None => ServiceHealth::unavailable(),
            }
        };
        self.publish_health(health);
    }

    fn publish_health(&self, health: ServiceHealth) {
        if let Ok(mut current) = self.health.lock() {
            *current = health;
        }
        let (state, message, retryable) = self.health();
        let _ = self.app.emit(
            "service:health",
            serde_json::json!({
                "service": "core",
                "state": state,
                "message": message,
                "retryable": retryable,
            }),
        );
    }
}
