//! Personal receipt proof uses the same read composition as daemon list/get.
use super::*;
use crate::orchestration::message::{MessageKind, ResultSource};
use crate::store::ledger::NewConversationBinding;
use crate::store::orchestration::message_fixture::{swarm, Swarm, NOW};
use serde_json::Value;

pub(super) struct Fixture {
    pub(super) tree: Swarm,
    pub(super) tasks: TaskService,
    pub(super) folder: std::path::PathBuf,
    _root: tempfile::TempDir,
}

pub(super) fn fixture() -> Fixture {
    let tree = swarm();
    let root = tempfile::tempdir().unwrap();
    let tasks = TaskService::new(root.path().join("scopes")).unwrap();
    let thread = uuid::Uuid::new_v4().to_string();
    let chat = uuid::Uuid::new_v4().to_string();
    let personal = tasks
        .create_personal_conversation(
            &tree.store,
            NewConversationBinding {
                id: &chat,
                thread_id: &thread,
                user_id: "user-1",
                title: "Personal",
                title_source: "generated",
                harness_id: "codex",
                selected_model_id: None,
                adapter_version: None,
                transcript_protocol: "v2",
                now: 1,
            },
        )
        .unwrap();
    tree.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET thread_id=?1,parent_conversation_id=?2,repository_id=NULL WHERE id=?3",
            rusqlite::params![thread, chat, tree.run_id],
        )
        .unwrap();
    tree.store.lock_connection().unwrap().execute("INSERT INTO orchestration_worker_attempts(
        worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,ended_at_ms)
        VALUES(?1,1,0,'managed','codex','succeeded',0,?2)",rusqlite::params![tree.a.id,NOW]).unwrap();
    Fixture {
        tree,
        tasks,
        folder: personal.worktree_path.into(),
        _root: root,
    }
}

pub(super) fn report(f: &Fixture, source: ResultSource, artifacts: &[&str]) {
    let mut message = f.tree.message(
        &f.tree.a,
        &f.tree.root,
        MessageKind::Result,
        "Work finished",
        "receipt-result",
    );
    let encoded = serde_json::to_string(artifacts).unwrap();
    message.artifacts_json = &encoded;
    message.result_source = Some(source);
    f.tree.send(&message);
}

pub(super) fn worker(f: &Fixture, active: bool) -> Value {
    let run = if active {
        f.tasks
            .read_active_orchestrations(&f.tree.store, "user-1", NOW + 1)
            .unwrap()
            .into_iter()
            .find(|run| run.run_id == f.tree.run_id)
            .unwrap()
    } else {
        let thread: String = f
            .tree
            .store
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT thread_id FROM runs WHERE id=?1",
                [&f.tree.run_id],
                |row| row.get(0),
            )
            .unwrap();
        f.tasks
            .read_orchestration(&f.tree.store, "user-1", &thread, NOW + 1)
            .unwrap()
            .unwrap()
    };
    let value = serde_json::to_value(run).unwrap();
    value["workers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|worker| worker["id"] == f.tree.a.id)
        .unwrap()
        .clone()
}

#[test]
fn personal_receipt_explicit_empty_and_resolved_files_are_ready_on_both_native_reads() {
    for artifacts in [vec![], vec!["report.md", "nested/result.txt"]] {
        let f = fixture();
        std::fs::create_dir_all(f.folder.join("nested")).unwrap();
        std::fs::write(f.folder.join("report.md"), "Done").unwrap();
        std::fs::write(f.folder.join("nested/result.txt"), "Done").unwrap();
        report(&f, ResultSource::Reported, &artifacts);
        for active in [false, true] {
            let value = worker(&f, active);
            assert_eq!(value["personalReceipt"]["status"], "ready");
            assert_eq!(value["personalReceipt"]["source"], "explicit");
            assert_eq!(
                value["personalReceipt"]["resolvedArtifacts"],
                artifacts.len()
            );
            assert_eq!(value["latestReportSource"], "explicit");
            assert!(!value["personalReceipt"]
                .to_string()
                .contains(&f.folder.to_string_lossy().to_string()));
        }
    }
}

#[test]
fn personal_receipt_missing_or_unsafe_artifacts_are_partly_finished() {
    for path in [
        "missing.md",
        "../outside.md",
        "/etc/hosts",
        "nested/../report.md",
        "https://example.com/report.md",
        ".",
    ] {
        let f = fixture();
        report(&f, ResultSource::Reported, &[path]);
        assert_eq!(
            worker(&f, true)["personalReceipt"]["status"],
            "partly_finished",
            "{path}"
        );
    }
}

