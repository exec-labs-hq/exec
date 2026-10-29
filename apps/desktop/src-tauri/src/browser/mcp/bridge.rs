use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::{AppHandle, Manager};
use uuid::Uuid;

use super::script;
use crate::browser::{webview, BrowserState};

const BROWSER_CALL_TIMEOUT: Duration = Duration::from_secs(5);
/// How often a script is tried again while a new tab shows no page yet.
const FIRST_PAGE_POLL: Duration = Duration::from_millis(150);
/// Harmless to run any number of times.
const READY_PROBE: &str = "true";
const NOT_LOADED: &str = "The page has not loaded yet. Try again in a moment.";

/// Whether running a script more than once is harmless.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Read,
    Act,
}

/// Why one evaluation produced no result.
#[derive(Debug)]
enum Failure {
    /// A new tab holds scripts until its first page commits, then runs them
    /// without reporting back (wry's `pending_scripts`), so the result never comes.
    Held,
    TimedOut,
    Failed(String),
}

impl Failure {
    fn message(self) -> String {
        match self {
            Self::Held => NOT_LOADED.to_owned(),
            Self::TimedOut => "The page did not respond.".to_owned(),
            Self::Failed(message) => message,
        }
    }
}

/// Navigate one tab on Tauri's main thread and return after WebKit accepts it.
pub(super) fn navigate(app: &AppHandle, label: &str, url: &str) -> Result<(), String> {
    crate::mcp_effect::check().map_err(|error| error.message)?;
    let app_for_main = app.clone();
    let label = label.to_owned();
    let url = url.to_owned();
    let (sender, receiver) = mpsc::sync_channel(1);
    let permit = crate::mcp_effect::capture();
    app.run_on_main_thread(move || {
        if let Err(error) = crate::mcp_effect::queued_check(&permit) {
            let _ = sender.send(Err(error));
            return;
        }
        let state = app_for_main.state::<BrowserState>();
        let result = webview::navigate(&app_for_main, &state, &label, &url);
        let _ = sender.send(result);
    })
    .map_err(|_| "The browser could not be reached.".to_owned())?;
    receiver
        .recv_timeout(BROWSER_CALL_TIMEOUT)
        .map_err(|_| "The browser did not respond.".to_owned())?
}

/// Run a page script and return its result, within `BROWSER_CALL_TIMEOUT`.
///
/// A read held by a new tab is simply tried again until the page is ready. An
/// action first waits for the page with a harmless probe, so it is never held
/// and run later, unseen, on whatever page then loads. It then runs once.
fn eval_script(
    app: &AppHandle,
    label: &str,
    id: &str,
    script: String,
    kind: Kind,
) -> Result<Value, String> {
    let script = super::bounded::expression(&script, id, super::bounded::MAX_PAGE_RESULT_BYTES);
    let deadline = Instant::now() + BROWSER_CALL_TIMEOUT;
    let serialized = match kind {
        Kind::Read => until_ready(deadline, || eval_once(app, label, &script, deadline))?,
        Kind::Act => {
            until_ready(deadline, || eval_once(app, label, READY_PROBE, deadline))?;
            eval_once(app, label, &script, deadline).map_err(Failure::message)?
        }
    };
    super::bounded::parse_result(&serialized, id)
}

/// Repeat `attempt` while a new tab holds it, until it answers or `deadline`.
fn until_ready(
    deadline: Instant,
    mut attempt: impl FnMut() -> Result<String, Failure>,
) -> Result<String, String> {
    loop {
        match attempt() {
            Err(Failure::Held) if Instant::now() + FIRST_PAGE_POLL < deadline => {
                thread::sleep(FIRST_PAGE_POLL);
            }
            outcome => return outcome.map_err(Failure::message),
        }
    }
}

/// A queued main-thread callback must not start an action after its caller timed out.
fn before_deadline(
    deadline: Instant,
    action: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    if Instant::now() >= deadline {
        Err("The page did not respond.".to_owned())
    } else {
        action()
    }
}

/// Evaluate `script` once on the main thread and wait for its callback.
fn eval_once(
    app: &AppHandle,
    label: &str,
    script: &str,
    deadline: Instant,
) -> Result<String, Failure> {
    crate::mcp_effect::check().map_err(|error| Failure::Failed(error.message))?;
    let label = label.to_owned();
    let script = script.to_owned();
    let app_for_main = app.clone();
    let (sender, receiver) = mpsc::sync_channel(1);

    let permit = crate::mcp_effect::capture();
    app.run_on_main_thread(move || {
        if let Err(error) = crate::mcp_effect::queued_check(&permit) {
            let _ = sender.send(Err(error));
            return;
        }
        let callback_sender = sender.clone();
        let result = before_deadline(deadline, || {
            app_for_main
                .get_webview(&label)
                .ok_or_else(|| "That browser tab is no longer open.".to_owned())?
                .eval_with_callback(script, move |serialized| {
                    let _ = callback_sender.send(Ok(serialized));
                })
                .map_err(|_| "The browser could not execute this action.".to_owned())
        });
        if let Err(error) = result {
            let _ = sender.send(Err(error));
        }
    })
    .map_err(|_| Failure::Failed("The browser could not be reached.".to_owned()))?;

    match receiver.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        Ok(result) => result.map_err(Failure::Failed),
        Err(RecvTimeoutError::Timeout) => Err(Failure::TimedOut),
        Err(RecvTimeoutError::Disconnected) => Err(Failure::Held),
    }
}

