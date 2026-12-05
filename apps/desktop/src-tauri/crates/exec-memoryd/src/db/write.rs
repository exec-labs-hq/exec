//! Database access coordinator with serialized writer.

use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use super::containment::{Containment, Drain};
use super::open::{
    identity, open_database, open_pinned_reader, validate_identity, DatabaseIdentity,
};

#[derive(Clone)]
pub struct DbHandle {
    db_path: PathBuf,
    identity: Option<DatabaseIdentity>,
    file_database: bool,
    ownership: Option<Arc<crate::ownership::MemoryOwnership>>,
    writer: Arc<Mutex<Connection>>,
    cancellation: Arc<crate::queue::cancellation::CancellationRegistry>,
    /// Signalled after every committed write, so the idle queue worker never has to poll.
    queue_wake: Arc<tokio::sync::Notify>,
    /// Admits work, interrupts it and drains it when the host stops (RFC-B4).
    containment: Arc<Containment>,
}

impl DbHandle {
    fn new(db_path: PathBuf, mut conn: Connection) -> Result<Self, MemoryProtocolError> {
        let file_database = conn.path().is_some();
        let identity = identity(&db_path).ok();
        let containment = Containment::new();
        containment
            .install_fence(&mut conn)
            .map_err(|error| MemoryProtocolError::Internal(error.to_string()))?;
        Ok(Self {
            db_path,
            identity,
            file_database,
            ownership: None,
            writer: Arc::new(Mutex::new(conn)),
            cancellation: Arc::new(crate::queue::cancellation::CancellationRegistry::new()),
            queue_wake: Arc::new(tokio::sync::Notify::new()),
            containment,
        })
    }

    /// Stops new database work, interrupts what is running and waits up to `within` for it to end.
    /// Work admitted before the stop but still queued never runs.
    pub fn quiesce(&self, within: std::time::Duration) -> Drain {
        self.containment.quiesce(within)
    }

    /// Shutdown form of `quiesce`: statements get `grace` to finish before they are interrupted.
    pub fn quiesce_gracefully(
        &self,
        grace: std::time::Duration,
        within: std::time::Duration,
    ) -> Drain {
        self.containment.quiesce_gracefully(grace, within)
    }

    pub fn containment(&self) -> &Arc<Containment> {
        &self.containment
    }

    pub fn with_ownership(mut self, lease: Arc<crate::ownership::MemoryOwnership>) -> Self {
        self.ownership = Some(lease);
        self
    }

    /// Wakes the queue worker. `notify_one` keeps a permit when nobody waits, so a write that
    /// commits between the worker's last check and its wait is never lost.
    pub fn queue_wake(&self) -> &Arc<tokio::sync::Notify> {
        &self.queue_wake
    }

    pub fn cancellation(&self) -> &Arc<crate::queue::cancellation::CancellationRegistry> {
        &self.cancellation
    }

