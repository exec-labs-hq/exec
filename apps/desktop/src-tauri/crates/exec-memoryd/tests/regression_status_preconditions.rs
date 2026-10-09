//! Legacy status decisions return fresh target references without writing.
use exec_memory_protocol::{
    Actor, AgentDecision, CheckedWrite, CheckoutContext, DecisionAction, IntakeStep, MemoryDraft,
    MemoryScopeKind, MemoryStatus, RawDraft, RememberOutcome, Via,
};
use exec_memoryd::{db, intake::checked, judge::gates::Gates};
#[test]
fn missing_status_read_reference_returns_authorized_target_card() {
    let root = tempfile::tempdir().unwrap();
    let notes = root.path().join("notes");
    let recovery = root.path().join("recovery");
    let checkout = root.path().join("checkout");
    for path in [&notes, &recovery, &checkout] {
        std::fs::create_dir(path).unwrap();
    }
    assert!(std::process::Command::new("git")
        .args(["init", "--quiet"])
        .arg(&checkout)
        .status()
        .unwrap()
        .success());
    let root_path = checkout
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let project_id = exec_memoryd::scope::resolve_memory_scope(&root_path).unwrap();
    let checkout = CheckoutContext {
        project_id: project_id.clone(),
        root_path,
        session_id: None,
    };
    let mut conn = rusqlite::Connection::open_in_memory().unwrap();
    db::run_migrations(&mut conn).unwrap();
    db::note_runtime::configure(&conn, &notes, &recovery).unwrap();
    exec_memoryd::projects::register_project_root(&conn, &project_id, &checkout.root_path).unwrap();
    let mut raw = RawDraft {
        title: "Status target".into(),
        lines: vec!["A target fact".into()],
        labels: vec![],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::Project,
        scope_id: Some(project_id.clone()),
    };
    let original = db::queries_memory::create(
        &conn,
        &MemoryDraft::tidy(raw.clone()).unwrap(),
        &Actor::user(),
        Via::Ui,
        None,
        Some(&checkout),
    )
    .unwrap();
    raw.title.clear();
    raw.lines.clear();
    for (action, status, revision) in [
        (DecisionAction::Archive, MemoryStatus::Active, 1),
        (DecisionAction::Restore, MemoryStatus::Archived, 2),
    ] {
        let decision = AgentDecision {
            action,
            target_id: Some(original.id.clone()),
        };
        let mut context = CheckedWrite {
            checkout: Some(checkout.clone()),
            read_ref: None,
            operation_id: format!("status-card-{revision}"),
            dry_run: false,
        };
        let result = checked::prepare(
            &mut conn,
            raw.clone(),
            &Actor::user(),
            Via::Mcp,
            Some(decision.clone()),
            None,
            &Gates::default(),
            Some(context.clone()),
        )
        .unwrap();
        let IntakeStep::Done {
            outcome: RememberOutcome::NeedsDecision { similar },
        } = result
        else {
            panic!("Missing preconditions must return NeedsDecision")
        };
        assert_eq!(
            similar.len(),
            1,
            "Return the fresh authorized target reference"
        );
        assert_eq!(similar[0].id, original.id);
        assert_eq!(similar[0].path, original.path);
        assert_eq!(similar[0].status, status);
        let reference = similar[0].read_ref.clone().unwrap();
        assert_eq!(reference.revision, revision);
        assert!(!reference.read_token.is_empty());
        assert_eq!(
            db::queries_memory::get_memory(&conn, &original.id, Some(&project_id))
                .unwrap()
                .revision,
            revision
        );
        context.read_ref = Some(reference);
        let result = checked::prepare(
            &mut conn,
            raw.clone(),
            &Actor::user(),
            Via::Mcp,
            Some(decision),
            None,
            &Gates::default(),
            Some(context),
        )
        .unwrap();
        assert!(matches!(
            result,
            IntakeStep::Done {
                outcome: RememberOutcome::Archived { .. } | RememberOutcome::Restored { .. }
            }
        ));
    }
    let unbound = checked::prepare(
        &mut conn,
        raw,
        &Actor::user(),
        Via::Mcp,
        Some(AgentDecision {
            action: DecisionAction::Archive,
            target_id: Some(original.id),
        }),
        None,
        &Gates::default(),
        Some(CheckedWrite {
            checkout: None,
            read_ref: None,
            operation_id: "unbound-target".into(),
            dry_run: false,
        }),
    )
    .unwrap();
    assert!(
        matches!(unbound,IntakeStep::Done {outcome:RememberOutcome::NeedsDecision {similar}} if similar.is_empty())
    );
}

#[test]
fn superseded_notes_cannot_be_archived_or_restored() {
    for status in [MemoryStatus::Archived, MemoryStatus::Active] {
        let root = tempfile::tempdir().unwrap();
        let notes = root.path().join("notes");
        let recovery = root.path().join("recovery");
        std::fs::create_dir(&notes).unwrap();
        std::fs::create_dir(&recovery).unwrap();
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        db::run_migrations(&mut conn).unwrap();
        db::note_runtime::configure(&conn, &notes, &recovery).unwrap();
        let raw = RawDraft {
            title: "Replaced fact".into(),
            lines: vec!["An old fact".into()],
            labels: vec![],
            applies_when: None,
            refs: vec![],
            scope_kind: MemoryScopeKind::UserGlobal,
            scope_id: None,
        };
        let draft = MemoryDraft::tidy(raw).unwrap();
        let original =
            db::queries_memory::create(&conn, &draft, &Actor::user(), Via::Ui, None, None).unwrap();
        let mut replacement = draft;
        replacement.title = "Replacement fact".into();
        replacement.lines = vec!["The current fact".into()];
        db::queries_memory_intake::replace_memory(
            &mut conn,
            &original.id,
            &replacement,
            &Actor::user(),
            Via::Ui,
        )
        .unwrap();
        let superseded = db::queries_memory::get_memory(&conn, &original.id, None).unwrap();
        assert_eq!(superseded.status, MemoryStatus::Superseded);
        let before = std::fs::read(superseded.path.as_ref().unwrap()).unwrap();
        let error = db::queries_memory_state::set_checked_operation(
            &conn,
            &original.id,
            superseded.read_ref.as_ref(),
            status,
            &Actor::user(),
            Via::Ui,
            Some("superseded-status"),
        )
        .unwrap_err();
        assert!(matches!(&error,exec_memory_protocol::MemoryProtocolError::InvalidRequest(reason)
            if reason=="A replaced memory cannot be archived or restored"),
            "Retain the historical status refusal rather than relying on format validation: {error:?}");
        let after = db::queries_memory::get_memory(&conn, &original.id, None).unwrap();
        assert_eq!(after.status, MemoryStatus::Superseded);
        assert_eq!(after.revision, 2);
        assert_eq!(std::fs::read(after.path.as_ref().unwrap()).unwrap(), before);
    }
}
