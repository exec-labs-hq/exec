//! List, open and save are scoped to the owned personal chat and re-derived natively every time.
use super::personal_manifest_tests::{artifact, canvas, thread_of, ART, CANVAS};
use super::personal_receipt_tests::{fixture, report, Fixture};
use super::*;
use crate::orchestration::message::ResultSource;
use crate::store::ledger::NewConversationBinding;
use crate::store::orchestration::message_fixture::NOW;
use serde_json::{json, Value};

pub(super) fn target<'a>(
    thread: &'a str,
    id: &'a str,
    claim: Option<&'a PersonalClaim>,
) -> PersonalTarget<'a> {
    PersonalTarget {
        user: "user-1",
        thread,
        resource_id: id,
        claim,
        now_ms: NOW + 1,
    }
}

pub(super) fn list(f: &Fixture, user: &str, thread: &str) -> Result<Value, String> {
    f.tasks
        .list_personal_resources(&f.tree.store, user, thread, NOW + 1, None, 64)
        .map(|list| serde_json::to_value(list).unwrap())
        .map_err(|error| error.code)
}

pub(super) fn open(
    f: &Fixture,
    thread: &str,
    id: &str,
    claim: Option<&PersonalClaim>,
) -> Result<Value, String> {
    f.tasks
        .open_personal_resource(&f.tree.store, &target(thread, id, claim))
        .map(|opened| serde_json::to_value(opened).unwrap())
        .map_err(|error| error.code)
}

pub(super) fn save(
    f: &Fixture,
    thread: &str,
    id: &str,
    claim: &PersonalClaim,
    at: u64,
) -> Result<Value, String> {
    f.tasks
        .save_personal_resource(
            &f.tree.store,
            &target(thread, id, Some(claim)),
            "edited",
            PersonalSaveExpectation {
                modified_at: at,
                sha256: &crate::fs::sha256_hex(b"Done"),
            },
            &|| Ok(()),
        )
        .map(|saved| serde_json::to_value(saved).unwrap())
        .map_err(|error| error.code)
}

pub(super) fn claim_of(item: &Value) -> PersonalClaim {
    PersonalClaim {
        worker_id: item["claim"]["workerId"].as_str().unwrap().into(),
        generation: item["claim"]["generation"].as_i64().unwrap(),
        report_revision: item["claim"]["reportRevision"].as_i64().unwrap(),
    }
}

/// A personal chat with no Run at all: Swarm OFF.
pub(super) fn chat_without_run(f: &Fixture) -> (String, std::path::PathBuf) {
    let thread = uuid::Uuid::new_v4().to_string();
    let created = f
        .tasks
        .create_personal_conversation(
            &f.tree.store,
            NewConversationBinding {
                id: &uuid::Uuid::new_v4().to_string(),
                thread_id: &thread,
                user_id: "user-1",
                title: "Direct",
                title_source: "generated",
                harness_id: "codex",
                selected_model_id: None,
                adapter_version: None,
                transcript_protocol: "v2",
                now: 2,
            },
        )
        .unwrap();
    (thread, created.worktree_path.into())
}

pub(super) fn declared(f: &Fixture) -> (String, Value, PersonalClaim) {
    std::fs::write(f.folder.join("report.md"), "Done").unwrap();
    report(f, ResultSource::Reported, &["report.md"]);
    let thread = thread_of(f);
    let listed = list(f, "user-1", &thread).unwrap();
    let item = listed["resources"][0].clone();
    let claim = claim_of(&item);
    (thread, item, claim)
}

#[test]
fn a_chat_without_a_run_lists_and_opens_its_artifacts_and_canvases() {
    let f = fixture();
    let (thread, folder) = chat_without_run(&f);
    for (root, draft) in [("artifacts", false), (".exec/.drafts/artifacts", true)] {
        let dir = folder.join(root).join("plan");
        std::fs::create_dir_all(&dir).unwrap();
        let id = if draft {
            ART.replace("01", "02")
        } else {
            ART.to_string()
        };
        let manifest = json!({"schema":1,"id":id,"title":"Plan","slug":"plan","entry":"index.html",
            "createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z","currentVersion":1,"files":["index.html"]});
        std::fs::write(dir.join("artifact.json"), manifest.to_string()).unwrap();
    }
    let listed = list(&f, "user-1", &thread).unwrap();
    assert_eq!(listed["access"], "edit");
    assert_eq!(listed["resources"].as_array().unwrap().len(), 2);
    assert!(listed["resources"][0]["claim"].is_null());
    let text = listed.to_string();
    assert!(!text.contains(&folder.to_string_lossy().to_string()));
    let draft_id = listed["resources"][0]["resourceId"].as_str().unwrap();
    let opened = open(&f, &thread, draft_id, None).unwrap();
    assert_eq!(opened["admission"]["type"], "artifact");
    assert_eq!(opened["admission"]["draft"], true);
    assert_eq!(opened["admission"]["slug"], "plan");
    assert_eq!(opened["state"], "draft");
}

