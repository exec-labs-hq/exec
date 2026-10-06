//! Real Plan Board and filesystem proof for attaching a Loop's existing Plan.

use crate::auth_session::{AccountError, AccountLease, AuthSessionPort};
use crate::store::plans::board_tests::{fixture, Fixture};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

struct Account {
    user: &'static str,
    change_at: usize,
    reads: AtomicUsize,
}
impl Account {
    fn current() -> Self {
        Self {
            user: "user-1",
            change_at: usize::MAX,
            reads: AtomicUsize::new(0),
        }
    }
    fn switched() -> Self {
        Self {
            change_at: 1,
            ..Self::current()
        }
    }
}
impl AuthSessionPort for Account {
    fn current_account(&self) -> Result<Option<AccountLease>, AccountError> {
        let read = self.reads.fetch_add(1, Ordering::SeqCst);
        Ok(Some(AccountLease {
            user_id: self.user.into(),
            epoch: if read >= self.change_at { 8 } else { 7 },
        }))
    }
}
struct World {
    source: Fixture,
    target: tempfile::TempDir,
    folder: String,
}
impl World {
    fn new() -> Self {
        let source = fixture();
        let target = tempfile::tempdir().unwrap();
        source.store.lock_connection().unwrap().execute(
            "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('loop-thread','repo-1','user-1','Loop',1,1,1,'loop',?1)",
            [target.path().to_str().unwrap()],
        ).unwrap();
        let artifacts = source
            .store
            .provision_plan_for_chat("user-1", "thread-1", "conversation-1", "Keep build green.")
            .unwrap();
        let folder = Path::new(&artifacts.directory)
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        source
            .store
            .validate_loop_plan("user-1", "repo-1", &folder)
            .unwrap();
        Self {
            source,
            target,
            folder,
        }
    }
    fn attach(&self, account: &dyn AuthSessionPort) -> Result<(), String> {
        self.source
            .store
            .attach_loop_plan("user-1", "loop-thread", &self.folder, account)
    }
    fn source_file(&self) -> PathBuf {
        self.source
            .worktree
            .path()
            .join(".exec/plans")
            .join(&self.folder)
            .join("plan.md")
    }
    fn target_folder(&self) -> PathBuf {
        self.target.path().join(".exec/plans").join(&self.folder)
    }
}

#[test]
fn copies_the_owned_project_plan_from_another_worktree() {
    let w = World::new();
    let board = w.source.store.plan_board("user-1", "repo-1").unwrap();
    let plan = board.items.iter().find(|p| p.folder == w.folder).unwrap();
    let files: Vec<_> = plan
        .files
        .iter()
        .map(|file| {
            (
                file.name.clone(),
                w.source
                    .store
                    .plan_file("user-1", "repo-1", &w.folder, &file.name)
                    .unwrap(),
            )
        })
        .collect();
    assert!(!files.is_empty());
    w.attach(&Account::current()).unwrap();
    for (name, text) in files {
        assert_eq!(
            fs::read_to_string(w.target_folder().join(name)).unwrap(),
            text
        );
    }
    assert!(w.source_file().exists(), "source Plan remains intact");
}

#[test]
fn continuation_preserves_the_loop_workspaces_plan_progress() {
    let w = World::new();
    w.attach(&Account::current()).unwrap();
    let destination = w.target_folder().join("plan.md");
    let original = fs::read_to_string(&destination).unwrap();
    let progress = original
        .replace("status: drafting", "status: building")
        .replace("- [ ] C1", "- [x] C1");
    assert_ne!(original, progress);
    crate::exec::plan::PlanDocument::parse(&w.folder, "plan.md", &progress).unwrap();
    fs::write(&destination, &progress).unwrap();
    w.attach(&Account::current()).unwrap();
    assert_eq!(fs::read_to_string(destination).unwrap(), progress);
    assert_eq!(fs::read_to_string(w.source_file()).unwrap(), original);
}

#[test]
fn another_account_and_a_foreign_project_plan_are_refused_before_writes() {
    let w = World::new();
    let other = Account {
        user: "user-2",
        ..Account::current()
    };
    assert!(w.attach(&other).is_err());
    assert!(!w.target.path().join(".exec").exists());
    let foreign = tempfile::tempdir().unwrap();
    let db = w.source.store.lock_connection().unwrap();
    db.execute("INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('foreign','user-1','Other','local',?1,'main',1,1)",[foreign.path().to_str().unwrap()]).unwrap();
    db.execute("INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('foreign-thread','foreign','user-1','Other',1,1,1,'main',?1)",[foreign.path().to_str().unwrap()]).unwrap();
    db.execute_batch("INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at) VALUES('foreign-chat','foreign-thread','user-1','Other','codex',1,1);").unwrap();
    drop(db);
    let artifacts = w
        .source
        .store
        .provision_plan_for_chat(
            "user-1",
            "foreign-thread",
            "foreign-chat",
            "Work in another project.",
        )
        .unwrap();
    let folder = Path::new(&artifacts.directory)
        .file_name()
        .unwrap()
        .to_str()
        .unwrap();
    assert!(w
        .source
        .store
        .attach_loop_plan("user-1", "loop-thread", folder, &Account::current())
        .is_err());
    assert!(!w.target.path().join(".exec").exists());
}

#[test]
fn malformed_documents_and_traversal_names_are_refused() {
    let w = World::new();
    fs::write(w.source_file(), "not a Plan document").unwrap();
    assert!(w.attach(&Account::current()).is_err());
    assert!(w
        .source
        .store
        .attach_loop_plan("user-1", "loop-thread", "../escape", &Account::current())
        .is_err());
    assert!(!w.target.path().join(".exec").exists());
}

#[test]
fn linked_source_or_destination_never_redirects_reads_or_writes() {
    use std::os::unix::fs::symlink;
    for link in ["source", "destination", "directory"] {
        let w = World::new();
        let outside = tempfile::tempdir().unwrap();
        let protected = outside.path().join("plan.md");
        fs::write(&protected, "protected content").unwrap();
        if link == "source" {
            fs::remove_file(w.source_file()).unwrap();
            symlink(&protected, w.source_file()).unwrap();
        } else if link == "directory" {
            symlink(outside.path(), w.target.path().join(".exec")).unwrap();
        } else {
            fs::create_dir_all(w.target_folder()).unwrap();
            symlink(&protected, w.target_folder().join("plan.md")).unwrap();
        }
        assert!(w.attach(&Account::current()).is_err());
        assert_eq!(fs::read_to_string(&protected).unwrap(), "protected content");
    }
}

#[test]
fn a_same_user_epoch_change_before_copy_creates_no_files() {
    let w = World::new();
    assert!(w.attach(&Account::switched()).is_err());
    assert!(!w.target.path().join(".exec").exists());
}

#[test]
fn resumed_plan_still_requires_a_live_owned_repository() {
    for mutation in [
        "UPDATE repositories SET user_id='user-2' WHERE id='repo-1'",
        "UPDATE repositories SET deleted_at=2 WHERE id='repo-1'",
    ] {
        let w = World::new();
        w.attach(&Account::current()).unwrap();
        w.source
            .store
            .lock_connection()
            .unwrap()
            .execute_batch(mutation)
            .unwrap();
        assert!(
            w.attach(&Account::current()).is_err(),
            "existing working copy must not bypass repository authorization: {mutation}"
        );
    }
}

#[test]
fn resumed_plan_revalidates_the_captured_account_epoch() {
    let w = World::new();
    w.attach(&Account::current()).unwrap();
    assert!(
        w.attach(&Account::switched()).is_err(),
        "continuation must revalidate the captured epoch before reporting attachment success"
    );
}
