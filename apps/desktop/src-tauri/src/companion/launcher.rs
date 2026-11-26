//! Idle launcher admission and bounded, debounced position persistence.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Manager};

use super::{CompanionState, CompanionStore};

#[derive(Default)]
pub(super) struct Launcher {
    saving: AtomicBool,
    moved: AtomicU64,
    user_moved: AtomicU64,
    settled_user_move: AtomicU64,
    drag: super::super::drag::DragProgress,
}

#[derive(Default)]
pub(super) struct Presentation {
    pub(super) state: Option<CompanionState>,
    launcher: bool,
}

impl CompanionStore {
    pub(in crate::companion) fn drag_feedback(&self) -> super::super::drag::DragFeedback {
        self.launcher.drag.snapshot()
    }

    pub(in crate::companion) fn begin_drag_feedback(&self) -> super::super::drag::DragFeedback {
        self.launcher.drag.begin()
    }

    pub(in crate::companion) fn finish_drag_feedback(
        &self,
        revision: u64,
    ) -> Option<super::super::drag::DragFeedback> {
        self.launcher.drag.finish(revision)
    }

    /// State and idle visibility are one presentation and must commit together.
    pub fn set_presentation(&self, state: Option<CompanionState>, launcher: bool) {
        if let Ok(mut guard) = self.state.lock() {
            *guard = Presentation { state, launcher };
        }
    }

    pub fn clear(&self) {
        self.set_presentation(None, false);
        self.next_shown();
    }

    pub fn presentation(&self) -> (Option<CompanionState>, bool) {
        self.state
            .lock()
            .map(|guard| (guard.state.clone(), guard.launcher))
            .unwrap_or_default()
    }

    #[cfg(test)]
    pub fn set_launcher(&self, enabled: bool) {
        if let Ok(mut guard) = self.state.lock() {
            guard.launcher = enabled;
        }
    }

    pub fn can_start_voice(&self) -> bool {
        let (state, launcher) = self.presentation();
        launcher && state.is_none()
    }

    /// One worker per drag burst. Native callbacks only update memory and wake this worker.
    pub(in crate::companion) fn user_moved(&self) -> bool {
        self.launcher.user_moved.load(Ordering::Acquire)
            != self.launcher.settled_user_move.load(Ordering::Acquire)
    }

    fn finish_move(&self, user_revision: u64, applied: bool) {
        if applied {
            self.launcher
                .settled_user_move
                .store(user_revision, Ordering::Release);
        }
    }

    pub fn persist_after_move(&self, app: AppHandle, by_user: bool) {
        if by_user {
            self.launcher.user_moved.fetch_add(1, Ordering::AcqRel);
        }
        self.launcher.moved.fetch_add(1, Ordering::AcqRel);
        if self.launcher.saving.swap(true, Ordering::AcqRel) {
            return;
        }
        let failed_app = app.clone();
        let failed_drag = self.drag_feedback().revision;
        let spawned = std::thread::Builder::new()
            .name("companion-position".into())
            .spawn(move || {
                let Some(store) = app.try_state::<CompanionStore>() else {
                    return;
                };
                loop {
                    let revision = store.launcher.moved.load(Ordering::Acquire);
                    std::thread::sleep(Duration::from_millis(80));
                    if store.launcher.moved.load(Ordering::Acquire) != revision
                        || super::super::dismiss::button_down()
                    {
                        continue;
                    }
                    let user_revision = store.launcher.user_moved.load(Ordering::Acquire);
                    let drag_revision = store.drag_feedback().revision;
                    match super::super::window::settle(&app, store.user_moved()) {
                        Ok(applied) => {
                            store.finish_move(user_revision, applied);
                            if applied {
                                store.save_position();
                            }
                        }
                        Err(_error) => {
                            tracing::warn!(target: "companion", "could not attach corner tab")
                        }
                    }
                    super::super::drag::finish(&app, &store, drag_revision);
                    store.launcher.saving.store(false, Ordering::Release);
                    if store.launcher.moved.load(Ordering::Acquire) == revision
                        || store.launcher.saving.swap(true, Ordering::AcqRel)
                    {
                        break;
                    }
                }
            });
        if spawned.is_err() {
            self.launcher.saving.store(false, Ordering::Release);
            super::super::drag::finish(&failed_app, self, failed_drag);
        }
    }
}

#[cfg(test)]
#[path = "launcher_tests.rs"]
mod tests;
