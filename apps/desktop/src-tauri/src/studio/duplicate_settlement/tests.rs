//! These call the actual specialized settlement helper, never a test-owned cleanup policy.
use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::json;

use super::fixture::{denied_publish, Fixture};
use super::settle_duplicate_call;
use crate::studio::host::errors;

#[tokio::test]
async fn cancelled_acceptance_retains_its_stage_and_slot_until_exact_late_reply() {
    let fixture = Arc::new(Fixture::new().await);
    let (stage, operation, id, ticket) = fixture.duplicate();
    let owner = operation.retain_work().unwrap();
    let connection = fixture.connection.clone();
    let io = fixture.io.clone();
    let retained_stage = stage.clone();
    let retained_operation = operation.clone();
    let task = tokio::spawn(async move {
        settle_duplicate_call(
            retained_stage,
            ticket,
            connection,
            retained_operation,
            owner,
            io,
            denied_publish,
        )
        .await
    });
    fixture.accepted(id).await;
    let fillers = (0..15).map(|_| fixture.operation()).collect::<Vec<_>>();
    operation.cancel();
    // The primary caller is gone; only the helper's actual WorkOwner retains this slot.
    operation.finish(Err(errors::timeout()));
    fixture
        .until(|| !stage.directory().join(".studio-duplicate-lease").exists())
        .await;
    fixture.control("unmatched", id).await;
    let snapshot_survived = fs::read(stage.directory().join("canvas.json"))
        .is_ok_and(|bytes| bytes == b"accepted host snapshot");
    let remained_pending = !task.is_finished();
    let still_counted = fixture.capacity_full();
    fixture.control("release", id).await;
    let result = tokio::time::timeout(Duration::from_secs(4), task)
        .await
        .unwrap()
        .unwrap();
    let cleaned = !stage.directory().exists();
    let exactly_one_slot = fixture.operation();
    let remaining_capacity_full = fixture.capacity_full();
    exactly_one_slot.finish(Ok(json!({})));
    for filler in fillers {
        filler.finish(Ok(json!({})));
    }
    fixture.close().await;
    // Finish all actual accepted work before failing the broken baseline.
    assert!(
        snapshot_survived,
        "cancel may revoke the lease but must preserve accepted staging data"
    );
    assert!(
        remained_pending,
        "an unmatched response must not settle the original ticket"
    );
    assert!(
        still_counted,
        "canceled accepted work retains its operation slot"
    );
    assert!(result.is_err());
    assert!(cleaned);
    assert!(
        remaining_capacity_full,
        "one exact correlation frees only one operation slot"
    );
}

#[tokio::test]
async fn request_deadline_and_unrelated_reply_cannot_replace_exact_correlation() {
    let fixture = Arc::new(Fixture::new().await);
    let (stage, operation, id, ticket) = fixture.duplicate();
    let owner = operation.retain_work().unwrap();
    let published = Arc::new(AtomicBool::new(false));
    let observed = published.clone();
    let connection = fixture.connection.clone();
    let io = fixture.io.clone();
    let retained_stage = stage.clone();
    let retained_operation = operation.clone();
    let task = tokio::spawn(async move {
        settle_duplicate_call(
            retained_stage,
            ticket,
            connection,
            retained_operation,
            owner,
            io,
            move |_, value| async move {
                observed.store(true, Ordering::Release);
                Ok(value)
            },
        )
        .await
    });
    fixture.accepted(id).await;
    tokio::time::sleep(Duration::from_millis(40)).await;
    fixture.control("unmatched", id).await;
    let pending_before_original = !task.is_finished() && !published.load(Ordering::Acquire);
    operation.cancel();
    fixture
        .until(|| !stage.directory().join(".studio-duplicate-lease").exists())
        .await;
    fixture.control("release", id).await;
    let result = tokio::time::timeout(Duration::from_secs(4), task)
        .await
        .unwrap()
        .unwrap();
    operation.finish(Err(errors::unavailable()));
    let cleaned = !stage.directory().exists();
    fixture.close().await;
    assert!(
        pending_before_original,
        "elapsed wire deadline and unrelated id are not settlement"
    );
    assert!(
        !published.load(Ordering::Acquire),
        "cancellation prevents publication after the late reply"
    );
    assert!(result.is_err());
    assert!(cleaned);
}

