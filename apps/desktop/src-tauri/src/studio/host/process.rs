//! Actual child and process-group exit, rather than signals, releases ownership.
use std::io::Read;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_domain::operation::process::{ChildProcessRegistry, TrackedChildGroup};
use exec_domain::reliability::ServiceError;
use tokio::sync::Notify;

use super::paths::Launch;
use super::process_observation::observe_exit;
#[cfg(test)]
use super::process_observation::{ExitObserver, ExitPoint};

pub(super) struct Process {
    pub(super) pid: u32,
    stop_at: Mutex<Option<Instant>>,
    exited: AtomicBool,
    done: Notify,
}

impl Process {
    pub(super) fn spawn(
        launch: &Launch,
    ) -> Result<(Arc<Self>, ChildStdin, ChildStdout), ServiceError> {
        Self::spawn_with_poll(launch, observe_exit)
    }

    fn spawn_with_poll<F>(
        launch: &Launch,
        poll: F,
    ) -> Result<(Arc<Self>, ChildStdin, ChildStdout), ServiceError>
    where
        F: FnMut(&Child) -> std::io::Result<bool> + Send + 'static,
    {
        let mut command = Command::new(&launch.program);
        command
            .args(&launch.arguments)
            .current_dir(&launch.directory)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let child = command.spawn().map_err(|_| super::errors::unavailable())?;
        let pid = child.id();
        // All later failures retain the actual child until cleanup is verified.
        let mut owned = OwnedChild {
            child,
            reaped: false,
            signal: None,
            finished: false,
            guard: Some(ChildProcessRegistry::global().track_group(pid)),
            #[cfg(test)]
            observer: None,
        };
        let stdin = owned
            .child
            .stdin
            .take()
            .ok_or_else(super::errors::unavailable)?;
        let stdout = owned
            .child
            .stdout
            .take()
            .ok_or_else(super::errors::unavailable)?;
        if let Some(mut stderr) = owned.child.stderr.take() {
            std::thread::Builder::new()
                .name("studio-stderr".into())
                .spawn(move || {
                    // Fixed storage drains diagnostics without retaining provider
                    // text. Only the host's own marked log lines are forwarded.
                    let mut bytes = [0_u8; 8192];
                    let mut splitter = super::host_log::LineSplitter::default();
                    while let Ok(count) = stderr.read(&mut bytes) {
                        if count == 0 {
                            break;
                        }
                        splitter.feed(&bytes[..count], |line| {
                            if let Some(log) = super::host_log::parse(line) {
                                super::host_log::emit(&log);
                            }
                        });
                    }
                })
                .map_err(|_| super::errors::unavailable())?;
        }
        let process = Arc::new(Self {
            pid,
            stop_at: Mutex::new(None),
            exited: AtomicBool::new(false),
            done: Notify::new(),
        });
        // Keep a fallback owner when the OS refuses a new worker. The existing
        // blocking startup worker then performs actual cleanup before returning.
        let slot = Arc::new(Mutex::new(Some(owned)));
        let worker_slot = slot.clone();
        let owner = process.clone();
        if std::thread::Builder::new()
            .name("studio-child".into())
            .spawn(move || {
                let owned = worker_slot
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .take();
                if let Some(mut owned) = owned {
                    owned.reap(|| owner.stop_due(), poll);
                    owner.exited.store(true, Ordering::Release);
                    owner.done.notify_waiters();
                }
            })
            .is_err()
        {
            let owned = slot
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .take();
            drop(owned);
            return Err(super::errors::unavailable());
        }
        Ok((process, stdin, stdout))
    }

    fn stop_due(&self) -> bool {
        self.stop_at
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .is_some_and(|deadline| Instant::now() >= deadline)
    }

    pub(super) fn stop(&self, deadline: Instant) {
        let mut stop = self
            .stop_at
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        *stop = Some(stop.map_or(deadline, |prior| prior.min(deadline)));
    }

    pub(super) fn has_exited(&self) -> bool {
        self.exited.load(Ordering::Acquire)
    }

    pub(super) async fn wait(&self, duration: Duration) {
        let notified = self.done.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if !self.has_exited() {
            let _ = tokio::time::timeout(duration, notified).await;
        }
    }
}

struct OwnedChild {
    child: Child,
    reaped: bool,
    signal: Option<bool>,
    finished: bool,
    guard: Option<TrackedChildGroup>,
    #[cfg(test)]
    observer: Option<ExitObserver>,
}

impl OwnedChild {
    #[cfg(test)]
    fn observe(&self, point: ExitPoint) {
        if let Some(observer) = &self.observer {
            observer(point, &self.child, self.guard.is_some());
        }
    }

    fn reap(
        &mut self,
        stop: impl Fn() -> bool,
        mut poll: impl FnMut(&Child) -> std::io::Result<bool>,
    ) {
        loop {
            if !self.reaped {
                match poll(&self.child) {
                    Ok(exited) => {
                        // A successful WNOWAIT observation proves this child
                        // remains waitable and pins its numeric PID/group.
                        if exited || stop() {
                            self.force_once();
                        }
                        if exited && self.signal.is_some() {
                            // Disarm numeric cleanup while the PID is still pinned.
                            self.guard.take();
                            #[cfg(test)]
                            self.observe(ExitPoint::BeforeReap);
                            self.reaped =
                                self.child.try_wait().is_ok_and(|status| status.is_some());
                            #[cfg(test)]
                            if self.reaped {
                                self.observe(ExitPoint::AfterReap);
                            }
                        }
                    }
                    Err(_) => {
                        // Pinning is uncertain. Keep the actual owner, but do
                        // not let global numeric cleanup signal a reused ID.
                        self.guard.take();
                    }
                }
            }
            if self.reaped {
                #[cfg(test)]
                self.observe(ExitPoint::BeforeGroupObservation);
                if !group_alive(self.child.id()) {
                    self.finished = true;
                    return;
                }
            }
            std::thread::sleep(if self.signal.is_some() {
                Duration::from_millis(250)
            } else {
                Duration::from_millis(10)
            });
        }
    }

    fn force_once(&mut self) {
        if self.reaped || self.signal.is_some() {
            return;
        }
        #[cfg(test)]
        self.observe(ExitPoint::BeforeGroupSignal);
        #[cfg(unix)]
        {
            let result = unsafe { libc::kill(-(self.child.id() as i32), libc::SIGKILL) };
            self.signal = Some(
                result == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH),
            );
        }
        #[cfg(not(unix))]
        {
            self.signal = Some(self.child.kill().is_ok());
        }
    }
}

impl Drop for OwnedChild {
    fn drop(&mut self) {
        if !self.finished {
            self.reap(|| true, observe_exit);
        }
    }
}

#[cfg(unix)]
fn group_alive(pid: u32) -> bool {
    let result = unsafe { libc::kill(-(pid as i32), 0) };
    result == 0 || std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
}

#[cfg(not(unix))]
fn group_alive(_pid: u32) -> bool {
    false
}

#[cfg(test)]
mod tests;
