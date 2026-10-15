use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::fixture::{Fixture, ReadGate};
use crate::studio::{deadline::Deadline, file_operations::Kind};

#[tokio::test]
async fn a_timed_out_correlated_file_reader_retains_its_operation_capacity() {
    let fixture = Arc::new(Fixture::new().await);
    let mut read = ReadGate::hold(&fixture);
    let operation = fixture.operation();
    let owner = fixture.clone();
    let file = tokio::spawn(async move {
        owner
            .call(
                operation,
                "file",
                Deadline(Instant::now() + Duration::from_secs(2)),
            )
            .await
    });
    read.reached().await;
    let mut held = Vec::new();
    for _ in 0..15 {
        let operation = fixture.operation();
        let owner = fixture.clone();
        held.push(tokio::spawn(async move {
            owner
                .call(
                    operation,
                    "hold",
                    Deadline(Instant::now() + Duration::from_millis(500)),
                )
                .await
        }));
    }
    fixture.until(|| fixture.attempts() == 16).await;
    assert_eq!(file.await.unwrap().unwrap_err().code, "timeout");
    for caller in held {
        assert_eq!(caller.await.unwrap().unwrap_err().code, "timeout");
    }
    let admission = fixture.registry.start(
        fixture.project.id.clone(),
        Some("client-a".into()),
        &fixture.project.grant,
        Kind::Import,
        false,
    );
    let reader_still_counted = matches!(&admission,Err(error) if error.code=="busy");
    if let Ok(operation) = admission {
        operation.finish(Ok(serde_json::json!({})));
    }
    assert_eq!(fixture.io.available_permits(), 15);
    read.release();
    fixture.until(|| fixture.io.available_permits() == 16).await;
    let next = fixture.operation();
    let one_slot_only = fixture
        .registry
        .start(
            fixture.project.id.clone(),
            Some("client-a".into()),
            &fixture.project.grant,
            Kind::Import,
            false,
        )
        .is_err();
    next.finish(Ok(serde_json::json!({})));
    fixture.release().await;
    fixture
        .until(|| {
            fixture
                .registry
                .start(
                    fixture.project.id.clone(),
                    Some("client-a".into()),
                    &fixture.project.grant,
                    Kind::Import,
                    false,
                )
                .map(|op| op.finish(Ok(serde_json::json!({}))))
                .is_ok()
        })
        .await;
    fixture.close().await;
    // Physically finish the actual reader and accepted requests before raising RED.
    assert!(
        reader_still_counted,
        "a departed receive waiter must retain its actual reader's operation slot"
    );
    assert!(
        one_slot_only,
        "one actual reader finishing releases exactly one slot"
    );
}

#[tokio::test]
async fn accepted_requests_survive_waiter_timeout_until_their_exact_correlations() {
    let fixture = Arc::new(Fixture::new().await);
    let mut callers = Vec::new();
    for _ in 0..16 {
        let operation = fixture.operation();
        let owner = fixture.clone();
        callers.push(tokio::spawn(async move {
            owner
                .call(
                    operation,
                    "hold",
                    Deadline(Instant::now() + Duration::from_millis(500)),
                )
                .await
        }));
    }
    fixture.until(|| fixture.attempts() == 16).await;
    for caller in callers {
        assert_eq!(caller.await.unwrap().unwrap_err().code, "timeout");
    }
    let admission = fixture.registry.start(
        fixture.project.id.clone(),
        Some("client-a".into()),
        &fixture.project.grant,
        Kind::Import,
        false,
    );
    let retained = matches!(&admission,Err(error) if error.code=="busy");
    if let Ok(operation) = admission {
        operation.finish(Ok(serde_json::json!({})));
    }
    fixture.release().await;
    fixture
        .until(|| {
            fixture
                .registry
                .start(
                    fixture.project.id.clone(),
                    Some("client-a".into()),
                    &fixture.project.grant,
                    Kind::Import,
                    false,
                )
                .map(|op| op.finish(Ok(serde_json::json!({}))))
                .is_ok()
        })
        .await;
    fixture.close().await;
    assert!(
        retained,
        "accepted unsettled work cannot be released by elapsed waiter time"
    );
}

#[tokio::test]
async fn stale_authority_refuses_dispatch_and_fences_publication_after_physical_read() {
    let fixture = Arc::new(Fixture::new().await);
    fixture.epoch.store(2, Ordering::Release);
    assert!(fixture
        .call(fixture.operation(), "echo", Deadline::command())
        .await
        .is_err());
    assert_eq!(fixture.attempts(), 0);
    fixture.epoch.store(1, Ordering::Release);
    let mut read = ReadGate::hold(&fixture);
    let operation = fixture.operation();
    let owner = fixture.clone();
    let caller =
        tokio::spawn(async move { owner.call(operation, "file", Deadline::command()).await });
    read.reached().await;
    fixture.epoch.store(2, Ordering::Release);
    read.release();
    assert!(caller.await.unwrap().is_err());
    assert_eq!(fixture.attempts(), 1);
    fixture.until(|| fixture.io.available_permits() == 16).await;
    fixture.close().await;
}
