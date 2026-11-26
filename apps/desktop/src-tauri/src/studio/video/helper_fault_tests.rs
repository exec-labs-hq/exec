use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::json;

use super::helper::{run_helper, HelperError, HelperMode};
use super::helper_tests::{read_pids, TestEnv};
use super::job::cancel::{pid_is_alive, CancelToken};
use super::video_tmp_root;

#[tokio::test]
async fn cancel_escalates_from_sigterm_to_sigkill_after_grace() {
    let env = TestEnv::new("sigkill");
    let cfg = env.config();
    let marker = env.root.join("pid.txt");
    let cancel = CancelToken::new();
    let cancel_on_ready = cancel.clone();
    let cancelled_at = Arc::new(Mutex::new(None::<Instant>));
    let stamped = cancelled_at.clone();
    let err = run_helper(
        &cfg,
        "job-sigkill",
        HelperMode::Export,
        json!({"v": 1, "scenario": "ignore_sigterm", "marker": marker.to_str().unwrap()}),
        cancel,
        move |_| {
            let mut slot = stamped.lock().unwrap();
            if slot.is_none() {
                *slot = Some(Instant::now());
                cancel_on_ready.cancel();
            }
        },
    )
    .await
    .expect_err("cancel must return Cancelled");
    let elapsed = cancelled_at.lock().unwrap().expect("cancelled").elapsed();
    assert!(matches!(err, HelperError::Cancelled { .. }));
    assert!(
        elapsed >= Duration::from_millis(130),
        "must wait grace before SIGKILL: {elapsed:?}"
    );
    assert!(elapsed < Duration::from_secs(3));
    let pids = read_pids(&marker);
    assert!(!pid_is_alive(pids[0]), "helper must be dead after SIGKILL");
    assert_eq!(cfg.process_registry.live_group_count(), 0);
    assert!(!video_tmp_root(&env.app_data).join("job-sigkill").exists());
}

#[tokio::test]
async fn cancel_kills_grandchild_in_process_group() {
    let env = TestEnv::new("grandchild");
    let cfg = env.config();
    let marker = env.root.join("pids.txt");
    let cancel = CancelToken::new();
    let cancel_on_ready = cancel.clone();
    let err = run_helper(
        &cfg,
        "job-grandchild",
        HelperMode::Export,
        json!({"v": 1, "scenario": "grandchild_ignore_sigterm", "marker": marker.to_str().unwrap()}),
        cancel,
        move |_| cancel_on_ready.cancel(),
    )
    .await
    .expect_err("cancel must return Cancelled");
    assert!(matches!(err, HelperError::Cancelled { .. }));
    let pids = read_pids(&marker);
    assert_eq!(pids.len(), 2);
    assert!(!pid_is_alive(pids[0]), "leader must be dead");
    assert!(!pid_is_alive(pids[1]), "grandchild must die with group");
    assert_eq!(cfg.process_registry.live_group_count(), 0);
    assert!(!video_tmp_root(&env.app_data)
        .join("job-grandchild")
        .exists());
}

#[tokio::test]
async fn deadline_timeout_kills_helper_and_cleans_up() {
    let env = TestEnv::new("deadline");
    let mut cfg = env.config();
    cfg.deadline_override = Some(Duration::from_millis(120));
    cfg.cancel_grace = Duration::from_millis(80);
    let marker = env.root.join("hang.txt");
    let err = run_helper(
        &cfg,
        "job-deadline",
        HelperMode::Probe,
        json!({"v": 1, "scenario": "hang", "marker": marker.to_str().unwrap()}),
        CancelToken::new(),
        |_| {},
    )
    .await
    .expect_err("hanging helper must time out");
    assert!(matches!(
        err,
        HelperError::DeadlineExceeded {
            mode: HelperMode::Probe,
            ..
        }
    ));
    if marker.exists() {
        let pids = read_pids(&marker);
        assert!(!pid_is_alive(pids[0]), "timed-out helper must be dead");
    }
    assert_eq!(cfg.process_registry.live_group_count(), 0);
    assert!(!video_tmp_root(&env.app_data).join("job-deadline").exists());
}

