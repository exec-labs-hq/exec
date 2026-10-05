use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::params;

use crate::exec::loops::reconstruct::{
    reconstruct, reconstruct_standalone_runs, ReconstructedRun, ReconstructedWorkerLiveness,
};
use crate::exec::loops::LoopBrief;
use crate::exec::runs::artifacts::{read_run_report, RunArtifactRef, RunReport};
use crate::loops::{title_from_objective, LoopSlug};
use crate::store::loops::CreateUnscheduledLoop;
use crate::store::orchestration::{
    Admission, AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode, MutationCapability,
};
use crate::store::runs::RunRecord;
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

struct TemporaryDirectory(PathBuf);

impl TemporaryDirectory {
    fn create() -> Self {
        let path =
            std::env::temp_dir().join(format!("exec-store-reconstruct-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TemporaryDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn seed_store(store: &Store, worktree: &Path) {
    let connection = store.lock_connection().unwrap();
    connection
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','person@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
             VALUES('repo-1','user-1','Exec','local','/repo','main',1,1);",
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO threads(
               id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
             ) VALUES('thread-1','repo-1','user-1','Durability',?1,?1,?1,'main',?2)",
            params![NOW, worktree.display().to_string()],
        )
        .unwrap();
    for parent in ["parent-active", "parent-terminal"] {
        connection
            .execute(
                "INSERT INTO conversations(
                   id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at
                 ) VALUES(?1,'thread-1','user-1','Parent','codex','generated','ready',?2,?2)",
                params![parent, NOW],
            )
            .unwrap();
    }
}

fn admit(store: &Store, parent_conversation_id: &str, task: &str) -> Admission {
    let outcome = store
        .admit_worker(&AdmitWorker {
            user_id: "user-1",
            thread_id: "thread-1",
            parent_conversation_id,
            role_id: "builtin_investigator",
            role_name: "Investigator",
            mutation_capability: MutationCapability::ReadOnly,
            planner_capability: false,
            candidate_position: 0,
            interface_mode: InterfaceMode::Managed,
            harness_id: "codex",
            model_id: None,
            model_effort: None,
            title: "Durability worker",
            task,
            delegation_receipt_id: None,
            limits: AdmissionLimits {
                max_active_workers: 4,
                max_active_mutation_workers: 1,
                delegation_enabled: true,
            },
            now_ms: NOW,
        })
        .unwrap();
    match outcome {
        AdmissionOutcome::Admitted(admission) => admission,
        AdmissionOutcome::Refused(refusal) => panic!("unexpected refusal: {}", refusal.code()),
    }
}

fn run_of(store: &Store, run_id: &str) -> RunRecord {
    let run = store.run("user-1", run_id).unwrap().unwrap();
    assert_eq!(run.loop_id, None, "a chat Run belongs to no Loop");
    run
}

fn close_and_replace_parent(store: &Store, run: &RunRecord) {
    let connection = store.lock_connection().unwrap();
    connection
        .execute(
            "UPDATE conversations SET state='closed' WHERE id=?1",
            params![run.parent_conversation_id.as_deref().unwrap()],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO conversations(
               id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at
             ) VALUES('replacement-active','thread-1','user-1','Replacement','codex','generated','ready',?1,?1)",
            params![NOW + 1],
        )
        .unwrap();
    drop(connection);
    store
        .reseat_run_parent(
            "user-1",
            &run.id,
            run.parent_conversation_id.as_deref().unwrap(),
            "replacement-active",
            NOW + 1,
        )
        .unwrap()
        .expect("closed parent must be re-seat eligible");
    store.append_reseat_run_journal("user-1", &run.id).unwrap();
}

fn delete_sqlite(database: &Path) {
    for path in [
        database.to_path_buf(),
        PathBuf::from(format!("{}-wal", database.display())),
        PathBuf::from(format!("{}-shm", database.display())),
    ] {
        match fs::remove_file(path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => panic!("could not remove SQLite state: {error}"),
        }
    }
}

fn standalone_run<'a>(runs: &'a [ReconstructedRun], id: &str) -> &'a ReconstructedRun {
    runs.iter()
        .find(|run| run.id == id)
        .unwrap_or_else(|| panic!("missing reconstructed Run {id}"))
}

fn run_brief(objective: &str) -> LoopBrief {
    LoopBrief {
        title: title_from_objective(objective).unwrap(),
        objective: objective.to_owned(),
    }
}

