//! A worker racing in an isolated worktree is granted that worktree and never the chat's.

use std::fs;
use std::path::{Path, PathBuf};

use exec_domain::store::orchestration::ControlRunRequest;
use serde_json::json;

use super::studio::{authorize, native};
use super::{context, Seeded};

/// A worker `w_iso` of the chat in `thread-1`, in the isolated worktree `path`, speaking from `conv-iso`.
fn isolated_worker(fixture: &Seeded, path: &Path) {
    let store = &fixture.daemon.services.store;
    let connection = store.lock_connection().unwrap();
    connection
        .execute_batch(
            "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('conv-root','thread-1','user-1','Root','codex','generated',1,1),
                     ('conv-iso','thread-1','user-1','Iso','codex','generated',1,1),
                     ('conv-plain','thread-1','user-1','Plain','codex','generated',1,1);",
        )
        .unwrap();
    drop(connection);
    let control = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conv-root",
            objective: "Race.",
            now_ms: 1,
        })
        .unwrap();
    let connection = store.lock_connection().unwrap();
    for (id, name, isolated, conversation) in [
        ("w_iso", "iso", true, "conv-iso"),
        ("w_plain", "plain", false, "conv-plain"),
    ] {
        let (mode, worktree_id, worktree_path) = if isolated {
            (
                "worktree",
                format!("'wt_{id}'"),
                format!("'{}'", path.display()),
            )
        } else {
            ("shared", "NULL".to_string(), "NULL".to_string())
        };
        connection
            .execute_batch(&format!(
                "INSERT INTO orchestration_workers(
                   id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,
                   current_generation,created_at_ms,updated_at_ms,parent_worker_id,role,name,path,
                   isolation,child_worktree_id,child_worktree_path
                 ) VALUES('{id}','{run}','r','R',0,'mutating','T','t','active',1,1,1,'{parent}','worker',
                          '{name}','/root/{name}','{mode}',{worktree_id},{worktree_path});
                 INSERT INTO orchestration_worker_attempts(
                   worker_id,generation,candidate_position,interface_mode,harness_id,
                   child_conversation_id,state,may_have_mutated,started_at_ms)
                 VALUES('{id}',1,0,'managed','codex','{conversation}','running',0,1);",
                run = control.run_id,
                parent = control.worker_id,
            ))
            .unwrap();
    }
}

fn worktree_in(fixture: &Seeded) -> PathBuf {
    let path = fixture
        .daemon
        .services
        .visible_roots
        .worktrees
        .join(".rsi/run_1/w_iso");
    fs::create_dir_all(&path).unwrap();
    path.canonicalize().unwrap()
}

fn ask(fixture: &Seeded, conversation: Option<&str>) -> serde_json::Value {
    let payload = match conversation {
        Some(id) => json!({ "thread_id": "thread-1", "conversation_id": id }),
        None => json!({ "thread_id": "thread-1" }),
    };
    authorize(fixture, &context("user-1"), payload).unwrap()
}

#[test]
fn an_isolated_worker_is_granted_its_own_worktree_and_its_drafts() {
    let fixture = native();
    let path = worktree_in(&fixture);
    isolated_worker(&fixture, &path);

    let grant = ask(&fixture, Some("conv-iso"));

    assert_eq!(grant["worktree_path"], json!(path));
    assert_eq!(
        grant["roots"],
        json!([path]),
        "its drafts are listed once they exist"
    );
    assert_eq!(grant["account_epoch"], 1);
    let drafts = exec_domain::paths::drafts_path_for_worktree(&path).unwrap();
    fs::create_dir_all(&drafts).unwrap();
    let with_drafts = ask(&fixture, Some("conv-iso"));
    assert_eq!(
        with_drafts["roots"],
        json!([path, drafts.canonicalize().unwrap()])
    );
}

#[test]
fn everyone_else_still_gets_the_chats_worktree() {
    let fixture = native();
    let path = worktree_in(&fixture);
    isolated_worker(&fixture, &path);
    let chat = fixture
        ._guard
        .path()
        .canonicalize()
        .unwrap()
        .join("worktree");

    for conversation in [
        None,
        Some("conv-plain"),
        Some("conv-root"),
        Some("conv-nobody"),
    ] {
        let grant = ask(&fixture, conversation);
        assert_eq!(grant["worktree_path"], json!(chat), "{conversation:?}");
        assert_eq!(grant["roots"], json!([chat]));
    }
}

#[test]
fn a_worktree_outside_the_daemons_isolated_folder_is_never_granted() {
    let fixture = native();
    let elsewhere = fixture
        ._guard
        .path()
        .canonicalize()
        .unwrap()
        .join("elsewhere");
    fs::create_dir_all(&elsewhere).unwrap();
    isolated_worker(&fixture, &elsewhere);
    let grant = authorize(
        &fixture,
        &context("user-1"),
        json!({ "thread_id": "thread-1", "conversation_id": "conv-iso" }),
    );

    assert_eq!(
        grant,
        Err("internal".into()),
        "an invalid isolation record must refuse the entire grant"
    );
}

#[test]
fn a_conversation_id_must_be_a_plain_identifier() {
    let fixture = native();
    for bad in [json!(""), json!("  "), json!("x".repeat(129)), json!(7)] {
        let result = authorize(
            &fixture,
            &context("user-1"),
            json!({ "thread_id": "thread-1", "conversation_id": bad }),
        );
        assert_eq!(result, Err("invalid_request".into()));
    }
}
