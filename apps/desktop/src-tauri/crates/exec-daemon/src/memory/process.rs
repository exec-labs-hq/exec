//! Process supervisor for the exec-memoryd child service.

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use exec_domain::reliability::ServiceError;

use super::client::MemoryManager;
use super::process_binary::resolve_binary;

pub struct MemorySupervisor {
    binary_path: PathBuf,
    data_dir: PathBuf,
    child: Mutex<Option<Child>>,
    owner_token: Mutex<Option<String>>,
    manager: MemoryManager,
    readiness_timeout: Duration,
    monitor_started: AtomicBool,
    stop_requested: AtomicBool,
}

impl MemorySupervisor {
    pub fn new(data_root: &Path) -> Result<Self, ServiceError> {
        Self::with_config(data_root, resolve_binary()?, Duration::from_secs(10))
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

        let manager = MemoryManager::new(&memory_dir);

        Ok(Self {
            binary_path,
            data_dir: memory_dir,
            child: Mutex::new(None),
            owner_token: Mutex::new(None),
            manager,
            readiness_timeout,
            monitor_started: AtomicBool::new(false),
            stop_requested: AtomicBool::new(false),
        })
    }

    pub fn manager(&self) -> &MemoryManager {
        &self.manager
    }

    /// Returns true if the child process is currently running.
    pub fn is_child_running(&self) -> bool {
        let mut guard = self.child.lock().unwrap();
        if let Some(child) = guard.as_mut() {
            match child.try_wait() {
                Ok(None) => true,
                _ => {
                    let _ = child.wait();
                    *guard = None;
                    false
                }
            }
        } else {
            false
        }
    }

    fn check_premature_exit(&self) -> Result<(), ServiceError> {
        let mut guard = self.child.lock().unwrap();
        if let Some(child) = guard.as_mut() {
            match child.try_wait() {
                Ok(Some(status)) => {
                    let _ = child.wait();
                    *guard = None;
                    return Err(ServiceError::new(
                        "unavailable",
                        format!("exec-memoryd exited prematurely with status: {status}"),
                        true,
                    ));
                }
                Err(err) => {
                    *guard = None;
                    return Err(ServiceError::new(
                        "unavailable",
                        format!("exec-memoryd exited prematurely: {err}"),
                        true,
                    ));
                }
                Ok(None) => {}
            }
        }
        Ok(())
    }

    /// Starts the child now and keeps it supervised for this `Arc` lifetime.
    pub async fn start(self: &Arc<Self>) -> Result<(), ServiceError> {
        self.stop_requested.store(false, Ordering::Release);
        let result = self.start_once().await;
        self.ensure_background_monitor();
        result
    }

    fn ensure_background_monitor(self: &Arc<Self>) {
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        if self
            .monitor_started
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            super::process_monitor::spawn(&runtime, Arc::downgrade(self));
        }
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
        let is_running = {
            let mut guard = self.child.lock().unwrap();
            if let Some(child) = guard.as_mut() {
                match child.try_wait() {
                    Ok(None) => true,
                    _ => {
                        let _ = child.wait();
                        *guard = None;
                        false
                    }
                }
            } else {
                false
            }
        };

        if is_running {
            if self.check_owned_health(Duration::from_millis(500)).await {
                return Ok(());
            }
            self.stop_child();
        }

        // Step 2: Spawn new child if not running
        {
            let mut guard = self.child.lock().unwrap();
            if self.stop_requested.load(Ordering::Acquire) {
                return Err(ServiceError::new(
                    "unavailable",
                    "exec-memoryd is stopping",
                    true,
                ));
            }
            if guard.is_none() {
                let owner_token = uuid::Uuid::new_v4().to_string();
                *self.owner_token.lock().unwrap() = Some(owner_token.clone());
                // Discrete argument array: never execute unsanitized shell strings
                let mut cmd = Command::new(&self.binary_path);
                cmd.arg("--data-dir")
                    .arg(&self.data_dir)
                    .arg("--owner-token")
                    .arg(owner_token)
                    .arg("--parent-lifetime-stdin")
                    .stdin(Stdio::piped());
                #[cfg(test)]
                {
                    // Unit runtimes start real children under temporary roots.
                    // Keep note storage and source scanning inside that fixture.
                    cmd.arg("--notes-root")
                        .arg(self.data_dir.join("notes"))
                        .arg("--home-dir")
                        .arg(self.data_dir.join("home"));
                }

                let child = cmd.spawn().map_err(|err| {
                    ServiceError::new(
                        "unavailable",
                        format!("Failed to spawn exec-memoryd: {err}"),
                        true,
                    )
                })?;
                *guard = Some(child);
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

        let timeout_desc = if self.readiness_timeout.as_secs() >= 1
            && self.readiness_timeout.subsec_millis() == 0
        {
            format!("{} seconds", self.readiness_timeout.as_secs())
        } else if self.readiness_timeout.as_millis() >= 1000 {
            format!("{:.1} seconds", self.readiness_timeout.as_secs_f64())
        } else {
            format!("{} ms", self.readiness_timeout.as_millis())
        };

        Err(ServiceError::new(
            "unavailable",
            format!("exec-memoryd failed to report healthy within {timeout_desc}"),
            true,
        ))
    }

    async fn check_owned_health(&self, timeout: Duration) -> bool {
        let token = self.owner_token.lock().unwrap().clone();
        if let Some(token) = token {
            self.manager.check_health_for_owner(timeout, token).await
        } else {
            false
        }
    }

    /// Bounded graceful shutdown of the child process.
    pub fn stop(&self) {
        self.stop_requested.store(true, Ordering::Release);
        self.stop_child();
    }

    pub(super) fn stop_requested(&self) -> bool {
        self.stop_requested.load(Ordering::Acquire)
    }

    fn stop_child(&self) {
        let mut guard = self.child.lock().unwrap();
        if let Some(mut child) = guard.take() {
            #[cfg(unix)]
            {
                unsafe {
                    libc::kill(child.id() as i32, libc::SIGTERM);
                }
            }
            // Allow bounded grace period of 2 seconds before kill
            let mut waited = 0;
            while waited < 20 {
                match child.try_wait() {
                    Ok(Some(_)) => return,
                    _ => {
                        std::thread::sleep(Duration::from_millis(100));
                        waited += 1;
                    }
                }
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for MemorySupervisor {
    fn drop(&mut self) {
        self.stop();
    }
}
