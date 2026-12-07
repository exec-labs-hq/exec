use std::future::Future;
use std::time::Duration;

use super::scheduler::{
    after_flush, next_delay_with_jitter, register_dirty_wake, should_wake_on_session_change,
    BATCH_WINDOW, MAX_BACKOFF, WAKE,
};
use super::upload::Flush;
use super::*;

#[test]
fn delay_backs_off_to_a_cap_with_deterministic_jitter() {
    assert_eq!(next_delay_with_jitter(0, 1.0), BATCH_WINDOW);
    assert_eq!(next_delay_with_jitter(0, 0.0), Duration::from_secs(45));
    assert_eq!(next_delay_with_jitter(1, 1.0), BATCH_WINDOW * 2);
    assert_eq!(next_delay_with_jitter(3, 1.0), BATCH_WINDOW * 8);
    assert_eq!(next_delay_with_jitter(4, 1.0), MAX_BACKOFF);
    assert_eq!(next_delay_with_jitter(4, 0.0), Duration::from_secs(675));
    assert_eq!(next_delay_with_jitter(u32::MAX, 1.0), MAX_BACKOFF);
    assert!(next_delay_with_jitter(2, 0.5) > next_delay_with_jitter(2, 0.0));
    assert!(next_delay_with_jitter(2, 1.0) > next_delay_with_jitter(2, 0.5));
}

#[test]
fn signed_out_resets_failure_backoff_and_retry_increments_and_rewakes() {
    assert_eq!(after_flush(0, Flush::Retry), (1, true));
    assert_eq!(after_flush(3, Flush::Retry), (4, true));
    assert_eq!(after_flush(4, Flush::SignedOut), (0, false));
    assert_eq!(after_flush(4, Flush::Settled), (0, false));
    assert_eq!(after_flush(4, Flush::Idle), (0, false));
}

#[test]
fn session_changes_wake_only_on_signed_out_to_signed_in_while_enabled() {
    let mut was_signed_in = false;
    assert!(!should_wake_on_session_change(
        &mut was_signed_in,
        false,
        true
    ));
    assert!(should_wake_on_session_change(
        &mut was_signed_in,
        true,
        true
    ));
    assert!(!should_wake_on_session_change(
        &mut was_signed_in,
        true,
        true
    ));
    assert!(!should_wake_on_session_change(
        &mut was_signed_in,
        true,
        true
    ));
    assert!(!should_wake_on_session_change(
        &mut was_signed_in,
        false,
        true
    ));
    assert!(!should_wake_on_session_change(
        &mut was_signed_in,
        true,
        false
    ));
}

#[test]
fn isolated_qa_uses_qa_directory_unless_explicit_override_is_set() {
    let shared = Some(PathBuf::from(
        "/Users/alice/Library/Application Support/Exec/Metrics",
    ));
    let qa_data = Some(PathBuf::from("/tmp/exec-qa-app-data"));
    assert_eq!(
        resolve_metrics_directory(None, true, qa_data.clone(), shared.clone()),
        Some(PathBuf::from("/tmp/exec-qa-app-data/qa-metrics"))
    );
    assert_eq!(
        resolve_metrics_directory(Some("/custom/dir".into()), true, qa_data, shared.clone()),
        Some(PathBuf::from("/custom/dir"))
    );
    assert_eq!(
        resolve_metrics_directory(None, false, None, shared.clone()),
        shared
    );
}

#[test]
fn a_pending_file_loaded_at_startup_wakes_the_registered_dirty_callback() {
    let _turn = global_test_lock();
    exec_runtime_metrics::set_enabled(false);
    let _ = exec_runtime_metrics::drain();

    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(dir.path().join("metrics"));
    let pending = exec_runtime_metrics::Batch::new(vec![exec_runtime_metrics::Sample {
        name: exec_runtime_metrics::UI_ERROR_TOASTS_TOTAL.into(),
        labels: Default::default(),
        value: 3.0,
        buckets: vec![],
        sum: 0.0,
    }]);
    exec_runtime_metrics::save_pending(&paths.pending(), &pending).unwrap();

    // Register on_dirty BEFORE activate_collection absorbs pending (matching install()).
    register_dirty_wake();
    // Consume and drop any preexisting permit on WAKE before activating collection.
    {
        let notified = WAKE.notified();
        tokio::pin!(notified);
        let _ = futures_poll_once(&mut notified);
    }

    let state = State::new(None, paths, false);
    assert!(state.activate_collection(false, || {}));

    let woke = tauri::async_runtime::block_on(async {
        tokio::time::timeout(Duration::from_millis(50), WAKE.notified())
            .await
            .is_ok()
    });
    assert!(woke, "absorbing pending batch on startup must wake WAKE");
    let drained = exec_runtime_metrics::drain().expect("pending sample in registry");
    assert_eq!(drained.samples[0].value, 3.0);
    exec_runtime_metrics::set_enabled(false);
}

fn futures_poll_once<F: Future + Unpin>(fut: &mut F) -> std::task::Poll<F::Output> {
    let waker = std::task::Waker::noop();
    let mut cx = std::task::Context::from_waker(waker);
    std::pin::Pin::new(fut).poll(&mut cx)
}

