use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::params;

use crate::exec::goal::artifacts::{read_run_report, RunArtifactRef, RunReport};
use crate::exec::goal::reconstruct::{reconstruct, ReconstructedGoal, ReconstructedWorkerLiveness};
use crate::exec::goal::GoalBrief;
use crate::goal::GoalSlug;
use crate::store::goals::{CreateGoal, GoalOrigin, GoalRecord, RunRecord};
use crate::store::orchestration::{
    Admission, AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode, MutationCapability,
};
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
            exec_task_id: None,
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

fn goal_and_run(store: &Store, run_id: &str) -> (GoalRecord, RunRecord) {
    let run = store.run("user-1", run_id).unwrap().unwrap();
    let goal = store.goal("user-1", &run.goal_id).unwrap().unwrap();
    (goal, run)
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

fn reconstructed_goal<'a>(goals: &'a [ReconstructedGoal], slug: &str) -> &'a ReconstructedGoal {
    goals
        .iter()
        .find(|goal| goal.slug == slug)
        .unwrap_or_else(|| panic!("missing reconstructed Goal {slug}"))
}

#[test]
fn store_written_artifacts_reconstruct_after_sqlite_is_deleted() {
    let temporary = TemporaryDirectory::create();
    let database = temporary.0.join("exec.sqlite3");
    let worktree = temporary.0.join("worktree");
    fs::create_dir_all(&worktree).unwrap();
    let store = Store::open(&database).unwrap();
    seed_store(&store, &worktree);

    let unstarted_goal = store
        .create_goal_with_artifacts(&CreateGoal {
            id: "goal-unstarted",
            user_id: "user-1",
            organization_id: "",
            repository_id: "repo-1",
            slug: &GoalSlug::parse("unstarted-goal").unwrap(),
            title: "Keep this definition durable",
            objective: "Retain an unstarted Goal after the database is deleted.",
            origin: GoalOrigin::Plan,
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

    let (active_goal, active_run) = goal_and_run(&store, &active_admission.run_id);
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

    let (terminal_goal, terminal_run) = goal_and_run(&store, &terminal_admission.run_id);
    let terminal_reference =
        RunArtifactRef::new(terminal_goal.slug.clone(), terminal_run.id.clone()).unwrap();
    let RunReport::Available {
        contents: terminal_report,
    } = read_run_report(&worktree, &terminal_reference).unwrap()
    else {
        panic!("terminal report was not written by the Store");
    };
    drop(store);
    delete_sqlite(&database);

    let reconstructed = reconstruct(&worktree).unwrap();
    assert_eq!(reconstructed.len(), 3);

    let unstarted = reconstructed_goal(&reconstructed, unstarted_goal.slug.as_str());
    assert_eq!(unstarted.key.as_deref(), Some(unstarted_goal.key.as_str()));
    assert_eq!(
        unstarted.brief,
        GoalBrief {
            title: unstarted_goal.title.clone(),
            objective: unstarted_goal.objective.clone(),
        }
    );
    assert!(unstarted.runs.is_empty());

    let active = reconstructed_goal(&reconstructed, active_goal.slug.as_str());
    assert_eq!(active.key.as_deref(), Some(active_goal.key.as_str()));
    assert_eq!(
        active.brief,
        GoalBrief {
            title: active_goal.title.clone(),
            objective: active_goal.objective.clone(),
        }
    );
    assert_eq!(active.runs.len(), 1);
    let active_run_on_disk = &active.runs[0];
    assert_eq!(active_run_on_disk.id, active_run.id);
    assert_eq!(active_run_on_disk.attempt_no, Some(active_run.attempt_no));
    assert_eq!(active_run_on_disk.brief, active.brief);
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

    let terminal = reconstructed_goal(&reconstructed, terminal_goal.slug.as_str());
    assert_eq!(terminal.key.as_deref(), Some(terminal_goal.key.as_str()));
    assert_eq!(
        terminal.brief,
        GoalBrief {
            title: terminal_goal.title.clone(),
            objective: terminal_goal.objective.clone(),
        }
    );
    assert_eq!(terminal.runs.len(), 1);
    let terminal_run_on_disk = &terminal.runs[0];
    assert_eq!(terminal_run_on_disk.id, terminal_run.id);
    assert_eq!(
        terminal_run_on_disk.attempt_no,
        Some(terminal_run.attempt_no)
    );
    assert_eq!(terminal_run_on_disk.brief, terminal.brief);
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
