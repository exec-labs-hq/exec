//! Owning regression for the caller fence around discovery (`discovery::locate_fenced`). In `host_call::execute` and
//! `native::open`, `discovery::locate` runs BEFORE the precise recheck slot is set. `locate` first obtains daemon worktree
//! authority (`authorize_studio_worktrees`) and then scans manifests, so a not-found / filesystem failure after that
//! authorized work currently looks like pre-authority validation and is published as fixed copy with no recheck.
//!
//! Classification (supervisor executes against the BASELINE `locate_fenced`, which only awaits `locate`):
//!  - `discovery_failure_*`: the genuine caller-fence regressions. They FAIL by behavior on the baseline (slot still `None`;
//!    the retired listing authority is never consulted) and are expected GREEN only after the SEPARATE repair in
//!    drafts/discovery-fence-repair.md. A compile failure is not RED.
//!  - `successful_discovery_*` and `discovery_errors_*`: controls that must pass on both.
//!
//! No `StudioState`/`AppHandle` exists in any owner test (tauri has no `test` feature here), so the extracted seam is the
//! real caller path: both callers now call `locate_fenced` with these exact closure shapes.
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::ErrorCode;
use serde_json::json;

use super::{locate_fenced, Found};
use crate::studio::{
    deadline::Deadline,
    mcp::{
        authority_call::{boxed, Recheck},
        host_call::{finalize, Failure},
    },
};

fn recheck(result: Result<(), ServiceError>, calls: &Arc<AtomicUsize>) -> Recheck {
    let calls = calls.clone();
    Arc::new(move |_| {
        calls.fetch_add(1, Ordering::SeqCst);
        let result = result.clone();
        boxed(async move { result })
    })
}
fn retired() -> Result<(), ServiceError> {
    Err(ServiceError::new("not_allowed", "raw daemon text", false))
}
fn not_found() -> ServiceError {
    ServiceError::new("not_found", "That canvas was not found.", false)
}
fn found() -> Found {
    Found {
        thread_id: "thread-1".into(),
        worktree: "/tmp/wt".into(),
        root: crate::studio::files::Root::Saved,
        entry: json!({"projectId": "cp_1", "slug": "s"}),
    }
}

#[tokio::test]
async fn discovery_failure_installs_the_listing_recheck_before_locate_runs() {
    let calls = Arc::new(AtomicUsize::new(0));
    let order = Arc::new(Mutex::new(Vec::<&'static str>::new()));
    let mut slot: Option<Recheck> = None;
    let (listing_order, locate_order) = (order.clone(), order.clone());
    let result = locate_fenced(
        &mut slot,
        || {
            listing_order.lock().unwrap().push("listing");
            recheck(retired(), &calls)
        },
        || async move {
            locate_order.lock().unwrap().push("locate");
            Err(not_found())
        },
    )
    .await;
    assert_eq!(
        result.err().unwrap(),
        not_found(),
        "the discovery error itself passes through unchanged"
    );
    assert!(
        slot.is_some(),
        "a failure after the authorized listing must not look like pre-authority validation"
    );
    assert_eq!(
        *order.lock().unwrap(),
        vec!["listing", "locate"],
        "the fence is installed before locate begins"
    );
}

#[tokio::test]
async fn discovery_failure_is_refused_through_the_finalizer_when_listing_authority_has_retired() {
    let calls = Arc::new(AtomicUsize::new(0));
    let mut slot: Option<Recheck> = None;
    let result = locate_fenced(
        &mut slot,
        || recheck(retired(), &calls),
        || async { Err::<Found, _>(not_found()) },
    )
    .await;
    let error = result.err().unwrap();
    let published = finalize(Err(Failure::Early(error)), Deadline::command(), slot)
        .await
        .err()
        .unwrap();
    assert_eq!(
        calls.load(Ordering::SeqCst),
        1,
        "authority must be rechecked before the discovery error is exposed"
    );
    assert_eq!(published.code, ErrorCode::NotAllowed);
    assert!(published.details.is_none());
    let wire = serde_json::to_string(&published).unwrap();
    assert!(!wire.contains("not found"), "{wire}");
}

#[tokio::test]
async fn successful_discovery_returns_exactly_what_locate_found() {
    let calls = Arc::new(AtomicUsize::new(0));
    let mut slot: Option<Recheck> = None;
    let got = locate_fenced(
        &mut slot,
        || recheck(Ok(()), &calls),
        || async { Ok(found()) },
    )
    .await
    .unwrap();
    assert_eq!(
        (got.thread_id.as_str(), got.worktree.as_str()),
        ("thread-1", "/tmp/wt")
    );
    assert_eq!(got.entry["projectId"], "cp_1");
}

#[tokio::test]
async fn discovery_errors_keep_their_exact_canonical_value_and_live_authority_publishes_fixed_copy()
{
    for error in [
        not_found(),
        crate::studio::host::errors::too_large(),
        crate::studio::host::errors::unavailable(),
    ] {
        let calls = Arc::new(AtomicUsize::new(0));
        let mut slot: Option<Recheck> = None;
        let result = locate_fenced(
            &mut slot,
            || recheck(Ok(()), &calls),
            || {
                let error = error.clone();
                async move { Err::<Found, _>(error) }
            },
        )
        .await;
        assert_eq!(result.err().unwrap(), error);
        let published = finalize(
            Err(Failure::Early(error.clone())),
            Deadline::command(),
            slot,
        )
        .await
        .err()
        .unwrap();
        assert_eq!(
            published.code,
            super::super::errors::tool(&error).code,
            "{error:?}"
        );
    }
}
