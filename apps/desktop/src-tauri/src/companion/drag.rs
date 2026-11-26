//! Drag feedback follows native tracking, which can consume the page's pointer-up event.

use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Emitter};

/// The revision orders a delayed end or initial read against a newer drag.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct DragFeedback {
    pub revision: u64,
    pub dragging: bool,
}

#[derive(Default)]
pub(super) struct DragProgress(AtomicU64);

impl DragProgress {
    pub(super) fn snapshot(&self) -> DragFeedback {
        feedback(self.0.load(Ordering::Acquire))
    }

    pub(super) fn begin(&self) -> DragFeedback {
        // Odd revisions are active; the following even revision ends exactly that drag.
        let before = self
            .0
            .try_update(Ordering::AcqRel, Ordering::Acquire, |before| {
                Some(before.wrapping_add(1) | 1)
            })
            .unwrap_or_else(|before| before);
        feedback(before.wrapping_add(1) | 1)
    }

    pub(super) fn finish(&self, revision: u64) -> Option<DragFeedback> {
        if revision & 1 == 0 {
            return None;
        }
        self.0
            .compare_exchange(revision, revision + 1, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| feedback(revision + 1))
    }
}

fn feedback(revision: u64) -> DragFeedback {
    DragFeedback {
        revision,
        dragging: revision & 1 == 1,
    }
}

pub(super) fn emit(app: &AppHandle, state: DragFeedback) -> Result<(), String> {
    app.emit_to(super::COMPANION_LABEL, super::DRAG_EVENT, state)
        .map_err(|error| error.to_string())
}

/// Every completion path clears native hints, guarded against a newer drag starting first.
pub(super) fn finish(app: &AppHandle, store: &super::CompanionStore, revision: u64) {
    if let Some(feedback) = store.finish_drag_feedback(revision) {
        let _ = emit(app, feedback);
        if super::drop_targets::hide(app, feedback.revision).is_err() {
            tracing::warn!(target: "companion", "could not hide companion drop targets");
        }
    }
}

#[cfg(test)]
#[path = "drag_tests.rs"]
mod tests;
