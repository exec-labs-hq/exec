use super::super::*;

impl Store {
    /// Take the database lock. The one door to the local database.
    ///
    /// A poisoned lock means a previous holder panicked mid-transaction, so the
    /// only safe answer is to refuse rather than to reason about what it left
    /// behind.
    ///
    /// This does not reduce contention and is not a performance measure: it is
    /// the same mutex, taken the same way. What it buys is that the refusal is
    /// worded once. Callers hold the guard for a short, IO-free transaction and
    /// drop it; anything slow - Git, the filesystem, the network - happens after
    /// the guard is gone, which is the actual protection against a stalled UI.
    pub fn lock_connection(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        let guard = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        if self.closed.load(std::sync::atomic::Ordering::Acquire) {
            return Err("Exec is shutting down.".to_string());
        }
        Ok(guard)
    }

    /// Collapse the write-ahead log back into the main database on shutdown.
    ///
    /// `wal_autocheckpoint` is deliberately `0` (see `from_connection_controlled`),
    /// so the `-wal` file only ever grows for the process lifetime and is only
    /// ever collapsed here. This is housekeeping, not durability: `synchronous =
    /// FULL` already makes every commit crash-safe, so a skipped or incomplete
    /// checkpoint loses nothing - the next launch recovers the `-wal` on open.
    /// What it buys is a clean quit that truncates `-wal` to zero bytes and lets
    /// SQLite release the `-shm` shared-memory file instead of leaving both on
    /// disk until the next startup.
    ///
    /// This runs on the event loop during `RunEvent::Exit`, so it is strictly
    /// bounded and never stalls teardown. It waits briefly for any in-flight
    /// write to release the connection lock, then gives up. A poisoned lock -
    /// a prior holder that panicked mid-transaction - is left untouched.
    pub fn checkpoint_wal_for_shutdown(&self) -> bool {
        self.shutdown_close_and_checkpoint()
    }

    /// Fence every later Store access under the exclusive guard before checkpoint.
    /// A busy/poisoned writer or incomplete checkpoint is never clean evidence.
    pub fn shutdown_close_and_checkpoint(&self) -> bool {
        const LOCK_WAIT: std::time::Duration = std::time::Duration::from_millis(500);
        let deadline = std::time::Instant::now() + LOCK_WAIT;
        let connection = loop {
            match self.connection.try_lock() {
                Ok(guard) => break guard,
                Err(std::sync::TryLockError::Poisoned(_)) => {
                    tracing::warn!(target: "store", "shutdown WAL checkpoint skipped: store lock poisoned");
                    return false;
                }
                Err(std::sync::TryLockError::WouldBlock) => {
                    if std::time::Instant::now() >= deadline {
                        tracing::warn!(target: "store", "shutdown WAL checkpoint skipped: writer still active");
                        return false;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
            }
        };
        self.closed
            .store(true, std::sync::atomic::Ordering::Release);
        if connection
            .busy_timeout(std::time::Duration::from_millis(250))
            .is_err()
        {
            return false;
        }
        // `PRAGMA wal_checkpoint(TRUNCATE)` returns `(busy, log, checkpointed)`;
        // a `busy` of `0` means the log was fully reclaimed and truncated.
        match connection.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
            row.get::<_, i64>(0)
        }) {
            Ok(0) => true,
            Ok(_) => {
                tracing::warn!(target: "store", "shutdown WAL checkpoint incomplete: log still in use");
                false
            }
            Err(_error) => {
                tracing::warn!(target: "store", "shutdown WAL checkpoint failed");
                false
            }
        }
    }

    pub fn requires_upgrade(path: &Path) -> Result<bool, migrations::MigrationPreflightError> {
        migrations::requires_upgrade(path)
    }

    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        migrations::preflight(path).map_err(|error| error.to_string())?;
        Self::open_after_preflight(path)
    }

    pub fn open_after_preflight(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let connection = Connection::open(path).map_err(db_error)?;
        Self::from_connection(connection)
    }

    pub fn open_controlled(
        path: &Path,
        control: &migrations::MigrationControl,
    ) -> Result<Self, StoreOpenError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(StoreOpenError::Io)?;
        }
        migrations::preflight_controlled(path, control).map_err(StoreOpenError::Preflight)?;
        let connection =
            Connection::open(path).map_err(|error| StoreOpenError::Database(db_error(error)))?;
        Self::from_connection_controlled(connection, Some(control))
            .map_err(StoreOpenError::Database)
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn open_in_memory() -> Result<Self, String> {
        Self::from_connection(Connection::open_in_memory().map_err(db_error)?)
    }

    fn from_connection(connection: Connection) -> Result<Self, String> {
        Self::from_connection_controlled(connection, None)
    }

    fn from_connection_controlled(
        mut connection: Connection,
        control: Option<&migrations::MigrationControl>,
    ) -> Result<Self, String> {
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "foreign_keys", "ON")
            .map_err(db_error)?;
        connection
            .pragma_update(None, "journal_mode", "WAL")
            .map_err(db_error)?;
        connection
            .pragma_update(None, "synchronous", "FULL")
            .map_err(db_error)?;
        connection
            .pragma_update(None, "wal_autocheckpoint", 0)
            .map_err(db_error)?;
        match control {
            Some(control) => migrations::run_controlled(&mut connection, control),
            None => migrations::run(&mut connection),
        }
        .map_err(|error| error.to_string())?;
        let _ = crate::store::conversations::heal_attached_placeholder_titles(&connection);

        let path = connection
            .path()
            .filter(|path| !path.is_empty() && *path != ":memory:")
            .map(std::path::PathBuf::from);
        let store = Self {
            connection: Mutex::new(connection),
            path,
            closed: std::sync::atomic::AtomicBool::new(false),
        };
        // Data-driven model selection (T6.D): built-in defaults exist from the
        // first boot so resolution never falls back to a compile-time enum.
        store.seed_default_model_profiles()?;
        Ok(store)
    }
}
