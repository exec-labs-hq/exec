//! Confirmations retain the checkout that supplied the matching note.
use exec_memory_protocol::{
    Actor, CheckedWrite, CheckoutContext, IntakeStep, MemoryDraft, MemoryScopeKind, RawDraft,
    RememberOutcome, Via,
};
use exec_memoryd::{db, intake::checked, judge::gates::Gates};
use rusqlite::Connection;

#[test]
fn bound_exact_confirmation_does_not_switch_to_a_newer_clone() {
    let temp = tempfile::tempdir().unwrap();
    let notes = temp.path().join("notes");
    let recovery = temp.path().join("recovery");
    std::fs::create_dir(&notes).unwrap();
    std::fs::create_dir(&recovery).unwrap();
    let mut conn = Connection::open_in_memory().unwrap();
    db::run_migrations(&mut conn).unwrap();
    db::note_runtime::configure(&conn, &notes, &recovery).unwrap();
    let roots = ["a", "b"].map(|name| {
        let path = temp.path().join(name);
        std::fs::create_dir(&path).unwrap();
        for args in [
            vec!["init", "--quiet"],
            vec![
                "remote",
                "add",
                "origin",
                "https://example.com/same-project.git",
            ],
        ] {
            assert!(std::process::Command::new("git")
                .arg("-C")
                .arg(&path)
                .args(args)
                .status()
                .unwrap()
                .success());
        }
        let root_path = path.canonicalize().unwrap().to_string_lossy().into_owned();
        let project_id = exec_memoryd::scope::resolve_memory_scope(&root_path).unwrap();
        exec_memoryd::projects::register_project_root(&conn, &project_id, &root_path).unwrap();
        CheckoutContext {
            project_id,
            root_path,
            session_id: None,
        }
    });
    assert_eq!(roots[0].project_id, roots[1].project_id);
    let raw = RawDraft {
        title: "Clone-specific fact".into(),
        lines: vec!["The original checkout's fact".into()],
        labels: vec![],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::Project,
        scope_id: Some(roots[0].project_id.clone()),
    };
    let draft = MemoryDraft::tidy(raw.clone()).unwrap();
    let first = db::queries_memory::create(
        &conn,
        &draft,
        &Actor::user(),
        Via::Ui,
        None,
        Some(&roots[0]),
    )
    .unwrap();
    let mut other = draft.clone();
    other.lines = vec!["The other checkout's fact".into()];
    let second = db::queries_memory::create(
        &conn,
        &other,
        &Actor::user(),
        Via::Ui,
        Some(&first.id),
        Some(&roots[1]),
    )
    .unwrap();
    db::queries_memory_state::set_checked_operation(
        &conn,
        &second.id,
        second.read_ref.as_ref(),
        exec_memory_protocol::MemoryStatus::Archived,
        &Actor::user(),
        Via::Ui,
        Some("archive-clone-b"),
    )
    .unwrap();
    let result = checked::prepare(
        &mut conn,
        raw,
        &Actor::user(),
        Via::Mcp,
        None,
        None,
        &Gates::default(),
        Some(CheckedWrite {
            checkout: Some(roots[0].clone()),
            read_ref: None,
            operation_id: "confirm-clone-a".into(),
            dry_run: false,
        }),
    )
    .unwrap();
    assert!(matches!(
        result,
        IntakeStep::Done {
            outcome: RememberOutcome::Confirmed { .. }
        }
    ));
    let receipt = db::write_operations::receipt(&conn, "confirm-clone-a")
        .unwrap()
        .unwrap();
    assert_eq!(receipt.path, first.path);
    assert_eq!(receipt.revision, 1);
    assert_eq!(receipt.confirmed_count, 1);
}
