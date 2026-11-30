//! Idle eviction of the `/companion/` WebView (`EXEC_OPT_COMPANION_EVICT`).
//!
//! The React launcher is never evicted: while `launcher` is true the window stays. Only a window that
//! has shown nothing for 90s (no call state, no launcher) is destroyed, and the next `sync` that
//! needs a pill builds a fresh one exactly as it does on first use.
//!
//! Serialization: `window::sync`, `window::hide` and this eviction all do their final decision and
//! their native work inside one closure on the main thread (`window::on_main`). The main thread is
//! the single actor, so `destroy()` and `build()` can never interleave, and no lock is held across
//! an AppKit callback. A background timer only proposes eviction; the main-thread recheck decides.
//! Every show and hide bumps `CompanionStore::latest_shown`, so any state, launcher, account or
//! quit change invalidates a pending proposal before it can destroy anything.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use super::state::CompanionStore;
use super::COMPANION_LABEL;
use crate::lifecycle_switch::{self, COMPANION_EVICT};

pub(super) const IDLE_EVICT: Duration = Duration::from_secs(90);

/// What the main-thread recheck observed. Pure, so every refusal is unit tested.
#[derive(Clone, Copy)]
pub(super) struct Observed {
    pub(super) armed_turn: u64,
    pub(super) latest_turn: u64,
    pub(super) has_state: bool,
    pub(super) launcher: bool,
    pub(super) dictation_corner: bool,
    pub(super) menu_open: bool,
    pub(super) visible: bool,
    pub(super) pointer_down: bool,
}

pub(super) fn may_evict(seen: Observed) -> bool {
    seen.armed_turn == seen.latest_turn
        && !seen.has_state
        && !seen.launcher
        && !seen.dictation_corner
        && !seen.menu_open
        && !seen.visible
        && !seen.pointer_down
}

/// Only an existing window with no call, no launcher, and no corner dictation is worth a timer.
pub(super) fn should_arm(
    enabled: bool,
    has_state: bool,
    launcher: bool,
    dictation_corner: bool,
    window_exists: bool,
) -> bool {
    enabled && !has_state && !launcher && !dictation_corner && window_exists
}

pub(super) struct Timer {
    running: bool,
    deadline: Option<Instant>,
    turn: u64,
}

impl Timer {
    pub(super) const fn new() -> Self {
        Self {
            running: false,
            deadline: None,
            turn: 0,
        }
    }

    pub(super) fn arm_at(&mut self, now: Instant, turn: u64) -> bool {
        self.deadline = Some(now + IDLE_EVICT);
        self.turn = turn;
        !std::mem::replace(&mut self.running, true)
    }

    pub(super) fn poll_at(&mut self, now: Instant) -> Result<u64, Duration> {
        let deadline = self.deadline.unwrap_or(now);
        if now < deadline {
            return Err(deadline.saturating_duration_since(now));
        }
        self.running = false;
        Ok(self.turn)
    }
}

/// One timer task at most, however often presentation changes: later arms move the deadline.
static TIMER: Mutex<Timer> = Mutex::new(Timer::new());

/// Propose eviction after the idle period. Called after every presentation change.
pub(super) fn arm(app: &AppHandle) {
    let Some(store) = app.try_state::<CompanionStore>() else {
        return;
    };
    let (state, launcher) = store.presentation();
    let dictation_corner = crate::voice_input::dictation::corner_active(app);
    let window_exists = app.get_webview_window(COMPANION_LABEL).is_some();
    let enabled = lifecycle_switch::enabled(COMPANION_EVICT);
    if !should_arm(
        enabled,
        state.is_some(),
        launcher,
        dictation_corner,
        window_exists,
    ) {
        return;
    }
    let spawn = TIMER
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .arm_at(Instant::now(), store.latest_shown());
    if spawn {
        let app = app.clone();
        tauri::async_runtime::spawn(wait_then_propose(app));
    }
}

async fn wait_then_propose(app: AppHandle) {
    let turn = loop {
        let wait = {
            let mut timer = TIMER
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            match timer.poll_at(Instant::now()) {
                Ok(turn) => break turn,
                Err(wait) => wait,
            }
        };
        tokio::time::sleep(wait).await;
    };
    let _ = tauri::async_runtime::spawn_blocking(move || evict(&app, turn)).await;
}

fn evict(app: &AppHandle, armed_turn: u64) {
    let target = app.clone();
    let _ = super::window::on_main(app, move || {
        let store = target.state::<CompanionStore>();
        let Some(window) = target.get_webview_window(COMPANION_LABEL) else {
            return Ok(());
        };
        let (state, launcher) = store.presentation();
        let dictation_corner = crate::voice_input::dictation::corner_active(&target);
        let seen = Observed {
            armed_turn,
            latest_turn: store.latest_shown(),
            has_state: state.is_some(),
            launcher,
            dictation_corner,
            menu_open: store.menu_open(),
            visible: window.is_visible().unwrap_or(true),
            pointer_down: super::dismiss::button_down(),
        };
        if may_evict(seen) {
            window.destroy().map_err(|error| error.to_string())?;
        }
        Ok(())
    });
}

#[cfg(test)]
#[path = "evict_tests.rs"]
mod tests;
