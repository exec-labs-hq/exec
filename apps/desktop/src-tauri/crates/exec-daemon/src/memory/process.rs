//! Process supervisor for the exec-memoryd child service.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use exec_domain::reliability::ServiceError;

use super::client::MemoryManager;
use super::process_binary::resolve_binary;
use super::process_host::{self, Host, State};

pub struct MemorySupervisor {
    binary_path: PathBuf,
    data_dir: PathBuf,
    home_root: Option<PathBuf>,
    child: Mutex<Option<Host>>,
    owner_token: Mutex<Option<String>>,
    manager: MemoryManager,
    readiness_timeout: Duration,
    monitor_started: AtomicBool,
    monitor_task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    stop_requested: AtomicBool,
    managed_lifecycle: AtomicBool,
}

impl MemorySupervisor {
    pub fn new(data_root: &Path) -> Result<Self, ServiceError> {
        Self::with_config(data_root, resolve_binary()?, Duration::from_secs(10))
    }

    pub fn with_home(data_root: &Path, home_root: &Path) -> Result<Self, ServiceError> {
        let mut sup = Self::new(data_root)?;
        sup.home_root = Some(home_root.to_path_buf());
        Ok(sup)
    }

    pub fn with_config(
        data_root: &Path,
        binary_path: PathBuf,
        readiness_timeout: Duration,
    ) -> Result<Self, ServiceError> {
        let memory_dir = data_root.join("memory");
        std::fs::create_dir_all(&memory_dir).map_err(|e| {
            ServiceError::new(
                "internal",
                format!("Failed to create memory directory: {e}"),
                false,
            )
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&memory_dir, std::fs::Permissions::from_mode(0o700));
        }
        Ok(Self {
            binary_path,
            manager: MemoryManager::new(&memory_dir),
            data_dir: memory_dir,
            home_root: None,
            child: Mutex::new(None),
            owner_token: Mutex::new(None),
            readiness_timeout,
            monitor_started: AtomicBool::new(false),
            monitor_task: Mutex::new(None),
            stop_requested: AtomicBool::new(false),
            managed_lifecycle: AtomicBool::new(false),
        })
    }
    pub fn manager(&self) -> &MemoryManager {
        &self.manager
    }

    pub fn set_managed_lifecycle(&self, enabled: bool) {
        self.managed_lifecycle.store(enabled, Ordering::Release);
    }

    pub fn is_managed_lifecycle(&self) -> bool {
        self.managed_lifecycle.load(Ordering::Acquire)
    }

    pub fn is_monitor_active(&self) -> bool {
        self.monitor_started.load(Ordering::Acquire)
            && self
                .monitor_task
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
                .is_some_and(|handle| !handle.is_finished())
    }

    pub fn is_child_running(&self) -> bool {
        self.poll_ended().is_none()
            && self
                .child
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .is_some()
    }
    /// Clears an ended host and says how it ended. `None` while it runs, or when there is none.
    fn poll_ended(&self) -> Option<String> {
        let mut guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
        match guard.as_mut().map(Host::poll) {
            Some(State::Ended(how)) => {
                *guard = None;
                Some(how)
            }
            _ => None,
        }
    }

    fn check_premature_exit(&self) -> Result<(), ServiceError> {
        self.poll_ended().map_or(Ok(()), |how| {
            Err(ServiceError::new(
                "unavailable",
                format!("exec-memoryd exited prematurely{how}"),
                true,
            ))
        })
    }

    /// Starts the child now and keeps it supervised for this `Arc` lifetime.
    pub async fn start(self: &Arc<Self>) -> Result<(), ServiceError> {
        self.stop_requested.store(false, Ordering::Release);
        let result = self.start_once().await;
        if !self.stop_requested() {
            self.ensure_background_monitor();
        }
        result
    }

    fn ensure_background_monitor(self: &Arc<Self>) {
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let mut guard = self.monitor_task.lock().unwrap_or_else(|e| e.into_inner());
        if self.stop_requested() || guard.as_ref().is_some_and(|handle| !handle.is_finished()) {
            return;
        }
        self.monitor_started.store(true, Ordering::Release);
        *guard = Some(super::process_monitor::spawn(
            &runtime,
            Arc::downgrade(self),
        ));
    }