#[cfg(unix)]
#[tokio::test]
async fn disconnected_ticket_keeps_the_stage_until_its_captured_group_is_physically_gone() {
    let fixture = Arc::new(Fixture::new().await);
    let mut member = fixture.member();
    let (stage, operation, id, ticket) = fixture.duplicate();
    let owner = operation.retain_work().unwrap();
    let connection = fixture.connection.clone();
    let io = fixture.io.clone();
    let retained_stage = stage.clone();
    let retained_operation = operation.clone();
    let task = tokio::spawn(async move {
        settle_duplicate_call(
            retained_stage,
            ticket,
            connection,
            retained_operation,
            owner,
            io,
            denied_publish,
        )
        .await
    });
    fixture.accepted(id).await;
    let fillers = (0..15).map(|_| fixture.operation()).collect::<Vec<_>>();
    let disconnected = fixture
        .connection
        .request(900000, "disconnect", json!({}), Duration::from_secs(1))
        .unwrap();
    fixture
        .until(|| !fixture.connection.alive.load(Ordering::Acquire))
        .await;
    operation.finish(Err(errors::unavailable()));
    let retained = stage.directory().exists() && !task.is_finished() && fixture.capacity_full();
    let physical_exit_unconfirmed = !fixture.connection.has_exited();
    // Reap the exact fixture group member before raising any behavioral RED assertion.
    member.reap();
    drop(disconnected);
    let result = tokio::time::timeout(Duration::from_secs(4), task)
        .await
        .unwrap()
        .unwrap();
    let cleaned = !stage.directory().exists();
    for filler in fillers {
        filler.finish(Ok(json!({})));
    }
    fixture.close().await;
    assert!(
        physical_exit_unconfirmed,
        "closed stdout is not captured process-group exit"
    );
    assert!(
        retained,
        "disconnection must retain the exact stage and operation slot"
    );
    assert!(result.is_err());
    assert!(cleaned);
}

#[tokio::test]
async fn sixteen_cancelled_accepted_duplicates_hold_all_slots_and_release_only_exact_stage() {
    let fixture = Arc::new(Fixture::new().await);
    let mut accepted = Vec::new();
    for _ in 0..16 {
        let (stage, operation, id, ticket) = fixture.duplicate();
        let owner = operation.retain_work().unwrap();
        let connection = fixture.connection.clone();
        let io = fixture.io.clone();
        let retained_stage = stage.clone();
        let retained_operation = operation.clone();
        let task = tokio::spawn(async move {
            settle_duplicate_call(
                retained_stage,
                ticket,
                connection,
                retained_operation,
                owner,
                io,
                denied_publish,
            )
            .await
        });
        fixture.accepted(id).await;
        accepted.push((stage, operation, id, task));
    }
    for (_, operation, _, _) in &accepted {
        operation.cancel();
        operation.finish(Err(errors::timeout()));
    }
    fixture
        .until(|| {
            accepted
                .iter()
                .all(|(stage, _, _, _)| !stage.directory().join(".studio-duplicate-lease").exists())
        })
        .await;
    let refused_seventeenth = fixture.capacity_full();
    let all_stages_retained = accepted
        .iter()
        .all(|(stage, _, _, task)| stage.directory().exists() && !task.is_finished());
    let (first_stage, _, first_id, first_task) = accepted.remove(0);
    fixture.control("release", first_id).await;
    let first_result = tokio::time::timeout(Duration::from_secs(4), first_task)
        .await
        .unwrap()
        .unwrap();
    let next = fixture.operation();
    let only_one_slot_freed = fixture.capacity_full();
    let siblings_retained = accepted
        .iter()
        .all(|(stage, _, _, task)| stage.directory().exists() && !task.is_finished());
    next.finish(Ok(json!({})));
    let mut all_failed = first_result.is_err();
    for (stage, _, id, task) in accepted {
        fixture.control("release", id).await;
        all_failed &= tokio::time::timeout(Duration::from_secs(4), task)
            .await
            .unwrap()
            .unwrap()
            .is_err();
        all_failed &= !stage.directory().exists();
    }
    fixture.close().await;
    assert!(
        refused_seventeenth,
        "all sixteen original accepted owners count after cancellation"
    );
    assert!(all_stages_retained);
    assert!(!first_stage.directory().exists());
    assert!(
        only_one_slot_freed,
        "one original correlation cannot free sibling owners"
    );
    assert!(siblings_retained);
    assert!(all_failed);
}
