use super::tests::unique_test_root;
use super::*;
use std::process::Command;

#[test]
fn nounwind_panic_writes_primary_record_before_abort() {
    if let Some(root) = std::env::var_os("EXEC_FATAL_NOUNWIND_TEST_ROOT") {
        run_nounwind_child(PathBuf::from(root));
        return;
    }

    let root = unique_test_root("nounwind");
    let output = Command::new(std::env::current_exe().unwrap())
        .arg("--exact")
        .arg("nounwind_tests::nounwind_panic_writes_primary_record_before_abort")
        .arg("--nocapture")
        .env("EXEC_FATAL_NOUNWIND_TEST_ROOT", &root)
        .env("EXEC_FATAL_BACKTRACE", "0")
        .output()
        .unwrap();

    assert!(
        !output.status.success(),
        "a panic across extern C must abort the subprocess"
    );
    let primary = first_crash_record(&root.join("crashes"));
    let record = fs::read_to_string(primary).unwrap();
    assert!(record.contains("\"primary_written\":true"));
    assert!(record.contains("\"panic_payload\":"), "{record}");
    assert!(!record.contains("\"executable_load_address\""), "{record}");
    let _ = fs::remove_dir_all(root);
}

#[cfg(target_os = "macos")]
#[test]
fn bootstrap_records_executable_load_address_in_panic_json() {
    let Some(record) = capture_or_run_child(
        "nounwind_tests::bootstrap_records_executable_load_address_in_panic_json",
        "0",
    ) else {
        return;
    };
    let load_address = record["executable_load_address"]
        .as_str()
        .expect("macOS bootstrap must record executable_load_address in panic JSON");
    let raw_hex = load_address
        .strip_prefix("0x")
        .expect("executable_load_address must use 0x hex prefix");
    let parsed =
        usize::from_str_radix(raw_hex, 16).expect("executable_load_address must be valid hex");
    assert!(parsed > 0, "executable_load_address must be non-zero");
}

#[test]
fn backtrace_enabled_records_hex_frame_addresses() {
    let Some(record) = capture_or_run_child(
        "nounwind_tests::backtrace_enabled_records_hex_frame_addresses",
        "1",
    ) else {
        return;
    };
    let backtrace = record["backtrace"]
        .as_str()
        .expect("EXEC_FATAL_BACKTRACE=1 must record a backtrace");
    assert!(
        has_hex_frame_address(backtrace),
        "expected hex frame addresses in full backtrace, got:\n{backtrace}"
    );
    assert!(record["backtrace_capture_ms"].is_number());
}

#[test]
fn backtrace_disabled_omits_backtrace_capture() {
    let Some(record) = capture_or_run_child(
        "nounwind_tests::backtrace_disabled_omits_backtrace_capture",
        "0",
    ) else {
        return;
    };
    let backtrace = record["backtrace"].as_str();
    let backtrace_captured = backtrace.is_some();
    assert_eq!(backtrace, None);
    assert!(!backtrace_captured);
    assert!(record["backtrace_capture_ms"].is_null());
}

fn capture_or_run_child(test_name: &str, backtrace_env: &str) -> Option<serde_json::Value> {
    if std::env::var_os("EXEC_FATAL_BOOTSTRAP_CHILD").is_some() {
        run_bootstrapped_panic_child();
        return None;
    }
    let home = unique_test_root("bootstrap-panic");
    fs::create_dir_all(&home).unwrap();
    let output = Command::new(std::env::current_exe().unwrap())
        .arg("--exact")
        .arg(test_name)
        .arg("--nocapture")
        .env("EXEC_FATAL_BOOTSTRAP_CHILD", "1")
        .env("HOME", &home)
        .env_remove("EXEC_ISOLATED_QA")
        .env("EXEC_FATAL_BACKTRACE", backtrace_env)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "child test {test_name} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let crashes = home.join("Library/Application Support/com.exec.app/diagnostics/test/crashes");
    let contents = fs::read_to_string(first_crash_record(&crashes)).unwrap();
    let _ = fs::remove_dir_all(home);
    Some(serde_json::from_str(&contents).unwrap())
}

fn first_crash_record(crashes_dir: &Path) -> PathBuf {
    fs::read_dir(crashes_dir)
        .unwrap()
        .flatten()
        .map(|entry| entry.path())
        .find(|path| {
            path.file_name()
                .is_some_and(|name| name.to_string_lossy().ends_with(".json"))
                && !path.to_string_lossy().ends_with(".backtrace.json")
        })
        .expect("panic hook must sync the primary record")
}

fn has_hex_frame_address(backtrace: &str) -> bool {
    backtrace.split_whitespace().any(|token| {
        let trimmed = token.trim_matches(|ch: char| !ch.is_ascii_alphanumeric());
        trimmed
            .strip_prefix("0x")
            .or_else(|| trimmed.strip_prefix("0X"))
            .is_some_and(|hex| !hex.is_empty() && hex.chars().all(|ch| ch.is_ascii_hexdigit()))
    })
}

fn run_bootstrapped_panic_child() {
    let recorder = Arc::new(FatalRecorder::bootstrap(
        BuildIdentity::bootstrap("1.2.3", "test"),
        ProcessIdentity {
            epoch: "bootstrap-panic-epoch".into(),
            pid: std::process::id(),
            parent_pid: None,
            started_at: "now".into(),
        },
        SequenceSource::default(),
    ));
    let hook_recorder = recorder.clone();
    std::panic::set_hook(Box::new(move |info| hook_recorder.record_panic(info)));
    let _ = std::panic::catch_unwind(|| panic!("bootstrap regression panic"));
}

fn run_nounwind_child(root: PathBuf) {
    fs::create_dir_all(root.join("crashes")).unwrap();
    fs::create_dir_all(root.join("runtime")).unwrap();
    let recorder = Arc::new(FatalRecorder {
        root: Some(root),
        build: BuildIdentity::bootstrap("1.2.3", "test"),
        process: ProcessIdentity {
            epoch: "nounwind-test-epoch".into(),
            pid: std::process::id(),
            parent_pid: None,
            started_at: "now".into(),
        },
        executable_load_address: None,
        sequence: SequenceSource::default(),
        started: Instant::now(),
        home: None,
        workspace_roots: RwLock::new(Vec::new()),
    });
    std::panic::set_hook(Box::new(move |info| recorder.record_panic(info)));
    panic_across_nounwind_boundary();
}

extern "C" fn panic_across_nounwind_boundary() {
    panic!("nounwind regression panic");
}
