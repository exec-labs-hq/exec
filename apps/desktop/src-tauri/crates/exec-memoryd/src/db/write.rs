//! Database access coordinator with serialized writer.

use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use super::open::{open_connection, open_database};

#[derive(Clone)]
pub struct DbHandle {
    db_path: PathBuf,
    writer: Arc<Mutex<Connection>>,
    cancellation: Arc<crate::queue::cancellation::CancellationRegistry>,
}

impl DbHandle {
    pub fn new(db_path: impl Into<PathBuf>, conn: Connection) -> Self {
        Self {
            db_path: db_path.into(),
            writer: Arc::new(Mutex::new(conn)),
            cancellation: Arc::new(crate::queue::cancellation::CancellationRegistry::new()),
        }
    }

    pub fn cancellation(&self) -> &Arc<crate::queue::cancellation::CancellationRegistry> {
        &self.cancellation
    }

    pub fn open(db_path: impl Into<PathBuf>) -> Result<Self, MemoryProtocolError> {
        let p: PathBuf = db_path.into();
        let conn = open_database(&p)?;
        Ok(Self::new(p, conn))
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
        let writer = self.writer.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = writer
                .lock()
                .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
            f(&mut guard)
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
        tokio::task::spawn_blocking(move || {
            let conn = open_connection(&db_path)
                .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
            f(&conn)
        })
        .await
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?
    }

    /// Opens an independent read connection for queries without blocking writer.
    pub fn open_reader(&self) -> Result<Connection, rusqlite::Error> {
        open_connection(&self.db_path)
    }
}
