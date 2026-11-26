//! `init` is process-global, so this lives in its own test binary.

#[test]
fn init_writes_json_lines_to_the_configured_directory_and_flushes_on_shutdown() {
    let root = tempfile::tempdir().unwrap();
    // A directory the logger creates is private; an existing one is left alone.
    let directory = root.path().join("logs");
    std::env::set_var("EXEC_LOG_DIR", &directory);
    std::env::set_var("EXEC_LOG", "debug");

    exec_runtime_logging::init("itest");
    tracing::debug!(target: "probe", attempt = 3u64, "hello");
    // A panic must reach the log with its location but never its payload.
    let _ = std::thread::Builder::new()
        .name("probe-thread".into())
        .spawn(|| panic!("secret payload"))
        .unwrap()
        .join();
    exec_runtime_logging::shutdown();

    let file = std::fs::read_dir(&directory)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| {
            path.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("exec-itest.")
        })
        .expect("a per-service log file");
    let text = std::fs::read_to_string(&file).unwrap();
    assert!(
        !text.contains("secret payload"),
        "panic payload leaked: {text}"
    );
    let lines: Vec<serde_json::Value> = text
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    let panic = lines
        .iter()
        .find(|l| l["component"] == "panic")
        .expect("panic line");
    assert_eq!(panic["level"], "ERROR");
    assert_eq!(panic["thread"], "probe-thread");
    assert!(panic["location"].as_str().unwrap().contains("file_sink.rs"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(&directory).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(
            std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    let line = &lines[0];
    assert_eq!(line["msg"], "hello");
    assert_eq!(line["service"], "itest");
    assert_eq!(line["component"], "probe");
    assert_eq!(line["attempt"], 3);
}
