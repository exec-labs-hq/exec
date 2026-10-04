//! A Plan-mode Run provisions the committed plan folder for its Goal.

use std::fs;
use std::path::Path;

use crate::exec::plan::{derive_lane, PlanDocument, PlanStatus};
use crate::store::orchestration::ControlRunRequest;
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

fn store_in(worktree: &Path) -> Store {
    let store = Store::open_in_memory().expect("in-memory store");
    let path = worktree.to_str().expect("utf-8 path");
    store
        .lock_connection()
        .expect("store connection")
        .execute_batch(&format!(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','person@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','{path}','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','Plan',1,1,1,'main','{path}');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('conversation-1','thread-1','user-1','Plan','codex','generated',1,1);"
        ))
        .expect("fixture rows");
    store
}

fn control_run(store: &Store, objective: &str) -> String {
    store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective,
            now_ms: NOW,
        })
        .expect("control root")
        .run_id
}

#[test]
fn plan_mode_provisions_a_valid_drafting_plan_for_the_goal_key() {
    let worktree = tempfile::tempdir().unwrap();
    let store = store_in(worktree.path());
    let run_id = control_run(&store, "Make the websocket port follow the dev server port");

    assert_eq!(
        store.run_planning_directory("user-1", &run_id).unwrap(),
        None
    );
    assert!(!store
        .conversation_has_run_planning("user-1", "conversation-1")
        .unwrap());

    let artifacts = store
        .provision_run_planning(
            "user-1",
            &run_id,
            "Make the websocket port follow the dev server.",
        )
        .unwrap();

    let folder = Path::new(&artifacts.directory)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap()
        .to_string();
    assert!(
        folder.starts_with("EXE-1-make-the-websocket-port"),
        "{folder}"
    );
    assert!(artifacts
        .directory
        .ends_with(&format!(".exec/plans/{folder}")));
    let text = fs::read_to_string(Path::new(&artifacts.directory).join("plan.md")).unwrap();
    let parsed = PlanDocument::parse(&folder, "plan.md", &text);
    assert_eq!(derive_lane(&parsed), (PlanStatus::Drafting, None));

    assert_eq!(
        store.run_planning_directory("user-1", &run_id).unwrap(),
        Some(artifacts)
    );
    assert!(store
        .conversation_has_run_planning("user-1", "conversation-1")
        .unwrap());
}

#[test]
fn provisioning_again_keeps_what_the_agent_wrote() {
    let worktree = tempfile::tempdir().unwrap();
    let store = store_in(worktree.path());
    let run_id = control_run(&store, "Add a device flow");
    let first = store
        .provision_run_planning("user-1", &run_id, "Add a device flow.")
        .unwrap();
    fs::write(
        Path::new(&first.directory).join("plan.md"),
        "# Agent plan\n",
    )
    .unwrap();

    let second = store
        .provision_run_planning("user-1", &run_id, "Add a device flow.")
        .unwrap();

    assert_eq!(first, second);
    assert_eq!(
        fs::read_to_string(Path::new(&second.directory).join("plan.md")).unwrap(),
        "# Agent plan\n"
    );
}

#[test]
fn no_run_planning_folder_is_created_for_an_ordinary_chat() {
    let worktree = tempfile::tempdir().unwrap();
    let store = store_in(worktree.path());
    let run_id = control_run(&store, "Just a chat");

    assert_eq!(
        store.run_planning_directory("user-1", &run_id).unwrap(),
        None
    );
    assert!(!worktree.path().join(".exec/plans").exists());
}

fn reserved_folder(store: &Store) -> Option<String> {
    store
        .lock_connection()
        .unwrap()
        .query_row("SELECT plan_folder FROM goals", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn the_folder_is_reserved_once_and_survives_a_renamed_goal() {
    let worktree = tempfile::tempdir().unwrap();
    let store = store_in(worktree.path());
    let run_id = control_run(&store, "Add a device flow");
    let first = store
        .provision_run_planning("user-1", &run_id, "Add a device flow.")
        .unwrap();
    let folder = reserved_folder(&store).expect("reserved");
    assert!(first.directory.ends_with(&folder));

    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE goals SET title='A completely new title'", [])
        .unwrap();
    let second = store
        .provision_run_planning("user-1", &run_id, "Add a device flow.")
        .unwrap();

    assert_eq!(first, second);
    assert_eq!(reserved_folder(&store), Some(folder));
    assert_eq!(
        fs::read_dir(worktree.path().join(".exec/plans"))
            .unwrap()
            .count(),
        1
    );
}

#[test]
fn another_persons_folder_with_the_same_key_is_never_adopted() {
    let worktree = tempfile::tempdir().unwrap();
    let store = store_in(worktree.path());
    let run_id = control_run(&store, "Add a device flow");
    // A teammate's committed plan that happens to use EXE-1 and the same title.
    let theirs = worktree.path().join(".exec/plans/EXE-1-add-a-device-flow");
    fs::create_dir_all(&theirs).unwrap();
    fs::write(theirs.join("plan.md"), "their plan\n").unwrap();
    fs::write(theirs.join("request.md"), "their request\n").unwrap();

    // An ordinary chat of this Goal is not mistaken for a Plan-mode chat.
    assert_eq!(
        store.run_planning_directory("user-1", &run_id).unwrap(),
        None
    );

    let ours = store
        .provision_run_planning("user-1", &run_id, "Add a device flow.")
        .unwrap();

    assert!(
        ours.directory.ends_with("EXE-1-add-a-device-flow-2"),
        "{}",
        ours.directory
    );
    assert_eq!(
        fs::read_to_string(theirs.join("plan.md")).unwrap(),
        "their plan\n"
    );
}

#[test]
fn a_tampered_reserved_folder_is_refused_not_followed() {
    let worktree = tempfile::tempdir().unwrap();
    let store = store_in(worktree.path());
    let run_id = control_run(&store, "Add a device flow");
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE goals SET plan_folder='EXE-99-not-this-goal'", [])
        .unwrap();

    assert!(store
        .provision_run_planning("user-1", &run_id, "Request.")
        .is_err());
    assert!(store.run_planning_directory("user-1", &run_id).is_err());
    assert!(!worktree.path().join(".exec/plans").exists());
}

#[test]
fn a_new_goal_key_starts_above_plans_already_in_the_checkout() {
    let worktree = tempfile::tempdir().unwrap();
    fs::create_dir_all(
        worktree
            .path()
            .join(".exec/plans/EXE-9-pulled-from-a-teammate"),
    )
    .unwrap();
    let store = store_in(worktree.path());

    let run_id = control_run(&store, "Add a device flow");
    let key: String = store
        .lock_connection()
        .unwrap()
        .query_row("SELECT key FROM goals", [], |row| row.get(0))
        .unwrap();
    let ours = store
        .provision_run_planning("user-1", &run_id, "Request.")
        .unwrap();

    assert_eq!(key, "EXE-10");
    assert!(
        ours.directory.ends_with("EXE-10-add-a-device-flow"),
        "{}",
        ours.directory
    );
}
