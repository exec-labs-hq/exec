//! The retained identity of one Canvas slot: its binding, cleanup ledger and the never-enqueued guard.

use std::sync::atomic::AtomicBool;

use super::super::bridge::{HarnessHostBridge, StopWitness};
use super::canvas_types::{CanvasPhase, CanvasStartControl};
use super::*;
use crate::SubscriberId;

/// At-most-once cleanup publication and single-flight close ownership for one slot.
#[derive(Debug, Default)]
pub struct CleanupLedger {
    pending_sent: AtomicBool,
    retired_sent: AtomicBool,
    close_in_flight: AtomicBool,
}

/// Releases `close_in_flight` on drop.
pub struct CloseClaim<'a> {
    ledger: &'a CleanupLedger,
}

impl Drop for CloseClaim<'_> {
    fn drop(&mut self) {
        self.ledger.close_in_flight.store(false, Ordering::SeqCst);
    }
}

impl CleanupLedger {
    pub fn new() -> Self {
        Self::default()
    }

    pub(crate) fn first_pending(&self) -> bool {
        !self.pending_sent.swap(true, Ordering::SeqCst)
    }

    pub(crate) fn first_retired(&self) -> bool {
        !self.retired_sent.swap(true, Ordering::SeqCst)
    }

    pub(crate) fn try_claim_close(&self) -> Option<CloseClaim<'_>> {
        (!self.close_in_flight.swap(true, Ordering::SeqCst)).then_some(CloseClaim { ledger: self })
    }
}

#[derive(Clone)]
pub struct CanvasBinding {
    pub account_epoch: u64,
    pub thread_id: String,
    pub project_id: String,
    pub run_id: String,
    pub subscriber: SubscriberId,
    pub phase: CanvasPhase,
    pub cleanup: Arc<CleanupLedger>,
    /// Set ONCE, under the slot lock, when `session.create` is enqueued on that exact bridge; kept
    /// through Ready and Closing so a later close targets the owning epoch after the grant is revoked.
    pub bridge: Option<Weak<HarnessHostBridge>>,
    /// Physical stop witness of that same epoch, written in the same slot-lock write. Independent of
    /// the bridge's `Shared`, so retaining it strongly cannot form a cycle. `pub(crate)` because
    /// `StopWitness` is `pub(crate)` (clippy `private_interfaces`).
    pub(crate) stop: Option<Arc<StopWitness>>,
    /// False until the first native send passed the exact binding. Monotonic.
    pub(crate) prompted: bool,
}

impl CanvasBinding {
    /// The only way code outside this crate obtains a binding.
    pub fn starting(
        account_epoch: u64,
        thread_id: String,
        project_id: String,
        run_id: String,
        subscriber: SubscriberId,
        control: CanvasStartControl,
    ) -> CanvasBinding {
        CanvasBinding {
            account_epoch,
            thread_id,
            project_id,
            run_id,
            subscriber,
            phase: CanvasPhase::Starting(control),
            cleanup: Arc::new(CleanupLedger::new()),
            bridge: None,
            stop: None,
            prompted: false,
        }
    }
}

impl std::fmt::Debug for CanvasBinding {
    /// Prints no control, weak pointer or subscriber secret, only the stop facts.
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("CanvasBinding")
            .field("account_epoch", &self.account_epoch)
            .field("thread_id", &self.thread_id)
            .field("project_id", &self.project_id)
            .field("run_id", &self.run_id)
            .field("phase", &self.phase)
            .field("enqueued", &self.bridge.is_some())
            .field("stop", &self.stop.as_ref().map(|stop| stop.proof()))
            .field("prompted", &self.prompted)
            .finish()
    }
}

impl PartialEq for CanvasBinding {
    fn eq(&self, other: &Self) -> bool {
        self.account_epoch == other.account_epoch
            && self.thread_id == other.thread_id
            && self.project_id == other.project_id
            && self.run_id == other.run_id
            && self.subscriber == other.subscriber
            && self.phase == other.phase
            && Arc::ptr_eq(&self.cleanup, &other.cleanup)
            && same_weak(&self.bridge, &other.bridge)
            && same_stop(&self.stop, &other.stop)
            && self.prompted == other.prompted
    }
}

impl Eq for CanvasBinding {}

fn same_weak(
    left: &Option<Weak<HarnessHostBridge>>,
    right: &Option<Weak<HarnessHostBridge>>,
) -> bool {
    match (left, right) {
        (None, None) => true,
        (Some(left), Some(right)) => Weak::ptr_eq(left, right),
        _ => false,
    }
}

fn same_stop(left: &Option<Arc<StopWitness>>, right: &Option<Arc<StopWitness>>) -> bool {
    match (left, right) {
        (None, None) => true,
        (Some(left), Some(right)) => Arc::ptr_eq(left, right),
        _ => false,
    }
}

/// True only when no Canvas session create can exist for this exact retained slot: same ledger,
/// `Closing`, and BOTH the bridge and the witness were never written (each is written only in the one
/// commit of the opening order). The Host process itself may well exist.
pub(crate) fn never_enqueued(binding: &CanvasBinding, claimed: &Arc<CleanupLedger>) -> bool {
    Arc::ptr_eq(&binding.cleanup, claimed)
        && matches!(binding.phase, CanvasPhase::Closing)
        && binding.bridge.is_none()
        && binding.stop.is_none()
}