#[test]
fn consent_starts_uploader_lazily_once_honors_env_lock_and_errors_when_marker_write_fails() {
    let _turn = global_test_lock();
    exec_runtime_metrics::set_enabled(false);
    let _ = exec_runtime_metrics::drain();

    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(dir.path().join("metrics"));
    settings::set_consent(&paths, false, false).unwrap();
    let state = State::new(None, paths.clone(), false);
    assert!(!state.uploader_started.load(Ordering::Acquire));

    let mut starts = 0usize;
    let res = state.set_consent(true, || starts += 1).unwrap();
    assert_eq!(
        res,
        MetricsConsentState {
            enabled: true,
            locked_by_environment: false,
        }
    );
    assert_eq!(starts, 1);
    assert!(state.spool_wake.lock().unwrap().is_some());
    assert!(paths.install_id_file().exists());
    assert!(paths.running_marker().exists());
    let first_id = std::fs::read_to_string(paths.install_id_file()).unwrap();

    let _ = state.set_consent(true, || starts += 1).unwrap();
    assert_eq!(starts, 1);

    exec_runtime_metrics::write_spool(
        &paths.spool(),
        "child-1",
        &exec_runtime_metrics::Batch::new(vec![]),
    )
    .unwrap();
    let out = state.set_consent(false, || starts += 1).unwrap();
    assert!(!out.enabled);
    assert!(
        state.spool_wake.lock().unwrap().is_none(),
        "opt-out must release the watcher"
    );
    assert!(!paths.spool().exists());
    assert!(!paths.install_id_file().exists());
    assert!(!paths.running_marker().exists());

    let again = state.set_consent(true, || starts += 1).unwrap();
    assert!(again.enabled);
    assert!(state.spool_wake.lock().unwrap().is_some());
    assert_eq!(starts, 1);
    let second_id = std::fs::read_to_string(paths.install_id_file()).unwrap();
    assert_ne!(first_id, second_id);

    let blocked_dir = tempfile::tempdir().unwrap();
    let blocked_paths = Paths::new(blocked_dir.path().join("metrics"));
    let blocked_state = State::new(None, blocked_paths.clone(), true);
    assert_eq!(
        blocked_state.set_consent(false, || {}).unwrap(),
        MetricsConsentState {
            enabled: false,
            locked_by_environment: true,
        }
    );
    assert!(!blocked_paths.disabled_marker().exists());

    #[cfg(unix)]
    {
        let bad_dir = tempfile::tempdir().unwrap();
        let file_as_dir = bad_dir.path().join("not-a-dir");
        std::fs::write(&file_as_dir, b"blocker").unwrap();
        let unwritable_paths = Paths::new(file_as_dir);
        let unwritable_state = State::new(None, unwritable_paths, false);
        exec_runtime_metrics::set_enabled(true);
        let lines = exec_runtime_logging::capture_json_lines("app", || {
            let err = unwritable_state.set_consent(false, || {}).unwrap_err();
            assert_eq!(err.code, "io_error");
        });
        assert!(
            exec_runtime_metrics::is_enabled(),
            "failed opt-out write must never flip set_enabled(false) or claim disabled"
        );
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0]["msg"], "usage data choice could not be saved");
    }

    exec_runtime_metrics::set_enabled(false);
}

#[test]
fn a_recovered_process_is_counted_under_its_own_name() {
    let _turn = global_test_lock();
    exec_runtime_metrics::set_enabled(true);
    let _ = exec_runtime_metrics::drain();
    child_restarted(Child::Engine);
    child_restarted(Child::VoiceInput);
    child_restarted(Child::VoiceInput);
    let batch = exec_runtime_metrics::drain().expect("recorded");
    exec_runtime_metrics::set_enabled(false);
    let count = |child: &str| {
        batch
            .samples
            .iter()
            .find(|s| s.labels.get("child").map(String::as_str) == Some(child))
            .map(|s| s.value)
    };
    assert_eq!(
        (count("engine"), count("voice_input")),
        (Some(1.0), Some(2.0))
    );
}

#[test]
fn child_spool_arrival_wakes_an_idle_collector_without_an_app_record() {
    let _turn = global_test_lock();
    exec_runtime_metrics::set_enabled(false);
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(dir.path().join("metrics"));
    register_dirty_wake();
    let state = State::new(None, paths.clone(), false);
    assert!(state.activate_collection(false, || {}));
    let _ = exec_runtime_metrics::drain();
    {
        let notified = WAKE.notified();
        tokio::pin!(notified);
        let _ = futures_poll_once(&mut notified);
    }
    let batch = exec_runtime_metrics::Batch::new(vec![exec_runtime_metrics::Sample {
        name: exec_runtime_metrics::UI_ERROR_TOASTS_TOTAL.into(),
        labels: Default::default(),
        value: 1.0,
        buckets: vec![],
        sum: 0.0,
    }]);
    exec_runtime_metrics::write_spool(&paths.spool(), "child-arrival", &batch).unwrap();
    let local = exec_runtime_metrics::drain().map_or(0, |batch| {
        batch
            .samples
            .iter()
            .filter(|sample| sample.name == exec_runtime_metrics::UI_ERROR_TOASTS_TOTAL)
            .count()
    });
    assert_eq!(
        local, 0,
        "a child spool must not be mistaken for a process-local app record"
    );
    let woke = tauri::async_runtime::block_on(async {
        tokio::time::timeout(Duration::from_secs(3), WAKE.notified())
            .await
            .is_ok()
    });
    exec_runtime_metrics::set_enabled(false);
    assert!(woke, "a completed child spool must wake the idle uploader");
}
