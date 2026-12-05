use super::tests::{build, read_zip, record};
use super::*;
use std::path::Path;

fn write_fixture(dir: &Path, relative: &str, text: &str) {
    let path = dir.join(relative);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn fixture_zip(dir: &Path, env: impl IntoIterator<Item = (OsString, OsString)>) -> Vec<u8> {
    let dir = dir.canonicalize().unwrap();
    build_report(
        &build(),
        Flags {
            oss_mode: true,
            usage_data_enabled: false,
        },
        &Sources {
            log_dir: Some(dir.join("logs")),
            diagnostics_root: Some(dir.join("diag")),
            reports_dir: Some(dir.join("reports")),
        },
        env,
        Utc::now(),
    )
    .unwrap()
    .zip
}

#[test]
fn release_diagnostics_redacts_complete_values_and_preserves_json() {
    let dir = tempfile::tempdir().unwrap();
    let messages = [
        "Cookie: demo=one; second=review-marker-a",
        "Set-Cookie: demo=one; second=review-marker-b",
        r#"testing password="preview\"review-marker-c" finished"#,
        "testing password='preview\\'review-marker-d' finished",
        "-----BEGIN OPENSSH PRIVATE KEY-----\nreview-marker-e\n-----END OPENSSH PRIVATE KEY-----",
        "testing https://example.test/?token=review-marker-f",
    ];
    write_fixture(
        dir.path(),
        "logs/exec-app.2026-12-05.log",
        &messages.map(record).concat(),
    );
    let files = read_zip(fixture_zip(dir.path(), []));
    let log = files
        .iter()
        .find(|(name, _)| name.starts_with("logs/"))
        .unwrap()
        .1;
    assert!(!log.contains("review-marker"));
    let values: Vec<_> = log
        .lines()
        .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
        .collect();
    assert_eq!(values.len(), messages.len());
    assert!(values[2]["msg"].as_str().unwrap().ends_with(" finished"));
    assert!(values[3]["msg"].as_str().unwrap().ends_with(" finished"));
}

#[test]
fn release_diagnostics_omits_unknown_sources_and_private_names() {
    let dir = tempfile::tempdir().unwrap();
    write_fixture(
        dir.path(),
        "logs/unrelated.log",
        &record("foreign log marker"),
    );
    write_fixture(
        dir.path(),
        "logs/exec-app.private.log",
        &record("invalid rotation marker"),
    );
    write_fixture(
        dir.path(),
        "diag/crashes/panic-private-name.json",
        r#"{"kind":"panic","code":"kept"}"#,
    );
    write_fixture(
        dir.path(),
        "diag/runtime/invalid.json",
        "opaque runtime marker",
    );
    write_fixture(
        dir.path(),
        "reports/Executor-2026-12-05.ips",
        r#"{"kind":"foreign"}"#,
    );
    write_fixture(
        dir.path(),
        "reports/execd-2026-12-05-private-name.ips",
        "{\"app_name\":\"execd\"}\n{\"crashReporterKey\":\"device-marker\",\"note\":\"kept\"}",
    );
    let files = read_zip(fixture_zip(
        dir.path(),
        [
            ("EXEC_LOG".into(), "arbitrary env marker".into()),
            ("EXEC_METRICS".into(), "0".into()),
            ("EXEC_PERSONAL_MARKER".into(), "value".into()),
        ],
    ));
    let manifest: serde_json::Value = serde_json::from_str(&files["manifest.json"]).unwrap();
    assert_eq!(manifest["env"]["execLog"], "invalid");
    assert_eq!(manifest["env"]["execMetrics"], "disabled");
    assert_eq!(manifest["env"]["otherExecCount"], 1);
    assert_eq!(manifest["omissions"]["invalidRecords"], 1);
    assert_eq!(files.len(), 3);
    for (name, text) in &files {
        assert!(!name.contains("private-name"));
        for marker in [
            "private-name",
            "foreign",
            "invalid rotation",
            "opaque runtime",
            "device-marker",
            "PERSONAL_MARKER",
            "arbitrary env marker",
        ] {
            assert!(!text.contains(marker), "unexpected marker in {name}");
        }
    }
}

#[test]
fn release_diagnostics_drops_partial_edges_and_oversized_records() {
    let dir = tempfile::tempdir().unwrap();
    let mut log = "untrusted partial prefix ".repeat(230_000);
    log.push('\n');
    log.push_str(&record("complete recent record"));
    log.push_str(&record(&"oversized logical record ".repeat(4_000)));
    log.push_str(record("unfinished final record").trim_end());
    write_fixture(dir.path(), "logs/exec-app.2026-12-05.log", &log);
    let files = read_zip(fixture_zip(dir.path(), []));
    let log = files
        .iter()
        .find(|(name, _)| name.starts_with("logs/"))
        .unwrap()
        .1;
    assert_eq!(log.lines().count(), 1);
    assert!(log.contains("complete recent record"));
    let manifest: serde_json::Value = serde_json::from_str(&files["manifest.json"]).unwrap();
    assert_eq!(manifest["omissions"]["partialRecords"], 2);
    assert_eq!(manifest["omissions"]["oversizedRecords"], 1);
}

#[cfg(unix)]
#[test]
fn release_diagnostics_skips_symlinked_directories_and_special_files() {
    use std::ffi::CString;
    use std::os::unix::{ffi::OsStrExt, fs::symlink};

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    write_fixture(
        &root,
        "foreign/exec-app.2026-12-05.log",
        &record("linked directory marker"),
    );
    symlink(root.join("foreign"), root.join("logs")).unwrap();
    std::fs::create_dir(root.join("reports")).unwrap();
    let fifo = CString::new(
        root.join("reports/execd-2026-12-05.ips")
            .as_os_str()
            .as_bytes(),
    )
    .unwrap();
    assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
    std::fs::create_dir(root.join("reports/Exec-2026-12-05.ips")).unwrap();
    let files = read_zip(fixture_zip(&root, []));
    assert_eq!(files.len(), 1);
}

#[test]
fn release_diagnostics_caps_directory_discovery() {
    let dir = tempfile::tempdir().unwrap();
    for index in 0..1_050 {
        write_fixture(
            dir.path(),
            &format!("logs/other-{index}.txt"),
            "not evidence",
        );
    }
    let files = read_zip(fixture_zip(dir.path(), []));
    let manifest: serde_json::Value = serde_json::from_str(&files["manifest.json"]).unwrap();
    assert_eq!(manifest["omissions"]["directoryScansCapped"], 1);
}

#[test]
fn release_diagnostics_caps_high_entropy_archives_and_keeps_newest() {
    use std::fs::{File, FileTimes};
    use std::io::Write;
    use std::time::{Duration, SystemTime};

    let dir = tempfile::tempdir().unwrap();
    let log_dir = dir.path().join("logs");
    std::fs::create_dir(&log_dir).unwrap();
    let mut random = 0x0d18_efa7_1c37_b491u64;
    for i in 1..=8 {
        let mut out = std::io::BufWriter::new(
            File::create(log_dir.join(format!("exec-app.2026-12-0{i}.log"))).unwrap(),
        );
        for _ in 0..1000 {
            let message: String = (0..4_000)
                .map(|_| {
                    random ^= random << 13;
                    random ^= random >> 7;
                    random ^= random << 17;
                    char::from(b' ' + u8::try_from(random % 95).unwrap())
                })
                .collect();
            out.write_all(record(&message).as_bytes()).unwrap();
        }
        out.write_all(record(&format!("rotation marker {i}")).as_bytes())
            .unwrap();
        out.flush().unwrap();
        out.get_ref()
            .set_times(
                FileTimes::new().set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(i)),
            )
            .unwrap();
    }
    let zip = fixture_zip(dir.path(), []);
    assert!(zip.len() < 20_000_000);
    let files = read_zip(zip);
    assert!(files
        .values()
        .any(|text| text.contains("rotation marker 8")));
    assert!(files
        .values()
        .all(|text| !text.contains("rotation marker 1")));
    let manifest: serde_json::Value = serde_json::from_str(&files["manifest.json"]).unwrap();
    assert!(
        manifest["omissions"]["fileBudget"].as_u64().unwrap()
            + manifest["omissions"]["outputBudget"].as_u64().unwrap()
            > 0
    );
}
