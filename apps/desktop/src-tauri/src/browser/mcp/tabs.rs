//! Opening, listing, and closing one agent chat's browser tabs.
//!
//! ```text
//!   browser_open ─▶ reserve number ─▶ main thread: hidden page ─▶ Console adds the tab
//!   browser_close ─▶ main thread: close page ─▶ Console removes the tab
//! ```
//!
//! The Console shows an agent's tab only when the person picks it (or when no
//! browser is showing yet), so agents never take over the page in front of them.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

use super::capacity::CapacityExceeded;
use super::sessions::{AgentTab, AgentTabs};
use crate::browser::closing::close_tab;
use crate::browser::main_thread::on_main_and_wait;
use crate::browser::webview::open_agent_tab;
use crate::browser::{BrowserPageOwner, BrowserState};

/// Creating or closing a page waits at most this long for the main thread.
const MAIN_THREAD_WAIT: Duration = Duration::from_secs(5);
const OPENED_EVENT: &str = "browser://agent-tab-opened";
const CLOSED_EVENT: &str = "browser://agent-tab-closed";
pub(super) const RELEASED_EVENT: &str = "browser://agent-tab-released";

/// A browser-open failure that preserves quota exhaustion for MCP error mapping.
pub(super) enum OpenError {
    Capacity(CapacityExceeded),
    Failed(String),
}

impl From<String> for OpenError {
    fn from(message: String) -> Self {
        Self::Failed(message)
    }
}

fn send_open_result(
    done: SyncSender<Result<(), String>>,
    result: Result<(), String>,
    close_late_page: impl FnOnce(),
) {
    // `open_agent_tab` can fail after `add_child` succeeded (for example,
    // while hiding its first frame), so either failure or a dropped waiter
    // reclaims this label. `close_tab` is a no-op when no page was created.
    let failed = result.is_err();
    let waiter_dropped = done.send(result).is_err();
    if failed || waiter_dropped {
        close_late_page();
    }
}

fn close_on_main(
    app: &AppHandle,
    label: &str,
    permit: Option<crate::mcp_effect::Permit>,
) -> Result<(), String> {
    let (work_app, work_label) = (app.clone(), label.to_owned());
    on_main_and_wait(
        app,
        MAIN_THREAD_WAIT,
        "The built-in browser did not close the tab in time.",
        move |done| {
            if let Err(error) = crate::mcp_effect::queued_check(&permit) {
                let _ = done.send(Err(error));
                return;
            }
            let state = work_app.state::<BrowserState>();
            let _ = done.send(close_tab(&work_app, &state, &work_label));
        },
    )?
}

/// Whether tab `label`'s page still exists (the person may have closed it).
pub(super) fn is_open(app: &AppHandle, label: &str) -> bool {
    app.state::<BrowserState>()
        .tabs
        .lock()
        .is_ok_and(|tabs| tabs.contains_key(label))
}

/// Open `url` in a new tab owned by `session`, and return its number.
pub(super) fn open(
    app: &AppHandle,
    tabs: &AgentTabs,
    session: &str,
    url: &str,
) -> Result<Value, OpenError> {
    let id = Uuid::new_v4();
    // The Console's own ids: tab `browser:<uuid>`, its webview `browser-<uuid>`.
    let tab_id = format!("browser:{id}");
    let label = format!("browser-{id}");
    let number = tabs
        .reserve(session, &label, |label| is_open(app, label))
        .map_err(OpenError::Capacity)?;

    // If the wait gives up first, the page must not outlive it unowned.
    let abandoned = Arc::new(AtomicBool::new(false));
    let (work_app, work_label, work_url) = (app.clone(), label.clone(), url.to_owned());
    let work_abandoned = abandoned.clone();
    let permit = crate::mcp_effect::capture();
    // Read before authorizing, so a transition in between leaves the fence already closed.
    let fence = crate::browser::AccountFence::capture(app);
    // Verified on this worker thread, never on the main thread, and never inferred from the visible chat.
    let owner = crate::mcp_effect::authorize()
        .map_err(|error| OpenError::Failed(error.message))
        .inspect_err(|_| tabs.forget(session, number))?;
    let public_owner = owner.as_ref().map(BrowserPageOwner::from);
    let created = on_main_and_wait(
        app,
        MAIN_THREAD_WAIT,
        "The built-in browser did not open a tab in time.",
        move |done| {
            if work_abandoned.load(Ordering::Acquire) {
                return;
            }
            if let Err(error) = crate::mcp_effect::queued_check(&permit) {
                let _ = done.send(Err(error));
                return;
            }
            let result = open_agent_tab(&work_app, &work_label, &work_url, owner, fence);
            if work_abandoned.load(Ordering::Acquire)
                || crate::mcp_effect::queued_check(&permit).is_err()
            {
                let _ = close_tab(&work_app, &work_app.state::<BrowserState>(), &work_label);
                return;
            }
            send_open_result(done, result, || {
                let _ = close_tab(&work_app, &work_app.state::<BrowserState>(), &work_label);
            });
        },
    )
    .and_then(|result| result);
    if let Err(error) = created {
        abandoned.store(true, Ordering::Release);
        tabs.forget(session, number);
        return Err(error.into());
    }
    if !tabs.opened(session, number) {
        close_on_main(app, &label, None)?;
        return Err("The browser session ended before the tab was ready."
            .to_owned()
            .into());
    }
    let _ = app.emit(
        OPENED_EVENT,
        json!({ "tabId": tab_id, "label": label, "url": url, "owner": public_owner }),
    );
    Ok(open_receipt(number, url, &tab_id, public_owner.as_ref()))
}

