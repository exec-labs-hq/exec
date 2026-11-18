use super::*;

#[test]
fn sequence_is_shared_across_clones() {
    let source = SequenceSource::default();
    assert_eq!(source.next(), 1);
    assert_eq!(source.clone().next(), 2);
}

#[test]
fn bootstrap_identity_has_every_required_scalar() {
    let identity = BuildIdentity::bootstrap("1.2.3", "development");
    assert_eq!(identity.app_version, "1.2.3");
    assert_eq!(identity.channel, "development");
    assert!(!identity.os.is_empty());
    assert!(!identity.arch.is_empty());
}

#[test]
fn graceful_sentinel_cleanup_is_idempotent() {
    let root = unique_test_root("graceful-cleanup");
    std::fs::create_dir_all(root.join("runtime")).unwrap();
    let recorder = test_recorder(root.clone(), "epoch");
    let sentinel = recorder.begin_run();
    assert!(sentinel.path().is_some_and(Path::exists));
    sentinel.mark_graceful();
    sentinel.mark_graceful();
    assert!(!sentinel.path().is_some_and(Path::exists));
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn previous_runs_distinguish_signals_from_crashes() {
    assert_eq!(
        classify_previous_run(false, None, false),
        PreviousRunClassification::Graceful
    );
    assert_eq!(
        classify_previous_run(true, Some("SIGTERM"), false),
        PreviousRunClassification::SignalTerminated
    );
    assert_eq!(
        classify_previous_run(true, Some("SIGINT"), true),
        PreviousRunClassification::PanicCorrelated
    );
    assert_eq!(
        classify_previous_run(true, None, false),
        PreviousRunClassification::UnknownAbrupt
    );
}

#[test]
fn retained_sentinel_and_signal_emit_a_distinct_prior_run_record() {
    let root = unique_test_root("prior-run");
    fs::create_dir_all(root.join("crashes")).unwrap();
    fs::create_dir_all(root.join("runtime")).unwrap();
    let recorder = test_recorder(root.clone(), "prior-run-epoch");
    let first_run = recorder.begin_run();
    let marker = first_run.signal_marker_path.as_ref().unwrap();
    fs::write(marker, b"SIGTERM\n").unwrap();

    let _second_run = recorder.begin_run();
    let prior_run = fs::read_dir(root.join("runtime"))
        .unwrap()
        .flatten()
        .map(|entry| entry.path())
        .find(|path| {
            path.file_name().is_some_and(|name| {
                name.to_string_lossy()
                    .starts_with("previous-run-prior-run-epoch-")
            })
        })
        .expect("next boot must preserve a classified prior-run record");
    let document = fs::read_to_string(prior_run).unwrap();
    assert!(document.contains("\"classification\":\"signal_terminated\""));
    assert!(document.contains("\"signal\":\"SIGTERM\""));
    assert!(document.contains("\"prior_process\":{\"epoch\":\"prior-run-epoch\""));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn context_writer_coalesces_the_latest_snapshot_into_running_sentinel() {
    let root = unique_test_root("context-writer");
    fs::create_dir_all(root.join("crashes")).unwrap();
    fs::create_dir_all(root.join("runtime")).unwrap();
    let recorder = test_recorder(root.clone(), "context-writer-epoch");
    let sentinel = recorder.begin_run();
    let writer = sentinel.start_context_writer();
    writer.publish("request:first");
    writer.publish("request:latest");

    let running = root.join("runtime/running.json");
    let mut document = String::new();
    for _ in 0..100 {
        document = fs::read_to_string(&running).unwrap_or_default();
        if document.contains("request:latest") {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    writer.shutdown();

    assert!(document.contains("\"last_context\":\"request:latest\""));
    assert!(document.contains("\"dropped_since_last\":"));
    assert!(!root.join("runtime/last-context.json").exists());
    let _ = fs::remove_dir_all(root);
}

#[cfg(unix)]
#[test]
fn diagnostics_directories_and_records_are_owner_only() {
    use std::os::unix::fs::PermissionsExt;

    let root = unique_test_root("permissions");
    let root = initialize_diagnostic_root(root).expect("private diagnostic root");
    let crash = root.join("crashes/panic.json");
    write_private_file(&crash, b"{}").expect("private crash record");

    for directory in [&root, &root.join("crashes"), &root.join("runtime")] {
        assert_eq!(
            fs::metadata(directory).unwrap().permissions().mode() & 0o777,
            0o700
        );
    }
    assert_eq!(
        fs::metadata(&crash).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let _ = fs::remove_dir_all(root);
}

#[test]
fn bootstrap_removes_stale_panic_enrichment_temps() {
    let root = unique_test_root("stale-panic-temp");
    fs::create_dir_all(root.join("crashes")).unwrap();
    let stale = root.join("crashes/.panic-epoch-1.tmp");
    fs::write(&stale, b"partial").unwrap();
    let initialized = initialize_diagnostic_root(root.clone()).unwrap();
    assert!(!stale.exists());
    let _ = fs::remove_dir_all(initialized);
}

#[test]
fn empty_signal_marker_does_not_hide_an_unknown_abrupt_exit() {
    let root = unique_test_root("empty-marker");
    fs::create_dir_all(&root).unwrap();
    let marker = root.join("signal-marker");
    fs::write(&marker, b"").unwrap();

    assert_eq!(signal_from_marker(&marker), None);
    assert_eq!(
        classify_previous_run(true, signal_from_marker(&marker).as_deref(), false),
        PreviousRunClassification::UnknownAbrupt
    );
    let _ = fs::remove_dir_all(root);
}

#[test]
fn signal_marker_identifies_only_supported_termination_signals() {
    let root = unique_test_root("signal-marker");
    fs::create_dir_all(&root).unwrap();
    let marker = root.join("signal-marker");
    fs::write(&marker, b"SIGTERM\n").unwrap();
    assert_eq!(signal_from_marker(&marker).as_deref(), Some("SIGTERM"));
    fs::write(&marker, b"unexpected\n").unwrap();
    assert_eq!(signal_from_marker(&marker), None);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn serde_json_escapes_every_control_character() {
    assert_eq!(
        serde_json::to_string("line\r\n\t\u{0001}").unwrap(),
        "\"line\\r\\n\\t\\u0001\""
    );
}

#[test]
fn workspace_redaction_precedes_home_redaction() {
    let roots = vec!["/Users/alice/exec/worktrees/private".into()];
    assert_eq!(
        redact(
            "/Users/alice/exec/worktrees/private/src/main.rs",
            Some("/Users/alice"),
            Some(&roots),
            PANIC_TEXT_CAP,
        ),
        "$WORKSPACE/src/main.rs"
    );
}

#[test]
fn redaction_replaces_every_secret_and_enforces_byte_caps() {
    let value = format!(
        "Bearer first Bearer second sk-one sk-two https://alice:password@example.test/path {}",
        "é".repeat(BACKTRACE_CAP)
    );
    let redacted = redact(&value, None, None, BACKTRACE_CAP);
    assert!(!redacted.contains("first"));
    assert!(!redacted.contains("second"));
    assert!(!redacted.contains("sk-one"));
    assert!(!redacted.contains("sk-two"));
    assert!(!redacted.contains("alice:password"));
    assert!(redacted.len() <= BACKTRACE_CAP);
    assert!(std::str::from_utf8(redacted.as_bytes()).is_ok());
}

#[test]
fn context_writer_stops_before_graceful_cleanup_can_remove_the_sentinel() {
    let root = unique_test_root("context-shutdown");
    fs::create_dir_all(root.join("crashes")).unwrap();
    fs::create_dir_all(root.join("runtime")).unwrap();
    let recorder = test_recorder(root.clone(), "context-shutdown-epoch");
    let sentinel = recorder.begin_run();
    let writer = sentinel.start_context_writer();
    writer.publish("request:latest");
    assert!(writer.shutdown());
    sentinel.mark_graceful();
    thread::sleep(Duration::from_millis(250));
    assert!(!root.join("runtime/running.json").exists());
    let _ = fs::remove_dir_all(root);
}

pub(super) fn unique_test_root(name: &str) -> PathBuf {
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    std::env::temp_dir().join(format!(
        "exec-fatal-record-{name}-{}-{}-{}",
        std::process::id(),
        unix_ms(),
        NEXT_ID.fetch_add(1, Ordering::Relaxed)
    ))
}

fn test_recorder(root: PathBuf, epoch: &str) -> FatalRecorder {
    FatalRecorder {
        root: Some(root),
        build: BuildIdentity::bootstrap("1.2.3", "test"),
        process: ProcessIdentity {
            epoch: epoch.into(),
            pid: 1,
            parent_pid: None,
            started_at: "now".into(),
        },
        executable_load_address: None,
        sequence: SequenceSource::default(),
        started: Instant::now(),
        home: None,
        workspace_roots: RwLock::new(Vec::new()),
    }
}
