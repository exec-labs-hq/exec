//! One lazy host per Console account epoch. Failed mutations are never replayed.
mod cleanup;
mod health;
mod idle;
mod startup;
pub(crate) use idle::OwnedLease;
#[cfg(test)]
mod startup_fixture;
#[cfg(test)]
mod startup_hooks;
#[cfg(test)]
mod startup_tests;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::deadline::Deadline;
use super::host::{errors, paths::Launch, Connection, EventSink};

struct Retry {
    failures: u8,
    next: Instant,
    failed_generation: Option<u64>,
}
pub(crate) struct HostBridge {
    launch: Result<Launch, ServiceError>,
    events: EventSink,
    current: Mutex<Option<(Arc<Connection>, Instant)>>,
    boot: Arc<tokio::sync::Mutex<()>>,
    retry: Mutex<Retry>,
    epoch: AtomicU64,
    generation: AtomicU64,
    request: AtomicU64,
    desired: AtomicBool,
    idle: idle::Tracker,
    started: AtomicBool,
    closed: AtomicBool,
    monitored: AtomicBool,
    #[cfg(test)]
    startup_hook: Mutex<Option<startup_hooks::StartupHook>>,
}

impl HostBridge {
    pub(crate) fn new(
        launch: Result<Launch, ServiceError>,
        epoch: u64,
        events: EventSink,
    ) -> Arc<Self> {
        Arc::new(Self {
            launch,
            events,
            current: Mutex::new(None),
            boot: Arc::new(tokio::sync::Mutex::new(())),
            retry: Mutex::new(Retry {
                failures: 0,
                next: Instant::now(),
                failed_generation: None,
            }),
            epoch: AtomicU64::new(epoch),
            generation: AtomicU64::new(0),
            request: AtomicU64::new(0),
            desired: AtomicBool::new(false),
            idle: idle::Tracker::new(),
            started: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            monitored: AtomicBool::new(false),
            #[cfg(test)]
            startup_hook: Mutex::new(None),
        })
    }

    pub(crate) fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }
    pub(crate) fn has_started(&self) -> bool {
        self.started.load(Ordering::Acquire)
            || self.capture_current().is_some()
            || self.boot.try_lock().is_err()
    }
    fn require(&self, epoch: u64) -> Result<(), ServiceError> {
        if self.closed.load(Ordering::Acquire) || self.epoch.load(Ordering::Acquire) != epoch {
            Err(errors::unavailable())
        } else {
            Ok(())
        }
    }

    pub(crate) async fn call(
        self: &Arc<Self>,
        epoch: u64,
        operation: &str,
        args: Value,
        deadline: Deadline,
    ) -> Result<Value, ServiceError> {
        let _lease = self.lease();
        let connection = self.ensure(epoch, deadline).await?;
        self.require(epoch)?;
        let id = self.next_request_id()?;
        let value = connection
            .call(
                id,
                operation,
                args,
                deadline.remaining(Duration::from_secs(30))?,
            )
            .await?;
        self.require(epoch)?;
        Ok(value)
    }

    pub(crate) async fn ensure(
        self: &Arc<Self>,
        epoch: u64,
        deadline: Deadline,
    ) -> Result<Arc<Connection>, ServiceError> {
        self.require(epoch)?;
        let launch = self.launch.clone()?;
        self.idle.touch();
        self.desired.store(true, Ordering::Release);
        self.monitor();
        if let Some(connection) = self.live() {
            return Ok(connection);
        }
        let boot = tokio::time::timeout(
            deadline.remaining(Duration::from_secs(42))?,
            self.boot.clone().lock_owned(),
        )
        .await
        .map_err(|_| errors::timeout())?;
        self.require(epoch)?;
        if let Some(connection) = self.ready_current() {
            return Ok(connection);
        }
        if let Some(previous) = self.capture_current() {
            if !previous.has_exited() {
                return Err(errors::unavailable());
            }
            let mut current = self.current.lock().map_err(|_| errors::unavailable())?;
            if current
                .as_ref()
                .is_some_and(|(connection, _)| Arc::ptr_eq(connection, &previous))
            {
                current.take();
            }
            drop(current);
            self.failure(previous.generation);
        }
        let wait = self
            .retry
            .lock()
            .map_err(|_| errors::unavailable())?
            .next
            .saturating_duration_since(Instant::now());
        if wait > deadline.remaining(Duration::from_secs(42))? {
            return Err(errors::timeout());
        }
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
        self.require(epoch)?;
        let generation = self
            .generation
            .try_update(Ordering::AcqRel, Ordering::Acquire, |value| {
                value.checked_add(1)
            })
            .map_err(|_| errors::unavailable())?
            + 1;
        (self.events)(
            generation,
            json!({"t":"evt","name":"native.host","data":{"state":
            if self.started.load(Ordering::Acquire){"restarting"}else{"starting"}}}),
        );
        let until = Deadline(deadline.0.min(Instant::now() + Duration::from_secs(4)));
        let (sender, receiver) = tokio::sync::oneshot::channel();
        let owner = self.clone();
        tauri::async_runtime::spawn(startup::run(
            owner, epoch, generation, launch, boot, until, sender,
        ));
        tokio::time::timeout(until.remaining(Duration::from_secs(4))?, receiver)
            .await
            .map_err(|_| errors::timeout())?
            .map_err(|_| errors::unavailable())?
    }

    fn live(&self) -> Option<Arc<Connection>> {
        let _boot = self.boot.try_lock().ok()?;
        self.ready_current()
    }

    fn ready_current(&self) -> Option<Arc<Connection>> {
        self.current
            .lock()
            .ok()?
            .as_ref()
            .filter(|(connection, _)| connection.is_ready())
            .map(|(connection, _)| connection.clone())
    }

    fn failure(&self, generation: u64) {
        if let Ok(mut retry) = self.retry.lock() {
            if retry.failed_generation == Some(generation) {
                return;
            }
            retry.failed_generation = Some(generation);
            retry.failures = retry.failures.saturating_add(1).min(5);
            retry.next = Instant::now() + backoff(retry.failures);
            (self.events)(
                self.generation(),
                json!({"t":"evt","name":"native.host","data":
                {"state": if retry.failures >= 5 { "failed" } else { "restarting" }}}),
            );
        }
    }

    pub(crate) fn fence(&self, next_epoch: u64, closing: bool) {
        self.epoch.store(next_epoch, Ordering::Release);
        if closing {
            self.closed.store(true, Ordering::Release);
        }
        self.desired.store(false, Ordering::Release);
        if let Ok(mut retry) = self.retry.lock() {
            retry.failures = 0;
            retry.failed_generation = None;
            retry.next = Instant::now();
        }
        if self
            .generation
            .try_update(Ordering::AcqRel, Ordering::Acquire, |value| {
                value.checked_add(1)
            })
            .is_err()
        {
            self.closed.store(true, Ordering::Release);
        }
    }

    pub(crate) async fn shutdown(&self, duration: Duration) {
        if let Some(connection) = self.capture_current() {
            connection.shutdown(duration).await;
        }
        // Retention ends only after confirmed process exit, never after elapsed grace.
        let mut current = self
            .current
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if current
            .as_ref()
            .is_some_and(|(connection, _)| connection.has_exited())
        {
            current.take();
        }
    }
}

fn backoff(failures: u8) -> Duration {
    Duration::from_secs(match failures {
        0 | 1 => 1,
        2 => 2,
        3 => 4,
        4 => 8,
        _ => 30,
    })
}
