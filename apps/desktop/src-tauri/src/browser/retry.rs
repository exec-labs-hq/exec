//! Bounded native retry after a React-owned browser page fails to close.

use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

use super::closing::{close_page_from_retry, close_tab_from_retry};
use super::reload::close_page_for_reload;
use super::BrowserState;

/// Two retries cover transient WebKit close failures without retaining a page
/// or a worker indefinitely.
const RELEASE_CLOSE_RETRY_BACKOFF: [Duration; 2] =
    [Duration::from_millis(100), Duration::from_millis(500)];
/// Each retry has one bounded wait for main-thread WebKit work.
const RELEASE_CLOSE_MAIN_THREAD_WAIT: Duration = Duration::from_secs(5);
/// A stalled close cannot create an unbounded retry worker backlog.
const MAX_RELEASE_CLOSE_RETRIES: usize = 8;
const RELEASE_RETRY_EVENT: &str = "browser://close-retry";

/// The live owner that can recover a retained native label after the bounded
/// worker settles. A close wins over a less final request for the same label.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum CloseRetryOwner {
    TabClose,
    PageRelease,
    Reload,
    ConsoleReload,
}

impl CloseRetryOwner {
    fn event_name(self) -> &'static str {
        match self {
            Self::TabClose => "tab-close",
            Self::PageRelease => "page-release",
            Self::Reload => "reload",
            Self::ConsoleReload => "console-reload",
        }
    }

    fn supersedes(self, current: Self) -> bool {
        matches!(
            (self, current),
            (Self::TabClose | Self::ConsoleReload, _) | (Self::Reload, Self::PageRelease)
        )
    }

    fn restarts_console_after_exhaustion(self) -> bool {
        matches!(self, Self::ConsoleReload)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum ReleaseRetryOutcome {
    Released { attempt: u8 },
    Failed { attempt: u8, error: String },
    Retained { attempt: u8, error: String },
}

enum ReleaseRetryAttempt {
    Closed,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum ReleaseRetryResult {
    Closed,
    Cancelled,
    Retained { attempt: u8, error: String },
}

#[derive(Debug, PartialEq, Eq)]
enum ReleaseRetryAdmission {
    Scheduled,
    AlreadyScheduled,
    Full,
}

pub(super) fn schedule_release_retry(
    app: &AppHandle,
    state: &BrowserState,
    label: &str,
    owner: CloseRetryOwner,
) {
    match admit_release_retry(state, label, owner) {
        ReleaseRetryAdmission::AlreadyScheduled => return,
        ReleaseRetryAdmission::Full => {
            emit_release_retry(
                app,
                label,
                owner,
                ReleaseRetryOutcome::Retained {
                    attempt: 0,
                    error: "The browser has too many pending close retries.".to_owned(),
                },
            );
            if owner.restarts_console_after_exhaustion() {
                app.request_restart();
            }
            return;
        }
        ReleaseRetryAdmission::Scheduled => {}
    }

    let (retry_app, retry_label) = (app.clone(), label.to_owned());
    tauri::async_runtime::spawn_blocking(move || {
        let result = retry_release_close(
            &RELEASE_CLOSE_RETRY_BACKOFF,
            thread::sleep,
            || retry_close_on_main(&retry_app, &retry_label),
            |outcome| {
                if let Some(owner) = retry_owner(&retry_app.state::<BrowserState>(), &retry_label) {
                    emit_release_retry(&retry_app, &retry_label, owner, outcome);
                }
            },
        );
        if retry_owner(&retry_app.state::<BrowserState>(), &retry_label)
            .is_some_and(|owner| should_restart_after_retry(owner, &result))
        {
            retry_app.request_restart();
        }
        if let Some(state) = retry_app.try_state::<BrowserState>() {
            finish_release_retry(&state, &retry_label);
        }
    });
}

pub(super) fn clear_release_retry(state: &BrowserState, label: &str) {
    if let Ok(mut retries) = state.release_retries.lock() {
        retries.remove(label);
    }
}

fn finish_release_retry(state: &BrowserState, label: &str) {
    if let Ok(mut retries) = state.release_retries.lock() {
        retries.remove(label);
    }
}

/// Apply the fixed retry policy and report every real retry result. The close
/// executor controls whether a newer owner has already cancelled the retry.
fn retry_release_close(
    delays: &[Duration],
    mut wait: impl FnMut(Duration),
    mut close: impl FnMut() -> Result<ReleaseRetryAttempt, String>,
    mut observe: impl FnMut(ReleaseRetryOutcome),
) -> ReleaseRetryResult {
    let mut last_error = None;
    for (index, delay) in delays.iter().copied().enumerate() {
        wait(delay);
        let attempt = u8::try_from(index + 1).unwrap_or(u8::MAX);
        match close() {
            Ok(ReleaseRetryAttempt::Closed) => {
                observe(ReleaseRetryOutcome::Released { attempt });
                return ReleaseRetryResult::Closed;
            }
            Ok(ReleaseRetryAttempt::Cancelled) => return ReleaseRetryResult::Cancelled,
            Err(error) => {
                observe(ReleaseRetryOutcome::Failed {
                    attempt,
                    error: error.clone(),
                });
                last_error = Some((attempt, error));
            }
        }
    }
    let (attempt, error) =
        last_error.unwrap_or((0, "The browser close retry did not run.".to_owned()));
    observe(ReleaseRetryOutcome::Retained {
        attempt,
        error: error.clone(),
    });
    ReleaseRetryResult::Retained { attempt, error }
}

fn should_restart_after_retry(owner: CloseRetryOwner, result: &ReleaseRetryResult) -> bool {
    owner.restarts_console_after_exhaustion()
        && matches!(result, ReleaseRetryResult::Retained { .. })
}

fn admit_release_retry(
    state: &BrowserState,
    label: &str,
    owner: CloseRetryOwner,
) -> ReleaseRetryAdmission {
    let Ok(mut retries) = state.release_retries.lock() else {
        return ReleaseRetryAdmission::Full;
    };
    if let Some(current) = retries.get_mut(label) {
        if owner.supersedes(*current) {
            *current = owner;
        }
        return ReleaseRetryAdmission::AlreadyScheduled;
    }
    if retries.len() >= MAX_RELEASE_CLOSE_RETRIES {
        return ReleaseRetryAdmission::Full;
    }
    retries.insert(label.to_owned(), owner);
    ReleaseRetryAdmission::Scheduled
}

fn retry_owner(state: &BrowserState, label: &str) -> Option<CloseRetryOwner> {
    state
        .release_retries
        .lock()
        .ok()
        .and_then(|retries| retries.get(label).copied())
}

/// Retry from a native worker, never a WebKit or Tauri callback. Main-thread
/// work has one finite wait; a manually closed page cancels the pending retry.
fn retry_close_on_main(app: &AppHandle, label: &str) -> Result<ReleaseRetryAttempt, String> {
    let (work_app, work_label) = (app.clone(), label.to_owned());
    super::main_thread::on_main_and_wait(
        app,
        RELEASE_CLOSE_MAIN_THREAD_WAIT,
        "The built-in browser did not close the tab in time.",
        move |done| {
            let state = work_app.state::<BrowserState>();
            let Some(owner) = retry_owner(&state, &work_label) else {
                let _ = done.send(Ok(ReleaseRetryAttempt::Cancelled));
                return;
            };
            let result = match owner {
                CloseRetryOwner::TabClose | CloseRetryOwner::ConsoleReload => {
                    close_tab_from_retry(&work_app, &state, &work_label)
                }
                CloseRetryOwner::PageRelease => {
                    close_page_from_retry(&work_app, &state, &work_label)
                }
                CloseRetryOwner::Reload => close_page_for_reload(&work_app, &state, &work_label),
            }
            .map(|_| ReleaseRetryAttempt::Closed);
            let _ = done.send(result);
        },
    )?
}

fn emit_release_retry(
    app: &AppHandle,
    label: &str,
    owner: CloseRetryOwner,
    outcome: ReleaseRetryOutcome,
) {
    let payload = match outcome {
        ReleaseRetryOutcome::Released { attempt } => {
            serde_json::json!({ "label": label, "owner": owner.event_name(), "attempt": attempt, "state": "released" })
        }
        ReleaseRetryOutcome::Failed { attempt, error } => serde_json::json!({
            "label": label,
            "owner": owner.event_name(),
            "attempt": attempt,
            "state": "failed",
            "error": error,
        }),
        ReleaseRetryOutcome::Retained { attempt, error } => serde_json::json!({
            "label": label,
            "owner": owner.event_name(),
            "attempt": attempt,
            "state": "retained",
            "error": error,
        }),
    };
    let _ = app.emit(RELEASE_RETRY_EVENT, payload);
}

#[cfg(test)]
#[path = "retry_tests.rs"]
mod tests;