#[test]
fn store_written_artifacts_reconstruct_after_sqlite_is_deleted() {
    let temporary = TemporaryDirectory::create();
    let database = temporary.0.join("exec.sqlite3");
    let worktree = temporary.0.join("worktree");
    fs::create_dir_all(&worktree).unwrap();
    let store = Store::open(&database).unwrap();
    seed_store(&store, &worktree);

    let unstarted_loop = store
        .create_unscheduled_loop_with_artifacts(&CreateUnscheduledLoop {
            id: "loop-unstarted",
            user_id: "user-1",
            organization_id: "",
            repository_id: "repo-1",
            slug: &LoopSlug::parse("unstarted-goal").unwrap(),
            name: "Keep this definition durable",
            goal: "Retain an unstarted Loop after the database is deleted.",
            now_ms: NOW,
        })
        .unwrap();
    let active_admission = admit(&store, "parent-active", "Keep the active Run durable.");
    let terminal_admission = admit(
        &store,
        "parent-terminal",
        "Write a final report for the terminal Run.",
    );
    store
        .materialize_run_artifacts("user-1", &active_admission.run_id)
        .unwrap();
    store
        .materialize_run_artifacts("user-1", &terminal_admission.run_id)
        .unwrap();

    let active_run = run_of(&store, &active_admission.run_id);
    close_and_replace_parent(&store, &active_run);

    assert!(store
        .settle_worker_attempt(
            &terminal_admission.worker_id,
            terminal_admission.generation,
            "succeeded",
            None,
            NOW + 2,
        )
        .unwrap());
    assert!(store
        .acknowledge_run("user-1", &terminal_admission.run_id, NOW + 3)
        .unwrap());
    store
        .materialize_run_artifacts("user-1", &terminal_admission.run_id)
        .unwrap();
    assert_eq!(store.write_terminal_run_reports(NOW + 4), 1);

    let terminal_run = run_of(&store, &terminal_admission.run_id);
    let terminal_reference = RunArtifactRef::standalone(terminal_run.id.clone()).unwrap();
    let RunReport::Available {
        contents: terminal_report,
    } = read_run_report(&worktree, &terminal_reference).unwrap()
    else {
        panic!("terminal report was not written by the Store");
    };
    drop(store);
    delete_sqlite(&database);

    let reconstructed = reconstruct(&worktree).unwrap();
    assert_eq!(
        reconstructed.len(),
        1,
        "only the Loop has a directory under loops"
    );
    let unstarted = &reconstructed[0];
    assert_eq!(unstarted.slug, unstarted_loop.slug.as_str());
    assert_eq!(
        unstarted.brief,
        LoopBrief {
            title: unstarted_loop.name.clone(),
            objective: unstarted_loop.goal.clone(),
        }
    );
    assert!(unstarted.runs.is_empty());

    let standalone = reconstruct_standalone_runs(&worktree).unwrap();
    assert_eq!(standalone.len(), 2);

    let active_run_on_disk = standalone_run(&standalone, &active_run.id);
    assert_eq!(active_run_on_disk.attempt_no, Some(active_run.attempt_no));
    assert_eq!(
        active_run_on_disk.brief,
        run_brief("Keep the active Run durable.")
    );
    assert_eq!(active_run_on_disk.state.phase, "running");
    assert_eq!(
        active_run_on_disk.state.task_workers,
        BTreeMap::from([(active_admission.worker_id.clone(), "starting".to_string())])
    );
    assert_eq!(active_run_on_disk.journal.len(), 1);
    assert_eq!(active_run_on_disk.journal[0].kind, "reseat");
    assert_eq!(
        active_run_on_disk.worker_liveness,
        ReconstructedWorkerLiveness::Unavailable
    );

    let terminal_run_on_disk = standalone_run(&standalone, &terminal_run.id);
    assert_eq!(
        terminal_run_on_disk.attempt_no,
        Some(terminal_run.attempt_no)
    );
    assert_eq!(
        terminal_run_on_disk.brief,
        run_brief("Write a final report for the terminal Run.")
    );
    assert_eq!(terminal_run_on_disk.state.phase, "settled");
    assert_eq!(
        terminal_run_on_disk.state.task_workers,
        BTreeMap::from([(terminal_admission.worker_id, "completed".to_string())])
    );
    assert_eq!(
        terminal_run_on_disk.report.as_deref(),
        Some(terminal_report.as_str())
    );
    assert_eq!(
        terminal_run_on_disk.worker_liveness,
        ReconstructedWorkerLiveness::Unavailable
    );
}