#[cfg(unix)]
#[test]
fn personal_receipt_refuses_leaf_and_ancestor_symlinks_even_inside_native_scope() {
    for ancestor in [false, true] {
        let f = fixture();
        std::fs::write(f.folder.join("real.md"), "Done").unwrap();
        let path = if ancestor {
            std::fs::create_dir(f.folder.join("real")).unwrap();
            std::fs::write(f.folder.join("real/report.md"), "Done").unwrap();
            std::os::unix::fs::symlink(f.folder.join("real"), f.folder.join("linked")).unwrap();
            "linked/report.md"
        } else {
            std::os::unix::fs::symlink(f.folder.join("real.md"), f.folder.join("linked.md"))
                .unwrap();
            "linked.md"
        };
        report(&f, ResultSource::Reported, &[path]);
        assert_eq!(
            worker(&f, true)["personalReceipt"]["status"],
            "partly_finished"
        );
    }
}

#[test]
fn personal_receipt_fallback_is_never_ready_and_previous_generation_cannot_complete_retry() {
    let f = fixture();
    report(&f, ResultSource::Fallback, &[]);
    assert_eq!(
        worker(&f, true)["personalReceipt"]["status"],
        "finished_without_report"
    );
    assert_eq!(worker(&f, true)["personalReceipt"]["source"], "fallback");
    f.tree.store.lock_connection().unwrap().execute("UPDATE orchestration_messages SET result_source='reported' WHERE run_id=?1 AND kind='result'",[&f.tree.run_id]).unwrap();
    assert_eq!(worker(&f, true)["personalReceipt"]["status"], "ready");
    f.tree
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET current_generation=2 WHERE id=?1",
            [&f.tree.a.id],
        )
        .unwrap();
    f.tree.store.lock_connection().unwrap().execute("INSERT INTO orchestration_worker_attempts(
        worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,ended_at_ms)
        VALUES(?1,2,0,'managed','codex','succeeded',0,?2)",rusqlite::params![f.tree.a.id,NOW]).unwrap();
    assert_eq!(worker(&f, true)["personalReceipt"]["status"], "checking");
}

#[test]
fn personal_receipt_wrong_owner_and_legacy_root_never_resolve_task_artifacts() {
    let f = fixture();
    report(&f, ResultSource::Reported, &[]);
    assert!(f
        .tasks
        .read_active_orchestrations(&f.tree.store, "other-user", NOW)
        .unwrap()
        .is_empty());
    f.tree.store.lock_connection().unwrap().execute("UPDATE conversations SET purpose=NULL WHERE id=(SELECT parent_conversation_id FROM runs WHERE id=?1)",[&f.tree.run_id]).unwrap();
    assert!(worker(&f, true).get("personalReceipt").is_none());
}

#[test]
fn personal_receipt_checks_eight_files_but_never_accepts_an_oversized_declaration() {
    for count in [8, 9] {
        let f = fixture();
        let names = (0..count)
            .map(|i| format!("result-{i}.txt"))
            .collect::<Vec<_>>();
        for name in &names {
            std::fs::write(f.folder.join(name), "Done").unwrap();
        }
        report(
            &f,
            ResultSource::Reported,
            &names.iter().map(String::as_str).collect::<Vec<_>>(),
        );
        assert_eq!(
            worker(&f, true)["personalReceipt"]["status"],
            if count == 8 {
                "ready"
            } else {
                "partly_finished"
            }
        );
    }
}

#[cfg(unix)]
#[test]
fn personal_receipt_unreadable_declared_file_is_partly_finished_until_readable() {
    use std::os::unix::fs::PermissionsExt;
    let f = fixture();
    let path = f.folder.join("report.md");
    std::fs::write(&path, "Done").unwrap();
    let permissions = path.metadata().unwrap().permissions();
    report(&f, ResultSource::Reported, &["report.md"]);
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
    let unreadable = worker(&f, true)["personalReceipt"].clone();
    std::fs::set_permissions(&path, permissions).unwrap();
    assert_eq!(unreadable["status"], "partly_finished");
    assert_eq!(unreadable["resolvedArtifacts"], 0);
    assert_eq!(worker(&f, true)["personalReceipt"]["status"], "ready");
}
