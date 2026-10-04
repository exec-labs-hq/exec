//! The plan lifecycle end to end, with the real driver and the real operations.
//!
//! Provision a plan the way Plan mode does, then move it through every status
//! with the Python driver, and read the board after each step. This is the
//! backend half of acceptance criteria AC1 to AC6.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime};

use exec_domain::orchestration::skills::publish_planning_skill;
use exec_domain::store::orchestration::ControlRunRequest;
use exec_domain::VerifiedPrincipal;

use crate::dispatch::RequestContext;

const BODY: &str = "\n# Plan: Websocket port\n\n## Outcome\n\nThe dev server and the websocket read one port, so a change in one place moves both.\n\n## Evidence\n\nTwo modules each hardcode a port today and drift apart.\n\n## Ordered changes\n\n1. Add one config module. Proof: unit test.\n\n## Validation\n\n- Run the port tests and the e2e suite.\n\n## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n- [ ] C1 Add the config module\n- [ ] C2 Point both servers at it\n";

/// A repository checkout, a separate agent worktree with a provisioned plan,
/// and a daemon. Fields drop in order, so the daemon releases its files
/// before the temporary directory is removed.
struct Lab {
    daemon: crate::boot::Daemon,
    _guard: tempfile::TempDir,
    repository: PathBuf,
    worktree: PathBuf,
    directory: PathBuf,
    /// The provisioned plan folder name, `EXE-1-<slug>`.
    folder: String,
}

fn context() -> RequestContext {
    RequestContext {
        principal: VerifiedPrincipal {
            user_id: "user-1".to_string(),
            organization_id: None,
            organization_role: None,
        },
        subscriber_id: "test-subscriber".to_string(),
        delegated_actor: None,
    }
}

fn checkout(path: PathBuf) -> PathBuf {
    fs::create_dir_all(path.join(".git")).unwrap();
    fs::canonicalize(path).unwrap()
}

fn lab() -> Lab {
    let guard = tempfile::tempdir().unwrap();
    let repository = checkout(guard.path().join("repository"));
    let worktree = checkout(guard.path().join("worktree-a"));
    let daemon = crate::boot::boot(&guard.path().join("data")).unwrap();
    daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','{repository}','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','Plan',1,1,1,'feature/a','{worktree}');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('conversation-1','thread-1','user-1','Plan','pi','generated',1,1);",
            repository = repository.display(),
            worktree = worktree.display(),
        ))
        .unwrap();
    let run = daemon
        .services
        .store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Websocket port follows the dev server port",
            now_ms: 1_700_000_000_000,
        })
        .unwrap();
    let artifacts = daemon
        .services
        .store
        .provision_run_planning(
            "user-1",
            &run.run_id,
            "Make the websocket port follow the dev server.",
        )
        .unwrap();
    publish_planning_skill(&worktree).unwrap();
    let folder = artifacts.directory.rsplit('/').next().unwrap().to_string();
    Lab {
        daemon,
        _guard: guard,
        repository,
        worktree,
        directory: PathBuf::from(artifacts.directory),
        folder,
    }
}

impl Lab {
    fn driver(&self, args: &[&str]) -> Result<String, String> {
        let output = Command::new("python3")
            .arg(
                self.worktree
                    .join(".agents/skills/exec-planning/planning-driver.py"),
            )
            .args(args)
            .current_dir(&self.worktree)
            .env("EXEC_PLANNING_DIR", &self.directory)
            .output()
            .unwrap();
        let text = |bytes: Vec<u8>| String::from_utf8(bytes).unwrap();
        if output.status.success() {
            Ok(text(output.stdout))
        } else {
            Err(text(output.stderr))
        }
    }

    fn card(&self) -> serde_json::Value {
        let board = super::dispatch(
            &self.daemon.services,
            &context(),
            "plan_board_list",
            serde_json::json!({"repository_id": "repo-1"}),
        )
        .unwrap();
        for hidden in [&self.repository, &self.worktree] {
            assert!(!board.to_string().contains(hidden.to_str().unwrap()));
        }
        assert_eq!(
            board["items"].as_array().unwrap().len(),
            1,
            "one card per plan folder"
        );
        board["items"][0].clone()
    }

    fn edit_plan(&self, from: &str, to: &str) {
        edit(&self.directory.join("plan.md"), from, to);
    }
}

fn edit(path: &Path, from: &str, to: &str) {
    let text = fs::read_to_string(path).unwrap();
    assert!(text.contains(from), "{from}");
    fs::write(path, text.replacen(from, to, 1)).unwrap();
}

fn fill_in_the_plan(lab: &Lab) {
    let path = lab.directory.join("plan.md");
    let text = fs::read_to_string(&path).unwrap();
    let header: Vec<&str> = text.lines().take(11).collect();
    fs::write(path, format!("{}\n{BODY}", header.join("\n"))).unwrap();
}