    /// Spawns the child service and health-gates readiness once.
    pub(super) async fn start_once(&self) -> Result<(), ServiceError> {
        if self.stop_requested.load(Ordering::Acquire) {
            return Err(ServiceError::new(
                "unavailable",
                "exec-memoryd is stopping",
                true,
            ));
        }
        // Step 1: Verify liveness if a child is already recorded
        if self.is_child_running() {
            if self.check_owned_health(Duration::from_millis(500)).await {
                return Ok(());
            }
            self.stop_child();
        }

        // Step 2: Spawn new child if not running
        {
            let mut guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
            if self.stop_requested.load(Ordering::Acquire) {
                return Err(ServiceError::new(
                    "unavailable",
                    "exec-memoryd is stopping",
                    true,
                ));
            }
            if guard.is_none() {
                let owner_token = uuid::Uuid::new_v4().to_string();
                *self.owner_token.lock().unwrap_or_else(|e| e.into_inner()) =
                    Some(owner_token.clone());
                *guard = Some(process_host::spawn(
                    &self.binary_path,
                    &self.data_dir,
                    self.home_root.as_deref(),
                    &owner_token,
                )?);
            }
        }

        // Step 3: Wait for readiness via health check
        let deadline = tokio::time::Instant::now() + self.readiness_timeout;
        let mut backoff = Duration::from_millis(20);
        let max_backoff = Duration::from_millis(200);

        while tokio::time::Instant::now() < deadline {
            // Check process exit before attempting health probe
            self.check_premature_exit()?;

            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                break;
            }
            let probe_timeout = remaining.min(Duration::from_millis(100));

            if self.check_owned_health(probe_timeout).await {
                return Ok(());
            }

            // Check process exit after attempting health probe
            self.check_premature_exit()?;

            let remaining_after = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining_after.is_zero() {
                break;
            }
            let sleep_dur = backoff.min(remaining_after);
            tokio::time::sleep(sleep_dur).await;
            backoff = (backoff * 2).min(max_backoff);
        }

        // Final check for premature exit before generic timeout
        self.check_premature_exit()?;

        if !self.is_child_running() {
            return Err(ServiceError::new(
                "unavailable",
                "exec-memoryd exited prematurely before becoming healthy",
                true,
            ));
        }

        // Readiness timeout reached: reap and clear the child so failure is not latched
        self.stop_child();

        let ms = self.readiness_timeout.as_millis();
        let timeout_desc = if self.readiness_timeout.as_secs() >= 1
            && self.readiness_timeout.subsec_millis() == 0
        {
            format!("{} seconds", self.readiness_timeout.as_secs())
        } else if ms >= 1000 {
            format!("{:.1} seconds", self.readiness_timeout.as_secs_f64())
        } else {
            format!("{ms} ms")
        };
        Err(ServiceError::new(
            "unavailable",
            format!("exec-memoryd failed to report healthy within {timeout_desc}"),
            true,
        ))
    }

    async fn check_owned_health(&self, timeout: Duration) -> bool {
        let token = self
            .owner_token
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if let Some(token) = token {
            self.manager.check_health_for_owner(timeout, token).await
        } else {
            false
        }
    }

    /// Bounded graceful shutdown of the child process.
    pub fn stop(&self) {
        self.stop_requested.store(true, Ordering::Release);
        if let Some(handle) = self
            .monitor_task
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            handle.abort();
        }
        self.monitor_started.store(false, Ordering::Release);
        self.stop_child();
    }

    pub(super) fn stop_requested(&self) -> bool {
        self.stop_requested.load(Ordering::Acquire)
    }

    pub(super) fn clear_monitor_started(&self) {
        self.monitor_started.store(false, Ordering::Release);
    }

    fn stop_child(&self) {
        let host = self.child.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(host) = host {
            host.stop();
        }
    }
}

impl Drop for MemorySupervisor {
    fn drop(&mut self) {
        self.stop();
    }
}
