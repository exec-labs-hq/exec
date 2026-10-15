//! Owning regression on the ACTUAL failure-finalization path of native `canvas_list`/`canvas_open`
//! (`native::finalize`, the verbatim extraction of the former chain in `run`). Same classification as
//! finalize_tests.rs: `retired_authority_*` is the genuine existing-behavior regression (the baseline maps EVERY error
//! through `errors::tool` with no recheck, even after authorization/discovery/project effects) and FAILS by behavior
//! on the baseline extraction; the other tests are controls that pass on both baseline and repair.
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::ErrorCode;
use serde_json::json;

use super::finalize;
use crate::studio::{
    deadline::Deadline,
    host::errors,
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
fn failures() -> Vec<ServiceError> {
    vec![
        errors::busy(),
        errors::invalid(),
        errors::unavailable(),
        errors::too_large(),
        ServiceError::new("not_found", "x", false),
    ]
}

#[tokio::test]
async fn retired_authority_refuses_every_post_authorization_native_error_and_exposes_nothing() {
    for error in failures() {
        let calls = Arc::new(AtomicUsize::new(0));
        let published = finalize(
            Err(error.clone()),
            Deadline::command(),
            Some(recheck(retired(), &calls)),
        )
        .await
        .err()
        .unwrap();
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "{error:?}: authority must be rechecked before publication"
        );
        assert_eq!(published.code, ErrorCode::NotAllowed, "{error:?}");
        assert!(published.details.is_none(), "{error:?}");
        let wire = serde_json::to_string(&published).unwrap();
        assert!(
            !wire.contains("not found")
                && !wire.contains("too large")
                && !wire.contains("reconnecting"),
            "{wire}"
        );
    }
}

#[tokio::test]
async fn pre_authorization_native_validation_publishes_fixed_copy_with_no_recheck() {
    for error in [
        errors::invalid(),
        ServiceError::new("signed_out", "x", false),
    ] {
        let published = finalize(Err(error.clone()), Deadline::command(), None)
            .await
            .err()
            .unwrap();
        assert_eq!(published.code, super::errors::tool(&error).code);
    }
}

#[tokio::test]
async fn an_authorized_native_error_with_live_authority_publishes_its_fixed_copy() {
    for error in failures() {
        let calls = Arc::new(AtomicUsize::new(0));
        let published = finalize(
            Err(error.clone()),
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
async fn a_native_success_is_published_as_its_value_with_no_image() {
    let output = finalize(Ok(json!({"canvases": []})), Deadline::command(), None)
        .await
        .unwrap();
    assert_eq!(output.value, json!({"canvases": []}));
    assert!(output.image.is_none());
}