#[tokio::test]
async fn dropping_future_mid_flight_kills_helper_and_removes_job_dir() {
    let env = TestEnv::new("abort");
    let cfg = env.config();
    let marker = env.root.join("abort.txt");
    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    let tx_slot = std::sync::Mutex::new(Some(ready_tx));
    let marker_str = marker.to_str().unwrap().to_owned();
    let cfg_clone = cfg.clone();
    let task = tokio::spawn(async move {
        let _ = run_helper(
            &cfg_clone,
            "job-abort",
            HelperMode::Export,
            json!({"v": 1, "scenario": "hang", "marker": marker_str}),
            CancelToken::new(),
            move |_| {
                if let Some(tx) = tx_slot.lock().unwrap().take() {
                    let _ = tx.send(());
                }
            },
        )
        .await;
    });
    // Startup latency of a perl fixture under a loaded parallel run is not what this test proves.
    tokio::time::timeout(Duration::from_secs(15), ready_rx)
        .await
        .expect("helper reached ready")
        .unwrap();
    task.abort();
    let _ = task.await;
    let pids = read_pids(&marker);
    let deadline = Instant::now() + Duration::from_secs(2);
    while pid_is_alive(pids[0]) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(!pid_is_alive(pids[0]), "aborted helper must be killed");
    assert_eq!(cfg.process_registry.live_group_count(), 0);
    assert!(!video_tmp_root(&env.app_data).join("job-abort").exists());
}

#[tokio::test]
async fn cancel_honors_sigterm_promptly_without_waiting_full_grace() {
    let env = TestEnv::new("sigterm");
    let mut cfg = env.config();
    cfg.cancel_grace = Duration::from_secs(5);
    let marker = env.root.join("sigterm.txt");
    let cancel = CancelToken::new();
    let cancel_on_ready = cancel.clone();
    let cancelled_at = Arc::new(Mutex::new(None::<Instant>));
    let stamped = cancelled_at.clone();
    let err = run_helper(
        &cfg,
        "job-sigterm",
        HelperMode::Export,
        json!({"v": 1, "scenario": "honor_sigterm", "marker": marker.to_str().unwrap()}),
        cancel,
        move |_| {
            let mut slot = stamped.lock().unwrap();
            if slot.is_none() {
                *slot = Some(Instant::now());
                cancel_on_ready.cancel();
            }
        },
    )
    .await
    .expect_err("cancel must return Cancelled");
    let elapsed = cancelled_at.lock().unwrap().expect("cancelled").elapsed();
    assert!(matches!(err, HelperError::Cancelled { .. }));
    assert!(
        elapsed < Duration::from_secs(2),
        "must not wait full 5s grace: {elapsed:?}"
    );
    let pids = read_pids(&marker);
    assert!(!pid_is_alive(pids[0]));
    assert!(!video_tmp_root(&env.app_data).join("job-sigterm").exists());
}

#[tokio::test]
async fn natural_exit_sweeps_surviving_grandchild_and_rejects_bad_job_id() {
    let env = TestEnv::new("orphan");
    let cfg = env.config();
    let bad = run_helper(
        &cfg,
        "../escape",
        HelperMode::Probe,
        json!({"v": 1}),
        CancelToken::new(),
        |_| {},
    )
    .await;
    assert_eq!(bad, Err(HelperError::InvalidJobId));

    let marker = env.root.join("orphan.txt");
    let out = run_helper(
        &cfg,
        "job-orphan",
        HelperMode::Probe,
        json!({"v": 1, "scenario": "orphan_grandchild", "marker": marker.to_str().unwrap()}),
        CancelToken::new(),
        |_| {},
    )
    .await
    .expect("natural exit succeeds");
    assert_eq!(out.result["ok"], true);
    let pids = read_pids(&marker);
    assert_eq!(pids.len(), 2);
    assert!(!pid_is_alive(pids[1]), "surviving grandchild must be swept");
    assert_eq!(cfg.process_registry.live_group_count(), 0);
    assert!(!video_tmp_root(&env.app_data).join("job-orphan").exists());
}
