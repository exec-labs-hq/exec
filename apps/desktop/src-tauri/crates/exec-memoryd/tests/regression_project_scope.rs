//! Project identity, checkout isolation, and original-root mutation regressions.
use exec_memory_protocol::{
    Actor, CheckoutContext, MemoryDraft, MemoryOp, MemoryProtocolError, MemoryScopeKind, RawDraft,
    Via,
};
use exec_memoryd::{
    db::{
        queries_memory::{create, get_memory, get_scoped, insert_memory_text, update_checked},
        DbHandle,
    },
    health::HealthTracker,
    scope::resolve_memory_scope,
    server::dispatch::dispatch_op,
};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::Arc,
};

#[path = "support/memory_v2.rs"]
mod memory_v2;

fn git(root: &Path, args: &[&str]) {
    let output = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}
fn worktrees(main: &Path, parent: &Path) -> (PathBuf, PathBuf) {
    git(
        main,
        &[
            "-c",
            "user.name=Memory Test",
            "-c",
            "user.email=memory@example.invalid",
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "fixture",
        ],
    );
    let one = parent.join("worktree-one");
    let two = parent.join("worktree-two");
    git(
        main,
        &[
            "worktree",
            "add",
            "--quiet",
            "--detach",
            one.to_str().unwrap(),
        ],
    );
    git(
        main,
        &[
            "worktree",
            "add",
            "--quiet",
            "--detach",
            two.to_str().unwrap(),
        ],
    );
    (one.canonicalize().unwrap(), two.canonicalize().unwrap())
}
fn project_draft(project_id: &str, line: &str) -> MemoryDraft {
    MemoryDraft::tidy(RawDraft {
        title: "Workflow".into(),
        lines: vec![line.into()],
        labels: vec![],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::Project,
        scope_id: Some(project_id.into()),
    })
    .unwrap()
}

#[tokio::test]
async fn get_memory_requires_its_bound_project_and_allows_personal_memory() {
    let temp = tempfile::tempdir().unwrap();
    let config = memory_v2::daemon_config(temp.path());
    let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
    let root = temp.path().to_path_buf();
    let (one, two, project_memory, personal_memory) = db
        .with_write(move |conn| {
            memory_v2::configure(conn, &root);
            let one = memory_v2::project(conn, "one");
            let two = memory_v2::project(conn, "two");
            let project = insert_memory_text(
                conn,
                MemoryScopeKind::Project,
                Some(&one.project_id),
                "Project workflow",
                "Run project checks",
                &[],
            )?;
            let personal = insert_memory_text(
                conn,
                MemoryScopeKind::UserGlobal,
                None,
                "Personal workflow",
                "Run personal checks",
                &[],
            )?;
            assert!(matches!(
                get_memory(conn, &project.id, Some(&two.project_id)),
                Err(MemoryProtocolError::NotFound(_))
            ));
            assert!(get_memory(conn, &project.id, Some(&one.project_id)).is_ok());
            assert!(get_memory(conn, &personal.id, Some(&two.project_id)).is_ok());
            Ok((one, two, project, personal))
        })
        .await
        .unwrap();
    let health = Arc::new(HealthTracker::new());
    for (id, project_id, allowed) in [
        (project_memory.id.clone(), Some(two.project_id), false),
        (project_memory.id, Some(one.project_id), true),
        (personal_memory.id, None, true),
    ] {
        let result = dispatch_op(
            &db,
            &health,
            MemoryOp::GetMemory {
                memory_id: id,
                project_id,
                checkout: None,
            },
        )
        .await;
        assert_eq!(result.is_ok(), allowed);
    }
}

