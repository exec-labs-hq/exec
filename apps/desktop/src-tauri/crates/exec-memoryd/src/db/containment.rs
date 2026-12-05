//! Containment of in-flight database work (RFC-B4).
//!
//! A stalled query or a panicking worker must not be able to wedge the host or keep mutating
//! after the host decided to stop. Three rules make that true:
//! - Work is admitted before it is queued. `quiesce` marks the handle stopped, interrupts every
//!   statement that is running, and waits a bounded time for admitted work to drain.
//! - Once the grace period is over a write fence denies every data change, so a closure that
//!   ignores the interrupt still cannot mutate.
//! - Every closure re-checks the stop mark after it wins the writer lock and before it runs, so
//!   work that queued behind a stalled writer can never mutate after the stop.
//! - Interrupts are cooperative: SQLite aborts the running statement and the open transaction
//!   rolls back as the closure returns, so nothing half-written is committed.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::InterruptHandle;

/// How a `quiesce` ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Drain {
    /// Every admitted piece of work has finished.
    Clean,
    /// Work was still running at the deadline. It was interrupted and cannot start anything new.
    TimedOut { still_running: usize },
}

#[derive(Default)]
struct Ledger {
    in_flight: usize,
    next_id: u64,
    handles: Vec<(u64, InterruptHandle)>,
}

#[derive(Default)]
pub struct Containment {
    stopped: AtomicBool,
    /// Set once the grace period is over: running closures may no longer change data.
    fenced: AtomicBool,
    generation: AtomicU64,
    ledger: Mutex<Ledger>,
    drained: Condvar,
}

fn stopped_error() -> MemoryProtocolError {
    MemoryProtocolError::ServiceUnavailable("memory is stopping".into())
}

impl Containment {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn ledger(&self) -> std::sync::MutexGuard<'_, Ledger> {
        self.ledger
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    /// How many times the handle has been stopped.
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// Admits one piece of work, or refuses it once the handle is stopped.
    pub fn admit(self: &Arc<Self>) -> Result<Admission, MemoryProtocolError> {
        let mut ledger = self.ledger();
        if self.is_stopped() {
            return Err(stopped_error());
        }
        ledger.in_flight += 1;
        Ok(Admission {
            owner: self.clone(),
            registered: None,
        })
    }

    /// Stops new work, interrupts what is running, and waits up to `within` for it to drain.
    pub fn quiesce(&self, within: Duration) -> Drain {
        self.quiesce_gracefully(Duration::ZERO, within)
    }

    /// Like `quiesce`, but running statements get `grace` to finish on their own before they are
    /// interrupted, so an ordinary commit that is about to land is not thrown away at shutdown.
    /// New work is refused from the first moment either way.
    pub fn quiesce_gracefully(&self, grace: Duration, within: Duration) -> Drain {
        let started = Instant::now();
        {
            let _ledger = self.ledger();
            if !self.stopped.swap(true, Ordering::SeqCst) {
                self.generation.fetch_add(1, Ordering::SeqCst);
            }
        }
        let deadline = started + within;
        let interrupt_from = started + grace;
        let mut ledger = self.ledger();
        while ledger.in_flight > 0 {
            let now = Instant::now();
            if now >= deadline {
                self.fenced.store(true, Ordering::SeqCst);
                return Drain::TimedOut {
                    still_running: ledger.in_flight,
                };
            }
            // An interrupt only reaches a statement that is running, so it repeats while waiting.
            if now >= interrupt_from {
                self.fenced.store(true, Ordering::SeqCst);
                for (_, handle) in &ledger.handles {
                    handle.interrupt();
                }
            }
            let step = (deadline - now).min(Duration::from_millis(25));
            ledger = self
                .drained
                .wait_timeout(ledger, step)
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .0;
        }
        Drain::Clean
    }

    /// Accepts work again, for a host that restarts the service in the same process.
    pub fn resume(&self) {
        let _ledger = self.ledger();
        self.fenced.store(false, Ordering::SeqCst);
        self.stopped.store(false, Ordering::SeqCst);
    }
}

/// Statements that change the database. After a stop none of them may prepare, so a closure that
/// ignores interrupts and keeps going still cannot write. Reads and `ROLLBACK` stay allowed.
pub fn changes_data(action: &AuthAction<'_>) -> bool {
    !matches!(
        action,
        AuthAction::Select
            | AuthAction::Read { .. }
            | AuthAction::Function { .. }
            | AuthAction::Transaction { .. }
            | AuthAction::Savepoint { .. }
            | AuthAction::Recursive
            | AuthAction::Pragma { .. }
            | AuthAction::Unknown { .. }
    )
}

impl Containment {
    /// Installed once on the writer connection: denies data changes while stopped.
    pub fn install_fence(
        self: &Arc<Self>,
        conn: &mut rusqlite::Connection,
    ) -> rusqlite::Result<()> {
        let fence = self.clone();
        conn.authorizer(Some(move |context: AuthContext<'_>| {
            if fence.fenced.load(Ordering::SeqCst) && changes_data(&context.action) {
                Authorization::Deny
            } else {
                Authorization::Allow
            }
        }))
    }
}

/// One admitted piece of work. Dropping it, even by a panic, releases the slot `quiesce` waits on.
pub struct Admission {
    owner: Arc<Containment>,
    registered: Option<u64>,
}

impl Admission {
    /// The last fence, checked once the work holds its connection and before it touches it.
    pub fn still_allowed(&self) -> Result<(), MemoryProtocolError> {
        if self.owner.is_stopped() {
            Err(stopped_error())
        } else {
            Ok(())
        }
    }

    /// Classifies a closure's result. The fence and the interrupt can only fire after the grace
    /// period, and SQLite reports them as opaque storage errors ("not authorized", "interrupted").
    /// Once the fence is armed such an error is a stop the caller may retry on the next start, not
    /// an internal fault, and nothing was committed.
    pub fn classify<T>(
        &self,
        result: Result<T, MemoryProtocolError>,
    ) -> Result<T, MemoryProtocolError> {
        match result {
            Err(MemoryProtocolError::Internal(_)) if self.owner.fenced.load(Ordering::SeqCst) => {
                Err(stopped_error())
            }
            other => other,
        }
    }

    /// Makes the connection interruptible for as long as this admission lives.
    pub fn register(&mut self, handle: InterruptHandle) {
        let mut ledger = self.owner.ledger();
        ledger.next_id += 1;
        let id = ledger.next_id;
        ledger.handles.push((id, handle));
        self.registered = Some(id);
    }
}

impl Drop for Admission {
    fn drop(&mut self) {
        let mut ledger = self.owner.ledger();
        if let Some(id) = self.registered.take() {
            ledger.handles.retain(|(held, _)| *held != id);
        }
        ledger.in_flight = ledger.in_flight.saturating_sub(1);
        if ledger.in_flight == 0 {
            self.owner.drained.notify_all();
        }
    }
}