#[test]
fn a_plan_moves_from_drafting_to_done_through_the_driver_and_a_hand_edit() {
    let lab = lab();

    // AC1: Plan mode created a valid drafting plan and its card.
    let card = lab.card();
    assert_eq!(
        (card["lane"].as_str(), card["kind"].as_str()),
        (Some("drafting"), Some("feature"))
    );
    assert!(card["folder"]
        .as_str()
        .unwrap()
        .starts_with("EXE-1-websocket-port"));
    assert_eq!(card["thread_id"], "thread-1");
    assert!(lab
        .driver(&["validate"])
        .unwrap_err()
        .contains("template placeholders"));
    assert!(lab.driver(&["set-status", "plan", "planned"]).is_err());
    assert_eq!(lab.card()["lane"], "drafting");

    // AC2: planned succeeds only on a valid plan, and the card follows.
    fill_in_the_plan(&lab);
    lab.driver(&["validate"]).unwrap();
    lab.driver(&["set-status", "plan", "planned"]).unwrap();
    assert_eq!(lab.card()["lane"], "planned");

    // AC4: building is refused until plan.md is approved.
    assert!(lab
        .driver(&["set-status", "plan", "building"])
        .unwrap_err()
        .contains("not approved"));
    assert_eq!(lab.card()["lane"], "planned");

    // AC3: a person approves by editing the file, and the next read moves the card.
    lab.edit_plan("status: planned", "status: approved");
    assert_eq!(lab.card()["lane"], "approved");

    lab.driver(&["set-status", "plan", "building"]).unwrap();
    assert_eq!(lab.card()["lane"], "building");
    lab.driver(&["checklist", "plan", "done", "C1"]).unwrap();
    let card = lab.card();
    assert_eq!(
        (
            card["checklist_done"].as_u64(),
            card["checklist_total"].as_u64()
        ),
        (Some(1), Some(2))
    );

    // AC5: done is refused while any item is unchecked.
    assert!(lab
        .driver(&["set-status", "plan", "done"])
        .unwrap_err()
        .contains("C2"));
    assert_eq!(lab.card()["lane"], "building");
    lab.driver(&["checklist", "plan", "done", "C2"]).unwrap();
    lab.driver(&["set-status", "plan", "done"]).unwrap();
    assert_eq!(lab.card()["lane"], "done");

    // Any status can return to drafting.
    lab.driver(&["set-status", "plan", "drafting"]).unwrap();
    assert_eq!(lab.card()["lane"], "drafting");
}

#[test]
fn a_hand_broken_header_keeps_the_card_in_drafting_with_a_reason() {
    let lab = lab();
    fill_in_the_plan(&lab);
    lab.driver(&["set-status", "plan", "planned"]).unwrap();

    lab.edit_plan("status: planned", "status: shipped");

    let card = lab.card();
    assert_eq!(card["lane"], "drafting");
    assert!(card["invalid_reason"].as_str().unwrap().contains("status"));
    assert_eq!(card["title"], card["folder"]);
}

#[test]
fn the_same_folder_in_another_checkout_is_still_one_card() {
    let lab = lab();
    fill_in_the_plan(&lab);
    lab.driver(&["set-status", "plan", "planned"]).unwrap();

    // The repository checkout later holds an edited copy of the same plan.
    let copy = lab.repository.join(".exec/plans").join(&lab.folder);
    copy_dir(&lab.directory, &copy);
    edit(&copy.join("plan.md"), "status: planned", "status: building");

    let card = lab.card();

    assert_eq!(card["lane"], "building");
    assert_eq!(card["thread_id"], "thread-1");
    assert!(!card.to_string().contains("feature/a"));
}

#[test]
fn a_person_approves_the_copy_the_board_opens_and_the_agent_sees_it() {
    let lab = lab();
    fill_in_the_plan(&lab);
    lab.driver(&["set-status", "plan", "planned"]).unwrap();
    // An older merged copy sits in the repository checkout.
    let stale = lab.repository.join(".exec/plans").join(&lab.folder);
    copy_dir(&lab.directory, &stale);
    fs::File::options()
        .write(true)
        .open(stale.join("plan.md"))
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(3600))
        .unwrap();

    // "Open in editor" opens the copy the board shows in the chat whose
    // worktree holds it: the agent's own copy, in the agent's own chat.
    assert_eq!(lab.card()["workspace_thread_id"], "thread-1");
    let opened = lab.directory.join("plan.md");
    edit(&opened, "status: planned", "status: approved");

    assert_eq!(lab.card()["lane"], "approved");
    lab.driver(&["set-status", "plan", "building"]).unwrap();
    assert_eq!(lab.card()["lane"], "building");
}

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
    }
}