#[test]
fn main_worktrees_historical_file_and_nested_cwd_share_project_identity() {
    let conn = memory_v2::migrated_database();
    let main = memory_v2::project(&conn, "main");
    let root = Path::new(&main.root_path);
    let (one, two) = worktrees(root, root.parent().unwrap());
    let historical = root.join("src/main.rs");
    fs::create_dir_all(historical.parent().unwrap()).unwrap();
    fs::write(&historical, "// historical path").unwrap();
    let child = two.join("nested/deep");
    fs::create_dir_all(&child).unwrap();
    for path in [
        root,
        one.as_path(),
        two.as_path(),
        historical.as_path(),
        child.as_path(),
    ] {
        assert_eq!(
            resolve_memory_scope(path.to_str().unwrap()),
            Some(main.project_id.clone())
        );
    }
}

#[test]
fn terminal_outside_a_repository_cannot_read_project_memory() {
    let mut conn = memory_v2::migrated_database();
    let project = memory_v2::project(&conn, "repository");
    let memory = insert_memory_text(
        &mut conn,
        MemoryScopeKind::Project,
        Some(&project.project_id),
        "Project knowledge",
        "Sensitive project guidance",
        &[],
    )
    .unwrap();
    let outside = Path::new(&project.root_path)
        .parent()
        .unwrap()
        .join("outside");
    fs::create_dir(&outside).unwrap();
    assert_eq!(resolve_memory_scope(outside.to_str().unwrap()), None);
    for requested in [None, outside.to_str()] {
        assert!(matches!(
            get_memory(&conn, &memory.id, requested),
            Err(MemoryProtocolError::NotFound(_))
        ));
    }
}

#[test]
fn union_winner_keeps_its_original_checkout_and_bound_reads_stay_on_their_branch() {
    let conn = memory_v2::migrated_database();
    let main = memory_v2::project(&conn, "main");
    let (branch, _) = worktrees(
        Path::new(&main.root_path),
        Path::new(&main.root_path).parent().unwrap(),
    );
    let context = CheckoutContext {
        project_id: main.project_id.clone(),
        root_path: branch.to_string_lossy().into_owned(),
        session_id: None,
    };
    exec_memoryd::projects::register_project_root(&conn, &main.project_id, &context.root_path)
        .unwrap();
    let initial = create(
        &conn,
        &project_draft(&main.project_id, "Main branch guidance"),
        &Actor::user(),
        Via::Ui,
        None,
        Some(&main),
    )
    .unwrap();
    let original_bytes = fs::read(initial.path.as_ref().unwrap()).unwrap();
    let store = exec_memoryd::db::note_access::store(&conn).unwrap();
    let main_lane = store.project_lane(Path::new(&main.root_path)).unwrap();
    let mut branch_note = store.get(&main_lane, &initial.id).unwrap().note;
    branch_note.body = "Branch guidance".into();
    branch_note.revision += 1;
    branch_note.add_revision(&Actor::user(), Via::Ui, "edited");
    let branch_lane = store.project_lane(&branch).unwrap();
    fs::write(
        branch_lane.path().join(branch_note.filename()),
        exec_memoryd::notes::render(&branch_note).unwrap(),
    )
    .unwrap();
    let winner = get_memory(&conn, &initial.id, Some(&main.project_id)).unwrap();
    assert_eq!(winner.revision, 2);
    assert_eq!(winner.body, "Branch guidance");
    assert_eq!(
        get_scoped(&conn, &initial.id, Some(&main.project_id), Some(&main))
            .unwrap()
            .revision,
        1
    );
    let edited = update_checked(
        &conn,
        &winner.id,
        &project_draft(&main.project_id, "UI save on winning branch"),
        winner.read_ref.as_ref(),
        &Actor::user(),
        Via::Ui,
    )
    .unwrap();
    assert!(Path::new(edited.path.as_ref().unwrap()).starts_with(&branch));
    assert_eq!(
        fs::read(initial.path.as_ref().unwrap()).unwrap(),
        original_bytes
    );
    assert_eq!(
        get_scoped(&conn, &initial.id, Some(&main.project_id), Some(&context))
            .unwrap()
            .body,
        "UI save on winning branch"
    );
}
