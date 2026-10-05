use std::fs;
use std::path::{Path, PathBuf};

use exec_domain::exec::runs::report;
use exec_domain::loops::LoopSlug;
use exec_domain::store::loops::CreateUnscheduledLoop;
use exec_domain::store::runs::LoopRunAdmission;
use exec_domain::store::Store;

use super::write_terminal_run_reports;

const NOW: i64 = 1_700_000_000_000;

fn root() -> PathBuf {
    let root = std::env::temp_dir().join(format!("execd-terminal-report-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    root
}

fn settled_run(root: &Path) -> (Store, String) {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','person@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repository-1','user-1','Exec','local','{}','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'main','{}');",
            root.display(),
            root.display(),
        ))
        .unwrap();
    let goal = store
        .create_unscheduled_loop(&CreateUnscheduledLoop {
            id: "loop-1",
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            slug: &LoopSlug::parse("terminal-report").unwrap(),
            name: "Write final report",
            goal: "Record the durable terminal state.",
            now_ms: NOW,
        })
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE loops SET harness_id='codex'", [])
        .unwrap();
    let LoopRunAdmission::Admitted(run) = store
        .admit_manual_loop_run("user-1", &goal.id, "report-test", NOW + 1)
        .unwrap()
    else {
        panic!("manual Loop Run must be admitted");
    };
    // A report is written beside the work tree, so the Run is given one.
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE runs SET thread_id='thread-1'", [])
        .unwrap();
    let stopped = store
        .stop_loop_run("user-1", &run.id, run.version, NOW + 2)
        .unwrap();
    (store, stopped.id)
}

#[test]
fn terminal_report_write_is_idempotent_after_metadata_is_recorded() {
    let root = root();
    let (store, run_id) = settled_run(&root);

    assert_eq!(write_terminal_run_reports(&store, NOW + 3), 1);
    assert_eq!(write_terminal_run_reports(&store, NOW + 4), 0);

    let relative = report::relative_path("terminal-report", &run_id);
    let body = report::read(&root, &relative).unwrap();
    assert!(body.contains("Status: stopped"));
    let reports: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM run_reports WHERE run_id=?1",
            [&run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(reports, 1);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn a_write_failure_leaves_the_terminal_report_for_safe_replay() {
    let root = root();
    let (store, run_id) = settled_run(&root);
    fs::write(root.join(".exec"), "not a directory").unwrap();

    assert_eq!(write_terminal_run_reports(&store, NOW + 3), 0);
    let reports: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM run_reports WHERE run_id=?1",
            [&run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(reports, 0);

    fs::remove_file(root.join(".exec")).unwrap();
    assert_eq!(write_terminal_run_reports(&store, NOW + 4), 1);
    assert!(report::read(&root, &report::relative_path("terminal-report", &run_id)).is_ok());
    let _ = fs::remove_dir_all(root);
}
