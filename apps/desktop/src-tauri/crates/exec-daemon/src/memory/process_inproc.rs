//! `exec-memoryd` hosted on a thread of this process (`EXEC_OPT_MEMORYD_INPROC=1`, RFC-B4).
//!
//! The service keeps its sockets, protocol and database exactly as in the child, so every client
//! is unchanged. What changes is that it shares this process's allocator and loses the second
//! process's fixed cost. The hard boundary the child gave is rebuilt from three rules:
//! - It runs on its own small runtime, so a stalled task can only starve that runtime, never the
//!   daemon's. A panic is caught at the thread boundary and reads as "the service ended", which
//!   the supervisor restarts like a crashed child.
//! - Stopping is bounded. The service's own shutdown quiesces the database with a grace period and
//!   then interrupts and fences anything still running (`db::containment`), so a stalled query
//!   cannot keep writing. If the thread still has not ended in time it is detached and reported.
//! - The thread owns its runtime and tears it down with a bound, so a blocked worker cannot hold
//!   a restart or the daemon's exit open.

use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use exec_memoryd::shutdown::ShutdownCoordinator;
use exec_memoryd::{MemoryConfig, MemoryService};

/// How long the runtime may take to drop its tasks once the service has returned.
const RUNTIME_TEARDOWN: Duration = Duration::from_secs(2);
/// Workers for the service's own runtime. Blocking database work has a separate pool.
const WORKERS: usize = 2;

pub(super) struct InProcess {
    shutdown: ShutdownCoordinator,
    ended: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

/// Marks the thread as ended on every exit path, including an unwind.
struct EndedOnDrop(Arc<AtomicBool>);

impl Drop for EndedOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

impl InProcess {
    pub(super) fn start(config: MemoryConfig) -> Result<Self, ServiceError> {
        let service = MemoryService::new(config);
        let shutdown = service.shutdown_coordinator().clone();
        Self::host(shutdown, move || async move {
            let mut service = Some(service);
            let result = service
                .take()
                .expect("single in-process start")
                .run()
                .await
                .map_err(|error| error.to_string());
            drop(service);
            result
        })
    }

    /// Runs `service` on its own thread and runtime. Generic so the host's bounds can be tested
    /// with services that stall or panic on purpose.
    pub(super) fn host<F, Fut>(
        shutdown: ShutdownCoordinator,
        service: F,
    ) -> Result<Self, ServiceError>
    where
        F: FnOnce() -> Fut + Send + 'static,
        Fut: Future<Output = Result<(), String>>,
    {
        let ended = Arc::new(AtomicBool::new(false));
        let flag = ended.clone();
        let thread = std::thread::Builder::new()
            .name("exec-memoryd".into())
            .spawn(move || {
                let _ended = EndedOnDrop(flag);
                let runtime = match tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(WORKERS)
                    .thread_name("exec-memoryd-worker")
                    .enable_all()
                    .build()
                {
                    Ok(runtime) => runtime,
                    Err(error) => return tracing::warn!(target: "memory", kind = ?error.kind(), "in-process runtime failed"),
                };
                // Drop `service` and its returned future before `runtime.shutdown_timeout`
                // so `SocketLease`s and `.owner.lock` release immediately.
                let outcome = {
                    let mut service = Some(service);
                    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        let future = service.take().expect("single host run")();
                        drop(service);
                        runtime.block_on(future)
                    }))
                };
                match outcome {
                    Ok(Ok(())) => {}
                    Ok(Err(_error)) => tracing::warn!(target: "memory", "in-process service ended with error"),
                    Err(_) => {
                        tracing::error!(target: "memory", "in-process service panicked; it will be restarted")
                    }
                }
                runtime.shutdown_timeout(RUNTIME_TEARDOWN);
            })
            .map_err(|error| {
                ServiceError::new(
                    "unavailable",
                    format!("Failed to start the in-process memory service: {error}"),
                    true,
                )
            })?;
        Ok(Self {
            shutdown,
            ended,
            thread: Some(thread),
        })
    }

    pub(super) fn is_running(&self) -> bool {
        !self.ended.load(Ordering::Acquire)
    }

    /// Asks the service to stop and waits up to `within`. Returns whether it ended in time. A
    /// thread that did not end is detached: it can no longer write (the database is fenced), and
    /// it holds the memory ownership lock, so a restart fails visibly and is retried.
    pub(super) fn stop(mut self, within: Duration) -> bool {
        self.shutdown.shutdown();
        let deadline = Instant::now() + within;
        while self.is_running() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        let ended = !self.is_running();
        match self.thread.take() {
            Some(thread) if ended => {
                let _ = thread.join();
            }
            _ => {
                tracing::warn!(target: "memory", timeout_ms = within.as_millis() as u64, "in-process service did not stop within timeout; detached")
            }
        }
        ended
    }
}
