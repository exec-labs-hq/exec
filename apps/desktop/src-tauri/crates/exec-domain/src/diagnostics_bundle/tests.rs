use std::collections::BTreeMap;
use std::io::Read;

use super::*;

pub(super) fn build() -> BuildInfo {
    BuildInfo {
        app_version: "0.1.0".into(),
        commit_sha: "abc".into(),
        channel: "packaged".into(),
        os: "macos".into(),
        os_version: "15".into(),
        arch: "aarch64".into(),
    }
}

pub(super) fn read_zip(bytes: Vec<u8>) -> BTreeMap<String, String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    (0..archive.len())
        .map(|i| {
            let mut file = archive.by_index(i).unwrap();
            let mut text = String::new();
            file.read_to_string(&mut text).unwrap();
            (file.name().unwrap().into_owned(), text)
        })
        .collect()
}

#[test]
fn bundle_holds_a_manifest_and_redacted_evidence() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("logs")).unwrap();
    std::fs::write(
        dir.path().join("logs/exec-app.2026-12-05.log"),
        record("boom token=abc"),
    )
    .unwrap();
    let env = [
        ("EXEC_LOG".into(), "DEBUG".into()),
        ("EXEC_API_KEY".into(), "mock-value".into()),
        ("HOME".into(), "/Users/jane".into()),
    ];
    let report = build_report(
        &build(),
        Flags {
            oss_mode: true,
            usage_data_enabled: false,
        },
        &Sources {
            log_dir: Some(dir.path().canonicalize().unwrap().join("logs")),
            ..Sources::default()
        },
        env,
        Utc::now(),
    )
    .unwrap();
    let files = read_zip(report.zip);
    assert!(!files["logs/01.jsonl"].contains("abc"));
    let manifest: serde_json::Value = serde_json::from_str(&files["manifest.json"]).unwrap();
    assert_eq!(manifest["env"]["execLog"], "debug");
    assert_eq!(manifest["env"]["otherExecCount"], 1);
    assert!(manifest["env"].get("HOME").is_none());
    assert_eq!(manifest["flags"]["ossMode"], true);
    assert_eq!(manifest["files"][0]["path"], "logs/01.jsonl");
}

#[test]
fn an_empty_machine_still_produces_a_valid_bundle() {
    let report = build_report(
        &build(),
        Flags {
            oss_mode: false,
            usage_data_enabled: true,
        },
        &Sources::default(),
        [],
        Utc::now(),
    )
    .unwrap();
    assert_eq!(
        read_zip(report.zip).keys().collect::<Vec<_>>(),
        ["manifest.json"]
    );
}

pub(super) fn record(message: &str) -> String {
    serde_json::json!({"time":"2026-12-05T10:00:00Z","level":"WARN","service":"app","msg":message})
        .to_string()
        + "\n"
}