#[test]
fn an_unknown_foreign_or_other_chat_id_is_not_found() {
    let f = fixture();
    artifact(&f, "artifacts", "plan", ART, 1);
    canvas(&f, "landing", CANVAS);
    let thread = thread_of(&f);
    assert_eq!(
        open(&f, &thread, ART, None).unwrap()["admission"]["slug"],
        "plan"
    );
    assert_eq!(
        open(&f, &thread, CANVAS, None).unwrap()["admission"]["type"],
        "canvas"
    );
    assert_eq!(
        open(&f, &thread, "art_unknown", None).unwrap_err(),
        "not_found"
    );
    // Another account never sees the chat; another chat never resolves this chat's id.
    assert_eq!(list(&f, "user-2", &thread).unwrap_err(), "not_found");
    assert!(f
        .tasks
        .open_personal_resource(
            &f.tree.store,
            &PersonalTarget {
                user: "user-2",
                ..target(&thread, ART, None)
            }
        )
        .is_err());
    let (other, _) = chat_without_run(&f);
    assert_eq!(open(&f, &other, ART, None).unwrap_err(), "not_found");
    // A project thread id, a made up id and an oversized id are not personal scopes.
    for bad in ["thread-1", "missing", &"x".repeat(200)] {
        assert_eq!(list(&f, "user-1", bad).unwrap_err(), "not_found");
    }
}

#[test]
fn a_declared_file_needs_its_exact_current_claim() {
    let f = fixture();
    let (thread, item, claim) = declared(&f);
    let id = item["resourceId"].as_str().unwrap();
    assert_eq!(item["kind"], "document");
    // Without a claim the same file opens as an ordinary Task file, tied to no worker.
    let plain = open(&f, &thread, id, None).unwrap();
    assert!(plain["claim"].is_null());
    // A worker-declared file the inventory cannot reach (hidden folder) needs its claim.
    std::fs::create_dir_all(f.folder.join("out/.hidden")).unwrap();
    std::fs::write(f.folder.join("out/.hidden/x.md"), "x").unwrap();
    let opened = open(&f, &thread, id, Some(&claim)).unwrap();
    assert_eq!(opened["admission"]["type"], "file");
    assert_eq!(opened["admission"]["content"], "Done");
    assert_eq!(opened["admission"]["readOnly"], false);
    assert_eq!(opened["admission"]["relativePath"], "report.md");
    for stale in [
        PersonalClaim {
            generation: claim.generation + 1,
            ..claim.clone()
        },
        PersonalClaim {
            report_revision: claim.report_revision + 1,
            ..claim.clone()
        },
        PersonalClaim {
            worker_id: "someone-else".into(),
            ..claim.clone()
        },
    ] {
        assert_eq!(
            open(&f, &thread, id, Some(&stale)).unwrap_err(),
            "not_found"
        );
    }
}

#[cfg(unix)]
#[test]
fn a_file_replaced_by_a_link_or_removed_is_no_longer_openable() {
    let f = fixture();
    let (thread, item, claim) = declared(&f);
    let id = item["resourceId"].as_str().unwrap();
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret.md"), "secret").unwrap();
    std::fs::remove_file(f.folder.join("report.md")).unwrap();
    std::os::unix::fs::symlink(outside.path().join("secret.md"), f.folder.join("report.md"))
        .unwrap();
    assert_eq!(
        open(&f, &thread, id, Some(&claim)).unwrap_err(),
        "not_found"
    );
    assert_eq!(save(&f, &thread, id, &claim, 0).unwrap_err(), "not_found");
    assert_eq!(
        std::fs::read_to_string(outside.path().join("secret.md")).unwrap(),
        "secret"
    );
    std::fs::remove_file(f.folder.join("report.md")).unwrap();
    assert_eq!(
        open(&f, &thread, id, Some(&claim)).unwrap_err(),
        "not_found"
    );
}