/// The tool receipt the agent (and its ledger) keeps. `tab` and `url` are unchanged. `resourceId`
/// is the stable logical `browser:<uuid>` and `owner` the verified Task owner, both safe ids only.
/// A later restart reads them back from the owning chat's ledger to offer an explicit reopen.
fn open_receipt(
    number: u32,
    url: &str,
    resource_id: &str,
    owner: Option<&BrowserPageOwner>,
) -> Value {
    let mut receipt = json!({ "tab": number, "url": url, "resourceId": resource_id });
    if let Some(owner) = owner {
        receipt["owner"] = json!(owner);
    }
    receipt
}

/// `session`'s open tabs, with their address and title.
pub(super) fn list(app: &AppHandle, tabs: &AgentTabs, session: &str) -> Value {
    let inventory = tabs.inventory(session, |label| is_open(app, label));
    let browser = app.state::<BrowserState>();
    let pages = browser.tabs.lock().ok();
    let listed: Vec<Value> = inventory
        .tabs
        .into_iter()
        .map(|(number, label)| {
            let page = pages.as_ref().and_then(|pages| pages.get(&label));
            json!({
                "tab": number,
                "url": page.and_then(|page| page.current()).unwrap_or("about:blank"),
                "title": page.map(|page| page.title()).unwrap_or_default(),
            })
        })
        .collect();
    json!({ "tabs": listed, "capacity": inventory.capacity.as_json() })
}

/// Close `session`'s tab `tab` once its running calls finish.
pub(super) fn close(
    app: &AppHandle,
    tabs: &AgentTabs,
    session: &str,
    tab: u32,
    found: &AgentTab,
) -> Result<Value, String> {
    let _turn = found.take_turn();
    crate::mcp_effect::check().map_err(|error| error.message)?;
    close_on_main(app, &found.label, crate::mcp_effect::capture())?;
    tabs.forget(session, tab);
    let _ = app.emit(CLOSED_EVENT, json!({ "label": found.label }));
    Ok(json!({ "closed": tab }))
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::sync_channel;
    use std::sync::Arc;

    use super::{open_receipt, send_open_result};
    use crate::browser::BrowserPageOwner;
    use serde_json::json;

    #[test]
    fn the_open_receipt_keeps_tab_and_url_and_adds_the_resource_and_verified_owner() {
        let plain = open_receipt(2, "https://example.test/", "browser:u", None);
        assert_eq!(
            plain,
            json!({"tab": 2, "url": "https://example.test/", "resourceId": "browser:u"})
        );

        let owner = BrowserPageOwner {
            thread_id: "t".into(),
            task_id: "c".into(),
            source_conversation_id: "w".into(),
            run_id: Some("r".into()),
            worker_id: Some("k".into()),
            generation: Some(1),
        };
        let owned = open_receipt(2, "https://example.test/", "browser:u", Some(&owner));
        assert_eq!(owned["owner"]["sourceConversationId"], "w");
        assert_eq!(owned["owner"]["generation"], 1);
        assert!(
            owned["owner"].get("userId").is_none() && owned["owner"].get("capabilityId").is_none()
        );
    }

    #[test]
    fn a_late_successful_open_is_closed_when_its_waiter_has_gone() {
        let (sender, receiver) = sync_channel(1);
        drop(receiver);
        let closed = Arc::new(AtomicBool::new(false));
        let close_late_page = closed.clone();

        send_open_result(sender, Ok(()), move || {
            close_late_page.store(true, Ordering::Release);
        });

        assert!(closed.load(Ordering::Acquire));
    }

    #[test]
    fn a_late_open_error_also_reclaims_its_label() {
        let (sender, receiver) = sync_channel(1);
        drop(receiver);
        let closed = Arc::new(AtomicBool::new(false));
        let close_late_page = closed.clone();

        send_open_result(sender, Err("hide failed".to_owned()), move || {
            close_late_page.store(true, Ordering::Release);
        });

        assert!(closed.load(Ordering::Acquire));
    }

    #[test]
    fn a_failed_open_reclaims_a_page_created_before_hiding_failed() {
        let (sender, receiver) = sync_channel(1);
        let closed = Arc::new(AtomicBool::new(false));
        let close_page = closed.clone();

        send_open_result(sender, Err("hide failed".to_owned()), move || {
            close_page.store(true, Ordering::Release);
        });

        assert_eq!(receiver.recv().unwrap(), Err("hide failed".to_owned()));
        assert!(closed.load(Ordering::Acquire));
    }
}
