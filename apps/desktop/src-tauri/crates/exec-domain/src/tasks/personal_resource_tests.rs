//! Result resource descriptors: derived, path-free, stable across reports, and resolvable only
//! for the exact owned chat, generation and report revision.
use super::personal_manifest_tests::{artifact, ART};
use super::personal_receipt_tests::{fixture, report, worker, Fixture};
use crate::orchestration::message::{MessageKind, ResultSource};
use serde_json::Value;

fn receipt(f: &Fixture) -> Value {
    worker(f, true)["personalReceipt"].clone()
}

fn report_again(f: &Fixture, artifacts: &[&str], key: &str) {
    let mut message = f
        .tree
        .message(&f.tree.a, &f.tree.root, MessageKind::Result, "Again", key);
    let encoded = serde_json::to_string(artifacts).unwrap();
    message.artifacts_json = &encoded;
    message.result_source = Some(ResultSource::Reported);
    f.tree.send(&message);
}

#[test]
fn declared_files_become_path_free_descriptors_with_stable_ids_across_reports() {
    let f = fixture();
    std::fs::write(f.folder.join("report.md"), "Done").unwrap();
    std::fs::create_dir(f.folder.join("out")).unwrap();
    std::fs::write(f.folder.join("out/data.csv"), "a").unwrap();
    report(
        &f,
        ResultSource::Reported,
        &["./report.md", "report.md", "out/data.csv"],
    );
    let first = receipt(&f);
    let resources = first["resources"].as_array().unwrap();
    assert_eq!(resources.len(), 2, "duplicate normalized paths collapse");
    assert_eq!(resources[0]["kind"], "document");
    assert_eq!(resources[0]["title"], "report.md");
    assert_eq!(resources[0]["state"], "saved");
    assert_eq!(resources[1]["kind"], "file");
    assert_eq!(first["status"], "ready");
    let text = first.to_string();
    assert!(!text.contains(&f.folder.to_string_lossy().to_string()) && !text.contains("out/data"));
    let id = resources[0]["resourceId"].as_str().unwrap().to_string();
    report_again(
        &f,
        &["report.md", "out/data.csv", "extra.txt"],
        "receipt-result-2",
    );
    std::fs::write(f.folder.join("extra.txt"), "x").unwrap();
    let second = receipt(&f);
    assert_ne!(second["reportRevision"], first["reportRevision"]);
    assert_eq!(
        second["resources"][0]["resourceId"], id,
        "identity survives a newer report"
    );
    assert_eq!(second["resources"].as_array().unwrap().len(), 3);
}

#[test]
fn the_same_path_in_another_chat_has_a_different_resource_id() {
    let (a, b) = (fixture(), fixture());
    for f in [&a, &b] {
        std::fs::write(f.folder.join("report.md"), "Done").unwrap();
        report(f, ResultSource::Reported, &["report.md"]);
    }
    assert_ne!(
        receipt(&a)["resources"][0]["resourceId"],
        receipt(&b)["resources"][0]["resourceId"]
    );
}

#[test]
fn missing_results_are_named_safely_and_resolved_ones_stay_listed() {
    let f = fixture();
    std::fs::write(f.folder.join("good.txt"), "ok").unwrap();
    report(
        &f,
        ResultSource::Reported,
        &["good.txt", "gone.txt", "../secret.txt", "/etc/hosts"],
    );
    let value = receipt(&f);
    assert_eq!(value["status"], "partly_finished");
    assert_eq!(value["resources"].as_array().unwrap().len(), 1);
    assert_eq!(
        value["missingArtifacts"],
        serde_json::json!(["gone.txt", "Unavailable file"])
    );
}

#[test]
fn failed_and_fallback_reports_keep_partial_outputs_without_claiming_ready() {
    for fallback in [false, true] {
        let f = fixture();
        std::fs::write(f.folder.join("part.md"), "half").unwrap();
        let source = if fallback {
            ResultSource::Fallback
        } else {
            ResultSource::Reported
        };
        report(&f, source, &["part.md", "never.md"]);
        f.tree
            .store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE orchestration_messages SET outcome='failed' WHERE kind='result'",
                [],
            )
            .unwrap();
        let value = receipt(&f);
        assert_eq!(
            value["resources"].as_array().unwrap().len(),
            1,
            "fallback={fallback}"
        );
        assert_ne!(value["status"], "ready");
        assert_eq!(value["missingArtifacts"], serde_json::json!(["never.md"]));
    }
}

#[test]
fn no_report_means_no_resources_and_legacy_roots_get_no_receipt() {
    let f = fixture();
    std::fs::create_dir(f.folder.join("artifacts")).unwrap();
    artifact(&f, "artifacts", "plan", ART, 1);
    assert!(receipt(&f).get("resources").is_none());
    report(&f, ResultSource::Reported, &[]);
    assert!(
        receipt(&f).get("resources").is_none(),
        "an undeclared manifest is never attributed to a worker"
    );
    f.tree.store.lock_connection().unwrap().execute("UPDATE conversations SET purpose=NULL WHERE id=(SELECT parent_conversation_id FROM runs WHERE id=?1)", [&f.tree.run_id]).unwrap();
    assert!(worker(&f, true).get("personalReceipt").is_none());
}