    pub fn open(db_path: impl Into<PathBuf>) -> Result<Self, MemoryProtocolError> {
        let p: PathBuf = db_path.into();
        let conn = open_database(&p)?;
        identity(&p).map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        Self::new(p, conn)
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    /// Access the serialized write connection under a lock (blocking).
    pub fn with_writer<F, R>(&self, f: F) -> R
    where
        F: FnOnce(&mut Connection) -> R,
    {
        let mut guard = self.writer.lock().expect("DbHandle writer mutex poisoned");
        f(&mut guard)
    }

    /// Async write task execution on tokio blocking thread pool.
    pub async fn with_write<F, R>(&self, f: F) -> Result<R, MemoryProtocolError>
    where
        F: FnOnce(&mut Connection) -> Result<R, MemoryProtocolError> + Send + 'static,
        R: Send + 'static,
    {
        self.execute_write(true, f).await
    }

    /// Internal write execution that does not signal `queue_wake`.
    ///
    /// Used by queue-worker lease/progress/completion housekeeping and background
    /// index maintenance so internal bookkeeping never self-wakes the worker or
    /// defeats retry backoff.
    pub async fn with_write_quiet<F, R>(&self, f: F) -> Result<R, MemoryProtocolError>
    where
        F: FnOnce(&mut Connection) -> Result<R, MemoryProtocolError> + Send + 'static,
        R: Send + 'static,
    {
        self.execute_write(false, f).await
    }

    async fn execute_write<F, R>(&self, notify_queue: bool, f: F) -> Result<R, MemoryProtocolError>
    where
        F: FnOnce(&mut Connection) -> Result<R, MemoryProtocolError> + Send + 'static,
        R: Send + 'static,
    {
        let writer = self.writer.clone();
        let ownership = self.ownership.clone();
        let db_path = self.db_path.clone();
        let identity = self.identity;
        let file_database = self.file_database;
        let wake = self.queue_wake.clone();
        let mut admission = self.containment.admit()?;
        tokio::task::spawn_blocking(move || {
            let _ownership = ownership;
            if let Some(ownership) = &_ownership {
                ownership.revalidate()?;
            }
            // A closure that panicked inside its transaction has already rolled it back, so the
            // connection is sound. Refusing the lock for ever would wedge every later write.
            let mut guard = writer.lock().unwrap_or_else(|poisoned| {
                let connection = poisoned.into_inner();
                if !connection.is_autocommit() {
                    let _ = connection.execute_batch("ROLLBACK");
                }
                connection
            });
            // Work that queued behind a stalled writer must not mutate after the stop.
            admission.still_allowed()?;
            admission.register(guard.get_interrupt_handle());
            if let Some(ownership) = &_ownership {
                ownership.revalidate()?;
            }
            if file_database {
                validate_identity(&db_path, identity)
                    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
            }
            let result = admission.classify(f(&mut guard));
            drop(guard);
            if notify_queue && result.is_ok() {
                wake.notify_one();
            }
            result
        })
        .await
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?
    }

    /// Like `with_write`, for a caller that only waits until `deadline`.
    ///
    /// The deadline is checked once, after the writer lock is won and before
    /// `f` runs. Past it, `f` is never called and the error is `Timeout`, so
    /// that error always means nothing was written. Once `f` starts it runs to
    /// completion and its real result is returned, even late: a transaction
    /// cannot be abandoned half way, and reporting failure for a write that
    /// then commits would be a lie.
    pub async fn with_write_before<F, R>(
        &self,
        deadline: Instant,
        f: F,
    ) -> Result<R, MemoryProtocolError>
    where
        F: FnOnce(&mut Connection) -> Result<R, MemoryProtocolError> + Send + 'static,
        R: Send + 'static,
    {
        self.with_write(move |conn| {
            if Instant::now() >= deadline {
                return Err(MemoryProtocolError::Timeout(
                    "deadline passed before the write started; nothing was written".into(),
                ));
            }
            f(conn)
        })
        .await
    }

    /// Async read task execution on tokio blocking thread pool using dedicated read connection.
    /// Under WAL mode, this executes concurrently with active write transactions.
    pub async fn with_read<F, R>(&self, f: F) -> Result<R, MemoryProtocolError>
    where
        F: FnOnce(&Connection) -> Result<R, MemoryProtocolError> + Send + 'static,
        R: Send + 'static,
    {
        let db_path = self.db_path.clone();
        let identity = self.identity;
        let ownership = self.ownership.clone();
        let mut admission = self.containment.admit()?;
        tokio::task::spawn_blocking(move || {
            let _ownership = ownership;
            if let Some(ownership) = &_ownership {
                ownership.revalidate()?;
            }
            admission.still_allowed()?;
            let conn = open_pinned_reader(&db_path, identity)
                .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
            admission.register(conn.get_interrupt_handle());
            admission.classify(f(&conn))
        })
        .await
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?
    }

    /// Opens an independent read connection for queries without blocking writer.
    pub fn open_reader(&self) -> Result<Connection, rusqlite::Error> {
        open_pinned_reader(&self.db_path, self.identity)
    }
}
