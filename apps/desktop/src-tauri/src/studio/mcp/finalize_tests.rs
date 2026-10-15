//! Owning regression on the ACTUAL failure-finalization path of host-routed Canvas calls (`host_call::finalize`,
//! the verbatim extraction of the former inline `match` in `run`). A test of `errors::publish` alone cannot show
//! whether callers bypass it; these drive the path callers use, with a controlled `recheck` slot.
//!
//! Classification (supervisor executes against the BASELINE extraction first):
//! STATUS: baseline executed by the supervisor (1 RED by assertion + 4 controls PASS: recheck count 0 vs 1); the repair
//! is now applied in finalize and these same cases are expected GREEN.
//!  - `retired_authority_*`: the genuine existing-behavior regression. In the baseline an `Early` ServiceError that
//!    occurs AFTER authority was obtained (slot = Some) is published through `errors::tool` WITHOUT any recheck, so
//!    these assertions FAIL by behavior (old error published, recheck never called). They PASS only after the
//!    separate proposed repair (drafts/error-classification-repair.md). A compile failure is not RED.
//!  - every other test is a CONTROL that must pass on both baseline and repair: success passthrough, truly
//!    pre-authorization validation (slot None), authorized+live publication, and the already-recorded `Late` path.
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::{ErrorCode, ToolOutput};
use serde_json::json;

use super::{finalize, Failure};
use crate::studio::{
    deadline::Deadline,
    host::{errors, CallFailure, LeaseConflict, LeaseScope},
    mcp::authority_call::{boxed, Recheck},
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
fn conflict() -> LeaseConflict {
    LeaseConflict {
        holder: "agent:run-1".into(),
        scope: LeaseScope::Page("0:1".into()),
    }
}

/// Errors that can occur after authority was obtained and before/around the host call.
fn post_authorization_errors() -> Vec<ServiceError> {
    vec![
        errors::busy(),
        errors::invalid(),
        errors::unavailable(),
        errors::too_large(),
        ServiceError::new("not_found", "x", false),
        ServiceError::new("conflict", "x", false),
    ]
}

#[tokio::test]
async fn retired_authority_refuses_every_post_authorization_early_error_and_exposes_nothing() {
    for error in post_authorization_errors() {
        let calls = Arc::new(AtomicUsize::new(0));
        let outcome = finalize(
            Err(Failure::Early(error.clone())),
            Deadline::command(),
            Some(recheck(retired(), &calls)),
        )
        .await;
        let published = outcome.expect_err("an error is published");
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "{error:?}: authority must be rechecked before publication"
        );
        assert_eq!(
            published.code,
            ErrorCode::NotAllowed,
            "{error:?}: the stale call learns only that access ended"
        );
        assert!(published.details.is_none(), "{error:?}");
        let wire = serde_json::to_string(&published).unwrap();
        assert!(
            !wire.contains("not found")
                && !wire.contains("too large")
                && !wire.contains("reconnecting")
                && !wire.contains("busy"),
            "{wire}"
        );
    }
}

#[tokio::test]
async fn pre_authorization_validation_publishes_fixed_copy_with_no_recheck() {
    let calls = Arc::new(AtomicUsize::new(0));
    for error in [
        errors::invalid(),
        ServiceError::new("signed_out", "x", false),
    ] {
        // Slot None: authority was never obtained, so there is nothing to recheck and nothing private to hide.
        let published = finalize(
            Err(Failure::Early(error.clone())),
            Deadline::command(),
            None,
        )
        .await
        .err()
        .unwrap();
        assert_eq!(published.code, super::errors::tool(&error).code);
    }
    assert_eq!(calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn an_authorized_early_error_with_live_authority_publishes_its_fixed_copy_without_details() {
    for error in post_authorization_errors() {
        let calls = Arc::new(AtomicUsize::new(0));
        let published = finalize(
            Err(Failure::Early(error.clone())),
            Deadline::command(),
            Some(recheck(Ok(()), &calls)),
        )
        .await
        .err()
        .unwrap();
        assert_eq!(
            published.code,
            super::errors::tool(&error).code,
            "{error:?}"
        );
        let expected = if error.code == "too_large" {
            Some(json!({"reason": "too_large"}))
        } else {
            None
        };
        assert_eq!(published.details, expected, "{error:?}");
    }
}

#[tokio::test]
async fn success_passes_through_untouched() {
    let calls = Arc::new(AtomicUsize::new(0));
    let output = finalize(
        Ok(ToolOutput::from(json!({"ok": true}))),
        Deadline::command(),
        Some(recheck(retired(), &calls)),
    )
    .await
    .unwrap();
    assert_eq!(output.value, json!({"ok": true}));
    assert_eq!(
        calls.load(Ordering::SeqCst),
        0,
        "success authority points live inside call_checked, not here"
    );
}

#[tokio::test]
async fn the_recorded_late_path_already_rechecks_and_hides_conflicts_when_retired() {
    let failure = CallFailure {
        error: errors::busy(),
        conflict: Some(Box::new(conflict())),
    };
    let calls = Arc::new(AtomicUsize::new(0));
    let stale = finalize(
        Err(Failure::Late(failure.clone())),
        Deadline::command(),
        Some(recheck(retired(), &calls)),
    )
    .await
    .err()
    .unwrap();
    assert_eq!((stale.code, stale.details), (ErrorCode::NotAllowed, None));
    let live = finalize(
        Err(Failure::Late(failure)),
        Deadline::command(),
        Some(recheck(Ok(()), &calls)),
    )
    .await
    .err()
    .unwrap();
    assert_eq!(live.code, ErrorCode::Busy);
    assert_eq!(
        live.details,
        Some(json!({"holder": "agent:run-1", "scope": {"page": "0:1"}}))
    );
}
