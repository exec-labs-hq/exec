//! Conformance tests for per-canvas timeline write serialization, read-only fences, and activity labels.
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_daemon::wire::{WireToolAccount, WireToolContext, WireToolPrincipal};
use exec_mcp_protocol::tool::Effect;
use serde_json::Value;

use super::activity::{activity_label, descriptor_effect, publish_activity, ActivityState};
use super::host_timeline::{acquire_timeline_write_if_needed, require_writable_grant};
use crate::studio::{deadline::Deadline, test_project};

#[tokio::test]
async fn canvas_timeline_edit_serializes_1_per_canvas_while_allowing_other_canvases() {
    let dir_a = std::env::temp_dir().join(format!("exec-tl-a-{}", uuid::Uuid::new_v4()));
    let dir_b = std::env::temp_dir().join(format!("exec-tl-b-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir_a).unwrap();
    std::fs::create_dir_all(&dir_b).unwrap();
    let project_a = test_project::project(dir_a.clone(), 1);
    let project_b = test_project::project(dir_b.clone(), 1);

    let active_a = Arc::new(AtomicUsize::new(0));
    let max_active_a = Arc::new(AtomicUsize::new(0));
    let deadline = Deadline(Instant::now() + Duration::from_secs(5));

    let hold_first = acquire_timeline_write_if_needed("canvas_timeline_edit", &project_a, deadline)
        .await
        .expect("first write acquires")
        .expect("write tool returns permit");
    assert!(
        !project_a.idle(),
        "project is not idle while write slot is held"
    );
    active_a.fetch_add(1, Ordering::SeqCst);

    // Different canvas (`project_b`) must NOT block while `project_a` is held.
    let other_canvas =
        acquire_timeline_write_if_needed("canvas_timeline_edit", &project_b, deadline)
            .await
            .expect("other canvas acquires immediately");
    assert!(other_canvas.is_some());

    // Read tool (`canvas_timeline_read`) on `project_a` must NOT take the write slot.
    let read_slot = acquire_timeline_write_if_needed("canvas_timeline_read", &project_a, deadline)
        .await
        .expect("read succeeds");
    assert!(read_slot.is_none());

    // Short deadline times out cleanly while `hold_first` is held.
    let short_deadline = Deadline(Instant::now() + Duration::from_millis(35));
    let timed_out =
        acquire_timeline_write_if_needed("canvas_timeline_edit", &project_a, short_deadline).await;
    assert_eq!(timed_out.unwrap_err().code, "timeout");

    let p_a = project_a.clone();
    let active_clone = active_a.clone();
    let max_clone = max_active_a.clone();
    let waiter = tokio::spawn(async move {
        let _second = acquire_timeline_write_if_needed("canvas_timeline_edit", &p_a, deadline)
            .await
            .unwrap()
            .unwrap();
        let current = active_clone.fetch_add(1, Ordering::SeqCst) + 1;
        max_clone.fetch_max(current, Ordering::SeqCst);
        active_clone.fetch_sub(1, Ordering::SeqCst);
    });

    tokio::time::sleep(Duration::from_millis(25)).await;
    assert!(
        !waiter.is_finished(),
        "second write on same canvas must wait"
    );
    active_a.fetch_sub(1, Ordering::SeqCst);
    drop(hold_first);
    waiter.await.unwrap();
    assert_eq!(max_active_a.load(Ordering::SeqCst), 1);
    assert!(project_a.idle());

    let _ = std::fs::remove_dir_all(&dir_a);
    let _ = std::fs::remove_dir_all(&dir_b);
}

#[test]
fn read_only_grant_refuses_mutating_timeline_edit_and_allows_reads() {
    let dir = std::env::temp_dir().join(format!("exec-tl-ro-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let project = test_project::project(dir.clone(), 1);
    let mut ro_grant = project.grant.clone();
    ro_grant.read_only = true;

    assert!(require_writable_grant(false, &ro_grant, &project).is_ok());
    assert_eq!(
        require_writable_grant(true, &ro_grant, &project)
            .unwrap_err()
            .code,
        "not_allowed"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn activity_labels_and_events_cover_timeline_read_and_edit() {
    assert_eq!(
        activity_label("canvas_timeline_read"),
        Some("Reading timeline")
    );
    assert_eq!(
        activity_label("canvas_timeline_edit"),
        Some("Editing timeline")
    );
    assert_eq!(
        descriptor_effect("canvas_timeline_read"),
        Some(Effect::Read)
    );
    assert_eq!(
        descriptor_effect("canvas_timeline_edit"),
        Some(Effect::Write)
    );

    let seen: Mutex<Vec<Value>> = Mutex::new(Vec::new());
    let sink = |_: &str, value: Value| seen.lock().unwrap().push(value);
    let ctx = WireToolContext {
        external_owner: None,
        call_id: "call-tl".into(),
        principal: WireToolPrincipal::Canvas {
            user_id: "user-1".into(),
            account_epoch: 1,
            thread_id: "thread-1".into(),
            project_id: "cp_1".into(),
            run_id: "run-1".into(),
            harness_session_id: "hs-1".into(),
            capability_id: "cap-1".into(),
        },
        account: WireToolAccount {
            user_id: "user-1".into(),
            epoch: 1,
        },
        workspace_path: None,
    };
    assert!(publish_activity(
        &sink,
        &ctx,
        "canvas_timeline_edit",
        ActivityState::Started
    ));
    assert_eq!(seen.lock().unwrap()[0]["effect"], "write");
}