/// Run a caller-built script once and return its `{ id, ... }` answer. The script may change
/// the page, so it is run like an action: only after the page answers a harmless probe.
pub(crate) fn evaluate(
    app: &AppHandle,
    label: &str,
    id: &str,
    script: String,
) -> Result<Value, String> {
    eval_script(app, label, id, script, Kind::Act)
}

/// Read the active page title, address, and visible text.
pub(super) fn read(app: &AppHandle, label: &str) -> Result<Value, String> {
    let id = Uuid::new_v4().simple().to_string();
    let script = script::read_expression(&id);
    eval_script(app, label, &id, script, Kind::Read)
}

/// Take an interactive snapshot of visible elements with numbered references.
pub(super) fn snapshot(app: &AppHandle, label: &str) -> Result<Value, String> {
    let id = Uuid::new_v4().simple().to_string();
    let script = script::snapshot_expression(&id);
    eval_script(app, label, &id, script, Kind::Read)
}

/// Click an element in the active tab by ref number, text, or selector.
pub(super) fn click(
    app: &AppHandle,
    label: &str,
    ref_id: Option<i64>,
    text: Option<&str>,
    selector: Option<&str>,
) -> Result<Value, String> {
    let id = Uuid::new_v4().simple().to_string();
    let script = script::click_expression(&id, ref_id, text, selector);
    eval_script(app, label, &id, script, Kind::Act)
}

/// Type text into an input or textarea in the active tab.
pub(super) fn type_text(
    app: &AppHandle,
    label: &str,
    ref_id: Option<i64>,
    selector: Option<&str>,
    text: &str,
    clear: bool,
    submit: bool,
) -> Result<Value, String> {
    let id = Uuid::new_v4().simple().to_string();
    let script = script::type_expression(&id, ref_id, selector, text, clear, submit);
    eval_script(app, label, &id, script, Kind::Act)
}

/// Scroll the active tab in the specified direction.
pub(super) fn scroll(
    app: &AppHandle,
    label: &str,
    direction: &str,
    amount: i64,
) -> Result<Value, String> {
    let id = Uuid::new_v4().simple().to_string();
    let script = script::scroll_expression(&id, direction, amount);
    eval_script(app, label, &id, script, Kind::Act)
}

/// Press a keyboard key in the active tab.
pub(super) fn press_key(app: &AppHandle, label: &str, key: &str) -> Result<Value, String> {
    let id = Uuid::new_v4().simple().to_string();
    let script = script::press_key_expression(&id, key);
    eval_script(app, label, &id, script, Kind::Act)
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::time::{Duration, Instant};

    use super::{before_deadline, until_ready, Failure, NOT_LOADED};

    #[test]
    fn a_queued_action_does_not_start_after_its_deadline() {
        let calls = Cell::new(0);
        let result = before_deadline(Instant::now() - Duration::from_secs(1), || {
            calls.set(calls.get() + 1);
            Ok(())
        });
        assert_eq!(calls.get(), 0);
        assert!(result.is_err());
    }

    #[test]
    fn a_held_script_is_tried_again_until_the_page_answers() {
        let attempts = Cell::new(0);
        let result = until_ready(Instant::now() + Duration::from_secs(2), || {
            attempts.set(attempts.get() + 1);
            if attempts.get() < 3 {
                Err(Failure::Held)
            } else {
                Ok("{}".to_owned())
            }
        });
        assert_eq!(result.as_deref(), Ok("{}"));
        assert_eq!(attempts.get(), 3);
    }

    #[test]
    fn a_page_that_never_loads_is_reported_within_the_deadline() {
        let started = Instant::now();
        let result = until_ready(started + Duration::from_millis(400), || Err(Failure::Held));
        assert_eq!(result, Err(NOT_LOADED.to_owned()));
        assert!(started.elapsed() < Duration::from_millis(700));
    }

    #[test]
    fn other_failures_are_not_retried() {
        let attempts = Cell::new(0);
        let result = until_ready(Instant::now() + Duration::from_secs(2), || {
            attempts.set(attempts.get() + 1);
            Err(Failure::TimedOut)
        });
        assert_eq!(result, Err("The page did not respond.".to_owned()));
        assert_eq!(attempts.get(), 1);
    }
}
