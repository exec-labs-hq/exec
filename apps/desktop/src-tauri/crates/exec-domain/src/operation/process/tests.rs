use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use super::*;
use crate::operation::policy::OperationPolicy;
use crate::operation::{OperationKind, OperationManager};
use tokio::time;
use uuid::Uuid;

fn test_policy(inactivity: Duration, hard: Duration) -> OperationPolicy {
    OperationPolicy {
        inactivity_timeout: inactivity,
        hard_timeout: hard,
        cancel_grace: Duration::from_millis(50),
        cleanup_timeout: Duration::from_millis(100),
    }
}

fn shell(script: &str, policy: OperationPolicy) -> ProcessSpec {
    ProcessSpec::new("/bin/sh", policy).args(["-c", script])
}

#[tokio::test]
async fn captures_success_and_nonzero_exit() {
    let output = run(
        shell(
            "printf 'hello'; printf 'warn' >&2",
            test_policy(Duration::from_secs(1), Duration::from_secs(2)),
        ),
        None,
    )
    .await
    .unwrap();
    assert_eq!(output.stdout, "hello");
    assert_eq!(output.stderr, "warn");

    let failure = run(
        shell(
            "printf 'bounded detail' >&2; exit 7",
            test_policy(Duration::from_secs(1), Duration::from_secs(2)),
        ),
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(failure.kind, ProcessFailureKind::Exit);
    assert_eq!(failure.output.unwrap().exit_code, Some(7));
}

#[tokio::test]
async fn output_is_bounded_without_blocking_pipe_drain() {
    let output = run(
        shell(
            "yes 1234567890 | head -c 200000",
            test_policy(Duration::from_secs(1), Duration::from_secs(3)),
        )
        .output_limit_bytes(1024),
        None,
    )
    .await
    .unwrap();
    assert!(output.stdout.len() <= 1024);
    assert!(output.stdout_truncated);
}

#[tokio::test]
async fn meaningful_output_refreshes_inactivity_deadline() {
    let progress_count = Arc::new(AtomicUsize::new(0));
    let count = progress_count.clone();
    // The whole run (1.2s) outlasts the inactivity window (1.0s), so it only
    // finishes if each output refreshes the deadline. Each gap (0.4s) keeps
    // 0.6s of slack for `/bin/sleep` fork+exec under heavy parallel test load.
    let output = run(
        shell(
            "printf a; sleep .4; printf b; sleep .4; printf c; sleep .4; printf d",
            test_policy(Duration::from_millis(1000), Duration::from_secs(5)),
        )
        .on_progress(Arc::new(move |_| {
            count.fetch_add(1, Ordering::Relaxed);
        })),
        None,
    )
    .await
    .unwrap();
    assert_eq!(output.stdout, "abcd");
    assert!(progress_count.load(Ordering::Relaxed) >= 3);
}

#[tokio::test]
async fn no_output_hits_inactivity_timeout_and_is_reaped() {
    let failure = run(
        shell(
            "sleep 5",
            test_policy(Duration::from_millis(50), Duration::from_secs(2)),
        ),
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(failure.kind, ProcessFailureKind::InactivityTimeout);
}

#[tokio::test]
async fn endless_progress_hits_hard_timeout() {
    let failure = run(
        shell(
            "while :; do printf 'x\\n'; done",
            test_policy(Duration::from_secs(2), Duration::from_millis(150)),
        )
        .output_limit_bytes(1024),
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(failure.kind, ProcessFailureKind::HardTimeout);
}

/// Fault scenario: the user quits Exec while a managed operation still owns a
/// TERM-ignoring child with its own descendant. Exit teardown runs on the
/// event loop, so it must kill the whole group synchronously rather than
/// relying on a cancellation token the async task may never observe.
#[tokio::test]
async fn exit_teardown_kills_registered_groups_without_async_progress() {
    let registry = ChildProcessRegistry::new();
    let pid_file = std::env::temp_dir().join(format!("exec-exit-{}.pid", Uuid::new_v4()));
    let script = format!(
        "trap '' TERM; (trap '' TERM; while :; do sleep 1; done) & echo $! > '{}'; while :; do sleep 1; done",
        pid_file.display()
    );
    let spec = shell(
        &script,
        test_policy(Duration::from_secs(120), Duration::from_secs(240)),
    )
    .registry(registry.clone());
    let run_task = tokio::spawn(run(spec, None));

    let descendant_id = loop {
        if let Some(id) = std::fs::read_to_string(&pid_file)
            .ok()
            .and_then(|text| text.trim().parse::<i32>().ok())
        {
            break id;
        }
        time::sleep(Duration::from_millis(20)).await;
    };
    assert_eq!(
        registry.tracked_count(),
        1,
        "child group was not registered"
    );

    let terminated = registry.terminate_all(Duration::from_millis(100));
    assert_eq!(terminated, 1);

    let mut alive = true;
    for _ in 0..50 {
        if unsafe { libc::kill(descendant_id, 0) } != 0 {
            alive = false;
            break;
        }
        time::sleep(Duration::from_millis(20)).await;
    }
    let _ = std::fs::remove_file(&pid_file);
    assert!(
        !alive,
        "descendant process {descendant_id} survived exit teardown"
    );

    let _ = run_task.await.unwrap();
    assert_eq!(
        registry.tracked_count(),
        0,
        "terminal operation left a stale process group registered"
    );
}

#[tokio::test]
async fn cancellation_terminates_term_ignoring_process_group() {
    let manager = Arc::new(OperationManager::default());
    let started = manager
        .start(OperationKind::CloneRepository, None, "starting", "Starting")
        .unwrap();
    let operation_id = started.snapshot.id.clone();
    let cancel_manager = manager.clone();
    tokio::spawn(async move {
        time::sleep(Duration::from_millis(60)).await;
        cancel_manager.request_cancel(&operation_id).unwrap();
    });
    let pid_file = std::env::temp_dir().join(format!("exec-child-{}.pid", Uuid::new_v4()));
    let script = format!(
        "trap '' TERM; (trap '' TERM; while :; do sleep 1; done) & echo $! > '{}'; while :; do sleep 1; done",
        pid_file.display()
    );
    let failure = run(
        shell(
            &script,
            test_policy(Duration::from_secs(1), Duration::from_secs(3)),
        ),
        Some(started.cancellation),
    )
    .await
    .unwrap_err();
    assert_eq!(failure.kind, ProcessFailureKind::Cancelled);

    let descendant_id = std::fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .parse::<i32>()
        .unwrap();
    let _ = std::fs::remove_file(pid_file);
    // SIGKILL stops the descendant, but its orphaned PID can remain visible
    // until the OS reaps it. Use the same bounded reap check as the timeout
    // case below instead of assuming the OS finishes within one 50ms sleep.
    let deadline = time::Instant::now() + Duration::from_secs(1);
    while unsafe { libc::kill(descendant_id, 0) } == 0 {
        assert!(
            time::Instant::now() < deadline,
            "descendant process {descendant_id} survived cancellation"
        );
        time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn timeout_kills_a_descendant_that_outlives_its_exiting_leader() {
    // The leader dies on SIGTERM at once, but its child ignores it. Returning
    // when the leader exits would leave that child running after the failure.
    let pid_file = std::env::temp_dir().join(format!("exec-orphan-{}.pid", Uuid::new_v4()));
    let script = format!(
        "(trap '' TERM; while :; do sleep 1; done) & echo $! > '{}'; wait",
        pid_file.display()
    );
    let failure = run(
        shell(
            &script,
            test_policy(Duration::from_millis(300), Duration::from_secs(3)),
        ),
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(failure.kind, ProcessFailureKind::InactivityTimeout);

    let descendant_id = std::fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .parse::<i32>()
        .unwrap();
    let _ = std::fs::remove_file(pid_file);
    // An orphan can remain a zombie briefly after its process group is gone.
    // Allow bounded time for the OS to reap it, as exit teardown does above.
    let deadline = time::Instant::now() + Duration::from_secs(1);
    while unsafe { libc::kill(descendant_id, 0) } == 0 {
        assert!(
            time::Instant::now() < deadline,
            "descendant process {descendant_id} survived the timeout"
        );
        time::sleep(Duration::from_millis(20)).await;
    }
}
